'use strict';
// Native exclusive name movement, with an independent recovery copy rather than staging hard links. The durable
// journal records the exact original identity and every potential location
// before the first name changes. Unknown outcomes are never retried.
const path=require('node:path'),{randomUUID}=require('node:crypto');
const fs=require('./filesystem'),native=require('node:fs/promises'),{copy}=require('./io-watchdog');
const {checkedParent,recheck,matchesProof,assertDirectoryChain}=require('./verified-copy');
const {registerRecovery,markRecovery}=require('./recovery-registry');
const {proofOf}=require('./recovery-format');
const {hasExactIdentity,sameIdentity,sameRevision,sameContentRevision,optionalStat,changedError,existsError}=require('./safe-install');
const {samePath}=require('../shared/path-key');
const quarantine=require('./private-quarantine');
const {intersectsProtected}=require('./sync-protection');

function singleFile(s){return !!s&&s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&hasExactIdentity(s);}
function nativeEligible(item,stat,protectedRoots=[]){
 return item?.action==='move'&&item.allowFastMove!==false&&!item.syncProtection&&!item.workflowPlan&&!item.directory&&item.conflictPolicy!=='overwrite'&&singleFile(stat)&&
  path.isAbsolute(item.source)&&path.isAbsolute(item.target)&&!samePath(item.source,item.target)&&
  !require('./temporary-files').isTemporaryName(path.basename(item.source))&&!require('./temporary-files').isTemporaryName(path.basename(item.target))&&
  ![item.source,item.target].some(p=>require('./safe-install').isRecoveryArtifact(p)||intersectsProtected(p,protectedRoots));
}
const parentProofs=chain=>chain.map(({dir,st})=>({dir,st:{...proofOf(st),birthtimeNsExact:st.birthtimeNsExact}}));
const windowsBoundPlan=(source,target,sourceParents,targetParents,st)=>({source,target,directory:path.win32.dirname(target),sourceAncestorChain:parentProofs(sourceParents),targetAncestorChain:parentProofs(targetParents),sourceProof:{...proofOf(st),birthtimeNsExact:st.birthtimeNsExact}});
async function syncDir(file){if(process.platform==='win32')return;const h=await native.open(file,'r');try{await h.sync();}finally{await h.close();}}
async function requirePhase(id,name,detail){if(!await markRecovery(id,name,detail))throw Error('原生移动恢复登记未确认，停止操作');}
async function executeNativeMove(item,sourceStat,validateSource,verifyCopy,{protectedRoots=[],residentCheck,moveExclusive,progress=()=>{},boundMove=false}={}){
 if(!nativeEligible(item,sourceStat,protectedRoots)||typeof residentCheck!=='function'||typeof moveExclusive!=='function')throw Error('原生安全移动前置条件未满足');
 const {source,target}=item,sourceParents=await checkedParent(source),parents=await checkedParent(target);
 const sameVolume=()=>[sourceParents.at(-1).st,parents.at(-1).st].every(s=>hasExactIdentity(s)&&s.devExact===sourceStat.devExact);
 if(!sameVolume())throw Error('原生安全移动只支持可确认同卷');
 // Source and destination parent, not an absent destination, must be
 // verified resident and not reparse/sync paths by the caller's checker.
 const guardParents=async()=>{await recheck(sourceParents);await recheck(parents);if(['linux','darwin'].includes(process.platform)||boundMove){await assertDirectoryChain(sourceParents);await assertDirectoryChain(parents);}await residentCheck([...new Set([...sourceParents.map(x=>x.dir),...parents.map(x=>x.dir)])]);};
 await guardParents();await residentCheck([source]);if(validateSource)await validateSource();
 if(!sameRevision(sourceStat,await optionalStat(fs,source))||!singleFile(await optionalStat(fs,source)))throw changedError(source);
 if(await optionalStat(fs,target))throw existsError(target);
 const fingerprint=await fs.fingerprint(source);
 if(validateSource)await validateSource();if(!sameRevision(sourceStat,await optionalStat(fs,source)))throw changedError(source);
 const id=randomUUID(),root=path.join(path.dirname(source),'.shinian-verified-move-native-'+id),quarantined=path.join(root,'original'),journal=path.join(root,'RECOVERY.json');
 const workflowBinding=(['linux','darwin'].includes(process.platform)||item.requireNativeCustody||boundMove)&&!item.renameBinding?{version:1,sourceParents:parentProofs(sourceParents),targetParents:parentProofs(parents)}:null;
 const custodyBytes=sourceStat.size+256*1024*1024,record={id,operation:'native-move',root,journal,source,target,quarantined,sourceProof:{...proofOf(sourceStat),birthtimeNsExact:sourceStat.birthtimeNsExact},custodyVersion:2,custody:quarantined,custodyBytes,custodyPayloadBytes:custodyBytes,...(item.renameBinding?{renameBinding:item.renameBinding}:workflowBinding?{workflowBinding}:{})};
 let journalStat=null,registration=null,rootStat=null;
 const guard=async()=>{await guardParents();if(item.renameBinding)await require('./verified-copy').assertDirectoryChain(item.renameBinding.parents);if(!sameIdentity(rootStat,await optionalStat(fs,root)))throw changedError(root);await residentCheck([root]);};
 const checkFile=async(file,before)=>{
  await residentCheck([file]);const now=await optionalStat(fs,file);
  if(!singleFile(now)||!sameContentRevision(before,now))throw Object.assign(changedError(file),{nativeCheck:'identity-or-size-mtime'});
  if(before.birthtimeNsExact!==now.birthtimeNsExact)throw Object.assign(changedError(file),{nativeCheck:'creation-time'});
  if(await fs.fingerprint(file)!==fingerprint)throw Object.assign(changedError(file),{nativeCheck:'fingerprint'});
  if(!sameRevision(now,await optionalStat(fs,file)))throw Object.assign(changedError(file),{nativeCheck:'changed-during-verification'});
  await guard();return now;
 };
 try{
  registration=await registerRecovery(record);
  if(!registration)throw Error('原生移动要求持久恢复登记');
  await fs.mkdir(root,{mode:0o700});rootStat=await fs.lstat(root);if(rootStat.isSymbolicLink()||!rootStat.isDirectory()||rootStat.devExact!==sourceStat.devExact)throw changedError(root);await syncDir(path.dirname(root));
  await guard();const handle=await native.open(journal,'wx',0o600);
  try{await handle.writeFile(JSON.stringify({...record,version:2,transactionId:id},null,2));await handle.sync();}
  finally{await handle.close();}
  journalStat=await fs.lstat(journal);
  await guard();if(validateSource)await validateSource();await checkFile(source,sourceStat);
  // Keep an INDEPENDENT verified recovery copy before moving the original.
  // Same-volume rename preserves the original file identity and generates
  // the native name-change event. No created hardlink is used at any step.
  const backup=await copy(source,quarantined,{exclusive:true,progress,expectedSource:record.sourceProof});
  const backupStat=await fs.lstat(quarantined);
  if(!singleFile(backupStat)||sameIdentity(backupStat,sourceStat)||backup.fingerprint!==fingerprint||await fs.fingerprint(quarantined)!==fingerprint||!sameRevision(backupStat,await optionalStat(fs,quarantined)))throw changedError(quarantined);
  await syncDir(root);
  await requirePhase(registration,'custody-verified',{fingerprint,custodyProof:proofOf(backupStat)});
  await requirePhase(registration,'stage-verified',{fingerprint,note:'独立恢复副本与原件内容已核验'});
  await guard();if(validateSource)await validateSource();await checkFile(source,sourceStat);
  if(!sameRevision(sourceStat,await optionalStat(fs,source)))throw changedError(source);
  if(await optionalStat(fs,target))throw existsError(target);
  await requirePhase(registration,'source-cleanup-started',{note:'原件将以同卷独占原生重命名发布'});
  const published=await quarantine.isolate(source,target,sourceStat,async()=>{await guard();if(!sameRevision(backupStat,await optionalStat(fs,quarantined))||await fs.fingerprint(quarantined)!==fingerprint)throw changedError(quarantined);},moveExclusive);
  await syncDir(path.dirname(source));if(path.dirname(target)!==path.dirname(source))await syncDir(path.dirname(target));
  const targetStat=await checkFile(target,sourceStat);if(item.renameBinding)await require('./in-place-rename-plan').assertRenameBinding(item,true);
  if(published.warning)item.cleanupWarning=published.warning;
  if(!sameRevision(backupStat,await optionalStat(fs,quarantined))||await fs.fingerprint(quarantined)!==fingerprint)throw changedError(quarantined);
  await requirePhase(registration,'target-installed',{fingerprint});
  await requirePhase(registration,'source-cleanup-finished',{fingerprint,note:'原件已移动，独立恢复副本保留至历史持久保存'});
  if(verifyCopy&&await verifyCopy()!==fingerprint)throw changedError(target);
  if(!sameRevision(targetStat,await optionalStat(fs,target)))throw changedError(target);
  // fastMove preserves the established identity-based rename-success
  // predicate, not a promise about throughput in native compatibility mode.
  item.fastMove=true;item.nativeIndexCompatibleMove=true;item.undoFingerprint=fingerprint;
  item.custodyRetention={id:registration,state:'pending-history',file:quarantined,reservedBytes:custodyBytes};
  item.copyRecovery={nativeMove:true,custodyVersion:2,custodyBytes,id:registration,root,rootProof:proofOf(rootStat),journalProof:proofOf(journalStat),quarantined,quarantinedProof:proofOf(backupStat),targetProof:{...proofOf(targetStat),birthtimeNsExact:targetStat.birthtimeNsExact},...(item.renameBinding?{renameBinding:item.renameBinding}:workflowBinding?{workflowBinding}:{})};
  return item;
 }catch(error){
  // The original may already be in the stage or destination. Never delete
  // or overwrite any candidate or automatically repeat an uncertain rename.
  delete item.undoFingerprint;
  if(!registration&&error.code==='MOVE_CUSTODY_CAPACITY')throw error;
  error.retainedTarget=root;error.code='SOURCE_CLEANUP_FAILED';if(error.nativeCheck)error.message+='（核验阶段：'+error.nativeCheck+'）';error.message+='；原生移动未确认，保留原件、目标和已登记暂存供恢复中心核验';
  if(registration)await markRecovery(registration,'recovery-required',{note:error.message});
  throw error;
 }
}
async function finalizeNativeMove(item,{protectedRoots=()=>[]}={}){
 const data=item.copyRecovery;if(!data?.nativeMove||!data.id||!data.root)return;
 try{
  await requirePhase(data.id,'history-saved');
  const root=data.root,journal=path.join(root,'RECOVERY.json'),quarantined=path.join(root,'original'),sourceParents=await checkedParent(item.source),parents=await checkedParent(item.target);
  await recheck(sourceParents);await recheck(parents);
  const guardOriginal=async()=>{
   if(data.custodyVersion!==2||data.renameBinding||!['linux','darwin'].includes(process.platform)&&!data.workflowBinding)return;
   const {record}=await require('./recovery-registry').nativeChainRegistration(data.id);
   if(record.source!==item.source||record.target!==item.target||record.root!==data.root||JSON.stringify(record.workflowBinding)!==JSON.stringify(data.workflowBinding))throw Error('原始移动登记或完整父链证明已变化');
   if(record.workflowBinding){await assertDirectoryChain(record.workflowBinding.sourceParents);await assertDirectoryChain(record.workflowBinding.targetParents);}
  };
  await guardOriginal();
  if(item.renameBinding||data.renameBinding)await require('./in-place-rename-plan').assertRenameBinding(item,true);
  const guardProtection=()=>{const roots=[...(typeof protectedRoots==='function'?protectedRoots():protectedRoots),...require('./cloud-files').syncRoots()];if([item.source,item.target,root,quarantined].some(p=>intersectsProtected(p,roots)))throw Error('同步位置变化，保留恢复副本');};
  guardProtection();
  if(process.platform==='win32'){
   const cloud=require('./cloud-files'),files=[...new Set([item.target,quarantined,root,...sourceParents.map(x=>x.dir),...parents.map(x=>x.dir)])];
   const attrs=await cloud.readAttributes(files,{recursiveDirectories:false,timeoutMs:5000});if(attrs.length!==files.length||attrs.some(a=>cloud.isStrictUnknown(a)||cloud.isOnlineOnly(a)))throw Error('目标或恢复副本驻留未知，保留恢复副本');
  }
  const target=await optionalStat(fs,item.target),rootStat=await optionalStat(fs,root),journalStat=await optionalStat(fs,journal),backup=await optionalStat(fs,quarantined);
  if(!matchesProof(rootStat,data.rootProof)||!matchesProof(journalStat,data.journalProof)||!matchesProof(target,data.targetProof)||!singleFile(target)||data.targetProof.birthtimeNsExact!==target.birthtimeNsExact||!sameContentRevision(data.targetProof,target)||data.quarantined!==quarantined||!matchesProof(backup,data.quarantinedProof)||!singleFile(backup)||sameIdentity(backup,target)||!item.undoFingerprint||await fs.fingerprint(item.target)!==item.undoFingerprint||await fs.fingerprint(quarantined)!==item.undoFingerprint)throw changedError(root);
  if(!sameRevision(target,await optionalStat(fs,item.target)))throw changedError(item.target);
  if(JSON.stringify((await fs.readdir(root)).sort())!==JSON.stringify(['RECOVERY.json','original'].sort()))throw changedError(root);
  await recheck(sourceParents);await recheck(parents);
  if(!sameRevision(journalStat,await optionalStat(fs,journal))||!sameIdentity(rootStat,await optionalStat(fs,root))||!sameRevision(backup,await optionalStat(fs,quarantined))||!sameRevision(target,await optionalStat(fs,item.target)))throw changedError(root);
  await guardOriginal();guardProtection();if(item.renameBinding||data.renameBinding)await require('./in-place-rename-plan').assertRenameBinding(item,true);
  if(data.custodyVersion!==2){const reason='旧原生移动的独立恢复副本没有安全释放授权，继续保留';await markRecovery(data.id,'cleanup-pending',{note:reason});item.cleanupWarning=reason;return {complete:false,reason};}
  const reason='原生移动已核验，独立恢复副本继续保管，未执行永久清理';
  await requirePhase(data.id,'custody-retained',{fingerprint:item.undoFingerprint,custodyProof:data.quarantinedProof,note:reason});
  item.custodyRetention={id:data.id,state:'retained',file:quarantined,reservedBytes:data.custodyBytes};item.cleanupWarning=reason;
  return {complete:false,moved:true,custodyRetained:true,reason};
 }catch(error){await markRecovery(data.id,'cleanup-pending',{note:error.message});return {complete:false,reason:error.message};}
}
async function tryWindowsNativeMove(item,stat,validateSource,verifyCopy,{protectedRoots=[],progress=()=>{}}={}){
 if(process.platform!=='win32'||!require('./recovery-registry').isRecoveryRegistryConfigured())return null;
 const cloud=require('./cloud-files'),currentRoots=()=>[...new Set([...(typeof protectedRoots==='function'?protectedRoots():protectedRoots),...cloud.syncRoots()])],roots=currentRoots();
 if(!nativeEligible(item,stat,roots)||![item.source,item.target].every(p=>/^[a-z]:[\\]/i.test(p)))return null;
 const sourceParents=await checkedParent(item.source),parents=await checkedParent(item.target);
 if(![sourceParents.at(-1).st,parents.at(-1).st].every(p=>hasExactIdentity(p)&&p.devExact===stat.devExact))return null;
 const residentCheck=async files=>{
  if(files.some(p=>cloud.isUnderRoot(p,currentRoots()))||[item.source,item.target].some(p=>intersectsProtected(p,currentRoots())))throw Error('同步保护路径不支持原生移动');
  const attrs=await cloud.readAttributes(files,{recursiveDirectories:false,timeoutMs:5000});
  if(attrs.length!==files.length||attrs.some(a=>cloud.isStrictUnknown(a)||cloud.isOnlineOnly(a)))throw Error('文件或父目录驻留未知，拒绝原生移动');
 };
 // Read-only probe: restrict to actual local NTFS roots. Unsupported roots
 // can keep the old safe move path, but after a native operation starts,
 // no failure ever authorizes a fallback or repeat.
 const native=require('./windows-exclusive-mover');
 try{await native.probeWindowsSameVolumeExclusive(item.source,item.target);}
 catch(error){if(error.code==='ENOTSUP'||error.code==='EXDEV')return null;throw error;}
 await residentCheck([...new Set([item.source,...sourceParents.map(x=>x.dir),...parents.map(x=>x.dir)])]);
 const moveExclusive=async(from,to,sourceStat)=>{
  await residentCheck([from,path.dirname(to)]);await assertDirectoryChain(sourceParents);await assertDirectoryChain(parents);
  if(item.renameBinding)await require('./in-place-rename-plan').assertRenameBinding(item);
  await require('./windows-retained-io').moveFile(windowsBoundPlan(from,to,sourceParents,parents,sourceStat));
 };
 return executeNativeMove(item,stat,validateSource,verifyCopy,{protectedRoots:roots,residentCheck,moveExclusive,progress,boundMove:true});
}
async function tryPosixBoundMove(item,stat,validateSource,verifyCopy,{protectedRoots=[],progress=()=>{}}={}){
 if(!['linux','darwin'].includes(process.platform)||item.workflowPlan||item.inPlaceRename&&!item.renameBinding||item.allowCustodyMove===false||!require('./recovery-registry').isRecoveryRegistryConfigured())return null;
 const currentRoots=()=>[...new Set([...(typeof protectedRoots==='function'?protectedRoots():protectedRoots),...require('./cloud-files').syncRoots()])];
 if(item.allowCustodyMove===false||!nativeEligible(item,stat,currentRoots()))throw require('./verified-copy').independentRetirementBlocked();
 const sourceParents=await checkedParent(item.source),parents=await checkedParent(item.target),sourceParent=sourceParents.at(-1).st,targetParent=parents.at(-1).st;
 if(sourceParent.devExact!==stat.devExact||targetParent.devExact!==stat.devExact)return null;
 const residentCheck=async files=>{
  if([item.source,item.target].some(p=>intersectsProtected(p,currentRoots())))throw Error('同步保护路径变化，停止普通共享保管移动');
  await assertDirectoryChain(sourceParents);await assertDirectoryChain(parents);
  for(const file of files){const entry=await optionalStat(fs,file);if(!entry||entry.isSymbolicLink()||!entry.isFile()&&!entry.isDirectory())throw changedError(file);}
 };
 const moveExclusive=async(from,to,sourceStat)=>{
  await residentCheck([from,path.dirname(to)]);
  if(item.renameBinding)await require('./in-place-rename-plan').assertRenameBinding(item);
  await require('./custody-handoff').moveBound({source:from,target:to,directory:path.dirname(to),sourceParent:proofOf(sourceParent),targetParent:proofOf(targetParent),sourceProof:proofOf(sourceStat),...(item.renameBinding?{ancestorChain:item.renameBinding.parents}:{sourceAncestorChain:sourceParents,targetAncestorChain:parents})});
 };
 return executeNativeMove(item,stat,validateSource,verifyCopy,{protectedRoots:currentRoots(),residentCheck,moveExclusive,progress});
}
module.exports={windowsBoundPlan,executeNativeMove,finalizeNativeMove,nativeEligible,tryWindowsNativeMove,tryPosixBoundMove};
