'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {captureParent,checkAbsent,PendingMaintenance}=require('../../src/main/pending-maintenance');
async function fixture(t){const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'shinian-idle-pending-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));const source=path.join(dir,'file.txt');await fs.writeFile(source,'preserved');return {dir,source,proof:await captureParent(source)};}
test('only absence under identical parent chain is proof; replaced folder, missing proof and link stay unknown',async t=>{
 const {dir,source,proof}=await fixture(t);assert.ok(proof);
 assert.equal(await checkAbsent(source,proof),'present');
 await fs.unlink(source);assert.equal(await checkAbsent(source,proof),'missing');
 assert.equal(await checkAbsent(source,null),'unknown');
 await fs.rename(dir,dir+'-old');t.after(()=>fs.rm(dir+'-old',{recursive:true,force:true}));await fs.mkdir(dir);
 assert.equal(await checkAbsent(source,proof),'unknown');
});
test('idle cleanup only closes proven missing sources, preserves recovery/legacy/protected and history',async t=>{
 const a=await fixture(t),b=await fixture(t),c=await fixture(t),d=await fixture(t),e=await fixture(t);
 for(const f of [a,b,c,d,e])await fs.unlink(f.source);
 const rows=[
  {id:'a',source:a.source,verificationPending:true,pendingParentProof:a.proof},
  {id:'b',source:b.source,verificationPending:true,pendingParentProof:b.proof},
  {id:'b-partial',source:b.source,verificationPending:true,pendingRecycle:['still-held']},
  {id:'c-legacy',source:c.source,verificationPending:true},
  {id:'d-protected',source:d.source,verificationPending:true,pendingParentProof:d.proof},
  {id:'e-paused',source:e.source,verificationPending:true,pendingParentProof:e.proof},
  {id:'done',source:'previous',target:'archive',undoFingerprint:'still-existing'}
 ];
 const configStore={config:{history:rows,syncProtectedRoots:[d.dir]},save:async()=>{configStore.saved=true;}};
 let broadcasts=0,checked=[];
 const result=await new PendingMaintenance().clean({configStore,check:async(s,p)=>{checked.push(s);return checkAbsent(s,p);},paused:s=>s===e.source,broadcast:()=>broadcasts++});
 assert.equal(result.closedCount,1);assert.deepEqual(checked,[a.source,a.source]);assert.equal(broadcasts,1);assert.ok(configStore.saved);
 assert.ok(configStore.config.history[0].resolvedAt);assert.deepEqual(configStore.config.history.slice(1),rows.slice(1));assert.equal(configStore.config.history.length,rows.length);
});
test('a changing directory or a returning file between checks cannot dismiss the pending record',async t=>{
 const a=await fixture(t);await fs.unlink(a.source);
 const configStore={config:{history:[{source:a.source,verificationPending:true,pendingParentProof:a.proof}]},save:async()=>assert.fail('no write')};
 let calls=0;
 assert.equal((await new PendingMaintenance().clean({configStore,check:async(s,p)=>{if(++calls===2)await fs.writeFile(s,'new revision');return checkAbsent(s,p);}})).closedCount,0);
 assert.equal(await fs.readFile(a.source,'utf8'),'new revision');
});
test('a manually closed known revision stays out of scheduled scanning, explicit scan and changed content remain eligible',async t=>{
 const f=await fixture(t),policy=require('../../src/main/retry-policy'),{monitoredPaths}=require('../../src/main/pipeline');
 const rows=[{id:'p',source:f.source,verificationPending:true,pendingParentProof:f.proof}];
 const cfg={history:policy.closeAllPending(rows).history,rules:[{id:'r',enabled:true,sources:[f.dir],recursive:false}],syncProtectedRoots:[],watchExclusions:{}};
 const stops=policy.manualStops(cfg.history);assert.equal(stops.size,1);
 assert.equal(policy.manualStops([{source:f.source,target:'explicit-new-run'},...cfg.history]).size,0);
 assert.deepEqual(await monitoredPaths(cfg,()=>false,{automatic:true}),[]);
 assert.deepEqual(await monitoredPaths(cfg,()=>false,{automatic:false}),[f.source]);
 await fs.writeFile(f.source,'changed content and size');
 assert.deepEqual(await monitoredPaths(cfg,()=>false,{automatic:true}),[f.source]);
 assert.equal(policy.manualStops(policy.closeMissing(rows,new Set([require('../../src/shared/path-key').pathKey(f.source)])).history).size,0);
});

test('a transient path loss on retry does not resolve a source with changed recorded parent identity',async t=>{
 const f=await fixture(t),{recordResults}=require('../../src/main/pipeline');
 await fs.rename(f.dir,f.dir+'-old');t.after(()=>fs.rm(f.dir+'-old',{recursive:true,force:true}));await fs.mkdir(f.dir);
 const row={id:'p',source:f.source,verificationPending:true,pendingParentProof:f.proof};
 const configStore={config:{history:[row]},save:async()=>{}};
 await recordResults({configStore,results:[{source:f.source,missingSource:true}],rulesFor:()=>true,automaticRetry:true,currentTask:{id:'t'},broadcast:()=>{}});
 assert.equal(row.resolvedAt,undefined);assert.equal(configStore.config.history[0].retryProofUncertain,true);assert.ok(configStore.config.history[0].retryAfter>Date.now());assert.equal(await fs.readFile(path.join(f.dir+'-old','file.txt'),'utf8'),'preserved');
});
