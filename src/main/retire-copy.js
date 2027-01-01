'use strict';
// A copy may be retired only while an independent witness of its bytes still
// exists. Quarantine the public name first; history durability gates cleanup.
const path=require('node:path'),{randomUUID}=require('node:crypto');
const fs=require('./filesystem'),{registerRecovery,markRecovery}=require('./recovery-registry');
const {proofOf,multipartBindingOf}=require('./recovery-format'),{sameRevision,sameIdentity,optionalStat,changedError,hasExactIdentity}=require('./safe-install');
const {checkedParent,recheck,assertDirectoryChain,matchesProof,independentRetirementBlocked}=require('./verified-copy'),quarantine=require('./private-quarantine');
const {samePath}=require('../shared/path-key'),{equalSnapshot}=require('./directory-tree');
function contains(parent,child){const relative=path.relative(parent,child);return relative=== ''||(!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative));}
async function checkTree(file,st){return st.isDirectory()?fs.treeSnapshot(file):null;}
const single=s=>s?.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&hasExactIdentity(s)&&Number.isSafeInteger(s.size)&&s.size>=0;
async function cleanupRetired(data,{trash,guard}={}){
 if(!data.recycle)throw independentRetirementBlocked();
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
 if(!recycle&&!require('./recovery-registry').isRecoveryRegistryConfigured())throw independentRetirementBlocked();
 const bounded=!recycle&&process.platform==='linux'&&candidate.isFile();
 if(targetParents.at(-1).st.dev!==candidate.dev||recycle&&!candidate.isFile())throw changedError(target);
 if(candidateProof&&(!require('./safe-install').hasExactIdentity(candidateProof)||!sameRevision(candidateProof,candidate)))throw changedError(target);
 if(recycle&&sameIdentity(witness,candidate))throw Error('候选与新件实际为同一inode的不同名称，保留硬链接，不作为独立重复副本回收');
 const witnessTree=await checkTree(source,witness),candidateTree=await checkTree(target,candidate);
 if(await fs.fingerprint(source)!==witnessFingerprint||await fs.fingerprint(target)!==fingerprint)throw Error('见证文件或旧副本内容已变化，保留两个版本，不清理');
 if(witnessTree&&!equalSnapshot(witnessTree,await checkTree(source,witness)))throw changedError(source);
 if(candidateTree&&!equalSnapshot(candidateTree,await checkTree(target,candidate)))throw changedError(target);
 if(!sameRevision(witness,await optionalStat(fs,source))||!sameRevision(candidate,await optionalStat(fs,target)))throw changedError(target);
 if(bounded&&(!single(candidate)||!single(witness)||sameIdentity(candidate,witness)||candidate.size!==witness.size||fingerprint!==witnessFingerprint||[source,target].some(p=>require('./sync-protection').intersectsProtected(p,require('./cloud-files').syncRoots()))))throw independentRetirementBlocked();
 const id=randomUUID(),operation='retire-copy',root=path.join(path.dirname(target),'.shinian-retire-copy-'+id),retiredFolder=recycle?path.join(root,'retired'):null,quarantined=recycle?path.join(retiredFolder,path.basename(target)):path.join(root,'original'),journal=path.join(root,'RECOVERY.json');
 const custody=bounded?path.join(root,'custody'):null,custodyPayloadBytes=bounded?candidate.size+256*1024*1024:0,custodyBytes=custodyPayloadBytes*2;
 const multipartBinding=bounded?multipartBindingOf(sourceParents,targetParents):null;
 const record={id,operation,root,journal,source,target,quarantined,sourceProof:proofOf(witness),previousProof:proofOf(candidate),...(recycle?{recycle:true,witnessFingerprint}:bounded?{custodyVersion:4,custody,custodyBytes,custodyPayloadBytes,multipartBinding}:{})};
 let registration,rootStat,custodyStat;
 try{
  if(!bounded){await fs.mkdir(root,{mode:0o700});rootStat=await fs.lstat(root);}
  registration=await registerRecovery(record);
  if((requireDurable||bounded)&&!registration)throw Error('恢复登记不可用，不回收此版本');
  if(bounded){await recheck(targetParents);await fs.mkdir(root,{mode:0o700});rootStat=await fs.lstat(root);if(!rootStat.isDirectory()||rootStat.isSymbolicLink()||rootStat.devExact!==candidate.devExact||!hasExactIdentity(rootStat))throw changedError(root);await require('./custody-handoff').syncDir(path.dirname(root));}
  const manifest=JSON.stringify({version:2,transactionId:id,...record},null,2);
  if(bounded){await recheck(targetParents);if(!sameIdentity(rootStat,await optionalStat(fs,root)))throw changedError(root);await require('./custody-handoff').durable(journal,manifest);await require('./custody-handoff').syncDir(root);}
  else await fs.writeFile(journal,manifest,{flag:'wx',mode:0o600});
  const journalStat=await fs.lstat(journal);
  const verifyBound=async()=>{
   await recheck(sourceParents);await recheck(targetParents);
   if(multipartBinding){await assertDirectoryChain(multipartBinding.sourceParents);await assertDirectoryChain(multipartBinding.targetParents);}
   if(!sameIdentity(rootStat,await optionalStat(fs,root))||[source,target,root].some(p=>require('./sync-protection').intersectsProtected(p,require('./cloud-files').syncRoots())))throw changedError(root);
   if(!sameRevision(candidate,await optionalStat(fs,target))||!sameRevision(witness,await optionalStat(fs,source)))throw changedError(target);
   if(custodyStat&&(!sameRevision(custodyStat,await optionalStat(fs,custody))||await fs.fingerprint(custody)!==fingerprint))throw changedError(custody);
  };
  if(bounded){
   await verifyBound();
   const result=await require('./io-watchdog').copy(target,custody,{exclusive:true,expectedSource:record.previousProof});custodyStat=await fs.lstat(custody);
   if(!single(custodyStat)||sameIdentity(candidate,custodyStat)||sameIdentity(witness,custodyStat)||result.fingerprint!==fingerprint||await fs.fingerprint(custody)!==fingerprint)throw changedError(custody);
   await verifyBound();await require('./custody-handoff').syncDir(root);
   if(!await markRecovery(registration,'custody-verified',{fingerprint,custodyProof:proofOf(custodyStat)}))throw Error('撤销独立保管凭据未持久确认');
  }
  let retiredFolderProof=null;if(recycle){await fs.mkdir(retiredFolder,{mode:0o700});retiredFolderProof=proofOf(await fs.lstat(retiredFolder));}
  if(registration&&!await markRecovery(registration,'stage-verified',{fingerprint,note:recycle?'已核验旧件及新件的完整摘要':'原件和待撤销副本完整摘要相同'}))throw Error('撤销核验没有持久登记');
  if(registration&&!await markRecovery(registration,'source-cleanup-started'))throw Error('撤销隔离没有持久登记');
  const isolated=await quarantine.isolate(target,quarantined,candidate,async()=>{
   if(guard)await guard();
   if(bounded)await verifyBound();
   await recheck(sourceParents);await recheck(targetParents);
   if(multipartBinding){await assertDirectoryChain(multipartBinding.sourceParents);await assertDirectoryChain(multipartBinding.targetParents);}
   if(!sameIdentity(rootStat,await optionalStat(fs,root))||!sameRevision(witness,await optionalStat(fs,source))||(recycle&&!matchesProof(await fs.lstat(retiredFolder),retiredFolderProof)))throw changedError(source);
  },bounded?async(from,to)=>{
   await require('./custody-handoff').moveBound({source:from,target:to,directory:root,sourceParent:proofOf(targetParents.at(-1).st),targetParent:proofOf(rootStat),sourceProof:proofOf(candidate),sourceAncestorChain:targetParents,targetAncestorChain:[...targetParents,{dir:root,st:rootStat}]});
  }:undefined);
  if(bounded){await require('./custody-handoff').syncDir(root);await require('./custody-handoff').syncDir(path.dirname(target));if(!sameRevision(custodyStat,await optionalStat(fs,custody))||await fs.fingerprint(custody)!==fingerprint)throw changedError(custody);}
  if(await fs.fingerprint(source)!==witnessFingerprint||await fs.fingerprint(quarantined)!==fingerprint)throw changedError(quarantined);
  if(registration&&!await markRecovery(registration,'source-cleanup-finished',{fingerprint,note:'副本仅隔离，历史保存前不删除'}))throw Error('撤销隔离凭据未持久确认');
  const data={id:registration,root,quarantined,source,target,sourceProof:proofOf(witness),rootProof:proofOf(rootStat),journalProof:proofOf(journalStat),quarantinedProof:proofOf(isolated.stat),fingerprint,warning:isolated.warning,...(bounded?{custodyVersion:4,custody,custodyProof:proofOf(custodyStat),custodyBytes,multipartBinding}:{}),...(recycle?{recycle:true,witnessFingerprint,retiredFolderProof}:{})};
  if(!registration){await cleanupRetired(data,{trash,guard});return null;}return data;
 }catch(error){if(!registration&&error.code==='MOVE_CUSTODY_CAPACITY')throw error;error.retainedTarget=root;error.code='SOURCE_CLEANUP_FAILED';error.message+='；撤销未确认完成，保留全部现存位置：'+root;await markRecovery(registration,'recovery-required',{note:error.message});throw error;}
}
async function finalizeRetiredCopy(data,options={}){
 if(!data?.id)return {complete:false,reason:'缺少持久隔离登记'};
 if(!await markRecovery(data.id,'history-saved'))return {complete:false,reason:'历史阶段登记失败，保留旧件'};
 try{
  require('./cloud-files').assertMacCloudOutside(data.source,data.target,data.root,data.quarantined);
  if(data.custodyVersion===4){
   if(data.multipartBinding){await assertDirectoryChain(data.multipartBinding.sourceParents);await assertDirectoryChain(data.multipartBinding.targetParents);}
   const tx=await require('./recovery-registry').inspectRecoveryTransaction(data.id);
   const event=tx.events.find(e=>e.phase==='custody-verified');
   const c=await fs.lstat(data.custody),q=await fs.lstat(data.quarantined),w=await fs.lstat(data.source);
   if(!matchesProof(w,data.sourceProof)||await fs.fingerprint(data.source)!==data.fingerprint||!sameRevision(w,await optionalStat(fs,data.source)))throw changedError(data.source);
   if(tx.operation!=='retire-copy'||tx.journal.status!=='mapping-matches'||!tx.eventsValid||tx.locations.custody?.file!==data.custody||tx.locations.quarantined?.file!==data.quarantined||!tx.events.some(e=>e.phase==='source-cleanup-finished')||event?.fingerprint!==data.fingerprint||!single(c)||!single(q)||sameIdentity(c,q)||!sameRevision(c,event.custodyProof)||!sameRevision(q,data.quarantinedProof)||await fs.fingerprint(data.custody)!==data.fingerprint||await fs.fingerprint(data.quarantined)!==data.fingerprint||!sameRevision(c,await optionalStat(fs,data.custody))||!sameRevision(q,await optionalStat(fs,data.quarantined)))throw changedError(data.custody);
   if(data.multipartBinding){await assertDirectoryChain(data.multipartBinding.sourceParents);await assertDirectoryChain(data.multipartBinding.targetParents);}
   if(!await markRecovery(data.id,'custody-retained',{fingerprint:data.fingerprint,custodyProof:proofOf(c),note:'撤销原件双件独立保留，历史已保存，容量仍预约'}))throw Error('保管历史凭据未确认');
   const reason='已隔离副本，双件独立保管继续保留；未执行永久清理或容量释放';
   if(!await markRecovery(data.id,'cleanup-pending',{note:reason}))throw Error('撤销保管状态未持久确认');
   return {complete:false,retired:true,custodyRetained:true,reason};
  }
  await cleanupRetired(data,options);await markRecovery(data.id,'completed');return {complete:true};
 }
 catch(error){await markRecovery(data.id,'cleanup-pending',{note:error.message});return {complete:false,reason:error.message};}
}
module.exports={retireCopy,finalizeRetiredCopy};
