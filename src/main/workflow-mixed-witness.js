'use strict';
const path=require('node:path'),{pathKey}=require('../shared/path-key'),{absolute,validFingerprint,validCopyObjectProof,proofOf}=require('./recovery-format'),{sameIdentity,sameRevision,sameContentRevision,optionalStat}=require('./safe-install'),fs=require('./filesystem'),{checkedParent,recheck,assertDirectoryChain,matchesProof}=require('./verified-copy'),{intersectsProtected}=require('./sync-protection');
const assert=(ok,message)=>{if(!ok)throw Error('混合动作链见证：'+message);};
const identity=p=>p.devExact+':'+p.inoExact;
const born=(a,b)=>a.birthtimeNsExact===b.birthtimeNsExact;
const proof=p=>validCopyObjectProof(p)&&p.sizeExact===String(p.size)&&[p.devExact,p.inoExact,p.birthtimeNsExact].every(s=>BigInt(s).toString()===s);
const revision=(a,b)=>proof(a)&&proof(b)&&sameRevision(a,b)&&born(a,b);
function trace(steps){
 assert(Array.isArray(steps)&&steps.length>0&&steps.length<=32,'步骤数量无效');
 const live=new Map(),retired=new Map(),seen=new Set(),objects=new Set();
 let active=steps[0]?.source,fingerprint=steps[0]?.fingerprint;
 assert(absolute(active)&&validFingerprint(fingerprint)&&proof(steps[0].sourceProof),'初始来源凭据无效');
 const start={file:active,proof:steps[0].sourceProof,fingerprint};
 live.set(pathKey(active),start);seen.add(pathKey(active));objects.add(identity(start.proof));
 for(const [index,s]of steps.entries()){
  assert(s&&s.index===index&&['copy','move','rename'].includes(s.type)&&s.source===active&&absolute(s.target)&&s.fingerprint===fingerprint&&proof(s.sourceProof)&&proof(s.targetProof),'步骤顺序、对象或摘要无效');
  const from=pathKey(s.source),to=pathKey(s.target),old=live.get(from);
  assert(old&&revision(old.proof,s.sourceProof)&&!seen.has(to),'来源修订变化或公开路径复用');
  if(s.type==='copy'){
   const id=identity(s.targetProof);
   assert(!objects.has(id)&&!sameIdentity(s.sourceProof,s.targetProof)&&s.sourceProof.sizeExact===s.targetProof.sizeExact,'复制目标不是新的独立同字节对象');
   objects.add(id);
  }else{
   assert(sameContentRevision(s.sourceProof,s.targetProof)&&born(s.sourceProof,s.targetProof),'移动目标不是同一原始对象');
   live.delete(from);retired.set(from,old.file);
  }
  seen.add(to);live.set(to,{file:s.target,proof:s.targetProof,fingerprint});active=s.target;
 }
 return {active,live:[...live.values()],retired:[...retired.values()]};
}
async function verifyPublicWitnesses(steps,roots=[]){
 const witness=trace(steps),paths=[...witness.live.map(x=>x.file),...witness.retired],parents=[];
 const protection=()=>assert(!paths.some(file=>intersectsProtected(file,[...roots,...require('./cloud-files').syncRoots()])),'公开路径受同步保护');
 const guards=async()=>{protection();for(const step of steps){assert(step.workflowBinding?.version===1,'缺少原始双父链');await assertDirectoryChain(step.workflowBinding.sourceParents);await assertDirectoryChain(step.workflowBinding.targetParents);}};
 const actual=async entry=>{const st=await optionalStat(fs,entry.file);assert(st?.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&revision(entry.proof,{...proofOf(st),birthtimeNsExact:st.birthtimeNsExact}),'公开对象身份或链接数变化');};
 await guards();
 for(const file of paths)parents.push(await checkedParent(file));
 for(const entry of witness.live){await actual(entry);assert(await fs.fingerprint(entry.file)===entry.fingerprint,'公开对象内容变化');await actual(entry);}
 for(const file of witness.retired)assert(!await optionalStat(fs,file),'已退出的公开路径重新出现');
 for(const parent of parents)await recheck(parent);
 await guards();
 for(const entry of witness.live)await actual(entry);
 for(const file of witness.retired)assert(!await optionalStat(fs,file),'已退出的公开路径重新出现');
 return witness;
}
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const copyPhases=['stage-verified','target-installed'],movePhases=['custody-verified','stage-verified','source-cleanup-started','target-installed','source-cleanup-finished'];
async function verifyRegisteredMixed(records,types,roots=[]){
 assert(process.platform==='linux'&&Array.isArray(records)&&Array.isArray(types)&&records.length===types.length&&records.length>0&&records.length<=32,'不支持的登记范围');
 const registry=require('./recovery-registry'),chain=require('./workflow-chain'),steps=[],privateLoads=[],registrationSnapshots=[],ids=new Set(),privateIds=new Set();
 for(const [index,r] of records.entries()){
  const d=r.copyRecovery,type=types[index],copy=type==='copy';
  assert(r.stepIndex===index&&d&&!r.overwriteRecovery&&!ids.has(d.id)&&['copy','move','rename'].includes(type),'重复或未知登记');
  ids.add(d.id);await chain.assertRegistration(r);
  const reg=await (copy?registry.nativeCopyRegistration(d.id):registry.nativeChainRegistration(d.id)),p=reg.record,events=reg.events;
  assert(p.source===r.source&&p.target===r.target&&p.root===d.root&&same(p.workflowBinding,d.workflowBinding)&&p.workflowBinding?.version===1,'原始登记映射或双父链变化');
  assert(proof(p.sourceProof)&&proof(d.targetProof),'登记对象凭据无效');
  const phases=copy?copyPhases:movePhases,head=events.slice(0,phases.length),tail=events.slice(phases.length);
  assert(same(head.map(e=>e.phase),phases)&&head.filter(e=>e.phase!=='source-cleanup-started').every(e=>e.fingerprint===r.undoFingerprint),'原始事件序列或摘要变化');
  if(copy){
   assert(d.copyPublication==='linux-rename-v1'&&!d.nativeMove&&same(p.sourceProof,d.sourceProof)&&same(head[0].copyObjectProof,d.stagedProof)&&same(head[1].copyObjectProof,d.targetProof)&&proof(d.stagedProof)&&sameContentRevision(d.stagedProof,d.targetProof)&&born(d.stagedProof,d.targetProof)&&p.staged===path.join(d.root,'incoming'),'独立复制发布凭据变化');
   assert(!tail.length||same(tail.map(e=>e.phase),['history-saved','cleanup-pending']),'复制登记已进入其他阶段');
  }else{
   assert(d.nativeMove&&d.custodyVersion===2&&!d.renameBinding&&p.custody===d.quarantined&&d.quarantined===path.join(d.root,'original')&&p.custodyBytes===d.custodyBytes&&sameRevision(head[0].custodyProof,d.quarantinedProof),'独立移动保管凭据变化');
   assert(!tail.length||same(tail.map(e=>e.phase),['history-saved','custody-retained'])&&tail[1].fingerprint===r.undoFingerprint&&sameRevision(tail[1].custodyProof,d.quarantinedProof),'移动登记已进入其他阶段');
  }
  steps.push({index,type,source:r.source,target:r.target,sourceProof:p.sourceProof,targetProof:d.targetProof,fingerprint:r.undoFingerprint,workflowBinding:d.workflowBinding});
  privateLoads.push({d,copy,journal:p.journal,fingerprint:r.undoFingerprint});registrationSnapshots.push({id:d.id,copy,reg});
 }
 const witness=trace(steps),publicIds=new Set(steps.flatMap(s=>[identity(s.sourceProof),identity(s.targetProof)])),snapshots=[];
 const protectedCheck=()=>assert(!privateLoads.flatMap(x=>[x.d.root,x.journal,...(x.copy?[]:[x.d.quarantined])]).some(file=>intersectsProtected(file,[...roots,...require('./cloud-files').syncRoots()])),'私有登记受同步保护');
 protectedCheck();
 for(const load of privateLoads){
  const {d,copy,journal,fingerprint}=load;
  const parents=await checkedParent(journal),[root,j,backup]=await Promise.all([fs.lstat(d.root),fs.lstat(journal),copy?null:fs.lstat(d.quarantined)]);
  assert(root.isDirectory()&&matchesProof(root,d.rootProof)&&j.isFile()&&!j.isSymbolicLink()&&j.nlink===1&&sameRevision(j,d.journalProof)&&same((await fs.readdir(d.root)).sort(),copy?['RECOVERY.json']:['RECOVERY.json','original']),'私有目录或清单变化');
  if(!copy){
   const id=identity(backup);
   assert(backup.isFile()&&!backup.isSymbolicLink()&&backup.nlink===1&&sameRevision(backup,d.quarantinedProof)&&!publicIds.has(id)&&!privateIds.has(id),'独立保管对象混用、链接或修订变化');
   privateIds.add(id);assert(await fs.fingerprint(d.quarantined)===fingerprint&&sameRevision(backup,await optionalStat(fs,d.quarantined)),'独立历史字节变化');
  }
  snapshots.push({load,parents,root,j,backup});
 }
 await verifyPublicWitnesses(steps,roots);
 for(const {load:{d,journal,copy},parents,root,j,backup}of snapshots){
  await recheck(parents);
  assert(sameIdentity(root,await optionalStat(fs,d.root))&&sameRevision(j,await optionalStat(fs,journal))&&same((await fs.readdir(d.root)).sort(),copy?['RECOVERY.json']:['RECOVERY.json','original'])&&(copy||sameRevision(backup,await optionalStat(fs,d.quarantined))),'核验期间私有登记变化');
 }
 for(const {id,copy,reg}of registrationSnapshots)assert(same(reg,await (copy?registry.nativeCopyRegistration(id):registry.nativeChainRegistration(id))),'核验期间持久登记或容量变化');
 protectedCheck();return witness;
}
async function auditCompletedMixedMetadata(item,roots=[]){
 const journal=require('./workflow-journal').getWorkflowJournal(),run=journal.get(item.workflowRunId),chain=require('./workflow-chain'),registry=require('./recovery-registry');
 assert(item.workflowStatus==='completed'&&run?.phase==='done','原动作链未持久完成');
 const {records,failed}=chain.assertChain(item,run),types=item.workflowSteps.map(r=>r.type);
 assert(!failed&&records.length===types.length&&types.includes('copy'),'不支持的完成动作链');
 const witness=await verifyRegisteredMixed(records,types,roots),entries=[];
 for(const [i,row]of records.entries()){
  const d=row.copyRecovery,copy=types[i]==='copy',reg=await (copy?registry.nativeCopyRegistration(d.id):registry.nativeChainRegistration(d.id));
  assert(reg.phase===(copy?'cleanup-pending':'custody-retained'),'登记尚未进入确切保留阶段');
  const live=witness.live.find(e=>sameIdentity(e.proof,d.targetProof)&&born(e.proof,d.targetProof));
  assert(live,'缺少公开独立对象连续见证');
  entries.push({id:d.id,stepIndex:i,kind:copy?'metadata-only-verified':'independent-custody-retained',root:d.root,liveObject:live.file,...(copy?{}:{retainedObject:d.quarantined})});
 }
 assert(same(run,journal.get(item.workflowRunId)),'核验期间原完成动作链历史变化');
 return {entries,metadataOnlyCount:entries.filter(e=>e.kind==='metadata-only-verified').length,custodyRetainedCount:entries.filter(e=>e.kind==='independent-custody-retained').length,readOnly:true,noDelete:true,completeCleanup:false,capacityReleased:false};
}
async function finalizeRegisteredMixed(item,run,roots=[]){
 const chain=require('./workflow-chain'),registry=require('./recovery-registry');
 assert(run?.phase==='steps-completed'&&item.workflowStatus==='steps-completed','未完成持久动作链');
 const verified=chain.assertChain(item,run),records=verified.records,types=item.workflowSteps.map(r=>r.type),started=[];
 assert(!verified.failed&&records.length===types.length&&types.includes('copy'),'非已完成独立混合链');
 try{
  await verifyRegisteredMixed(records,types,roots);
  for(const [i,r]of records.entries()){
   const d=r.copyRecovery,copy=types[i]==='copy',reg=await (copy?registry.nativeCopyRegistration(d.id):registry.nativeChainRegistration(d.id));
   if(reg.phase===(copy?'cleanup-pending':'custody-retained'))continue;
   assert(reg.phase===(copy?'target-installed':'source-cleanup-finished'),'步骤已进入其他阶段');
   started.push(d.id);assert(await registry.markRecovery(d.id,'history-saved'),'历史事件未确认');
   assert(await registry.markRecovery(d.id,copy?'cleanup-pending':'custody-retained',copy?{note:'完整分支见证已确认，保留登记元数据'}:{fingerprint:r.undoFingerprint,custodyProof:d.quarantinedProof,note:'完整分支见证已确认，保留独立历史副本'}),'保留事件未确认');
   await verifyRegisteredMixed(records,types,roots);
  }
  return {complete:false,copied:true,custodyRetained:types.some(t=>t!=='copy'),metadataRetained:true,reason:'完整混合分支见证核验，原件及独立历史副本保留，未自动清理'};
 }catch(error){
  for(const id of started)await registry.markRecovery(id,'recovery-required',{note:error.message});
  throw error;
 }
}
const eligible=item=>process.platform==='linux'&&['copy','move'].includes(item?.action)&&!item.directory&&!item.inPlaceRename&&!item.syncProtection&&item.conflictPolicy!=='overwrite'&&item.workflowPlan?.steps.length>0&&item.workflowPlan.steps.every(s=>['copy','move','rename'].includes(s.type)&&s.conflictPolicy!=='overwrite')&&[item.action,...item.workflowPlan.steps.map(s=>s.type)].includes('copy')&&[item.action,...item.workflowPlan.steps.map(s=>s.type)].some(t=>t!=='copy');
function nativeItem(item){const {workflowPlan,...effect}=item;return effect.action==='copy'?{...effect,requireNativeCopy:true}:require('./workflow-native-custody').nativeItem(effect);}
async function preflight(item,initial,expected){
 assert(eligible(item),'非受支持混合动作链');
 const types=[item.action,...item.workflowPlan.steps.map(s=>s.type)],count=types.filter(t=>t!=='copy').length;
 await require('./workflow-native-custody').preflight(item,initial,expected,{reservationCount:count});
 const st=await require('node:fs/promises').statfs(path.dirname(item.source),{bigint:true});
 assert(st.bavail*st.bsize>=BigInt(initial.size)*BigInt(types.length),'当前可用磁盘空间低于预计独立对象，整链不执行');
}
module.exports={trace,verifyPublicWitnesses,verifyRegisteredMixed,auditCompletedMixedMetadata,finalizeRegisteredMixed,eligible,nativeItem,preflight};
