'use strict';
// Explicit, reversible local archive of an independently rechecked residual
// candidate. Never uninstalls, stops apps, or permanently removes public data.
const path=require('node:path'),{randomUUID}=require('node:crypto');
const fs=require('./filesystem'),{sameIdentity,optionalStat,hasExactIdentity}=require('./safe-install');
const {checkedParent,recheck,finalizeVerifiedCopy}=require('./verified-copy'),{contains,intersectsProtected}=require('./sync-protection');
const {hasRecoveryPath}=require('./temporary-files'),{samePath}=require('../shared/path-key');
const {equalSnapshot}=require('./directory-tree'),{execute}=require('./organizer'),taskHistory=require('../shared/task-history');
const {readAttributes,isStrictUnknown,isOnlineOnly}=require('./cloud-files');
const fail=m=>Error('应用残留归档：'+m);
const intersects=(a,b)=>contains(a,b)||contains(b,a);
async function localTreeCheck(file,platform=process.platform){
 if(platform!=='win32')return;
 const attrs=await readAttributes([file]);if(attrs.length!==1||isStrictUnknown(attrs[0])||isOnlineOnly(attrs[0]))throw fail('目录含未知、重解析或仅在线文件，保留原件');
}
class AppSweepArchive{
 constructor({review,history,saveHistory,broadcast=()=>{},protectedRoots=()=>[],privateRoots=()=>[],watchRoots=()=>[],treeCheck=localTreeCheck,fileSystem=fs,progress=()=>{}}){Object.assign(this,{review,history,saveHistory,broadcast,protectedRoots,privateRoots,watchRoots,treeCheck,fileSystem,progress});this.plans=new Map();}
 guard(source,folder){
  if(typeof folder!=='string'||!path.isAbsolute(folder)||path.resolve(folder)!==folder||folder===path.parse(folder).root||hasRecoveryPath(folder)||hasRecoveryPath(source)||intersects(source,folder))throw fail('请选择独立、具体的本机归档目录');
  const blocked=[...this.privateRoots(),...this.watchRoots()].filter(p=>typeof p==='string'&&path.isAbsolute(p));
  if(blocked.some(p=>intersects(p,source)||intersects(p,folder))||intersectsProtected(source,this.protectedRoots())||intersectsProtected(folder,this.protectedRoots())||this.review.roots.some(p=>intersects(p,folder)))throw fail('同步、系统、应用私有或监控目录不允许归档');
 }
 async folderProof(folder){const chain=await checkedParent(path.join(folder,'_')),st=await this.fileSystem.lstat(folder);if(!st.isDirectory()||st.isSymbolicLink()||!hasExactIdentity(st))throw fail('归档目录身份不可核验');await recheck(chain);return st;}
 async prepare(token,folder,confirmed){
  if(confirmed!==true)throw fail('先确认已关闭该应用并愿意读取目录元数据');
  const candidate=await this.review.assertCandidate(token);this.guard(candidate.file,folder);const dest=await this.folderProof(folder),source=await this.fileSystem.lstat(candidate.file);
  if(!sameIdentity(source,candidate.identity)||source.birthtimeNsExact!==candidate.identity.birthtimeNsExact||source.devExact!==dest.devExact)throw fail('只允许原件同卷的本机归档');
  const target=path.join(folder,path.basename(candidate.file));if(await optionalStat(this.fileSystem,target))throw fail('目标同名，不覆盖，请选择其他目录');
  await this.treeCheck(candidate.file);const tree=await this.fileSystem.treeSnapshot(candidate.file);
  if(tree.length>10000||tree.some(x=>x.kind==='file'&&(!Number.isSafeInteger(x.size)||x.size<0)))throw fail('超出安全归档上限');
  const bytes=tree.reduce((n,x)=>n+(x.kind==='file'?x.size:0),0);if(!Number.isSafeInteger(bytes)||bytes>5*1024**3)throw fail('超出5GB单次安全归档上限');
  const now=Date.now();for(const [id,p] of this.plans)if(p.expires<now)this.plans.delete(id);while(this.plans.size>=8)this.plans.delete(this.plans.keys().next().value);
  const planId=randomUUID();this.plans.set(planId,{token,candidate,folder,dest,tree,target,expires:now+120000});return {planId,source:candidate.file,target,entries:tree.length,bytes,name:candidate.name};
 }
 async confirm(planId,confirmed){
  const p=this.plans.get(String(planId));this.plans.delete(String(planId));if(confirmed!==true||!p||p.expires<Date.now())throw fail('确认或计划无效，请重新预览');
  const validate=async()=>{
   this.guard(p.candidate.file,p.folder);const c=await this.review.assertCandidate(p.token);if(!samePath(c.file,p.candidate.file)||!sameIdentity(c.identity,p.candidate.identity)||c.identity.birthtimeNsExact!==p.candidate.identity.birthtimeNsExact)throw fail('候选已变化');
   const currentDest=await this.folderProof(p.folder);if(!sameIdentity(p.dest,currentDest)||p.dest.birthtimeNsExact!==currentDest.birthtimeNsExact)throw fail('归档目录已被替换');
   await this.treeCheck(c.file);if(!equalSnapshot(p.tree,await this.fileSystem.treeSnapshot(c.file)))throw fail('应用资料目录发生变化，保留原件');
  };
  await validate();if(await optionalStat(this.fileSystem,p.target))throw fail('目标已被占用，不覆盖');
  const moved=await execute({source:p.candidate.file,target:p.target,action:'move',directory:true,conflictPolicy:'skip'},validate,null,this.progress);
  if(moved.skipped||!moved.undoFingerprint||moved.target!==p.target)throw fail('归档未完成，请查看恢复中心');
  const row={...moved,id:randomUUID(),ruleName:'手动应用残留归档',appSweepArchive:true,appSweepName:p.candidate.name,time:new Date().toISOString()};
  taskHistory.stamp([row],{id:randomUUID(),label:'手动应用残留归档',startedAt:row.time});this.history().unshift(row);
  await this.saveHistory();const cleanup=await finalizeVerifiedCopy(moved);this.broadcast();
  return {record:row,warning:cleanup?.complete===false?'已归档，但恢复中心仍保留原件：'+cleanup.reason:''};
 }
}
module.exports={AppSweepArchive,localTreeCheck};
