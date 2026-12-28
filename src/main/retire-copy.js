'use strict';
// A copy may be retired only while an independent witness of its bytes still
// exists. Quarantine the public name first; history durability gates cleanup.
const path=require('node:path'),{randomUUID}=require('node:crypto');
const fs=require('./filesystem'),{registerRecovery,markRecovery}=require('./recovery-registry');
const {proofOf}=require('./recovery-format'),{sameRevision,sameIdentity,optionalStat,changedError}=require('./safe-install');
const {checkedParent,recheck,matchesProof}=require('./verified-copy'),quarantine=require('./private-quarantine');
const {samePath}=require('../shared/path-key'),{equalSnapshot}=require('./directory-tree');
function contains(parent,child){const relative=path.relative(parent,child);return relative=== ''||(!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative));}
async function checkTree(file,st){return st.isDirectory()?fs.treeSnapshot(file):null;}
async function cleanupRetired(data,{trash,guard}={}){
 const {target,root,quarantined,fingerprint}=data,journal=path.join(root,'RECOVERY.json');
 const source=data.witnessPath||data.source,sourceProof=data.witnessProof||data.sourceProof,witnessFingerprint=data.witnessFingerprint||fingerprint;
 const sourceParents=await checkedParent(source),targetParents=await checkedParent(target);
 const [r,j,original,witness]=await Promise.all([fs.lstat(root),fs.lstat(journal),fs.lstat(quarantined),fs.lstat(source)]);
 if(!matchesProof(r,data.rootProof)||!matchesProof(j,data.journalProof)||!matchesProof(original,data.quarantinedProof)||!matchesProof(witness,sourceProof))throw changedError(root);
 if(await fs.fingerprint(source)!==witnessFingerprint||await fs.fingerprint(quarantined)!==fingerprint)throw changedError(source);
 await recheck(sourceParents);await recheck(targetParents);
 if(data.recycle){
  if(typeof trash!=='function')throw Error('系统回收接口不可用，旧件保留在恢复目录');
  const retiredFolder=path.dirname(quarantined);
  if(retiredFolder!==path.join(root,'retired')||!matchesProof(await fs.lstat(retiredFolder),data.retiredFolderProof)||!sameRevision(original,await optionalStat(fs,quarantined))||!sameRevision(witness,await optionalStat(fs,source)))throw changedError(quarantined);
  // The original filename is retained inside the private directory for the
  // system recycle bin. The public name is never passed to shell.trashItem.
  if(guard)await guard();
  await trash(quarantined);
  if(await optionalStat(fs,quarantined))throw changedError(quarantined);
  if(!matchesProof(await fs.lstat(retiredFolder),data.retiredFolderProof))throw changedError(retiredFolder);
  await fs.rmdir(retiredFolder);
 }else if(original.isDirectory()){
  await fs.cleanupPrivateTree(quarantined,source,data.quarantinedProof,sourceProof,fingerprint);
 }else{
  if(!sameRevision(original,await optionalStat(fs,quarantined))||!sameRevision(witness,await optionalStat(fs,source)))throw changedError(quarantined);
  await fs.unlink(quarantined);
 }
 if(!matchesProof(await fs.lstat(root),data.rootProof)||!matchesProof(await fs.lstat(journal),data.journalProof))throw changedError(root);
 await fs.unlink(journal);await fs.rmdir(root);
}
async function retireCopy(item,{recycle=false,witnessFingerprint=item.undoFingerprint,trash,candidateProof=null,requireDurable=false,guard=null}={}){
 if([item.source,item.target].some(f=>require('./cloud-files').macCloudProtected(f)))throw Error('macOS系统云目录禁止自动回收或清理重复副本');
 if(guard)await guard();
 const {source,target,undoFingerprint:fingerprint}=item;
 if(!source||!target||samePath(source,target)||contains(source,target)||contains(target,source))throw Error('原件与待撤销副本重叠，禁止撤销');
 const sourceParents=await checkedParent(source),targetParents=await checkedParent(target);
 const [witness,candidate]=await Promise.all([optionalStat(fs,source),optionalStat(fs,target)]);
 if(!witness||!candidate||witness.isSymbolicLink()||candidate.isSymbolicLink()||(!witness.isFile()&&!witness.isDirectory())||witness.isFile()!==candidate.isFile()||witness.isDirectory()!==candidate.isDirectory())throw Error('原件缺失、类型不一致或经过链接，不能安全撤销副本');
 if(targetParents.at(-1).st.dev!==candidate.dev||recycle&&!candidate.isFile())throw changedError(target);
 if(candidateProof&&(!require('./safe-install').hasExactIdentity(candidateProof)||!sameRevision(candidateProof,candidate)))throw changedError(target);
 if(recycle&&sameIdentity(witness,candidate))throw Error('候选与新件实际为同一inode的不同名称，保留硬链接，不作为独立重复副本回收');
 const witnessTree=await checkTree(source,witness),candidateTree=await checkTree(target,candidate);
 if(await fs.fingerprint(source)!==witnessFingerprint||await fs.fingerprint(target)!==fingerprint)throw Error('见证文件或旧副本内容已变化，保留两个版本，不清理');
 if(witnessTree&&!equalSnapshot(witnessTree,await checkTree(source,witness)))throw changedError(source);
 if(candidateTree&&!equalSnapshot(candidateTree,await checkTree(target,candidate)))throw changedError(target);
 if(!sameRevision(witness,await optionalStat(fs,source))||!sameRevision(candidate,await optionalStat(fs,target)))throw changedError(target);
 const id=randomUUID(),operation='retire-copy',root=path.join(path.dirname(target),'.shinian-retire-copy-'+id),retiredFolder=recycle?path.join(root,'retired'):null,quarantined=recycle?path.join(retiredFolder,path.basename(target)):path.join(root,'original'),journal=path.join(root,'RECOVERY.json');
 await fs.mkdir(root,{mode:0o700});const rootStat=await fs.lstat(root);
 let registration;
 try{
  registration=await registerRecovery({id,operation,root,journal,source,target,quarantined,sourceProof:proofOf(witness),previousProof:proofOf(candidate),...(recycle?{recycle:true,witnessFingerprint}:{})});
  if(requireDurable&&!registration)throw Error('恢复登记不可用，不回收此版本');
  await fs.writeFile(journal,JSON.stringify({version:2,transactionId:id,operation,source,target,quarantined,...(recycle?{recycle:true,witnessFingerprint}:{})},null,2),{flag:'wx',mode:0o600});const journalStat=await fs.lstat(journal);
  let retiredFolderProof=null;if(recycle){await fs.mkdir(retiredFolder,{mode:0o700});retiredFolderProof=proofOf(await fs.lstat(retiredFolder));}
  if(registration&&!await markRecovery(registration,'stage-verified',{fingerprint,note:recycle?'已核验旧件及新件的完整摘要':'原件和待撤销副本完整摘要相同'}))throw Error('撤销核验没有持久登记');
  if(registration&&!await markRecovery(registration,'source-cleanup-started'))throw Error('撤销隔离没有持久登记');
  const isolated=await quarantine.isolate(target,quarantined,candidate,async()=>{
   if(guard)await guard();
   await recheck(sourceParents);await recheck(targetParents);
   if(!sameIdentity(rootStat,await optionalStat(fs,root))||!sameRevision(witness,await optionalStat(fs,source))||(recycle&&!matchesProof(await fs.lstat(retiredFolder),retiredFolderProof)))throw changedError(source);
  });
  if(await fs.fingerprint(source)!==witnessFingerprint||await fs.fingerprint(quarantined)!==fingerprint)throw changedError(quarantined);
  await markRecovery(registration,'source-cleanup-finished',{fingerprint,note:'副本仅隔离，历史保存前不删除'});
  const data={id:registration,root,quarantined,source,target,sourceProof:proofOf(witness),rootProof:proofOf(rootStat),journalProof:proofOf(journalStat),quarantinedProof:proofOf(isolated.stat),fingerprint,warning:isolated.warning,...(recycle?{recycle:true,witnessFingerprint,retiredFolderProof}:{})};
  if(!registration){await cleanupRetired(data,{trash,guard});return null;}return data;
 }catch(error){error.retainedTarget=root;error.code='SOURCE_CLEANUP_FAILED';error.message+='；撤销未确认完成，保留全部现存位置：'+root;await markRecovery(registration,'recovery-required',{note:error.message});throw error;}
}
async function finalizeRetiredCopy(data,options={}){
 if(!data?.id)return {complete:false,reason:'缺少持久隔离登记'};
 if(!await markRecovery(data.id,'history-saved'))return {complete:false,reason:'历史阶段登记失败，保留旧件'};
 try{require('./cloud-files').assertMacCloudOutside(data.source,data.target,data.root,data.quarantined);await cleanupRetired(data,options);await markRecovery(data.id,'completed');return {complete:true};}
 catch(error){await markRecovery(data.id,'cleanup-pending',{note:error.message});return {complete:false,reason:error.message};}
}
module.exports={retireCopy,finalizeRetiredCopy};
