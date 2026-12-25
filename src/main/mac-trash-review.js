'use strict';
// macOS home Trash metadata only. Finder's deletion date is not reliably
// available via ordinary file stat; never infer it from modification time.
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{constants}=require('node:fs');
const {lstatExact,handleStatExact}=require('./exact-stat'),{sameIdentity,sameRevision}=require('./safe-install'),{checkedParent,recheck}=require('./verified-copy');
const LIMIT=2000;
const unavailable=()=>({supported:false,reason:'无法安全核验 macOS 本机主废纸篓（可能需要系统权限）；其他磁盘及删除日期未知，请通过 Finder 人工核对。'});
async function reviewMacTrash(options,{root=path.join(os.homedir(),'.Trash'),now=Date.now()}={}){
 let handle=null,dir=null;
 try{
  if(typeof root!=='string'||!path.isAbsolute(root)||path.basename(root)!=='.Trash')return unavailable();
  const parents=await checkedParent(root),before=await lstatExact(root);
  if(!before.isDirectory()||before.isSymbolicLink()||typeof process.getuid!=='function'||before.uid!==process.getuid())return unavailable();
  handle=await fs.open(root,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_DIRECTORY);
  if(!sameRevision(before,await handleStatExact(handle)))return unavailable();
  dir=await fs.opendir(root);let scanned=0,knownTotalBytes=0,unknownTotalSize=0,changed=false,truncated=false;
  for(;;){const row=await dir.read();if(!row)break;if(scanned===LIMIT){truncated=true;break;}
   scanned++;if(row.name==='.'||row.name==='..'||row.name.includes('\ufffd')){changed=true;unknownTotalSize++;continue;}
   const file=path.join(root,row.name);
   try{
    const st=await lstatExact(file);
    // Refuse to follow symlinks or traverse directories. No content reads.
    if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.uid!==process.getuid()||!Number.isSafeInteger(st.size)||st.size<0){unknownTotalSize++;continue;}
    if(!sameRevision(st,await lstatExact(file))){changed=true;unknownTotalSize++;continue;}
    if(knownTotalBytes!==null)knownTotalBytes=Number.isSafeInteger(knownTotalBytes+st.size)?knownTotalBytes+st.size:null;
   }catch{changed=true;unknownTotalSize++;}
  }
  await dir.close();dir=null;await recheck(parents);
  const after=await lstatExact(root),fdAfter=await handleStatExact(handle);
  if(!sameIdentity(before,after)||!sameIdentity(before,fdAfter))return unavailable();
  if(!sameRevision(before,after)||!sameRevision(before,fdAfter))changed=true;
  const complete=!truncated&&!changed,totalBytes=complete&&unknownTotalSize===0?knownTotalBytes:null,limitBytes=Math.round(options.limitGB*1024**3);
  return {supported:true,scope:'macOS 用户主废纸篓（不含其他磁盘）',canOpen:false,observedAt:new Date(now).toISOString(),totalCount:complete?scanned:null,totalBytes,knownTotalBytes,unknownTotalSize,limitBytes,overLimit:totalBytes!==null?totalBytes>limitBytes:!changed&&knownTotalBytes!==null&&knownTotalBytes>limitBytes?true:null,scanned,complete,changed,unknownCount:scanned,knownOldBytes:0,unknownOldSize:0,candidates:[],days:options.days,dateEvidence:'unavailable',reason:'Finder 实际删除日期不可可靠读取，所有项目仅提供容量参考，不列为超龄候选。'};
 }catch{return unavailable();}
 finally{if(dir)await dir.close().catch(()=>{});if(handle)await handle.close().catch(()=>{});}
}
module.exports={reviewMacTrash};
