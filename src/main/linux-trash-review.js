'use strict';
// Read-only FreeDesktop home trash inventory. No trashed payload read,
// recursive traversal, original-path access, deletion, or network calls.
const fs=require('node:fs/promises'),{constants}=require('node:fs'),path=require('node:path'),os=require('node:os');
const {lstatExact,handleStatExact}=require('./exact-stat'),{sameRevision,sameIdentity}=require('./safe-install'),{checkedParent,recheck}=require('./verified-copy');
const LIMIT=2000,INFO_MAX=16384,SUFFIX='.trashinfo';
const fdPath=h=>'/proc/self/fd/'+h.fd;
const err=()=>Object.assign(Error('不能安全读取本机回收站元数据'),{code:'RECYCLE_REVIEW_UNAVAILABLE'});
const text=(s,max)=>typeof s==='string'?s.replace(/[\x00-\x1f\x7f]/g,'').slice(0,max):'';
const add=(a,b)=>Number.isSafeInteger(a+b)?a+b:null;
function decodeInfo(s,base){
 const lines=s.split(/\r?\n/);if(lines[0]!=='[Trash Info]')return null;
 let file,when;
 for(const l of lines.slice(1)){if(l.startsWith('Path=')&&file===undefined)file=l.slice(5);if(l.startsWith('DeletionDate=')&&when===undefined)when=l.slice(13);}
 try{file=decodeURIComponent(file??'');}catch{return null;}
 if(!file||/[\x00-\x1f\x7f]/.test(file)||file.split('/').some(x=>x==='..'))return null;
 // FreeDesktop stores POSIX paths regardless of the host running the
 // parser's tests. Never reinterpret a Linux path as a Windows drive path.
 const posix=path.posix;if(typeof base!=='string'||!posix.isAbsolute(base))return null;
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
async function readMetadata(info,name,base){
 const p=path.join(fdPath(info),name+SUFFIX),before=await lstatExact(p);
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size<=0||before.size>INFO_MAX||before.uid!==process.getuid())throw err();
 const h=await fs.open(p,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{if(!sameRevision(before,await handleStatExact(h)))throw err();const b=Buffer.alloc(before.size+1);let got=0;
  while(got<b.length){const r=await h.read(b,got,b.length-got,got);if(!r.bytesRead)break;got+=r.bytesRead;}
  if(got!==before.size||!sameRevision(before,await handleStatExact(h))||!sameRevision(before,await lstatExact(p)))throw err();
  return decodeInfo(new TextDecoder('utf-8',{fatal:true}).decode(b.subarray(0,got)),base);
 }finally{await h.close();}
}
async function reviewLinuxTrash(options,{base=process.env.XDG_DATA_HOME||path.join(os.homedir(),'.local/share'),now=Date.now()}={}){
 if(!path.isAbsolute(base))throw err();base=path.normalize(base);
 const rootPath=path.join(base,'Trash'),handles=[],dirProofs=[];
 async function openDir(p,expected){
  const h=await fs.open(p,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_DIRECTORY);handles.push(h);
  const st=await handleStatExact(h);if(!st.isDirectory()||st.uid!==process.getuid()||(expected&&!sameIdentity(expected,st)))throw err();
  dirProofs.push({h,st,p});return h;
 }
 try{
  let rootStat;try{rootStat=await lstatExact(rootPath);}catch(e){if(e.code==='ENOENT')return{supported:false,reason:'未找到本机主回收站；其他磁盘或桌面回收站的容量未知。'};throw e;}
  const parents=await checkedParent(rootPath),root=await openDir(rootPath,rootStat);
  const files=await openDir(path.join(fdPath(root),'files')),info=await openDir(path.join(fdPath(root),'info'));
  const f=await boundedNames(files),i=await boundedNames(info),infoSet=new Set(i.names),rows=[];
  let knownTotal=0,unknownSize=0,unknownCount=0,orphans=0,unstable=false;
  const cutoff=now-options.days*86400000;
  for(const name of f.names){
   let st,meta=null,bytes=null;
   try{
    st=await lstatExact(path.join(fdPath(files),name));
    if(st.isFile()&&!st.isSymbolicLink()&&Number.isSafeInteger(st.size))bytes=st.size;
    if(infoSet.has(name+SUFFIX))meta=await readMetadata(info,name,base);else if(!i.truncated)orphans++;
    if(!sameRevision(st,await lstatExact(path.join(fdPath(files),name))))throw err();
   }catch{unstable=true;meta=null;bytes=null;}
   if(bytes===null)unknownSize++;else if(knownTotal!==null)knownTotal=add(knownTotal,bytes);
   if(!meta?.name||!Number.isFinite(meta.deleted)||meta.deleted<0||meta.deleted>now){unknownCount++;continue;}
   if(meta.deleted<=cutoff)rows.push({name:meta.name,from:meta.from,deleted:new Date(meta.deleted).toISOString(),bytes,directory:st?.isDirectory()===true,older:true,unavailable:false});
  }
  const filesSet=new Set(f.names);if(!f.truncated)orphans+=i.names.filter(n=>n.endsWith(SUFFIX)&&!filesSet.has(n.slice(0,-SUFFIX.length))).length;
  await recheck(parents);
  for(const {h,st,p} of dirProofs){if(!sameIdentity(st,await lstatExact(p)))throw err();if(!sameRevision(st,await handleStatExact(h)))unstable=true;}
  const complete=!f.truncated&&!i.truncated&&!unstable&&orphans===0&&unknownCount===0;
  const limitBytes=Math.round(options.limitGB*1024**3),totalBytes=complete&&unknownSize===0?knownTotal:null;
  let knownOldBytes=0;for(const item of rows)if(item.bytes!==null&&knownOldBytes!==null)knownOldBytes=add(knownOldBytes,item.bytes);
  return{supported:true,scope:'Linux 用户主回收站（不含其他磁盘）',canOpen:false,observedAt:new Date(now).toISOString(),totalCount:complete?f.names.length:null,totalBytes,knownTotalBytes:knownTotal,unknownTotalSize:unknownSize,limitBytes,overLimit:totalBytes!==null?totalBytes>limitBytes:knownTotal!==null&&knownTotal>limitBytes?true:null,scanned:f.names.length,complete,changed:unstable,unknownCount,orphanCount:orphans,knownOldBytes,unknownOldSize:rows.filter(x=>x.bytes===null).length,candidates:rows.sort((a,b)=>a.deleted.localeCompare(b.deleted)||a.name.localeCompare(b.name)),days:options.days};
 }catch(e){if(e.code==='RECYCLE_REVIEW_UNAVAILABLE')throw e;throw err();}
 finally{for(const h of handles.reverse())await h.close().catch(()=>{});}
}
module.exports={reviewLinuxTrash,decodeInfo};
