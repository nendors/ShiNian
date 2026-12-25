'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const filesystem=require('../../src/main/filesystem'),quarantine=require('../../src/main/private-quarantine');
const {execute}=require('../../src/main/organizer'),{recordResults}=require('../../src/main/pipeline'),{configureRecoveryRegistry,inspectRecoveryTransaction}=require('../../src/main/recovery-registry');
const {fingerprint}=require('../../src/main/undo');
async function fixture(t,directory=false,cross=false,action='move'){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'overwrite-transaction-')),cleanups=[];
 t.after(async()=>{try{for(const f of cleanups.reverse())await f();}finally{await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});}});
 let out=path.join(root,'out');if(cross){out=await fs.mkdtemp(path.join(process.env.HAZEL_CROSS_VOLUME_TEST_ROOT,'overwrite-cross-'));cleanups.push(()=>fs.rm(out,{recursive:true,force:true,maxRetries:5,retryDelay:100}));assert.notEqual((await fs.stat(root)).dev,(await fs.stat(out)).dev);}
 await fs.mkdir(out,{recursive:true});const source=path.join(root,'source'),target=path.join(out,'target'),recycled=path.join(out,'recycled');
 if(directory){for(const [p,v] of [[source,'new'],[target,'old']]){await fs.mkdir(path.join(p,'empty'),{recursive:true});await fs.writeFile(path.join(p,'a.txt'),v);}}
 else{await fs.writeFile(source,'new');await fs.writeFile(target,'old');}
 configureRecoveryRegistry(path.join(root,'recovery'));let calls=0;
 const trash=async file=>{assert.match(file,/\.shinian-overwrite-/);assert.notEqual(file,target);await fs.rename(file,recycled);calls++;};
 const config={history:[]},read=file=>fs.readFile(directory?path.join(file,'a.txt'):file,'utf8');
 const item={source,target,action,directory,conflictPolicy:'overwrite'};
 const record=(save,customTrash=trash)=>recordResults({configStore:{config,save},results:[item],rulesFor:()=>false,automaticRetry:false,currentTask:{id:'overwrite-safe',label:'覆盖'},broadcast:()=>{},trash:customTrash});
 return{root,source,target,recycled,item,config,read,trash,calls:()=>calls,record};
}
test('ordinary overwrite move retains old target and independent original until actual history save',async t=>{
 const f=await fixture(t),result=await execute(f.item,null,null,undefined,null,f.trash),d=result.overwriteRecovery;
 assert.ok(d.id);assert.equal(await f.read(f.target),'new');assert.equal(await f.read(d.previous),'old');assert.equal(await f.read(d.quarantined),'new');assert.equal(f.calls(),0);await assert.rejects(fs.access(f.source));
 const tx=await inspectRecoveryTransaction(d.id);assert.ok(tx.expectedPreviousFingerprint);assert.equal(tx.locations.quarantined.status,'present');
 let saves=0;await f.record(async()=>{if(++saves===1){assert.equal(f.calls(),0);assert.equal(await f.read(d.previous),'old');assert.equal(await f.read(d.quarantined),'new');}});
 assert.equal(saves,2);assert.equal(f.calls(),1);assert.equal(await f.read(f.recycled),'old');assert.equal(await f.read(f.target),'new');assert.equal((await inspectRecoveryTransaction(d.id)).phase,'completed');await assert.rejects(fs.access(d.root));await assert.rejects(fs.access(d.sourceRoot));
});
test('overwrite history failure retains verified old and new bytes, no system recycling',async t=>{
 const f=await fixture(t),result=await execute(f.item,null,null,undefined,null,f.trash),d=result.overwriteRecovery;
 await assert.rejects(f.record(async()=>{throw Error('overwrite history disk full');}),/overwrite history disk full/);
 assert.equal(f.calls(),0);assert.equal(await f.read(f.target),'new');assert.equal(await f.read(d.previous),'old');assert.equal(await f.read(d.quarantined),'new');
});
test('directory copy overwrite stages and installs exclusively while retaining source and old entire directory',async t=>{
 const f=await fixture(t,true,false,'copy'),result=await execute(f.item,null,null,undefined,null,f.trash),d=result.overwriteRecovery;
 assert.equal(await f.read(f.source),'new');assert.equal(await f.read(f.target),'new');assert.equal(await f.read(d.previous),'old');assert.deepEqual(await fs.readdir(path.join(f.target,'empty')),[]);
 await f.record(async()=>{});assert.equal(await f.read(f.recycled),'old');assert.equal(await f.read(f.source),'new');assert.deepEqual(await fs.readdir(path.join(f.recycled,'empty')),[]);
});
test('directory move overwrite source isolation and old directory recycle are gated by history',{skip:false},async t=>{
 const f=await fixture(t,true),result=await execute(f.item,null,null,undefined,null,f.trash),d=result.overwriteRecovery;
 assert.equal(await f.read(d.quarantined),'new');assert.equal(await f.read(d.previous),'old');assert.equal(await f.read(f.target),'new');
 await f.record(async()=>{});assert.equal(await f.read(f.recycled),'old');await assert.rejects(fs.access(d.sourceRoot));assert.equal(await f.read(f.target),'new');
});
test('actual cross-device directory overwrite preserves independent source-volume original',{skip:!process.env.HAZEL_CROSS_VOLUME_TEST_ROOT},async t=>{
 const f=await fixture(t,true,true),result=await execute(f.item,null,null,undefined,null,f.trash),d=result.overwriteRecovery;
 assert.notEqual(d.quarantinedProof.dev,d.targetProof.dev);assert.equal(await f.read(d.quarantined),'new');await f.record(async()=>{});assert.equal(await f.read(f.recycled),'old');assert.equal(await f.read(f.target),'new');
});
test('same-byte replacement after publish does not authorize isolation or removal of competing public target',async t=>{
 const f=await fixture(t);let recovery;
 await assert.rejects(execute(f.item,null,null,undefined,async()=>{await fs.unlink(f.target);await fs.writeFile(f.target,'new');return fingerprint(f.target);},f.trash),e=>{recovery=e.retainedTarget;return e.code==='SOURCE_CLEANUP_FAILED';});
 assert.equal(await f.read(f.source),'new');assert.equal(await f.read(f.target),'new');assert.equal(await f.read(path.join(recovery,'previous',path.basename(f.target))),'old');assert.equal(f.calls(),0);
});
test('competing private overwrite stage is not truncated and old public target remains intact',async t=>{
 const f=await fixture(t),write=filesystem.writeFile;let stage;
 t.mock.method(filesystem,'writeFile',async(file,data,options)=>{const r=await write(file,data,options);if(path.basename(file)==='RECOVERY.json'){stage=path.join(path.dirname(file),'incoming');await fs.writeFile(stage,'rival');}return r;});
 await assert.rejects(execute(f.item),{code:'SOURCE_CLEANUP_FAILED'});assert.equal(await f.read(stage),'rival');assert.equal(await f.read(f.source),'new');assert.equal(await f.read(f.target),'old');
});
test('changed target before cleanup preserves old backup and isolated source after history',async t=>{
 const f=await fixture(t),result=await execute(f.item,null,null,undefined,null,f.trash),d=result.overwriteRecovery;
 let saves=0;await f.record(async()=>{if(++saves===1)await fs.writeFile(f.target,'external edit');});
 assert.equal(f.calls(),0);assert.equal(await f.read(d.previous),'old');assert.equal(await f.read(d.quarantined),'new');assert.equal(await f.read(f.target),'external edit');assert.equal((await inspectRecoveryTransaction(d.id)).phase,'cleanup-pending');
});
