'use strict';
// Ordinary regular-file copy: never stream into the public destination.
// Independent-copy move retirement is blocked; legacy recovery stays recoverable.
// Same-volume regular moves share the staged transaction, using hardlinks
// rather than byte copies. Directories and overwrite remain separate paths.
const path=require('node:path'),{randomUUID}=require('node:crypto');
const fs=require('./filesystem'),{copy}=require('./io-watchdog');
const {registerRecovery,markRecovery}=require('./recovery-registry'),{proofOf}=require('./recovery-format');
const {optionalStat,sameIdentity,sameRevision,hasExactIdentity,changedError,existsError,installNoClobber,independentRetirementBlocked}=require('./safe-install');
const quarantine=require('./private-quarantine');
function exactSharedInode(a,b){return hasExactIdentity(a)&&hasExactIdentity(b)&&sameIdentity(a,b);}

async function checkedParent(target,create=false){
 const parent=path.dirname(target),root=path.parse(parent).root;
 const chain=[root];let current=root;
 for(const part of path.relative(root,parent).split(path.sep).filter(Boolean)){current=path.join(current,part);chain.push(current);}
 const snapshots=[];
 for(const dir of chain){
  let st=await optionalStat(fs,dir);
  if(!st&&create){try{await fs.mkdir(dir);}catch(e){if(e.code!=='EEXIST')throw e;}st=await fs.lstat(dir);}
  if(!st||!st.isDirectory()||st.isSymbolicLink()||!st.ino)throw changedError(dir);
  snapshots.push({dir,st});
 }
 return snapshots;
}
async function recheck(snapshots){for(const {dir,st} of snapshots)if(!sameIdentity(st,await optionalStat(fs,dir)))throw changedError(dir);}
async function assertDirectoryChain(chain,fileSystem=fs){
 if(!Array.isArray(chain)||!chain.length)throw Error('目录选择凭证缺失，请重新比较或预览');
 for(const {dir,st} of chain){
  const current=await fileSystem.lstat(dir);
  if(!hasExactIdentity(st)||!hasExactIdentity(current)||!current.isDirectory()||current.isSymbolicLink()||!sameIdentity(st,current)||typeof st.birthtimeNsExact==='string'&&st.birthtimeNsExact!==current.birthtimeNsExact)throw Error('原始目录身份已变化，请重新比较或预览；保留全部版本');
 }
}

async function cleanupPrivate(info){
 // Never recursively delete an unverified directory or anything at final target.
 await recheck(info.parents);
 if(!sameIdentity(info.rootStat,await optionalStat(fs,info.root)))throw changedError(info.root);
 const st=await optionalStat(fs,info.staged);
 if(st){
  if(!info.stagedStat||!sameIdentity(st,info.stagedStat))throw changedError(info.staged);
  await fs.unlink(info.staged);
 }
 const journal=await optionalStat(fs,info.journal);
 if(journal){
  if(!info.journalStat||!sameIdentity(journal,info.journalStat))throw changedError(info.journal);
  await fs.unlink(info.journal);
 }
 await fs.rmdir(info.root);
}

async function executeVerifiedCopy(item,sourceStat,validateSource,restoreDates,progress,verifyCopy,{fast=false,requireExistingParent=false,protectedRoots=[]}={}){
 if(item.action==='move'&&fast&&!require('./recovery-registry').isRecoveryRegistryConfigured())throw independentRetirementBlocked();
 if(item.action==='move'&&fast&&['linux','darwin'].includes(process.platform)&&!item.workflowPlan&&(!item.inPlaceRename||item.renameBinding)&&item.allowCustodyMove!==false&&require('./recovery-registry').isRecoveryRegistryConfigured()){const shared=await require('./native-move').tryPosixBoundMove(item,sourceStat,validateSource,verifyCopy,{protectedRoots,progress});if(shared)return shared;throw independentRetirementBlocked();}
 if(item.action==='move'&&!fast)return require('./custody-move').executeCustodyMove(item,sourceStat,validateSource,restoreDates,progress,verifyCopy,{requireExistingParent});
 require('./cloud-files').assertMacCloudOutside(item.source,item.target);
 const {source,target}=item,parent=path.dirname(target),moving=item.action==='move',operation=moving?'verified-move':'verified-copy';
 const parents=await checkedParent(target,!requireExistingParent),sourceParents=moving?await checkedParent(source):null;
 if(await optionalStat(fs,target))throw existsError(target);
 if(validateSource)await validateSource();
 if(!sameRevision(sourceStat,await optionalStat(fs,source)))throw changedError(source);
 const id=randomUUID(),root=path.join(parent,'.shinian-'+operation+'-'+id),staged=path.join(root,'incoming'),journal=path.join(root,'RECOVERY.json');
 const sourceRoot=moving?path.join(path.dirname(source),'.shinian-verified-move-source-'+id):null,quarantined=moving?path.join(sourceRoot,'original'):null;
 const info={root,staged,journal,parents,rootStat:null,stagedStat:null,journalStat:null,id:null,sourceRoot,quarantined,sourceParents,sourceRootStat:null,quarantinedStat:null};
 await fs.mkdir(root,{mode:0o700});info.rootStat=await fs.lstat(root);
 let attempted=false,published=false;
 const sameContentIdentity=require('./safe-install').sameContentRevision;
 try{
  info.id=await registerRecovery({id,operation,root,journal,source,target,staged,sourceProof:proofOf(sourceStat),...(moving?{sourceRoot,quarantined}:{})});
  await fs.writeFile(journal,JSON.stringify({version:2,transactionId:id,operation,source,target,staged,...(moving?{sourceRoot,quarantined}:{})},null,2),{flag:'wx',mode:0o600});
  info.journalStat=await fs.lstat(journal);
  await recheck(parents);
  // Snapshot the original bytes before changing link counts. The duplicate
  // index snapshot contains ctime, which our own hardlink intentionally changes.
  let result;
  if(fast){
   const fingerprint=await fs.fingerprint(source);
   if(validateSource)await validateSource();
   if(!sameRevision(sourceStat,await optionalStat(fs,source)))throw changedError(source);
   await installNoClobber(fs,source,staged,sourceStat,{keepFileLink:true});
   result={fingerprint};
  }else result=await copy(source,staged,{progress,exclusive:true});
  info.stagedStat=await fs.lstat(staged);
  if(!info.stagedStat.isFile()||info.stagedStat.isSymbolicLink())throw changedError(staged);
  item.target=staged;
  if(!fast&&restoreDates)await restoreDates();
  const afterDates=await fs.lstat(staged);
  if(!sameIdentity(info.stagedStat,afterDates))throw changedError(staged);
  info.stagedStat=afterDates;
  const proof=await fs.fingerprint(staged);
  if(proof!==result?.fingerprint)throw changedError(staged);
  if(await fs.fingerprint(source)!==proof)throw changedError(source);
  if(!fast&&validateSource)await validateSource();
  if(fast?!sameContentIdentity(sourceStat,await optionalStat(fs,source)):!sameRevision(sourceStat,await optionalStat(fs,source)))throw changedError(source);
  await markRecovery(info.id,'stage-verified',{fingerprint:proof});
  await recheck(parents);
  if(!sameIdentity(info.rootStat,await optionalStat(fs,root)))throw changedError(root);
  item.target=target;attempted=true;
  await installNoClobber(fs,staged,target,info.stagedStat,{keepFileLink:true});published=true;
  await markRecovery(info.id,'target-installed',{fingerprint:proof});
  const finalProof=!fast&&verifyCopy?await verifyCopy():await fs.fingerprint(target);
  if(finalProof!==proof||!sameIdentity(info.stagedStat,await optionalStat(fs,target)))throw changedError(target);
  if(moving){
   if(!fast&&validateSource)await validateSource();
   const current=await optionalStat(fs,source);
   if((fast?!sameContentIdentity(sourceStat,current):!sameRevision(sourceStat,current))||await fs.fingerprint(source)!==proof)throw changedError(source);
   await recheck(sourceParents);await fs.mkdir(sourceRoot,{mode:0o700});info.sourceRootStat=await fs.lstat(sourceRoot);
   if(!info.sourceRootStat.isDirectory()||info.sourceRootStat.isSymbolicLink()||info.sourceRootStat.devExact!==sourceStat.devExact)throw changedError(sourceRoot);
   const guard=async()=>{await recheck(sourceParents);await recheck(parents);if(!sameIdentity(info.sourceRootStat,await optionalStat(fs,sourceRoot))||!sameIdentity(info.rootStat,await optionalStat(fs,root)))throw changedError(sourceRoot);};
   if(info.id&&!await markRecovery(info.id,'source-cleanup-started',{note:'将源名称隔离至同卷私有目录，暂不删除'}))throw Error('无法记录来源隔离阶段，保留源件');
   const isolated=await quarantine.isolate(source,quarantined,current,guard);info.quarantinedStat=isolated.stat;
   if(isolated.warning)item.cleanupWarning=isolated.warning;
   // Both names must still resolve to exact bytes. A fast move has one inode,
   // not an independent backup of subsequent target edits.
   if(await fs.fingerprint(quarantined)!==proof||await fs.fingerprint(target)!==proof||!sameIdentity(info.stagedStat,await optionalStat(fs,target)))throw changedError(quarantined);
   await markRecovery(info.id,'source-cleanup-finished',{fingerprint:proof,note:'源文件仅隔离，历史持久化前不删除'});
  }
  item.undoFingerprint=proof;
  if(fast)item.fastMove=true;
  // Only plain JSON recovery data is persisted. Quarantined originals remain
  // until the history has been durably saved and both contents reverified.
  item.copyRecovery={id:info.id,root,rootProof:proofOf(info.rootStat),stagedProof:proofOf(info.stagedStat),journalProof:proofOf(info.journalStat),...(moving?{sourceRoot,quarantined,sourceRootProof:proofOf(info.sourceRootStat),quarantinedProof:proofOf(info.quarantinedStat)}:{})};
  if(!info.id){if(moving)await cleanupIsolated(info,item,proof);await cleanupPrivate(info);delete item.copyRecovery;}
  // The callback captures the target revision for downstream duplicate and
  // version logic. Capture after our own hardlink and isolation changes ctime.
  if(fast&&verifyCopy&&await verifyCopy()!==proof)throw changedError(target);
  return item;
 }catch(error){
  item.target=target;delete item.undoFingerprint;
  // Collision before publication is cleanly recoverable; preserve any stage
  // whose writer failed before we could prove its inode, or after install.
  if(!attempted||(!published&&error.code==='EEXIST')){
   try{
    // A private hardlink may now be the only remaining name for the
    // original inode, if another process replaced/removed the public source.
    // Never retire it merely because target publishing failed.
    if(fast&&info.stagedStat&&!sameIdentity(info.stagedStat,await optionalStat(fs,source)))throw changedError(source);
    await cleanupPrivate(info);await markRecovery(info.id,'rolled-back',{note:error.message});throw error;
   }
   catch(cleanup){if(cleanup===error)throw error;}
  }
  error.retainedTarget=root;error.code='SOURCE_CLEANUP_FAILED';
  error.message+='；安全事务暂存或目标可能保留，请检查恢复登记：'+root+(moving?'；来源隔离目录：'+sourceRoot:'；来源不删除');
  await markRecovery(info.id,'recovery-required',{note:error.message});throw error;
 }
}

async function cleanupIsolated(info,item,proof){
 if(!info.sourceRoot||!info.quarantinedStat)throw changedError(info.sourceRoot||item.source);
 await recheck(info.parents);await recheck(info.sourceParents);
 const [rootStat,sourceStat,stagedStat,targetStat]=await Promise.all([fs.lstat(info.sourceRoot),fs.lstat(info.quarantined),fs.lstat(info.staged),fs.lstat(item.target)]);
 if(!sameIdentity(info.sourceRootStat,rootStat)||!sameIdentity(info.quarantinedStat,sourceStat)||!sameIdentity(info.stagedStat,stagedStat)||!sameIdentity(stagedStat,targetStat))throw changedError(info.sourceRoot);
 // A hash/revision check cannot keep a different public inode from being
 // externally changed immediately before the source unlink.
 if(!exactSharedInode(sourceStat,targetStat))throw independentRetirementBlocked();
 if(await fs.fingerprint(info.quarantined)!==proof||await fs.fingerprint(item.target)!==proof)throw changedError(item.target);
 // No public source pathname is ever unlinked. Remove only the confirmed,
 // still-owned private artifact after durable history.
 if(!sameRevision(sourceStat,await optionalStat(fs,info.quarantined)))throw changedError(info.quarantined);
 await fs.unlink(info.quarantined);await fs.rmdir(info.sourceRoot);
}
function matchesProof(st,proof){return !!st&&!!proof&&sameIdentity(st,proof)&&!st.isSymbolicLink();}
async function finalizeVerifiedCopy(item,options){
 const data=item.copyRecovery;if(!data?.id||!data.root)return;
 if(data.copyPublication==='linux-rename-v1')return require('./workflow-native-copy').finalizeNativeCopy(item,options);
 if(data.custodyMove===1)return require('./custody-move').finalizeCustodyMove(item);
 if(data.nativeMove)return require('./native-move').finalizeNativeMove(item,options);
 if(data.nativePublication)return require('./native-cross-volume').finalizeNativeCrossVolumeMove(item,options);
 if(data.directory)return require('./verified-directory').finalizeVerifiedDirectory(item);
 const recorded=await markRecovery(data.id,'history-saved');
 if(data.sourceRoot&&!recorded)return {complete:false,reason:'历史阶段登记失败，原件保留'};
 if(data.sourceRoot){
  const reason=exactSharedInode(data.quarantinedProof,data.stagedProof)?'旧快速移动同inode私有名称可能是最后原件，拒绝自动退休；保留恢复登记':independentRetirementBlocked().message;await markRecovery(data.id,'cleanup-pending',{note:reason});
  item.retainedTarget=data.sourceRoot;item.cleanupWarning=reason;
  return {complete:false,reason};
 }
 try{
  require('./cloud-files').assertMacCloudOutside(item.source,item.target,data.root,data.sourceRoot);
  const parents=await checkedParent(item.target),root=data.root,staged=path.join(root,'incoming'),journal=path.join(root,'RECOVERY.json');
  const [rootStat,stagedStat,journalStat,target]=await Promise.all([fs.lstat(root),fs.lstat(staged),fs.lstat(journal),fs.lstat(item.target)]);
  if(!matchesProof(rootStat,data.rootProof)||!matchesProof(stagedStat,data.stagedProof)||!matchesProof(journalStat,data.journalProof)||!sameIdentity(stagedStat,target))throw changedError(root);
  await cleanupPrivate({parents,root,staged,journal,rootStat,stagedStat,journalStat});
  await markRecovery(data.id,'completed');return {complete:true};
 }catch(error){await markRecovery(data.id,'cleanup-pending',{note:error.message});return {complete:false,reason:error.message};}
}
module.exports={executeVerifiedCopy,finalizeVerifiedCopy,checkedParent,recheck,assertDirectoryChain,matchesProof,independentRetirementBlocked};
