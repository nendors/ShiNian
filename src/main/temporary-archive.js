'use strict';
// Explicit two-step manual move to a separate local archive. No automatic
// trash, no deletion based on age; never moves an unverified download.
const path=require('node:path'),{randomUUID}=require('node:crypto');
const fs=require('./filesystem'),{lstatExact}=require('./exact-stat'),{sameRevision,sameIdentity,optionalStat,hasExactIdentity}=require('./safe-install');
const {checkedParent,recheck,assertDirectoryChain,executeVerifiedCopy,finalizeVerifiedCopy}=require('./verified-copy');
const {protectionContains}=require('./sync-protection'),{hasRecoveryPath}=require('./temporary-files'),{validRegular,candidateName}=require('./temporary-review');
const taskHistory=require('../shared/task-history');
const fail=m=>Error('下载碎片归档：'+m);
const intersects=(a,b)=>protectionContains(a,b)||protectionContains(b,a);
const MAX=512*1024*1024;
class TemporaryArchive{
 constructor({review,history,saveHistory,watchRoots=()=>[],broadcast=()=>{},progress=()=>{},now=Date.now}){Object.assign(this,{review,history,saveHistory,watchRoots,broadcast,progress,now});this.plans=new Map();}
 guard(source,folder){
  this.review.guard(folder,true);this.review.guard(source);
  if(hasRecoveryPath(source)||intersects(path.dirname(source),folder)||this.watchRoots().some(p=>typeof p==='string'&&path.isAbsolute(p)&&intersects(p,folder)))throw fail('选择独立归档目录，不能位于下载目录、监控目录、同步或私有路径内');
 }
 async destProof(folder){return (await this.review.rootProof(folder)).st;}
 async prepare(token,rowToken,folder,confirmed){
  if(confirmed!==true)throw fail('请先明确关闭相关下载程序，并确认仅预览');
  const r=this.review.current(token),candidate=r.rows.find(x=>x.token===rowToken);if(!candidate)throw fail('候选已失效');
  const source=await this.review.locate(token,rowToken),st=await lstatExact(source);if(!validRegular(st)||!sameRevision(st,candidate.st)||st.size>MAX)throw fail('来源变化或超过单次512MiB上限');
  this.guard(source,folder);const dest=await this.destProof(folder);if(!hasExactIdentity(dest)||st.devExact!==dest.devExact)throw fail('仅允许同卷本机归档');
  const target=path.join(folder,path.basename(source));this.review.guard(target);if(await optionalStat(fs,target))throw fail('目标同名，不覆盖');
  // Keep the original snapshot identity and a short-lived, one-time
  // authorization. No content read or write occurs during preparation.
  const now=this.now();for(const [id,p]of this.plans)if(p.expires<now)this.plans.delete(id);while(this.plans.size>=8)this.plans.delete(this.plans.keys().next().value);
  const planId=randomUUID();this.plans.set(planId,{token,rowToken,source,st,folder,dest,target,expires:now+120000});
  return {planId,source,target,bytes:st.size};
 }
 async confirm(planId,confirmed){
  const p=this.plans.get(String(planId));this.plans.delete(String(planId));if(confirmed!==true||!p||p.expires<this.now())throw fail('归档确认或预览已失效');
  const validate=async()=>{
   this.guard(p.source,p.folder);
   // Recheck snapshot role, source identity/content revision, roots,
   // direct residency and target directory identity before actual I/O.
   if(await this.review.locate(p.token,p.rowToken)!==p.source||!sameRevision(p.st,await lstatExact(p.source)))throw fail('下载碎片已变化，保留原件');
   const dest=await this.destProof(p.folder);if(!sameIdentity(dest,p.dest)||dest.birthtimeNsExact!==p.dest.birthtimeNsExact)throw fail('归档目录已被替换，不归档');
  };
  await validate();if(await optionalStat(fs,p.target))throw fail('目标已占用，不覆盖');
  if(process.platform!=='linux')throw require('./safe-install').independentRetirementBlocked();
  // The original and target are independently verified before source
  // quarantine, and only the confirmed private source is retired after
  // durable history. Never use shared-inode fast move for a download fragment.
  const moved=await executeVerifiedCopy({source:p.source,target:p.target,action:'move',conflictPolicy:'skip',directory:false},p.st,validate,null,this.progress,null,{fast:false,requireExistingParent:true});
  if(!moved.undoFingerprint||moved.target!==p.target||moved.skipped)throw fail('归档未完成，请检查恢复中心');
  const row={...moved,id:randomUUID(),ruleName:'手动未完成下载归档',temporaryArchive:true,time:new Date().toISOString()};
  taskHistory.stamp([row],{id:randomUUID(),label:'手动未完成下载归档',startedAt:row.time});
  this.history().unshift(row);await this.saveHistory();const cleanup=await finalizeVerifiedCopy(moved);
  if(cleanup?.custodyRetained||cleanup?.complete===false){row.custodyRetention=moved.custodyRetention;row.cleanupWarning=moved.cleanupWarning;if(moved.retainedTarget)row.retainedTarget=moved.retainedTarget;await this.saveHistory();}
  this.broadcast();
  return {record:row,warning:cleanup?.custodyRetained?cleanup.reason:cleanup?.complete===false?'已归档，但恢复中心仍保留原件：'+cleanup.reason:''};
 }
}
async function reverseTemporaryArchive(item,confirmUnchanged){
 if(process.platform!=='linux')throw require('./safe-install').independentRetirementBlocked();
 const d=item.copyRecovery,{source,target}=item;
 if(item.temporaryArchive!==true||d?.custodyMove!==1||!d.multipartBinding||!candidateName(path.basename(source))||path.basename(source)!==path.basename(target)||hasRecoveryPath(source)||hasRecoveryPath(target)||intersects(path.dirname(source),path.dirname(target)))throw fail('缺少有效的手动下载归档记录，不能撤销');
 const {record,events}=await require('./recovery-registry').temporaryArchiveRegistration(d.id);
 if(record.source!==source||record.target!==target||record.root!==d.root||record.sourceRoot!==d.sourceRoot||record.quarantined!==d.quarantined||record.custody!==d.custody||JSON.stringify(record.multipartBinding)!==JSON.stringify(d.multipartBinding)||!events.some(e=>e.phase==='source-cleanup-finished'&&e.fingerprint===item.undoFingerprint))throw fail('原事务与历史不一致，保留归档和恢复副本');
 const original=await lstatExact(target);
 if(!validRegular(original)||!sameRevision(original,d.targetProof))throw fail('归档文件身份或版本变化，禁止撤销');
 const guard=async()=>{
  require('./cloud-files').assertMacCloudOutside(source,target);
  if(require('./sync-protection').intersectsProtected(source,require('./cloud-files').syncRoots())||require('./sync-protection').intersectsProtected(target,require('./cloud-files').syncRoots()))throw fail('同步保护路径禁止撤销');
  await assertDirectoryChain(record.multipartBinding.sourceParents);await assertDirectoryChain(record.multipartBinding.targetParents);
  if(!sameRevision(original,await lstatExact(target)))throw fail('归档文件已变化，禁止撤销');
  await confirmUnchanged();
 };
 await guard();
 if(await optionalStat(fs,source))throw fail('原位置已有同名项目，禁止撤销');
 return executeVerifiedCopy({source:target,target:source,action:'move',conflictPolicy:'skip',directory:false},original,guard,null,undefined,null,{fast:false,requireExistingParent:true});
}
module.exports={TemporaryArchive,reverseTemporaryArchive};
