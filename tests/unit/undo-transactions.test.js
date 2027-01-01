'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const filesystem=require('../../src/main/filesystem'),quarantine=require('../../src/main/private-quarantine');
const {execute}=require('../../src/main/organizer'),{finalizeVerifiedCopy}=require('../../src/main/verified-copy'),{undo,persistUndoHistory}=require('../../src/main/undo');
const {configureRecoveryRegistry,inspectRecoveryTransaction,prepareRecoveryCopy,confirmRecoveryCopy}=require('../../src/main/recovery-registry');
async function fixture(t,action='copy',directory=false){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'undo-transaction-'));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const source=path.join(root,'source'),target=path.join(root,'out','target');
 if(directory){await fs.mkdir(path.join(source,'empty'),{recursive:true});await fs.writeFile(path.join(source,'a.txt'),'original');}
 else await fs.writeFile(source,'original');
 configureRecoveryRegistry(path.join(root,'registry'));const item=await execute({source,target,action,directory});await finalizeVerifiedCopy(item);
 return {root,source,target,item,read:file=>fs.readFile(directory?path.join(file,'a.txt'):file,'utf8')};
}
test('copy undo retains isolated copy after actual history save, not public target',async t=>{
 const f=await fixture(t),unlink=filesystem.unlink;
 t.mock.method(filesystem,'unlink',async(file,...args)=>{assert.notEqual(file,f.target);assert.notEqual(file,f.source);return unlink(file,...args);});
 t.mock.method(filesystem,'rm',async()=>assert.fail('no public recursive removal'));
 const result=await undo(f.item),r=result.undoRecovery;
 assert.ok(result.undoneAt&&r.id);assert.equal(r.kind,'copy');assert.equal(await f.read(f.source),'original');assert.equal(await f.read(r.quarantined),'original');await assert.rejects(fs.access(f.target));
 const record=await inspectRecoveryTransaction(r.id);assert.equal(record.operation,'retire-copy');assert.equal(record.phase,'source-cleanup-finished');assert.ok(record.copyCandidates.some(c=>c.key==='quarantined'));
 let saved=false;await persistUndoHistory({save:async()=>{assert.equal(await f.read(r.quarantined),'original');saved=true;}},[result]);
 assert.ok(saved);assert.ok((await fs.stat(r.root)).isDirectory());assert.equal(await f.read(f.source),'original');assert.equal(await f.read(r.quarantined),'original');assert.equal((await inspectRecoveryTransaction(r.id)).phase,'cleanup-pending');
 if(process.platform==='linux'){assert.equal(await f.read(r.custody),'original');assert.notEqual((await fs.stat(r.custody)).ino,(await fs.stat(r.quarantined)).ino);}
});
test('copy undo with failed history write retains quarantined archive and good source',async t=>{
 const f=await fixture(t),result=await undo(f.item),r=result.undoRecovery;
 await assert.rejects(persistUndoHistory({save:async()=>{throw Error('synthetic history disk full');}},[result]),/synthetic history disk full/);
 assert.equal(await f.read(f.source),'original');assert.equal(await f.read(r.quarantined),'original');assert.equal((await inspectRecoveryTransaction(r.id)).phase,'source-cleanup-finished');
});
test('copy undo does not delete sole or older version after source removal or editing',async t=>{
 const f=await fixture(t);await fs.writeFile(f.source,'new version');await assert.rejects(undo(f.item),/内容已变化/);assert.equal(await f.read(f.target),'original');
 await fs.unlink(f.source);await assert.rejects(undo(f.item),/原件缺失/);assert.equal(await f.read(f.target),'original');
});
test('public competitor replacing archive during isolation is retained for recovery, never deleted',async t=>{
 const f=await fixture(t),move=quarantine.moveExclusive;let stash,calls=0,recovery;
 const compete=async(from,to)=>{if(from===f.target){calls++;stash=to;await fs.rename(from,path.join(f.root,'prior'));await fs.writeFile(from,'competitor');}};
 if(process.platform==='linux'){
  const handoff=require('../../src/main/custody-handoff'),bound=handoff.moveBound;
  t.mock.method(handoff,'moveBound',async plan=>{await compete(plan.source,plan.target);return bound(plan);});
 }else t.mock.method(quarantine,'moveExclusive',async(from,to)=>{await compete(from,to);return move(from,to);});
 await assert.rejects(undo(f.item),e=>{recovery=e.retainedTarget;return e.code==='SOURCE_CLEANUP_FAILED'&&!!recovery;});
 assert.equal(calls,1);assert.equal(await f.read(f.source),'original');assert.equal(await f.read(path.join(f.root,'prior')),'original');assert.equal(await f.read(f.target),'competitor');
 if(process.platform==='linux'){await assert.rejects(fs.access(stash));assert.equal(await f.read(path.join(recovery,'custody')),'original');}
 else assert.equal(await f.read(stash),'competitor');
});
test('after undo history save, witness edit preserves isolated bytes and offers real recovery export',async t=>{
 const f=await fixture(t),result=await undo(f.item),r=result.undoRecovery;
 await persistUndoHistory({save:async()=>{await fs.writeFile(f.source,'new version');}},[result]);
 assert.equal(await f.read(r.quarantined),'original');assert.equal(await f.read(f.source),'new version');assert.equal((await inspectRecoveryTransaction(r.id)).phase,'cleanup-pending');
 const out=path.join(f.root,'manual');await fs.mkdir(out);const plan=await prepareRecoveryCopy(r.id,'quarantined',out),saved=await confirmRecoveryCopy(plan.token);assert.equal(await fs.readFile(saved.file,'utf8'),'original');
});
test('directory copy undo quarantines whole independent tree and retains after saved history',async t=>{
 const f=await fixture(t,'copy',true),result=await undo(f.item),r=result.undoRecovery;
 assert.equal(await f.read(r.quarantined),'original');assert.deepEqual(await fs.readdir(path.join(r.quarantined,'empty')),[]);assert.equal(await f.read(f.source),'original');await assert.rejects(fs.access(f.target));
 await persistUndoHistory({save:async()=>{}},[result]);assert.ok((await fs.stat(r.root)).isDirectory());assert.equal(await f.read(f.source),'original');assert.equal(await f.read(r.quarantined),'original');assert.deepEqual(await fs.readdir(path.join(r.quarantined,'empty')),[]);assert.equal((await inspectRecoveryTransaction(r.id)).phase,'cleanup-pending');
});
test('move undo retains reverse transaction and finalizes it after history persistence',async t=>{
 const f=await fixture(t,'move'),result=await undo(f.item),r=result.undoRecovery;
 assert.equal(r.kind,'move');assert.ok(r.copyRecovery.id);assert.equal(await f.read(f.source),'original');await assert.rejects(fs.access(f.target));assert.equal(await f.read(r.copyRecovery.quarantined),'original');
 await assert.rejects(persistUndoHistory({save:async()=>{throw Error('history pending');}},[result]),/history pending/);assert.equal(await f.read(r.copyRecovery.quarantined),'original');
 await persistUndoHistory({save:async()=>{}},[result]);assert.ok((await fs.stat(r.copyRecovery.root)).isDirectory());assert.equal(await f.read(r.copyRecovery.quarantined),'original');assert.equal(await f.read(f.source),'original');
 if(['linux','darwin'].includes(process.platform)){assert.notEqual((await fs.stat(r.copyRecovery.quarantined)).ino,(await fs.stat(f.source)).ino);assert.equal((await inspectRecoveryTransaction(r.copyRecovery.id)).phase,'custody-retained');}
 else{assert.ok((await fs.stat(r.copyRecovery.sourceRoot)).isDirectory());assert.equal((await inspectRecoveryTransaction(r.copyRecovery.id)).phase,'cleanup-pending');}
});
test('directory move undo preserves reverse original until history and handles empty directories',async t=>{
 const f=await fixture(t,'move',true),result=await undo(f.item),r=result.undoRecovery;
 assert.equal(r.kind,'move');assert.equal(r.copyRecovery.directory,true);assert.equal(await f.read(f.source),'original');assert.equal(await f.read(r.copyRecovery.quarantined),'original');await assert.rejects(fs.access(f.target));
 await persistUndoHistory({save:async()=>{}},[result]);assert.ok((await fs.stat(r.copyRecovery.root)).isDirectory());assert.ok((await fs.stat(r.copyRecovery.sourceRoot)).isDirectory());assert.deepEqual(await fs.readdir(path.join(f.source,'empty')),[]);assert.deepEqual(await fs.readdir(path.join(r.copyRecovery.quarantined,'empty')),[]);assert.equal(await f.read(r.copyRecovery.quarantined),'original');assert.equal(await f.read(f.source),'original');assert.equal((await inspectRecoveryTransaction(r.copyRecovery.id)).phase,'cleanup-pending');
});
test('Linux copy undo refuses original ancestor substitution at native entry and preserves independent custody',{skip:process.platform!=='linux'},async t=>{
 const f=await fixture(t),handoff=require('../../src/main/custody-handoff'),move=handoff.moveBound;
 let displaced,privateRoot,calls=0;
 t.mock.method(handoff,'moveBound',async plan=>{
  calls++;privateRoot=plan.directory;
  displaced=f.root+'-ancestor';t.after(()=>fs.rm(displaced,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
  const before=await fs.stat(path.dirname(f.target),{bigint:true}),privateBefore=await fs.stat(privateRoot,{bigint:true});
  await fs.rename(f.root,displaced);await fs.mkdir(f.root);
  await fs.rename(path.join(displaced,'out'),path.join(f.root,'out'));await fs.rename(path.join(displaced,'source'),f.source);
  assert.equal((await fs.stat(path.dirname(f.target),{bigint:true})).ino,before.ino);
  assert.equal((await fs.stat(privateRoot,{bigint:true})).ino,privateBefore.ino);
  return move(plan);
 });
 await assert.rejects(undo(f.item),{code:'SOURCE_CLEANUP_FAILED'});assert.equal(calls,1);
 assert.equal(await f.read(f.target),'original');await assert.rejects(fs.access(path.join(privateRoot,'original')));
 assert.equal(await f.read(path.join(privateRoot,'custody')),'original');assert.equal(await f.read(f.source),'original');
});
