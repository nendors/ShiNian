'use strict';
// Only remove empty application-owned residual directories or their validated
// transaction journal. Never recursively delete files, retry a recycle, or
// infer that an unresolved data transaction completed.
const path=require('node:path'),{fs}=require('./exact-stat');
const {sameIdentity,sameRevision,hasExactIdentity}=require('./safe-install');
const {readRecord,readEvents,statNoLinks,inspectJournal}=require('./recovery-worker');
const {intersectsProtected}=require('./sync-protection');
const supported=new Set(['verified-copy','verified-move','retire-copy','rule-trash','native-move']);
async function releasedCustody(registryRoot,record){
 const {readBoundJSON,readBoundText,sameParents,absent,checkSinglePayload}=require('./custody-handoff'),ledger=require('./move-custody-capacity');
 const name=(suffix)=>path.join(registryRoot,record.id+'.handoff-'+suffix+'.json');
 const fail=()=>{throw Error('独立保管额度及保留位置尚未核验；不清理暂存登记');};
 if(record.custodyVersion===2){
  const intent=await readBoundJSON(name('intent')),receipt=await readBoundJSON(name('receipt')),i=intent.value,r=receipt.value;
  if(ledger.handoffStatus(registryRoot,record.id,receipt.digest)!=='released'||i.id!==record.id||r.id!==record.id||i.source!==record.custody||r.source!==i.source||r.target!==i.target||r.intentDigest!==intent.digest||r.fingerprint!==i.fingerprint)fail();
  await sameParents(i);await absent(i.source);await checkSinglePayload(r.target,r.targetProof,r.fingerprint);return true;
 }
 if(![1,3,4].includes(record.custodyVersion))return fail();
 const total=await readBoundJSON(name('total-receipt')),summary=total.value.summary;
 const registration=await readBoundJSON(path.join(registryRoot,record.id+'.json')),events=await readBoundText(path.join(registryRoot,record.id+'.jsonl'),256*1024);
 if(ledger.handoffStatus(registryRoot,record.id,total.digest)!=='released'||summary?.id!==record.id||summary.registrationDigest!==registration.digest||summary.historyDigest!==events.digest||!Array.isArray(summary.parts)||summary.parts.length!==2||new Set(summary.parts.map(p=>p.role)).size!==2)fail();
 for(const part of summary.parts){
  if(!['custody','quarantined'].includes(part.role)||part.source!==record[part.role])fail();
  const intent=await readBoundJSON(name(part.role+'-intent')),receipt=await readBoundJSON(name(part.role+'-receipt')),i=intent.value,r=receipt.value;
  if(part.intentDigest!==intent.digest||part.receiptDigest!==receipt.digest||i.id!==record.id||r.id!==record.id||i.role!==part.role||r.role!==part.role||i.source!==part.source||r.source!==i.source||i.target!==part.target||r.target!==i.target||r.intentDigest!==intent.digest||r.fingerprint!==part.fingerprint||r.historicalStatus!==part.historicalStatus)fail();
  await sameParents(i);await absent(i.source);await checkSinglePayload(r.target,r.targetProof,r.fingerprint);
 }
 return true;
}
async function planEmptyArtifacts(registryRoot,id,protectedRoots=[]){
 if(await require('./workflow-stage-relocation').hasStageRelocation(registryRoot,id)||await require('./retained-tree-handoff').hasEvidence(registryRoot,id))throw Error('存在生成暂存移交登记，禁止空残留清理');
 const record=await readRecord(registryRoot,id),events=await readEvents(registryRoot,id);
 if(!supported.has(record.operation))throw Error('本工具仅清理已登记的复制、移动及回收空暂存目录');
 if(!events.valid)throw Error('事务尚未达到安全清理阶段，保留全部数据');
 if(record.operation==='verified-move'&&record.sourceProof.kind==='directory'&&events.phase==='cleanup-pending')throw Error('旧目录缺少完整保管移交回执，保留登记与现存数据');
 if(record.custodyVersion!==undefined)await releasedCustody(registryRoot,record);
 else if(record.operation==='native-move'||!(['completed','rolled-back'].includes(events.phase)||events.phase==='cleanup-pending'&&events.events.some(e=>e.phase==='history-saved')))throw Error('事务尚未达到安全清理阶段，保留全部数据');
 const roots=[record.root,...(record.sourceRoot?[record.sourceRoot]:[])];
 if(roots.some(root=>intersectsProtected(root,protectedRoots)))throw Error('同步保护目录不执行清理；请核对客户端和恢复记录');
 const privatePaths=[record.staged,record.quarantined,record.custody].filter(Boolean);
 // Do not touch any directories if a private payload still exists or is
 // unavailable. ENOENT is only useful for an accessible drive.
 for(const file of privatePaths){
  const role=file===record.quarantined?'隔离保留的原件':'暂存副本';
  const state=await statNoLinks(file);
  if(state.state==='present')throw Error(role+'仍存在：'+file+'。需要核对内容，不能按空残留清理。');
  if(state.state!=='missing')throw Error(role+'状态暂不可核实：'+file+'（'+(state.reason||state.state)+'）。请确认磁盘、权限或同步状态后重新核验。');
  const volume=await statNoLinks(path.parse(file).root);if(volume.state!=='present')throw Error('磁盘不可用：'+path.parse(file).root+'。保留登记与文件');
 }
 const plans=[];
 for(const root of roots){
  const observed=await statNoLinks(root);
  if(observed.state==='missing')continue;
  if(observed.state!=='present'||!observed.stat.isDirectory()||!hasExactIdentity(observed.stat))throw Error('暂存路径不是可靠的普通目录，保留');
  const names=await fs.readdir(root),children=[];
  let journal=null;
  for(const name of names){
   const file=path.join(root,name),child=await statNoLinks(file);
   if(child.state!=='present'||!hasExactIdentity(child.stat))throw Error('暂存内容变化或状态不明，保留');
   if(root===record.root&&file===record.journal&&child.stat.isFile()&&child.stat.nlink===1&&child.stat.size<=2*1024*1024){
    const mapping=await inspectJournal(record),after=await statNoLinks(file);
    if(after.state!=='present'||!sameRevision(child.stat,after.stat)||mapping.status!=='mapping-matches')throw Error('暂存清单与登记不一致，保留');
    journal={file,stat:child.stat};
   }else if(root===record.root&&name==='retired'&&['retire-copy','rule-trash'].includes(record.operation)&&child.stat.isDirectory()&&(await fs.readdir(file)).length===0){children.push({file,stat:child.stat});}
   else throw Error('暂存目录含有非空或非事务清单内容，保留全部文件');
  }
  plans.push({root,stat:observed.stat,journal,children});
 }
 return {plans,events,privatePaths};
}
async function previewEmptyArtifacts(registryRoot,id,protectedRoots=[]){
 try{
  const {plans,events}=await planEmptyArtifacts(registryRoot,id,protectedRoots);
  return {eligible:plans.length>0,folders:plans.map(p=>p.root),phase:events.phase,unresolved:!['completed','rolled-back'].includes(events.phase),reason:plans.length?'':'已没有需要清理的暂存目录；恢复登记保留。'};
 }catch(error){return {eligible:false,folders:[],reason:error.message||String(error)};}
}
async function cleanEmptyArtifacts(registryRoot,id,protectedRoots=[]){
 const {plans,events,privatePaths}=await planEmptyArtifacts(registryRoot,id,protectedRoots);
 const removed=[];
 async function checkPayloads(){if(await require('./workflow-stage-relocation').hasStageRelocation(registryRoot,id)||await require('./retained-tree-handoff').hasEvidence(registryRoot,id))throw Error('生成暂存移交登记已存在，停止清理');for(const file of privatePaths){const state=await statNoLinks(file);if(state.state!=='missing'||(await statNoLinks(path.parse(file).root)).state!=='present')throw Error('暂存副本或隔离原件状态已变化：'+file+'。停止清理。');}}
 for(const plan of plans){
  async function checkRoot(){const st=await statNoLinks(plan.root);if(st.state!=='present'||!sameIdentity(st.stat,plan.stat))throw Error('暂存目录身份改变，停止清理');}
  await checkPayloads();await checkRoot();
  for(const child of plan.children){
   const st=await statNoLinks(child.file);if(st.state!=='present'||!sameIdentity(child.stat,st.stat))throw Error('空子目录发生变化');
   await fs.rmdir(child.file);
  }
  if(plan.journal){
   await checkPayloads();await checkRoot();const j=await statNoLinks(plan.journal.file);
   if(j.state!=='present'||!sameRevision(j.stat,plan.journal.stat)||j.stat.nlink!==1)throw Error('清单身份改变，停止清理');
   // Preserve the validated journal mapping in the existing durable central
   // registry. An unresolved recycle status is deliberately not promoted.
   if((await fs.readdir(plan.root)).some(n=>n!==path.basename(plan.journal.file)))throw Error('暂存目录出现新内容，停止清理');
   await fs.unlink(plan.journal.file);
  }
  await checkPayloads();await checkRoot();await fs.rmdir(plan.root);removed.push(plan.root);
 }
 return {removed,phase:events.phase,unresolved:!['completed','rolled-back'].includes(events.phase)};
}
module.exports={cleanEmptyArtifacts,previewEmptyArtifacts};
