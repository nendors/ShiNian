'use strict';
// Metadata-only graph inventory. No content reads, writes, hashing file bytes,
// provider APIs, or traversal outside the selected directory. Reconcile only
// a complete scan; uncertainty must never erase previously recorded evidence.
const path=require('node:path');
const {fs}=require('./exact-stat');
const {hasExactIdentity,sameIdentity}=require('./safe-install');
const {signature}=require('../shared/file-signature');
const {contains,protectionContains,pathPolicy}=require('./sync-protection');
const {hasRecoveryPath,isTemporaryName}=require('./temporary-files');
const {syncRoots,macCloudProtected,readAttributes,isStrictUnknown,isOnlineOnly}=require('./cloud-files');
const {validRelative,stableId}=require('./graph-model.cjs');
const DEFAULTS=Object.freeze({maxEntries:100000,maxNodes:50000,maxDepth:24,batch:128,timeoutMs:30000});
const FLAG_HIDDEN_SYSTEM=0x2|0x4;
const same=(a,b)=>hasExactIdentity(a)&&hasExactIdentity(b)&&sameIdentity(a,b)&&a.birthtimeNsExact===b.birthtimeNsExact;
const known=s=>hasExactIdentity(s)&&typeof s.birthtimeNsExact==='string'&&s.birthtimeNsExact!=='0';
const proof=s=>({kind:s.isDirectory()?'directory':'file',devExact:s.devExact,inoExact:s.inoExact,birthtimeNsExact:s.birthtimeNsExact});
const relative=(root,file)=>path.relative(root,file).split(path.sep).join('/');
const pick=(x,max,fallback)=>Number.isSafeInteger(x)&&x>0?Math.min(x,max):fallback;
function localRoots(configured){if(!Array.isArray(configured)||configured.length>32)throw Error('无效的同步保护设置');return [...configured,...syncRoots()];}
function gate(file,{roots,privateRoots}){return !hasRecoveryPath(file)&&!pathPolicy(file,roots)&&!macCloudProtected(file)&&!privateRoots.some(p=>protectionContains(p,file));}
async function chain(dir,io){
 const base=path.parse(dir).root,parts=path.relative(base,dir).split(path.sep).filter(Boolean);
 if(parts.length>64)throw Error('目录层级过深');
 const result=[];let current=base;
 for(const part of ['',...parts]){if(part)current=path.join(current,part);const st=await io.lstat(current);if(!known(st)||!st.isDirectory()||st.isSymbolicLink())throw Error('目录身份不可核验或包含链接');result.push({file:current,stat:proof(st)});}
 return result;
}
async function recheck(chain,io){for(const e of chain)if(!same(await io.lstat(e.file),e.stat))throw Error('图谱扫描期间目录身份变化');}
async function residency(files,{platform,readWindows}){
 if(platform!=='win32')return files.map(()=>true);
 try{const attrs=await readWindows(files,{recursiveDirectories:false,timeoutMs:5000});if(!Array.isArray(attrs)||attrs.length!==files.length)return files.map(()=>null);return attrs.map(a=>isStrictUnknown(a)||isOnlineOnly(a)?null:(a&FLAG_HIDDEN_SYSTEM)===0);}catch{return files.map(()=>null);}
}
async function assertGraphRoot(root,options={}){
 const io=options.io||fs,platform=options.platform||process.platform,readWindows=options.readWindows||readAttributes;
 const policy={roots:localRoots(options.protectedRoots||[]),privateRoots:options.privateRoots||[]};
 if(typeof root!=='string'||!path.isAbsolute(root)||path.resolve(root)!==root||root===path.parse(root).root||root.startsWith('\\\\')||!gate(root,policy))throw Error('请选择独立普通本机目录，不支持磁盘根、同步保护或私有路径');
 if((await residency([root],{platform,readWindows}))[0]!==true)throw Error('根目录驻留状态无法核验');
 const rootChain=await chain(root,io),rootProof=rootChain.at(-1).stat;
 if(options.expectedRoot&&!same(rootProof,options.expectedRoot))throw Error('已选择根目录身份变化，请重新选择');
 await recheck(rootChain,io);
 return {rootChain,rootProof,policy};
}
async function scanGraphRoot(root,options={}){
 const io=options.io||fs,platform=options.platform||process.platform,readWindows=options.readWindows||readAttributes;
 const limits=Object.fromEntries(Object.entries(DEFAULTS).map(([k,v])=>[k,pick(options.limits?.[k],v,v)]));
 const {rootChain,rootProof,policy}=await assertGraphRoot(root,options);
 const deadline=Date.now()+limits.timeoutMs;let visited=0,skipped=0,uncertain=0,truncated=false;
 const entries=[],knownIds=new Set(),stack=[{file:root,depth:0,stat:rootProof}];
 const stopped=()=>options.signal?.aborted||Date.now()>=deadline;
 const markUncertain=()=>{uncertain++;skipped++;};
 while(stack.length&&!truncated){
  if(stopped()){truncated=true;break;}
  const current=stack.pop();let parents;
  try{await recheck(rootChain,io);parents=await chain(current.file,io);if(!same(parents.at(-1).stat,current.stat))throw Error('目录发生变化');if((await residency([current.file],{platform,readWindows}))[0]!==true)throw Error('目录驻留状态变化');}
  catch(e){if(current.file===root)throw e;markUncertain();continue;}
  const files=[],dirs=[],localIds=new Set();let completeDir=true;
  const examine=async batch=>{
   const resident=await residency(batch.map(x=>x.file),{platform,readWindows});
   for(let i=0;i<batch.length;i++){
    const e=batch[i];if(stopped()){truncated=true;break;}
    if(resident[i]!==true){if(resident[i]===null)markUncertain();else skipped++;continue;}
    let st;try{st=await io.lstat(e.file);}catch{markUncertain();continue;}
    if(!known(st)||st.devExact!==rootProof.devExact){markUncertain();continue;}
    if(st.isSymbolicLink()){skipped++;continue;}
    if(st.isDirectory()){if(current.depth>=limits.maxDepth){truncated=true;break;}dirs.push({file:e.file,depth:current.depth+1,stat:proof(st)});}
    else if(st.isFile()){
     // A hardlinked name is not a distinct file and has ambiguous lifecycle;
     // omit it rather than infer a relation or export alternate aliases.
     if(st.nlink!==1){skipped++;continue;}
     const id=stableId(st.devExact,st.inoExact+':'+st.birthtimeNsExact);if(knownIds.has(id)||localIds.has(id)){markUncertain();continue;}
     if(entries.length+files.length>=limits.maxNodes){truncated=true;break;}
     localIds.add(id);files.push({id,relative:e.relative,revision:signature(st),size:st.size,modified:st.mtimeMs,local:true,regular:true});
    }else skipped++;
   }
  };
  try{
   const beforeDir=await io.lstat(current.file);if(!same(beforeDir,current.stat))throw Error('目录身份变化');
   const iter=await io.opendir(current.file);let batch=[];
   for await(const e of iter){
    if(stopped()||visited>=limits.maxEntries){truncated=true;break;}visited++;
    if(e.name.startsWith('.')||isTemporaryName(e.name)||e.isSymbolicLink()){skipped++;continue;}
    const file=path.join(current.file,e.name),rel=relative(root,file);
    if(!contains(root,file)||!gate(file,policy)||!validRelative(rel)){skipped++;continue;}
    batch.push({file,relative:rel});
    if(batch.length>=limits.batch){await examine(batch);batch=[];if(truncated)break;}
   }
   if(batch.length&&!truncated)await examine(batch);
   await recheck(parents,io);
   const afterDir=await io.lstat(current.file);if(!same(beforeDir,afterDir)||beforeDir.mtimeNsExact!==afterDir.mtimeNsExact||beforeDir.ctimeNsExact!==afterDir.ctimeNsExact)throw Error('扫描期间目录内容变化，请重新核验');
  }catch(e){completeDir=false;if(current.file===root)throw e;markUncertain();}
  if(completeDir){for(const f of files){entries.push(f);knownIds.add(f.id);}stack.push(...dirs);}
 }
 await recheck(rootChain,io);
 if((await residency([root],{platform,readWindows}))[0]!==true)throw Error('根目录驻留状态变化');
 return {schema:1,root,rootProof,entries,visited,skipped,uncertain,truncated,complete:!truncated&&uncertain===0};
}
function diffInventory(prior,current){
 if(!current?.complete)return {complete:false,added:[],changed:[],moved:[],removed:[],unchanged:0,reason:'扫描不完整，保留旧索引及图谱；需重新核验'};
 if(prior&&(!same(prior.rootProof,current.rootProof)||prior.root!==current.root))throw Error('不能将不同目录身份的索引合并');
 const prev=new Map((prior?.entries||[]).map(x=>[x.id,x])),added=[],changed=[],moved=[],removed=[];let unchanged=0;
 for(const e of current.entries){const old=prev.get(e.id);if(!old)added.push(e.id);else{const renamed=old.relative!==e.relative,revised=old.revision!==e.revision;if(renamed)moved.push({id:e.id,from:old.relative,to:e.relative});if(revised)changed.push(e.id);if(!renamed&&!revised)unchanged++;prev.delete(e.id);}}
 for(const id of prev.keys())removed.push(id);
 return {complete:true,added,changed,moved,removed,unchanged};
}
module.exports={scanGraphRoot,diffInventory,assertGraphRoot,DEFAULTS};
