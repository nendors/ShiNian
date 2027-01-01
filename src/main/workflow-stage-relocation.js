'use strict';
const path=require('node:path'),fs=require('./filesystem'),native=require('node:fs/promises'),{createHash}=require('node:crypto'),{auditStage}=require('./workflow-stage-audit'),{checkedParent,assertDirectoryChain}=require('./verified-copy'),{proofOf,UUID,absolute,validFingerprint}=require('./recovery-format'),{sameIdentity,sameRevision,hasExactIdentity,isRecoveryArtifact,optionalStat}=require('./safe-install'),{intersectsProtected}=require('./sync-protection'),{readRecord,readEvents,statNoLinks}=require('./recovery-worker'),handoff=require('./custody-handoff');
const assert=(ok,message)=>{if(!ok)throw Error('生成暂存移交：'+message);};
const digest=body=>createHash('sha256').update(body).digest('hex'),same=(a,b)=>JSON.stringify(a)===JSON.stringify(b),encode=chain=>chain.map(({dir,st})=>({dir,st:{...proofOf(st),birthtimeNsExact:st.birthtimeNsExact}}));
const bound=s=>({...proofOf(s),birthtimeNsExact:s.birthtimeNsExact,nlink:s.nlink});
const exactDir=(s,p)=>s?.isDirectory?.()&&!s.isSymbolicLink()&&hasExactIdentity(s)&&sameIdentity(s,p)&&s.birthtimeNsExact===p.birthtimeNsExact&&s.nlink===p.nlink;
const exactPayload=(s,p)=>s&&!s.isSymbolicLink()&&hasExactIdentity(s)&&sameRevision(s,p)&&s.birthtimeNsExact===p.birthtimeNsExact&&s.nlink===p.nlink;
const payloadDisposition=p=>({payloadKind:p.payloadProof.kind,sharedLink:p.payloadProof.kind==='file'&&p.payloadProof.nlink>1,independentBackupCreated:false});
const stableDir=(a,b)=>sameIdentity(a,b)&&a.birthtimeNsExact===b.birthtimeNsExact;
const stableChain=(a,b)=>a.length===b.length&&a.every((e,i)=>e.dir===b[i].dir&&stableDir(e.st,b[i].st));
function samePlan(a,b){
 const keys=['version','id','workflowRunId','stepIndex','source','target','directory','relativeRoot','fingerprint','recordDigest'];
 return keys.every(k=>a[k]===b[k])&&['rootProof','privateRootProof','payloadProof'].every(k=>same(a[k],b[k]))&&['sourceParent','targetParent','registryProof'].every(k=>stableDir(a[k],b[k]))&&stableChain(a.sourceAncestorChain,b.sourceAncestorChain)&&stableChain(a.targetAncestorChain,b.targetAncestorChain);
}
const intentName=(folder,id)=>path.join(folder,id+'.stage-relocation-intent.json'),receiptName=(folder,id)=>path.join(folder,id+'.stage-relocation-receipt.json');
const rootsNow=roots=>[...roots,...require('./cloud-files').syncRoots()];
function protect(files,roots){assert(!files.some(file=>intersectsProtected(file,rootsNow(roots))),'同步保护位置禁止移交');}
async function readRecordDigest(folder,id,expected=null){const r=await handoff.readBoundText(path.join(folder,id+'.json'),2*1024*1024),record=require('./recovery-format').validateRecord(JSON.parse(r.body),id);assert(!expected||same(record,expected),'登记读取期间映射变化');return r.digest;}
async function privateWitness(root,p){
 const stat=await optionalStat(fs,root);assert(exactDir(stat,p.rootProof),'暂存根对象变化');
 const parent=path.join(root,p.relativeRoot),payload=path.join(parent,'original'),ps=await optionalStat(fs,parent),load=await optionalStat(fs,payload);
 assert(exactDir(ps,p.privateRootProof)&&exactPayload(load,p.payloadProof),'私有目录或负载身份变化');
 assert(same((await fs.readdir(root)).sort(),[p.relativeRoot])&&same((await fs.readdir(parent)).sort(),['original']),'暂存存在额外负载');
 assert(await fs.fingerprint(payload)===p.fingerprint&&exactPayload(await optionalStat(fs,payload),p.payloadProof),'隔离内容变化');
 assert(exactDir(await optionalStat(fs,parent),p.privateRootProof)&&exactDir(await optionalStat(fs,root),p.rootProof),'核验期间目录变化');
 return payload;
}
async function prepareStageRelocation(folder,item,stage,directory,protectedRoots=[]){
 assert(process.platform==='linux'&&absolute(folder)&&absolute(directory)&&!isRecoveryArtifact(directory)&&!handoff.within(folder,directory)&&!handoff.within(directory,folder),'请选择独立同卷保留目录');
 assert(item?.workflowStatus==='completed'&&require('./workflow-journal').getWorkflowJournal().get(item.workflowRunId)?.phase==='done','原工作流未持久完成');
 const witnessed=await auditStage(item,stage,protectedRoots);
 assert(witnessed.state==='retained'&&UUID.test(witnessed.recoveryId),'暂存没有可核验原登记隔离负载');
 const id=witnessed.recoveryId,record=await readRecord(folder,id),source=stage.root,sourceParent=path.dirname(source),target=path.join(directory,'ShiNian-retained-stage-'+id),relativeRoot=path.basename(record.sourceRoot||'');
 assert(record.sourceRoot&&record.quarantined===witnessed.payload&&path.dirname(record.sourceRoot)===source&&relativeRoot&&record.quarantined===path.join(record.sourceRoot,'original'),'原隔离位置与工作流不一致');
 assert(![source,item.source,item.target,...(item.workflowRecoveries||[]).flatMap(r=>[r.source,r.target])].some(f=>handoff.within(f,directory)||handoff.within(directory,f)),'保留目录与原工作流路径重叠');
 protect([folder,source,directory,target],protectedRoots);
 await handoff.absent(target);await handoff.absent(intentName(folder,id));await handoff.absent(receiptName(folder,id));
 const sourceAncestors=await checkedParent(source),targetAncestors=await checkedParent(target),registryStat=await fs.lstat(folder),root=await fs.lstat(source),parent=await fs.lstat(record.sourceRoot),payload=await fs.lstat(record.quarantined);
 assert(registryStat.isDirectory()&&!registryStat.isSymbolicLink()&&hasExactIdentity(registryStat)&&sourceAncestors.at(-1).st.devExact===targetAncestors.at(-1).st.devExact&&root.devExact===sourceAncestors.at(-1).st.devExact,'保留目录不是同一来源卷');
 const plan={version:1,id,workflowRunId:item.workflowRunId,stepIndex:witnessed.stepIndex,source,target,directory,sourceParent:bound(sourceAncestors.at(-1).st),targetParent:bound(targetAncestors.at(-1).st),sourceAncestorChain:encode(sourceAncestors),targetAncestorChain:encode(targetAncestors),registryProof:bound(registryStat),rootProof:bound(root),privateRootProof:bound(parent),payloadProof:bound(payload),relativeRoot,fingerprint:item.workflowRecoveries.find(r=>r.stepIndex===witnessed.stepIndex).undoFingerprint,recordDigest:await readRecordDigest(folder,id,record)};
 assert(validFingerprint(plan.fingerprint),'原隔离摘要无效');
 await privateWitness(source,plan);return plan;
}
async function guard(folder,p,roots=[]){
 assert(UUID.test(p.id)&&absolute(p.source)&&absolute(p.target)&&p.target===path.join(p.directory,'ShiNian-retained-stage-'+p.id)&&exactDir(await optionalStat(fs,folder),p.registryProof)&&await readRecordDigest(folder,p.id)===p.recordDigest,'中央登记或目录身份变化');
 protect([folder,p.source,p.target],roots);await assertDirectoryChain(p.sourceAncestorChain);await assertDirectoryChain(p.targetAncestorChain);
}
async function writeReceipt(folder,p,body,roots){
 const intent=await handoff.readBoundJSON(intentName(folder,p.id));assert(intent.digest===digest(body)&&same(intent.value,p),'原移交意图已变化');
 await guard(folder,p,roots);await handoff.absent(p.source);const payload=await privateWitness(p.target,p);
 const receipt={version:1,id:p.id,intentDigest:digest(body),source:p.source,target:p.target,payload,fingerprint:p.fingerprint,rootProof:bound(await fs.lstat(p.target)),noDelete:true,capacityReleased:false};
 await handoff.durable(receiptName(folder,p.id),JSON.stringify(receipt));
 await guard(folder,p,roots);await handoff.absent(p.source);await privateWitness(p.target,p);assert((await handoff.readBoundJSON(intentName(folder,p.id))).digest===digest(body),'原移交意图已变化');
 return {...receipt,...payloadDisposition(p),completeCleanup:false};
}
async function confirmStageRelocation(folder,item,stage,plan,confirmed,protectedRoots=[]){
 assert(confirmed===true,'明确确认后才移交完整生成目录');
 const next=await prepareStageRelocation(folder,item,stage,plan.directory,protectedRoots);
 assert(samePlan(next,plan),'移交预检已变化');
 const body=JSON.stringify(plan);await handoff.durable(intentName(folder,plan.id),body);
 await guard(folder,plan,protectedRoots);await privateWitness(plan.source,plan);await handoff.absent(plan.target);
 await handoff.moveBoundDirectory({source:plan.source,target:plan.target,directory:plan.directory,sourceProof:plan.rootProof,sourceParent:plan.sourceParent,targetParent:plan.targetParent,sourceAncestorChain:plan.sourceAncestorChain,targetAncestorChain:plan.targetAncestorChain});
 return writeReceipt(folder,plan,body,protectedRoots);
}
async function hasStageRelocation(folder,id){
 assert(UUID.test(id),'无效移交编号');
 return (await statNoLinks(intentName(folder,id))).state!=='missing'||(await statNoLinks(receiptName(folder,id))).state!=='missing';
}
async function boundIntent(folder,id,roots=[]){
 const intent=await handoff.readBoundJSON(intentName(folder,id)),p=intent.value,record=await readRecord(folder,id),events=await readEvents(folder,id);
 assert(p.version===1&&p.id===id&&UUID.test(p.workflowRunId)&&Number.isInteger(p.stepIndex)&&p.stepIndex>=1&&p.stepIndex<=12&&p.source===path.dirname(record.source)&&path.basename(p.source)==='.shinian-workflow-'+p.workflowRunId+'-'+p.stepIndex&&p.relativeRoot===path.basename(record.sourceRoot||'')&&record.sourceRoot===path.join(p.source,p.relativeRoot)&&record.quarantined===path.join(record.sourceRoot,'original'),'原登记与生成目录移交意图不一致');
 assert(events.valid&&events.events.some(e=>e.phase==='stage-verified'&&e.fingerprint===p.fingerprint)&&sameIdentity(record.sourceProof,p.payloadProof)&&validFingerprint(p.fingerprint),'原始隔离身份或历史摘要缺失');
 assert(absolute(p.directory)&&!isRecoveryArtifact(p.directory)&&!handoff.within(folder,p.directory)&&!handoff.within(p.directory,folder)&&!handoff.within(p.source,p.directory)&&!handoff.within(p.directory,p.source)&&!handoff.within(record.target,p.directory)&&!handoff.within(p.directory,record.target),'移交位置无效');
 await guard(folder,p,roots);return {intent,p};
}
async function inspectStageRelocation(folder,id,roots=[]){
 if(!await hasStageRelocation(folder,id))return null;
 let result={capacityReleased:false,completeCleanup:false,readOnly:true};
 try{
  const {intent,p}=await boundIntent(folder,id,roots),[source,target,receiptState]=await Promise.all([statNoLinks(p.source),statNoLinks(p.target),statNoLinks(receiptName(folder,id))]);
  result={...result,source:p.source,target:p.target,...payloadDisposition(p)};
  if(source.state==='present'&&target.state==='missing'&&receiptState.state==='missing'){
   return {...result,state:'source-retained',payload:await privateWitness(p.source,p)};
  }
  if(source.state!=='missing'||target.state!=='present')return {...result,state:'ambiguous',reason:'原路径或移交目标状态不明确，保留全部位置'};
  const payload=await privateWitness(p.target,p);
  if(receiptState.state==='missing')return {...result,state:'moved-awaiting-receipt',payload};
  const receipt=(await handoff.readBoundJSON(receiptName(folder,id))).value;
  assert(receipt.version===1&&receipt.id===id&&receipt.intentDigest===intent.digest&&receipt.source===p.source&&receipt.target===p.target&&receipt.payload===payload&&receipt.fingerprint===p.fingerprint&&receipt.noDelete===true&&receipt.capacityReleased===false&&exactDir(await optionalStat(fs,p.target),receipt.rootProof),'移交回执与原始意图或对象不一致');
  return {...result,state:'relocated',payload};
 }catch(error){return {...result,state:'blocked',reason:error.message};}
}
async function resolveRelocatedPayload(folder,id,roots=[]){
 const state=await inspectStageRelocation(folder,id,roots);assert(state?.state==='relocated'&&state.payloadKind==='file','仅已核验移交的普通文件可独立另存');
 const {intent,p}=await boundIntent(folder,id,roots),payload=await privateWitness(p.target,p);
 assert(payload===state.payload,'已核验负载位置变化');
 return {file:payload,proof:p.payloadProof,fingerprint:p.fingerprint,source:p.source,target:p.target,intentDigest:intent.digest};
}
async function confirmStageRelocationReceipt(folder,id,confirmed,protectedRoots=[]){
 assert(confirmed===true,'必须明确确认仅补记既有移交回执');
 const state=await inspectStageRelocation(folder,id,protectedRoots);assert(state?.state==='moved-awaiting-receipt','没有可核验已移动对象，禁止重复移交');
 const {intent,p}=await boundIntent(folder,id,protectedRoots);return writeReceipt(folder,p,intent.body,protectedRoots);
}
module.exports={prepareStageRelocation,confirmStageRelocation,privateWitness,hasStageRelocation,inspectStageRelocation,resolveRelocatedPayload,confirmStageRelocationReceipt};
