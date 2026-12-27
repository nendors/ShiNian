'use strict';
// User-configured trash rule: verify the source and isolate its exact inode
// first. The system recycle API is called only after the history is durable.
const path=require('node:path'),{randomUUID}=require('node:crypto');
const fs=require('./filesystem'),{registerRecovery,markRecovery}=require('./recovery-registry');
const {proofOf}=require('./recovery-format'),{sameRevision,sameIdentity,optionalStat,changedError}=require('./safe-install');
const {checkedParent,recheck,matchesProof}=require('./verified-copy'),quarantine=require('./private-quarantine');
const {equalSnapshot,verifyCountEvidence}=require('./directory-tree');
async function prepareRuleTrash(source,validateSource,ruleEvidence=null){
 if(require('./cloud-files').macCloudProtected(source))throw Error('macOS系统云目录禁止自动回收');
 const parents=await checkedParent(source),st=await fs.lstat(source);
 if(st.isSymbolicLink()||(!st.isFile()&&!st.isDirectory())||parents.at(-1).st.dev!==st.dev)throw changedError(source);
 if(validateSource)await validateSource();
 const tree=st.isDirectory()?await fs.treeSnapshot(source):null;verifyCountEvidence({source,ruleEvidence},tree);
 const fingerprint=await fs.fingerprint(source);
 if(tree&&!equalSnapshot(tree,await fs.treeSnapshot(source)))throw changedError(source);
 if(validateSource)await validateSource();
 if(!sameRevision(st,await optionalStat(fs,source)))throw changedError(source);
 const id=randomUUID(),operation='rule-trash',root=path.join(path.dirname(source),'.shinian-rule-trash-'+id),retired=path.join(root,'retired'),quarantined=path.join(retired,path.basename(source)),journal=path.join(root,'RECOVERY.json');
 await fs.mkdir(root,{mode:0o700});const rootStat=await fs.lstat(root);let registration;
 try{
  registration=await registerRecovery({id,operation,root,journal,source,quarantined,sourceProof:proofOf(st)});
  await fs.writeFile(journal,JSON.stringify({version:2,transactionId:id,operation,source,quarantined},null,2),{flag:'wx',mode:0o600});const journalStat=await fs.lstat(journal);
  await fs.mkdir(retired,{mode:0o700});const retiredStat=await fs.lstat(retired);
  if(registration&&!await markRecovery(registration,'stage-verified',{fingerprint,note:'已核验规则回收来源完整内容'}))throw Error('回收核验登记未保存');
  if(registration&&!await markRecovery(registration,'source-cleanup-started'))throw Error('回收隔离登记未保存');
  if(validateSource)await validateSource();
  const isolated=await quarantine.isolate(source,quarantined,st,async()=>{await recheck(parents);if(!sameIdentity(rootStat,await optionalStat(fs,root))||!sameIdentity(retiredStat,await optionalStat(fs,retired)))throw changedError(root);});
  if(await fs.fingerprint(quarantined)!==fingerprint)throw changedError(quarantined);
  await markRecovery(registration,'source-cleanup-finished',{fingerprint,note:'规则回收项目已隔离，历史保存前不进入系统回收站'});
  return {id:registration,source,root,retired,quarantined,rootProof:proofOf(rootStat),retiredProof:proofOf(retiredStat),journalProof:proofOf(journalStat),quarantinedProof:proofOf(isolated.stat),fingerprint,warning:isolated.warning};
 }catch(error){error.code='SOURCE_CLEANUP_FAILED';error.retainedTarget=root;error.message+='；已保留规则回收事务，请核对恢复登记：'+root;await markRecovery(registration,'recovery-required',{note:error.message});throw error;}
}
async function finalizeRuleTrash(data,trash){
 if(!data)return{complete:false,reason:'缺少规则回收凭据'};
 if(data.id&&!await markRecovery(data.id,'history-saved'))return{complete:false,reason:'历史阶段未持久登记，保留原件'};
 try{
  require('./cloud-files').assertMacCloudOutside(data.source,data.root,data.retired,data.quarantined);
  if(typeof trash!=='function')throw Error('系统回收接口不可用');
  const {source,root,retired,quarantined}=data,journal=path.join(root,'RECOVERY.json');
  const parents=await checkedParent(source);
  if(retired!==path.join(root,'retired')||quarantined!==path.join(retired,path.basename(source)))throw changedError(root);
  const [r,p,j,st]=await Promise.all([fs.lstat(root),fs.lstat(retired),fs.lstat(journal),fs.lstat(quarantined)]);
  if(!matchesProof(r,data.rootProof)||!matchesProof(p,data.retiredProof)||!matchesProof(j,data.journalProof)||!matchesProof(st,data.quarantinedProof))throw changedError(root);
  const tree=st.isDirectory()?await fs.treeSnapshot(quarantined):null;
  if(await fs.fingerprint(quarantined)!==data.fingerprint||!sameRevision(st,await optionalStat(fs,quarantined))||(tree&&!equalSnapshot(tree,await fs.treeSnapshot(quarantined))))throw changedError(quarantined);
  await recheck(parents);
  if(!matchesProof(await fs.lstat(root),data.rootProof)||!matchesProof(await fs.lstat(retired),data.retiredProof))throw changedError(root);
  await trash(quarantined);if(await optionalStat(fs,quarantined))throw changedError(quarantined);
  if(!matchesProof(await fs.lstat(retired),data.retiredProof)||!matchesProof(await fs.lstat(journal),data.journalProof)||!matchesProof(await fs.lstat(root),data.rootProof))throw changedError(root);
  await fs.rmdir(retired);await fs.unlink(journal);await fs.rmdir(root);await markRecovery(data.id,'completed');return{complete:true};
 }catch(error){await markRecovery(data.id,'cleanup-pending',{note:error.message});return{complete:false,reason:error.message};}
}
module.exports={prepareRuleTrash,finalizeRuleTrash};
