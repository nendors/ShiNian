'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{DatabaseSync}=require('node:sqlite');
const files=require('../../src/main/filesystem'),{execute}=require('../../src/main/organizer'),{finalizeVerifiedCopy}=require('../../src/main/verified-copy'),{undo,persistUndoHistory}=require('../../src/main/undo'),{configureRecoveryRegistry,inspectRecoveryTransaction,prepareRecoveryCopy,confirmRecoveryCopy}=require('../../src/main/recovery-registry');
const linux={skip:process.platform!=='linux'};
async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'retire-custody-')),source=path.join(root,'source'),target=path.join(root,'target'),folder=path.join(root,'registry');
 t.after(()=>fs.rm(root,{recursive:true,force:true}));await fs.writeFile(source,'original');
 const registry=configureRecoveryRegistry(folder),item=await execute({source,target,action:'copy'});await finalizeVerifiedCopy(item);return {root,source,target,folder,registry,item};
}
function reserved(folder,id){const db=new DatabaseSync(path.join(folder,'.move-custody-capacity.sqlite'),{readOnly:true});try{return db.prepare('SELECT bytes,digest FROM reservations WHERE id=?').get(id);}finally{db.close();}}
test('v4 regular copy undo durably reserves, preserves independent C and original Q; recovery export survives public witness and old handle changes',linux,async t=>{
 const f=await fixture(t),original=await fs.stat(f.target,{bigint:true}),handle=await fs.open(f.target,'r+');t.after(()=>handle.close());
 const out=await undo(f.item),d=out.undoRecovery;
 assert.equal(d.custodyVersion,4);const c=await fs.stat(d.custody,{bigint:true}),q=await fs.stat(d.quarantined,{bigint:true});assert.equal(q.ino,original.ino);assert.notEqual(c.ino,q.ino);assert.equal(c.nlink,1n);assert.equal(q.nlink,1n);
 assert.equal(reserved(f.folder,d.id).bytes,2*(Number(original.size)+256*1024*1024));assert.ok(reserved(f.folder,d.id).digest);
 await persistUndoHistory({save:async()=>{}},[out]);let tx=await inspectRecoveryTransaction(d.id);assert.equal(tx.phase,'cleanup-pending');assert.ok(tx.events.some(e=>e.phase==='custody-retained'));assert.equal(tx.custody.reservedBytes,d.custodyBytes);assert.ok(tx.copyCandidates.some(x=>x.key==='custody'));
 await fs.unlink(f.source);await handle.writeFile('changed!');await handle.sync();assert.equal(await fs.readFile(d.custody,'utf8'),'original');
 const destination=path.join(f.root,'export');await fs.mkdir(destination);const plan=await prepareRecoveryCopy(d.id,'custody',destination),saved=await confirmRecoveryCopy(plan.token);assert.equal(await fs.readFile(saved.file,'utf8'),'original');
 assert.equal(reserved(f.folder,d.id).bytes,d.custodyBytes);await assert.rejects(f.registry.prepareCustodyPart(d.id,destination,'custody'),/多件保管/);
});
test('v4 durable custody confirmation failure preserves candidate and reservation before isolation',linux,async t=>{
 const f=await fixture(t),mark=f.registry.mark.bind(f.registry);let id;
 t.mock.method(f.registry,'mark',async(i,phase,detail)=>{if(phase==='custody-verified'){id=i;throw Error('synthetic custody journal failure');}return mark(i,phase,detail);});
 await assert.rejects(undo(f.item),{code:'SOURCE_CLEANUP_FAILED'});assert.equal(await fs.readFile(f.target,'utf8'),'original');
 const tx=await inspectRecoveryTransaction(id);assert.equal(tx.phase,'recovery-required');assert.equal(tx.locations.custody.status,'present');assert.equal(await fs.readFile(tx.locations.custody.file,'utf8'),'original');assert.ok(reserved(f.folder,id));assert.equal(tx.custody.verified,false);
});
test('v4 capacity cap rejects before candidate isolation and no private directory is created',linux,async t=>{
 const f=await fixture(t),ledger=require('../../src/main/move-custody-capacity'),reserve=ledger.reserveCustody;
 let hit=false;t.mock.method(ledger,'reserveCustody',(...args)=>{hit=true;return reserve(args[0],args[1],ledger.MAX_BYTES+1,args[3]);});
 const rootBefore=(await fs.readdir(f.root)).sort();await assert.rejects(undo(f.item),{code:'MOVE_CUSTODY_CAPACITY'});assert.ok(hit);assert.equal(await fs.readFile(f.target,'utf8'),'original');assert.deepEqual((await fs.readdir(f.root)).sort(),rootBefore);
});
test('v4 original candidate replacement at kernel entry preserves both competitors and historical independent C',linux,async t=>{
 const f=await fixture(t),move=require('../../src/main/custody-handoff'),original=move.moveBound;
 t.mock.method(move,'moveBound',async plan=>{await fs.rename(f.target,path.join(f.root,'previous'));await fs.writeFile(f.target,'replacement',{flag:'wx'});return original(plan);});
 await assert.rejects(undo(f.item),{code:'SOURCE_CLEANUP_FAILED'});assert.equal(await fs.readFile(f.target,'utf8'),'replacement');assert.equal(await fs.readFile(path.join(f.root,'previous'),'utf8'),'original');
 const tx=(await f.registry.list()).transactions.find(x=>x.operation==='retire-copy');assert.ok(tx.custody.verified);assert.equal(await fs.readFile(tx.locations.custody.file,'utf8'),'original');assert.ok(reserved(f.folder,tx.id));
});
test('v4 and existing v2 share real admission cap and do not allocate a new root when exhausted',linux,async t=>{
 const f=await fixture(t),nativeSource=path.join(f.root,'native-source'),nativeTarget=path.join(f.root,'native-target');await fs.writeFile(nativeSource,'native');
 const movement=await execute({source:nativeSource,target:nativeTarget,action:'move'});assert.equal(movement.copyRecovery.custodyVersion,2);
 for(let i=0;i<7;i++){
  const target=path.join(f.root,'copy-'+i),item=await execute({source:f.source,target,action:'copy'});await finalizeVerifiedCopy(item);const result=await undo(item);assert.equal(result.undoRecovery.custodyVersion,4);
 }
 const db=new DatabaseSync(path.join(f.folder,'.move-custody-capacity.sqlite'),{readOnly:true});try{const row=db.prepare('SELECT count(*) count,sum(bytes) bytes FROM reservations').get();assert.equal(row.count,8);assert.ok(row.bytes<4*1024*1024*1024&&row.bytes+2*(8+256*1024*1024)>4*1024*1024*1024);}finally{db.close();}
 const target=path.join(f.root,'blocked-copy'),item=await execute({source:f.source,target,action:'copy'});await finalizeVerifiedCopy(item);const before=(await fs.readdir(f.root)).sort();
 await assert.rejects(undo(item),{code:'MOVE_CUSTODY_CAPACITY'});assert.deepEqual((await fs.readdir(f.root)).sort(),before);assert.equal(await fs.readFile(target,'utf8'),'original');
});
test('v4 history save failure leaves both private identities and original witness intact without fake receipt',linux,async t=>{
 const f=await fixture(t),item=await undo(f.item),d=item.undoRecovery;
 await assert.rejects(persistUndoHistory({save:async()=>{throw Error('synthetic disk full');}},[item]),/disk full/);
 const tx=await inspectRecoveryTransaction(d.id);assert.equal(tx.phase,'source-cleanup-finished');assert.equal(tx.events.some(e=>e.phase==='custody-retained'),false);
 for(const x of [d.custody,d.quarantined,f.source])assert.equal(await fs.readFile(x,'utf8'),'original');
 assert.ok(reserved(f.folder,d.id));await assert.rejects(fs.access(f.target));
});
test('v4 record cannot masquerade as legacy custody, overstate shared payload, or map C to original Q',linux,async t=>{
 const f=await fixture(t),item=await undo(f.item),d=item.undoRecovery;
 const r=JSON.parse(await fs.readFile(path.join(f.folder,d.id+'.json'),'utf8')),format=require('../../src/main/recovery-format');
 assert.equal(format.validateRecord(r,d.id).custodyVersion,4);
 for(const changes of [{custodyVersion:1},{custodyVersion:2},{custodyVersion:3},{recycle:true},{custody:r.quarantined},{custodyBytes:r.custodyBytes-1},{previousProof:r.sourceProof}]){
  assert.throws(()=>format.validateRecord({...r,...changes},d.id));
 }
 assert.throws(()=>require('../../src/main/move-custody-capacity').partLedger(f.folder,d.id,'custody'),/未核验/);
 assert.equal(reserved(f.folder,d.id).bytes,d.custodyBytes);
});
