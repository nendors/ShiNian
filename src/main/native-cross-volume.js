'use strict';
// Cross-volume ordinary file movement with actual rename publication on the
// target volume: independent copy first, original remains on its own volume
// until the installed target is verified. Never hardlink the published name.
const path=require('node:path'),{randomUUID}=require('node:crypto'),native=require('node:fs/promises');
const fs=require('./filesystem'),{copy}=require('./io-watchdog');
const {checkedParent,recheck,matchesProof}=require('./verified-copy');
const {registerRecovery,markRecovery}=require('./recovery-registry'),{proofOf}=require('./recovery-format');
const {hasExactIdentity,sameIdentity,sameRevision,sameContentRevision,changedError,existsError,optionalStat}=require('./safe-install');
const {intersectsProtected}=require('./sync-protection'),quarantine=require('./private-quarantine');
const PUBLICATION='native-rename-v1';
function singleFile(s){return !!s&&s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&hasExactIdentity(s);}
async function phase(id,name,detail){if(!await markRecovery(id,name,detail))throw Error('跨卷原生发布恢复登记未确认，保留所有候选');}
function proofWithBirth(st){return {...proofOf(st),birthtimeNsExact:st.birthtimeNsExact};}
function liveProtection(item,roots,paths=[]){
 if([item.source,item.target,...paths].some(p=>intersectsProtected(p,[...(typeof roots==='function'?roots():roots),...require('./cloud-files').syncRoots()])))throw Error('同步保护路径变化，停止跨卷原生发布');
}
async function executeNativeCrossVolumeMove(item,sourceStat,validateSource,restoreDates,progress=()=>{},verifyCopy,{protectedRoots=[],residentCheck,moveExclusive}={}){
 if(!require('./native-move').nativeEligible(item,sourceStat,typeof protectedRoots==='function'?protectedRoots():protectedRoots)||typeof residentCheck!=='function'||typeof moveExclusive!=='function')throw Error('跨卷原生发布前置条件未满足');
 const {source,target}=item,sourceParents=await checkedParent(source),parents=await checkedParent(target);
 const srcParent=sourceParents.at(-1).st,dstParent=parents.at(-1).st;
 if(!hasExactIdentity(srcParent)||!hasExactIdentity(dstParent)||srcParent.devExact!==sourceStat.devExact||dstParent.devExact===sourceStat.devExact)throw Error('跨卷原生发布要求精确不同本机卷');
 const guardParents=async()=>{liveProtection(item,protectedRoots);await recheck(sourceParents);await recheck(parents);await residentCheck([...new Set([...sourceParents.map(x=>x.dir),...parents.map(x=>x.dir)])]);};
 await guardParents();await residentCheck([source]);if(validateSource)await validateSource();
 if(!singleFile(await optionalStat(fs,source))||!sameRevision(sourceStat,await optionalStat(fs,source)))throw changedError(source);
 if(await optionalStat(fs,target))throw existsError(target);
 const id=randomUUID(),root=path.join(path.dirname(target),'.shinian-verified-move-'+id),staged=path.join(root,'incoming'),journal=path.join(root,'RECOVERY.json'),
 sourceRoot=path.join(path.dirname(source),'.shinian-verified-move-source-'+id),quarantined=path.join(sourceRoot,'original');
 const fingerprint=await fs.fingerprint(source);if(!sameRevision(sourceStat,await optionalStat(fs,source)))throw changedError(source);
 await fs.mkdir(root,{mode:0o700});const rootStat=await fs.lstat(root);
 let registration=null,sourceRootStat=null,journalStat=null;
 const guard=async()=>{await guardParents();liveProtection(item,protectedRoots,[root,sourceRoot]);if(!rootStat.isDirectory()||rootStat.isSymbolicLink()||rootStat.devExact!==dstParent.devExact||!sameIdentity(rootStat,await optionalStat(fs,root)))throw changedError(root);await residentCheck(sourceRootStat?[root,sourceRoot]:[root]);if(sourceRootStat&&(!sourceRootStat.isDirectory()||sourceRootStat.isSymbolicLink()||sourceRootStat.devExact!==srcParent.devExact||!sameIdentity(sourceRootStat,await optionalStat(fs,sourceRoot))))throw changedError(sourceRoot);};
 const verify=async(file,expected,allowRenamed=false)=>{
  await residentCheck([file]);const now=await optionalStat(fs,file);
  if(!singleFile(now)||!(allowRenamed?sameContentRevision(expected,now):sameRevision(expected,now))||now.birthtimeNsExact!==expected.birthtimeNsExact||await fs.fingerprint(file)!==fingerprint||!sameRevision(now,await optionalStat(fs,file)))throw changedError(file);
  await guard();return now;
 };
 try{
  await guard();
  registration=await registerRecovery({id,operation:'verified-move',publication:PUBLICATION,root,journal,source,target,staged,sourceRoot,quarantined,sourceProof:proofOf(sourceStat)});
  if(!registration)throw Error('跨卷原生发布要求持久恢复登记');
  const h=await native.open(journal,'wx',0o600);try{await h.writeFile(JSON.stringify({version:2,transactionId:id,operation:'verified-move',publication:PUBLICATION,source,target,staged,sourceRoot,quarantined},null,2));await h.sync();}finally{await h.close();}
  journalStat=await fs.lstat(journal);
  if(validateSource)await validateSource();await verify(source,sourceStat);
  const copied=await copy(source,staged,{exclusive:true,progress});let stageStat=await fs.lstat(staged);
  if(!singleFile(stageStat)||stageStat.devExact!==dstParent.devExact||sameIdentity(stageStat,sourceStat)||copied.fingerprint!==fingerprint)throw changedError(staged);
  item.target=staged;try{if(restoreDates)await restoreDates();}finally{item.target=target;}
  const afterDates=await optionalStat(fs,staged);
  if(!singleFile(afterDates)||!sameIdentity(stageStat,afterDates))throw changedError(staged);
  stageStat=await verify(staged,afterDates);
  if(validateSource)await validateSource();await verify(source,sourceStat);
  await phase(registration,'stage-verified',{fingerprint,note:'目标卷独立副本已完整核验，原件仍保留'});
  // A verified independent copy already resides on the target volume.
  // Exclusive native move changes its name without creating a hardlink.
  await guard();if(await optionalStat(fs,target))throw existsError(target);
  const installed=await quarantine.isolate(staged,target,stageStat,guard,moveExclusive);
  if(await optionalStat(fs,staged))throw changedError(staged);
  const targetStat=await verify(target,stageStat,true);
  await phase(registration,'target-installed',{fingerprint});
  if(verifyCopy&&await verifyCopy()!==fingerprint)throw changedError(target);
  if(validateSource)await validateSource();await verify(source,sourceStat);
  // Original source identity is kept in a sibling on the source volume,
  // never publicly unlinked before history commits.
  await fs.mkdir(sourceRoot,{mode:0o700});sourceRootStat=await fs.lstat(sourceRoot);
  await guard();await verify(target,targetStat);await verify(source,sourceStat);
  await phase(registration,'source-cleanup-started',{note:'源卷原件隔离，目标卷内容已核验'});
  const isolated=await quarantine.isolate(source,quarantined,sourceStat,guard,moveExclusive);
  const backupStat=await verify(quarantined,sourceStat,true);await verify(target,targetStat);
  await phase(registration,'source-cleanup-finished',{fingerprint,note:'源卷原件在历史持久保存以前保留'});
  if(installed.warning||isolated.warning)item.cleanupWarning=[installed.warning,isolated.warning].filter(Boolean).join('；');
  item.undoFingerprint=fingerprint;item.nativeIndexCompatibleMove=true;item.nativeCrossVolumeMove=true;
  item.copyRecovery={nativePublication:PUBLICATION,id:registration,root,rootProof:proofOf(rootStat),journalProof:proofOf(journalStat),stagedProof:proofOf(stageStat),sourceRoot,sourceRootProof:proofOf(sourceRootStat),quarantined,quarantinedProof:proofWithBirth(backupStat),targetProof:proofWithBirth(targetStat)};
  return item;
 }catch(error){
  item.target=target;delete item.undoFingerprint;
  error.retainedTarget=root;error.code='SOURCE_CLEANUP_FAILED';error.message+='；跨卷原生发布未确认，保留来源、目标及已登记暂存供恢复中心核验';
  if(registration)await markRecovery(registration,'recovery-required',{note:error.message});throw error;
 }
}
async function finalizeNativeCrossVolumeMove(item,{protectedRoots=()=>[]}={}){
 const d=item.copyRecovery;if(d?.nativePublication!==PUBLICATION||!d.id)return;
 try{
  await phase(d.id,'history-saved');
  const {root,sourceRoot}=d,journal=path.join(root,'RECOVERY.json'),stage=path.join(root,'incoming'),backup=path.join(sourceRoot,'original');
  const sourceParents=await checkedParent(item.source),parents=await checkedParent(item.target);
  const guard=async()=>{liveProtection(item,protectedRoots,[root,sourceRoot]);await recheck(sourceParents);await recheck(parents);};
  await guard();
  if(process.platform==='win32'){
   const cloud=require('./cloud-files'),files=[...new Set([item.target,root,sourceRoot,backup,...sourceParents.map(x=>x.dir),...parents.map(x=>x.dir)])],attrs=await cloud.readAttributes(files,{recursiveDirectories:false,timeoutMs:5000});
   if(attrs.length!==files.length||attrs.some(a=>cloud.isStrictUnknown(a)||cloud.isOnlineOnly(a)))throw Error('目标或源卷恢复副本驻留未知，保留原件');
  }
  const [r,s,j,b,t]=await Promise.all([fs.lstat(root),fs.lstat(sourceRoot),fs.lstat(journal),fs.lstat(backup),fs.lstat(item.target)]);
  if(!matchesProof(r,d.rootProof)||!matchesProof(s,d.sourceRootProof)||!matchesProof(j,d.journalProof)||!singleFile(b)||!matchesProof(b,d.quarantinedProof)||!singleFile(t)||!matchesProof(t,d.targetProof)||!matchesProof(t,d.stagedProof)||!sameContentRevision(d.targetProof,t)||!sameContentRevision(d.quarantinedProof,b)||t.birthtimeNsExact!==d.targetProof.birthtimeNsExact||b.birthtimeNsExact!==d.quarantinedProof.birthtimeNsExact||b.devExact===t.devExact||d.quarantined!==backup||!item.undoFingerprint)throw changedError(root);
  if(await optionalStat(fs,stage)||JSON.stringify(await fs.readdir(root))!==JSON.stringify(['RECOVERY.json'])||JSON.stringify(await fs.readdir(sourceRoot))!==JSON.stringify(['original']))throw changedError(root);
  if(await fs.fingerprint(item.target)!==item.undoFingerprint||await fs.fingerprint(backup)!==item.undoFingerprint)throw changedError(item.target);
  await guard();if(!sameRevision(t,await optionalStat(fs,item.target))||!sameRevision(b,await optionalStat(fs,backup))||!sameIdentity(r,await optionalStat(fs,root))||!sameIdentity(s,await optionalStat(fs,sourceRoot))||!sameRevision(j,await optionalStat(fs,journal))||await optionalStat(fs,stage))throw changedError(root);
  // Only known private artifacts; public source/target are never unlinked.
  await fs.unlink(backup);await fs.rmdir(sourceRoot);await fs.unlink(journal);await fs.rmdir(root);
  await phase(d.id,'completed');return {complete:true};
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
 return executeNativeCrossVolumeMove(item,sourceStat,validateSource,restoreDates,progress,verifyCopy,{protectedRoots,residentCheck,moveExclusive:nativeMove.moveWindowsSameVolumeExclusive});
}
module.exports={executeNativeCrossVolumeMove,finalizeNativeCrossVolumeMove,tryWindowsNativeCrossVolumeMove,PUBLICATION};
