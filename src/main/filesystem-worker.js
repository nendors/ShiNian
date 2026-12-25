const fs=require('node:fs/promises');
const path=require('node:path');
const {matchedNames}=require('./watch-exclusions');
const {isTemporaryName,hasRecoveryPath}=require('./temporary-files');
const {pathKey}=require('../shared/path-key');
const {watch}=require('node:fs');
const watchers=new Map();
function pack(stat){return{...stat,atime:stat.atime,mtime:stat.mtime,ctime:stat.ctime,birthtime:stat.birthtime,type:stat.isDirectory()?'directory':stat.isSymbolicLink()?'link':stat.isFile()?'file':'other'};}
function isExcludedDir(file, excludedDirs) {
  if (!excludedDirs || !excludedDirs.size) return false;
  let current = path.resolve(file);
  while (true) {
    if (excludedDirs.has(pathKey(current))) return true;
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}
const scanBatchSize=16;
const ignoredName=name=>isTemporaryName(name)||name.startsWith('.');
const softMissing=error=>['ENOENT','ENOTDIR','EACCES','EPERM'].includes(error.code);
function addItem(items,file,name,stat){
  items.push({file,name,stat:{size:stat.size,mtimeMs:stat.mtimeMs,type:stat.isDirectory()?'directory':stat.isFile()?'file':stat.isSymbolicLink()?'link':'other'}});
}
// One batch of lstat promises across the tree, not a nested Promise.all at
// every directory depth. Reuse the first enumeration for the top exclusions.
async function collectRecursive(root, directories, maxDepth, ignoredTop, items, progress, state, excludedDirs, includeYearDirs) {
  let current=null;
  while(current||directories.length){
    const batch=[];
    while(batch.length<scanBatchSize){
      if(!current||current.offset===current.names.length){
        current=null;
        while(directories.length&&!current){
          const next=directories.pop();
          try{current={...next,names:next.names??await fs.readdir(next.dir),offset:0};}
          catch(error){if(!softMissing(error)||next.depth===0)throw error;}
        }
        if(!current)break;
        if(!current.names.length){current=null;continue;}
      }
      const {dir,depth}=current,name=current.names[current.offset++];
      if(ignoredName(name)||depth===0&&ignoredTop.has(name))continue;
      const file=path.join(dir,name);
      if(excludedDirs?.has(pathKey(file)))continue;
      batch.push({file,name,depth});
    }
    const results=await Promise.all(batch.map(async entry=>{
      try{return {...entry,stat:await fs.lstat(entry.file)};}catch(error){if(!softMissing(error))throw error;return null;}
    }));
    for(const result of results){
      if(++state.done%100===0)progress('正在检查监控目录…',{phase:'monitoring',source:root,processed:state.done,total:null});
      if(!result)continue;
      const {file,name,depth,stat}=result;
      if(stat.isSymbolicLink())continue;
      if(stat.isDirectory()){
        if(!includeYearDirs&&depth===0&&/^\d{4}(-\d{2})?$/.test(name))continue;
        if(depth<maxDepth)directories.push({dir:file,depth:depth+1});
        else addItem(items,file,name,stat);
      }else if(stat.isFile())addItem(items,file,name,stat);
    }
  }
}
function eventParts(name){
  if(typeof name!=='string'||!name||path.isAbsolute(name))return null;
  const parts=name.split(process.platform==='win32'?/[\\/]+/:/\/+/);
  // On POSIX a backslash is a valid name, not a separator.
  if(!parts.length||parts.some(part=>!part||part==='..'||ignoredName(part)))return null;
  return parts;
}
async function inspectDirectory(folder, names, rule, recursiveConfig, progress) {
  if(hasRecoveryPath(folder))return{items:[],removed:[]};
  if (typeof recursiveConfig === 'function') { progress = recursiveConfig; recursiveConfig = null; }
  if (typeof progress !== 'function') progress = () => {};
  const recursive = Boolean(recursiveConfig?.recursive);
  const maxDepth = recursive ? (Number(recursiveConfig.maxDepth) > 0 ? Number(recursiveConfig.maxDepth) : 100) : 0;
  const includeYearDirs = Boolean(recursiveConfig?.includeYearDirs);
  const excludedDirs = recursive && Array.isArray(recursiveConfig?.excludedDirs)
    ? new Set(recursiveConfig.excludedDirs.map(pathKey))
    : null;

  if (recursive) {
    const items=[],removed=[],state={done:0},directories=[];
    if(names==null){
      const topEntries=await fs.readdir(folder),ignoredTop=await matchedNames(topEntries,rule);
      await collectRecursive(folder,[{dir:folder,depth:0,names:topEntries}],maxDepth,ignoredTop,items,progress,state,excludedDirs,includeYearDirs);
      return {items,removed};
    }
    // Only evaluate the names implicated by directory events. The entire root
    // remains enumerated for cold start, periodic reconciliation and overflow.
    const candidates=new Map();
    for(const name of names){const parts=eventParts(name);if(!parts||parts.length-1>maxDepth)continue;const file=path.join(folder,...parts);if(!isExcludedDir(file,excludedDirs))candidates.set(pathKey(file),{file,parts});}
    const ignoredTop=await matchedNames([...new Set([...candidates.values()].map(entry=>entry.parts[0]))],rule);
    const ancestors=new Map(),leafs=[];
    const removedSet=new Set();
    // Parent events subsume child events; only the parent's subtree is scanned.
    for(const [key,{file,parts}] of candidates){
      if(ignoredTop.has(parts[0])||!includeYearDirs&&parts.length>1&&/^\d{4}(-\d{2})?$/.test(parts[0]))continue;
      let ancestor=folder,valid=true;
      for(const part of parts.slice(0,-1)){
        ancestor=path.join(ancestor,part);const ancestorKey=pathKey(ancestor);
        if(candidates.has(ancestorKey)){valid=false;break;}
        if(!ancestors.has(ancestorKey)){
          try{ancestors.set(ancestorKey,{dir:(await fs.lstat(ancestor)).isDirectory(),removed:true});}
          catch(error){if(!softMissing(error))throw error;ancestors.set(ancestorKey,{dir:false,removed:error.code==='ENOENT'||error.code==='ENOTDIR'});}
        }
        const status=ancestors.get(ancestorKey);if(!status.dir){if(status.removed)removedSet.add(ancestor);valid=false;break;}
      }
      if(valid)leafs.push({file,name:parts.at(-1),depth:parts.length-1});
    }
    for(let offset=0;offset<leafs.length;offset+=scanBatchSize){
      const results=await Promise.all(leafs.slice(offset,offset+scanBatchSize).map(async entry=>{
        try{return {...entry,stat:await fs.lstat(entry.file)};}catch(error){if(!softMissing(error))throw error;if(error.code==='ENOENT'||error.code==='ENOTDIR')removedSet.add(entry.file);return null;}
      }));
      for(const result of results){
        if(++state.done%100===0)progress('正在检查监控目录…',{phase:'monitoring',source:folder,processed:state.done,total:leafs.length});
        if(!result)continue;const {file,name,depth,stat}=result;
        if(stat.isSymbolicLink()){removedSet.add(file);continue;}
        if(stat.isDirectory()){
          if(!includeYearDirs&&depth===0&&/^\d{4}(-\d{2})?$/.test(name))continue;
          if(depth<maxDepth)directories.push({dir:file,depth:depth+1});
          else addItem(items,file,name,stat);
        }else if(stat.isFile())addItem(items,file,name,stat);
      }
    }
    await collectRecursive(folder,directories,maxDepth,ignoredTop,items,progress,state,excludedDirs,includeYearDirs);
    return{items,removed:[...removedSet]};
  }

  // A nonrecursive watch may only inspect direct children; a stale or malformed
  // event must not allow a path outside the monitored directory.
  names = (names ?? await fs.readdir(folder)).filter(name => typeof name==='string'&&!isTemporaryName(name)&&name!=='.'&&name!=='..'&&path.basename(name)===name);
  const ignored = await matchedNames(names, rule), items = [], removed = []; let done = 0;
  for (let offset = 0; offset < names.length; offset += scanBatchSize) await Promise.all(names.slice(offset, offset + scanBatchSize).map(async name => {
    if (ignored.has(name)) return; const file = path.join(folder, name);
    try { const stat = await fs.lstat(file);addItem(items,file,name,stat); } catch (error) { if (error.code === 'ENOENT') removed.push(file); else throw error; }
    if (++done % 100 === 0) progress('正在检查监控目录…', { phase: 'monitoring', source: folder, processed: done, total: names.length });
  }));
  return { items, removed };
}
async function rm(file,options={},progress){
  try{const stat=await fs.lstat(file);if(stat.isDirectory()&&!stat.isSymbolicLink()&&options.recursive){for await(const entry of await fs.opendir(file))await rm(path.join(file,entry.name),options,progress);await fs.rmdir(file);}else await fs.unlink(file);progress('正在清理已完成的文件操作…',{phase:'cleanup',source:file});}
  catch(error){if(!(options.force&&error.code==='ENOENT'))throw error;}
}
module.exports={
  lstat:async file=>pack(await fs.lstat(file)),stat:async file=>pack(await fs.stat(file)),readdir:folder=>fs.readdir(folder),readlink:file=>fs.readlink(file),mkdir:(file,options)=>fs.mkdir(file,options),rmdir:file=>fs.rmdir(file),rename:(from,to)=>fs.rename(from,to),link:(from,to)=>fs.link(from,to),unlink:file=>fs.unlink(file),writeFile:(file,data,options)=>fs.writeFile(file,data,options),
  reserve:async file=>{const handle=await fs.open(file,'wx');await handle.close();},rm,inspectDirectory,
  previewExclusions:(folder,value,progress)=>require('./watch-exclusions').preview(folder,value,progress),
  watch:(folder,recursive=false)=>{
    const useRecursive=Boolean(recursive)&&(process.platform==='win32'||process.platform==='darwin'||process.platform==='linux');
    const existing=watchers.get(folder);
    if(existing){if(existing.recursive===useRecursive)return;existing.watcher.close();watchers.delete(folder);}
    const watcher=watch(folder,{recursive:useRecursive},(type,name)=>process.send?.({event:{folder,type,name:name?String(name):null}}));
    watcher.on('error',error=>{watcher.close();watchers.delete(folder);process.send?.({event:{folder,type:'error',message:error.message}});});
    watcher.unref();
    watchers.set(folder,{watcher,recursive:useRecursive});
  },
  unwatch:folder=>{watchers.get(folder)?.watcher?.close();watchers.delete(folder);},
  close:()=>{for(const entry of watchers.values())entry.watcher?.close();watchers.clear();},
  fingerprint:async(root,includeHashes,progress)=>require('./undo').fingerprint(root,includeHashes?(file,hash,stat)=>progress('正在核验归档内容…',{file,hash,stat:pack(stat)}):null,progress),
};
