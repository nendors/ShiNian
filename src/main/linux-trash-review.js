'use strict';
// Read-only FreeDesktop home trash inventory. No trashed payload read,
// recursive traversal, original-path access, deletion, or network calls.
const fs=require('node:fs/promises'),{constants}=require('node:fs'),path=require('node:path'),os=require('node:os');
const {lstatExact,handleStatExact}=require('./exact-stat'),{sameRevision,sameIdentity}=require('./safe-install'),{checkedParent,recheck}=require('./verified-copy');
const LIMIT=2000,INFO_MAX=16384,CACHE_MAX=1024*1024,SUFFIX='.trashinfo';
const fdPath=h=>'/proc/self/fd/'+h.fd;
const err=()=>Object.assign(Error('不能安全读取本机回收站元数据'),{code:'RECYCLE_REVIEW_UNAVAILABLE'});
const text=(s,max)=>typeof s==='string'?s.replace(/[\x00-\x1f\x7f]/g,'').slice(0,max):'';
const add=(a,b)=>Number.isSafeInteger(a+b)?a+b:null;
function decodeInfo(s,base,{relativeOnly=false}={}){
 const lines=s.split(/\r?\n/);if(lines[0]!=='[Trash Info]')return null;
 let file,when;
 for(const l of lines.slice(1)){if(l.startsWith('Path=')&&file===undefined)file=l.slice(5);if(l.startsWith('DeletionDate=')&&when===undefined)when=l.slice(13);}
 try{file=decodeURIComponent(file??'');}catch{return null;}
 if(!file||/[\x00-\x1f\x7f]/.test(file)||file.split('/').some(x=>x==='..'))return null;
 // FreeDesktop stores POSIX paths regardless of the host running the
 // parser's tests. Never reinterpret a Linux path as a Windows drive path.
 const posix=path.posix;if(typeof base!=='string'||!posix.isAbsolute(base))return null;
 if(relativeOnly&&posix.isAbsolute(file))return null;
 const original=posix.isAbsolute(file)?posix.normalize(file):posix.resolve(base,file);
 if(original==='/'||original===base)return null;
 // Specification stores local civil time; don't infer from file mtime.
 let deleted=null;
 if(typeof when==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(when)){
  const d=new Date(when),pad=n=>String(n).padStart(2,'0');
  if(Number.isFinite(d.valueOf())&&d.getFullYear()>=1970&&
   [String(d.getFullYear()).padStart(4,'0'),pad(d.getMonth()+1),pad(d.getDate())].join('-')+'T'+[pad(d.getHours()),pad(d.getMinutes()),pad(d.getSeconds())].join(':')===when)deleted=d.valueOf();
 }
 return {name:text(posix.basename(original),512),from:text(posix.dirname(original),1024),deleted};
}
async function boundedNames(handle){
 const names=[];let truncated=false;const dir=await fs.opendir(fdPath(handle));
 try{for(;;){const item=await dir.read();if(!item)break;if(names.length===LIMIT){truncated=true;break;}
  if(item.name.includes('\ufffd')||item.name==='.'||item.name==='..')throw err();names.push(item.name);}
 }finally{await dir.close();}
 return {names,truncated};
}
// FreeDesktop §7: cached allocated bytes are a hint, never live size.
function parseDirectorySizes(input){
 const result=new Map(),repeated=new Set();if(typeof input!=='string'||Buffer.byteLength(input)>CACHE_MAX)return result;
 const lines=input.split('\n');if(lines.length>LIMIT+1)return result;
 for(const line of lines){if(!line)continue;const m=/^(\d{1,20}) (\d{1,20}) (.+)$/.exec(line);if(!m)continue;
  let name;try{name=decodeURIComponent(m[3]);}catch{continue;}
  // A percent-encoded direct child only. No path resolution from this file.
  if(!name||name==='.'||name==='..'||name.includes('/')||/[\x00-\x1f\x7f\ufffd]/.test(name)||Buffer.byteLength(name)>255)continue;
  const bytes=Number(m[1]),seconds=BigInt(m[2]);if(!Number.isSafeInteger(bytes)||bytes<0||seconds>BigInt(Number.MAX_SAFE_INTEGER))continue;
  if(result.has(name)||repeated.has(name)){repeated.add(name);result.delete(name);continue;}
  result.set(name,{bytes,seconds:String(seconds)});
 }
 return result;
}
async function readDirectorySizes(root,expectedDev=null){
 const p=path.join(fdPath(root),'directorysizes');let h;
 try{const before=await lstatExact(p);if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.uid!==process.getuid()||(expectedDev!==null&&before.devExact!==expectedDev)||before.size<0||before.size>CACHE_MAX)return null;
  h=await fs.open(p,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);if(!sameRevision(before,await handleStatExact(h)))return null;
  const b=Buffer.alloc(before.size+1);let n=0;while(n<b.length){const r=await h.read(b,n,b.length-n,n);if(!r.bytesRead)break;n+=r.bytesRead;}
  if(n!==before.size||!sameRevision(before,await handleStatExact(h))||!sameRevision(before,await lstatExact(p)))return null;
  return {path:p,proof:before,rows:parseDirectorySizes(new TextDecoder('utf-8',{fatal:true}).decode(b.subarray(0,n)))};
 }catch{return null;}finally{if(h)await h.close().catch(()=>{});}
}
async function readMetadata(info,name,base,relativeOnly=false,expectedDev=null){
 const p=path.join(fdPath(info),name+SUFFIX),before=await lstatExact(p);
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size<=0||before.size>INFO_MAX||before.uid!==process.getuid()||(expectedDev!==null&&before.devExact!==expectedDev))throw err();
 const h=await fs.open(p,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{if(!sameRevision(before,await handleStatExact(h)))throw err();const b=Buffer.alloc(before.size+1);let got=0;
  while(got<b.length){const r=await h.read(b,got,b.length-got,got);if(!r.bytesRead)break;got+=r.bytesRead;}
  if(got!==before.size||!sameRevision(before,await handleStatExact(h))||!sameRevision(before,await lstatExact(p)))throw err();
  const meta=decodeInfo(new TextDecoder('utf-8',{fatal:true}).decode(b.subarray(0,got)),base,{relativeOnly});return meta?{...meta,infoMtimeSeconds:String(BigInt(before.mtimeNsExact)/1000000000n)}:null;
 }finally{await h.close();}
}
async function reviewLinuxTrash(options,{base=process.env.XDG_DATA_HOME||path.join(os.homedir(),'.local/share'),now=Date.now(),volumeRoot=null,expectedDev=null,guard=null}={}){
 if(!path.isAbsolute(base))throw err();base=path.normalize(base);
 const rootPath=volumeRoot||path.join(base,'Trash'),handles=[],dirProofs=[];
 async function openDir(p,expected){
  const h=await fs.open(p,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_DIRECTORY);handles.push(h);
  const st=await handleStatExact(h);if(!st.isDirectory()||st.uid!==process.getuid()||(expected&&!sameIdentity(expected,st))||(expectedDev!==null&&st.devExact!==expectedDev))throw err();
  dirProofs.push({h,st,p});return h;
 }
 try{
  let rootStat;try{rootStat=await lstatExact(rootPath);}catch(e){if(e.code==='ENOENT')return{supported:false,reason:volumeRoot?'此本机卷未找到该用户回收站。':'未找到本机主回收站；其他磁盘或桌面回收站的容量未知。'};throw e;}
  if(guard)await guard();
  const parents=await checkedParent(rootPath),root=await openDir(rootPath,rootStat);
  const files=await openDir(path.join(fdPath(root),'files')),info=await openDir(path.join(fdPath(root),'info'));
  const f=await boundedNames(files),i=await boundedNames(info),infoSet=new Set(i.names),rows=[],directoryCache=await readDirectorySizes(root,expectedDev),cacheHints=[];
  let knownTotal=0,unknownSize=0,unknownCount=0,orphans=0,unstable=false;
  const cutoff=now-options.days*86400000;
  for(const name of f.names){
   let st,meta=null,bytes=null,directoryCachedBytes=null;
   try{
    st=await lstatExact(path.join(fdPath(files),name));
    if(expectedDev!==null&&st.devExact!==expectedDev)throw err();
    if(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&Number.isSafeInteger(st.size)&&st.size>=0)bytes=st.size;
    if(infoSet.has(name+SUFFIX))meta=await readMetadata(info,name,base,!!volumeRoot,expectedDev);else if(!i.truncated)orphans++;
    if(!sameRevision(st,await lstatExact(path.join(fdPath(files),name))))throw err();
    if(st.isDirectory()&&!st.isSymbolicLink()&&meta?.infoMtimeSeconds&&directoryCache){const hint=directoryCache.rows.get(name);if(hint&&hint.seconds===meta.infoMtimeSeconds){directoryCachedBytes=hint.bytes;cacheHints.push({bytes:hint.bytes,old:Number.isFinite(meta.deleted)&&meta.deleted>=0&&meta.deleted<=cutoff});}}
   }catch{unstable=true;meta=null;bytes=null;}
   if(bytes===null)unknownSize++;else if(knownTotal!==null)knownTotal=add(knownTotal,bytes);
   if(!meta?.name||!Number.isFinite(meta.deleted)||meta.deleted<0||meta.deleted>now){unknownCount++;continue;}
   if(meta.deleted<=cutoff)rows.push({name:meta.name,from:meta.from,deleted:new Date(meta.deleted).toISOString(),bytes,directoryCachedBytes,directory:st?.isDirectory()===true,older:true,unavailable:false});
  }
  const filesSet=new Set(f.names);if(!f.truncated)orphans+=i.names.filter(n=>n.endsWith(SUFFIX)&&!filesSet.has(n.slice(0,-SUFFIX.length))).length;
  await recheck(parents);if(guard)await guard();
  for(const {h,st,p} of dirProofs){if(!sameIdentity(st,await lstatExact(p)))throw err();if(!sameRevision(st,await handleStatExact(h)))unstable=true;}
  let cacheValid=false;
  if(directoryCache&&!unstable&&!f.truncated&&!i.truncated){try{cacheValid=sameRevision(directoryCache.proof,await lstatExact(directoryCache.path));}catch{}}
  if(!cacheValid){for(const row of rows)row.directoryCachedBytes=null;cacheHints.length=0;}
  let cachedDirectoryBytes=0,cachedOldDirectoryBytes=0;for(const hint of cacheHints){if(cachedDirectoryBytes!==null)cachedDirectoryBytes=add(cachedDirectoryBytes,hint.bytes);if(hint.old&&cachedOldDirectoryBytes!==null)cachedOldDirectoryBytes=add(cachedOldDirectoryBytes,hint.bytes);}
  const complete=!f.truncated&&!i.truncated&&!unstable&&orphans===0&&unknownCount===0;
  const limitBytes=Math.round(options.limitGB*1024**3),totalBytes=complete&&unknownSize===0?knownTotal:null;
  let knownOldBytes=0;for(const item of rows)if(item.bytes!==null&&knownOldBytes!==null)knownOldBytes=add(knownOldBytes,item.bytes);
  return{supported:true,scope:volumeRoot?'Linux 所选本机卷回收站（独立范围）':'Linux 用户主回收站（不含其他磁盘）',canOpen:false,observedAt:new Date(now).toISOString(),totalCount:complete?f.names.length:null,totalBytes,knownTotalBytes:knownTotal,cachedDirectoryBytes:cacheHints.length?cachedDirectoryBytes:null,cachedOldDirectoryBytes:cacheHints.some(x=>x.old)?cachedOldDirectoryBytes:null,cachedDirectoryCount:cacheHints.length,unknownTotalSize:unknownSize,limitBytes,overLimit:totalBytes!==null?totalBytes>limitBytes:knownTotal!==null&&knownTotal>limitBytes?true:null,scanned:f.names.length,complete,changed:unstable,unknownCount,orphanCount:orphans,knownOldBytes,unknownOldSize:rows.filter(x=>x.bytes===null).length,candidates:rows.sort((a,b)=>a.deleted.localeCompare(b.deleted)||a.name.localeCompare(b.name)),days:options.days};
 }catch(e){if(e.code==='RECYCLE_REVIEW_UNAVAILABLE')throw e;throw err();}
 finally{for(const h of handles.reverse())await h.close().catch(()=>{});}
}
module.exports={reviewLinuxTrash,decodeInfo,parseDirectorySizes};
