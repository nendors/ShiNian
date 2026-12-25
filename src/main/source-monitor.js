const path=require('node:path');
const { pathKey, samePath } = require('../shared/path-key');
const filesystem=require('./filesystem');
function insideDir(parent,child){const rel=path.relative(path.resolve(parent),path.resolve(child));return Boolean(rel)&&!rel.startsWith('..')&&!path.isAbsolute(rel);}
class SourceMonitor{
  constructor({inspect=filesystem.inspectDirectory,watchDirectory=filesystem.watchDirectory,interval=300000}={}){this.inspect=inspect;this.watchDirectory=watchDirectory;this.interval=interval;this.roots=new Map();}
  async poll(folders,rules={},recheck=[],recursiveOptions={}){
    const updates=[],removed=[],errors=[],active=new Set(folders);
    for(const [folder,state]of this.roots)if(!active.has(folder)){state.watcher?.close();for(const file of state.known)removed.push(file);this.roots.delete(folder);}
    for(const folder of folders){
      const folderKey=pathKey(folder);
      const recOpt=recursiveOptions?.[folder]??recursiveOptions?.[folderKey]??null;
      const folderRule=rules?.[folder]??rules?.[folderKey];
      const recKey=JSON.stringify(recOpt||{});
      let state=this.roots.get(folder);if(!state){state={pending:new Set(),known:new Set(),dirty:true,lastScan:0,watcher:null,rule:'',recKey:''};this.roots.set(folder,state);}
      const rule=JSON.stringify(folderRule||{});if(state.rule!==rule){state.rule=rule;state.dirty=true;}
      if(state.recKey!==recKey){state.recKey=recKey;state.dirty=true;state.watcher?.close();state.watcher=null;}
      const useRecursive=Boolean(recOpt?.recursive);
      if(!state.watcher)try{state.watcher=this.watchDirectory(folder,{recursive:useRecursive},(_,name)=>{if(!name||state.pending.size>=1000){state.dirty=true;state.pending.clear();}else state.pending.add(String(name));});state.watcher.on('error',()=>{state.watcher?.close();state.watcher=null;state.dirty=true;});state.watcher.unref?.();}catch{state.dirty=true;}
      const full=state.dirty||Date.now()-state.lastScan>=this.interval||!state.watcher;
      const recheckNames=recheck
        .filter(file=>useRecursive?insideDir(folder,file):samePath(path.dirname(file),folder))
        .map(file=>useRecursive?path.relative(folder,file):path.basename(file));
      const pending=new Set([...state.pending,...recheckNames]);state.pending.clear();
      if(!full&&!pending.size)continue;
      try{
        state.dirty=false;
        const result=useRecursive
          ?await this.inspect(folder,full?null:[...pending],folderRule,recOpt)
          :await this.inspect(folder,full?null:[...pending],folderRule);
        if(full){const fresh=new Set(result.items.map(item=>item.file));for(const file of state.known)if(!fresh.has(file))removed.push(file);state.known=fresh;state.lastScan=Date.now();}
        // A removed directory is not in the flattened known set, but all of
        // its remembered descendants are stale. Only walk that set when such
        // an unknown removal occurs; ordinary direct-file changes stay O(1).
        const unknownRemoved=new Set();
        for(const file of result.removed){if(!state.known.delete(file)&&useRecursive)unknownRemoved.add(pathKey(file));removed.push(file);}
        if(unknownRemoved.size)for(const known of state.known){
          let current=pathKey(known);
          while(insideDir(folder,current)){
            if(unknownRemoved.has(current)){state.known.delete(known);removed.push(known);break;}
            const parent=path.dirname(current);if(parent===current)break;current=parent;
          }
        }
        for(const item of result.items){state.known.add(item.file);updates.push(item);}
      }catch(error){state.dirty=true;errors.push({folder,message:error.message});}
    }
    return{updates,removed,errors};
  }
  invalidate(){for(const state of this.roots.values())state.dirty=true;}
  close(){for(const state of this.roots.values())state.watcher?.close();this.roots.clear();}
}
module.exports={SourceMonitor};
