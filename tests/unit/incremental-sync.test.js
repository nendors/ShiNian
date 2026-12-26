'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {IncrementalSync,buildSyncPlan}=require('../../src/main/incremental-sync'),{configureRecoveryRegistry,listRecoveryTransactions}=require('../../src/main/recovery-registry');
async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-incremental-')),source=path.join(root,'source'),target=path.join(root,'target'),trashDir=path.join(root,'trash');await fs.mkdir(source);await fs.mkdir(target);await fs.mkdir(trashDir);configureRecoveryRegistry(path.join(root,'recovery'));
 const cfg={history:[],syncProtectedRoots:[],watches:[]},recycled=[];let failSave=false,saves=0;
 const sync=new IncrementalSync({settings:()=>cfg,history:()=>cfg.history,save:async()=>{saves++;if(failSave)throw Error('synthetic history crash');},trash:async file=>{const moved=path.join(trashDir,String(recycled.length));await fs.rename(file,moved);recycled.push(moved);},cloudCheck:async()=>new Set()});
 t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));return{root,source,target,trashDir,cfg,recycled,sync,saves:()=>saves,setFail:value=>{failSave=value;}};
}
const task={id:'sync',label:'同步测试'};
test('incremental preview is read only; missing nested files copy, equal bytes and unrelated target remain, preview repeat does not duplicate',async t=>{
 const f=await fixture(t),nested=path.join(f.source,'nested');await fs.mkdir(nested);await fs.writeFile(path.join(nested,'a.txt'),'source original');await fs.writeFile(path.join(f.source,'same.txt'),'equal');await fs.writeFile(path.join(f.target,'same.txt'),'equal');await fs.writeFile(path.join(f.target,'extra.txt'),'keep');
 const before=await f.sync.preview(f.source,f.target);assert.deepEqual(before.counts,{add:1,update:0,same:1,conflict:0,extra:1});assert.equal(f.saves(),0);await assert.rejects(fs.access(path.join(f.target,'nested')));
 const result=await f.sync.confirm(before.token,task);assert.equal(result.copied,1);assert.equal(result.blocked,0);assert.equal(await fs.readFile(path.join(f.target,'nested','a.txt'),'utf8'),'source original');assert.equal(await fs.readFile(path.join(f.source,'nested','a.txt'),'utf8'),'source original');assert.equal(await fs.readFile(path.join(f.target,'extra.txt'),'utf8'),'keep');
 assert.equal(f.cfg.history[0].localSync.relative,path.join('nested','a.txt'));assert.deepEqual((await f.sync.preview(f.source,f.target)).counts,{add:0,update:0,same:2,conflict:0,extra:1});
});
test('only explicitly enabled verified managed target is updated; prior target version remains recoverable and source is retained',async t=>{
 const f=await fixture(t),source=path.join(f.source,'a.txt'),target=path.join(f.target,'a.txt');await fs.writeFile(source,'version one');
 let p=await f.sync.preview(f.source,f.target);await f.sync.confirm(p.token,task);await fs.writeFile(source,'version two');
 p=await f.sync.preview(f.source,f.target,false);assert.equal(p.counts.conflict,1);assert.equal(await fs.readFile(target,'utf8'),'version one');
 p=await f.sync.preview(f.source,f.target,true);assert.equal(p.counts.update,1);
 const r=await f.sync.confirm(p.token,task);assert.equal(r.updated,1);assert.equal(r.blocked,0);assert.equal(await fs.readFile(source,'utf8'),'version two');assert.equal(await fs.readFile(target,'utf8'),'version two');assert.equal(await fs.readFile(f.recycled[0],'utf8'),'version one');assert.ok(f.cfg.history[1].replacedAt);assert.equal(f.cfg.history[0].pendingRecycle.length,0);
 await fs.writeFile(target,'user edit');await fs.writeFile(source,'version three');p=await f.sync.preview(f.source,f.target,true);assert.equal(p.counts.conflict,1);assert.equal(p.counts.update,0);assert.equal(await fs.readFile(target,'utf8'),'user edit');
});
test('changed source and target after preview cannot be overwritten; unrelated actual eligible file succeeds',async t=>{
 const f=await fixture(t),a=path.join(f.source,'a.txt'),b=path.join(f.source,'b.txt'),c=path.join(f.source,'c.txt');await fs.writeFile(a,'a');await fs.writeFile(b,'b');await fs.writeFile(c,'c');
 const p=await f.sync.preview(f.source,f.target);await fs.writeFile(path.join(f.target,'a.txt'),'competing');await fs.writeFile(b,'new b');
 const r=await f.sync.confirm(p.token,task);assert.equal(r.copied,1);assert.equal(r.blocked,2);assert.equal(await fs.readFile(path.join(f.target,'a.txt'),'utf8'),'competing');assert.equal(await fs.readFile(b,'utf8'),'new b');await assert.rejects(fs.access(path.join(f.target,'b.txt')));assert.equal(await fs.readFile(path.join(f.target,'c.txt'),'utf8'),'c');
});
test('unmanaged existing target never overwritten and case-variant intermediate directory conflict remains',async t=>{
 const f=await fixture(t);await fs.mkdir(path.join(f.source,'new'));await fs.mkdir(path.join(f.target,'NEW'));await fs.writeFile(path.join(f.source,'new','x.txt'),'new');await fs.writeFile(path.join(f.source,'a.txt'),'source');await fs.writeFile(path.join(f.target,'a.txt'),'target');
 const p=await f.sync.preview(f.source,f.target,true);assert.equal(p.counts.conflict,2);assert.equal(p.counts.update,0);await f.sync.confirm(p.token,task);assert.equal(await fs.readFile(path.join(f.target,'a.txt'),'utf8'),'target');assert.deepEqual(await fs.readdir(path.join(f.target,'NEW')),[]);
});
test('protected/overlapping/monitored-output folders fail before reads; failure to save history retains recovery evidence and source bytes',async t=>{
 const f=await fixture(t);await assert.rejects(buildSyncPlan(f.source,f.source),/不重叠/);f.cfg.syncProtectedRoots=[f.target];await assert.rejects(f.sync.preview(f.source,f.target),/同步保护/);f.cfg.syncProtectedRoots=[];f.cfg.watches=[f.target];await assert.rejects(f.sync.preview(f.source,f.target),/自动整理/);f.cfg.watches=[];
 const src=path.join(f.source,'a.txt'),dest=path.join(f.target,'a.txt');await fs.writeFile(src,'recoverable');const p=await f.sync.preview(f.source,f.target);f.setFail(true);await assert.rejects(f.sync.confirm(p.token,task),/history crash/);assert.equal(await fs.readFile(src,'utf8'),'recoverable');assert.equal(await fs.readFile(dest,'utf8'),'recoverable');const rows=await listRecoveryTransactions({});assert.ok(rows.transactions.some(row=>row.operation==='verified-copy'));
});

test('explicit empty-folder sync preserves existing directories and temp downloads; default does not create empty folders',async t=>{
 const f=await fixture(t);await fs.mkdir(path.join(f.source,'parent','empty'),{recursive:true});await fs.mkdir(path.join(f.source,'existing'));await fs.mkdir(path.join(f.target,'existing'));await fs.writeFile(path.join(f.target,'existing','retain.txt'),'keep');await fs.writeFile(path.join(f.source,'unfinished.crdownload'),'partial');
 let p=await f.sync.preview(f.source,f.target,false);assert.equal(p.counts.add,0);assert.equal(p.counts.ignored,1);await f.sync.confirm(p.token,task);await assert.rejects(fs.access(path.join(f.target,'parent')));
 p=await f.sync.preview(f.source,f.target,false,true);assert.equal(p.counts.add,1);assert.equal(p.counts.emptyFolders,1);assert.equal(p.counts.same,1);assert.equal(p.counts.ignored,1);
 const result=await f.sync.confirm(p.token,task);assert.equal(result.copied,1);assert.equal(result.copiedFolders,1);assert.deepEqual(await fs.readdir(path.join(f.target,'parent','empty')),[]);assert.deepEqual(await fs.readdir(path.join(f.source,'parent','empty')),[]);assert.equal(await fs.readFile(path.join(f.target,'existing','retain.txt'),'utf8'),'keep');await assert.rejects(fs.access(path.join(f.target,'unfinished.crdownload')));
});
test('empty-folder preview refuses if directory gains a new file or competing target exists before confirmation',async t=>{
 const f=await fixture(t);await fs.mkdir(path.join(f.source,'one'));await fs.mkdir(path.join(f.source,'two'));const p=await f.sync.preview(f.source,f.target,false,true);assert.equal(p.counts.emptyFolders,2);
 await fs.writeFile(path.join(f.source,'one','arrived.txt'),'preserve');await fs.writeFile(path.join(f.target,'two'),'competitor');
 const r=await f.sync.confirm(p.token,task);assert.equal(r.copied,0);assert.equal(r.blocked,2);await assert.rejects(fs.access(path.join(f.target,'one')));assert.equal(await fs.readFile(path.join(f.target,'two'),'utf8'),'competitor');
});

test('manual incremental review classifies absent sources by durable identity and bytes, but never deletes targets',async t=>{
 const f=await fixture(t),good=path.join(f.source,'managed.txt'),changed=path.join(f.source,'changed.txt');await fs.writeFile(good,'original');await fs.writeFile(changed,'changed original');
 const add=await f.sync.preview(f.source,f.target);await f.sync.confirm(add.token,task);await fs.unlink(good);await fs.unlink(changed);await fs.writeFile(path.join(f.target,'changed.txt'),'edited independently');await fs.writeFile(path.join(f.target,'unmanaged.txt'),'unmanaged');
 const prevSaves=f.saves(),p=await f.sync.preview(f.source,f.target,true);
 assert.deepEqual(p.extraBreakdown,{managedUnchanged:1,changedOrUnverified:1,unmanaged:1});assert.equal(p.counts.extra,3);assert.equal(p.counts.update,0);assert.equal(f.saves(),prevSaves);
 assert.equal(p.rows.find(x=>x.relative==='managed.txt').status,'extra-managed');assert.equal(p.rows.find(x=>x.relative==='changed.txt').status,'extra-changed');assert.equal(p.rows.find(x=>x.relative==='unmanaged.txt').status,'extra-unmanaged');
 const r=await f.sync.confirm(p.token,task);assert.equal(r.copied+r.updated+r.blocked,0);assert.equal(f.recycled.length,0);assert.equal(await fs.readFile(path.join(f.target,'managed.txt'),'utf8'),'original');assert.equal(await fs.readFile(path.join(f.target,'changed.txt'),'utf8'),'edited independently');
 const fast=await buildSyncPlan(f.source,f.target,{history:f.cfg.history,reviewExtras:false});assert.equal(fast.extras,3);assert.equal(fast.rows.length,0);assert.equal(fast.extraBreakdown,null);
});

test('manual review reports unique byte-identical source rename as a possibility only and never moves or deletes the old target',async t=>{
 const f=await fixture(t),a=path.join(f.source,'old.txt'),b=path.join(f.source,'new.txt');await fs.writeFile(a,'identical unique payload');let p=await f.sync.preview(f.source,f.target);await f.sync.confirm(p.token,task);await fs.rename(a,b);
 p=await f.sync.preview(f.source,f.target,true);assert.equal(p.counts.add,1);assert.match(p.rows.find(r=>r.relative==='old.txt').reason,/new\.txt 内容相同，可能是改名或移动/);assert.equal(await fs.readFile(path.join(f.target,'old.txt'),'utf8'),'identical unique payload');
 await f.sync.confirm(p.token,task);assert.equal(await fs.readFile(path.join(f.target,'old.txt'),'utf8'),'identical unique payload');assert.equal(await fs.readFile(path.join(f.target,'new.txt'),'utf8'),'identical unique payload');assert.equal(f.recycled.length,0);
});

test('manual same-name conflict retains original source, differing target, and verified deterministic alternate; never grants managed overwrite',async t=>{
 const f=await fixture(t),source=path.join(f.source,'both.txt'),target=path.join(f.target,'both.txt');await fs.writeFile(source,'source revision');await fs.writeFile(target,'target revision');
 let p=await f.sync.preview(f.source,f.target,true);assert.equal(p.rows[0].canKeepBoth,true);
 const alt=await f.sync.prepareConflict(p.token,'both.txt');assert.equal(alt.alreadyPresent,false);await assert.rejects(fs.access(alt.target));assert.equal(f.saves(),0);
 const result=await f.sync.confirmConflict(alt.token,task,true);assert.equal(await fs.readFile(alt.target,'utf8'),'source revision');assert.equal(await fs.readFile(source,'utf8'),'source revision');assert.equal(await fs.readFile(target,'utf8'),'target revision');
 assert.equal(result.record.localSync,undefined);assert.equal(result.record.localSyncConflict.originalTarget,target);assert.equal(f.recycled.length,0);
 p=await f.sync.preview(f.source,f.target,true);assert.equal(p.counts.update,0);const repeat=await f.sync.prepareConflict(p.token,'both.txt');assert.equal(repeat.alreadyPresent,true);assert.equal(repeat.target,alt.target);
});
test('manual alternate copy refuses stale proof, competing alternate, case/type conflict or unconfirmed execution',async t=>{
 const f=await fixture(t),src=path.join(f.source,'both.txt'),dest=path.join(f.target,'both.txt');await fs.writeFile(src,'source revision');await fs.writeFile(dest,'target revision');
 let p=await f.sync.preview(f.source,f.target);let alt=await f.sync.prepareConflict(p.token,'both.txt');await fs.writeFile(dest,'user modified');await assert.rejects(f.sync.confirmConflict(alt.token,task,true),/变化|changed/i);await assert.rejects(fs.access(alt.target));assert.equal(await fs.readFile(dest,'utf8'),'user modified');
 p=await f.sync.preview(f.source,f.target);alt=await f.sync.prepareConflict(p.token,'both.txt');await fs.writeFile(alt.target,'competing file');await assert.rejects(f.sync.confirmConflict(alt.token,task,true),/占用/);assert.equal(await fs.readFile(alt.target,'utf8'),'competing file');
 await fs.unlink(alt.target);p=await f.sync.preview(f.source,f.target);alt=await f.sync.prepareConflict(p.token,'both.txt');await assert.rejects(f.sync.confirmConflict(alt.token,task,false),/无效/);await assert.rejects(fs.access(alt.target));
 await fs.mkdir(path.join(f.target,'type.txt'));await fs.writeFile(path.join(f.source,'type.txt'),'file');p=await f.sync.preview(f.source,f.target);assert.equal(p.rows.find(x=>x.relative==='type.txt').canKeepBoth,false);await assert.rejects(f.sync.prepareConflict(p.token,'type.txt'),/普通文件/);
});

test('manual sync rejects ambiguous aliases and client-private roots, and unknown local residency before any content work',async t=>{
 const f=await fixture(t),{eligibleRoots,rootEvidence,rootProof,checkedRoots}=require('../../src/main/incremental-sync');
 const src=path.join(f.source,'x.txt'),dest=path.join(f.target,'x.txt');await fs.writeFile(src,'keep original');
 assert.throws(()=>eligibleRoots(f.source,f.source.toUpperCase(),[],[]),/不重叠/);
 assert.throws(()=>eligibleRoots(f.source,f.target,[],[f.target.toUpperCase()]),/自动整理来源/);
 const provider=path.join(f.root,'.SynologyWorkingDirectory');await fs.mkdir(provider);await fs.writeFile(path.join(provider,'private.txt'),'private');
 await assert.rejects(f.sync.preview(provider,f.target),/客户端内部/);
 f.sync.privateRoots=()=>[f.source.toUpperCase()];await assert.rejects(f.sync.preview(f.source,f.target),/应用或系统私有/);f.sync.privateRoots=()=>[];
 let probes=[];f.sync.residency=async(files,recursive)=>{probes.push({files,recursive});return false;};
 await assert.rejects(f.sync.preview(f.source,f.target),/本机状态未知/);
 assert.deepEqual(probes,[{files:[f.source,f.target],recursive:true}]);assert.equal(f.saves(),0);await assert.rejects(fs.access(dest));
 const a=rootEvidence(await rootProof(f.source)),b=rootEvidence(await rootProof(f.target));delete a.birthtimeNsExact;await assert.rejects(checkedRoots(f.source,f.target,{source:a,target:b}),/创建标记/);
 assert.equal(await fs.readFile(src,'utf8'),'keep original');assert.equal(await fs.readFile(path.join(provider,'private.txt'),'utf8'),'private');
});

test('current residency is rechecked before confirm and before copying each path, preserving files and refusing uncertain state',async t=>{
 const f=await fixture(t),source=path.join(f.source,'x.txt'),target=path.join(f.target,'x.txt');await fs.writeFile(source,'original');
 let phase='preview';const checks=[];f.sync.residency=async(files,recursive)=>{checks.push({phase,files,recursive});return phase==='preview'||phase==='confirm-item'&&recursive;};
 let p=await f.sync.preview(f.source,f.target);phase='offline';await assert.rejects(f.sync.confirm(p.token,task),/本机状态未知/);await assert.rejects(fs.access(target));assert.equal(f.saves(),0);
 phase='preview';p=await f.sync.preview(f.source,f.target);phase='confirm-item';const result=await f.sync.confirm(p.token,task);assert.equal(result.blocked,1);assert.equal(result.copied,0);assert.ok(checks.some(c=>c.phase==='confirm-item'&&!c.recursive&&c.files.includes(source)));
 assert.equal(await fs.readFile(source,'utf8'),'original');await assert.rejects(fs.access(target));
});

test('actual Windows metadata-only recursive preflight refuses a client-private descendant while ordinary direct file is resident',{skip:process.platform!=='win32'},async t=>{
 const f=await fixture(t),{localResidency}=require('../../src/main/incremental-sync'),file=path.join(f.source,'ordinary.txt');await fs.writeFile(file,'local bytes');
 assert.equal(await localResidency([f.source,f.target],true),true);assert.equal(await localResidency([file],false),true);
 const privateDir=path.join(f.target,'.SynologyWorkingDirectory');await fs.mkdir(privateDir);await fs.writeFile(path.join(privateDir,'private.txt'),'never read body');
 assert.equal(await localResidency([f.source,f.target],true),false);assert.equal(await localResidency([f.target],false),true);
 await assert.rejects(f.sync.preview(f.source,f.target),/本机状态未知/);await assert.rejects(fs.access(path.join(f.target,'ordinary.txt')));assert.equal(await fs.readFile(file,'utf8'),'local bytes');
});

test('filesystem worker returns actual same fingerprint with exact identity, refuses stale inputs and linked ancestor before body proof',async t=>{
 const f=await fixture(t),native=require('../../src/main/filesystem'),file=path.join(f.source,'sample.txt');await fs.writeFile(file,'real actual file');
 const original=await native.lstat(file),proof=await native.syncEntryProof(file,original,false);assert.equal(proof.fingerprint,await native.fingerprint(file));assert.equal(proof.stat.inoExact,original.inoExact);assert.equal(proof.stat.birthtimeNsExact,original.birthtimeNsExact);
 await fs.writeFile(file,'different bytes');await assert.rejects(native.syncEntryProof(file,original,false),/变化/);
 const alias=path.join(f.root,'alias');await fs.symlink(f.source,alias,process.platform==='win32'?'junction':'dir');
 await assert.rejects(native.syncEntryProof(path.join(alias,'sample.txt'),null,false),/变化/);
 await assert.rejects(native.syncRootProof(alias),/变化/);
 assert.equal(await fs.readFile(file,'utf8'),'different bytes');assert.deepEqual(await fs.readdir(f.target),[]);
});
