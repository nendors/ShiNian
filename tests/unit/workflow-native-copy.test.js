'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {execute}=require('../../src/main/organizer'),{configureRecoveryRegistry,inspectRecoveryTransaction}=require('../../src/main/recovery-registry');
const linux={skip:process.platform!=='linux'},data='independent historical copy bytes',present=f=>fs.access(f).then(()=>true,()=>false);
async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-native-copy-')),source=path.join(root,'source.txt'),destination=path.join(root,'out'),target=path.join(destination,'copy.txt'),folder=path.join(root,'registry');
 t.after(()=>fs.rm(root,{recursive:true,force:true}));await fs.mkdir(destination);await fs.writeFile(source,data);
 const registry=configureRecoveryRegistry(folder),original=await fs.stat(source,{bigint:true});
 const run=()=>execute({source,target,action:'copy',conflictPolicy:'skip',requireNativeCopy:true});
 return {root,source,destination,target,folder,registry,original,run};
}
test('explicit native ordinary copy publishes independent single-link object without unlinking staged payload',linux,async t=>{
 const f=await fixture(t),result=await f.run(),d=result.copyRecovery,source=await fs.stat(f.source,{bigint:true}),target=await fs.stat(f.target,{bigint:true});
 console.log('native-copy evidence',JSON.stringify({nlink:Number(target.nlink),stagePresent:await present(path.join(d.root,'incoming')),publication:d.copyPublication||'old-link'}));
 assert.equal(source.ino,f.original.ino);assert.notEqual(source.ino,target.ino);assert.equal(target.nlink,1n);assert.equal(await present(path.join(d.root,'incoming')),false);assert.equal(await fs.readFile(f.source,'utf8'),data);assert.equal(await fs.readFile(f.target,'utf8'),data);
});
async function failedRegistration(f){
 const id=(await fs.readdir(f.folder)).find(n=>/^[a-f0-9-]{36}\.json$/.test(n))?.slice(0,-5);assert.ok(id);
 return f.registry.inspect(id);
}
test('native copy binds persisted stage and published inode and finalizes only metadata retention',linux,async t=>{
 const f=await fixture(t),result=await f.run(),d=result.copyRecovery;
 const binding=await require('../../src/main/recovery-registry').nativeCopyRegistration(d.id);
 assert.equal(binding.record.copyPublication,'linux-rename-v1');assert.deepEqual(binding.record.sourceProof,d.sourceProof);assert.deepEqual(binding.record.workflowBinding,d.workflowBinding);
 assert.deepEqual(binding.events[0].copyObjectProof,d.stagedProof);assert.deepEqual(binding.events[1].copyObjectProof,d.targetProof);assert.equal(d.stagedProof.inoExact,d.targetProof.inoExact);
 const h=await fs.open(path.join(f.root,'history.json'),'wx');try{await h.writeFile(JSON.stringify(result));await h.sync();}finally{await h.close();}
 const finalize=require('../../src/main/verified-copy').finalizeVerifiedCopy,done=await finalize(result);
 assert.equal(done.complete,false);assert.equal(done.copied,true);assert.equal(done.metadataRetained,true);
 assert.deepEqual(await fs.readdir(d.root),['RECOVERY.json']);assert.equal((await f.registry.inspect(d.id)).phase,'cleanup-pending');
 assert.equal((await finalize(result)).metadataRetained,true);assert.equal(await fs.readFile(f.target,'utf8'),data);
});
test('native copy target collision at the helper preserves competitor, source and registered private stage',linux,async t=>{
 const f=await fixture(t),handoff=require('../../src/main/custody-handoff'),actual=handoff.moveBound;
 t.mock.method(handoff,'moveBound',async plan=>{await fs.writeFile(f.target,'external competing target');return actual(plan);});
 await assert.rejects(f.run(),/原件与所有登记候选保留/);
 const info=await failedRegistration(f),stage=info.locations.staged.file;
 assert.equal(await fs.readFile(f.target,'utf8'),'external competing target');assert.equal(await fs.readFile(stage,'utf8'),data);assert.equal(await fs.readFile(f.source,'utf8'),data);
 assert.equal(info.phase,'recovery-required');assert.deepEqual(info.copyCandidates.map(c=>c.key),['staged']);
 const directory=path.join(f.root,'export');await fs.mkdir(directory);
 const p=await f.registry.prepareCopy(info.id,'staged',directory),out=await f.registry.confirmCopy(p.token);assert.equal(await fs.readFile(out.file,'utf8'),data);
});
test('lost native acknowledgement after publication retains real output, rejects same-byte target substitution',linux,async t=>{
 const f=await fixture(t),handoff=require('../../src/main/custody-handoff'),actual=handoff.moveBound;
 t.mock.method(handoff,'moveBound',async plan=>{await actual(plan);throw Error('native acknowledgement lost');});
 await assert.rejects(f.run(),/acknowledgement lost/);
 const info=await failedRegistration(f);assert.equal(info.phase,'recovery-required');assert.equal(await present(info.locations.staged.file),false);assert.equal(await fs.readFile(f.source,'utf8'),data);assert.equal(await fs.readFile(f.target,'utf8'),data);
 assert.deepEqual(info.copyCandidates.map(c=>c.key),['target']);
 const directory=path.join(f.root,'export');await fs.mkdir(directory);
 const good=await f.registry.prepareCopy(info.id,'target',directory);assert.ok(good.token);
 await fs.rename(f.target,path.join(f.root,'externally-retained.txt'));await fs.writeFile(f.target,data);
 assert.deepEqual((await f.registry.inspect(info.id)).copyCandidates,[]);await assert.rejects(f.registry.confirmCopy(good.token),/身份|变化/);
 await assert.rejects(f.registry.prepareCopy(info.id,'target',directory),/身份|变化/);assert.equal(await fs.readFile(path.join(f.root,'externally-retained.txt'),'utf8'),data);
});
test('native copy never publishes before durable stage proof and retains data on missing target receipt',linux,async t=>{
 for(const mode of ['stage-verified','target-installed'])await t.test(mode,async sub=>{
  const f=await fixture(sub),mark=f.registry.mark.bind(f.registry);
  sub.mock.method(f.registry,'mark',async(...args)=>{if(args[1]===mode)throw Error('simulated receipt write unavailable');return mark(...args);});
  await assert.rejects(f.run(),/持久事件未确认/);const info=await failedRegistration(f);
  assert.equal(info.phase,'recovery-required');assert.equal(await fs.readFile(f.source,'utf8'),data);
  if(mode==='stage-verified'){assert.equal(await present(f.target),false);assert.equal(await fs.readFile(info.locations.staged.file,'utf8'),data);assert.deepEqual(info.copyCandidates,[]);}
  else{assert.equal(await fs.readFile(f.target,'utf8'),data);assert.equal(await present(info.locations.staged.file),false);assert.deepEqual(info.copyCandidates.map(c=>c.key),['target']);}
 });
});
test('native copy rejects replaced staged inode at helper entrance and preserves both stages without adoption',linux,async t=>{
 const f=await fixture(t),handoff=require('../../src/main/custody-handoff'),actual=handoff.moveBound,external=path.join(f.root,'saved-original-stage');
 t.mock.method(handoff,'moveBound',async plan=>{await fs.rename(plan.source,external);await fs.writeFile(plan.source,data);return actual(plan);});
 await assert.rejects(f.run(),/原件与所有登记候选保留/);const info=await failedRegistration(f);
 assert.equal(await fs.readFile(f.source,'utf8'),data);assert.equal(await fs.readFile(external,'utf8'),data);assert.equal(await fs.readFile(info.locations.staged.file,'utf8'),data);assert.equal(await present(f.target),false);assert.deepEqual(info.copyCandidates,[]);
});
test('native copy source mutation at native entrance cannot be reported as success',linux,async t=>{
 const f=await fixture(t),handoff=require('../../src/main/custody-handoff'),actual=handoff.moveBound;
 t.mock.method(handoff,'moveBound',async plan=>{await fs.writeFile(f.source,'external new source');return actual(plan);});
 await assert.rejects(f.run(),/文件发生变化/);const info=await failedRegistration(f);
 assert.equal(info.phase,'recovery-required');assert.equal(await fs.readFile(f.source,'utf8'),'external new source');assert.equal(await fs.readFile(f.target,'utf8'),data);
});
test('native copy refuses hardlinked source, symlink, directory, overwrite and protected root before registration',linux,async t=>{
 for(const mode of ['hardlink','symlink','directory','overwrite','protected'])await t.test(mode,async sub=>{
  const f=await fixture(sub),item={source:f.source,target:f.target,action:'copy',conflictPolicy:'skip',requireNativeCopy:true};
  if(mode==='hardlink')await fs.link(f.source,path.join(f.root,'alias.txt'));
  if(mode==='symlink'){item.source=path.join(f.root,'source-link');await fs.symlink(f.source,item.source);}
  if(mode==='directory'){item.source=path.join(f.root,'source-dir');await fs.mkdir(item.source);}
  if(mode==='overwrite'){item.conflictPolicy='overwrite';await fs.writeFile(f.target,'competitor');}
  const opts=mode==='protected'?{protectedRoots:[f.destination]}:null;
  await assert.rejects(execute(item,null,null,()=>{},null,null,false,opts));assert.equal(await present(f.folder),false);assert.equal(await fs.readFile(f.source,'utf8'),data);
  if(mode==='overwrite')assert.equal(await fs.readFile(f.target,'utf8'),'competitor');else assert.equal(await present(f.target),false);
 });
});
test('native copy refuses destination higher-ancestor substitution at the kernel entrance',linux,async t=>{
 const f=await fixture(t),parent=path.join(f.destination,'inner');await fs.mkdir(parent);
 const source=f.source,target=path.join(parent,'copy.txt'),handoff=require('../../src/main/custody-handoff'),actual=handoff.moveBound;
 t.mock.method(handoff,'moveBound',async plan=>{
  const previous=f.destination+'-previous';await fs.rename(f.destination,previous);await fs.mkdir(f.destination);await fs.rename(path.join(previous,'inner'),parent);
  return actual(plan);
 });
 await assert.rejects(execute({source,target,action:'copy',requireNativeCopy:true}),/原件与所有登记候选保留/);
 const info=await failedRegistration(f);assert.equal(await fs.readFile(source,'utf8'),data);assert.equal(await fs.readFile(info.locations.staged.file,'utf8'),data);
 assert.equal(await present(target),false);assert.equal(info.phase,'recovery-required');
});
test('native copy cannot finalize with a substituted target, returned stage or tampered object proof',linux,async t=>{
 for(const mode of ['target','stage','proof'])await t.test(mode,async sub=>{
  const f=await fixture(sub),item=await f.run(),d=item.copyRecovery,stage=path.join(d.root,'incoming');
  if(mode==='target'){await fs.rename(f.target,path.join(f.root,'saved-target'));await fs.writeFile(f.target,data);}
  if(mode==='stage')await fs.writeFile(stage,'external unexpected payload');
  if(mode==='proof')item.copyRecovery.targetProof.inoExact='1';
  const result=await require('../../src/main/verified-copy').finalizeVerifiedCopy(item);
  assert.equal(result.complete,false);assert.equal(result.copied,undefined);assert.equal((await f.registry.inspect(d.id)).phase,'target-installed');assert.equal(await fs.readFile(f.source,'utf8'),data);assert.equal(await fs.readFile(f.target,'utf8'),data);
  if(mode==='stage')assert.equal(await fs.readFile(stage,'utf8'),'external unexpected payload');
 });
});
test('native copy recovery cannot borrow a malformed stage/installed receipt or a later hardlink',linux,async t=>{
 for(const mode of ['receipt','hardlink'])await t.test(mode,async sub=>{
  const f=await fixture(sub),item=await f.run(),d=item.copyRecovery,directory=path.join(f.root,'export');await fs.mkdir(directory);
  const info=await f.registry.inspect(d.id);assert.deepEqual(info.copyCandidates.map(c=>c.key),['target']);
  if(mode==='receipt'){
   const p=path.join(f.folder,d.id+'.jsonl'),events=(await fs.readFile(p,'utf8')).trim().split('\n').map(JSON.parse);events[1].copyObjectProof.birthtimeNsExact='1';await fs.writeFile(p,events.map(e=>JSON.stringify(e)).join('\n')+'\n');
   assert.deepEqual((await f.registry.inspect(d.id)).copyCandidates,[]);await assert.rejects(f.registry.prepareCopy(d.id,'target',directory),/事件|凭据/);
  }else{
   const plan=await f.registry.prepareCopy(d.id,'target',directory);await fs.link(f.target,path.join(f.root,'external-link'));await assert.rejects(f.registry.confirmCopy(plan.token),/链接|身份|变化/);
  }
  assert.equal(await fs.readFile(f.source,'utf8'),data);assert.equal(await fs.readFile(f.target,'utf8'),data);assert.deepEqual(await fs.readdir(directory),[]);
 });
});
