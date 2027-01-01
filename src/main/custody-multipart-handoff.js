'use strict';
const path=require('node:path');
const {statNoLinks,readRecord,readEvents,inspectJournal}=require('./recovery-worker'),{proofOf,absolute,validParentChain,multipartCustody,multipartRoot,multipartOriginalProof}=require('./recovery-format'),{sameIdentity,sameRevision,isRecoveryArtifact}=require('./safe-install');
const {intersectsProtected}=require('./sync-protection'),{fingerprint}=require('./filesystem'),ledger=require('./move-custody-capacity');
const {stat,absent,syncDir,durable,checkSinglePayload,captureChain,equalChains,sameParents,readBoundJSON,readBoundText,moveBound,within,digest}=require('./custody-handoff');
const assert=(ok,message)=>{if(!ok)throw Error(message);};
const filename=(root,id,role,kind)=>path.join(root,id+'.handoff-'+role+'-'+kind+'.json');
const targetPath=(directory,id,role)=>path.join(directory,'ShiNian-retained-'+id+'-'+role);
async function binding(root,id,directory,role,protectedRoots,custodyVersion){
 assert(process.platform==='linux'&&['custody','quarantined'].includes(role),'当前仅Linux多件保管角色');
 const record=await readRecord(root,id),events=await readEvents(root,id);
 assert(multipartCustody(record,custodyVersion)&&events.valid&&['custody-retained','cleanup-pending'].includes(events.phase)&&events.events.some(e=>e.phase==='history-saved')&&events.events.some(e=>e.phase==='source-cleanup-finished'),'多件保管尚未确认历史及源隔离');
 assert((await inspectJournal(record)).status==='mapping-matches','多件原登记清单未核验');
 if(record.multipartBinding){const {assertDirectoryChain}=require('./verified-copy');await assertDirectoryChain(record.multipartBinding.sourceParents);await assertDirectoryChain(record.multipartBinding.targetParents);}
 ledger.checkHandoffAdmission(root,id,record);
 const event=events.events.find(e=>e.phase==='custody-verified');
 assert(event?.custodyProof&&event.fingerprint,'缺少独立保管历史身份');
 assert(absolute(directory)&&!isRecoveryArtifact(directory)&&!within(root,directory)&&!within(directory,root)&&![record.root,multipartRoot(record),record.source,record.target].some(p=>within(p,directory)||within(directory,p)),'请选择独立保留目录');
 const source=record[role],target=targetPath(directory,id,role);
 assert(![record.root,multipartRoot(record),directory,source].some(p=>intersectsProtected(p,protectedRoots)),'同步保护目录不执行移交');
 const sourceAncestorChain=await captureChain(source),targetAncestorChain=await captureChain(target),sourceParent=sourceAncestorChain.at(-1).st,targetParent=targetAncestorChain.at(-1).st;
 assert(sourceParent.devExact===targetParent.devExact&&sourceParent.devExact===event.custodyProof.devExact,'请选择同源卷保留目录');
 if(record.staged)await absent(record.staged);
 return {record,event,source,target,sourceParent,targetParent,sourceAncestorChain,targetAncestorChain};
}
function requireBoundPart(i){assert(validParentChain(i.source,i.sourceAncestorChain)&&validParentChain(i.target,i.targetAncestorChain)&&typeof i.sourceProof?.birthtimeNsExact==='string'&&i.sourceProof.birthtimeNsExact!=='0','旧多件意图缺原双目录链或出生身份，保留原预约');}
async function verifiedPrior(root,id,directory,protectedRoots,custodyVersion){
 const prior=ledger.partLedger(root,id,'custody',null,null,custodyVersion);
 assert(prior?.receipt_digest,'独立历史保管件必须先完成明确移交，再单独确认来源隔离件');
 const {value:i,digest:ih}=await readBoundJSON(filename(root,id,'custody','intent'));
 const {value:r,digest:rh}=await readBoundJSON(filename(root,id,'custody','receipt'));
 assert(prior.intent_digest===ih&&prior.receipt_digest===rh&&i.custodyVersion===custodyVersion&&r.custodyVersion===custodyVersion&&r.intentDigest===ih&&i.directory===directory&&i.target===targetPath(directory,id,'custody')&&r.target===i.target&&!intersectsProtected(i.target,protectedRoots),'前一件回执或独立目录已变化');
 requireBoundPart(i);await sameParents(i);await absent(i.source);await checkSinglePayload(r.target,r.targetProof,r.fingerprint);assert(r.targetProof.birthtimeNsExact===i.sourceProof.birthtimeNsExact,'前一件出生身份变化');
}
async function preparePart(root,{id,directory,role,protectedRoots=[],custodyVersion}){
 const b=await binding(root,id,directory,role,protectedRoots,custodyVersion),{record,event,source,target,sourceParent,targetParent,sourceAncestorChain,targetAncestorChain}=b;
 if(role==='quarantined')await verifiedPrior(root,id,directory,protectedRoots,custodyVersion);
 assert(!ledger.partLedger(root,id,role,null,null,custodyVersion),'已有该件持久意图，不能重复移动；请明确续办');
 await absent(target);await absent(filename(root,id,role,'intent'));await absent(filename(root,id,role,'receipt'));
 let sourceProof,hash,historicalStatus;
 if(role==='custody'){sourceProof=await checkSinglePayload(source,event.custodyProof,event.fingerprint);hash=event.fingerprint;historicalStatus='historical-content-matches';}
 else{const current=await stat(source,'file');assert(sameIdentity(current,multipartOriginalProof(record)),'隔离来源身份已变，保留文件');hash=await fingerprint(source);assert(sameRevision(current,await stat(source,'file')),'隔离来源内容正在变化');assert(typeof current.birthtimeNsExact==='string'&&current.birthtimeNsExact!=='0'&&(!multipartOriginalProof(record).birthtimeNsExact||current.birthtimeNsExact===multipartOriginalProof(record).birthtimeNsExact),'隔离来源出生身份变化');sourceProof={...proofOf(current),birthtimeNsExact:current.birthtimeNsExact};historicalStatus=hash===event.fingerprint?'historical-content-matches':'current-bytes-only';}
 const plan={version:1,...(custodyVersion===4?{custodyVersion}:{}),id,role,directory,source,target,sourceParent,targetParent,sourceAncestorChain,targetAncestorChain,sourceProof,fingerprint:hash,historicalStatus,protectedRoots};await sameParents(plan);return plan;
}
function samePlan(a,b){return a.custodyVersion===b.custodyVersion&&a.id===b.id&&a.role===b.role&&a.source===b.source&&a.target===b.target&&a.fingerprint===b.fingerprint&&a.historicalStatus===b.historicalStatus&&sameIdentity(a.sourceParent,b.sourceParent)&&sameIdentity(a.targetParent,b.targetParent)&&sameRevision(a.sourceProof,b.sourceProof)&&a.sourceProof.birthtimeNsExact===b.sourceProof.birthtimeNsExact&&equalChains(a.sourceAncestorChain,b.sourceAncestorChain)&&equalChains(a.targetAncestorChain,b.targetAncestorChain);}
function makeReceipt(plan,intentDigest,targetProof){return JSON.stringify({version:1,...(plan.custodyVersion===4?{custodyVersion:4}:{}),id:plan.id,role:plan.role,intentDigest,source:plan.source,target:plan.target,targetProof,fingerprint:plan.fingerprint,historicalStatus:plan.historicalStatus,transferredAt:new Date().toISOString()});}
async function confirmPart(root,plan,protectedRoots=[]){
 const current=await preparePart(root,{id:plan.id,directory:plan.directory,role:plan.role,protectedRoots,custodyVersion:plan.custodyVersion});
 assert(samePlan(current,plan),'多件移交预检已变化，需重新确认');
 const body=JSON.stringify(current),ih=digest(body);
 await durable(filename(root,current.id,current.role,'intent'),body);ledger.partLedger(root,current.id,current.role,ih,null,current.custodyVersion);
 await sameParents(current);await checkSinglePayload(current.source,current.sourceProof,current.fingerprint);await absent(current.target);await sameParents(current);
 await moveBound(current);await sameParents(current);await absent(current.source);const targetProof=await checkSinglePayload(current.target,current.sourceProof,current.fingerprint,true);
 const receipt=makeReceipt(current,ih,targetProof);await durable(filename(root,current.id,current.role,'receipt'),receipt);
 await sameParents(current);await absent(current.source);await checkSinglePayload(current.target,targetProof,current.fingerprint);assert((await readBoundJSON(filename(root,current.id,current.role,'receipt'))).digest===digest(receipt),'多件回执核验期间变化');
 ledger.partLedger(root,current.id,current.role,ih,digest(receipt),current.custodyVersion);
 return {id:current.id,role:current.role,file:current.target,historicalStatus:current.historicalStatus,capacityReleased:false,partTransferred:true,completeCleanup:false};
}
async function preparePartResume(root,{id,directory,role,protectedRoots=[],custodyVersion}){
 const {record,event,source,target,sourceParent,targetParent,sourceAncestorChain,targetAncestorChain}=await binding(root,id,directory,role,protectedRoots,custodyVersion);
 const row=ledger.partLedger(root,id,role,null,null,custodyVersion);assert(row?.intent_digest&&!row.receipt_digest,'没有待续办的持久多件意图');
 const {value:i,digest:ih}=await readBoundJSON(filename(root,id,role,'intent'));requireBoundPart(i);
 assert(equalChains(sourceAncestorChain,i.sourceAncestorChain)&&equalChains(targetAncestorChain,i.targetAncestorChain),'原始多件目录身份变化');
 assert(row.intent_digest===ih&&i.id===id&&i.role===role&&i.source===source&&i.target===target&&i.directory===directory&&i.custodyVersion===custodyVersion&&sameIdentity(sourceParent,i.sourceParent)&&sameIdentity(targetParent,i.targetParent),'多件意图摘要或目录变化');
 assert(![multipartRoot(record),directory,source].some(p=>intersectsProtected(p,[...protectedRoots,...(i.protectedRoots||[])])),'原同步保护位置不续办');
 if(role==='custody')assert(i.fingerprint===event.fingerprint&&i.historicalStatus==='historical-content-matches'&&sameRevision(i.sourceProof,event.custodyProof),'独立历史内容凭据变化');
 else{assert(sameIdentity(i.sourceProof,multipartOriginalProof(record))&&i.historicalStatus===(i.fingerprint===event.fingerprint?'historical-content-matches':'current-bytes-only'),'来源隔离凭据变化');await verifiedPrior(root,id,directory,protectedRoots,custodyVersion);}
 await sameParents(i);await absent(source);const targetProof=await checkSinglePayload(target,i.sourceProof,i.fingerprint,true);
 let receiptDigest=null;const receiptPath=filename(root,id,role,'receipt');
 if((await statNoLinks(receiptPath)).state!=='missing'){
  const {value:r,digest:rh}=await readBoundJSON(receiptPath);
  assert(r.id===id&&r.role===role&&r.custodyVersion===custodyVersion&&r.intentDigest===ih&&r.source===source&&r.target===target&&r.fingerprint===i.fingerprint&&r.historicalStatus===i.historicalStatus&&sameRevision(r.targetProof,targetProof)&&r.targetProof.birthtimeNsExact===targetProof.birthtimeNsExact,'多件回执已变化，保留预约');
  receiptDigest=rh;
 }
 return {...i,targetProof,intentDigest:ih,receiptDigest,protectedRoots};
}
async function confirmPartResume(root,plan,protectedRoots=[]){
 const current=await preparePartResume(root,{id:plan.id,directory:plan.directory,role:plan.role,protectedRoots,custodyVersion:plan.custodyVersion});
 assert(samePlan(current,plan)&&sameRevision(current.targetProof,plan.targetProof)&&current.intentDigest===plan.intentDigest&&current.receiptDigest===plan.receiptDigest,'多件续办预检已变化');
 await sameParents(current);await absent(current.source);const proof=await checkSinglePayload(current.target,current.targetProof,current.fingerprint);
 await syncDir(path.dirname(current.source));await syncDir(current.directory);
 let rh=current.receiptDigest;const file=filename(root,current.id,current.role,'receipt');
 if(!rh){const body=makeReceipt(current,current.intentDigest,proof);await durable(file,body);rh=digest(body);}
 else{const receipt=await readBoundJSON(file,true);assert(receipt.digest===rh,'多件回执变化');await syncDir(root);}
 await sameParents(current);await absent(current.source);await checkSinglePayload(current.target,proof,current.fingerprint);assert((await readBoundJSON(file)).digest===rh,'多件回执核验期间变化');
 ledger.partLedger(root,current.id,current.role,current.intentDigest,rh,current.custodyVersion);
 return {id:current.id,role:current.role,file:current.target,historicalStatus:current.historicalStatus,capacityReleased:false,partTransferred:true,metadataOnly:true,completeCleanup:false};
}
const totalFile=(root,id)=>path.join(root,id+'.handoff-total-receipt.json');
async function prepareTotal(root,{id,directory,protectedRoots=[],custodyVersion}){
 const b=await binding(root,id,directory,'custody',protectedRoots,custodyVersion),record=b.record,registration=await readBoundJSON(path.join(root,id+'.json')),parts=[];
 const fs=require('node:fs/promises'),rootProof=proofOf(await stat(record.root,'directory')),sourceRootProof=proofOf(await stat(multipartRoot(record),'directory')),privateRootAncestors=await captureChain(record.journal);
 const history=await readBoundText(path.join(root,id+'.jsonl'),256*1024),eventLines=history.body.split('\n').filter(Boolean).map(line=>JSON.parse(line)),historyCustody=eventLines.find(e=>e.phase==='custody-verified');
 assert(historyCustody?.fingerprint===b.event.fingerprint&&sameRevision(historyCustody.custodyProof,b.event.custodyProof)&&eventLines.some(e=>e.phase==='history-saved')&&eventLines.some(e=>e.phase==='source-cleanup-finished')&&['custody-retained','cleanup-pending'].includes(eventLines.at(-1)?.phase),'历史事件凭据变化');
 for(const role of ['custody','quarantined']){
  const data=await binding(root,id,directory,role,protectedRoots,custodyVersion),row=ledger.partLedger(root,id,role,null,null,custodyVersion);
  assert(row?.intent_digest&&row?.receipt_digest,'两件均需已确认独立移交回执');
  const {value:i,digest:ih}=await readBoundJSON(filename(root,id,role,'intent')), {value:r,digest:rh}=await readBoundJSON(filename(root,id,role,'receipt'));
  requireBoundPart(i);assert(equalChains(data.sourceAncestorChain,i.sourceAncestorChain)&&equalChains(data.targetAncestorChain,i.targetAncestorChain),'原始多件目录身份变化');
  assert(row.intent_digest===ih&&row.receipt_digest===rh&&i.id===id&&i.role===role&&i.custodyVersion===custodyVersion&&r.custodyVersion===custodyVersion&&i.source===data.source&&i.target===data.target&&i.directory===directory&&r.id===id&&r.role===role&&r.custodyVersion===custodyVersion&&r.intentDigest===ih&&r.source===i.source&&r.target===i.target&&r.historicalStatus===i.historicalStatus&&r.fingerprint===i.fingerprint,'独立意图或回执映射已变化');
  assert(![record.root,multipartRoot(record),directory,data.source].some(p=>intersectsProtected(p,[...protectedRoots,...(i.protectedRoots||[])])),'保管保护范围已变化');
  if(role==='custody')assert(i.historicalStatus==='historical-content-matches'&&i.fingerprint===data.event.fingerprint&&sameRevision(i.sourceProof,data.event.custodyProof),'独立历史保管凭据变化');
  else assert(sameIdentity(i.sourceProof,multipartOriginalProof(record))&&i.historicalStatus===(i.fingerprint===data.event.fingerprint?'historical-content-matches':'current-bytes-only'),'隔离来源历史/当前类别变化');
  await sameParents(i);await absent(i.source);const targetProof=await checkSinglePayload(r.target,r.targetProof,r.fingerprint);assert(targetProof.birthtimeNsExact===i.sourceProof.birthtimeNsExact,'多件出生身份变化');
  assert(sameIdentity(sourceRootProof,i.sourceParent)&&sameIdentity(targetProof,i.sourceProof),'多件目录或目标身份不一致');
  parts.push({role,source:i.source,target:i.target,intentDigest:ih,receiptDigest:rh,historicalStatus:i.historicalStatus,fingerprint:i.fingerprint,sourceProof:i.sourceProof,targetProof,sourceParent:i.sourceParent,targetParent:i.targetParent,sourceAncestorChain:i.sourceAncestorChain,targetAncestorChain:i.targetAncestorChain});
 }
 await require('./verified-copy').assertDirectoryChain(privateRootAncestors);
 assert(!sameIdentity(parts[0].targetProof,parts[1].targetProof)&&sameIdentity(parts[0].targetParent,parts[1].targetParent),'双件独立身份或保留目录不一致');
 if(record.staged)await absent(record.staged);assert((custodyVersion===4||!(await fs.readdir(multipartRoot(record))).length)&&JSON.stringify((await fs.readdir(record.root)).sort())===JSON.stringify(['RECOVERY.json']),'私有目录仍有额外负载，不释放预约');
 assert(sameIdentity(rootProof,await stat(record.root,'directory'))&&sameIdentity(sourceRootProof,await stat(multipartRoot(record),'directory'))&&(await inspectJournal(record)).status==='mapping-matches','原私有目录或清单变化');
 const summary={version:1,...(custodyVersion===4?{custodyVersion}:{}),id,directory,registrationDigest:registration.digest,historyDigest:history.digest,root:record.root,sourceRoot:multipartRoot(record),rootProof,sourceRootProof,privateRootAncestors:privateRootAncestors.map(({dir,st})=>({dir,devExact:st.devExact,inoExact:st.inoExact,birthtimeNsExact:st.birthtimeNsExact})),parts};
 let existingDigest=null;
 if((await statNoLinks(totalFile(root,id))).state!=='missing'){
  const prior=await readBoundJSON(totalFile(root,id));assert(JSON.stringify(prior.value.summary)===JSON.stringify(summary)&&prior.value.version===1,'总回执与当前两件凭据不符，继续保留预约');existingDigest=prior.digest;
 }
 return {summary,existingDigest,protectedRoots};
}
async function confirmTotal(root,plan,protectedRoots=[]){
 const current=await prepareTotal(root,{id:plan.summary.id,directory:plan.summary.directory,protectedRoots,custodyVersion:plan.summary.custodyVersion});
 assert(JSON.stringify(current.summary)===JSON.stringify(plan.summary)&&current.existingDigest===plan.existingDigest,'总额度预检已变化，禁止释放');
 let hash=current.existingDigest;const file=totalFile(root,current.summary.id);
 if(!hash){const body=JSON.stringify({version:1,summary:current.summary,confirmedAt:new Date().toISOString()});await durable(file,body);hash=digest(body);}
 else{const receipt=await readBoundJSON(file,true);assert(receipt.digest===hash,'总回执变化，继续保留');await syncDir(root);}
 const final=await prepareTotal(root,{id:current.summary.id,directory:current.summary.directory,protectedRoots,custodyVersion:current.summary.custodyVersion});assert(JSON.stringify(final.summary)===JSON.stringify(current.summary)&&final.existingDigest===hash,'总回执后凭据变化，禁止释放');
 ledger.releaseMultipartHandoff(root,current.summary.id,hash,current.summary.custodyVersion);
 return {id:current.summary.id,files:current.summary.parts.map(p=>p.target),capacityReleased:true,metadataOnly:true,completeCleanup:false,receipt:file};
}
module.exports={preparePart,confirmPart,preparePartResume,confirmPartResume,prepareTotal,confirmTotal};
