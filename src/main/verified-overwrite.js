'use strict';
// Explicit overwrite transaction: independent verified new copy and old
// backup, exclusive publication, source isolation, history-gated retirement.
const path=require('node:path'),{randomUUID}=require('node:crypto');
const fs=require('./filesystem'),{copy}=require('./io-watchdog');
const {registerRecovery,markRecovery,persistRetainedWitness}=require('./recovery-registry'),{proofOf:baseProof}=require('./recovery-format');
const proofOf=st=>({...baseProof(st),birthtimeNsExact:st.birthtimeNsExact,nlink:st.nlink});
const {optionalStat,sameIdentity,sameRevision,changedError,existsError,installNoClobber}=require('./safe-install');
const {checkedParent,recheck,assertDirectoryChain,matchesProof,independentRetirementBlocked}=require('./verified-copy');
const {equalSnapshot,verifyCountEvidence}=require('./directory-tree'),quarantine=require('./private-quarantine');
const treeOf=(file,st)=>st.isDirectory()?fs.treeSnapshot(file):null;
async function verifySnapshot(file,stat,tree,digest){
 if(!sameRevision(stat,await optionalStat(fs,file))||(tree&&!equalSnapshot(tree,await fs.treeSnapshot(file)))||await fs.fingerprint(file)!==digest)throw changedError(file);
}
async function unlinkOwned(file,proof,digest){
 const st=await optionalStat(fs,file);if(!st)return;
 if(!matchesProof(st,proof)||!st.isFile()||(digest&&await fs.fingerprint(file)!==digest)||!sameRevision(st,await optionalStat(fs,file)))throw changedError(file);
 await fs.unlink(file);
}
const parentProof=chain=>chain.map(({dir,st})=>({dir,st:{...proofOf(st),birthtimeNsExact:st.birthtimeNsExact}}));
async function verifyRetainedOverwrite(item,data){
 const {target}=item,{root,previous,sourceRoot,quarantined,staged}=data;
 if(!data.sourceParents||!data.targetParents||!data.id)throw Error('缺少覆盖移动原始目录登记');
 const parents=async()=>{await assertDirectoryChain(data.targetParents);await assertDirectoryChain(data.sourceParents);};
 await parents();
 const entries=[[root,data.rootProof],[path.join(root,'RECOVERY.json'),data.journalProof],[path.dirname(previous),data.previousDirProof],[sourceRoot,data.sourceRootProof],[target,data.targetProof,data.newFingerprint],[previous,data.previousProof,data.oldFingerprint],[quarantined,data.quarantinedProof,data.newFingerprint]];
 if(data.stagedProof)entries.push([staged,data.stagedProof,data.newFingerprint]);
 else if(await optionalStat(fs,staged))throw changedError(staged);
 const snapshots=[];
 for(const [file,proof,digest] of entries){
  const st=await fs.lstat(file);
  if(!matchesProof(st,proof)||digest&&await fs.fingerprint(file)!==digest)throw changedError(file);
  snapshots.push([file,st]);
 }
 if(sameIdentity(await fs.lstat(quarantined),await fs.lstat(target)))throw Error('覆盖移动的原件不是独立副本');
 await parents();
 for(const [file,st] of snapshots)if(!sameRevision(st,await optionalStat(fs,file)))throw changedError(file);
 if(!data.stagedProof&&await optionalStat(fs,staged))throw changedError(staged);
 const layout=async(dir,names)=>{if(JSON.stringify((await fs.readdir(dir)).sort())!==JSON.stringify(names.sort()))throw changedError(dir);};
 await layout(root,['RECOVERY.json','previous',...(data.stagedProof?['incoming']:[])]);await layout(sourceRoot,['original']);await layout(path.dirname(previous),[path.basename(previous)]);
}
async function cleanupOverwrite(item,data,trash){
 const {source,target}=item,{root,previous,sourceRoot,quarantined,staged}=data,journal=path.join(root,'RECOVERY.json'),previousDir=path.dirname(previous);
 if(sourceRoot)throw independentRetirementBlocked();
 const parents=await checkedParent(target),sourceParents=await checkedParent(source);
 const [r,j,p,t,old]=await Promise.all([fs.lstat(root),fs.lstat(journal),fs.lstat(previousDir),fs.lstat(target),fs.lstat(previous)]);
 if(!matchesProof(r,data.rootProof)||!matchesProof(j,data.journalProof)||!matchesProof(p,data.previousDirProof)||!matchesProof(t,data.targetProof)||!matchesProof(old,data.previousProof))throw changedError(root);
 if(await fs.fingerprint(target)!==data.newFingerprint||await fs.fingerprint(previous)!==data.oldFingerprint)throw changedError(target);
 if(typeof trash!=='function')throw Error('系统回收不可用，保留原目标的独立备份');
 await recheck(parents);await recheck(sourceParents);
 if(data.stagedProof)await unlinkOwned(staged,data.stagedProof,data.newFingerprint);
 else if(await optionalStat(fs,staged))throw changedError(staged);
 if(!matchesProof(await fs.lstat(previousDir),data.previousDirProof)||!matchesProof(await fs.lstat(previous),data.previousProof)||await fs.fingerprint(previous)!==data.oldFingerprint||!matchesProof(await fs.lstat(target),data.targetProof)||await fs.fingerprint(target)!==data.newFingerprint)throw changedError(previous);
 // Old target is unique historical data: only the user's configured recycle
 // interface may retire it; never permanently unlink it as a fallback.
 await trash(previous);if(await optionalStat(fs,previous))throw changedError(previous);
 if(!matchesProof(await fs.lstat(previousDir),data.previousDirProof)||!matchesProof(await fs.lstat(root),data.rootProof))throw changedError(root);
 await fs.rmdir(previousDir);await unlinkOwned(journal,data.journalProof);await fs.rmdir(root);
}
async function executeOverwrite(item,validateSource,restoreDates,progress,verifyCopy,trash){
 require('./cloud-files').assertMacCloudOutside(item.source,item.target);
 const {source,target}=item,moving=item.action==='move',old=await optionalStat(fs,target);
 if(item.expectedTarget&&!sameRevision(item.expectedTarget.stat,old))throw changedError(target);
 if(!old)return require('./organizer').execute(item,validateSource,restoreDates,progress,verifyCopy,trash,true);
 const sourceStat=await fs.lstat(source),parents=await checkedParent(target),sourceParents=await checkedParent(source);
 if(moving&&!require('./recovery-registry').isRecoveryRegistryConfigured())throw independentRetirementBlocked();
 if(old.isSymbolicLink()||(!old.isFile()&&!old.isDirectory())||sourceStat.isSymbolicLink()||(!sourceStat.isFile()&&!sourceStat.isDirectory()))throw changedError(target);
 if(old.dev!==parents.at(-1).st.dev||moving&&sourceStat.dev!==sourceParents.at(-1).st.dev)throw changedError(target);
 if(validateSource)await validateSource();
 if(!sameRevision(old,await optionalStat(fs,target))||!sameRevision(sourceStat,await optionalStat(fs,source)))throw changedError(target);
 const [sourceTree,oldTree]=await Promise.all([treeOf(source,sourceStat),treeOf(target,old)]);
 verifyCountEvidence(item,sourceTree);
 const [newFingerprint,oldFingerprint]=await Promise.all([fs.fingerprint(source),fs.fingerprint(target)]);
 if(item.expectedTarget&&item.expectedTarget.fingerprint!==oldFingerprint)throw changedError(target);
 await verifySnapshot(source,sourceStat,sourceTree,newFingerprint);await verifySnapshot(target,old,oldTree,oldFingerprint);
 const id=randomUUID(),root=path.join(path.dirname(target),'.shinian-overwrite-'+id),staged=path.join(root,'incoming'),previousDir=path.join(root,'previous'),previous=path.join(previousDir,path.basename(target)),journal=path.join(root,'RECOVERY.json'),rollbackNew=path.join(root,'rollback-new');
 const sourceRoot=moving?path.join(path.dirname(source),'.shinian-overwrite-source-'+id):null,quarantined=moving?path.join(sourceRoot,'original'):null;
 await fs.mkdir(root,{mode:0o700});const rootStat=await fs.lstat(root);
 let registration,journalStat,previousDirStat,previousStat,stageStat,installedStat,sourceRootStat,isolatedStat,preserveOnEventFailure=false;
 const guard=async()=>{await recheck(parents);await recheck(sourceParents);if(!sameIdentity(rootStat,await optionalStat(fs,root)))throw changedError(root);};
 try{
  registration=await registerRecovery({id,operation:'overwrite',action:item.action,root,journal,source,target,staged,previous,rollbackNew,sourceProof:proofOf(sourceStat),previousProof:proofOf(old),...(moving?{sourceRoot,quarantined}:{})});
  await fs.writeFile(journal,JSON.stringify({version:2,transactionId:id,operation:'overwrite',source,target,staged,previous,rollbackNew,...(moving?{sourceRoot,quarantined}:{})},null,2),{flag:'wx',mode:0o600});journalStat=await fs.lstat(journal);
  await guard();const copied=await copy(source,staged,{progress,exclusive:true});stageStat=await fs.lstat(staged);
  if(copied?.fingerprint!==newFingerprint||await fs.fingerprint(staged)!==newFingerprint)throw changedError(staged);
  item.target=staged;if(restoreDates)await restoreDates();
  const after=await fs.lstat(staged);if(!sameIdentity(stageStat,after)||await fs.fingerprint(staged)!==newFingerprint)throw changedError(staged);stageStat=after;
  if(validateSource)await validateSource();await verifySnapshot(source,sourceStat,sourceTree,newFingerprint);await verifySnapshot(target,old,oldTree,oldFingerprint);
  if(registration&&!await markRecovery(registration,'stage-verified',{fingerprint:newFingerprint}))throw Error('新档核验未持久登记');
  await fs.mkdir(previousDir,{mode:0o700});previousDirStat=await fs.lstat(previousDir);
  const oldIsolation=await quarantine.isolate(target,previous,old,async()=>{await guard();if(!sameIdentity(previousDirStat,await optionalStat(fs,previousDir)))throw changedError(previousDir);});
  previousStat=oldIsolation.stat;if(await fs.fingerprint(previous)!==oldFingerprint)throw changedError(previous);
  if(registration&&!await markRecovery(registration,'old-target-staged',{fingerprint:oldFingerprint}))throw Error('原目标隔离未持久登记');
  item.target=target;
  if(stageStat.isDirectory())installedStat=(await quarantine.isolate(staged,target,stageStat,guard)).stat;
  else{await installNoClobber(fs,staged,target,stageStat,{keepFileLink:true});installedStat=await fs.lstat(target);}
  if(!sameIdentity(installedStat,stageStat)||(verifyCopy?await verifyCopy():await fs.fingerprint(target))!==newFingerprint||!sameIdentity(installedStat,await optionalStat(fs,target)))throw changedError(target);
  if(validateSource)await validateSource();await verifySnapshot(source,sourceStat,sourceTree,newFingerprint);
  if(registration&&!await markRecovery(registration,'target-installed',{fingerprint:newFingerprint})){preserveOnEventFailure=true;throw Error('目标安装未持久登记，保留全部文件');}
  if(moving){
   await fs.mkdir(sourceRoot,{mode:0o700});sourceRootStat=await fs.lstat(sourceRoot);
   if(sourceRootStat.devExact!==sourceStat.devExact||!sourceRootStat.isDirectory()||sourceRootStat.isSymbolicLink())throw changedError(sourceRoot);
   if(registration&&!await markRecovery(registration,'source-cleanup-started'))throw Error('来源隔离未持久登记');
   isolatedStat=(await quarantine.isolate(source,quarantined,sourceStat,async()=>{await guard();if(!sameIdentity(sourceRootStat,await optionalStat(fs,sourceRoot))||!sameIdentity(installedStat,await optionalStat(fs,target))||await fs.fingerprint(target)!==newFingerprint)throw changedError(sourceRoot);})).stat;
   if(await fs.fingerprint(quarantined)!==newFingerprint||await fs.fingerprint(target)!==newFingerprint||!sameIdentity(installedStat,await optionalStat(fs,target)))throw changedError(quarantined);
   if(!await markRecovery(registration,'source-cleanup-finished',{fingerprint:newFingerprint})){preserveOnEventFailure=true;throw Error('来源隔离结果未持久登记，保留全部文件');}
  }
  item.undoFingerprint=newFingerprint;item.overwroteTarget=true;item.pendingRecycle=[target];
  const data=item.overwriteRecovery={id:registration,root,staged,previous,rootProof:proofOf(rootStat),journalProof:proofOf(journalStat),previousDirProof:proofOf(previousDirStat),previousProof:proofOf(previousStat),targetProof:proofOf(installedStat),newFingerprint,oldFingerprint,stagedProof:stageStat.isFile()?proofOf(stageStat):null,...(moving?{sourceRoot,quarantined,sourceRootProof:proofOf(sourceRootStat),quarantinedProof:proofOf(isolatedStat),sourceParents:parentProof(sourceParents),targetParents:parentProof(parents)}:{})};
  if(!registration&&trash){const outcome=await finalizeOverwrite(item,trash);if(outcome.complete){item.pendingRecycle=[];item.recycledDuplicates=[target];delete item.overwriteRecovery;}}
  return item;
 }catch(error){
  item.target=target;delete item.undoFingerprint;
  // If the source still has the verified original, the old public target
  // can safely be restored. New-public data is first isolated (never rm).
  // On any ambiguity preserve all candidates and the durable journal.
  let restored=false,rollbackIsolated=false;
  try{
   if(preserveOnEventFailure)throw Error('恢复事件持久化失败，禁止自动回滚或清理');
   const original=await optionalStat(fs,source);
   if(!sameRevision(sourceStat,original)||await fs.fingerprint(source)!==newFingerprint||(sourceTree&&!equalSnapshot(sourceTree,await fs.treeSnapshot(source))))throw changedError(source);
   if(sourceRoot&&await optionalStat(fs,quarantined))throw changedError(quarantined);
   await guard();
   if(installedStat){
    if(!sameIdentity(stageStat,installedStat)||!sameIdentity(installedStat,await optionalStat(fs,target))||await fs.fingerprint(target)!==newFingerprint)throw changedError(target);
    await quarantine.isolate(target,rollbackNew,await fs.lstat(target),guard);rollbackIsolated=true;
   }
   if(previousStat){
    if(await optionalStat(fs,target)||await fs.fingerprint(previous)!==oldFingerprint)throw changedError(target);
    await quarantine.isolate(previous,target,await fs.lstat(previous),guard);
   }else if(await optionalStat(fs,previous))throw changedError(previous);
   // Before any private cleanup, prove old target is really restored and
   // the original source remains. Directory partial data is left for manual review.
   if(!sameIdentity(old,await optionalStat(fs,target))||await fs.fingerprint(target)!==oldFingerprint)throw changedError(target);
   if(stageStat?.isDirectory()||rollbackIsolated&&installedStat?.isDirectory())throw Error('目录回滚可能仍有独立暂存，保留核对');
   if(await optionalStat(fs,staged)){if(!stageStat)throw changedError(staged);await unlinkOwned(staged,proofOf(stageStat),newFingerprint);}
   if(rollbackIsolated)await unlinkOwned(rollbackNew,proofOf(installedStat),newFingerprint);
   if(sourceRootStat){if(!sameIdentity(sourceRootStat,await optionalStat(fs,sourceRoot)))throw changedError(sourceRoot);await fs.rmdir(sourceRoot);}
   if(previousDirStat){if(!sameIdentity(previousDirStat,await optionalStat(fs,previousDir)))throw changedError(previousDir);await fs.rmdir(previousDir);}
   if(journalStat)await unlinkOwned(journal,proofOf(journalStat));else if(await optionalStat(fs,journal))throw changedError(journal);
   await fs.rmdir(root);restored=true;
  }catch(rollback){error.message+='；保留恢复目录：'+root+' · '+rollback.message;}
  await markRecovery(registration,restored?'rolled-back':'recovery-required',{note:error.message});
  if(!restored){error.code='SOURCE_CLEANUP_FAILED';error.retainedTarget=root;}
  throw error;
 }
}
async function finalizeOverwrite(item,trash){
 const data=item.overwriteRecovery;if(!data)return{complete:false,reason:'缺少覆盖事务'};
 if(data.id&&!await markRecovery(data.id,'history-saved'))return{complete:false,reason:'历史阶段未持久登记'};
 try{
  require('./cloud-files').assertMacCloudOutside(item.source,item.target,data.root,data.sourceRoot);
  if(data.sourceRoot){
   await verifyRetainedOverwrite(item,data);
   const reason='覆盖移动完成，已核验并保留独立原件及旧目标；尚未执行显式清理';
   if(!await markRecovery(data.id,'cleanup-pending',{note:reason}))throw Error('原件保留状态未持久登记');
   await persistRetainedWitness(item,data);
   return {complete:false,retained:true,reason};
  }
  await cleanupOverwrite(item,data,trash);await markRecovery(data.id,'completed');return{complete:true};
 }
 catch(error){await markRecovery(data.id,'cleanup-pending',{note:error.message});return{complete:false,reason:error.message};}
}
module.exports={executeOverwrite,finalizeOverwrite};
