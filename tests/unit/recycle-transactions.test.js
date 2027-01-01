'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('../../src/main/exact-stat').fs,path=require('node:path'),os=require('node:os');
const filesystem=require('../../src/main/filesystem'),quarantine=require('../../src/main/private-quarantine');
const {plan,execute}=require('../../src/main/organizer'),{recordResults,processPathsNow}=require('../../src/main/pipeline'),{fingerprint}=require('../../src/main/undo');
const {DuplicateIndex:DirectIndex,signature}=require('../../src/main/duplicate-index'),{DuplicateIndex}=require('../../src/main/duplicate-index-service'),{DateNormalizer}=require('../../src/main/dates-service');
const {configureRecoveryRegistry,inspectRecoveryTransaction}=require('../../src/main/recovery-registry');
const {recycleDuplicates}=require('../../src/main/replace-duplicates');
async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'recycle-transaction-')),cleanups=[];
 t.after(async()=>{try{for(const fn of cleanups.reverse())await fn();}finally{await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});}});
 const source=path.join(root,'new.txt'),destination=path.join(root,'archive');await fs.writeFile(source,'same');
 configureRecoveryRegistry(path.join(root,'recovery'));
 const config={destination,rules:[],watches:[],history:[],datePolicy:{enabled:false}};
 const item=await plan(source,config,false);await fs.mkdir(path.dirname(item.target),{recursive:true});
 const old=path.join(path.dirname(item.target),'old.txt');await fs.writeFile(old,'same');
 const index=new DirectIndex(path.join(root,'direct.sqlite'));cleanups.push(()=>index.close());const check=await index.check([item]);await execute(item);
 const verifiedFiles=new Map();await fingerprint(item.target,(file,hash,st)=>verifiedFiles.set(file,{hash,stamp:signature(st)}));
 const recycled=[];const trash=async file=>{assert.match(file,/\.shinian-retire-copy-/);assert.notEqual(file,old);await fs.mkdir(path.join(root,'trash'),{recursive:true});await fs.rename(file,path.join(root,'trash',path.basename(file)));recycled.push(file);};
 return {root,old,item,index,verifiedFiles,groups:check.groups,config,trash,recycled,cleanup:fn=>cleanups.push(fn)};
}
async function record(f,save,trash=f.trash){
 return recordResults({configStore:{config:f.config,save},results:[f.item],rulesFor:()=>false,automaticRetry:false,currentTask:{id:'recycle-test',label:'整理'},broadcast:()=>{},trash});
}
test('duplicate recycle waits for actual durable history then uses private original basename, not public path',async t=>{
 const f=await fixture(t),r=await recycleDuplicates(f.item,f.groups,f);
 assert.deepEqual(r.recycled,[]);assert.deepEqual(r.retired,[f.old]);assert.deepEqual(f.item.pendingRecycle,[f.old]);assert.equal(f.recycled.length,0);
 const d=f.item.retireRecoveries[0];assert.equal(await fs.readFile(d.quarantined,'utf8'),'same');await assert.rejects(fs.access(f.old));
 let saves=0;await record(f,async()=>{if(++saves===1){assert.equal(f.recycled.length,0);assert.equal(await fs.readFile(d.quarantined,'utf8'),'same');}else{assert.deepEqual(f.item.recycledDuplicates,[f.old]);assert.deepEqual(f.item.pendingRecycle,[]);}});
 assert.equal(saves,2);assert.equal(f.recycled.length,1);assert.equal(await fs.readFile(path.join(f.root,'trash','old.txt'),'utf8'),'same');assert.equal((await inspectRecoveryTransaction(d.id)).phase,'completed');
});
test('duplicate history disk failure never invokes recycle; old bytes remain independently isolated',async t=>{
 const f=await fixture(t);await recycleDuplicates(f.item,f.groups,f);const d=f.item.retireRecoveries[0];
 await assert.rejects(record(f,async()=>{throw Error('history write failed');}),/history write failed/);
 assert.equal(f.recycled.length,0);assert.equal(await fs.readFile(d.quarantined,'utf8'),'same');assert.equal(await fs.readFile(f.item.target,'utf8'),'same');
});
test('a changed witness or failed system recycling preserves old content and does not claim recycled',async t=>{
 for(const changed of [true,false]){
  const f=await fixture(t);await recycleDuplicates(f.item,f.groups,f);const d=f.item.retireRecoveries[0];
  if(changed)await fs.writeFile(f.item.target,'distinct');
  await record(f,async()=>{},async()=>{if(changed)assert.fail('changed witness must not call recycle');throw Error('recycle denied');});
  assert.equal(f.recycled.length,0);assert.equal(await fs.readFile(d.quarantined,'utf8'),'same');assert.deepEqual(f.item.pendingRecycle,[f.old]);assert.equal(f.item.recycledDuplicates?.length||0,0);assert.equal((await inspectRecoveryTransaction(d.id)).phase,'cleanup-pending');assert.ok(f.item.replacementWarnings.length);
 }
});
test('recycle race preserves untrusted replacement and never passes public candidate to trash',async t=>{
 const f=await fixture(t),move=quarantine.moveExclusive;let isolated;
 t.mock.method(quarantine,'moveExclusive',async(from,to)=>{if(from===f.old){isolated=to;await fs.rename(from,path.join(f.root,'previous-old'));await fs.writeFile(from,'rival');}return move(from,to);});
 const r=await recycleDuplicates(f.item,f.groups,f);
 assert.equal(r.recycled.length,0);assert.equal(r.retired.length,0);assert.ok(r.warnings.length);assert.equal(f.recycled.length,0);assert.equal(await fs.readFile(f.old,'utf8'),'rival');assert.equal(await fs.readFile(isolated,'utf8'),'rival');assert.equal(await fs.readFile(path.join(f.root,'previous-old'),'utf8'),'same');
});
test('same inode hardlink is not an independently redundant copy to recycle',async t=>{
 const f=await fixture(t);await fs.unlink(f.old);await fs.link(f.item.target,f.old);
 const fresh=new Map();await fingerprint(f.item.target,(file,hash,st)=>fresh.set(file,{hash,stamp:signature(st)}));
 // Force a valid observed candidate snapshot to ensure the retire stage
 // itself, not a stale index rejection, knows same inode is not independent.
 const entry=f.groups[0].files.find(x=>x.file===f.old);entry.stamp=signature(await fs.stat(f.old));
 const r=await recycleDuplicates(f.item,f.groups,{...f,verifiedFiles:fresh,index:{hash:async()=>f.groups[0].hash}});
 assert.equal(r.retired.length,0);assert.equal(r.recycled.length,0);assert.match(r.warnings[0].reason,/同一inode/);assert.equal((await fs.stat(f.old,{bigint:true})).ino,(await fs.stat(f.item.target,{bigint:true})).ino);
});
test('version replacement uses actual pipeline, retained old version, safe canonical rename and post-history recycle',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'recycle-version-'));const dates=new DateNormalizer(),index=new DuplicateIndex(path.join(root,'index.sqlite'));
 t.after(async()=>{try{await dates.close();}finally{try{await index.close();}finally{await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});}}});
 const source=path.join(root,'2026年A.txt'),destination=path.join(root,'archive'),config={destination,rules:[],watches:[],history:[],datePolicy:{enabled:false}};
 configureRecoveryRegistry(path.join(root,'recovery'));await fs.writeFile(source,'second revision');const planned=await plan(source,config,false);
 await fs.mkdir(path.dirname(planned.target),{recursive:true});await fs.writeFile(planned.target,'first revision');
 const old={...planned,id:'old-version',time:'2026-01-01T00:00:00.000Z',undoFingerprint:await fingerprint(planned.target)};config.history=[old];
 let saves=0,trashCalls=0;
 const result=await processPathsNow({paths:[source],rules:false,configStore:{config,save:async()=>{
  const entry=config.history[0];if(++saves===1){assert.equal(trashCalls,0);assert.equal(entry.target,planned.target);assert.equal(await fs.readFile(entry.retireRecoveries[0].quarantined,'utf8'),'first revision');assert.equal(await fs.readFile(entry.target,'utf8'),'second revision');assert.ok(entry.postMoveRecoveries[0].copyRecovery.id);}
  else{assert.ok(trashCalls===1);assert.deepEqual(entry.pendingRecycle,[]);}
 }},dateNormalizer:dates,duplicateIndex:index,reportProgress:()=>{},currentTask:{id:'version-safe',label:'整理'},broadcast:()=>{},trash:async file=>{
  assert.match(file,/\.shinian-retire-copy-/);await fs.rename(file,path.join(root,'recycled.txt'));trashCalls++;
 },cloudCheck:async()=>new Set()});
 const entry=result[0];assert.equal(saves,2);assert.equal(trashCalls,1);assert.equal(entry.target,planned.target);assert.equal(await fs.readFile(entry.target,'utf8'),'second revision');assert.equal(await fs.readFile(path.join(root,'recycled.txt'),'utf8'),'first revision');assert.ok(old.replacedAt);
 assert.equal((await inspectRecoveryTransaction(entry.retireRecoveries[0].id)).phase,'completed');
 const post=entry.postMoveRecoveries[0],finalTx=await inspectRecoveryTransaction(post.copyRecovery.id),initialTx=await inspectRecoveryTransaction(entry.copyRecovery.id);
 assert.equal(finalTx.phase,['linux','darwin','win32'].includes(process.platform)?'custody-retained':'cleanup-pending');assert.equal(finalTx.locations.target.file,entry.target);assert.equal(finalTx.locations.target.status,'present');
 assert.equal(initialTx.phase,'cleanup-pending');assert.equal(initialTx.locations.target.file,post.source);assert.equal(initialTx.locations.target.status,'missing');
 for(const recovery of [post.copyRecovery,entry.copyRecovery]){
  assert.equal(await fs.readFile(recovery.quarantined,'utf8'),'second revision');
  if(['linux','darwin','win32'].includes(process.platform))assert.notEqual((await fs.stat(recovery.quarantined)).ino,(await fs.stat(entry.target)).ino);
 }
});
