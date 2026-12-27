const fs=require('node:fs/promises');
const path=require('node:path');
const {matchedNames}=require('./watch-exclusions');
const {isTemporaryName,hasRecoveryPath,isRecoveryName}=require('./temporary-files');
const {syncPrivateName}=require('./sync-protection');
const {pathKey}=require('../shared/path-key');
const {watch}=require('node:fs');
const {lstatExact,statExact}=require('./exact-stat');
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
// Monitoring needs only a compact projection of the same BigInt syscall.
// Avoid constructing all Date objects and bound methods for every scanned
// item; preserve the full device/inode/size and nanosecond evidence.
const scanLstat=file=>fs.lstat(file,{bigint:true});
const scanMilliseconds=ns=>Number(ns/1000000000n)*1000+Number(ns%1000000000n)/1000000;
function addItem(items,file,name,stat){
  if(typeof stat.ino!=='bigint'||typeof stat.dev!=='bigint')throw Object.assign(Error('系统未返回精确文件身份'),{code:'FILE_IDENTITY_UNAVAILABLE'});
  items.push({file,name,stat:{size:Number(stat.size),mode:Number(stat.mode),birthtimeMs:scanMilliseconds(stat.birthtimeNs),mtimeMs:scanMilliseconds(stat.mtimeNs),dev:Number(stat.dev),ino:Number(stat.ino),devExact:String(stat.dev),inoExact:String(stat.ino),sizeExact:String(stat.size),mtimeNsExact:String(stat.mtimeNs),ctimeNsExact:String(stat.ctimeNs),birthtimeNsExact:String(stat.birthtimeNs),type:stat.isDirectory()?'directory':stat.isFile()?'file':stat.isSymbolicLink()?'link':'other'}});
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
      try{return {...entry,stat:await scanLstat(entry.file)};}catch(error){if(!softMissing(error))throw error;return null;}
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
          try{ancestors.set(ancestorKey,{dir:(await scanLstat(ancestor)).isDirectory(),removed:true});}
          catch(error){if(!softMissing(error))throw error;ancestors.set(ancestorKey,{dir:false,removed:error.code==='ENOENT'||error.code==='ENOTDIR'});}
        }
        const status=ancestors.get(ancestorKey);if(!status.dir){if(status.removed)removedSet.add(ancestor);valid=false;break;}
      }
      if(valid)leafs.push({file,name:parts.at(-1),depth:parts.length-1});
    }
    for(let offset=0;offset<leafs.length;offset+=scanBatchSize){
      const results=await Promise.all(leafs.slice(offset,offset+scanBatchSize).map(async entry=>{
        try{return {...entry,stat:await scanLstat(entry.file)};}catch(error){if(!softMissing(error))throw error;if(error.code==='ENOENT'||error.code==='ENOTDIR')removedSet.add(entry.file);return null;}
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
    try { const stat = await scanLstat(file);addItem(items,file,name,stat); } catch (error) { if (error.code === 'ENOENT') removed.push(file); else throw error; }
    if (++done % 100 === 0) progress('正在检查监控目录…', { phase: 'monitoring', source: folder, processed: done, total: names.length });
  }));
  return { items, removed };
}
async function rm(file,options={},progress){
  try{const stat=await lstatExact(file);if(stat.isDirectory()&&!stat.isSymbolicLink()&&options.recursive){for await(const entry of await fs.opendir(file))await rm(path.join(file,entry.name),options,progress);await fs.rmdir(file);}else await fs.unlink(file);progress('正在清理已完成的文件操作…',{phase:'cleanup',source:file});}
  catch(error){if(!(options.force&&error.code==='ENOENT'))throw error;}
}
module.exports={
  identityStat:async file=>{const st=await lstatExact(file);if(st.isSymbolicLink()||(!st.isFile()&&!st.isDirectory())||BigInt(st.inoExact)===0n||BigInt(st.birthtimeNsExact)<=0n)throw Error('文件身份或创建标记不可可靠识别');return{stat:pack(st),identity:JSON.stringify([st.devExact,st.inoExact,st.birthtimeNsExact]),revision:JSON.stringify([st.devExact,st.inoExact,st.birthtimeNsExact,st.sizeExact,st.mtimeNsExact,st.ctimeNsExact])};},
  lstat:async file=>pack(await lstatExact(file)),stat:async file=>pack(await statExact(file)),readdir:folder=>fs.readdir(folder),readlink:file=>fs.readlink(file),mkdir:(file,options)=>fs.mkdir(file,options),rmdir:file=>fs.rmdir(file),rename:(from,to)=>fs.rename(from,to),link:(from,to)=>fs.link(from,to),unlink:file=>fs.unlink(file),writeFile:(file,data,options)=>fs.writeFile(file,data,options),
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
  countChildren:async(folder,includeHidden,progress)=>{
    const {sameRevision}=require('./safe-install');const root=path.parse(folder).root,parts=path.relative(root,folder).split(path.sep).filter(Boolean);let current=root;
    for(const part of ['',...parts]){if(part)current=path.join(current,part);const st=await lstatExact(current);if(st.isSymbolicLink()||!st.isDirectory())throw Object.assign(Error('目录路径经过链接或非文件夹'),{code:'RULE_METADATA_UNAVAILABLE'});}
    const before=await lstatExact(folder),counts={all:0,file:0,folder:0};let seen=0;
    for await(const entry of await fs.opendir(folder)){
      if(++seen>100000)throw Object.assign(Error('直接子项数量超过10万上限'),{code:'RULE_METADATA_UNAVAILABLE'});
      if(seen%100===0)progress('正在核实直接子项数量…',{phase:'verification',source:folder,processed:seen,total:null});
      if(isRecoveryName(entry.name)||syncPrivateName(entry.name))throw Object.assign(Error('目录含私有恢复或同步项，不能可靠统计'),{code:'RULE_METADATA_UNAVAILABLE'});
      if(!includeHidden&&entry.name.startsWith('.'))continue;
      counts.all++;if(entry.isFile())counts.file++;else if(entry.isDirectory()&&!entry.isSymbolicLink())counts.folder++;
    }
    if(!sameRevision(before,await lstatExact(folder)))throw Object.assign(Error('统计期间文件夹发生变化'),{code:'FILE_CHANGED'});return counts;
  },
  countDescendants:async(folder,includeHidden,progress)=>{
    const {sameIdentity,changedError}=require('./safe-install'),tree=require('./directory-tree');
    const root=path.parse(folder).root,parts=path.relative(root,folder).split(path.sep).filter(Boolean),parents=[];let current=root;
    for(const part of ['',...parts]){if(part)current=path.join(current,part);const st=await lstatExact(current);if(st.isSymbolicLink()||!st.isDirectory()||!st.ino)throw Object.assign(Error('递归目录路径经过链接或非普通文件夹'),{code:'RULE_METADATA_UNAVAILABLE'});parents.push([current,st]);}
    const verifyParents=async()=>{for(const [name,st] of parents)if(!sameIdentity(st,await lstatExact(name)))throw changedError(name);};
    // Two bounded exact snapshots catch nested add/remove/replace events,
    // even when the selected root's own timestamp does not change.
    const a=await tree.snapshotTree(folder,progress);await verifyParents();
    const b=await tree.snapshotTree(folder,progress);await verifyParents();
    if(!tree.equalSnapshot(a,b))throw changedError(folder);
    const counts={all:0,file:0,folder:0};
    for(const entry of b){if(!entry.relative||(!includeHidden&&entry.relative.split(path.sep).some(n=>n.startsWith('.'))))continue;counts.all++;if(entry.kind==='file')counts.file++;else if(entry.kind==='directory')counts.folder++;else throw Object.assign(Error('递归目录项类型未知'),{code:'RULE_METADATA_UNAVAILABLE'});}
    return counts;
  },
  mailHeaderFrom:(file,address)=>require('./mail-header').matchMailHeader(file,address),
  downloadOrigin:(file,pathRule)=>require('./download-origin').downloadOrigin(file,pathRule),
  macFinderMetadata:(file,key,value)=>require('./mac-finder-metadata').matchFinder(file,key,value),
  macDownloadOrigin:(file,value,withPath)=>require('./mac-download-origin').matchMacOrigin(file,value,withPath),
  sniffKind:(file,expected)=>require('./file-kind').sniffKind(file,expected),
  videoProperties:(file,expected)=>require('./video-properties').readProperties(file,expected),
  audioProperties:(file,expected)=>require('./audio-properties').readProperties(file,expected),
  imageDimensions:(file,expected)=>require('./image-dimensions').readDimensions(file,expected),
  zipArtifact:(type,input,output,progress)=>{const zip=require('./secure-zip');if(type==='zip')return zip.createZip(input,output,progress);if(type==='unzip')return zip.extractZip(input,output,progress);throw Error('无效ZIP动作');},
  scanNameReview:(folder,recursive,protectedRoots,privateRoots,progress)=>require('./name-scan').scanNameReview(folder,recursive,protectedRoots,privateRoots,progress),
  scanSmartFolder:(folder,recursive,protectedRoots,privateRoots,identity,progress)=>require('./name-scan').scanNameReview(folder,recursive,protectedRoots,privateRoots,progress,identity),
  treeSnapshot:(root,progress)=>require('./directory-tree').snapshotTree(root,progress),
  syncRootProof:async root=>pack(await require('./sync-file-proof').inspectSyncRoot(root)),
  syncEntryProof:async(file,expected,directory,progress)=>{const r=await require('./sync-file-proof').inspectSyncEntry(file,expected,directory,progress);return {stat:pack(r.stat),fingerprint:r.fingerprint};},
  cleanupPrivateTree:(source,target,sourceProof,targetProof,expected,progress)=>require('./directory-tree').cleanupPrivateTree(source,target,sourceProof,targetProof,expected,progress),
  fingerprint:async(root,includeHashes,progress)=>require('./undo').fingerprint(root,includeHashes?(file,hash,stat)=>progress('正在核验归档内容…',{file,hash,stat:pack(stat)}):null,progress),
};
