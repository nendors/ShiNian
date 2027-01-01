'use strict';
const path=require('node:path'),fs=require('./filesystem'),{sameRevision,sameIdentity,sameContentRevision,hasExactIdentity,optionalStat}=require('./safe-install'),{checkedParent,recheck,matchesProof,assertDirectoryChain}=require('./verified-copy'),{nativeChainRegistration,markRecovery}=require('./recovery-registry'),{intersectsProtected}=require('./sync-protection'),chain=require('./workflow-chain');
const assert=(ok,message)=>{if(!ok)throw Error('动作链独立保管：'+message);};
const birth=(a,b)=>typeof a?.birthtimeNsExact==='string'&&a.birthtimeNsExact!=='0'&&a.birthtimeNsExact===b?.birthtimeNsExact;
const single=s=>s?.isFile?.()&&!s.isSymbolicLink()&&hasExactIdentity(s)&&s.nlink===1;
const phases=['custody-verified','stage-verified','source-cleanup-started','target-installed','source-cleanup-finished'];
const pure=item=>item?.action==='move'&&!item.directory&&!item.inPlaceRename&&!item.syncProtection&&item.conflictPolicy!=='overwrite'&&item.workflowPlan?.steps.length>0&&item.workflowPlan.steps.every(s=>['move','rename'].includes(s.type));
function nativeItem(item){const {workflowPlan,...effect}=item;return {...effect,allowCustodyMove:true,requireNativeCustody:true};}
async function preflight(item,initial,expected,{reservationCount=expected.length+1}={}){
 assert(single(initial)&&item.allowFastMove!==false&&item.allowCustodyMove!==false,'仅支持同卷独立普通文件移动链');
 const paths=[item.source,item.target,...expected.map(step=>step.target)],keys=paths.map(require('../shared/path-key').pathKey);
 assert(new Set(keys).size===keys.length,'公开路径有循环或复用，整链不执行');
 for(const file of paths){
  let parent=path.dirname(file);
  for(;;){
   const st=await optionalStat(fs,parent);
   if(st){
    assert(st.isDirectory()&&!st.isSymbolicLink()&&hasExactIdentity(st),'同卷目录状态未知');
    const parents=await checkedParent(path.join(parent,'_'));
    assert(parents.at(-1).st.devExact===initial.devExact,'动作链仅支持同卷：后续目标跨卷，整链不执行');
    break;
   }
   const next=path.dirname(parent);assert(next!==parent,'同卷目录无法核验');parent=next;
  }
 }
 const count=reservationCount,bytes=(initial.size+256*1024*1024)*count;
 assert(Number.isSafeInteger(count)&&count>0&&count<=paths.length-1&&Number.isSafeInteger(bytes),'动作链预计容量无效');
 await require('./recovery-registry').assertNativeChainCapacity(count,bytes);
}
async function verify(item,run,roots=[]){
 assert(process.platform==='linux'&&pure(item)&&run?.phase==='steps-completed','非受支持的纯移动链或历史阶段无效');
 const verified=chain.assertChain(item,run),records=verified.records;
 assert(!verified.failed&&records.length===item.workflowSteps.length,'每一步必须具有独立移动登记');
 const paths=[item.source,...records.map(r=>r.target)];
 assert(new Set(paths).size===paths.length&&new Set(paths.map(require('../shared/path-key').pathKey)).size===paths.length,'公开路径有循环或复用');
 const affected=()=>[...roots,...require('./cloud-files').syncRoots()];
 const checkProtection=()=>assert(![...paths,...records.flatMap(r=>[r.copyRecovery.root,r.copyRecovery.quarantined])].some(p=>intersectsProtected(p,affected())),'同步保护路径变化');
 const snapshots=[],payloads=[],seenInodes=new Set();
 let last;
 for(const [i,r] of records.entries()){
  const d=r.copyRecovery;
  assert(r.stepIndex===i&&d?.nativeMove&&d.custodyVersion===2&&!d.renameBinding&&d.workflowBinding?.version===1,'非原生独立移动登记');
  assert(r.source===paths[i]&&r.target===paths[i+1]&&d.quarantined===path.join(d.root,'original'),'登记来源或保管路径不一致');
  await chain.assertRegistration(r);
  const reg=await nativeChainRegistration(d.id),p=reg.record,events=reg.events;
  assert(p.source===r.source&&p.target===r.target&&p.root===d.root&&p.custody===d.quarantined&&p.custodyBytes===d.custodyBytes&&sameContentRevision(p.sourceProof,d.targetProof)&&birth(p.sourceProof,d.targetProof),'原始移动身份、出生时间或容量不一致');
  assert(JSON.stringify(p.workflowBinding)===JSON.stringify(d.workflowBinding),'原生移动持久双父链不一致');
  await assertDirectoryChain(d.workflowBinding.sourceParents);await assertDirectoryChain(d.workflowBinding.targetParents);
  if(last)assert(sameRevision(last.copyRecovery.targetProof,p.sourceProof)&&birth(last.copyRecovery.targetProof,p.sourceProof)&&last.undoFingerprint===r.undoFingerprint,'后一步没有接续原始公开对象');
  last=r;
  const initial=events.slice(0,phases.length);
  assert(JSON.stringify(initial.map(e=>e.phase))===JSON.stringify(phases)&&initial.filter(e=>e.phase!=='source-cleanup-started').every(e=>e.fingerprint===r.undoFingerprint)&&sameRevision(initial[0].custodyProof,d.quarantinedProof),'原始事件序列或独立保管凭据不一致');
  const tail=events.slice(phases.length);
  assert(!tail.length||tail.length===2&&tail[0].phase==='history-saved'&&tail[1].phase==='custody-retained'&&tail[1].fingerprint===r.undoFingerprint&&sameRevision(tail[1].custodyProof,d.quarantinedProof),'事务已有其他结果，保留而不重复核验');
  checkProtection();
  const parents=await checkedParent(r.source),targetParents=await checkedParent(r.target),privateParents=await checkedParent(d.quarantined),journal=path.join(d.root,'RECOVERY.json');
  snapshots.push(parents,targetParents,privateParents);
  const [root,manifest,backup]=await Promise.all([fs.lstat(d.root),fs.lstat(journal),fs.lstat(d.quarantined)]);
  assert(root.isDirectory()&&matchesProof(root,d.rootProof)&&single(manifest)&&matchesProof(manifest,d.journalProof)&&sameRevision(manifest,d.journalProof)&&single(backup)&&sameRevision(backup,d.quarantinedProof)&&!sameIdentity(backup,d.targetProof)&&JSON.stringify((await fs.readdir(d.root)).sort())===JSON.stringify(['RECOVERY.json','original']),'私有目录、清单或独立历史副本变化');
  const key=backup.devExact+':'+backup.inoExact;
  assert(!seenInodes.has(key),'独立保管副本重复');seenInodes.add(key);
  assert(await fs.fingerprint(d.quarantined)===r.undoFingerprint&&sameRevision(backup,await optionalStat(fs,d.quarantined)),'独立历史副本摘要变化');
  payloads.push({d,root,manifest,backup,journal});
 }
 const target=await optionalStat(fs,item.target);
 assert(single(target)&&sameRevision(target,last.copyRecovery.targetProof)&&birth(target,last.copyRecovery.targetProof)&&!seenInodes.has(target.devExact+':'+target.inoExact)&&await fs.fingerprint(item.target)===last.undoFingerprint,'最终公开对象不是原始移动对象');
 for(const file of paths.slice(0,-1))assert(!await optionalStat(fs,file),'早期公开路径已重现，禁止按缺失旧目标确认');
 for(const parents of snapshots)await recheck(parents);
 for(const r of records){await assertDirectoryChain(r.copyRecovery.workflowBinding.sourceParents);await assertDirectoryChain(r.copyRecovery.workflowBinding.targetParents);}
 for(const {d,root,manifest,backup,journal}of payloads)assert(sameIdentity(root,await optionalStat(fs,d.root))&&sameRevision(manifest,await optionalStat(fs,journal))&&sameRevision(backup,await optionalStat(fs,d.quarantined)),'核验期间私有登记变化');
 assert(sameRevision(target,await optionalStat(fs,item.target)),'核验期间最终公开对象变化');
 checkProtection();
 return records;
}
async function finalize(item,run,roots=[]){
 let records=[],started=[];
 try{
  records=await verify(item,run,roots);
  for(const r of records){
   const d=r.copyRecovery,reg=await nativeChainRegistration(d.id);
   if(reg.phase==='custody-retained')continue;
   assert(reg.phase==='source-cleanup-finished','已经进入其他阶段，禁止重复写入');
   started.push(r);assert(await markRecovery(d.id,'history-saved'),'历史保存事件未确认');
   assert(await markRecovery(d.id,'custody-retained',{fingerprint:r.undoFingerprint,custodyProof:d.quarantinedProof,note:'后续原生动作链完整见证；历史副本继续保管，不永久清理'}),'独立保管事件未确认');
  }
  await verify(item,run,roots);
  return {complete:false,moved:true,custodyRetained:true,reason:'完整原生移动链已核验，每步独立历史副本继续保管，未自动清理'};
 }catch(error){
  for(const r of started)await markRecovery(r.copyRecovery.id,'cleanup-pending',{note:error.message});
  throw error;
 }
}
module.exports={pure,nativeItem,preflight,verify,finalize};
