'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {processPathsNow}=require('../../src/main/pipeline'),{DateNormalizer}=require('../../src/main/dates-service'),{DuplicateIndex}=require('../../src/main/duplicate-index-service'),{configureRecoveryRegistry}=require('../../src/main/recovery-registry'),{configureWorkflowJournal,closeWorkflowJournal}=require('../../src/main/workflow-journal'),{prepareStageRelocation,confirmStageRelocation}=require('../../src/main/workflow-stage-relocation');
const linux={skip:process.platform!=='linux'},data='generated stage relocation data',present=f=>fs.access(f).then(()=>true,()=>false);
async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-relocation-protocol-')),source=path.join(root,'source.txt'),destination=path.join(root,'archive'),backup=path.join(root,'backup'),unpacked=path.join(root,'unpacked'),directory=path.join(root,'retain'),folder=path.join(root,'registry');
 await fs.writeFile(source,data);for(const d of [destination,backup,unpacked,directory])await fs.mkdir(d);
 const dates=new DateNormalizer(),index=new DuplicateIndex(path.join(root,'index.sqlite'));configureRecoveryRegistry(folder);configureWorkflowJournal(path.join(root,'workflow.sqlite'));
 t.after(async()=>{closeWorkflowJournal();await dates.close();await index.close();await fs.rm(root,{recursive:true,force:true});});
 const config={rules:[{id:'zip',name:'zip',enabled:true,kind:'file',sources:[root],destination,grouping:'year',action:'copy',conflictPolicy:'rename',workflowVersion:1,workflow:[{id:'zip',type:'zip',directory:backup,conflictPolicy:'skip'},{id:'unzip',type:'unzip',directory:unpacked,conflictPolicy:'skip'}]}],watches:[root],history:[],destination,datePolicy:{enabled:false}};
 let saves=0;const [item]=await processPathsNow({paths:[source],rules:true,configStore:{config,save:async()=>{const h=await fs.open(path.join(root,'history-'+(++saves)+'.json'),'wx');try{await h.writeFile(JSON.stringify(config));await h.sync();}finally{await h.close();}}},dateNormalizer:dates,duplicateIndex:index,reportProgress:()=>{},currentTask:{id:'zip',label:'动作链'},broadcast:()=>{},trash:async()=>assert.fail('unexpected recycle'),cloudCheck:async()=>new Set()});
 assert.equal(item.workflowStatus,'completed',item.error);return {root,source,folder,directory,item,stage:item.workflowStages[0]};
}
test('explicit real generated ZIP file and extracted directory whole-stage relocation retains every payload and durable intent/receipt',linux,async t=>{
 const f=await fixture(t);
 for(const stage of f.item.workflowStages){
  const plan=await prepareStageRelocation(f.folder,f.item,stage,f.directory),before=await fs.stat(plan.source,{bigint:true}),payload=path.join(plan.source,plan.relativeRoot,'original'),old=await fs.stat(payload,{bigint:true});
  const result=await confirmStageRelocation(f.folder,f.item,stage,plan,true);
  assert.equal(result.completeCleanup,false);assert.equal(result.capacityReleased,false);assert.equal(await present(plan.source),false);
  const after=await fs.stat(plan.target,{bigint:true}),retained=await fs.stat(result.payload,{bigint:true});assert.equal(after.ino,before.ino);assert.equal(retained.ino,old.ino);assert.equal(retained.nlink,old.nlink);assert.equal(await present(path.join(f.folder,plan.id+'.stage-relocation-intent.json')),true);assert.equal(await present(path.join(f.folder,plan.id+'.stage-relocation-receipt.json')),true);
  await assert.rejects(confirmStageRelocation(f.folder,f.item,stage,plan,true));
 }
 assert.equal(await fs.readFile(f.source,'utf8'),data);assert.equal(await fs.readFile(path.join(f.item.target,'source.txt'),'utf8'),data);
});
test('relocation refuses missing explicit confirmation and competitor before mutation, preserves nested original',linux,async t=>{
 const f=await fixture(t),plan=await prepareStageRelocation(f.folder,f.item,f.stage,f.directory);
 await assert.rejects(confirmStageRelocation(f.folder,f.item,f.stage,plan,false),/明确确认/);
 await fs.mkdir(plan.target);await fs.writeFile(path.join(plan.target,'external'),'competitor');
 await assert.rejects(confirmStageRelocation(f.folder,f.item,f.stage,plan,true));assert.equal(await fs.readFile(path.join(plan.target,'external'),'utf8'),'competitor');assert.ok(await present(path.join(plan.source,plan.relativeRoot,'original')));assert.equal(await present(path.join(f.folder,plan.id+'.stage-relocation-intent.json')),false);
});
test('lost actual directory move acknowledgement is observable at retained path and explicit receipt recovery never repeats move',linux,async t=>{
 const f=await fixture(t),p=await prepareStageRelocation(f.folder,f.item,f.stage,f.directory),handoff=require('../../src/main/custody-handoff'),actual=handoff.moveBoundDirectory;let moves=0;
 t.mock.method(handoff,'moveBoundDirectory',async plan=>{moves++;await actual(plan);throw Error('lost native ack');});
 await assert.rejects(confirmStageRelocation(f.folder,f.item,f.stage,p,true),/lost native ack/);
 const {inspectStageRelocation,confirmStageRelocationReceipt}=require('../../src/main/workflow-stage-relocation'),pending=await inspectStageRelocation(f.folder,p.id);
 assert.equal(pending.state,'moved-awaiting-receipt',pending.reason);assert.equal(await present(p.source),false);assert.ok(await present(pending.payload));assert.equal(await present(path.join(f.folder,p.id+'.stage-relocation-receipt.json')),false);
 await assert.rejects(confirmStageRelocationReceipt(f.folder,p.id,false),/明确确认/);
 const done=await confirmStageRelocationReceipt(f.folder,p.id,true);assert.equal(done.payload,pending.payload);assert.equal(done.completeCleanup,false);assert.equal(moves,1);assert.equal((await inspectStageRelocation(f.folder,p.id)).state,'relocated');await assert.rejects(confirmStageRelocationReceipt(f.folder,p.id,true));assert.equal(moves,1);
});
test('actual relocation observer refuses corrupt receipt and same-byte replacement of relocated root',linux,async t=>{
 for(const mode of ['receipt','root'])await t.test(mode,async sub=>{
  const f=await fixture(sub),p=await prepareStageRelocation(f.folder,f.item,f.stage,f.directory),done=await confirmStageRelocation(f.folder,f.item,f.stage,p,true),{inspectStageRelocation}=require('../../src/main/workflow-stage-relocation');
  assert.equal((await inspectStageRelocation(f.folder,p.id)).state,'relocated');
  if(mode==='receipt'){const file=path.join(f.folder,p.id+'.stage-relocation-receipt.json'),r=JSON.parse(await fs.readFile(file,'utf8'));r.intentDigest='0'.repeat(64);await fs.writeFile(file,JSON.stringify(r));}
  else{await fs.rename(p.target,p.target+'-external');await fs.cp(p.target+'-external',p.target,{recursive:true});}
  assert.equal((await inspectStageRelocation(f.folder,p.id)).state,'blocked');
  assert.ok(await present(mode==='root'?path.join(p.target+'-external',p.relativeRoot,'original'):done.payload));assert.equal(await fs.readFile(f.source,'utf8'),data);
 });
});
test('actual recovery worker opens only verified relocated folder, keeps list visible and denies empty cleanup or dismiss',linux,async t=>{
 const f=await fixture(t),p=await prepareStageRelocation(f.folder,f.item,f.stage,f.directory),registry=require('../../src/main/recovery-registry');
 await confirmStageRelocation(f.folder,f.item,f.stage,p,true);
 const info=await registry.inspectRecoveryTransaction(p.id);assert.equal(info.stageRelocation.state,'relocated',info.stageRelocation.reason);assert.equal(info.openFolder,p.target);assert.equal(info.openAvailable,true);assert.deepEqual(info.copyCandidates,[{key:'relocated-payload',file:info.stageRelocation.payload,verification:'historical-fingerprint-required',independentExport:true}]);
 assert.equal(await registry.resolveRecoveryFolder(p.id),p.target);await assert.rejects(registry.prepareRecoveryCopy(p.id,'target',f.directory),/移交登记/);
 const list=await registry.listRecoveryTransactions();assert.equal(list.transactions.find(x=>x.id===p.id).stageRelocation.state,'requires-inspection');assert.equal(list.transactions.find(x=>x.id===p.id).dismissAvailable,false);
 assert.equal((await registry.previewEmptyRecovery(p.id)).eligible,false);await assert.rejects(registry.cleanupEmptyRecovery(p.id),/移交登记/);await assert.rejects(registry.dismissAbsentRecovery(p.id),/移交登记/);
 assert.ok(await present(p.target));assert.equal(await fs.readFile(f.source,'utf8'),data);
 const receipt=path.join(f.folder,p.id+'.stage-relocation-receipt.json');await fs.appendFile(receipt,'invalid');
 const bad=await registry.inspectRecoveryTransaction(p.id);assert.equal(bad.stageRelocation.state,'blocked');assert.equal(bad.openAvailable,false);assert.deepEqual(bad.copyCandidates,[]);await assert.rejects(registry.resolveRecoveryFolder(p.id),/未核验/);
});
test('actual recovery worker explicit metadata receipt confirm after lost native ack never calls native move',linux,async t=>{
 const f=await fixture(t),p=await prepareStageRelocation(f.folder,f.item,f.stage,f.directory),handoff=require('../../src/main/custody-handoff'),actual=handoff.moveBoundDirectory,registry=require('../../src/main/recovery-registry');
 t.mock.method(handoff,'moveBoundDirectory',async plan=>{await actual(plan);throw Error('lost native ack');});
 await assert.rejects(confirmStageRelocation(f.folder,f.item,f.stage,p,true),/lost native ack/);
 assert.equal((await registry.inspectRecoveryTransaction(p.id)).stageRelocation.state,'moved-awaiting-receipt');assert.equal(await registry.resolveRecoveryFolder(p.id),p.target);
 assert.throws(()=>registry.confirmStageRelocationReceipt(p.id,false),/明确确认/);
 const receipt=await registry.confirmStageRelocationReceipt(p.id,true);assert.equal(receipt.completeCleanup,false);assert.equal((await registry.inspectRecoveryTransaction(p.id)).stageRelocation.state,'relocated');
});
test('explicit user-facing generated stage token is one-time and revalidates current original history before whole-directory move',linux,async t=>{
 const f=await fixture(t),registry=require('../../src/main/recovery-registry'),id=f.item.workflowStageRetention[0].recoveryId;
 assert.equal((await registry.inspectRecoveryTransaction(id)).stageRelocationAvailable,true);
 await assert.rejects(registry.prepareGeneratedStageRelocation(id,f.directory,[]),/唯一/);
 let plan=await registry.prepareGeneratedStageRelocation(id,f.directory,[f.item]);assert.equal(plan.noDelete,true);assert.equal(plan.capacityReleased,false);
 await assert.rejects(registry.confirmGeneratedStageRelocation(plan.token,false,[f.item]),/失效/);await assert.rejects(registry.confirmGeneratedStageRelocation(plan.token,true,[f.item]),/失效/);assert.ok(await present(plan.source));assert.equal(await present(plan.target),false);
 plan=await registry.prepareGeneratedStageRelocation(id,f.directory,[f.item]);const altered=structuredClone(f.item);altered.workflowSteps.find(r=>r.recovery?.id===id).stagingPath=path.join(f.root,'external');await assert.rejects(registry.confirmGeneratedStageRelocation(plan.token,true,[altered]),/映射/);assert.ok(await present(plan.source));
 plan=await registry.prepareGeneratedStageRelocation(id,f.directory,[f.item]);const done=await registry.confirmGeneratedStageRelocation(plan.token,true,[f.item]);assert.equal(done.completeCleanup,false);assert.equal(await present(plan.source),false);assert.ok(await present(done.payload));assert.equal((await registry.inspectRecoveryTransaction(id)).stageRelocationAvailable,undefined);await assert.rejects(registry.confirmGeneratedStageRelocation(plan.token,true,[f.item]),/失效/);assert.equal(await fs.readFile(f.source,'utf8'),data);
});
test('relocated legacy ZIP hardlink is explicitly not an independent backup and public writes or unlink invalidate historical proof',linux,async t=>{
 for(const mutation of ['write','unlink'])await t.test(mutation,async sub=>{
  const f=await fixture(sub),registry=require('../../src/main/recovery-registry'),id=f.item.workflowStageRetention[0].recoveryId;
  const preview=await registry.prepareGeneratedStageRelocation(id,f.directory,[f.item]);assert.equal(preview.payloadKind,'file');assert.equal(preview.sharedLink,true);assert.equal(preview.independentBackupCreated,false);
  const result=await registry.confirmGeneratedStageRelocation(preview.token,true,[f.item]);assert.equal(result.sharedLink,true);assert.equal(result.independentBackupCreated,false);
  const zip=f.item.workflowSteps.find(r=>r.recovery?.id===id).output,a=await fs.stat(zip,{bigint:true}),b=await fs.stat(result.payload,{bigint:true});assert.equal(a.ino,b.ino);assert.equal(a.dev,b.dev);assert.ok(a.nlink>1n);
  let detail=(await registry.inspectRecoveryTransaction(id));assert.equal(detail.stageRelocation.sharedLink,true);assert.equal(detail.stageRelocation.payloadKind,'file');assert.equal(detail.stageRelocation.independentBackupCreated,false);assert.equal(detail.stageRelocation.state,'relocated');
  const before=await fs.readFile(result.payload);
  if(mutation==='write'){await fs.appendFile(zip,'external mutation');assert.deepEqual(await fs.readFile(result.payload),Buffer.concat([before,Buffer.from('external mutation')]));}
  else{await fs.unlink(zip);assert.deepEqual(await fs.readFile(result.payload),before);}
  detail=await registry.inspectRecoveryTransaction(id);assert.equal(detail.stageRelocation.state,'blocked');assert.equal(detail.stageRelocation.sharedLink,true);assert.equal(detail.stageRelocation.payload,undefined);assert.equal(detail.openAvailable,false);assert.equal(detail.dismissAvailable,false);assert.deepEqual(detail.copyCandidates,[]);assert.ok(await present(result.payload));assert.equal(await fs.readFile(f.source,'utf8'),data);
 });
});
test('relocated extracted directory is preserved original, not an extra independent backup',linux,async t=>{
 const f=await fixture(t),registry=require('../../src/main/recovery-registry'),id=f.item.workflowStageRetention[1].recoveryId;
 const preview=await registry.prepareGeneratedStageRelocation(id,f.directory,[f.item]);assert.equal(preview.payloadKind,'directory');assert.equal(preview.sharedLink,false);assert.equal(preview.independentBackupCreated,false);
 const result=await registry.confirmGeneratedStageRelocation(preview.token,true,[f.item]);assert.equal(result.payloadKind,'directory');assert.equal(result.sharedLink,false);assert.equal(result.independentBackupCreated,false);
 const detail=await registry.inspectRecoveryTransaction(id);assert.equal(detail.stageRelocation.state,'relocated');assert.equal(detail.stageRelocation.payloadKind,'directory');assert.equal(detail.stageRelocation.sharedLink,false);assert.equal(detail.stageRelocation.independentBackupCreated,false);assert.deepEqual(detail.copyCandidates,[]);await assert.rejects(registry.prepareRecoveryCopy(id,'relocated-payload',f.root),/普通文件/);assert.equal(await fs.readFile(path.join(result.payload,'source.txt'),'utf8'),data);
});
test('explicit historical relocated ZIP export creates a distinct independent file while shared source remains untouched',linux,async t=>{
 const f=await fixture(t),registry=require('../../src/main/recovery-registry'),id=f.item.workflowStageRetention[0].recoveryId,exportFolder=path.join(f.root,'export');await fs.mkdir(exportFolder);
 const preview=await registry.prepareGeneratedStageRelocation(id,f.directory,[f.item]),done=await registry.confirmGeneratedStageRelocation(preview.token,true,[f.item]),zip=f.item.workflowSteps.find(r=>r.recovery?.id===id).output,before=await fs.readFile(done.payload);
 await assert.rejects(registry.prepareRecoveryCopy(id,'target',exportFolder),/移交登记/);
 await assert.rejects(registry.prepareRecoveryCopy(id,'relocated-payload',f.directory),/重叠/);
 await assert.rejects(registry.prepareRecoveryCopy(id,'relocated-payload',exportFolder,[exportFolder]),/同步保护/);
 const exportPlan=await registry.prepareRecoveryCopy(id,'relocated-payload',exportFolder);assert.equal(exportPlan.sourcePath,done.payload);assert.equal(exportPlan.historicalStatus,'historical-content-matches');assert.equal(exportPlan.sourcePreserved,true);assert.ok(BigInt(exportPlan.spacePreview.availableBytes)>=BigInt(exportPlan.spacePreview.requiredBytes));
 const copy=await registry.confirmRecoveryCopy(exportPlan.token);assert.equal(copy.copyVerified,true);assert.equal(copy.sourcePreserved,true);
 const [actual,shared]=await Promise.all([fs.stat(copy.file,{bigint:true}),fs.stat(done.payload,{bigint:true})]);assert.notEqual(actual.ino,shared.ino);assert.equal(actual.nlink,1n);assert.ok(shared.nlink>1n);assert.deepEqual(await fs.readFile(copy.file),before);
 await fs.appendFile(zip,'external change');assert.deepEqual(await fs.readFile(copy.file),before);assert.notDeepEqual(await fs.readFile(done.payload),before);
 const independent=await registry.inspectRecoveryTransaction(copy.transactionId);assert.equal(independent.independentExport.state,'target-receipt-verified',independent.independentExport.reason);assert.equal(independent.independentExport.independentObjectVerified,true);
 await assert.rejects(registry.prepareRecoveryCopy(id,'relocated-payload',exportFolder),/已核验/);await assert.rejects(registry.confirmRecoveryCopy(exportPlan.token),/失效/);
});
test('relocated ZIP export rejects public mutation between preview and confirmation; no target adopted',linux,async t=>{
 const f=await fixture(t),registry=require('../../src/main/recovery-registry'),id=f.item.workflowStageRetention[0].recoveryId,exportFolder=path.join(f.root,'export');await fs.mkdir(exportFolder);
 const preview=await registry.prepareGeneratedStageRelocation(id,f.directory,[f.item]),done=await registry.confirmGeneratedStageRelocation(preview.token,true,[f.item]),zip=f.item.workflowSteps.find(r=>r.recovery?.id===id).output;
 const exportPlan=await registry.prepareRecoveryCopy(id,'relocated-payload',exportFolder);await fs.appendFile(zip,'changed before confirmation');await assert.rejects(registry.confirmRecoveryCopy(exportPlan.token),/已核验/);assert.deepEqual(await fs.readdir(exportFolder),[]);assert.ok(await present(done.payload));
});
test('relocated historical export native publication requires durable stage and target object receipts; losing either leaves original intact without success',linux,async t=>{
 for(const fault of ['stage-verified','target-installed','native-ack'])await t.test(fault,async sub=>{
  const f=await fixture(sub),registry=require('../../src/main/recovery-registry'),id=f.item.workflowStageRetention[0].recoveryId,exportFolder=path.join(f.root,'export');await fs.mkdir(exportFolder);
  const preview=await registry.prepareGeneratedStageRelocation(id,f.directory,[f.item]),relocated=await registry.confirmGeneratedStageRelocation(preview.token,true,[f.item]),actions=require('../../src/main/recovery-copy-actions'),plan=await actions.prepareCopy(f.folder,{id,candidateKey:'relocated-payload',directory:exportFolder});
  const original=await fs.readFile(relocated.payload),native=require('../../src/main/custody-handoff'),mark=registry.RecoveryRegistry.prototype.mark;
  if(fault==='native-ack'){const move=native.moveBound;sub.mock.method(native,'moveBound',async p=>{await move(p);throw Error('injected native ack lost');});}
  else sub.mock.method(registry.RecoveryRegistry.prototype,'mark',async function(key,phase,detail){if(phase===fault)throw Error('injected receipt failure');return mark.call(this,key,phase,detail);});
  await assert.rejects(actions.confirmCopy(f.folder,plan),/injected/);
  const entries=await fs.readdir(exportFolder),privateDir=entries.find(x=>x.startsWith('.shinian-recovery-copy-'));assert.ok(privateDir);const rid=privateDir.slice('.shinian-recovery-copy-'.length),record=JSON.parse(await fs.readFile(path.join(f.folder,rid+'.json'),'utf8'));
  assert.ok(record.relocationIntentDigest);assert.deepEqual(await fs.readFile(relocated.payload),original);
  const events=await require('../../src/main/recovery-worker').readEvents(f.folder,rid);assert.ok(events.valid);assert.equal(events.phase,'recovery-required');
  if(fault==='stage-verified'){assert.equal(await present(plan.target),false);assert.deepEqual(await fs.readFile(record.staged),original);assert.equal(events.events.some(e=>e.phase==='target-installed'),false);}
  else{const proof=events.events.find(e=>e.phase==='stage-verified').copyObjectProof,actual=await fs.stat(plan.target,{bigint:true});assert.equal(actual.ino.toString(),proof.inoExact);assert.equal(actual.nlink,1n);assert.notEqual(actual.ino.toString(),plan.sourceProof.inoExact);assert.equal(await present(record.staged),false);assert.deepEqual(await fs.readFile(plan.target),original);assert.equal(events.events.some(e=>e.phase==='target-installed'),false);}
  assert.equal(await present(record.journal),true);
  const listing=await registry.listRecoveryTransactions();const listed=listing.transactions.find(x=>x.id===rid);assert.equal(listed.independentExport.state,'requires-inspection');assert.equal(listed.independentExport.file,undefined);assert.equal(listed.dismissAvailable,false);
  const observed=await registry.inspectRecoveryTransaction(rid);
  assert.equal(observed.independentExport.state,fault==='stage-verified'?'blocked':'target-awaiting-receipt',observed.independentExport.reason);
  if(fault!=='stage-verified'){
   assert.equal(observed.independentExport.independentObjectVerified,true);assert.equal(observed.independentExport.file,plan.target);
   await fs.appendFile(relocated.payload,'shared source changed');assert.equal((await registry.inspectRecoveryTransaction(rid)).independentExport.state,'target-awaiting-receipt');
   if(fault==='native-ack'){await fs.rename(plan.target,plan.target+'-original');await fs.writeFile(plan.target,original);}else await fs.appendFile(plan.target,'external edit');const changed=await registry.inspectRecoveryTransaction(rid);assert.equal(changed.independentExport.state,'blocked');assert.equal(changed.independentExport.file,undefined);assert.ok(await present(plan.target));
  }
 });
});
test('explicit registered independent export acknowledgement recovers metadata only, never republishes or deletes, rejects concurrent replay and replaced target',linux,async t=>{
 const f=await fixture(t),registry=require('../../src/main/recovery-registry'),id=f.item.workflowStageRetention[0].recoveryId,exportFolder=path.join(f.root,'export');await fs.mkdir(exportFolder);
 const preview=await registry.prepareGeneratedStageRelocation(id,f.directory,[f.item]),relocated=await registry.confirmGeneratedStageRelocation(preview.token,true,[f.item]),actions=require('../../src/main/recovery-copy-actions'),plan=await actions.prepareCopy(f.folder,{id,candidateKey:'relocated-payload',directory:exportFolder}),native=require('../../src/main/custody-handoff'),move=native.moveBound;let calls=0;
 t.mock.method(native,'moveBound',async p=>{calls++;await move(p);throw Error('lost independent publish ack');});
 await assert.rejects(actions.confirmCopy(f.folder,plan),/lost independent publish ack/);assert.equal(calls,1);
 const files=await fs.readdir(exportFolder),privateDir=files.find(x=>x.startsWith('.shinian-recovery-copy-')),rid=privateDir.slice('.shinian-recovery-copy-'.length),record=JSON.parse(await fs.readFile(path.join(f.folder,rid+'.json'),'utf8')),before=await fs.stat(plan.target,{bigint:true}),bytes=await fs.readFile(plan.target);
 await fs.appendFile(relocated.payload,'shared original independently changed');
 assert.throws(()=>registry.confirmRelocatedExportReceipt(rid,false),/明确确认/);
 const attempts=await Promise.allSettled([registry.confirmRelocatedExportReceipt(rid,true),registry.confirmRelocatedExportReceipt(rid,true)]);assert.equal(attempts.filter(x=>x.status==='fulfilled').length,1);const receipt=attempts.find(x=>x.status==='fulfilled').value;assert.equal(receipt.noMove,true);assert.equal(receipt.noDelete,true);assert.equal(receipt.completeCleanup,false);assert.equal(receipt.capacityReleased,false);assert.equal(calls,1);
 const status=await registry.inspectRecoveryTransaction(rid);assert.equal(status.independentExport.state,'target-receipt-recovered',status.independentExport.reason);assert.equal(status.phase,'recovery-required');assert.ok(await present(record.journal));assert.equal(await present(record.staged),false);assert.equal((await fs.stat(plan.target,{bigint:true})).ino,before.ino);assert.deepEqual(await fs.readFile(plan.target),bytes);assert.ok(await present(relocated.payload));
 await assert.rejects(registry.confirmRelocatedExportReceipt(rid,true),/没有可补记/);
 await fs.rename(plan.target,plan.target+'-preserved');await fs.writeFile(plan.target,bytes);assert.equal((await registry.inspectRecoveryTransaction(rid)).independentExport.state,'blocked');await assert.rejects(registry.confirmRelocatedExportReceipt(rid,true));assert.ok(await present(plan.target+'-preserved'));assert.ok(await present(plan.target));assert.equal(calls,1);
});
test('verified independent prepublication stage is historically observable after shared source changes, while competitor and substitution are blocked',linux,async t=>{
 for(const mode of ['prepublish-failure','competitor'])await t.test(mode,async sub=>{
  const f=await fixture(sub),registry=require('../../src/main/recovery-registry'),id=f.item.workflowStageRetention[0].recoveryId,exportFolder=path.join(f.root,'export');await fs.mkdir(exportFolder);
  const preview=await registry.prepareGeneratedStageRelocation(id,f.directory,[f.item]),relocated=await registry.confirmGeneratedStageRelocation(preview.token,true,[f.item]),actions=require('../../src/main/recovery-copy-actions'),plan=await actions.prepareCopy(f.folder,{id,candidateKey:'relocated-payload',directory:exportFolder}),native=require('../../src/main/custody-handoff');
  const before=await fs.readFile(relocated.payload),move=native.moveBound;let attempts=0;
  sub.mock.method(native,'moveBound',async p=>{attempts++;if(mode==='competitor'){await fs.writeFile(p.target,'competitor',{flag:'wx'});return move(p);}throw Error('injected before publish');});
  await assert.rejects(actions.confirmCopy(f.folder,plan));assert.equal(attempts,1);
  const dirs=await fs.readdir(exportFolder),rid=dirs.find(x=>x.startsWith('.shinian-recovery-copy-')).slice('.shinian-recovery-copy-'.length),record=JSON.parse(await fs.readFile(path.join(f.folder,rid+'.json'),'utf8'));
  const [stage,shared]=await Promise.all([fs.stat(record.staged,{bigint:true}),fs.stat(relocated.payload,{bigint:true})]);assert.notEqual(stage.ino,shared.ino);assert.equal(stage.nlink,1n);assert.deepEqual(await fs.readFile(record.staged),before);
  await fs.appendFile(relocated.payload,'shared original changed');const status=await registry.inspectRecoveryTransaction(rid);
  assert.equal(status.independentExport.state,mode==='competitor'?'blocked':'stage-verified',status.independentExport.reason);
  if(mode==='competitor')assert.equal(await fs.readFile(plan.target,'utf8'),'competitor');
  else{assert.equal(status.independentExport.file,record.staged);assert.equal(status.independentExport.independentObjectVerified,true);assert.equal(await present(plan.target),false);await fs.rename(record.staged,record.staged+'-original');await fs.writeFile(record.staged,before);assert.equal((await registry.inspectRecoveryTransaction(rid)).independentExport.state,'blocked');assert.ok(await present(record.staged+'-original'));}
  await assert.rejects(registry.confirmRelocatedExportReceipt(rid,true),/没有可补记/);assert.ok(await present(record.journal));assert.ok(await present(relocated.payload));assert.equal(attempts,1);
 });
});
test('relocated export capacity admission uses exact bytes and inodes, rechecks after preview without creating any recovery stage',linux,async t=>{
 const f=await fixture(t),registry=require('../../src/main/recovery-registry'),id=f.item.workflowStageRetention[0].recoveryId,exportFolder=path.join(f.root,'export');await fs.mkdir(exportFolder);
 const preview=await registry.prepareGeneratedStageRelocation(id,f.directory,[f.item]),relocated=await registry.confirmGeneratedStageRelocation(preview.token,true,[f.item]),actions=require('../../src/main/recovery-copy-actions'),native=require('../../src/main/exact-stat').fs;
 const original=await fs.readFile(relocated.payload),prior=await fs.readdir(f.folder),plan=await actions.prepareCopy(f.folder,{id,candidateKey:'relocated-payload',directory:exportFolder});
 assert.ok(BigInt(plan.spacePreview.requiredBytes)>=BigInt(original.length));assert.ok(BigInt(plan.spacePreview.availableBytes)>=BigInt(plan.spacePreview.requiredBytes));assert.ok(BigInt(plan.spacePreview.availableInodes)>=3n);
 let stats={bsize:4096n,bavail:0n,ffree:100n};t.mock.method(native,'statfs',async()=>stats);
 await assert.rejects(actions.confirmCopy(f.folder,plan),/容量或文件节点不足/);assert.deepEqual(await fs.readdir(exportFolder),[]);assert.deepEqual(await fs.readdir(f.folder),prior);
 stats={bsize:4096n,bavail:100n,ffree:2n};await assert.rejects(actions.prepareCopy(f.folder,{id,candidateKey:'relocated-payload',directory:exportFolder}),/容量或文件节点不足/);
 stats={bsize:4096n,bavail:-1n,ffree:100n};await assert.rejects(actions.prepareCopy(f.folder,{id,candidateKey:'relocated-payload',directory:exportFolder}),/容量信息无法核验/);
 stats={bsize:4294967296n,bavail:18446744073709551615n,ffree:18446744073709551615n};const exact=await actions.exportSpacePreflight(exportFolder,plan.folderProof,plan.sourceProof);assert.equal(exact.availableBytes,String(stats.bavail*stats.bsize));
 await assert.rejects(actions.exportSpacePreflight(exportFolder,plan.folderProof,{size:2**53,sizeExact:String(2**53)}),/超出可核验范围/);assert.deepEqual(await fs.readdir(exportFolder),[]);assert.deepEqual(await fs.readFile(relocated.payload),original);
});
test('relocated export refuses replaced original ancestor even when selected target directory inode is moved back unchanged',linux,async t=>{
 const f=await fixture(t),registry=require('../../src/main/recovery-registry'),id=f.item.workflowStageRetention[0].recoveryId,parent=path.join(f.root,'export-parent'),exportFolder=path.join(parent,'selected');await fs.mkdir(exportFolder,{recursive:true});
 const preview=await registry.prepareGeneratedStageRelocation(id,f.directory,[f.item]),relocated=await registry.confirmGeneratedStageRelocation(preview.token,true,[f.item]),actions=require('../../src/main/recovery-copy-actions'),plan=await actions.prepareCopy(f.folder,{id,candidateKey:'relocated-payload',directory:exportFolder}),before=await fs.stat(exportFolder,{bigint:true}),prior=await fs.readdir(f.folder);
 await fs.rename(parent,parent+'-original');await fs.mkdir(parent);await fs.rename(path.join(parent+'-original','selected'),exportFolder);const after=await fs.stat(exportFolder,{bigint:true});assert.equal(before.ino,after.ino);assert.notEqual((await fs.stat(parent,{bigint:true})).ino,(await fs.stat(parent+'-original',{bigint:true})).ino);
 await assert.rejects(actions.confirmCopy(f.folder,plan),/目录身份/);assert.deepEqual(await fs.readdir(exportFolder),[]);assert.deepEqual(await fs.readdir(f.folder),prior);assert.ok(await present(relocated.payload));assert.ok(await present(parent+'-original'));
});
test('relocated independent export preserves verified stage and stops native publication when original target ancestor changes after stage receipt',linux,async t=>{
 const f=await fixture(t),registry=require('../../src/main/recovery-registry'),id=f.item.workflowStageRetention[0].recoveryId,parent=path.join(f.root,'export-parent'),exportFolder=path.join(parent,'selected');await fs.mkdir(exportFolder,{recursive:true});
 const preview=await registry.prepareGeneratedStageRelocation(id,f.directory,[f.item]),relocated=await registry.confirmGeneratedStageRelocation(preview.token,true,[f.item]),actions=require('../../src/main/recovery-copy-actions'),plan=await actions.prepareCopy(f.folder,{id,candidateKey:'relocated-payload',directory:exportFolder}),before=await fs.stat(exportFolder,{bigint:true}),mark=registry.RecoveryRegistry.prototype.mark,native=require('../../src/main/custody-handoff'),move=native.moveBound;let moved=0,changed=false;
 t.mock.method(native,'moveBound',async p=>{moved++;return move(p);});
 t.mock.method(registry.RecoveryRegistry.prototype,'mark',async function(key,phase,detail){await mark.call(this,key,phase,detail);if(phase==='stage-verified'&&!changed){changed=true;await fs.rename(parent,parent+'-original');await fs.mkdir(parent);await fs.rename(path.join(parent+'-original','selected'),exportFolder);}});
 await assert.rejects(actions.confirmCopy(f.folder,plan),/目录身份/);assert.equal(moved,0);assert.equal(changed,true);assert.equal(before.ino,(await fs.stat(exportFolder,{bigint:true})).ino);
 const dirs=await fs.readdir(exportFolder),rid=dirs.find(x=>x.startsWith('.shinian-recovery-copy-')).slice('.shinian-recovery-copy-'.length),record=JSON.parse(await fs.readFile(path.join(f.folder,rid+'.json'),'utf8'));assert.deepEqual(record.exportTargetAncestors,plan.exportTargetAncestors);
 assert.equal(await present(plan.target),false);assert.equal(await present(record.journal),true);assert.deepEqual(await fs.readFile(record.staged),await fs.readFile(relocated.payload));assert.equal((await registry.inspectRecoveryTransaction(rid)).independentExport.state,'blocked');assert.ok(await present(relocated.payload));
});
test('published relocated independent export requires original target ancestors even when current target inode and bytes remain identical',linux,async t=>{
 const f=await fixture(t),registry=require('../../src/main/recovery-registry'),id=f.item.workflowStageRetention[0].recoveryId,parent=path.join(f.root,'export-parent'),exportFolder=path.join(parent,'selected');await fs.mkdir(exportFolder,{recursive:true});
 const preview=await registry.prepareGeneratedStageRelocation(id,f.directory,[f.item]),relocated=await registry.confirmGeneratedStageRelocation(preview.token,true,[f.item]),plan=await registry.prepareRecoveryCopy(id,'relocated-payload',exportFolder),copy=await registry.confirmRecoveryCopy(plan.token),before=await fs.stat(copy.file,{bigint:true}),bytes=await fs.readFile(copy.file),inspect=()=>registry.inspectRecoveryTransaction(copy.transactionId);
 let observed=await inspect();assert.equal(observed.independentExport.state,'target-receipt-verified');assert.equal(observed.independentExport.targetAncestorBinding,'historical-full-chain');
 await fs.rename(parent,parent+'-original');await fs.mkdir(parent);await fs.rename(path.join(parent+'-original','selected'),exportFolder);
 assert.equal((await fs.stat(copy.file,{bigint:true})).ino,before.ino);assert.deepEqual(await fs.readFile(copy.file),bytes);
 observed=await inspect();assert.equal(observed.independentExport.state,'blocked');assert.equal(observed.independentExport.file,undefined);assert.ok(await present(relocated.payload));assert.deepEqual(await fs.readFile(copy.file),bytes);
 await fs.rename(exportFolder,path.join(parent+'-original','selected'));await fs.rename(parent,parent+'-replacement');await fs.rename(parent+'-original',parent);assert.equal((await inspect()).independentExport.state,'target-receipt-verified');
});
test('historical independent export refuses tampered local target-chain manifest and explicitly distinguishes legacy proof without original chain',linux,async t=>{
 const f=await fixture(t),registry=require('../../src/main/recovery-registry'),id=f.item.workflowStageRetention[0].recoveryId,exportFolder=path.join(f.root,'export');await fs.mkdir(exportFolder);
 const preview=await registry.prepareGeneratedStageRelocation(id,f.directory,[f.item]),relocated=await registry.confirmGeneratedStageRelocation(preview.token,true,[f.item]),actions=require('../../src/main/recovery-copy-actions'),plan=await actions.prepareCopy(f.folder,{id,candidateKey:'relocated-payload',directory:exportFolder}),native=require('../../src/main/custody-handoff'),move=native.moveBound;
 t.mock.method(native,'moveBound',async p=>{await move(p);throw Error('lost native response');});await assert.rejects(actions.confirmCopy(f.folder,plan),/lost native response/);
 const dir=(await fs.readdir(exportFolder)).find(x=>x.startsWith('.shinian-recovery-copy-')),rid=dir.slice('.shinian-recovery-copy-'.length),file=path.join(f.folder,rid+'.json'),record=JSON.parse(await fs.readFile(file,'utf8')),manifest=JSON.parse(await fs.readFile(record.journal,'utf8'));
 const inspect=()=>registry.inspectRecoveryTransaction(rid),original=await fs.readFile(plan.target);assert.equal((await inspect()).independentExport.state,'target-awaiting-receipt');
 const forged=structuredClone(manifest);forged.exportTargetAncestors[0].st.birthtimeNsExact='1';await fs.writeFile(record.journal,JSON.stringify(forged));
 assert.equal((await inspect()).independentExport.state,'blocked');await assert.rejects(registry.confirmRelocatedExportReceipt(rid,true),/没有可补记/);assert.deepEqual(await fs.readFile(plan.target),original);
 delete record.exportTargetAncestors;delete manifest.exportTargetAncestors;await fs.writeFile(file,JSON.stringify(record));await fs.writeFile(record.journal,JSON.stringify(manifest));
 assert.equal((await inspect()).independentExport.state,'blocked');
 const log=path.join(f.folder,rid+'.jsonl'),oldEvents=(await fs.readFile(log,'utf8')).trim().split('\n').map(JSON.parse);for(const e of oldEvents)if(e.copyObjectProof)delete e.copyObjectProof.targetAncestorDigest;
 await fs.writeFile(log,oldEvents.map(e=>JSON.stringify(e)).join('\n')+'\n');
 const legacy=await inspect();assert.equal(legacy.independentExport.state,'target-awaiting-receipt',legacy.independentExport.reason);assert.equal(legacy.independentExport.targetAncestorBinding,'legacy-not-recorded');assert.ok(await present(relocated.payload));assert.deepEqual(await fs.readFile(plan.target),original);
});
