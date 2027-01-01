'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {TemporaryReview}=require('../../src/main/temporary-review'),{TemporaryArchive}=require('../../src/main/temporary-archive');
const {configureRecoveryRegistry,inspectRecoveryTransaction}=require('../../src/main/recovery-registry'),{undo,finalizeUndo}=require('../../src/main/undo');
async function fixture(t,options={}){
 const base=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'shinian-temporary-archive-')),root=path.join(base,'downloads'),dest=path.join(base,'retained'),source=path.join(root,'abandoned.crdownload');
 await fs.mkdir(root);await fs.mkdir(dest);await fs.writeFile(source,'synthetic old fragment');t.after(()=>fs.rm(base,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 configureRecoveryRegistry(path.join(base,'recovery'));let protectedRoots=[],watches=[],now=Date.now()+40*86400000;
 const review=new TemporaryReview({now:()=>now,protectedRoots:()=>protectedRoots,residency:async files=>files.map(()=>true)});
 const result=await review.scan(root,30);assert.equal(result.count,1);const token=result.token,rowToken=result.rows[0].token,history=[];
 const Archive=options.Archive||TemporaryArchive,archive=new Archive({review,history:()=>history,saveHistory:options.failSave?async()=>{throw Error('fixture save failure');}:async()=>{},watchRoots:()=>watches,now:()=>now});
 return{base,root,dest,source,review,archive,token,rowToken,history,protect:v=>protectedRoots=v,watch:v=>watches=v,advance:ms=>now+=ms};
}
test('Linux download fragment manual archive restores independent verified move, durable history and undo while retaining custody',{skip:process.platform!=='linux'},async t=>{
 const f=await fixture(t);await assert.rejects(f.archive.prepare(f.token,f.rowToken,f.dest,false),/确认/);
 const plan=await f.archive.prepare(f.token,f.rowToken,f.dest,true);assert.equal(plan.source,f.source);assert.equal(await fs.readFile(f.source,'utf8'),'synthetic old fragment');await assert.rejects(fs.access(plan.target));
 const out=await f.archive.confirm(plan.planId,true);assert.equal(out.record.temporaryArchive,true);assert.ok(out.record.undoFingerprint);assert.equal(out.record.fastMove,undefined);assert.equal(f.history.length,1);assert.equal(await fs.readFile(plan.target,'utf8'),'synthetic old fragment');await assert.rejects(fs.access(f.source));
 assert.equal(out.record.custodyRetention.state,'retained');assert.match(out.warning,/保管/);assert.equal(await fs.readFile(out.record.copyRecovery.custody,'utf8'),'synthetic old fragment');
 await assert.rejects(f.archive.confirm(plan.planId,true),/失效/);
 const restored=await undo(out.record);const reverse=restored.undoRecovery;
 assert.equal(reverse.kind,'move');assert.equal(reverse.copyRecovery.custodyMove,1);
 const reversePaths=[f.source,reverse.copyRecovery.quarantined,reverse.copyRecovery.custody],stats=await Promise.all(reversePaths.map(file=>fs.stat(file,{bigint:true})));
 assert.equal(new Set(stats.map(st=>st.dev+':'+st.ino)).size,3);
 for(const file of reversePaths)assert.equal(await fs.readFile(file,'utf8'),'synthetic old fragment');
 await finalizeUndo(restored);assert.equal(await fs.readFile(f.source,'utf8'),'synthetic old fragment');await assert.rejects(fs.access(plan.target));
 assert.equal((await inspectRecoveryTransaction(reverse.copyRecovery.id)).phase,'custody-retained');
 assert.equal(await fs.readFile(out.record.copyRecovery.custody,'utf8'),'synthetic old fragment');
});
test('unverified platform download-fragment movement still blocks before source mutation',{skip:process.platform==='linux'},async t=>{
 const f=await fixture(t),p=await f.archive.prepare(f.token,f.rowToken,f.dest,true);await assert.rejects(f.archive.confirm(p.planId,true),{code:'MOVE_RETIREMENT_UNSAFE'});assert.equal(f.history.length,0);assert.equal(await fs.readFile(f.source,'utf8'),'synthetic old fragment');await assert.rejects(fs.access(p.target));assert.deepEqual(await fs.readdir(f.dest),[]);assert.equal((await require('../../src/main/recovery-registry').listRecoveryTransactions()).transactions.length,0);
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
test('Linux temporary archive failed history save retains target and two independent private recovery candidates',{skip:process.platform!=='linux'},async t=>{
 const f=await fixture(t,{failSave:true}),p=await f.archive.prepare(f.token,f.rowToken,f.dest,true);
 await assert.rejects(f.archive.confirm(p.planId,true),/save failure/);const row=f.history[0];assert.ok(row.copyRecovery?.id&&row.copyRecovery.quarantined&&row.copyRecovery.custody);
 const files=[p.target,row.copyRecovery.quarantined,row.copyRecovery.custody];
 for(const file of files)assert.equal(await fs.readFile(file,'utf8'),'synthetic old fragment');
 const stats=await Promise.all(files.map(f=>fs.stat(f,{bigint:true})));assert.equal(new Set(stats.map(st=>st.dev+':'+st.ino)).size,3);
 assert.equal((await inspectRecoveryTransaction(row.copyRecovery.id)).phase,'source-cleanup-finished');
});
test('Linux manual archive undo refuses same-byte replacement, preserves both identities and original custody',{skip:process.platform!=='linux'},async t=>{
 const f=await fixture(t),p=await f.archive.prepare(f.token,f.rowToken,f.dest,true),out=await f.archive.confirm(p.planId,true);
 const displaced=path.join(f.dest,'old-target');await fs.rename(p.target,displaced);await fs.copyFile(displaced,p.target);
 await assert.rejects(undo(out.record),/身份|版本/);
 await assert.rejects(fs.access(f.source));assert.equal(await fs.readFile(p.target,'utf8'),'synthetic old fragment');
 assert.equal(await fs.readFile(displaced,'utf8'),'synthetic old fragment');
 assert.equal(await fs.readFile(out.record.copyRecovery.custody,'utf8'),'synthetic old fragment');
});
test('Linux manual archive undo refuses replaced original ancestor, does not recreate source or disturb archive',{skip:process.platform!=='linux'},async t=>{
 const f=await fixture(t),p=await f.archive.prepare(f.token,f.rowToken,f.dest,true),out=await f.archive.confirm(p.planId,true);
 const displaced=path.join(f.base,'displaced-downloads');await fs.rename(f.root,displaced);await fs.mkdir(f.root);
 await assert.rejects(undo(out.record),/目录身份/);
 assert.deepEqual(await fs.readdir(f.root),[]);assert.equal(await fs.readFile(p.target,'utf8'),'synthetic old fragment');
 const relative=path.relative(f.root,out.record.copyRecovery.custody);assert.equal(await fs.readFile(path.join(displaced,relative),'utf8'),'synthetic old fragment');
});
test('Linux manual archive undo refuses mismatched history and missing local registration journal',{skip:process.platform!=='linux'},async t=>{
 const f=await fixture(t),p=await f.archive.prepare(f.token,f.rowToken,f.dest,true),out=await f.archive.confirm(p.planId,true);
 const d=out.record.copyRecovery;
 await assert.rejects(undo({...out.record,copyRecovery:{...d,custody:path.join(f.root,'different')}}),/原事务与历史/);
 await fs.rename(path.join(d.root,'RECOVERY.json'),path.join(d.root,'retained-journal'));
 await assert.rejects(undo(out.record),/原恢复登记/);
 await assert.rejects(fs.access(f.source));assert.equal(await fs.readFile(p.target,'utf8'),'synthetic old fragment');assert.equal(await fs.readFile(d.custody,'utf8'),'synthetic old fragment');
});
test('Linux manual archive undo rejects a conflicting appended recovery event without moving archive',{skip:process.platform!=='linux'},async t=>{
 const f=await fixture(t),p=await f.archive.prepare(f.token,f.rowToken,f.dest,true),out=await f.archive.confirm(p.planId,true),d=out.record.copyRecovery;
 const eventFile=path.join(f.base,'recovery',d.id+'.jsonl');
 await fs.appendFile(eventFile,JSON.stringify({at:new Date().toISOString(),phase:'custody-retained',fingerprint:out.record.undoFingerprint,custodyProof:d.custodyProof})+'\n');
 await assert.rejects(undo(out.record),/原恢复阶段/);
 await assert.rejects(fs.access(f.source));assert.equal(await fs.readFile(p.target,'utf8'),'synthetic old fragment');assert.equal(await fs.readFile(d.custody,'utf8'),'synthetic old fragment');
});

test('forward temporary archive platform policy fails closed independently of ordinary cross-volume support',async t=>{
 const vm=require('node:vm'),native=require('node:fs'),{createRequire}=require('node:module'),file=require.resolve('../../src/main/temporary-archive'),source=native.readFileSync(file,'utf8');
 for(const platform of ['darwin','win32'])await t.test(platform,async sub=>{
  const module={exports:{}};vm.runInNewContext(source,{module,require:createRequire(file),process:{platform}},{filename:file});
  const f=await fixture(sub,{Archive:module.exports.TemporaryArchive}),plan=await f.archive.prepare(f.token,f.rowToken,f.dest,true);
  await assert.rejects(f.archive.confirm(plan.planId,true),{code:'MOVE_RETIREMENT_UNSAFE'});
  assert.equal(await fs.readFile(f.source,'utf8'),'synthetic old fragment');await assert.rejects(fs.access(plan.target));assert.deepEqual(await fs.readdir(f.dest),[]);assert.equal(f.history.length,0);assert.equal((await require('../../src/main/recovery-registry').listRecoveryTransactions()).transactions.length,0);
  await assert.rejects(f.archive.confirm(plan.planId,true),/失效/);
 });
});
