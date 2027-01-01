'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{DatabaseSync}=require('node:sqlite');
const {execute}=require('../../src/main/organizer'),{finalizeVerifiedCopy}=require('../../src/main/verified-copy'),{undo,persistUndoHistory}=require('../../src/main/undo'),{configureRecoveryRegistry,prepareRecoveryCopy,confirmRecoveryCopy}=require('../../src/main/recovery-registry'),multipart=require('../../src/main/custody-multipart-handoff');
const linux={skip:process.platform!=='linux'},cross={skip:process.platform!=='linux'||!process.env.HAZEL_CROSS_VOLUME_TEST_ROOT};
async function fixture(t,secondVolume=false){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'retire-v4-handoff-')),out=secondVolume?await fs.mkdtemp(path.join(process.env.HAZEL_CROSS_VOLUME_TEST_ROOT,'retire-v4-other-')):root;
 t.after(async()=>{if(out!==root)await fs.rm(out,{recursive:true,force:true});await fs.rm(root,{recursive:true,force:true});});
 const source=path.join(root,'source'),target=path.join(out,'candidate'),folder=path.join(root,'registry'),directory=path.join(out,'retention');
 await fs.mkdir(directory);await fs.writeFile(source,'historical original');const registry=configureRecoveryRegistry(folder),item=await execute({source,target,action:'copy'});await finalizeVerifiedCopy(item);
 const handle=await fs.open(target,'r+');t.after(()=>handle.close());const result=await undo(item),d=result.undoRecovery;
 await persistUndoHistory({save:async()=>{const h=await fs.open(path.join(root,'history.json'),'wx');try{await h.writeFile(JSON.stringify(result));await h.sync();}finally{await h.close();}}},[result]);
 return {root,out,source,target,directory,folder,registry,handle,d,id:d.id};
}
function count(f){const db=new DatabaseSync(path.join(f.folder,'.move-custody-capacity.sqlite'),{readOnly:true});try{return db.prepare('SELECT count(*) n FROM reservations WHERE id=?').get(f.id).n;}finally{db.close();}}
const movePart=async(f,role,resume=false)=>{const p=await f.registry.prepareCustodyPart(f.id,f.directory,role,resume,[],4);assert.equal(p.custodyVersion,4);return f.registry.confirmCustodyPart(p.token,true,p.historicalStatus);};
const statuses=p=>Object.fromEntries(p.parts.map(x=>[x.role,x.historicalStatus]));
test('explicit v4 dual handoff distinguishes original candidate Q from witness and transfers capacity once',linux,async t=>{
 const f=await fixture(t),cstat=await fs.stat(f.d.custody,{bigint:true}),qstat=await fs.stat(f.d.quarantined,{bigint:true});
 await assert.rejects(f.registry.prepareCustodyPart(f.id,f.directory,'custody'),/多件保管/);
 await assert.rejects(f.registry.prepareCustodyPart(f.id,f.directory,'quarantined',false,[],4),/先完成明确移交/);
 const exportDir=path.join(f.root,'export');await fs.mkdir(exportDir);const p=await prepareRecoveryCopy(f.id,'custody',exportDir),saved=await confirmRecoveryCopy(p.token);assert.equal(await fs.readFile(saved.file,'utf8'),'historical original');
 const c=await movePart(f,'custody');assert.equal((await fs.stat(c.file,{bigint:true})).ino,cstat.ino);assert.equal(count(f),1);
 await fs.unlink(f.source);await f.handle.truncate(0);await f.handle.writeFile('changed candidate bytes');await f.handle.sync();
 const qPreview=await f.registry.prepareCustodyPart(f.id,f.directory,'quarantined',false,[],4);assert.equal(qPreview.historicalStatus,'current-bytes-only');await assert.rejects(f.registry.confirmCustodyPart(qPreview.token,true,'historical-content-matches'),/内容类别/);
 const q=await movePart(f,'quarantined');assert.equal((await fs.stat(q.file,{bigint:true})).ino,qstat.ino);assert.notEqual(qstat.ino,cstat.ino);assert.equal(await fs.readFile(q.file,'utf8'),'changed candidate bytes');assert.equal(count(f),1);
 const total=await f.registry.prepareCustodyTotal(f.id,f.directory,[],4);assert.equal(total.custodyVersion,4);assert.deepEqual(statuses(total),{custody:'historical-content-matches',quarantined:'current-bytes-only'});assert.equal(total.noMove,true);assert.equal(total.noDelete,true);
 const before=[await fs.stat(c.file,{bigint:true}),await fs.stat(q.file,{bigint:true})];await assert.rejects(f.registry.confirmCustodyTotal(total.token,false,statuses(total)),/明确确认/);
 const next=await f.registry.prepareCustodyTotal(f.id,f.directory,[],4),done=await f.registry.confirmCustodyTotal(next.token,true,statuses(next));
 assert.equal(done.capacityReleased,true);assert.equal(done.completeCleanup,false);assert.equal(count(f),0);
 const after=[await fs.stat(c.file,{bigint:true}),await fs.stat(q.file,{bigint:true})];assert.deepEqual(before.map(x=>[x.ino,x.ctimeNs]),after.map(x=>[x.ino,x.ctimeNs]));
 assert.deepEqual(await fs.readdir(f.d.root),['RECOVERY.json']);assert.equal(await fs.readFile(c.file,'utf8'),'historical original');assert.equal(await fs.readFile(q.file,'utf8'),'changed candidate bytes');
 const report=await configureRecoveryRegistry(f.folder).inspect(f.id);assert.equal(report.multipartHandoff.capacityStatus,'released');assert.equal(report.multipartHandoff.parts.filter(x=>x.status==='acknowledged').length,2);
 await assert.rejects(f.registry.prepareCustodyTotal(f.id,f.directory,[],4));
});
test('v4 candidate-volume handoff works even when original witness is on another real volume',cross,async t=>{
 const f=await fixture(t,true);assert.notEqual((await fs.stat(f.source)).dev,(await fs.stat(f.d.custody)).dev);
 const c=await movePart(f,'custody'),q=await movePart(f,'quarantined'),p=await f.registry.prepareCustodyTotal(f.id,f.directory,[],4),done=await f.registry.confirmCustodyTotal(p.token,true,statuses(p));
 assert.equal(done.capacityReleased,true);assert.equal(await fs.readFile(c.file,'utf8'),'historical original');assert.equal(await fs.readFile(q.file,'utf8'),'historical original');assert.equal(await fs.readFile(f.source,'utf8'),'historical original');
});
test('v4 partial receipt failure requires explicit metadata-only resume before later role and sum',linux,async t=>{
 const f=await fixture(t),p=await multipart.preparePart(f.folder,{id:f.id,directory:f.directory,role:'custody',custodyVersion:4});
 const open=fs.open;t.mock.method(fs,'open',async(file,...args)=>{if(String(file).endsWith('.handoff-custody-receipt.json'))throw Error('synthetic v4 receipt failure');return open(file,...args);});
 await assert.rejects(multipart.confirmPart(f.folder,p),/receipt failure/);t.mock.restoreAll();
 const before=await fs.stat(p.target,{bigint:true});await assert.rejects(f.registry.prepareCustodyPart(f.id,f.directory,'quarantined',false,[],4));
 const resumed=await movePart(f,'custody',true),after=await fs.stat(p.target,{bigint:true});assert.equal(resumed.metadataOnly,true);assert.equal(before.ino,after.ino);assert.equal(before.ctimeNs,after.ctimeNs);assert.equal(count(f),1);
 const q=await movePart(f,'quarantined'),total=await f.registry.prepareCustodyTotal(f.id,f.directory,[],4);assert.equal(count(f),1);
 const complete=await f.registry.confirmCustodyTotal(total.token,true,statuses(total));assert.equal(complete.capacityReleased,true);assert.equal(await fs.readFile(q.file,'utf8'),'historical original');
});
test('v4 total refuses extra private load and changed Q after preview without releasing reservation',linux,async t=>{
 for(const kind of ['extra','Q'])await t.test(kind,async sub=>{
  const f=await fixture(sub);const c=await movePart(f,'custody'),q=await movePart(f,'quarantined'),p=await f.registry.prepareCustodyTotal(f.id,f.directory,[],4);
  if(kind==='extra')await fs.writeFile(path.join(f.d.root,'arrival'),'new payload');else await f.handle.writeFile('external edit');
  await assert.rejects(f.registry.confirmCustodyTotal(p.token,true,statuses(p)));assert.equal(count(f),1);assert.equal(await fs.readFile(c.file,'utf8'),'historical original');assert.ok(await fs.readFile(q.file,'utf8'));
 });
});
test('v4 durable total receipt can resume after SQL failure and lost commit acknowledgement cannot replay',linux,async t=>{
 for(const afterCommit of [false,true])await t.test(String(afterCommit),async sub=>{
  const f=await fixture(sub),c=await movePart(f,'custody'),q=await movePart(f,'quarantined'),plan=await multipart.prepareTotal(f.folder,{id:f.id,directory:f.directory,custodyVersion:4}),capacity=require('../../src/main/move-custody-capacity'),release=capacity.releaseMultipartHandoff;
  sub.mock.method(capacity,'releaseMultipartHandoff',(...args)=>{if(afterCommit)release(...args);throw Error('synthetic total receipt interruption');});
  await assert.rejects(multipart.confirmTotal(f.folder,plan),/receipt interruption/);sub.mock.restoreAll();
  const receipt=path.join(f.folder,f.id+'.handoff-total-receipt.json'),before=await fs.stat(receipt,{bigint:true}),body=await fs.readFile(receipt),reopened=configureRecoveryRegistry(f.folder),report=await reopened.inspect(f.id);
  assert.equal(count(f),afterCommit?0:1);assert.equal(report.multipartHandoff.capacityStatus,afterCommit?'released':'retained');
  if(afterCommit)await assert.rejects(reopened.prepareCustodyTotal(f.id,f.directory,[],4));
  else{const next=await reopened.prepareCustodyTotal(f.id,f.directory,[],4);assert.equal((await reopened.confirmCustodyTotal(next.token,true,statuses(next))).capacityReleased,true);}
  const actual=await fs.stat(receipt,{bigint:true});assert.equal(before.ino,actual.ino);assert.equal(before.ctimeNs,actual.ctimeNs);assert.deepEqual(body,await fs.readFile(receipt));assert.equal(count(f),0);assert.equal(await fs.readFile(c.file,'utf8'),'historical original');assert.equal(await fs.readFile(q.file,'utf8'),'historical original');
 });
});
test('v4 Q requires original candidate inode even with byte-identical replacement from witness',linux,async t=>{
 const f=await fixture(t),c=await movePart(f,'custody'),displaced=path.join(f.out,'displaced');
 await fs.rename(f.d.quarantined,displaced);await fs.copyFile(f.source,f.d.quarantined);
 await assert.rejects(f.registry.prepareCustodyPart(f.id,f.directory,'quarantined',false,[],4),/隔离来源身份/);
 assert.equal(count(f),1);assert.equal(await fs.readFile(c.file,'utf8'),'historical original');assert.equal(await fs.readFile(displaced,'utf8'),'historical original');assert.equal(await fs.readFile(f.d.quarantined,'utf8'),'historical original');
});
test('recovery UI v4 action binds exact role/version and keeps both files after final confirmation',linux,async t=>{
 const f=await fixture(t),actions=async()=> (await f.registry.inspect(f.id)).custodyHandoffActions;
 assert.deepEqual(await actions(),[{kind:'part',role:'custody',custodyVersion:4}]);
 let action=(await actions())[0],p=await f.registry.prepareCustodyAction(f.id,f.directory,action);
 await assert.rejects(f.registry.confirmCustodyAction(p.token,{kind:'part',role:'custody'},true,p.historicalStatus));assert.equal(count(f),1);
 p=await f.registry.prepareCustodyAction(f.id,f.directory,action);const c=await f.registry.confirmCustodyAction(p.token,action,true,p.historicalStatus);
 action=(await actions())[0];assert.equal(action.role,'quarantined');p=await f.registry.prepareCustodyAction(f.id,f.directory,action);
 const q=await f.registry.confirmCustodyAction(p.token,action,true,p.historicalStatus);assert.equal(count(f),1);
 action=(await actions())[0];assert.deepEqual(action,{kind:'total',custodyVersion:4});p=await f.registry.prepareCustodyAction(f.id,f.directory,action);
 const result=await f.registry.confirmCustodyAction(p.token,action,true,statuses(p));assert.equal(result.capacityReleased,true);assert.equal(count(f),0);
 assert.equal(await fs.readFile(c.file,'utf8'),'historical original');assert.equal(await fs.readFile(q.file,'utf8'),'historical original');assert.equal(await fs.readFile(f.source,'utf8'),'historical original');assert.equal(await actions(),undefined);
 assert.equal((await f.registry.previewEmpty(f.id)).eligible,true);const clean=await f.registry.cleanupEmpty(f.id);assert.deepEqual(clean.removed,[f.d.root]);assert.equal(await fs.readFile(c.file,'utf8'),'historical original');assert.equal(await fs.readFile(q.file,'utf8'),'historical original');assert.equal(count(f),0);
});
