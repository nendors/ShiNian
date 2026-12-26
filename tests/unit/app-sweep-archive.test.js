'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {AppSweepReview,normalizeInventory}=require('../../src/main/app-sweep-review'),{AppSweepArchive}=require('../../src/main/app-sweep-archive'),{configureRecoveryRegistry,listRecoveryTransactions}=require('../../src/main/recovery-registry'),{undo,finalizeUndo}=require('../../src/main/undo');
async function fixture(t,opts={}){
 const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'shinian-app-archive-')),root=path.join(dir,'app-data'),source=path.join(root,'Old App'),dest=path.join(dir,'archive');
 await fs.mkdir(source,{recursive:true});await fs.mkdir(dest);await fs.writeFile(path.join(source,'settings.dat'),'original private bytes');
 t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 configureRecoveryRegistry(path.join(dir,'recovery'));
 const installed=normalizeInventory({complete:true,apps:[{key:'old',name:'Old App',publisher:'Vendor Example'}]}),absent={complete:true,apps:[]};
 let current=installed;const review=new AppSweepReview(path.join(dir,'baseline.sqlite'),{platform:'win32',roots:[root],probe:async()=>current});
 await review.capture();current=absent;const {candidates}=await review.review();assert.equal(candidates.length,1);
 const history=[],archive=new AppSweepArchive({review,history:()=>history,saveHistory:opts.failSave?async()=>{throw Error('fixture durable save failure');}:async()=>{},...opts});
 return{dir,root,source,dest,review,history,archive,token:candidates[0].token,install:()=>{current=installed},incomplete:()=>{current={complete:false,apps:[]}}};
}
test('explicit residual archive uses actual verified directory transaction, durable history, and real undo',async t=>{
 const f=await fixture(t);await assert.rejects(f.archive.prepare(f.token,f.dest,false),/确认/);
 const plan=await f.archive.prepare(f.token,f.dest,true);assert.equal(plan.entries,2);assert.equal(await fs.readFile(path.join(f.source,'settings.dat'),'utf8'),'original private bytes');await assert.rejects(fs.access(plan.target));
 const result=await f.archive.confirm(plan.planId,true);assert.equal(result.record.appSweepArchive,true);assert.equal(f.history.length,1);assert.equal(await fs.readFile(path.join(plan.target,'settings.dat'),'utf8'),'original private bytes');await assert.rejects(fs.access(f.source));
 const restored=await undo(result.record);await finalizeUndo(restored);assert.equal(await fs.readFile(path.join(f.source,'settings.dat'),'utf8'),'original private bytes');await assert.rejects(fs.access(plan.target));
 await assert.rejects(f.archive.confirm(plan.planId,true),/无效/);
});
test('reinstalled app, unknown inventory, protected roots, and concurrent changes or target conflicts fail closed',async t=>{
 const f=await fixture(t);const plan=await f.archive.prepare(f.token,f.dest,true);f.install();await assert.rejects(f.archive.confirm(plan.planId,true),/重新出现/);assert.equal(await fs.readFile(path.join(f.source,'settings.dat'),'utf8'),'original private bytes');await assert.rejects(fs.access(plan.target));
 f.incomplete();await assert.rejects(f.archive.prepare(f.token,f.dest,true),/不完整/);
 const g=await fixture(t);const p=await g.archive.prepare(g.token,g.dest,true);await fs.writeFile(path.join(g.source,'settings.dat'),'newer user data');await assert.rejects(g.archive.confirm(p.planId,true),/变化/);assert.equal(await fs.readFile(path.join(g.source,'settings.dat'),'utf8'),'newer user data');
 const h=await fixture(t);const q=await h.archive.prepare(h.token,h.dest,true);await fs.mkdir(q.target);await fs.writeFile(path.join(q.target,'keep.txt'),'competitor');await assert.rejects(h.archive.confirm(q.planId,true),/占用/);assert.equal(await fs.readFile(path.join(q.target,'keep.txt'),'utf8'),'competitor');
 h.archive.protectedRoots=()=>[h.source];await assert.rejects(h.archive.prepare(h.token,h.dest,true),/同步/);
});
test('history persistence failure retains verified public archive and original private recovery copy',async t=>{
 const f=await fixture(t,{failSave:true}),p=await f.archive.prepare(f.token,f.dest,true);
 await assert.rejects(f.archive.confirm(p.planId,true),/save failure/);
 const row=f.history[0];assert.ok(row.copyRecovery?.id&&row.copyRecovery.quarantined);
 assert.equal(await fs.readFile(path.join(p.target,'settings.dat'),'utf8'),'original private bytes');
 assert.equal(await fs.readFile(path.join(row.copyRecovery.quarantined,'settings.dat'),'utf8'),'original private bytes');
});
