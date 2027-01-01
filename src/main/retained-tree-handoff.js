'use strict';
const path=require('node:path'),fs=require('./filesystem'),handoff=require('./custody-handoff');
const {readRecord,readEvents,statNoLinks}=require('./recovery-worker');
const {proofOf,UUID,absolute,validFingerprint,validParentChain,journalMatches}=require('./recovery-format');
const {sameIdentity,sameContentRevision,sameRevision,hasExactIdentity,isRecoveryArtifact}=require('./safe-install');
const {assertDirectoryChain}=require('./verified-copy'),{equalSnapshot}=require('./directory-tree');
const {intersectsProtected}=require('./sync-protection');
const assert=(condition,message)=>{if(!condition)throw Error('完整保管移交：'+message);};
const eq=(a,b)=>JSON.stringify(a)===JSON.stringify(b),digest=value=>handoff.digest(JSON.stringify(value));
const roles=['source-root','target-root'];
const supportedPlatform=()=>['linux','win32','darwin'].includes(process.platform);
const witnessPath=(root,id)=>path.join(root,id+'.retained-tree-witness.json');
const intentPath=(root,id,role)=>path.join(root,id+'.retained-tree-'+role+'-intent.json');
const receiptPath=(root,id,role)=>path.join(root,id+'.retained-tree-'+role+'-receipt.json');
const targetName=(id,role)=>'ShiNian-retained-'+role+'-'+id;
const fullProof=st=>({...proofOf(st),birthtimeNsExact:st.birthtimeNsExact,nlink:st.nlink});
const birth=st=>hasExactIdentity(st)&&typeof st.birthtimeNsExact==='string'&&/^-?\d{1,32}$/.test(st.birthtimeNsExact)&&st.birthtimeNsExact!=='0';
const identity=(a,b)=>birth(a)&&birth(b)&&sameIdentity(a,b)&&a.birthtimeNsExact===b.birthtimeNsExact;
const revision=(a,b,renamed=false)=>identity(a,b)&&a.nlink===b.nlink&&(renamed?sameContentRevision(a,b):sameRevision(a,b));
const rootFor=(record,role)=>role==='source-root'?record.sourceRoot:record.root;
function supported(record){return record.custodyVersion===undefined&&!!record.sourceRoot&&(record.operation==='verified-move'&&record.sourceProof.kind==='directory'||record.operation==='overwrite'&&record.action==='move')&&!isRecoveryArtifact(record.source)&&!isRecoveryArtifact(record.target);}
function protect(files,roots=[]){assert(!files.some(file=>intersectsProtected(file,[...roots,...require('./cloud-files').syncRoots()])),'同步保护位置禁止移交');}
function selectedDirectory(registry,record,directory,roots){
 assert(absolute(directory)&&!isRecoveryArtifact(directory)&&![registry,record.source,record.target,record.sourceRoot,record.root].some(file=>handoff.within(file,directory)||handoff.within(directory,file)),'请选择与原事务及登记独立的保留目录');
 protect([registry,record.source,record.target,record.sourceRoot,record.root,directory],roots);
}
async function readJSON(file){const r=await handoff.readBoundText(file,2*1024*1024);return {...r,value:JSON.parse(r.body)};}
async function checked(file,expected,kind){
 const seen=await statNoLinks(file);
 assert(seen.state==='present'&&birth(seen.stat)&&!seen.stat.isSymbolicLink()&&(!kind||seen.stat[kind==='directory'?'isDirectory':'isFile']())&&(!expected||identity(expected,seen.stat)),'原对象身份或路径变化：'+file);
 return seen.stat;
}
function snapshotDigest(tree){return digest(tree.map((entry,i)=>i?entry:Object.fromEntries(Object.entries(entry).filter(([key])=>!['ctimeMs','ctimeNsExact'].includes(key)))));}
async function assertResident(file,directory){
 if(process.platform!=='win32')return;
 const cloud=require('./cloud-files'),attrs=await cloud.readAttributes([file],{recursiveDirectories:directory,timeoutMs:20000});
 assert(attrs.length===1&&!cloud.isStrictUnknown(attrs[0])&&!cloud.isOnlineOnly(attrs[0]),'Windows保管对象/子项驻留、重解析或离线状态未知，拒绝读取或移交');
}
async function treeWitness(file,expected=null,renamed=false){
 await assertResident(file,true);
 const before=await checked(file,expected?.proof,'directory');
 if(expected)assert(revision(expected.proof,before,renamed),'原保管目录修订变化：'+file);
 const first=await fs.treeSnapshot(file);await assertResident(file,true);const fingerprint=await fs.fingerprint(file),last=await fs.treeSnapshot(file);await assertResident(file,true);
 assert(equalSnapshot(first,last)&&revision(before,await checked(file,before,'directory')),'完整目录读取期间变化');
 const observation={proof:fullProof(before),treeDigest:snapshotDigest(first),fingerprint};
 if(expected)assert(expected.treeDigest===observation.treeDigest&&expected.fingerprint===fingerprint,'完整目录内容或子项身份变化：'+file);
 return observation;
}
async function payload(file,proof,fingerprint){
 const before=await checked(file,proof);
 assert((before.isFile()||before.isDirectory())&&sameContentRevision(before,proof)&&validFingerprint(fingerprint),'历史对象凭据缺失');
 const directory=before.isDirectory(),tree=directory?await treeWitness(file):null;if(!directory)await assertResident(file,false);
 const actual=tree?tree.fingerprint:await fs.fingerprint(file);if(!directory)await assertResident(file,false);
 assert(actual===fingerprint&&revision(before,await checked(file,before)),'历史内容或对象修订变化：'+file);
 return fullProof(before);
}
async function rawBinding(root,id){
 const record=await readRecord(root,id),events=await readEvents(root,id);
 assert(supportedPlatform()&&supported(record),'仅支持已登记且具备原身份的目录/覆盖移动');
 const phases=record.operation==='overwrite'?['stage-verified','old-target-staged','target-installed','source-cleanup-started','source-cleanup-finished','history-saved','cleanup-pending']:['stage-verified','target-installed','source-cleanup-started','source-cleanup-finished','history-saved','cleanup-pending'];
 assert(events.valid&&eq(events.events.map(e=>e.phase),phases),'原事务没有唯一完整的已保存历史和保留事件');
 const newFingerprint=events.events[0].fingerprint,oldFingerprint=events.events.find(e=>e.phase==='old-target-staged')?.fingerprint||null;
 assert(validFingerprint(newFingerprint)&&events.events.filter(e=>['target-installed','source-cleanup-finished'].includes(e.phase)).every(e=>e.fingerprint===newFingerprint)&&(!oldFingerprint||validFingerprint(oldFingerprint))&&(record.operation!=='overwrite'||validFingerprint(oldFingerprint)),'原保留事件摘要不一致');
 const registration=await handoff.readBoundText(path.join(root,id+'.json'),2*1024*1024),history=await handoff.readBoundText(path.join(root,id+'.jsonl'),256*1024);
 assert(eq(JSON.parse(registration.body),record),'原登记读取期间变化');
 const actualEvents=await readEvents(root,id);assert(eq(actualEvents,events)&&history.digest===(await handoff.readBoundText(path.join(root,id+'.jsonl'),256*1024)).digest,'原历史读取期间变化');
 return {record,events,newFingerprint,oldFingerprint,registrationDigest:registration.digest,historyDigest:history.digest};
}
async function durableMarker(file,body,chain){
 if(process.platform==='win32'){
  await require('./windows-retained-io').writeMarker(file,body,chain);
  assert((await handoff.readBoundText(file,2*1024*1024)).digest===handoff.digest(body),'Windows写穿凭据读回不一致');
 }else await handoff.durable(file,body);
}
async function immutableJournal(file,record,expected=null){
 const read=await readJSON(file);
 assert(journalMatches(record,read.value)&&(!expected||read.digest===expected),'本地清单与中央登记不一致');
 return read.digest;
}
async function persistRetainedWitness(root,item,data,protectedRoots=[]){
 if(!supportedPlatform()||isRecoveryArtifact(item.source)||isRecoveryArtifact(item.target))return false;
 const id=data.id,b=await rawBinding(root,id),r=b.record;
 assert(item.source===r.source&&item.target===r.target&&data.root===r.root&&data.sourceRoot===r.sourceRoot&&data.quarantined===r.quarantined&&item.undoFingerprint===b.newFingerprint,'历史中的原路径或摘要不一致');
 assert(validParentChain(r.source,data.sourceParents)&&validParentChain(r.target,data.targetParents),'缺少原始双完整父链');
 await assertDirectoryChain(data.sourceParents);await assertDirectoryChain(data.targetParents);protect([root,r.source,r.target,r.root,r.sourceRoot],protectedRoots);
 await handoff.absent(witnessPath(root,id));await handoff.absent(r.source);
 await checked(r.root,data.rootProof,'directory');await checked(r.sourceRoot,data.sourceRootProof,'directory');await checked(r.journal,data.journalProof,'file');
 const localDigest=await immutableJournal(r.journal,r);
 const quarantined=await payload(r.quarantined,data.quarantinedProof,b.newFingerprint),target=await payload(r.target,data.targetProof,b.newFingerprint);
 assert(identity(quarantined,r.sourceProof)&&!sameIdentity(quarantined,target),'来源原件不具备历史身份或不是独立对象');
 assert(eq((await fs.readdir(r.sourceRoot)).sort(),['original']),'来源隔离位置存在未知负载');
 let sharedStage=false;
 if(r.operation==='overwrite'){
  assert(data.previous===r.previous&&data.oldFingerprint===b.oldFingerprint&&data.newFingerprint===b.newFingerprint,'覆盖旧目标映射或摘要不一致');
  const previous=await payload(r.previous,data.previousProof,b.oldFingerprint);
  assert(identity(previous,r.previousProof)&&!sameIdentity(previous,target)&&!sameIdentity(previous,quarantined),'旧目标历史身份不可靠');
  await checked(path.dirname(r.previous),data.previousDirProof,'directory');
  assert(eq(await fs.readdir(path.dirname(r.previous)),[path.basename(r.previous)]),'旧目标隔离含额外负载');
  if(data.stagedProof){const staged=await payload(r.staged,data.stagedProof,b.newFingerprint);assert(sameIdentity(staged,target)&&staged.nlink>=2,'覆盖新件共享链接身份变化');sharedStage=true;}
  else await handoff.absent(r.staged);
  if(r.rollbackNew)await handoff.absent(r.rollbackNew);
  assert(eq((await fs.readdir(r.root)).sort(),['RECOVERY.json',...(sharedStage?['incoming']:[]),'previous'].sort()),'覆盖暂存布局变化');
 }else{assert(data.originalFingerprint===b.newFingerprint,'目录历史摘要变化');await handoff.absent(r.staged);assert(eq(await fs.readdir(r.root),['RECOVERY.json']),'目录暂存布局变化');}
 const roots={};
 for(const role of roles)roots[role]={source:rootFor(r,role),...await treeWitness(rootFor(r,role))};
 const result={version:1,id,operation:r.operation,registrationDigest:b.registrationDigest,historyDigest:b.historyDigest,localDigest,source:r.source,target:r.target,targetProof:target,newFingerprint:b.newFingerprint,oldFingerprint:b.oldFingerprint,sourceParents:data.sourceParents,targetParents:data.targetParents,registryChain:await handoff.captureChain(witnessPath(root,id)),roots,sharedStage};
 for(const role of roles)await treeWitness(roots[role].source,roots[role]);
 await payload(r.target,target,b.newFingerprint);await handoff.absent(r.source);
 await assertDirectoryChain(result.sourceParents);await assertDirectoryChain(result.targetParents);
 await durableMarker(witnessPath(root,id),JSON.stringify(result),result.registryChain);return true;
}
async function exists(file){return (await statNoLinks(file)).state!=='missing';}
async function hasWitness(root,id){return UUID.test(id)&&await exists(witnessPath(root,id));}
async function hasRelocation(root,id){return UUID.test(id)&&(await Promise.all(roles.flatMap(role=>[exists(intentPath(root,id,role)),exists(receiptPath(root,id,role))]))).some(Boolean);}
async function hasEvidence(root,id){return await hasWitness(root,id)||await hasRelocation(root,id);}
async function binding(root,id,protectedRoots=[]){
 assert(UUID.test(id),'登记编号无效');
 const w=await readJSON(witnessPath(root,id)),value=w.value,b=await rawBinding(root,id),r=b.record;
 assert(value.version===1&&value.id===id&&value.operation===r.operation&&value.source===r.source&&value.target===r.target&&value.registrationDigest===b.registrationDigest&&value.historyDigest===b.historyDigest&&value.newFingerprint===b.newFingerprint&&value.oldFingerprint===b.oldFingerprint&&validFingerprint(value.localDigest),'原登记、历史或见证变化');
 assert(validParentChain(r.source,value.sourceParents)&&validParentChain(r.target,value.targetParents)&&validParentChain(witnessPath(root,id),value.registryChain),'原始完整父链缺失');
 assert(roles.every(role=>value.roots?.[role]?.source===rootFor(r,role)&&birth(value.roots[role].proof)&&validFingerprint(value.roots[role].treeDigest)&&validFingerprint(value.roots[role].fingerprint)),'完整保管见证无效');
 await assertDirectoryChain(value.sourceParents);await assertDirectoryChain(value.targetParents);await assertDirectoryChain(value.registryChain);
 protect([root,r.source,r.target,r.root,r.sourceRoot],protectedRoots);await handoff.absent(r.source);await payload(r.target,value.targetProof,b.newFingerprint);
 return {...b,witness:value,witnessDigest:w.digest};
}
async function verifyIntent(root,b,role,roots,receiptOnly=false){
 const id=b.record.id,intent=await readJSON(intentPath(root,id,role)),p=intent.value,expected=b.witness.roots[role];
 assert(p.version===1&&p.id===id&&p.role===role&&p.witnessDigest===b.witnessDigest&&p.source===expected.source&&p.target===path.join(p.directory,targetName(id,role))&&eq(p.rootProof,expected.proof)&&p.fingerprint===expected.fingerprint&&p.treeDigest===expected.treeDigest&&(!p.registryChain||handoff.equalChains(p.registryChain,b.witness.registryChain)),'原移交意图与见证不一致');
 selectedDirectory(root,b.record,p.directory,roots);
 assert(validParentChain(p.source,p.sourceAncestorChain)&&validParentChain(p.target,p.targetAncestorChain)&&identity(p.sourceAncestorChain.at(-1).st,p.sourceParent)&&identity(p.targetAncestorChain.at(-1).st,p.targetParent)&&p.sourceParent.devExact===p.targetParent.devExact&&p.rootProof.devExact===p.sourceParent.devExact,'原移交双父链或同卷身份无效');
 await handoff.sameParents(p);
 const [src,dst]=await Promise.all([statNoLinks(p.source),statNoLinks(p.target)]),receiptState=await statNoLinks(receiptPath(root,id,role));
 if(src.state==='present'&&dst.state==='missing'&&receiptState.state==='missing'&&!receiptOnly){await treeWitness(p.source,expected);return {state:'source-retained',source:p.source,target:p.target,intent,p};}
 assert(src.state==='missing'&&dst.state==='present','原路径或保留目标状态冲突');
 const current=await treeWitness(p.target,expected,true);
 if(receiptState.state==='missing')return {state:'moved-awaiting-receipt',source:p.source,target:p.target,intent,p,current};
 const receipt=await readJSON(receiptPath(root,id,role)),v=receipt.value;
 assert(v.version===1&&v.id===id&&v.role===role&&v.intentDigest===intent.digest&&v.witnessDigest===b.witnessDigest&&v.source===p.source&&v.target===p.target&&v.fingerprint===expected.fingerprint&&v.treeDigest===expected.treeDigest&&v.noDelete===true&&revision(v.targetProof,current.proof),'移交回执或保留对象变化');
 return {state:'relocated',source:p.source,target:p.target,intent,p,current,receipt};
}
async function states(root,b,roots=[]){
 const results={};
 for(const role of roles){
  const expected=b.witness.roots[role],id=b.record.id;
  if(await exists(intentPath(root,id,role))||await exists(receiptPath(root,id,role)))results[role]=await verifyIntent(root,b,role,roots);
  else{await treeWitness(expected.source,expected);results[role]={state:'available',source:expected.source};}
 }
 if(results['source-root'].target&&results['target-root'].target)assert(!handoff.within(results['source-root'].target,results['target-root'].target)&&!handoff.within(results['target-root'].target,results['source-root'].target),'两处保留目录不能互相包含');
 const local=results['target-root'],folder=local.state==='relocated'||local.state==='moved-awaiting-receipt'?local.target:local.source;
 await immutableJournal(path.join(folder,'RECOVERY.json'),b.record,b.witness.localDigest);
 return results;
}
const publicState=s=>({state:s.state,source:s.source,...(s.target?{target:s.target}:{})});
async function inspect(root,id,protectedRoots=[]){
 if(!await hasEvidence(root,id))return null;
 try{
  const b=await binding(root,id,protectedRoots),s=await states(root,b,protectedRoots);
  return {state:roles.every(role=>s[role].state==='relocated')?'relocated':'retained',parts:roles.map(role=>({role,...publicState(s[role])})),sharedStage:b.witness.sharedStage,readOnly:true,noDelete:true,capacityReleased:false,completeCleanup:false};
 }catch(error){return {state:'blocked',reason:error.message,readOnly:true,noDelete:true,capacityReleased:false,completeCleanup:false};}
}
async function prepare(root,{id,role,directory,protectedRoots=[]}){
 assert(roles.includes(role),'无效保管角色');
 const b=await binding(root,id,protectedRoots),s=await states(root,b,protectedRoots);
 assert(s[role].state==='available','已有原移交登记，禁止重新移动');
 if(role==='target-root')assert(s['source-root'].state==='relocated','先核验并移交来源原件');
 const expected=b.witness.roots[role],source=expected.source,target=path.join(directory,targetName(id,role));
 selectedDirectory(root,b.record,directory,protectedRoots);
 const other=s[role==='source-root'?'target-root':'source-root'];
 if(other.target)assert(!handoff.within(other.target,directory)&&!handoff.within(other.target,target)&&!handoff.within(target,other.target),'不能将另一处保管目录嵌入已移交原件');
 await handoff.absent(target);
 const sourceAncestorChain=await handoff.captureChain(source),targetAncestorChain=await handoff.captureChain(target),sourceParent=sourceAncestorChain.at(-1).st,targetParent=targetAncestorChain.at(-1).st;
 assert(sourceParent.devExact===targetParent.devExact&&expected.proof.devExact===sourceParent.devExact,'请选择与本件相同来源卷的目录');
 const result={version:1,id,role,witnessDigest:b.witnessDigest,registryChain:b.witness.registryChain,source,target,directory,sourceAncestorChain,targetAncestorChain,sourceParent,targetParent,rootProof:expected.proof,fingerprint:expected.fingerprint,treeDigest:expected.treeDigest,sharedStage:role==='target-root'&&b.witness.sharedStage,protectedRoots:[...protectedRoots]};
 await handoff.sameParents(result);await treeWitness(source,expected);
 if(process.platform==='win32')await require('./windows-retained-io').previewDirectory(result);
 return result;
}
async function writeReceipt(root,b,role,roots=[]){
 const s=await verifyIntent(root,b,role,roots,true);
 assert(s.state==='moved-awaiting-receipt','仅补记已移动未确认的回执，不重放');
 if(process.platform==='win32')await require('./windows-retained-io').verifyDirectory(s.target,s.current.proof,s.p.targetAncestorChain);
 else {await handoff.syncDir(path.dirname(s.source));await handoff.syncDir(s.p.directory);}
 const body={version:1,id:b.record.id,role,intentDigest:s.intent.digest,witnessDigest:b.witnessDigest,source:s.source,target:s.target,targetProof:s.current.proof,fingerprint:s.p.fingerprint,treeDigest:s.p.treeDigest,noDelete:true};
 await durableMarker(receiptPath(root,b.record.id,role),JSON.stringify(body),b.witness.registryChain);
 const current=await binding(root,b.record.id,roots),after=await states(root,current,roots);assert(after[role].state==='relocated','保留回执尚未核验');
 return {id:b.record.id,role,file:s.target,noDelete:true,capacityReleased:false,completeCleanup:false,allRootsRetained:roles.every(r=>after[r].state==='relocated')};
}
function samePlan(a,b){return ['id','role','witnessDigest','source','target','directory','fingerprint','treeDigest','sharedStage'].every(k=>a[k]===b[k])&&eq(a.rootProof,b.rootProof)&&handoff.equalChains(a.sourceAncestorChain,b.sourceAncestorChain)&&handoff.equalChains(a.targetAncestorChain,b.targetAncestorChain)&&(!a.registryChain||!b.registryChain||handoff.equalChains(a.registryChain,b.registryChain));}
async function confirm(root,plan,protectedRoots=[]){
 const roots=[...plan.protectedRoots,...protectedRoots],next=await prepare(root,{id:plan.id,role:plan.role,directory:plan.directory,protectedRoots:roots});
 assert(samePlan(plan,next),'移交预检变化');
 await durableMarker(intentPath(root,plan.id,plan.role),JSON.stringify(plan),next.registryChain);
 const b=await binding(root,plan.id,roots),current=await states(root,b,roots);assert(current[plan.role].state==='source-retained','原位置不明确，禁止重放');
 await handoff.sameParents(plan);await handoff.absent(plan.target);await treeWitness(plan.source,b.witness.roots[plan.role]);
 await handoff.moveBoundDirectory({...plan,sourceProof:plan.rootProof});
 const after=await binding(root,plan.id,roots);return writeReceipt(root,after,plan.role,roots);
}
async function prepareResume(root,{id,role,directory,protectedRoots=[]}){
 assert(roles.includes(role),'无效保管角色');const b=await binding(root,id,protectedRoots),s=await states(root,b,protectedRoots),part=s[role];
 assert(part.state==='moved-awaiting-receipt'&&part.p.directory===directory,'请选择原保留目录，仅补记回执');
 return {...part.p,intentDigest:part.intent.digest,historicalStatus:'historical-content-matches',protectedRoots:[...protectedRoots],noMove:true};
}
async function confirmResume(root,plan,protectedRoots=[]){
 const roots=[...plan.protectedRoots,...protectedRoots],next=await prepareResume(root,{id:plan.id,role:plan.role,directory:plan.directory,protectedRoots:roots});
 assert(samePlan(plan,next)&&plan.intentDigest===next.intentDigest,'补记回执预检变化');
 const b=await binding(root,plan.id,roots);return writeReceipt(root,b,plan.role,roots);
}
module.exports={fullProof,persistRetainedWitness,hasWitness,hasRelocation,hasEvidence,inspect,prepare,confirm,prepareResume,confirmResume};
