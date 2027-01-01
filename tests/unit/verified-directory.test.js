'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const filesystem=require('../../src/main/filesystem'),quarantine=require('../../src/main/private-quarantine');
const {execute}=require('../../src/main/organizer'),{finalizeVerifiedCopy}=require('../../src/main/verified-copy');
const {configureRecoveryRegistry,inspectRecoveryTransaction}=require('../../src/main/recovery-registry');
async function fixture(t,cross=false){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'verified-dir-')),cleanups=[];
 t.after(async()=>{try{for(const fn of cleanups.reverse())await fn();}finally{await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});}});
 let out=path.join(root,'out');if(cross){out=await fs.mkdtemp(path.join(process.env.HAZEL_CROSS_VOLUME_TEST_ROOT,'dir-cross-'));cleanups.push(()=>fs.rm(out,{recursive:true,force:true,maxRetries:5,retryDelay:100}));assert.notEqual((await fs.stat(root)).dev,(await fs.stat(out)).dev);}
 const source=path.join(root,'source'),target=path.join(out,'target');
 await fs.mkdir(path.join(source,'nested','empty'),{recursive:true});await fs.writeFile(path.join(source,'a.txt'),'alpha');await fs.writeFile(path.join(source,'nested','b.txt'),'beta');
 configureRecoveryRegistry(path.join(root,'registry'));
 return {root,source,target,cleanup:fn=>cleanups.push(fn),item:{source,target,directory:true,action:'move'}};
}
const read=(folder,file='a.txt')=>fs.readFile(path.join(folder,file),'utf8');
test('directory copy stages the complete tree and native exclusive publication preserves empty directory and original',async t=>{
 const f=await fixture(t),move=quarantine.moveExclusive;
 t.mock.method(quarantine,'moveExclusive',async(from,to)=>{assert.equal(to,f.target);assert.equal(await read(from),'alpha');assert.equal(await read(from,'nested/b.txt'),'beta');await assert.rejects(fs.access(to));return move(from,to);});
 const result=await execute({...f.item,action:'copy'}),data=result.copyRecovery;
 assert.ok(data.directory&&data.id);assert.equal(await read(f.source),'alpha');assert.equal(await read(f.target,'nested/b.txt'),'beta');assert.deepEqual(await fs.readdir(path.join(f.target,'nested','empty')),[]);
 const record=await inspectRecoveryTransaction(data.id);assert.equal(record.operation,'verified-copy');assert.equal(record.locations.target.kind,'directory');assert.equal(record.phase,'target-installed');
 await finalizeVerifiedCopy(result);assert.equal((await inspectRecoveryTransaction(data.id)).phase,'completed');await assert.rejects(fs.access(data.root));
});
test('directory move keeps independent quarantined tree until history and never calls public recursive rm',async t=>{
 const f=await fixture(t);t.mock.method(filesystem,'rm',async()=>assert.fail('must not call recursive rm'));
 const result=await execute(f.item),d=result.copyRecovery;
 assert.equal(await read(f.target),'alpha');assert.equal(await read(d.quarantined,'nested/b.txt'),'beta');assert.notEqual((await fs.stat(f.target,{bigint:true})).ino,(await fs.stat(d.quarantined,{bigint:true})).ino);await assert.rejects(fs.access(f.source));
 assert.equal((await inspectRecoveryTransaction(d.id)).phase,'source-cleanup-finished');
 const final=await finalizeVerifiedCopy(result);assert.equal(final.retained,true);assert.equal(final.complete,false);assert.equal(result.directoryRetained,true);assert.ok((await fs.stat(d.sourceRoot)).isDirectory());assert.ok((await fs.stat(d.root)).isDirectory());assert.equal(await read(d.quarantined,'nested/b.txt'),'beta');assert.equal(await read(f.target,'nested/b.txt'),'beta');assert.equal((await inspectRecoveryTransaction(d.id)).phase,'cleanup-pending');
});
test('empty competing directory arriving at publish cannot be overwritten or populated',async t=>{
 const f=await fixture(t),move=quarantine.moveExclusive;let staged;
 t.mock.method(quarantine,'moveExclusive',async(from,to)=>{if(to===f.target){staged=from;await fs.mkdir(to);}return move(from,to);});
 await assert.rejects(execute(f.item),{code:'SOURCE_CLEANUP_FAILED'});
 assert.deepEqual(await fs.readdir(f.target),[]);assert.equal(await read(f.source),'alpha');assert.equal(await read(staged),'alpha');
});
test('competing private stage is not populated or deleted',async t=>{
 const f=await fixture(t),write=filesystem.writeFile;let staged;
 t.mock.method(filesystem,'writeFile',async(file,data,options)=>{const r=await write(file,data,options);if(path.basename(file)==='RECOVERY.json'){staged=path.join(path.dirname(file),'incoming');await fs.mkdir(staged);await fs.writeFile(path.join(staged,'rival'),'untouched');}return r;});
 await assert.rejects(execute(f.item),{code:'SOURCE_CLEANUP_FAILED'});assert.deepEqual(await fs.readdir(staged),['rival']);assert.equal(await read(staged,'rival'),'untouched');assert.equal(await read(f.source),'alpha');await assert.rejects(fs.access(f.target));
});
test('source child added during isolation is preserved, not blindly removed',async t=>{
 const f=await fixture(t),move=quarantine.moveExclusive;let isolated;
 t.mock.method(quarantine,'moveExclusive',async(from,to)=>{if(from===f.source){isolated=to;await fs.writeFile(path.join(from,'new'),'arrival');}return move(from,to);});
 await assert.rejects(execute(f.item),{code:'SOURCE_CLEANUP_FAILED'});assert.equal(await read(f.target),'alpha');assert.equal(await read(isolated,'new'),'arrival');assert.equal(await read(isolated),'alpha');
});
test('target changed after successful move: full original kept for manual recovery',async t=>{
 const f=await fixture(t),result=await execute(f.item),d=result.copyRecovery;
 await fs.writeFile(path.join(f.target,'a.txt'),'edited');await finalizeVerifiedCopy(result);
 assert.equal(await read(f.target),'edited');assert.equal(await read(d.quarantined),'alpha');assert.equal(await read(d.quarantined,'nested/b.txt'),'beta');assert.equal((await inspectRecoveryTransaction(d.id)).phase,'cleanup-pending');
});
test('new child in quarantined original after source isolation prevents unsafe cleanup',async t=>{
 const f=await fixture(t),result=await execute(f.item),d=result.copyRecovery;
 await fs.writeFile(path.join(d.quarantined,'surprise'),'new bytes');await finalizeVerifiedCopy(result);
 assert.equal(await read(d.quarantined,'surprise'),'new bytes');assert.equal(await read(d.quarantined),'alpha');assert.equal((await inspectRecoveryTransaction(d.id)).phase,'cleanup-pending');
});
test('nested symlink or junction stops directory copy before any target is installed',async t=>{
 const f=await fixture(t),outside=path.join(f.root,'outside');await fs.mkdir(outside);
 await fs.writeFile(path.join(outside,'private.txt'),'outside');await fs.symlink(outside,path.join(f.source,'linked'),process.platform==='win32'?'junction':'dir');
 await assert.rejects(execute(f.item),{code:'UNSUPPORTED_FILE'});assert.equal(await read(outside,'private.txt'),'outside');await assert.rejects(fs.access(f.target));
});
test('cross-volume directory move uses complete independent copy and source-volume isolation',{skip:!process.env.HAZEL_CROSS_VOLUME_TEST_ROOT},async t=>{
 const f=await fixture(t,true),result=await execute(f.item),d=result.copyRecovery;
 assert.notEqual(d.targetProof.dev,d.quarantinedProof.dev);assert.equal(await read(d.quarantined),'alpha');assert.equal(await read(f.target,'nested/b.txt'),'beta');
 const final=await finalizeVerifiedCopy(result);assert.equal(final.retained,true);assert.equal(final.complete,false);assert.ok((await fs.stat(d.sourceRoot)).isDirectory());assert.equal(await read(d.quarantined),'alpha');assert.equal(await read(f.target),'alpha');assert.equal((await inspectRecoveryTransaction(d.id)).phase,'cleanup-pending');
});
test('actual pipeline directory move failed history persistence retains complete private original and target',async t=>{
 const f=await fixture(t),{processPathsNow}=require('../../src/main/pipeline'),{DateNormalizer}=require('../../src/main/dates-service'),{DuplicateIndex}=require('../../src/main/duplicate-index-service');
 const dates=new DateNormalizer(),index=new DuplicateIndex(path.join(f.root,'index.sqlite'));f.cleanup(async()=>{try{await dates.close();}finally{await index.close();}});
 const config={destination:path.dirname(f.target),rules:[],watches:[],history:[],datePolicy:{enabled:false}};let entry;
 await assert.rejects(processPathsNow({paths:[f.source],rules:false,configStore:{config,save:async()=>{
  entry=config.history[0];assert.ok(entry.copyRecovery?.directory);assert.equal(await read(entry.copyRecovery.quarantined,'nested/b.txt'),'beta');assert.equal(await read(entry.target),'alpha');throw Error('synthetic directory history disk full');
 }},dateNormalizer:dates,duplicateIndex:index,reportProgress:()=>{},currentTask:{id:'directory-move',label:'整理'},broadcast:()=>{},trash:async()=>assert.fail('unexpected recycle'),cloudCheck:async()=>new Set()}),/synthetic directory history disk full/);
 assert.equal(await read(entry.copyRecovery.quarantined),'alpha');assert.equal(await read(entry.target,'nested/b.txt'),'beta');assert.equal((await inspectRecoveryTransaction(entry.copyRecovery.id)).phase,'source-cleanup-finished');
});
test('directory move target event write failure preserves public source and target without isolation',async t=>{
 const f=await fixture(t),{RecoveryRegistry}=require('../../src/main/recovery-registry'),mark=RecoveryRegistry.prototype.mark;
 t.mock.method(RecoveryRegistry.prototype,'mark',async function(id,phase,detail){if(phase==='target-installed')throw Error('injected event write failure');return mark.call(this,id,phase,detail);});
 let recovery;await assert.rejects(execute(f.item),e=>{recovery=e.retainedTarget;return e.code==='SOURCE_CLEANUP_FAILED'&&!!recovery;});
 assert.equal(await read(f.source),'alpha');assert.equal(await read(f.target,'nested/b.txt'),'beta');
 const id=path.basename(recovery).slice('.shinian-verified-move-'.length),tx=await inspectRecoveryTransaction(id);assert.equal(tx.phase,'recovery-required');assert.equal(tx.locations.quarantined.status,'missing');
});
test('directory move source isolation event write failure preserves original in private tree and reports uncertainty',async t=>{
 const f=await fixture(t),{RecoveryRegistry}=require('../../src/main/recovery-registry'),mark=RecoveryRegistry.prototype.mark;
 t.mock.method(RecoveryRegistry.prototype,'mark',async function(id,phase,detail){if(phase==='source-cleanup-finished')throw Error('injected event write failure');return mark.call(this,id,phase,detail);});
 let recovery;await assert.rejects(execute(f.item),e=>{recovery=e.retainedTarget;return e.code==='SOURCE_CLEANUP_FAILED'&&!!recovery;});
 const id=path.basename(recovery).slice('.shinian-verified-move-'.length),tx=await inspectRecoveryTransaction(id);
 await assert.rejects(fs.access(f.source));assert.equal(await read(f.target),'alpha');assert.equal(await read(tx.locations.quarantined.file,'nested/b.txt'),'beta');assert.equal(tx.phase,'recovery-required');
});
test('directory verified retention refuses a target child edit during isolated-tree verification',async t=>{
 const f=await fixture(t),result=await execute(f.item),d=result.copyRecovery,fp=filesystem.fingerprint;let hit=0;
 t.mock.method(filesystem,'fingerprint',async(file,...args)=>{if(file===d.quarantined){hit++;await fs.writeFile(path.join(f.target,'nested','b.txt'),'external edit');}return fp(file,...args);});
 const state=await finalizeVerifiedCopy(result);assert.equal(hit,1);assert.equal(state.retained,undefined);assert.notEqual(result.directoryRetained,true);assert.equal(await read(f.target,'nested/b.txt'),'external edit');assert.equal(await read(d.quarantined,'nested/b.txt'),'beta');
});
