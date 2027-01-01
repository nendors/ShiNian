'use strict';
// Whole directory staging. Only an exclusive native directory rename publishes
// a verified tree; a source directory is quarantined before any deletion.
const path=require('node:path'),{randomUUID}=require('node:crypto');
const fs=require('./filesystem'),{copy}=require('./io-watchdog');
const {registerRecovery,markRecovery,persistRetainedWitness}=require('./recovery-registry'),{proofOf:baseProof}=require('./recovery-format');
const proofOf=st=>({...baseProof(st),birthtimeNsExact:st.birthtimeNsExact,nlink:st.nlink});
const {optionalStat,sameIdentity,sameRevision,changedError,existsError}=require('./safe-install');
const {checkedParent,recheck,assertDirectoryChain,matchesProof,independentRetirementBlocked}=require('./verified-copy');
const {equalSnapshot,verifyCountEvidence}=require('./directory-tree'),quarantine=require('./private-quarantine');

const parentProof=chain=>chain.map(({dir,st})=>({dir,st:{...proofOf(st),birthtimeNsExact:st.birthtimeNsExact}}));
async function verifyRetainedDirectory(item,data){
 const {root,sourceRoot,quarantined}=data,journal=path.join(root,'RECOVERY.json'),staged=path.join(root,'incoming');
 if(!data.sourceParents||!data.targetParents||quarantined!==path.join(sourceRoot,'original'))throw changedError(root);
 const guard=async()=>{await assertDirectoryChain(data.sourceParents);await assertDirectoryChain(data.targetParents);};
 await guard();
 const paths=[[root,data.rootProof],[journal,data.journalProof],[sourceRoot,data.sourceRootProof],[item.target,data.targetProof],[quarantined,data.quarantinedProof]],stats=[];
 for(const [file,proof]of paths){const st=await fs.lstat(file);if(!matchesProof(st,proof))throw changedError(file);stats.push([file,st]);}
 if(sameIdentity(stats[3][1],stats[4][1])||await optionalStat(fs,staged))throw changedError(root);
 const trees=[];
 for(const file of [item.target,quarantined])trees.push([file,await fs.treeSnapshot(file)]);
 for(const [file]of trees)if(await fs.fingerprint(file)!==data.originalFingerprint)throw changedError(file);
 for(const [file,before]of trees)if(!equalSnapshot(before,await fs.treeSnapshot(file)))throw changedError(file);
 await guard();
 for(const [file,st]of stats)if(!sameRevision(st,await optionalStat(fs,file)))throw changedError(file);
 if(JSON.stringify(await fs.readdir(root))!==JSON.stringify(['RECOVERY.json'])||JSON.stringify(await fs.readdir(sourceRoot))!==JSON.stringify(['original']))throw changedError(root);
}
async function cleanupDirectory(item,data){
 const {root,sourceRoot,quarantined}=data,staged=path.join(root,'incoming'),journal=path.join(root,'RECOVERY.json');
 const parents=await checkedParent(item.target);await recheck(parents);
 const [rootStat,journalStat,target]=await Promise.all([fs.lstat(root),fs.lstat(journal),fs.lstat(item.target)]);
 if(!matchesProof(rootStat,data.rootProof)||!matchesProof(journalStat,data.journalProof)||!matchesProof(target,data.targetProof)||await optionalStat(fs,staged))throw changedError(root);
 if(await fs.fingerprint(item.target)!==data.originalFingerprint)throw changedError(item.target);
 if(sourceRoot){
  const sourceParents=await checkedParent(item.source);await recheck(sourceParents);
  const [sourceRootStat,original]=await Promise.all([fs.lstat(sourceRoot),fs.lstat(quarantined)]);
  if(quarantined!==path.join(sourceRoot,'original')||!matchesProof(sourceRootStat,data.sourceRootProof)||!matchesProof(original,data.quarantinedProof))throw changedError(sourceRoot);
  await fs.cleanupPrivateTree(quarantined,item.target,data.quarantinedProof,data.targetProof,data.originalFingerprint);
  if(!matchesProof(await fs.lstat(sourceRoot),data.sourceRootProof))throw changedError(sourceRoot);
  await fs.rmdir(sourceRoot);
 }
 if(!matchesProof(await fs.lstat(root),data.rootProof)||!matchesProof(await fs.lstat(journal),data.journalProof))throw changedError(root);
 await fs.unlink(journal);await fs.rmdir(root);
}
async function executeVerifiedDirectory(item,sourceStat,validateSource,restoreDates,progress,verifyCopy){
 require('./cloud-files').assertMacCloudOutside(item.source,item.target);
 const {source,target}=item,moving=item.action==='move',operation=moving?'verified-move':'verified-copy';
 if(moving&&!require('./recovery-registry').isRecoveryRegistryConfigured())throw independentRetirementBlocked();
 if(!['move','copy'].includes(item.action))throw Error('未知目录动作');
 const parents=await checkedParent(target,true),sourceParents=await checkedParent(source);
 if(moving&&sourceParents.at(-1).st.dev!==sourceStat.dev)throw changedError(source);
 if(await optionalStat(fs,target))throw existsError(target);
 if(validateSource)await validateSource();
 if(!sameRevision(sourceStat,await optionalStat(fs,source)))throw changedError(source);
 const originalTree=await fs.treeSnapshot(source);verifyCountEvidence(item,originalTree);
 const originalFingerprint=await fs.fingerprint(source);
 if(!equalSnapshot(originalTree,await fs.treeSnapshot(source)))throw changedError(source);
 const id=randomUUID(),root=path.join(path.dirname(target),'.shinian-'+operation+'-'+id),staged=path.join(root,'incoming'),journal=path.join(root,'RECOVERY.json');
 const sourceRoot=moving?path.join(path.dirname(source),'.shinian-verified-move-source-'+id):null,quarantined=moving?path.join(sourceRoot,'original'):null;
 await fs.mkdir(root,{mode:0o700});const rootStat=await fs.lstat(root);
 let registration,journalStat;
 try{
  registration=await registerRecovery({id,operation,root,journal,source,target,staged,sourceProof:proofOf(sourceStat),...(moving?{sourceRoot,quarantined}:{})});
  await fs.writeFile(journal,JSON.stringify({version:2,transactionId:id,operation,source,target,staged,...(moving?{sourceRoot,quarantined}:{})},null,2),{flag:'wx',mode:0o600});
  journalStat=await fs.lstat(journal);
  await recheck(parents);await recheck(sourceParents);
  const copied=await copy(source,staged,{progress,exclusive:true});
  let stageStat=await fs.lstat(staged);
  if(!stageStat.isDirectory()||stageStat.isSymbolicLink()||stageStat.devExact!==rootStat.devExact)throw changedError(staged);
  const stageTree=await fs.treeSnapshot(staged);
  if(copied?.fingerprint!==originalFingerprint||await fs.fingerprint(staged)!==originalFingerprint||!equalSnapshot(stageTree,await fs.treeSnapshot(staged)))throw changedError(staged);
  // Date restoration operates only on the private staged path, then verifies
  // tree bytes again. The callback may change metadata but not its identity.
  item.target=staged;if(restoreDates)await restoreDates();
  const currentStage=await fs.lstat(staged);
  if(!sameIdentity(stageStat,currentStage)||await fs.fingerprint(staged)!==originalFingerprint)throw changedError(staged);
  stageStat=currentStage;
  if(validateSource)await validateSource();
  if(!equalSnapshot(originalTree,await fs.treeSnapshot(source))||await fs.fingerprint(source)!==originalFingerprint)throw changedError(source);
  if(registration&&!await markRecovery(registration,'stage-verified',{fingerprint:originalFingerprint}))throw Error('暂存核验未持久登记，保留全部文件');
  const guard=async()=>{await recheck(parents);await recheck(sourceParents);if(!sameIdentity(rootStat,await optionalStat(fs,root)))throw changedError(root);};
  item.target=target;
  const installed=await quarantine.isolate(staged,target,stageStat,guard);
  if(installed.warning)item.cleanupWarning=installed.warning;
  const targetProof=proofOf(installed.stat);
  if(!matchesProof(await fs.lstat(target),targetProof)||(verifyCopy?await verifyCopy():await fs.fingerprint(target))!==originalFingerprint)throw changedError(target);
  if(registration&&!await markRecovery(registration,'target-installed',{fingerprint:originalFingerprint}))throw Error('目录目标安装未持久登记，保留全部路径');
  let isolatedFields={};
  if(moving){
   if(validateSource)await validateSource();
   if(!equalSnapshot(originalTree,await fs.treeSnapshot(source))||await fs.fingerprint(source)!==originalFingerprint)throw changedError(source);
   await fs.mkdir(sourceRoot,{mode:0o700});const sourceRootStat=await fs.lstat(sourceRoot);
   if(!sourceRootStat.isDirectory()||sourceRootStat.isSymbolicLink()||sourceRootStat.devExact!==sourceStat.devExact)throw changedError(sourceRoot);
   if(registration&&!await markRecovery(registration,'source-cleanup-started',{note:'完整目录先隔离，历史保存前不删除'}))throw Error('来源隔离未持久登记');
   const isolated=await quarantine.isolate(source,quarantined,sourceStat,async()=>{await guard();if(!sameIdentity(sourceRootStat,await optionalStat(fs,sourceRoot)))throw changedError(sourceRoot);});
   if(isolated.warning)item.cleanupWarning=[item.cleanupWarning,isolated.warning].filter(Boolean).join('；');
   if(await fs.fingerprint(quarantined)!==originalFingerprint||await fs.fingerprint(target)!==originalFingerprint||!matchesProof(await fs.lstat(target),targetProof))throw changedError(quarantined);
   isolatedFields={sourceRoot,quarantined,sourceRootProof:proofOf(sourceRootStat),quarantinedProof:proofOf(isolated.stat),sourceParents:parentProof(sourceParents),targetParents:parentProof(parents)};
   if(!await markRecovery(registration,'source-cleanup-finished',{fingerprint:originalFingerprint}))throw Error('目录来源隔离未持久登记，保留全部路径');
  }
  item.undoFingerprint=originalFingerprint;
  item.copyRecovery={directory:true,id:registration,root,rootProof:proofOf(rootStat),journalProof:proofOf(journalStat),targetProof,originalFingerprint,...isolatedFields};
  // Tests without a registry only: the normal app always configures registry.
  if(!registration){await cleanupDirectory(item,item.copyRecovery);delete item.copyRecovery;}
  return item;
 }catch(error){
  item.target=target;delete item.undoFingerprint;
  // No automatic recursive rollback: a partially copied tree or a target
  // competitor may contain data we do not own. Preserve every actual path.
  error.retainedTarget=root;error.code='SOURCE_CLEANUP_FAILED';
  error.message+='；目录安全事务保留已存在的源、目标和暂存，请核对恢复登记：'+root+(moving?'；源隔离：'+sourceRoot:'');
  await markRecovery(registration,'recovery-required',{note:error.message});throw error;
 }
}
async function finalizeVerifiedDirectory(item){
 const data=item.copyRecovery;if(!data?.directory||!data.id)return;
 delete item.directoryRetained;
 if(!await markRecovery(data.id,'history-saved'))return {complete:false,reason:'历史阶段登记失败，原件保留'};
 try{
  require('./cloud-files').assertMacCloudOutside(item.source,item.target,data.root,data.sourceRoot);
  if(data.sourceRoot){
   await verifyRetainedDirectory(item,data);
   const reason='目录移动完成，已核验独立原件并保留；尚未执行显式清理';
   if(!await markRecovery(data.id,'cleanup-pending',{note:reason}))throw Error('目录独立保留状态未持久登记');
   await persistRetainedWitness(item,data);
   item.cleanupWarning=reason;item.directoryRetained=true;return {complete:false,retained:true,moved:true,reason};
  }
  await cleanupDirectory(item,data);await markRecovery(data.id,'completed');return {complete:true};
 }
 catch(error){await markRecovery(data.id,'cleanup-pending',{note:error.message});return {complete:false,reason:error.message};}
}
module.exports={executeVerifiedDirectory,finalizeVerifiedDirectory};
