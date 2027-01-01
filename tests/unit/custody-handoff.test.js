'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{DatabaseSync}=require('node:sqlite');
const actual=require('../../src/main/filesystem'),{configureRecoveryRegistry}=require('../../src/main/recovery-registry'),{executeNativeMove}=require('../../src/main/native-move'),{finalizeVerifiedCopy}=require('../../src/main/verified-copy'),quarantine=require('../../src/main/private-quarantine');
const nativeSingle={skip:!['linux','darwin','win32'].includes(process.platform)},posix={skip:!['linux','darwin'].includes(process.platform)},linux={skip:process.platform!=='linux'};
async function fixture(t){
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'shinian-handoff-')));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const source=path.join(root,'input','source.txt'),target=path.join(root,'output','target.txt'),directory=path.join(root,'retention'),registryDir=path.join(root,'registry');
 for(const p of [path.dirname(source),path.dirname(target),directory])await fs.mkdir(p);
 await fs.writeFile(source,'independent original');const registry=configureRecoveryRegistry(registryDir);
 const item=await require('../../src/main/organizer').execute({source,target,action:'move',conflictPolicy:'skip'},null,null,()=>{},null,null,false,{protectedRoots:()=>[]});
 const h=await fs.open(path.join(root,'history.json'),'wx');try{await h.writeFile(JSON.stringify(item));await h.sync();}finally{await h.close();}
 assert.equal((await finalizeVerifiedCopy(item)).custodyRetained,true);
 return {root,source,target,directory,registryDir,registry,item,id:item.copyRecovery.id,custody:item.copyRecovery.quarantined};
}
const read=p=>fs.readFile(p,'utf8');
function ledger(f){const db=new DatabaseSync(path.join(f.registryDir,'.move-custody-capacity.sqlite'),{readOnly:true});try{return {reservation:db.prepare('SELECT count(*) n FROM reservations WHERE id=?').get(f.id).n,handoff:db.prepare("SELECT count(*) n FROM sqlite_master WHERE name='handoffs'").get().n?db.prepare('SELECT count(*) n FROM handoffs WHERE id=?').get(f.id).n:0};}finally{db.close();}}
test('actual native explicit same-volume handoff transfers original inode, releases capacity once and never deletes bytes',nativeSingle,async t=>{
 const f=await fixture(t),before=await fs.stat(f.custody,{bigint:true});assert.deepEqual(ledger(f),{reservation:1,handoff:0});
 const p=await f.registry.prepareCustodyHandoff(f.id,f.directory);assert.equal(p.noDelete,true);assert.deepEqual(ledger(f),{reservation:1,handoff:0});assert.equal(await read(f.custody),'independent original');
 await assert.rejects(f.registry.confirmCustodyHandoff(p.token,false),/必须明确确认/);
 const result=await f.registry.confirmCustodyHandoff(p.token,true);assert.equal(result.capacityReleased,true);assert.equal(result.completeCleanup,false);
 await assert.rejects(fs.access(f.custody));const after=await fs.stat(result.file,{bigint:true});assert.equal(before.ino,after.ino);assert.equal(before.dev,after.dev);
 assert.equal(await read(result.file),'independent original');assert.equal(await read(f.target),'independent original');await assert.rejects(fs.access(f.source));
 assert.deepEqual(ledger(f),{reservation:0,handoff:1});await assert.rejects(f.registry.confirmCustodyHandoff(p.token,true),/预检已失效/);
 const inspected=await f.registry.inspect(f.id);assert.equal(inspected.handoff.capacityStatus,'released');assert.equal(inspected.handoff.destination,result.file);
 assert.equal(await read(path.join(f.registryDir,f.id+'.json')).then(Boolean),true);assert.equal(await read(result.receipt).then(Boolean),true);
});
test('competing selected target, replaced directory and new protection preserve private custody and reservation',nativeSingle,async t=>{
 for(const mode of ['compete','replace','protect'])await t.test(mode,async sub=>{
  const f=await fixture(sub),p=await f.registry.prepareCustodyHandoff(f.id,f.directory);
  if(mode==='compete')await fs.writeFile(p.target,'unrelated new file',{flag:'wx'});
  if(mode==='replace'){await fs.rename(f.directory,f.directory+'-old');await fs.mkdir(f.directory);}
  await assert.rejects(f.registry.confirmCustodyHandoff(p.token,true,mode==='protect'?[f.directory]:[]));
  assert.equal(await read(f.custody),'independent original');assert.deepEqual(ledger(f),{reservation:1,handoff:0});assert.equal(await read(f.target),'independent original');
  if(mode==='compete')assert.equal(await read(p.target),'unrelated new file');
 });
});
test('changed custody and different-volume retention location cannot be authorized',nativeSingle,async t=>{
 const f=await fixture(t);await fs.appendFile(f.custody,'outside change');await assert.rejects(f.registry.prepareCustodyHandoff(f.id,f.directory));assert.deepEqual(ledger(f),{reservation:1,handoff:0});
});
test('durable intent prevents automatic retry or capacity release after uncertain operation',nativeSingle,async t=>{
 const f=await fixture(t),p=await f.registry.prepareCustodyHandoff(f.id,f.directory);
 await fs.writeFile(path.join(f.registryDir,f.id+'.handoff-intent.json'),JSON.stringify({id:f.id,source:f.custody,target:p.target}),{flag:'wx'});
 await assert.rejects(f.registry.confirmCustodyHandoff(p.token,true));assert.equal(await read(f.custody),'independent original');assert.deepEqual(ledger(f),{reservation:1,handoff:0});
 const inspected=await f.registry.inspect(f.id);assert.equal(inspected.handoff.intentStatus,'present');assert.equal(inspected.handoff.capacityStatus,'unconfirmed');
});

test('actual different-volume selected retention is refused without private data mutation',{skip:!['linux','darwin','win32'].includes(process.platform)||!process.env.HAZEL_CROSS_VOLUME_TEST_ROOT},async t=>{
 const f=await fixture(t),directory=await fs.mkdtemp(path.join(process.env.HAZEL_CROSS_VOLUME_TEST_ROOT,'handoff-other-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 assert.notEqual((await fs.stat(f.custody)).dev,(await fs.stat(directory)).dev);
 await assert.rejects(f.registry.prepareCustodyHandoff(f.id,directory),/同源卷/);assert.equal(await read(f.custody),'independent original');assert.deepEqual(ledger(f),{reservation:1,handoff:0});
});

test('failure after actual rename but before receipt keeps destination, durable intent and charged capacity',nativeSingle,async t=>{
 const f=await fixture(t),{prepareHandoff,confirmHandoff}=require('../../src/main/custody-handoff');
 const plan=await prepareHandoff(f.registryDir,{id:f.id,directory:f.directory});let failure=false;
 const writer=process.platform==='win32'?require('../../src/main/windows-retained-io'):fs,method=process.platform==='win32'?'writeMarker':'open',write=writer[method];
 t.mock.method(writer,method,async(file,...args)=>{if(String(file).endsWith('.handoff-receipt.json')){failure=true;throw Error('injected receipt persistence failure');}return write(file,...args);});
 await assert.rejects(confirmHandoff(f.registryDir,plan),/injected receipt persistence failure/);assert.equal(failure,true);
 await assert.rejects(fs.access(f.custody));assert.equal(await read(plan.target),'independent original');assert.equal(await read(f.target),'independent original');assert.deepEqual(ledger(f),{reservation:1,handoff:0});
 t.mock.restoreAll();const reopened=configureRecoveryRegistry(f.registryDir),report=await reopened.inspect(f.id);assert.equal(report.handoff.destination,plan.target);assert.equal(report.handoff.receiptStatus,'missing');assert.equal(report.handoff.capacityStatus,'unconfirmed');await assert.rejects(reopened.prepareCustodyHandoff(f.id,f.directory));
});

test('native helper atomic no-replace at kernel boundary preserves competing and source files',linux,async t=>{
 const f=await fixture(t),{prepareHandoff}=require('../../src/main/custody-handoff'),{execFile}=require('node:child_process'),{promisify}=require('node:util');
 const p=await prepareHandoff(f.registryDir,{id:f.id,directory:f.directory}),helper=path.resolve(__dirname,'../../src/main/platform/linux/handoff-rename');
 await fs.writeFile(p.target,'competing file',{flag:'wx'});await assert.rejects(promisify(execFile)(helper,[path.dirname(p.source),path.basename(p.source),p.sourceParent.devExact,p.sourceParent.inoExact,p.directory,path.basename(p.target),p.targetParent.devExact,p.targetParent.inoExact,p.sourceProof.devExact,p.sourceProof.inoExact]),e=>e.code===6);
 assert.equal(await read(p.source),'independent original');assert.equal(await read(p.target),'competing file');assert.deepEqual(ledger(f),{reservation:1,handoff:0});
});

test('changed authenticated reservation registration before confirmation blocks kernel move',nativeSingle,async t=>{
 const f=await fixture(t),p=await f.registry.prepareCustodyHandoff(f.id,f.directory);
 await fs.appendFile(path.join(f.registryDir,f.id+'.json'),' ');
 await assert.rejects(f.registry.confirmCustodyHandoff(p.token,true),/摘要已变化/);
 assert.equal(await read(f.custody),'independent original');await assert.rejects(fs.access(p.target));assert.deepEqual(ledger(f),{reservation:1,handoff:0});
});

test('finite handoff crash model: absence alone cannot release; durable receipt and kernel movement precede release',()=>{
 const states=new Set(),queue=[{intent:false,moved:false,receipt:false,released:false,externallyMissing:false,crashed:false}];let unsafeAbsence=0;
 while(queue.length){const s=queue.pop(),key=JSON.stringify(s);if(states.has(key))continue;states.add(key);
  assert.ok(!s.released||s.intent&&s.moved&&s.receipt);
  if(s.externallyMissing&&!s.moved&&!s.released)unsafeAbsence++;
  if(s.crashed)continue;const push=o=>queue.push({...s,...o});push({crashed:true});
  if(!s.intent)push({intent:true});if(!s.moved)push({externallyMissing:true});
  if(s.intent&&!s.externallyMissing&&!s.moved)push({moved:true});if(s.moved&&!s.receipt)push({receipt:true});if(s.receipt&&!s.released)push({released:true});
 }
 assert.ok(states.size>=14);assert.ok(unsafeAbsence>0);
});

async function interruptedHandoff(t,kind){
 const f=await fixture(t),{prepareHandoff,confirmHandoff}=require('../../src/main/custody-handoff'),plan=await prepareHandoff(f.registryDir,{id:f.id,directory:f.directory});
 if(kind==='no-receipt'){
  const writer=process.platform==='win32'?require('../../src/main/windows-retained-io'):fs,method=process.platform==='win32'?'writeMarker':'open',write=writer[method];t.mock.method(writer,method,async(file,...args)=>{if(String(file).endsWith('.handoff-receipt.json'))throw Error('receipt unavailable');return write(file,...args);});
 }else if(kind==='receipt-present'){
  t.mock.method(require('../../src/main/move-custody-capacity'),'releaseHandoff',()=>{throw Error('release transaction not started');});
 }
 await assert.rejects(confirmHandoff(f.registryDir,plan));t.mock.restoreAll();
 return {...f,plan,registry:configureRecoveryRegistry(f.registryDir)};
}
test('explicit receipt-only continuation after real rename and missing receipt releases metadata once without moving original again',nativeSingle,async t=>{
 const f=await interruptedHandoff(t,'no-receipt'),before=await fs.stat(f.plan.target,{bigint:true});assert.deepEqual(ledger(f),{reservation:1,handoff:0});
 await assert.rejects(f.registry.prepareCustodyHandoff(f.id,f.directory));const p=await f.registry.prepareCustodyHandoffResume(f.id,f.directory);assert.equal(p.noMove,true);assert.equal(p.noDelete,true);
 await assert.rejects(f.registry.confirmCustodyHandoffResume(p.token,false),/必须明确确认/);
 const done=await f.registry.confirmCustodyHandoffResume(p.token,true);assert.equal(done.capacityReleased,true);assert.equal(done.metadataOnly,true);
 const after=await fs.stat(f.plan.target,{bigint:true});assert.equal(before.ino,after.ino);assert.equal(before.dev,after.dev);assert.equal(before.ctimeNs,after.ctimeNs);
 assert.equal(await read(done.file),'independent original');assert.equal(await read(f.target),'independent original');await assert.rejects(fs.access(f.custody));assert.deepEqual(ledger(f),{reservation:0,handoff:1});
 await assert.rejects(f.registry.confirmCustodyHandoffResume(p.token,true),/预检已失效/);assert.equal((await f.registry.inspect(f.id)).handoff.capacityStatus,'released');
});
test('valid durable receipt with pending capacity transaction is explicitly confirmed without rewriting receipt',nativeSingle,async t=>{
 const f=await interruptedHandoff(t,'receipt-present'),receipt=path.join(f.registryDir,f.id+'.handoff-receipt.json'),before=await fs.stat(receipt,{bigint:true}),body=await read(receipt);
 assert.deepEqual(ledger(f),{reservation:1,handoff:0});const p=await f.registry.prepareCustodyHandoffResume(f.id,f.directory);await f.registry.confirmCustodyHandoffResume(p.token,true);
 const after=await fs.stat(receipt,{bigint:true});assert.equal(before.ino,after.ino);assert.equal(before.ctimeNs,after.ctimeNs);assert.equal(await read(receipt),body);assert.deepEqual(ledger(f),{reservation:0,handoff:1});
});
test('continuation rejects changed destination, original path reappearance, torn receipt, changed intent',nativeSingle,async t=>{
 for(const mode of ['destination','source','receipt','intent'])await t.test(mode,async sub=>{
  const f=await interruptedHandoff(sub,'no-receipt');
  if(mode==='destination')await fs.appendFile(f.plan.target,'changed');
  if(mode==='source')await fs.writeFile(f.custody,'new unexpected file');
  if(mode==='receipt')await fs.writeFile(path.join(f.registryDir,f.id+'.handoff-receipt.json'),'{');
  if(mode==='intent')await fs.appendFile(path.join(f.registryDir,f.id+'.handoff-intent.json'),' ');
  await assert.rejects(f.registry.prepareCustodyHandoffResume(f.id,f.directory));assert.deepEqual(ledger(f),{reservation:1,handoff:0});
  assert.equal(await read(f.target),'independent original');if(mode==='source')assert.equal(await read(f.custody),'new unexpected file');
 });
});
test('fresh resume confirmation binds preflight to current destination and explicit selected directory',nativeSingle,async t=>{
 const f=await interruptedHandoff(t,'no-receipt'),wrong=path.join(f.root,'wrong');await fs.mkdir(wrong);
 await assert.rejects(f.registry.prepareCustodyHandoffResume(f.id,wrong));const p=await f.registry.prepareCustodyHandoffResume(f.id,f.directory);await fs.appendFile(f.plan.target,'after preview');
 await assert.rejects(f.registry.confirmCustodyHandoffResume(p.token,true));assert.deepEqual(ledger(f),{reservation:1,handoff:0});assert.match(await read(f.plan.target),/after preview/);
});

test('unanchored legacy intent even with original inode externally moved cannot release capacity',nativeSingle,async t=>{
 const f=await fixture(t),{prepareHandoff}=require('../../src/main/custody-handoff'),plan=await prepareHandoff(f.registryDir,{id:f.id,directory:f.directory});
 await fs.writeFile(path.join(f.registryDir,f.id+'.handoff-intent.json'),JSON.stringify(plan),{flag:'wx'});
 await fs.rename(f.custody,plan.target);
 await assert.rejects(f.registry.prepareCustodyHandoffResume(f.id,f.directory),/持久授权或摘要不匹配/);
 assert.equal(await read(plan.target),'independent original');assert.deepEqual(ledger(f),{reservation:1,handoff:0});
});
test('anchored intent with private source still present cannot be treated as completed rename',nativeSingle,async t=>{
 const f=await fixture(t),{prepareHandoff,confirmHandoff}=require('../../src/main/custody-handoff'),capacity=require('../../src/main/move-custody-capacity'),bind=capacity.bindHandoffIntent;
 const plan=await prepareHandoff(f.registryDir,{id:f.id,directory:f.directory});t.mock.method(capacity,'bindHandoffIntent',(...args)=>{bind(...args);throw Error('anchored before rename, lost acknowledgement');});
 await assert.rejects(confirmHandoff(f.registryDir,plan),/lost acknowledgement/);t.mock.restoreAll();assert.equal(await read(f.custody),'independent original');await assert.rejects(fs.access(plan.target));
 await assert.rejects(f.registry.prepareCustodyHandoffResume(f.id,f.directory));assert.deepEqual(ledger(f),{reservation:1,handoff:0});
});

test('complete receipt bytes after failed file fsync require explicit renewed durable sync before releasing',posix,async t=>{
 const f=await fixture(t),{prepareHandoff,confirmHandoff}=require('../../src/main/custody-handoff'),plan=await prepareHandoff(f.registryDir,{id:f.id,directory:f.directory}),open=fs.open;let failed=false;
 t.mock.method(fs,'open',async(file,...args)=>{const h=await open(file,...args);if(String(file).endsWith('.handoff-receipt.json')&&args[0]==='wx'){t.mock.method(h,'sync',async()=>{failed=true;throw Error('receipt fsync not acknowledged');});}return h;});
 await assert.rejects(confirmHandoff(f.registryDir,plan),/receipt fsync not acknowledged/);assert.ok(failed);t.mock.restoreAll();
 const receipt=path.join(f.registryDir,f.id+'.handoff-receipt.json'),body=await read(receipt);assert.deepEqual(ledger(f),{reservation:1,handoff:0});
 const reopened=configureRecoveryRegistry(f.registryDir),p=await reopened.prepareCustodyHandoffResume(f.id,f.directory);await reopened.confirmCustodyHandoffResume(p.token,true);
 assert.equal(await read(receipt),body);assert.equal(await read(plan.target),'independent original');assert.deepEqual(ledger(f),{reservation:0,handoff:1});
});

test('lost acknowledgement after actual capacity commit is reported from durable receipt, never released twice',nativeSingle,async t=>{
 const f=await fixture(t),{prepareHandoff,confirmHandoff}=require('../../src/main/custody-handoff'),capacity=require('../../src/main/move-custody-capacity'),release=capacity.releaseHandoff;
 const plan=await prepareHandoff(f.registryDir,{id:f.id,directory:f.directory});t.mock.method(capacity,'releaseHandoff',(...args)=>{release(...args);throw Error('capacity commit acknowledgement lost');});
 await assert.rejects(confirmHandoff(f.registryDir,plan),/commit acknowledgement lost/);t.mock.restoreAll();
 const reopened=configureRecoveryRegistry(f.registryDir),report=await reopened.inspect(f.id);assert.equal(report.handoff.capacityStatus,'released');assert.deepEqual(ledger(f),{reservation:0,handoff:1});
 await assert.rejects(reopened.prepareCustodyHandoffResume(f.id,f.directory));assert.equal(await read(plan.target),'independent original');assert.deepEqual(ledger(f),{reservation:0,handoff:1});
});
test('recovery UI action facade verifies selected single-file handoff, rejects changed action and reports release only after receipt',nativeSingle,async t=>{
 const f=await fixture(t),report=await f.registry.inspect(f.id);
 assert.deepEqual(report.custodyHandoffActions,[{kind:'single'}]);
 const action=report.custodyHandoffActions[0],p=await f.registry.prepareCustodyAction(f.id,f.directory,action);
 assert.equal(p.noDelete,true);assert.equal(p.id,f.id);assert.equal(await read(f.custody),'independent original');
 await assert.rejects(f.registry.confirmCustodyAction(p.token,action,false));assert.deepEqual(ledger(f),{reservation:1,handoff:0});
 await assert.rejects(f.registry.confirmCustodyAction(p.token,{kind:'single-resume'},true));assert.deepEqual(ledger(f),{reservation:1,handoff:0});
 const next=await f.registry.prepareCustodyAction(f.id,f.directory,action),before=await fs.stat(f.custody,{bigint:true});
 const done=await f.registry.confirmCustodyAction(next.token,action,true);
 assert.equal(done.capacityReleased,true);assert.equal(done.completeCleanup,false);
 assert.equal((await fs.stat(done.file,{bigint:true})).ino,before.ino);assert.equal(await read(done.file),'independent original');assert.equal(await read(f.target),'independent original');
 assert.equal((await f.registry.inspect(f.id)).custodyHandoffActions,undefined);
 assert.deepEqual(ledger(f),{reservation:0,handoff:1});
 const preview=await f.registry.previewEmpty(f.id);assert.equal(preview.eligible,true);
 const clean=await f.registry.cleanupEmpty(f.id);assert.deepEqual(clean.removed,[f.item.copyRecovery.root]);assert.equal(await read(done.file),'independent original');assert.equal(await read(f.target),'independent original');
 assert.equal(await read(done.receipt).then(Boolean),true);assert.equal((await f.registry.inspect(f.id)).handoff.capacityStatus,'released');
});
test('recovery UI offers metadata-only resume after real single-file move with lost receipt',nativeSingle,async t=>{
 const f=await interruptedHandoff(t,'no-receipt'),report=await f.registry.inspect(f.id);
 assert.deepEqual(report.custodyHandoffActions,[{kind:'single-resume'}]);
 const action=report.custodyHandoffActions[0],plan=await f.registry.prepareCustodyAction(f.id,f.directory,action),before=await fs.stat(plan.target,{bigint:true});
 assert.equal(plan.noMove,true);
 const result=await f.registry.confirmCustodyAction(plan.token,action,true);
 assert.equal(result.metadataOnly,true);assert.equal(result.capacityReleased,true);assert.equal((await fs.stat(plan.target,{bigint:true})).ctimeNs,before.ctimeNs);assert.equal(await read(plan.target),'independent original');
});

test('released single-file cleanup fails closed if retained bytes changed, no journal or data removed',nativeSingle,async t=>{
 const f=await fixture(t),action=(await f.registry.inspect(f.id)).custodyHandoffActions[0],plan=await f.registry.prepareCustodyAction(f.id,f.directory,action),done=await f.registry.confirmCustodyAction(plan.token,action,true);
 await fs.appendFile(done.file,'changed outside');
 assert.equal((await f.registry.previewEmpty(f.id)).eligible,false);await assert.rejects(f.registry.cleanupEmpty(f.id));
 assert.equal(await read(done.file),'independent originalchanged outside');assert.equal(await read(f.target),'independent original');
 assert.ok((await fs.stat(path.join(f.item.copyRecovery.root,'RECOVERY.json'))).isFile());
});

test('actual Windows write-through single custody receipt response lost: resume verifies exact file and releases capacity once',{skip:process.platform!=='win32'},async t=>{
 const f=await fixture(t),handoff=require('../../src/main/custody-handoff'),windows=require('../../src/main/windows-retained-io'),write=windows.writeMarker,p=await handoff.prepareHandoff(f.registryDir,{id:f.id,directory:f.directory});
 t.mock.method(windows,'writeMarker',async(file,...args)=>{await write(file,...args);if(file.endsWith('.handoff-receipt.json'))throw Error('synthetic lost receipt ack');});
 await assert.rejects(handoff.confirmHandoff(f.registryDir,p),/lost receipt ack/);t.mock.restoreAll();
 const receipt=path.join(f.registryDir,f.id+'.handoff-receipt.json'),before=await fs.stat(receipt,{bigint:true}),body=await read(receipt);
 assert.deepEqual(ledger(f),{reservation:1,handoff:0});assert.equal(await read(p.target),'independent original');await assert.rejects(fs.access(f.custody));
 const reopened=configureRecoveryRegistry(f.registryDir),next=await reopened.prepareCustodyHandoffResume(f.id,f.directory);const done=await reopened.confirmCustodyHandoffResume(next.token,true);
 assert.equal(done.metadataOnly,true);assert.equal(done.capacityReleased,true);assert.equal((await fs.stat(receipt,{bigint:true})).ino,before.ino);assert.equal(await read(receipt),body);assert.equal(await read(done.file),'independent original');assert.equal(await read(f.target),'independent original');assert.deepEqual(ledger(f),{reservation:0,handoff:1});
});
