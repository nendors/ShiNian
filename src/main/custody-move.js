'use strict';
const path=require('node:path'),{randomUUID}=require('node:crypto'),native=require('node:fs/promises');
const fs=require('./filesystem'),{copy}=require('./io-watchdog');
const {checkedParent,recheck,assertDirectoryChain,matchesProof,independentRetirementBlocked}=require('./verified-copy');
const {registerRecovery,markRecovery,isRecoveryRegistryConfigured}=require('./recovery-registry'),{proofOf,multipartBindingOf}=require('./recovery-format');
const {sameIdentity,sameRevision,sameContentRevision,hasExactIdentity,changedError,existsError,optionalStat}=require('./safe-install');
const quarantine=require('./private-quarantine'),{MAX_BYTES}=require('./move-custody-capacity');
const eligible=s=>s?.isFile?.()&&!s.isSymbolicLink()&&hasExactIdentity(s)&&s.nlink===1&&Number.isSafeInteger(s.size)&&s.size>=0;
async function syncDir(file){const h=await native.open(file,'r');try{await h.sync();}finally{await h.close();}}
async function phase(id,name,detail){if(!await markRecovery(id,name,detail))throw Error('独立原件保管登记未确认，保留所有候选');}
async function exact(file,expected,hash,{renamed=false}={}){
 const st=await optionalStat(fs,file);
 if(!eligible(st)||!(renamed?sameContentRevision(expected,st):sameRevision(expected,st))||await fs.fingerprint(file)!==hash||!sameRevision(st,await optionalStat(fs,file)))throw changedError(file);
 return st;
}
async function executeCustodyMove(item,sourceStat,validateSource,restoreDates,progress=()=>{},verifyCopy,{requireExistingParent=false}={}){
 if(!['linux','darwin'].includes(process.platform)||item.workflowPlan||item.allowCustodyMove===false||!eligible(sourceStat)||!isRecoveryRegistryConfigured())throw independentRetirementBlocked();
 const {source,target}=item,size=sourceStat.size,custodyPayloadBytes=size+128*1024*1024,custodyBytes=custodyPayloadBytes*3;
 if(!Number.isSafeInteger(custodyBytes)||custodyBytes>MAX_BYTES)throw Object.assign(Error('独立保管容量预约超上限，原件保留'),{code:'MOVE_CUSTODY_CAPACITY'});
 const sourceParents=await checkedParent(source),parents=await checkedParent(target,!requireExistingParent);
 await recheck(sourceParents);await recheck(parents);if(await optionalStat(fs,target))throw existsError(target);
 if(validateSource)await validateSource();
 const fingerprint=await fs.fingerprint(source);await exact(source,sourceStat,fingerprint);
 const id=randomUUID(),root=path.join(path.dirname(target),'.shinian-verified-move-'+id),sourceRoot=path.join(path.dirname(source),'.shinian-verified-move-source-'+id),staged=path.join(root,'incoming'),quarantined=path.join(sourceRoot,'original'),custody=path.join(sourceRoot,'custody'),journal=path.join(root,'RECOVERY.json');
 const multipartBinding=multipartBindingOf(sourceParents,parents);
 const record={multipartBinding,id,operation:'verified-move',root,journal,source,target,staged,sourceRoot,quarantined,sourceProof:process.platform==='darwin'?{...proofOf(sourceStat),birthtimeNsExact:sourceStat.birthtimeNsExact}:proofOf(sourceStat),custodyVersion:1,custody,custodyBytes,custodyPayloadBytes};
 const registration=await registerRecovery(record);if(!registration)throw independentRetirementBlocked();
 let rootStat,sourceRootStat,journalStat,custodyStat,stageStat,targetStat,quarantinedStat;
 const guard=async()=>{
  require('./cloud-files').assertMacCloudOutside(source,target,root,sourceRoot);
  await recheck(sourceParents);await recheck(parents);await assertDirectoryChain(multipartBinding.sourceParents);await assertDirectoryChain(multipartBinding.targetParents);
  if(rootStat&&!sameIdentity(rootStat,await optionalStat(fs,root))||sourceRootStat&&!sameIdentity(sourceRootStat,await optionalStat(fs,sourceRoot)))throw changedError(root);
 };
 const copyBound=async(file)=>{
  if(validateSource)await validateSource();await guard();await exact(source,sourceStat,fingerprint);
  const result=await copy(source,file,{exclusive:true,progress,expectedSource:record.sourceProof}),after=await fs.lstat(file);
  if(!eligible(after)||sameIdentity(after,sourceStat)||result.fingerprint!==fingerprint)throw changedError(file);
  await exact(source,sourceStat,fingerprint);return exact(file,after,fingerprint);
 };
 try{
  await guard();await fs.mkdir(root,{mode:0o700});rootStat=await fs.lstat(root);await syncDir(path.dirname(root));
  await fs.mkdir(sourceRoot,{mode:0o700});sourceRootStat=await fs.lstat(sourceRoot);await syncDir(path.dirname(sourceRoot));if(sourceRootStat.devExact!==sourceStat.devExact||rootStat.devExact!==parents.at(-1).st.devExact)throw changedError(sourceRoot);await guard();
  const h=await native.open(journal,'wx',0o600);
  try{await h.writeFile(JSON.stringify({version:2,transactionId:id,...record}));await h.sync();}finally{await h.close();}
  journalStat=await fs.lstat(journal);await syncDir(root);
  custodyStat=await copyBound(custody);await syncDir(sourceRoot);
  await phase(id,'custody-verified',{fingerprint,custodyProof:process.platform==='darwin'?{...proofOf(custodyStat),birthtimeNsExact:custodyStat.birthtimeNsExact}:proofOf(custodyStat)});
  stageStat=await copyBound(staged);item.target=staged;
  try{if(restoreDates)await restoreDates();}finally{item.target=target;}
  const dated=await fs.lstat(staged);if(!sameIdentity(stageStat,dated))throw changedError(staged);
  stageStat=await exact(staged,dated,fingerprint);
  if(sameIdentity(stageStat,custodyStat))throw changedError(custody);
  await syncDir(root);await phase(id,'stage-verified',{fingerprint});
  if(validateSource)await validateSource();await exact(source,sourceStat,fingerprint);await exact(custody,custodyStat,fingerprint);await guard();
  const macBound=process.platform==='darwin'?(fromChain,toChain)=>async(from,to,st)=>{
   await guard();await assertDirectoryChain(fromChain);await assertDirectoryChain(toChain);
   await require('./custody-handoff').moveBound({source:from,target:to,directory:path.dirname(to),sourceParent:proofOf(fromChain.at(-1).st),targetParent:proofOf(toChain.at(-1).st),sourceProof:proofOf(st),sourceAncestorChain:fromChain,targetAncestorChain:toChain});
  }:null;
  await quarantine.isolate(staged,target,stageStat,guard,macBound?macBound([...parents,{dir:root,st:rootStat}],parents):undefined);if(await optionalStat(fs,staged))throw changedError(staged);
  targetStat=await exact(target,stageStat,fingerprint,{renamed:true});await syncDir(path.dirname(target));await syncDir(root);
  await phase(id,'target-installed',{fingerprint});if(verifyCopy&&await verifyCopy()!==fingerprint)throw changedError(target);
  if(validateSource)await validateSource();await exact(source,sourceStat,fingerprint);await exact(custody,custodyStat,fingerprint);await exact(target,targetStat,fingerprint);
  await phase(id,'source-cleanup-started');
  const isolated=await quarantine.isolate(source,quarantined,sourceStat,async()=>{await guard();await exact(custody,custodyStat,fingerprint);await exact(target,targetStat,fingerprint);},macBound?macBound(sourceParents,[...sourceParents,{dir:sourceRoot,st:sourceRootStat}]):undefined);
  quarantinedStat=isolated.stat;await syncDir(sourceRoot);await syncDir(path.dirname(source));await guard();
  await exact(custody,custodyStat,fingerprint);await exact(quarantined,quarantinedStat,fingerprint);await exact(target,targetStat,fingerprint);
  if(sameIdentity(custodyStat,targetStat)||sameIdentity(custodyStat,quarantinedStat)||sameIdentity(quarantinedStat,targetStat))throw changedError(custody);
  await phase(id,'source-cleanup-finished',{fingerprint,note:'源名已隔离；独立原始字节继续保管'});
  item.undoFingerprint=fingerprint;item.custodyRetention={id,state:'pending-history',file:custody,original:quarantined,reservedBytes:custodyBytes};
  if(isolated.warning)item.cleanupWarning=isolated.warning;
  item.copyRecovery={multipartBinding,id,root,sourceRoot,quarantined,custody,custodyMove:1,rootProof:proofOf(rootStat),sourceRootProof:proofOf(sourceRootStat),journalProof:proofOf(journalStat),custodyProof:process.platform==='darwin'?{...proofOf(custodyStat),birthtimeNsExact:custodyStat.birthtimeNsExact}:proofOf(custodyStat),stagedProof:proofOf(stageStat),targetProof:proofOf(targetStat),quarantinedProof:proofOf(quarantinedStat),custodyBytes};
  return item;
 }catch(error){
  item.target=target;delete item.undoFingerprint;error.retainedTarget=rootStat?root:sourceRoot;error.code='SOURCE_CLEANUP_FAILED';
  error.message+='；独立保管预约与所有候选继续保留，检查恢复登记';await markRecovery(id,'recovery-required',{note:error.message});throw error;
 }
}
async function finalizeCustodyMove(item){
 const d=item.copyRecovery;if(d?.custodyMove!==1||!d.id)return;
 try{
  await phase(d.id,'history-saved');
  const {root,sourceRoot,custody,quarantined}=d,journal=path.join(root,'RECOVERY.json'),staged=path.join(root,'incoming');
  if(custody!==path.join(sourceRoot,'custody')||quarantined!==path.join(sourceRoot,'original')||!item.undoFingerprint||await optionalStat(fs,staged))throw changedError(root);
  const parents=await checkedParent(item.target),sourceParents=await checkedParent(item.source);
  if(d.multipartBinding){await assertDirectoryChain(d.multipartBinding.sourceParents);await assertDirectoryChain(d.multipartBinding.targetParents);}
  const [r,s,j,c,q,t]=await Promise.all([fs.lstat(root),fs.lstat(sourceRoot),fs.lstat(journal),fs.lstat(custody),fs.lstat(quarantined),fs.lstat(item.target)]);
  if(!matchesProof(r,d.rootProof)||!matchesProof(s,d.sourceRootProof)||!matchesProof(j,d.journalProof)||!matchesProof(c,d.custodyProof)||!matchesProof(q,d.quarantinedProof)||!matchesProof(t,d.targetProof)||!sameRevision(c,d.custodyProof)||!sameRevision(q,d.quarantinedProof)||!sameRevision(t,d.targetProof)||sameIdentity(c,q)||sameIdentity(c,t)||sameIdentity(q,t))throw changedError(custody);
  await exact(custody,c,item.undoFingerprint);await exact(quarantined,q,item.undoFingerprint);await exact(item.target,t,item.undoFingerprint);
  await recheck(parents);await recheck(sourceParents);
  if(d.multipartBinding){await assertDirectoryChain(d.multipartBinding.sourceParents);await assertDirectoryChain(d.multipartBinding.targetParents);}
  await phase(d.id,'custody-retained',{fingerprint:item.undoFingerprint,custodyProof:d.custodyProof,note:'历史已确认；独立保管及原隔离件继续保留，不自动永久删除'});
  item.custodyRetention={id:d.id,state:'retained',file:custody,original:quarantined,reservedBytes:d.custodyBytes};
  const reason='移动已核验，独立保管与隔离原件仍可恢复，未执行永久清理';item.cleanupWarning=reason;return {complete:false,moved:true,custodyRetained:true,reason};
 }catch(error){await markRecovery(d.id,'cleanup-pending',{note:error.message});item.retainedTarget=d.sourceRoot;return {complete:false,reason:error.message};}
}
module.exports={executeCustodyMove,finalizeCustodyMove};
