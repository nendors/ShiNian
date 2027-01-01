'use strict';
const path=require('node:path'),native=require('node:fs/promises'),{execFile}=require('node:child_process'),{promisify}=require('node:util'),{createHash}=require('node:crypto');
const {statNoLinks,readRecord,readEvents,inspectJournal}=require('./recovery-worker');
const {proofOf,absolute,validParentChain}=require('./recovery-format'),{sameIdentity,sameRevision,sameContentRevision,hasExactIdentity,isRecoveryArtifact}=require('./safe-install');
const {intersectsProtected}=require('./sync-protection'),{fingerprint}=require('./filesystem');
const supportedSingle=()=>['linux','darwin','win32'].includes(process.platform);
const assert=(test,message)=>{if(!test)throw Error(message);};
const within=(root,file)=>{const r=path.relative(root,file);return !r||(!path.isAbsolute(r)&&r!=='..'&&!r.startsWith('..'+path.sep));};
const digest=body=>createHash('sha256').update(body).digest('hex');
const intentFile=(root,id)=>path.join(root,id+'.handoff-intent.json');
const receiptFile=(root,id)=>path.join(root,id+'.handoff-receipt.json');
async function stat(file,kind){const seen=await statNoLinks(file);assert(seen.state==='present'&&hasExactIdentity(seen.stat)&&seen.stat[kind==='file'?'isFile':'isDirectory']()&&(kind!=='file'||seen.stat.nlink===1),'文件或目录不具备独立精确身份：'+file);return seen.stat;}
async function absent(file){assert((await statNoLinks(file)).state==='missing','目标或既有移交记录已存在/状态未知：'+file);}
async function syncDir(dir){const h=await native.open(dir,'r');try{await h.sync();}finally{await h.close();}}
async function durable(file,body,markerChain){
 if(process.platform==='win32'){
  assert(validParentChain(file,markerChain),'Windows保管标记缺少原完整目录链');await require('./verified-copy').assertDirectoryChain(markerChain);
  await require('./windows-retained-io').writeMarker(file,body,markerChain);
  assert((await readBoundText(file)).digest===digest(body),'Windows写穿标记读回不一致');await require('./verified-copy').assertDirectoryChain(markerChain);return;
 }
 const h=await native.open(file,'wx',0o600);try{await h.writeFile(body);await h.sync();}finally{await h.close();}await syncDir(path.dirname(file));
}
async function assertResident(file){
 if(process.platform!=='win32')return;
 const cloud=require('./cloud-files'),attributes=await cloud.readAttributes([file],{recursiveDirectories:false,timeoutMs:5000});
 assert(attributes.length===1&&!cloud.isStrictUnknown(attributes[0])&&!cloud.isOnlineOnly(attributes[0]),'Windows独立保管驻留或重解析状态不明，保留容量');
}
async function checkPayload(file,proof,hash,renamed=false){await assertResident(file);const s=await stat(file,'file');assert((renamed?sameContentRevision(proof,s):sameRevision(proof,s))&&await fingerprint(file)===hash,'保管内容或身份已变化，停止移交');await assertResident(file);assert(sameRevision(s,await stat(file,'file')),'保管读取期间修订变化，停止移交');return proofOf(s);}
const encodeChain=chain=>chain.map(({dir,st})=>({dir,st:{...proofOf(st),birthtimeNsExact:st.birthtimeNsExact}}));
const equalChains=(a,b)=>Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every(({dir,st},i)=>dir===b[i].dir&&sameIdentity(st,b[i].st)&&st.birthtimeNsExact===b[i].st.birthtimeNsExact);
async function captureChain(file){const chain=encodeChain(await require('./verified-copy').checkedParent(file));assert(validParentChain(file,chain),'原始移交完整目录身份无法核验');return chain;}
async function checkSinglePayload(file,proof,hash,renamed=false){
 const seen=await checkPayload(file,proof,hash,renamed),current=await stat(file,'file');
 assert(sameRevision(seen,current)&&typeof current.birthtimeNsExact==='string'&&current.birthtimeNsExact!=='0'&&(!proof.birthtimeNsExact||proof.birthtimeNsExact===current.birthtimeNsExact),'独立保管对象出生身份变化');
 return {...seen,birthtimeNsExact:current.birthtimeNsExact};
}
async function originalCustodyParents(record){
 const chain=record.workflowBinding?.sourceParents||record.renameBinding?.parents;
 if(process.platform==='win32')assert(chain&&validParentChain(record.source,chain),'Windows原始保管缺历史祖先，保留容量');
 if(chain)await require('./verified-copy').assertDirectoryChain(chain);
}
async function readBinding(root,id){const record=await readRecord(root,id),events=await readEvents(root,id);assert(record.operation==='native-move'&&record.custodyVersion===2,'本候选只支持同卷原生单件独立保管移交');assert(events.valid&&events.phase==='custody-retained','原事务尚未完成保管核验，禁止移交');assert((await inspectJournal(record)).status==='mapping-matches','原保管清单未核验');const event=events.events.find(e=>e.phase==='custody-verified');assert(event?.custodyProof&&event.fingerprint,'缺少持久独立保管证据');await originalCustodyParents(record);return {record,event};}
async function prepareHandoff(root,{id,directory,protectedRoots=[]}){
 assert(supportedSingle(),'当前平台不支持实际同源卷原子移交');protectedRoots=[...new Set([...protectedRoots,...require('./cloud-files').syncRoots()])];
 assert(absolute(directory)&&!isRecoveryArtifact(directory)&&!within(root,directory)&&!within(directory,root),'请选择独立非登记保留目录');
 const {record,event}=await readBinding(root,id),source=record.custody;
 require('./move-custody-capacity').checkHandoffAdmission(root,id,record);
 assert(![record.root,record.source,record.target].some(p=>within(p,directory)||within(directory,p)),'保留目录不能与原事务路径重叠');
 assert(![record.root,directory,source].some(p=>intersectsProtected(p,protectedRoots)),'同步保护目录不执行移交');
 const target=path.join(directory,'ShiNian-retained-'+id),sourceAncestorChain=await captureChain(source),targetAncestorChain=await captureChain(target),sourceParent=sourceAncestorChain.at(-1).st,targetParent=targetAncestorChain.at(-1).st;
 assert(sourceParent.devExact===targetParent.devExact&&sourceParent.devExact===event.custodyProof.devExact,'请选择同源卷保留目录');
 await absent(target);await absent(intentFile(root,id));await absent(receiptFile(root,id));
 const sourceProof=await checkSinglePayload(source,event.custodyProof,event.fingerprint);
 const markerChain=process.platform==='win32'?await captureChain(intentFile(root,id)):null;
 const plan={version:1,id,directory,source,target,sourceParent,targetParent,sourceAncestorChain,targetAncestorChain,sourceProof,fingerprint:event.fingerprint,protectedRoots,...(markerChain?{markerChain}:{})};await sameParents(plan);await originalCustodyParents(record);return plan;
}
async function verifyPlan(root,plan,roots){
 const next=await prepareHandoff(root,{id:plan.id,directory:plan.directory,protectedRoots:roots});
 assert(next.source===plan.source&&next.target===plan.target&&next.fingerprint===plan.fingerprint&&sameIdentity(next.sourceParent,plan.sourceParent)&&sameIdentity(next.targetParent,plan.targetParent)&&sameRevision(next.sourceProof,plan.sourceProof)&&next.sourceProof.birthtimeNsExact===plan.sourceProof.birthtimeNsExact&&equalChains(next.sourceAncestorChain,plan.sourceAncestorChain)&&equalChains(next.targetAncestorChain,plan.targetAncestorChain)&&(process.platform!=='win32'||equalChains(next.markerChain,plan.markerChain)),'移交原始目录身份或预检已失效，请重新选择');
}
async function sameParents(plan){assert(sameIdentity(plan.sourceParent,await stat(path.dirname(plan.source),'directory'))&&sameIdentity(plan.targetParent,await stat(plan.directory,'directory')),'移交目录身份已变化，保留登记');if(plan.sourceAncestorChain||plan.targetAncestorChain){assert(validParentChain(plan.source,plan.sourceAncestorChain)&&validParentChain(plan.target,plan.targetAncestorChain),'移交完整原目录身份凭据缺失');await require('./verified-copy').assertDirectoryChain(plan.sourceAncestorChain);await require('./verified-copy').assertDirectoryChain(plan.targetAncestorChain);}if(process.platform==='win32'&&plan.markerChain)await require('./verified-copy').assertDirectoryChain(plan.markerChain);}
async function renameBound(plan,directory=false){
 const helper=path.join(__dirname,'platform',process.platform==='darwin'?'macos':'linux','handoff-rename');
 await stat(helper,'file');
 const encode=chain=>chain.flatMap(({dir,st},i)=>[i?path.basename(dir):'/',st.devExact,st.inoExact]);
 const both=plan.sourceAncestorChain||plan.targetAncestorChain;
 if(both&&(!Array.isArray(plan.sourceAncestorChain)||!Array.isArray(plan.targetAncestorChain)||!plan.sourceAncestorChain.length||!plan.targetAncestorChain.length||plan.ancestorChain))throw Error('原生移动双目录凭据缺失');
 if(directory&&(!both||plan.sourceProof?.kind!=='directory'))throw Error('生成目录移交须绑定完整双祖先与目录对象');
 const binding=both?[directory?'--directory-both':'--both',...encode(plan.sourceAncestorChain),'--target',...encode(plan.targetAncestorChain)]:plan.ancestorChain?encode(plan.ancestorChain):[];
 await promisify(execFile)(helper,[path.dirname(plan.source),path.basename(plan.source),plan.sourceParent.devExact,plan.sourceParent.inoExact,plan.directory,path.basename(plan.target),plan.targetParent.devExact,plan.targetParent.inoExact,plan.sourceProof.devExact,plan.sourceProof.inoExact,...binding],{timeout:15000,maxBuffer:4096});
}
const moveBound=plan=>process.platform==='win32'?require('./windows-retained-io').moveFile(plan):renameBound(plan);
const moveBoundDirectory=plan=>process.platform==='win32'?require('./windows-retained-io').moveDirectory(plan):renameBound(plan,true);
async function confirmHandoff(root,plan,protectedRoots=[]){
 await verifyPlan(root,plan,protectedRoots);
 const body=JSON.stringify(plan),intent=intentFile(root,plan.id),receipt=receiptFile(root,plan.id);
 await durable(intent,body,plan.markerChain);
 require('./move-custody-capacity').bindHandoffIntent(root,plan.id,digest(body));
 await sameParents(plan);await checkSinglePayload(plan.source,plan.sourceProof,plan.fingerprint);await absent(plan.target);await sameParents(plan);
 await moveBound(plan);
 await sameParents(plan);await absent(plan.source);const targetProof=await checkSinglePayload(plan.target,plan.sourceProof,plan.fingerprint,true);
 const receiptBody=JSON.stringify({version:1,id:plan.id,intentDigest:digest(body),source:plan.source,target:plan.target,sourceParent:plan.sourceParent,targetParent:plan.targetParent,targetProof,fingerprint:plan.fingerprint,transferredAt:new Date().toISOString()});
 await durable(receipt,receiptBody,plan.markerChain);
 await sameParents(plan);await absent(plan.source);await checkSinglePayload(plan.target,targetProof,plan.fingerprint);assert((await readBoundJSON(receipt)).digest===digest(receiptBody),'移交回执核验期间变化');
 if(process.platform==='win32')await require('./verified-copy').assertDirectoryChain(plan.markerChain);
 require('./move-custody-capacity').releaseHandoff(root,plan.id,digest(receiptBody));
 return {id:plan.id,file:plan.target,capacityReleased:true,publicSourceUntouched:true,publicTargetUntouched:true,completeCleanup:false,receipt};
}
async function readBoundText(file,max=64*1024,sync=false){
 await assertResident(file);const before=await stat(file,'file');assert(before.size<=max,'移交凭据超过上限');
 const h=await native.open(file,process.platform==='win32'&&sync?'r+':require('node:fs').constants.O_RDONLY|require('node:fs').constants.O_NOFOLLOW);
 try{const exact=require('./exact-stat').handleStatExact;assert(sameRevision(before,await exact(h)),'移交凭据身份变化');
  const buffer=Buffer.alloc(before.size+1),{bytesRead}=await h.read(buffer,0,buffer.length,0);
  if(sync)await h.sync();
  await assertResident(file);assert(bytesRead===before.size&&sameRevision(before,await exact(h))&&sameRevision(before,await stat(file,'file')),'移交凭据读取期间变化');const body=buffer.subarray(0,bytesRead).toString('utf8');return {body,digest:digest(body)};
 }finally{await h.close();}
}
async function readBoundJSON(file,sync=false){const r=await readBoundText(file,64*1024,sync);return {...r,value:JSON.parse(r.body)};}
async function prepareHandoffResume(root,{id,directory,protectedRoots=[]}){
 assert(supportedSingle(),'当前平台不支持同卷单件续办');protectedRoots=[...new Set([...protectedRoots,...require('./cloud-files').syncRoots()])];
 assert(absolute(directory)&&!isRecoveryArtifact(directory)&&!within(root,directory)&&!within(directory,root),'请选择原独立保留目录');
 const {record,event}=await readBinding(root,id),capacity=require('./move-custody-capacity');capacity.checkHandoffAdmission(root,id,record);
 const intent=await readBoundJSON(intentFile(root,id)),i=intent.value;
 capacity.checkHandoffIntent(root,id,intent.digest);
 if(process.platform==='win32'){assert(validParentChain(intentFile(root,id),i.markerChain),'Windows原移交意图缺标记目录链');await require('./verified-copy').assertDirectoryChain(i.markerChain);}
 assert(validParentChain(i.source,i.sourceAncestorChain)&&validParentChain(i.target,i.targetAncestorChain),'旧移交意图缺原双目录链，保留容量并人工核验');
 assert(i.version===1&&i.id===id&&i.source===record.custody&&i.directory===directory&&i.target===path.join(directory,'ShiNian-retained-'+id)&&i.fingerprint===event.fingerprint&&sameRevision(i.sourceProof,event.custodyProof),'原移交意图与历史内容不匹配');
 assert(![record.root,record.source,record.target].some(p=>within(p,directory)||within(directory,p)),'保留目录不能与原事务路径重叠');
 assert(![record.root,directory,i.source].some(p=>intersectsProtected(p,[...(i.protectedRoots||[]),...protectedRoots])),'同步保护目录不执行续办');
 await sameParents(i);await absent(i.source);
 const targetProof=await checkSinglePayload(i.target,i.sourceProof,i.fingerprint,true);
 let receiptDigest=null;
 const observed=await statNoLinks(receiptFile(root,id));
 if(observed.state!=='missing'){
  const receipt=await readBoundJSON(receiptFile(root,id)),r=receipt.value;
  assert(r.version===1&&r.id===id&&r.intentDigest===intent.digest&&r.source===i.source&&r.target===i.target&&r.fingerprint===i.fingerprint&&sameRevision(r.targetProof,targetProof)&&sameIdentity(r.sourceParent,i.sourceParent)&&sameIdentity(r.targetParent,i.targetParent),'现有回执损坏或内容变化，保持待核验');
  receiptDigest=receipt.digest;
 }
 return {version:1,id,directory,source:i.source,target:i.target,sourceParent:i.sourceParent,targetParent:i.targetParent,sourceAncestorChain:i.sourceAncestorChain,targetAncestorChain:i.targetAncestorChain,sourceProof:i.sourceProof,targetProof,fingerprint:i.fingerprint,intentDigest:intent.digest,receiptDigest,protectedRoots,...(i.markerChain?{markerChain:i.markerChain}:{})};
}
async function confirmHandoffResume(root,plan,protectedRoots=[]){
 const current=await prepareHandoffResume(root,{id:plan.id,directory:plan.directory,protectedRoots});
 assert(current.intentDigest===plan.intentDigest&&current.receiptDigest===plan.receiptDigest&&sameRevision(current.targetProof,plan.targetProof)&&current.target===plan.target,'续办预检已变化，请重新核验');
 await sameParents(current);await absent(current.source);const verified=await checkSinglePayload(current.target,current.targetProof,current.fingerprint);
 if(process.platform!=='win32'){await syncDir(path.dirname(current.source));await syncDir(current.directory);}else await require('./verified-copy').assertDirectoryChain(current.markerChain);
 let receiptDigest=current.receiptDigest;
 if(!receiptDigest){
  const body=JSON.stringify({version:1,id:current.id,intentDigest:current.intentDigest,source:current.source,target:current.target,sourceParent:current.sourceParent,targetParent:current.targetParent,targetProof:verified,fingerprint:current.fingerprint,transferredAt:new Date().toISOString()});
  await durable(receiptFile(root,current.id),body,current.markerChain);receiptDigest=digest(body);
 }else{const receipt=await readBoundJSON(receiptFile(root,current.id),true);assert(receipt.digest===receiptDigest,'已有回执在续办时变化，保留预约');if(process.platform!=='win32')await syncDir(root);}
 await sameParents(current);await absent(current.source);await checkSinglePayload(current.target,verified,current.fingerprint);assert((await readBoundJSON(receiptFile(root,current.id))).digest===receiptDigest,'移交回执核验期间变化');
 if(process.platform==='win32')await require('./verified-copy').assertDirectoryChain(current.markerChain);
 require('./move-custody-capacity').releaseHandoff(root,current.id,receiptDigest);
 return {id:current.id,file:current.target,capacityReleased:true,metadataOnly:true,completeCleanup:false,receipt:receiptFile(root,current.id)};
}
module.exports={assertResident,prepareHandoff,confirmHandoff,prepareHandoffResume,confirmHandoffResume,stat,absent,syncDir,durable,checkPayload,checkSinglePayload,captureChain,equalChains,sameParents,readBoundJSON,readBoundText,moveBound,moveBoundDirectory,within,digest};
