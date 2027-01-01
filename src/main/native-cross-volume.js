'use strict';
// Cross-volume ordinary file movement with actual rename publication on the
// target volume: independent copy first, original remains on its own volume
// until the installed target is verified. Never hardlink the published name.
const path=require('node:path'),{randomUUID}=require('node:crypto'),native=require('node:fs/promises');
const fs=require('./filesystem'),{copy}=require('./io-watchdog');
const {checkedParent,recheck,assertDirectoryChain,matchesProof}=require('./verified-copy');
const {registerRecovery,markRecovery}=require('./recovery-registry'),{proofOf,multipartBindingOf}=require('./recovery-format');
const {hasExactIdentity,sameIdentity,sameRevision,sameContentRevision,changedError,existsError,optionalStat}=require('./safe-install');
const {intersectsProtected}=require('./sync-protection'),quarantine=require('./private-quarantine');
const PUBLICATION='native-rename-v1';
function singleFile(s){return !!s&&s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&hasExactIdentity(s);}
async function syncDir(file){if(process.platform==='win32')return;const h=await native.open(file,'r');try{await h.sync();}finally{await h.close();}}
async function phase(id,name,detail){if(!await markRecovery(id,name,detail))throw Error('跨卷原生发布恢复登记未确认，保留所有候选');}
function proofWithBirth(st){return {...proofOf(st),birthtimeNsExact:st.birthtimeNsExact};}
function liveProtection(item,roots,paths=[]){
 if([item.source,item.target,...paths].some(p=>intersectsProtected(p,[...(typeof roots==='function'?roots():roots),...require('./cloud-files').syncRoots()])))throw Error('同步保护路径变化，停止跨卷原生发布');
}
async function executeNativeCrossVolumeMove(item,sourceStat,validateSource,restoreDates,progress=()=>{},verifyCopy,{protectedRoots=[],residentCheck,moveExclusive,boundMove=false}={}){
 if(!require('./native-move').nativeEligible(item,sourceStat,typeof protectedRoots==='function'?protectedRoots():protectedRoots)||typeof residentCheck!=='function'||typeof moveExclusive!=='function')throw Error('跨卷原生发布前置条件未满足');
 const {source,target}=item,sourceParents=await checkedParent(source),parents=await checkedParent(target);
 const srcParent=sourceParents.at(-1).st,dstParent=parents.at(-1).st;
 if(!hasExactIdentity(srcParent)||!hasExactIdentity(dstParent)||srcParent.devExact!==sourceStat.devExact||dstParent.devExact===sourceStat.devExact)throw Error('跨卷原生发布要求精确不同本机卷');
 const multipartBinding=process.platform==='linux'||boundMove?multipartBindingOf(sourceParents,parents):null;
 const guardParents=async()=>{liveProtection(item,protectedRoots);await recheck(sourceParents);await recheck(parents);if(multipartBinding){await assertDirectoryChain(multipartBinding.sourceParents);await assertDirectoryChain(multipartBinding.targetParents);}await residentCheck([...new Set([...sourceParents.map(x=>x.dir),...parents.map(x=>x.dir)])]);};
 await guardParents();await residentCheck([source]);if(validateSource)await validateSource();
 if(!singleFile(await optionalStat(fs,source))||!sameRevision(sourceStat,await optionalStat(fs,source)))throw changedError(source);
 if(await optionalStat(fs,target))throw existsError(target);
 const id=randomUUID(),root=path.join(path.dirname(target),'.shinian-verified-move-'+id),staged=path.join(root,'incoming'),journal=path.join(root,'RECOVERY.json'),
 sourceRoot=path.join(path.dirname(source),'.shinian-verified-move-source-'+id),quarantined=path.join(sourceRoot,'original'),custody=path.join(sourceRoot,'custody');
 const custodyPayloadBytes=sourceStat.size+256*1024*1024,custodyBytes=custodyPayloadBytes*3,record={...(multipartBinding?{multipartBinding}:{}),id,operation:'verified-move',publication:PUBLICATION,root,journal,source,target,staged,sourceRoot,quarantined,sourceProof:boundMove?proofWithBirth(sourceStat):proofOf(sourceStat),custodyVersion:3,custody,custodyBytes,custodyPayloadBytes};
 const fingerprint=await fs.fingerprint(source);if(!sameRevision(sourceStat,await optionalStat(fs,source)))throw changedError(source);
 let registration=null,rootStat=null,sourceRootStat=null,journalStat=null,custodyStat=null;
 const guard=async()=>{await guardParents();liveProtection(item,protectedRoots,[root,sourceRoot]);if(!rootStat.isDirectory()||rootStat.isSymbolicLink()||rootStat.devExact!==dstParent.devExact||!sameIdentity(rootStat,await optionalStat(fs,root)))throw changedError(root);await residentCheck(sourceRootStat?[root,sourceRoot]:[root]);if(sourceRootStat&&(!sourceRootStat.isDirectory()||sourceRootStat.isSymbolicLink()||sourceRootStat.devExact!==srcParent.devExact||!sameIdentity(sourceRootStat,await optionalStat(fs,sourceRoot))))throw changedError(sourceRoot);};
 const verify=async(file,expected,allowRenamed=false)=>{
  await residentCheck([file]);const now=await optionalStat(fs,file);
  if(!singleFile(now)||!(allowRenamed?sameContentRevision(expected,now):sameRevision(expected,now))||now.birthtimeNsExact!==expected.birthtimeNsExact||await fs.fingerprint(file)!==fingerprint||!sameRevision(now,await optionalStat(fs,file)))throw changedError(file);
  await guard();return now;
 };
 try{
  registration=await registerRecovery(record);
  if(!registration)throw Error('跨卷原生发布要求持久恢复登记');
  await fs.mkdir(root,{mode:0o700});rootStat=await fs.lstat(root);await syncDir(path.dirname(root));await fs.mkdir(sourceRoot,{mode:0o700});sourceRootStat=await fs.lstat(sourceRoot);await syncDir(path.dirname(sourceRoot));await guard();
  const h=await native.open(journal,'wx',0o600);try{await h.writeFile(JSON.stringify({...record,version:2,transactionId:id},null,2));await h.sync();}finally{await h.close();}
  journalStat=await fs.lstat(journal);await syncDir(root);
  if(validateSource)await validateSource();await verify(source,sourceStat);
  const saved=await copy(source,custody,{exclusive:true,progress,expectedSource:record.sourceProof}),cs=await fs.lstat(custody);
  if(!singleFile(cs)||cs.devExact!==srcParent.devExact||sameIdentity(cs,sourceStat)||saved.fingerprint!==fingerprint)throw changedError(custody);
  custodyStat=await verify(custody,cs);await verify(source,sourceStat);await syncDir(sourceRoot);await phase(registration,'custody-verified',{fingerprint,custodyProof:boundMove?proofWithBirth(custodyStat):proofOf(custodyStat)});
  const copied=await copy(source,staged,{exclusive:true,progress,expectedSource:record.sourceProof});let stageStat=await fs.lstat(staged);
  if(!singleFile(stageStat)||stageStat.devExact!==dstParent.devExact||sameIdentity(stageStat,sourceStat)||copied.fingerprint!==fingerprint)throw changedError(staged);
  item.target=staged;try{if(restoreDates)await restoreDates();}finally{item.target=target;}
  const afterDates=await optionalStat(fs,staged);
  if(!singleFile(afterDates)||!sameIdentity(stageStat,afterDates))throw changedError(staged);
  stageStat=await verify(staged,afterDates);
  if(validateSource)await validateSource();await verify(source,sourceStat);
  await syncDir(root);await phase(registration,'stage-verified',{fingerprint,note:'目标卷独立副本已完整核验，原件仍保留'});
  // A verified independent copy already resides on the target volume.
  // Exclusive native move changes its name without creating a hardlink.
  await guard();if(await optionalStat(fs,target))throw existsError(target);
  const bound=(fromChain,toChain)=>boundMove?async(from,to,st)=>{
   await guard();await assertDirectoryChain(fromChain);await assertDirectoryChain(toChain);await residentCheck([from,path.dirname(to)]);
   await require('./windows-retained-io').moveFile(require('./native-move').windowsBoundPlan(from,to,fromChain,toChain,st));
  }:moveExclusive;
  const installed=await quarantine.isolate(staged,target,stageStat,async()=>{await guard();await verify(custody,custodyStat);},bound([...parents,{dir:root,st:rootStat}],parents));await syncDir(path.dirname(target));await syncDir(root);
  if(await optionalStat(fs,staged))throw changedError(staged);
  const targetStat=await verify(target,stageStat,true);
  await phase(registration,'target-installed',{fingerprint});
  if(verifyCopy&&await verifyCopy()!==fingerprint)throw changedError(target);
  if(validateSource)await validateSource();await verify(source,sourceStat);
  // Original source identity is kept in a sibling on the source volume,
  // never publicly unlinked before history commits.
  await guard();await verify(target,targetStat);await verify(source,sourceStat);await verify(custody,custodyStat);
  await phase(registration,'source-cleanup-started',{note:'源卷原件隔离，目标卷内容已核验'});
  const isolated=await quarantine.isolate(source,quarantined,sourceStat,async()=>{await guard();await verify(custody,custodyStat);await verify(target,targetStat);},bound(sourceParents,[...sourceParents,{dir:sourceRoot,st:sourceRootStat}]));await syncDir(sourceRoot);await syncDir(path.dirname(source));
  const backupStat=await verify(quarantined,sourceStat,true);await verify(target,targetStat);await verify(custody,custodyStat);if(sameIdentity(custodyStat,backupStat)||sameIdentity(custodyStat,targetStat))throw changedError(custody);
  await phase(registration,'source-cleanup-finished',{fingerprint,note:'源卷原件在历史持久保存以前保留'});
  if(installed.warning||isolated.warning)item.cleanupWarning=[installed.warning,isolated.warning].filter(Boolean).join('；');
  item.undoFingerprint=fingerprint;item.nativeIndexCompatibleMove=true;item.nativeCrossVolumeMove=true;
  item.custodyRetention={id:registration,state:'pending-history',file:custody,original:quarantined,reservedBytes:custodyBytes};
  item.copyRecovery={...(multipartBinding?{multipartBinding}:{}),nativePublication:PUBLICATION,custodyVersion:3,custody,custodyProof:boundMove?proofWithBirth(custodyStat):proofOf(custodyStat),custodyBytes,id:registration,root,rootProof:proofOf(rootStat),journalProof:proofOf(journalStat),stagedProof:proofOf(stageStat),sourceRoot,sourceRootProof:proofOf(sourceRootStat),quarantined,quarantinedProof:proofWithBirth(backupStat),targetProof:proofWithBirth(targetStat)};
  return item;
 }catch(error){
  item.target=target;delete item.undoFingerprint;
  if(!registration&&error.code==='MOVE_CUSTODY_CAPACITY')throw error;
  error.retainedTarget=root;error.code='SOURCE_CLEANUP_FAILED';error.message+='；跨卷原生发布未确认，保留来源、目标及已登记暂存供恢复中心核验';
  if(registration)await markRecovery(registration,'recovery-required',{note:error.message});throw error;
 }
}
async function finalizeNativeCrossVolumeMove(item,{protectedRoots=()=>[]}={}){
 const d=item.copyRecovery;if(d?.nativePublication!==PUBLICATION||!d.id)return;
 try{
  await phase(d.id,'history-saved');
  const {root,sourceRoot}=d,journal=path.join(root,'RECOVERY.json'),stage=path.join(root,'incoming'),backup=path.join(sourceRoot,'original'),custody=path.join(sourceRoot,'custody');
  if(d.custodyVersion!==3){const reason='旧原生跨卷移动未登记独立保管，拒绝清理最后来源原件';await markRecovery(d.id,'cleanup-pending',{note:reason});item.cleanupWarning=reason;return {complete:false,reason};}
  const sourceParents=await checkedParent(item.source),parents=await checkedParent(item.target);
  const guard=async()=>{liveProtection(item,protectedRoots,[root,sourceRoot,custody]);await recheck(sourceParents);await recheck(parents);if(d.multipartBinding){await assertDirectoryChain(d.multipartBinding.sourceParents);await assertDirectoryChain(d.multipartBinding.targetParents);}};
  await guard();
  if(process.platform==='win32'){
   const cloud=require('./cloud-files'),files=[...new Set([item.target,root,sourceRoot,backup,custody,...sourceParents.map(x=>x.dir),...parents.map(x=>x.dir)])],attrs=await cloud.readAttributes(files,{recursiveDirectories:false,timeoutMs:5000});
   if(attrs.length!==files.length||attrs.some(a=>cloud.isStrictUnknown(a)||cloud.isOnlineOnly(a)))throw Error('目标或源卷恢复副本驻留未知，保留原件');
  }
  const [r,s,j,b,t,c]=await Promise.all([fs.lstat(root),fs.lstat(sourceRoot),fs.lstat(journal),fs.lstat(backup),fs.lstat(item.target),fs.lstat(custody)]);
  if(d.custody!==custody||!singleFile(c)||!matchesProof(c,d.custodyProof)||!sameRevision(c,d.custodyProof)||sameIdentity(c,b)||sameIdentity(c,t)||await fs.fingerprint(custody)!==item.undoFingerprint)throw changedError(custody);
  if(!matchesProof(r,d.rootProof)||!matchesProof(s,d.sourceRootProof)||!matchesProof(j,d.journalProof)||!singleFile(b)||!matchesProof(b,d.quarantinedProof)||!singleFile(t)||!matchesProof(t,d.targetProof)||!matchesProof(t,d.stagedProof)||!sameContentRevision(d.targetProof,t)||!sameContentRevision(d.quarantinedProof,b)||t.birthtimeNsExact!==d.targetProof.birthtimeNsExact||b.birthtimeNsExact!==d.quarantinedProof.birthtimeNsExact||b.devExact===t.devExact||d.quarantined!==backup||!item.undoFingerprint)throw changedError(root);
  if(await optionalStat(fs,stage)||JSON.stringify(await fs.readdir(root))!==JSON.stringify(['RECOVERY.json'])||JSON.stringify((await fs.readdir(sourceRoot)).sort())!==JSON.stringify(['custody','original']))throw changedError(root);
  if(await fs.fingerprint(item.target)!==item.undoFingerprint||await fs.fingerprint(backup)!==item.undoFingerprint)throw changedError(item.target);
  await guard();if(!sameRevision(t,await optionalStat(fs,item.target))||!sameRevision(b,await optionalStat(fs,backup))||!sameIdentity(r,await optionalStat(fs,root))||!sameIdentity(s,await optionalStat(fs,sourceRoot))||!sameRevision(j,await optionalStat(fs,journal))||await optionalStat(fs,stage))throw changedError(root);
  if(!sameRevision(c,await optionalStat(fs,custody)))throw changedError(custody);
  const reason='原生跨卷移动已核验，独立恢复副本及来源隔离件继续保管，未执行永久清理';
  await phase(d.id,'custody-retained',{fingerprint:item.undoFingerprint,custodyProof:d.custodyProof,note:reason});
  item.custodyRetention={id:d.id,state:'retained',file:custody,original:backup,reservedBytes:d.custodyBytes};item.cleanupWarning=reason;
  return {complete:false,moved:true,custodyRetained:true,reason};
 }catch(error){await markRecovery(d.id,'cleanup-pending',{note:error.message});return {complete:false,reason:error.message};}
}
async function tryWindowsNativeCrossVolumeMove(item,sourceStat,validateSource,restoreDates,progress,verifyCopy,{protectedRoots=[]}={}){
 if(process.platform!=='win32'||!require('./recovery-registry').isRecoveryRegistryConfigured())return null;
 const roots=typeof protectedRoots==='function'?protectedRoots():protectedRoots;
 if(!require('./native-move').nativeEligible(item,sourceStat,roots)||![item.source,item.target].every(p=>/^[a-z]:[\\]/i.test(p)))return null;
 const sourceParents=await checkedParent(item.source),parents=await checkedParent(item.target),a=sourceParents.at(-1).st,b=parents.at(-1).st;
 if(!hasExactIdentity(a)||!hasExactIdentity(b)||a.devExact!==sourceStat.devExact||b.devExact===a.devExact)return null;
 const nativeMove=require('./windows-exclusive-mover'),cloud=require('./cloud-files');
 try{await nativeMove.probeWindowsSameVolumeExclusive(item.source,item.target);}catch(error){if(error.code==='ENOTSUP'||error.code==='EXDEV')return null;throw error;}
 const residentCheck=async files=>{liveProtection(item,protectedRoots);if(files.some(p=>cloud.isUnderRoot(p,[...(typeof protectedRoots==='function'?protectedRoots():protectedRoots),...cloud.syncRoots()])))throw Error('同步保护路径不支持跨卷原生发布');const attrs=await cloud.readAttributes(files,{recursiveDirectories:false,timeoutMs:5000});if(attrs.length!==files.length||attrs.some(a=>cloud.isStrictUnknown(a)||cloud.isOnlineOnly(a)))throw Error('文件或父目录驻留未知，拒绝跨卷原生发布');};
 await residentCheck([...new Set([item.source,...sourceParents.map(x=>x.dir),...parents.map(x=>x.dir)])]);
 return executeNativeCrossVolumeMove(item,sourceStat,validateSource,restoreDates,progress,verifyCopy,{protectedRoots,residentCheck,moveExclusive:nativeMove.moveWindowsSameVolumeExclusive,boundMove:true});
}
module.exports={executeNativeCrossVolumeMove,finalizeNativeCrossVolumeMove,tryWindowsNativeCrossVolumeMove,PUBLICATION};
