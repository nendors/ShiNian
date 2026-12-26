'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {TemporaryReview}=require('../../src/main/temporary-review'),{TemporaryArchive}=require('../../src/main/temporary-archive');
const {configureRecoveryRegistry}=require('../../src/main/recovery-registry'),{undo,finalizeUndo}=require('../../src/main/undo');
async function fixture(t,options={}){
 const base=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'shinian-temporary-archive-')),root=path.join(base,'downloads'),dest=path.join(base,'retained'),source=path.join(root,'abandoned.crdownload');
 await fs.mkdir(root);await fs.mkdir(dest);await fs.writeFile(source,'synthetic old fragment');t.after(()=>fs.rm(base,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 configureRecoveryRegistry(path.join(base,'recovery'));let protectedRoots=[],watches=[],now=Date.now()+40*86400000;
 const review=new TemporaryReview({now:()=>now,protectedRoots:()=>protectedRoots,residency:async files=>files.map(()=>true)});
 const result=await review.scan(root,30);assert.equal(result.count,1);const token=result.token,rowToken=result.rows[0].token,history=[];
 const archive=new TemporaryArchive({review,history:()=>history,saveHistory:options.failSave?async()=>{throw Error('fixture save failure');}:async()=>{},watchRoots:()=>watches,now:()=>now});
 return{base,root,dest,source,review,archive,token,rowToken,history,protect:v=>protectedRoots=v,watch:v=>watches=v,advance:ms=>now+=ms};
}
test('actual download fragment manual archive uses independent verified bytes, durable history and undo, no replay',async t=>{
 const f=await fixture(t);await assert.rejects(f.archive.prepare(f.token,f.rowToken,f.dest,false),/确认/);
 const plan=await f.archive.prepare(f.token,f.rowToken,f.dest,true);assert.equal(plan.source,f.source);assert.equal(await fs.readFile(f.source,'utf8'),'synthetic old fragment');await assert.rejects(fs.access(plan.target));
 const out=await f.archive.confirm(plan.planId,true);assert.equal(out.record.temporaryArchive,true);assert.ok(out.record.undoFingerprint);assert.equal(out.record.fastMove,undefined);assert.equal(f.history.length,1);assert.equal(await fs.readFile(plan.target,'utf8'),'synthetic old fragment');await assert.rejects(fs.access(f.source));
 await assert.rejects(f.archive.confirm(plan.planId,true),/失效/);
 const restored=await undo(out.record);await finalizeUndo(restored);assert.equal(await fs.readFile(f.source,'utf8'),'synthetic old fragment');await assert.rejects(fs.access(plan.target));
});
test('temporary archive refuses no confirmation, stale source, occupied target, changed root and sync/watch destinations',async t=>{
 const f=await fixture(t);await assert.rejects(f.archive.prepare(f.token,f.rowToken,f.root,true),/独立/);
 f.watch([f.dest]);await assert.rejects(f.archive.prepare(f.token,f.rowToken,f.dest,true),/独立/);f.watch([]);
 f.protect([f.dest]);await assert.rejects(f.archive.prepare(f.token,f.rowToken,f.dest,true),/保护/);f.protect([]);
 let p=await f.archive.prepare(f.token,f.rowToken,f.dest,true);await assert.rejects(f.archive.confirm(p.planId,false),/失效/);await assert.rejects(f.archive.confirm(p.planId,true),/失效/);assert.equal(await fs.readFile(f.source,'utf8'),'synthetic old fragment');
 p=await f.archive.prepare(f.token,f.rowToken,f.dest,true);await fs.writeFile(p.target,'competing file');await assert.rejects(f.archive.confirm(p.planId,true),/占用/);assert.equal(await fs.readFile(p.target,'utf8'),'competing file');assert.equal(await fs.readFile(f.source,'utf8'),'synthetic old fragment');await fs.unlink(p.target);
 p=await f.archive.prepare(f.token,f.rowToken,f.dest,true);await fs.rename(f.dest,path.join(f.base,'original-archive'));await fs.mkdir(f.dest);await assert.rejects(f.archive.confirm(p.planId,true),/替换/);assert.deepEqual(await fs.readdir(f.dest),[]);
 p=await f.archive.prepare(f.token,f.rowToken,f.dest,true);await fs.writeFile(f.source,'download resumed');await assert.rejects(f.archive.confirm(p.planId,true),/改变|变化/);assert.equal(await fs.readFile(f.source,'utf8'),'download resumed');assert.deepEqual(await fs.readdir(f.dest),[]);assert.equal(f.history.length,0);
});
test('temporary archive failed history save retains both independent verified copies and recovery registration',async t=>{
 const f=await fixture(t,{failSave:true}),p=await f.archive.prepare(f.token,f.rowToken,f.dest,true);
 await assert.rejects(f.archive.confirm(p.planId,true),/save failure/);const row=f.history[0];assert.ok(row.copyRecovery?.id&&row.copyRecovery.quarantined);assert.equal(await fs.readFile(p.target,'utf8'),'synthetic old fragment');assert.equal(await fs.readFile(row.copyRecovery.quarantined,'utf8'),'synthetic old fragment');const a=await fs.stat(p.target,{bigint:true}),b=await fs.stat(row.copyRecovery.quarantined,{bigint:true});assert.notEqual(a.ino,b.ino);
});
