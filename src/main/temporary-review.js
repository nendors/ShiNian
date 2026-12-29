'use strict';
// Read-only inventory of explicitly selected, aged download fragments.
// Age or extension never proves a file can be deleted. No body reads,
// auto-cleanup, recursion, link traversal, or cloud-provider database access.
const path=require('node:path'),fs=require('node:fs/promises'),{randomUUID}=require('node:crypto');
const {lstatExact}=require('./exact-stat'),{sameRevision,sameIdentity,hasExactIdentity}=require('./safe-install');
const {checkedParent,recheck}=require('./verified-copy'),{intersectsProtected,protectionContains}=require('./sync-protection');
const {hasRecoveryPath}=require('./temporary-files');
const {readAttributes,isStrictUnknown,isOnlineOnly}=require('./cloud-files');
const PAGE=30,MAX=10000,MAX_MS=20000,TTL=300000,DAY=86400000;
const fail=m=>Error('未完成下载检查：'+m);
const candidateName=s=>typeof s==='string'&&!s.startsWith('.')&&!s.startsWith('~$')&&/\.(?:crdownload|part|partial|download|opdownload|filepart)$/i.test(s)&&!/[\x00-\x1f\x7f]/.test(s);
function daysOf(raw){if(!Number.isInteger(raw)||raw<7||raw>3650)throw fail('保留天数须为7至3650的整数');return raw;}
async function localOnly(files){if(process.platform!=='win32')return files.map(()=>true);const rows=await readAttributes(files,{recursiveDirectories:false,timeoutMs:5000});return files.map((_,i)=>rows.length===files.length&&!isStrictUnknown(rows[i])&&!isOnlineOnly(rows[i]));}
function validRegular(s){return s?.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&hasExactIdentity(s)&&Number.isSafeInteger(s.size)&&s.size>=0&&Number.isFinite(s.mtimeMs)&&Number.isFinite(s.ctimeMs);}
function stillAged(s,now,days){const stamp=Math.max(s.mtimeMs,s.ctimeMs);return stamp>0&&stamp<=now-days*DAY;}
class TemporaryReview {
 constructor({protectedRoots=()=>[],privateRoots=()=>[],residency=localOnly,now=Date.now,progress=()=>{}}={}){Object.assign(this,{protectedRoots,privateRoots,residency,now,progress});this.result=null;}
 guard(file,root=false){
  if(typeof file!=='string'||!path.isAbsolute(file)||path.resolve(file)!==file||file===path.parse(file).root||hasRecoveryPath(file)||require('./temporary-files').isGraphPath(file)||intersectsProtected(file,this.protectedRoots())||
  this.privateRoots().some(p=>typeof p==='string'&&path.isAbsolute(p)&&(protectionContains(p,file)||(root&&protectionContains(file,p)))))throw fail('不检查磁盘根、同步保护、恢复事务或应用/系统私有目录');
 }
 async rootProof(root){this.guard(root,true);const parents=await checkedParent(path.join(root,'_')),st=await lstatExact(root);if(!st.isDirectory()||st.isSymbolicLink()||!hasExactIdentity(st))throw fail('所选目录身份不可核验');await recheck(parents);if((await this.residency([root]))?.[0]!==true)throw fail('目录仅在线或状态未知');await recheck(parents);this.guard(root,true);return{st,parents};}
 async scan(root,rawDays){
  this.result=null;const days=daysOf(rawDays),started=this.now(),proof=await this.rootProof(root),rows=[];let visited=0,skipped=0,truncated=false;
  const deadline=Date.now()+MAX_MS,dir=await fs.opendir(root);
  for await(const entry of dir){
   if(Date.now()>=deadline||visited>=MAX){truncated=true;break;}visited++;
   if(visited%100===0)this.progress('正在检查未完成下载…',{phase:'listing',source:root,processed:visited,total:null});
   if(!candidateName(entry.name)||!entry.isFile()||entry.isSymbolicLink())continue;
   const file=path.join(root,entry.name);
   try{this.guard(file);const st=await lstatExact(file);if(!validRegular(st)||st.devExact!==proof.st.devExact){skipped++;continue;}if(stillAged(st,started,days))rows.push({file,st});}
   catch{skipped++;}
  }
  // No content opens; check cloud attributes in bounded batches. Unknown
  // residency never qualifies, nor does a file that changed after discovery.
  const eligible=[];for(let i=0;i<rows.length;i+=32){
   if(Date.now()>=deadline){truncated=true;break;}
   const group=rows.slice(i,i+32);let local;
   try{local=await this.residency(group.map(x=>x.file));}catch{skipped+=group.length;continue;}
   if(!Array.isArray(local)||local.length!==group.length){skipped+=group.length;continue;}
   for(let n=0;n<group.length;n++){
    const {file,st}=group[n];try{this.guard(file);const current=await lstatExact(file);if(local[n]!==true||!sameRevision(st,current)||!validRegular(current)||!stillAged(current,started,days)){skipped++;continue;}eligible.push({token:randomUUID(),file,st});}catch{skipped++;}
   }
  }
  this.guard(root,true);await recheck(proof.parents);const after=await this.rootProof(root);if(!sameIdentity(proof.st,after.st)||proof.st.birthtimeNsExact!==after.st.birthtimeNsExact)throw fail('扫描期间目录已被替换，请重新选择');
  eligible.sort((a,b)=>Math.max(a.st.mtimeMs,a.st.ctimeMs)-Math.max(b.st.mtimeMs,b.st.ctimeMs)||a.file.localeCompare(b.file));
  this.result={token:randomUUID(),root,proof:proof.st,rows:eligible,days,visited,skipped,truncated,expires:this.now()+TTL,checkedAt:new Date(started).toISOString()};return this.page(this.result.token,0);
 }
 current(token){const r=this.result;if(!r||r.token!==token||this.now()>r.expires)throw fail('检查结果已过期，请重新选择目录');return r;}
 page(token,offset=0){const r=this.current(token);if(!Number.isSafeInteger(offset)||offset<0||offset>MAX)throw fail('分页无效');return {token:r.token,root:r.root,days:r.days,visited:r.visited,skipped:r.skipped,truncated:r.truncated,count:r.rows.length,checkedAt:r.checkedAt,offset,nextOffset:offset+PAGE<r.rows.length?offset+PAGE:null,rows:r.rows.slice(offset,offset+PAGE).map(x=>({token:x.token,name:path.basename(x.file),size:x.st.size,modified:x.st.mtimeMs,changed:x.st.ctimeMs}))};}
 async locate(token,rowToken){const r=this.current(token),row=r.rows.find(x=>x.token===rowToken);if(!row)throw fail('没有该候选');const proof=await this.rootProof(r.root);if(!sameIdentity(proof.st,r.proof)||proof.st.birthtimeNsExact!==r.proof.birthtimeNsExact)throw fail('目录已被替换，请重新检查');
  this.guard(row.file);const st=await lstatExact(row.file);if(!validRegular(st)||!sameRevision(st,row.st)||(await this.residency([row.file]))?.[0]!==true||!stillAged(st,this.now(),r.days))throw fail('候选已改变或状态未知，保留原文件');
  await recheck(proof.parents);this.guard(row.file);if(!sameRevision(st,await lstatExact(row.file)))throw fail('候选已改变，请重新检查');this.current(token);return row.file;
 }
}
module.exports={TemporaryReview,candidateName,daysOf,validRegular,stillAged};
