const {ProcessService}=require('./process-service');
const native=require('node:fs/promises');
const service=new ProcessService('filesystem');
const {EventEmitter}=require('node:events');
const watchers=new Map();let closing=false;
service.onEvent=event=>{if(closing)return;if(event.type==='service-exit'){for(const watcher of [...watchers.values()])watcher.emit('error',new Error('监控进程已重启，将重新校准目录'));return;}const watcher=watchers.get(event.folder);if(!watcher)return;if(event.type==='error')watcher.emit('error',new Error(event.message));else watcher.callback(event.type,event.name);};
function watchDirectory(folder,options,callback){const watcher=new EventEmitter();watcher.callback=callback;let closed=false;watcher.unref=()=>watcher;watcher.close=()=>{if(closed)return;closed=true;watchers.delete(folder);if(!closing)service.call('unwatch',[folder]).catch(()=>{});};watchers.set(folder,watcher);service.call('watch',[folder,Boolean(options?.recursive)]).catch(error=>{if(!closed)watcher.emit('error',error);});return watcher;}
function unpack(value){return{...value,isFile:()=>value.type==='file',isDirectory:()=>value.type==='directory',isSymbolicLink:()=>value.type==='link'};}
module.exports=process.env.SHI_NIAN_SERVICE_WORKER==='1'?{...native,lstat:require('./exact-stat').lstatExact,stat:require('./exact-stat').statExact,reserve:async file=>{const handle=await native.open(file,'wx');await handle.close();}}:{
  identityStat:async file=>{const result=await service.call('identityStat',[file]);return{...result,stat:unpack(result.stat)};},
  lstat:async file=>unpack(await service.call('lstat',[file])),stat:async file=>unpack(await service.call('stat',[file])),
  readdir:folder=>service.call('readdir',[folder]),readlink:file=>service.call('readlink',[file]),mkdir:(file,options)=>service.call('mkdir',[file,options]),rmdir:file=>service.call('rmdir',[file]),rename:(from,to)=>service.call('rename',[from,to]),link:(from,to)=>service.call('link',[from,to]),unlink:file=>service.call('unlink',[file]),writeFile:(file,data,options)=>service.call('writeFile',[file,data,options]),reserve:file=>service.call('reserve',[file]),rm:(file,options)=>service.call('rm',[file,options]),
  inspectDirectory:(...args)=>service.call('inspectDirectory',args),
  previewExclusions:(...args)=>service.call('previewExclusions',args),watchDirectory,
  countChildren:(folder,hidden,expected)=>service.call('countChildren',[folder,hidden,expected]),
  countDescendants:(folder,hidden,expected)=>service.call('countDescendants',[folder,hidden,expected]),
  nativeLockState:(file,provider,expected)=>service.call('nativeLockState',[file,provider,expected]),
  mailHeaderFrom:(file,address)=>service.call('mailHeaderFrom',[file,address]),
  downloadOrigin:(file,pathRule=null)=>service.call('downloadOrigin',[file,pathRule]),
  macFinderMetadata:(file,key,value)=>service.call('macFinderMetadata',[file,key,value]),
  macDownloadOrigin:(file,value,withPath)=>service.call('macDownloadOrigin',[file,value,withPath]),
  sniffKind:(file,expected=null)=>service.call('sniffKind',[file,expected]),
  videoProperties:(file,expected)=>service.call('videoProperties',[file,expected]),
  audioProperties:(file,expected)=>service.call('audioProperties',[file,expected]),
  imageDimensions:(file,expected)=>service.call('imageDimensions',[file,expected]),
  macDeclaredType:(file,value,expected)=>service.call('macDeclaredType',[file,value,expected]),
  windowsDeclaredMime:(file,value,expected)=>service.call('windowsDeclaredMime',[file,value,expected]),
  linuxDeclaredMime:(file,value,expected)=>service.call('linuxDeclaredMime',[file,value,expected]),
  zipArtifact:(type,input,output,progress)=>service.call('zipArtifact',[type,input,output],{timeout:120000,progress}),
  scanNameReview:(...args)=>service.call('scanNameReview',args),
  probeReviewPresence:files=>service.call('probeReviewPresence',[files]),
  capturePendingParent:source=>service.call('capturePendingParent',[source]),
  checkPendingAbsent:(source,proof)=>service.call('checkPendingAbsent',[source,proof]),
  scanSmartFolder:(root,recursive,protectedRoots,privateRoots,identity)=>service.call('scanSmartFolder',[root,recursive,protectedRoots,privateRoots,identity]),
  treeSnapshot:root=>service.call('treeSnapshot',[root]),
  syncInventory:root=>service.call('syncInventory',[root]),
  syncRootProof:async root=>unpack(await service.call('syncRootProof',[root])),
  syncEntryProof:async (file,expected,directory)=>{const evidence=expected?{kind:expected.kind||expected.type,...Object.fromEntries(['dev','ino','size','mtimeMs','ctimeMs','devExact','inoExact','sizeExact','mtimeNsExact','ctimeNsExact','birthtimeNsExact'].filter(k=>expected[k]!==undefined).map(k=>[k,expected[k]]))}:null;const r=await service.call('syncEntryProof',[file,evidence,directory]);return {stat:unpack(r.stat),fingerprint:r.fingerprint};},
  cleanupPrivateTree:(...args)=>service.call('cleanupPrivateTree',args),
  fingerprint:(root,onFileHash)=>service.call('fingerprint',[root,!!onFileHash],{progress:(_,detail)=>{if(detail.hash)onFileHash?.(detail.file,detail.hash,unpack(detail.stat));}}),
  close:()=>{closing=true;return service.close();},
  setProgress:callback=>{service.onProgress=(text,detail)=>{if(!detail?.hash&&!['monitoring','listing'].includes(detail?.phase))callback(text,detail);};},
};
