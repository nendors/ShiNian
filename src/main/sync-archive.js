'use strict';
const path=require('node:path'),{randomUUID}=require('node:crypto');
const fs=require('./filesystem');
const {copy}=require('./io-watchdog');
const {registerRecovery,markRecovery}=require('./recovery-registry');
const {proofOf}=require('./recovery-format');
const {signature}=require('../shared/file-signature');
const {sameIdentity,sameRevision,optionalStat,installNoClobber,changedError,existsError}=require('./safe-install');
const {contains,intersectsProtected,pathPolicy,syncPathIssue,syncNameKey}=require('./sync-protection');
const {checkedParent,recheck}=require('./verified-copy');

async function checkCaseCollision(parent,name,{allowExact=false}={}){
 const entries=await fs.readdir(parent);
 if(entries.some(existing=>syncNameKey(existing)===syncNameKey(name)&&(!allowExact||existing!==name)))throw Object.assign(new Error('同步目标存在同名或大小写/Unicode冲突，保留原件'),{code:'EEXIST'});
}
async function ensureTargetParent(root,target,rootChain){
 await recheck(rootChain);
 const rootStat=await fs.lstat(root);
 if(!rootStat.isDirectory()||rootStat.isSymbolicLink())throw Error('同步归档根目录不可用或是链接');
 let cur=root;const chain=[...rootChain];
 for(const name of path.relative(root,path.dirname(target)).split(path.sep).filter(Boolean)){
  if(name==='..')throw Error('归档路径越界');
  await recheck(chain);await checkCaseCollision(cur,name,{allowExact:true});await recheck(chain);cur=path.join(cur,name);let stat=await optionalStat(fs,cur);
  if(!stat){try{await fs.mkdir(cur);}catch(e){if(e.code!=='EEXIST')throw e;}stat=await fs.lstat(cur);}
  if(!stat.isDirectory()||stat.isSymbolicLink())throw Error('归档路径存在非目录或链接');
  chain.push({dir:cur,st:stat});await recheck(chain);
 }
 if(!sameIdentity(rootStat,await fs.lstat(root)))throw Error('归档根目录发生变化');
 const parentStat=await fs.lstat(path.dirname(target));await recheck(chain);return {rootStat,parentStat,chain};
}

async function executeSyncArchive(item,validateSource,restoreDates,progress,verifyCopy){
 const target=item.target,protectedRoot=item.syncProtection?.root,source=item.source;
 if([source,target,protectedRoot].some(f=>require('./cloud-files').macCloudProtected(f)))throw Error('macOS系统云目录暂不支持安全自动归档');
 if(!protectedRoot||!contains(protectedRoot,target)||intersectsProtected(source,[protectedRoot])||pathPolicy(target,[protectedRoot])?.kind!=='protected')throw Error('同步归档路径不安全');
 const pathIssue=syncPathIssue(protectedRoot,target);if(pathIssue)throw Error(pathIssue);
 if(item.directory)throw Error('同步安全模式暂仅支持普通文件；文件夹保留原位以防部分同步');
 const sourceChain=await checkedParent(source),rootChain=await checkedParent(path.join(protectedRoot,'_'));
 const sourceStat=await fs.lstat(source);if(!sourceStat.isFile()||sourceStat.isSymbolicLink())throw Error('仅可将本地普通文件安全归档');
 if(await optionalStat(fs,target))throw existsError(target);
 const parent=path.dirname(protectedRoot);
 const stageParentStat=await fs.lstat(parent);
 if(!stageParentStat.isDirectory()||stageParentStat.isSymbolicLink())throw Error('同级本地暂存目录不可用');
 const initialParents=await ensureTargetParent(protectedRoot,target,rootChain),{rootStat}=initialParents;
 await checkCaseCollision(path.dirname(target),path.basename(target));
 if(await optionalStat(fs,target))throw existsError(target);
 const transactionId=randomUUID(),root=path.join(parent,'.shinian-sync-archive-'+transactionId);
 const journal=path.join(root,'RECOVERY.json'),staged=path.join(root,'incoming');
 let recoveryId=null,ownedRoot=null,stagedStat=null,journalStat=null;
 await recheck(rootChain);await fs.mkdir(root,{mode:0o700});ownedRoot=await fs.lstat(root);
 try{
  const stageChain=await checkedParent(staged);
  if(!sameIdentity(ownedRoot,await optionalStat(fs,root)))throw changedError(root);
  await recheck(stageChain);await recheck(rootChain);await recheck(sourceChain);if(validateSource)await validateSource();
  if(!sameRevision(sourceStat,await fs.lstat(source)))throw changedError(source);
  recoveryId=await registerRecovery({id:transactionId,operation:'sync-archive',root,journal,source,target,staged,protectedRoot,sourceProof:proofOf(sourceStat)});
  await recheck(stageChain);await fs.writeFile(journal,JSON.stringify({version:2,transactionId,operation:'sync-archive',source,target,staged,protectedRoot},null,2),{flag:'wx',mode:0o600});
  journalStat=await fs.lstat(journal);
  item.target=staged;
  await recheck(stageChain);await recheck(sourceChain);
  const result=await copy(source,staged,{progress,exclusive:true});
  await recheck(stageChain);await recheck(sourceChain);
  const created=await fs.lstat(staged);
  if(restoreDates)await restoreDates();
  stagedStat=await fs.lstat(staged);
  if(!created.isFile()||created.isSymbolicLink()||!sameIdentity(created,stagedStat)||!sameIdentity(ownedRoot,await fs.lstat(root)))throw changedError(staged);
  const stageProof=await fs.fingerprint(staged);
  if(stageProof!==result?.fingerprint)throw changedError(staged);
  if(await fs.fingerprint(source)!==stageProof)throw changedError(source);
  await recheck(rootChain);await recheck(sourceChain);if(validateSource)await validateSource();
  if(!sameRevision(sourceStat,await fs.lstat(source)))throw changedError(source);
  await markRecovery(recoveryId,'stage-verified',{fingerprint:stageProof});
  await recheck(initialParents.chain);
  const parents=await ensureTargetParent(protectedRoot,target,rootChain);
  if(!sameIdentity(rootStat,parents.rootStat)||!sameIdentity(stageParentStat,await fs.lstat(parent))||!stagedStat.devExact||stagedStat.devExact!==parents.parentStat.devExact)throw Error('暂存和最终归档不在同一可验证磁盘，未发布文件');
  item.target=target;
  await checkCaseCollision(path.dirname(target),path.basename(target));
  await recheck(stageChain);await recheck(initialParents.chain);await recheck(parents.chain);await recheck(sourceChain);
  await installNoClobber(fs,staged,target,stagedStat,{keepFileLink:true});
  await markRecovery(recoveryId,'target-installed',{fingerprint:stageProof});
  const resultProof=verifyCopy?await verifyCopy():await fs.fingerprint(target);
  await recheck(stageChain);await recheck(initialParents.chain);await recheck(parents.chain);await recheck(sourceChain);
  if(resultProof!==stageProof||!sameIdentity(stagedStat,await optionalStat(fs,target)))throw changedError(target);
  item.action='copy';item.undoFingerprint=resultProof;
  item.syncProtection={...item.syncProtection,remoteStatus:'unverified',sourceRetained:true,sourceRevision:signature(sourceStat),transactionId:recoveryId,stageRoot:root,rootProof:proofOf(ownedRoot),stagedProof:proofOf(stagedStat),journalProof:proofOf(journalStat)};
  // Leave durable recovery intent until history itself is saved. Source is
  // never removed, and never discard a competing target on error.
  return item;
 }catch(error){
  item.target=target;error.retainedTarget=root;error.code='SOURCE_CLEANUP_FAILED';
  error.message+='；同步暂存或目标可能存在，保留原件，检查恢复登记：'+root;
  await markRecovery(recoveryId,'recovery-required',{note:error.message});throw error;
 }
}
function matchesProof(st,proof){return !!st&&!!proof&&sameIdentity(st,proof)&&!st.isSymbolicLink();}
async function finalizeSyncArchive(item){
 const info=item.syncProtection;if(!info?.stageRoot||!info.transactionId)return;
 await markRecovery(info.transactionId,'history-saved');
 try{
  require('./cloud-files').assertMacCloudOutside(item.source,item.target,info.stageRoot);
  // After history is durable, remove only our known stage and journal. If
  // any identity is ambiguous, keep the stage and report cleanup pending.
  const staged=path.join(info.stageRoot,'incoming'),journal=path.join(info.stageRoot,'RECOVERY.json'),stageChain=await checkedParent(staged),targetChain=await checkedParent(item.target),stat=await fs.lstat(staged);
  const target=await fs.lstat(item.target);
  if(!sameIdentity(stat,target)||!matchesProof(stat,info.stagedProof)||!matchesProof(await fs.lstat(info.stageRoot),info.rootProof)||!matchesProof(await fs.lstat(journal),info.journalProof))throw changedError(staged);
  await recheck(stageChain);await recheck(targetChain);
  await fs.unlink(staged);await recheck(stageChain);await fs.unlink(journal);await recheck(stageChain);await fs.rmdir(info.stageRoot);
  await markRecovery(info.transactionId,'completed');
 }catch(error){await markRecovery(info.transactionId,'cleanup-pending',{note:error.message});}
}
module.exports={executeSyncArchive,finalizeSyncArchive};
