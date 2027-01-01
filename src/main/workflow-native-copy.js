'use strict';
const path=require('node:path'),{randomUUID}=require('node:crypto'),native=require('node:fs/promises'),fs=require('./filesystem'),{copy}=require('./io-watchdog'),{proofOf,validCopyObjectProof}=require('./recovery-format'),{sameRevision,sameContentRevision,sameIdentity,optionalStat,changedError,existsError}=require('./safe-install'),{registerRecovery,markRecovery,isRecoveryRegistryConfigured,nativeCopyRegistration}=require('./recovery-registry'),{checkedParent,recheck,assertDirectoryChain,matchesProof}=require('./verified-copy'),{intersectsProtected}=require('./sync-protection'),{samePath}=require('../shared/path-key');
const bound=s=>({...proofOf(s),birthtimeNsExact:s.birthtimeNsExact}),single=s=>s?.isFile?.()&&!s.isSymbolicLink()&&s.nlink===1&&validCopyObjectProof(bound(s)),exact=(s,p)=>single(s)&&sameRevision(s,p)&&s.birthtimeNsExact===p.birthtimeNsExact;
const encode=chain=>chain.map(({dir,st})=>({dir,st:bound(st)}));
async function syncDir(dir){const h=await native.open(dir,'r');try{await h.sync();}finally{await h.close();}}
async function phase(id,name,detail){if(!await markRecovery(id,name,detail))throw Error('独立复制持久事件未确认：'+name);}
function protectedCheck(files,roots){
 const all=[...(typeof roots==='function'?roots():roots),...require('./cloud-files').syncRoots()];
 if(files.some(p=>intersectsProtected(p,all)))throw Error('独立复制路径受同步保护');
}
async function executeNativeCopy(item,validateSource,restoreDates,progress,verifyCopy,roots){
 const {source,target}=item;
 if(process.platform!=='linux'||!item.requireNativeCopy||item.action!=='copy'||!isRecoveryRegistryConfigured()||!path.isAbsolute(source)||!path.isAbsolute(target)||samePath(source,target)||[source,target].some(p=>require('./safe-install').isRecoveryArtifact(p)||require('./temporary-files').isGraphPath(p)))throw Error('独立原生复制仅支持已登记的Linux普通文件');
 protectedCheck([source,target],roots);
 const initial=await fs.lstat(source);if(!single(initial))throw changedError(source);
 const sourceParents=await checkedParent(source),targetParents=await checkedParent(target,true),sourceProof=bound(initial),workflowBinding={version:1,sourceParents:encode(sourceParents),targetParents:encode(targetParents)};
 const id=randomUUID(),root=path.join(path.dirname(target),'.shinian-verified-copy-'+id),staged=path.join(root,'incoming'),journal=path.join(root,'RECOVERY.json');
 const record={id,operation:'verified-copy',root,journal,source,target,staged,sourceProof,copyPublication:'linux-rename-v1',workflowBinding};
 const fingerprint=await fs.fingerprint(source);
 let rootStat,journalStat,stageStat,registered=false;
 const sourceCheck=async()=>{if(validateSource)await validateSource();if(!exact(await optionalStat(fs,source),sourceProof)||await fs.fingerprint(source)!==fingerprint||!exact(await optionalStat(fs,source),sourceProof))throw changedError(source);};
 const guard=async()=>{
  protectedCheck([source,target,root],roots);await assertDirectoryChain(workflowBinding.sourceParents);await assertDirectoryChain(workflowBinding.targetParents);
  if(rootStat&&!sameIdentity(rootStat,await optionalStat(fs,root))||journalStat&&!sameRevision(journalStat,await optionalStat(fs,journal)))throw changedError(root);
 };
 await sourceCheck();await guard();if(await optionalStat(fs,target))throw existsError(target);
 try{
  registered=await registerRecovery(record);if(!registered)throw Error('独立复制恢复登记未持久化');
  await fs.mkdir(root,{mode:0o700});rootStat=await fs.lstat(root);await syncDir(path.dirname(root));await guard();
  const h=await native.open(journal,'wx',0o600);try{await h.writeFile(JSON.stringify({version:2,transactionId:id,...record}));await h.sync();}finally{await h.close();}
  journalStat=await fs.lstat(journal);await syncDir(root);await sourceCheck();await guard();
  const result=await copy(source,staged,{exclusive:true,progress,expectedSource:sourceProof});
  stageStat=await fs.lstat(staged);
  if(!single(stageStat)||sameIdentity(stageStat,sourceProof)||result.fingerprint!==fingerprint)throw changedError(staged);
  item.target=staged;try{if(restoreDates)await restoreDates();}finally{item.target=target;}
  const dated=await fs.lstat(staged);if(!single(dated)||!sameIdentity(stageStat,dated))throw changedError(staged);
  stageStat=dated;await sourceCheck();await guard();
  const stagedProof=bound(stageStat);
  if(await fs.fingerprint(staged)!==fingerprint||!exact(await optionalStat(fs,staged),stagedProof))throw changedError(staged);
  await syncDir(root);await phase(id,'stage-verified',{fingerprint,copyObjectProof:stagedProof});
  const stageParents=await checkedParent(staged);
  await sourceCheck();await guard();await recheck(stageParents);if(await optionalStat(fs,target)||!exact(await optionalStat(fs,staged),stagedProof))throw changedError(staged);
  await require('./custody-handoff').moveBound({source:staged,target,directory:path.dirname(target),sourceParent:bound(stageParents.at(-1).st),targetParent:bound(targetParents.at(-1).st),sourceProof:stagedProof,sourceAncestorChain:stageParents,targetAncestorChain:targetParents});
  await guard();if(await optionalStat(fs,staged))throw changedError(staged);
  const published=await fs.lstat(target);
  if(!single(published)||!sameContentRevision(published,stagedProof)||published.mode!==stageStat.mode||published.birthtimeNsExact!==stagedProof.birthtimeNsExact||await fs.fingerprint(target)!==fingerprint||!sameRevision(published,await optionalStat(fs,target)))throw changedError(target);
  const targetProof=bound(published);await syncDir(root);await syncDir(path.dirname(target));
  await phase(id,'target-installed',{fingerprint,copyObjectProof:targetProof});
  if(verifyCopy&&await verifyCopy()!==fingerprint)throw changedError(target);
  await sourceCheck();await guard();if(!exact(await optionalStat(fs,target),targetProof)||await optionalStat(fs,staged))throw changedError(target);
  item.undoFingerprint=fingerprint;item.copyRecovery={id,root,rootProof:proofOf(rootStat),journalProof:proofOf(journalStat),copyPublication:record.copyPublication,sourceProof,stagedProof,targetProof,workflowBinding};return item;
 }catch(error){
  item.target=target;delete item.undoFingerprint;
  if(registered){await markRecovery(id,'recovery-required',{note:error.message});error.retainedTarget=root;}
  error.code='SOURCE_CLEANUP_FAILED';error.message+='；独立复制原件与所有登记候选保留，不自动重试或删除';
  throw error;
 }
}
async function verifyPublished(item,roots=[]){
 const d=item.copyRecovery,{record,events}=await nativeCopyRegistration(d?.id);
 const assert=(ok,message)=>{if(!ok)throw Error('原生复制登记：'+message);};
 assert(d.copyPublication==='linux-rename-v1'&&record.source===item.source&&record.target===item.target&&record.root===d.root&&record.staged===path.join(d.root,'incoming')&&JSON.stringify(record.sourceProof)===JSON.stringify(d.sourceProof)&&JSON.stringify(record.workflowBinding)===JSON.stringify(d.workflowBinding),'原历史与持久登记映射不一致');
 const [stage,installed,...tail]=events;
 assert(stage?.phase==='stage-verified'&&installed?.phase==='target-installed'&&stage.fingerprint===item.undoFingerprint&&installed.fingerprint===item.undoFingerprint&&JSON.stringify(stage.copyObjectProof)===JSON.stringify(d.stagedProof)&&JSON.stringify(installed.copyObjectProof)===JSON.stringify(d.targetProof)&&sameContentRevision(d.stagedProof,d.targetProof)&&d.stagedProof.birthtimeNsExact===d.targetProof.birthtimeNsExact&&!sameIdentity(d.sourceProof,d.targetProof),'原生复制对象证据不一致');
 assert(!tail.length||tail.length===2&&tail[0].phase==='history-saved'&&tail[1].phase==='cleanup-pending','复制登记已有其他结果');
 const guard=async()=>{protectedCheck([record.source,record.target,record.root],roots);await assertDirectoryChain(d.workflowBinding.sourceParents);await assertDirectoryChain(d.workflowBinding.targetParents);};
 await guard();const [root,journal,source,target]=await Promise.all([fs.lstat(record.root),fs.lstat(record.journal),fs.lstat(record.source),fs.lstat(record.target)]);
 assert(root.isDirectory()&&matchesProof(root,d.rootProof)&&single(journal)&&sameRevision(journal,d.journalProof)&&exact(source,d.sourceProof)&&exact(target,d.targetProof)&&!await optionalStat(fs,record.staged)&&JSON.stringify((await fs.readdir(record.root)).sort())===JSON.stringify(['RECOVERY.json']),'对象、清单或暂存状态变化');
 assert(await fs.fingerprint(record.source)===item.undoFingerprint&&await fs.fingerprint(record.target)===item.undoFingerprint,'来源或公开副本字节变化');
 await guard();assert(sameIdentity(root,await optionalStat(fs,record.root))&&sameRevision(journal,await optionalStat(fs,record.journal))&&exact(await optionalStat(fs,record.source),d.sourceProof)&&exact(await optionalStat(fs,record.target),d.targetProof)&&!await optionalStat(fs,record.staged),'核验期间对象变化');
 return {record,alreadyRecorded:tail.length===2};
}
async function finalizeNativeCopy(item,{protectedRoots=[]}={}){
 let confirmed;
 try{
  confirmed=await verifyPublished(item,protectedRoots);
  const reason='原生独立副本已核验；只保留空负载登记目录，未执行永久清理';
  if(!confirmed.alreadyRecorded){await phase(confirmed.record.id,'history-saved');await phase(confirmed.record.id,'cleanup-pending',{note:reason});}
  await verifyPublished(item,protectedRoots);
  item.cleanupWarning=reason;return {complete:false,copied:true,metadataRetained:true,reason};
 }catch(error){if(confirmed)await markRecovery(confirmed.record.id,'recovery-required',{note:error.message});return {complete:false,reason:error.message};}
}
module.exports={executeNativeCopy,verifyPublished,finalizeNativeCopy};
