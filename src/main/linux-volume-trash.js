'use strict';
// Explicit single local mount, both FreeDesktop per-user trash locations.
// No enumeration of other users, no mounts, writes, removal, content reads,
// remote filesystem traversal or use of an unverified arbitrary directory.
const fs=require('node:fs/promises'),path=require('node:path'),{constants}=require('node:fs');
const {lstatExact}=require('./exact-stat'),{sameIdentity}=require('./safe-install'),{checkedParent,recheck}=require('./verified-copy'),{reviewLinuxTrash}=require('./linux-trash-review');
const LOCAL=new Set(['ext2','ext3','ext4','xfs','btrfs','f2fs','tmpfs','zfs']),MAX=2*1024*1024;
const deny=()=>Object.assign(Error('回收站：只支持明确选择、经过核验的本机卷根目录；网络盘、绑定挂载和未知状态不读取。'),{code:'RECYCLE_REVIEW_UNAVAILABLE'});
function parseMount(line){
 const split=line.split(' - ');if(split.length!==2)return null;
 const a=split[0].split(' '),b=split[1].split(' ');if(a.length<6||b.length<3||!/^\d+$/.test(a[0])||!/^\d+:\d+$/.test(a[2]))return null;
 const decoded=a[4].replace(/\\(040|011|012|134)/g,(_,s)=>String.fromCharCode(parseInt(s,8)));
 if(!path.posix.isAbsolute(decoded)||path.posix.normalize(decoded)!==decoded||/[\x00-\x1f\x7f]/.test(decoded))return null;
 return {id:a[0],device:a[2],root:a[3],mount:decoded,type:b[0]};
}
function selectedMount(file,raw){
 if(typeof file!=='string'||!path.posix.isAbsolute(file)||path.posix.normalize(file)!==file||file==='/'||/[\x00-\x1f\x7f]/.test(file)||Buffer.byteLength(raw)>MAX)throw deny();
 const mounts=raw.split('\n').map(parseMount).filter(Boolean),matches=mounts.filter(x=>x.mount===file);
 if(matches.length!==1||matches[0].root!=='/'||!LOCAL.has(matches[0].type)||mounts.some(x=>x.id!==matches[0].id&&x.device===matches[0].device))throw deny();return matches[0];
}
async function mountInfo(){
 const h=await fs.open('/proc/self/mountinfo',constants.O_RDONLY);try{const chunks=[];let size=0;for(;;){const b=Buffer.alloc(65536);const n=(await h.read(b,0,b.length,null)).bytesRead;if(!n)break;size+=n;if(size>MAX)throw deny();chunks.push(b.subarray(0,n));}return new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));}finally{await h.close();}
}
async function optional(file){try{return await lstatExact(file);}catch(e){if(e.code==='ENOENT')return null;throw e;}}
async function reviewSelectedLocalVolume(file,options,{readMountInfo=mountInfo,now=Date.now()}={}){
 if(process.platform!=='linux'||typeof process.getuid!=='function')throw deny();
 const before=selectedMount(file,await readMountInfo()),mountStat=await lstatExact(file),parents=await checkedParent(path.join(file,'anchor'));
 if(!mountStat.isDirectory()||mountStat.isSymbolicLink()||!mountStat.devExact)throw deny();
 // Bind kernel mount device to native stat's exact dev encoding (Linux dev_t).
 const dev=BigInt(mountStat.devExact),major=((dev>>8n)&0xfffn)|((dev>>32n)&0xfffff000n),minor=(dev&0xffn)|((dev>>12n)&0xffffff00n);
 if(before.device!==major+':'+minor)throw deny();
 const guard=async()=>{const raw=await readMountInfo(),current=selectedMount(file,raw);if(JSON.stringify(current)!==JSON.stringify(before)||!sameIdentity(mountStat,await lstatExact(file)))throw deny();const shared=path.join(file,'.Trash'),privatePath=path.join(file,'.Trash-'+process.getuid());if(raw.split('\n').map(parseMount).some(x=>x&&[shared,privatePath].some(root=>x.mount===root||x.mount.startsWith(root+'/'))))throw deny();await recheck(parents);};
 await guard();
 const uid=process.getuid(),shared=path.join(file,'.Trash'),privatePath=path.join(file,'.Trash-'+uid),reports=[];
 const sharedStat=await optional(shared);
 async function check(root,label,sharedProof=null){
  await guard();const stat=await optional(root);
  if(!stat)return;
  if(!stat.isDirectory()||stat.isSymbolicLink()||stat.devExact!==mountStat.devExact||stat.uid!==uid||(stat.mode&0o077)!==0){reports.push({supported:false,scope:label,reason:'回收站目录权限、身份或设备无法确认，未读取。'});return;}
  const boundary=async()=>{await guard();if(sharedProof){const current=await lstatExact(shared);if(!sameIdentity(sharedProof,current)||!(current.mode&0o1000)||current.isSymbolicLink())throw deny();}const current=await lstatExact(root);if(!sameIdentity(stat,current)||(current.mode&0o077)!==0)throw deny();};
  try{await boundary();const value=await reviewLinuxTrash(options,{base:file,volumeRoot:root,expectedDev:mountStat.devExact,guard:boundary,now});reports.push({...value,scope:label});}catch{reports.push({supported:false,scope:label,reason:'检查期间卷或回收站状态无法确认，未提供结果。'});}
 }
 if(sharedStat){if(sharedStat.isDirectory()&&!sharedStat.isSymbolicLink()&&sharedStat.devExact===mountStat.devExact&&(sharedStat.mode&0o1000))await check(path.join(shared,String(uid)),'所选本机卷 · 共享回收站中的当前用户目录',sharedStat);
 else reports.push({supported:false,scope:'所选本机卷 · 共享回收站',reason:'共享目录缺少可信 sticky 位或不是普通同卷目录，未读取。'});}
 await check(privatePath,'所选本机卷 · 当前用户独立回收站');await guard();
 return {volume:true,scope:'所选本机卷回收站（分开显示，不合计）',reports,reason:reports.length?'':'本机卷没有发现当前用户的回收站；不创建任何目录。',canOpen:false};
}
module.exports={parseMount,selectedMount,reviewSelectedLocalVolume};
