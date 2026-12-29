'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {GraphStore}=require('../../src/main/graph-store.cjs'),{InitialGraphExport,OUTPUT}=require('../../src/main/graph-export.cjs'),{inferNameRelations}=require('../../src/main/graph-relations.cjs');
const {configureRecoveryRegistry}=require('../../src/main/recovery-registry');
async function fixture(t){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-graph-store-'));t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const root=path.join(dir,'root'),privateDir=path.join(dir,'private');await fs.mkdir(root);await fs.mkdir(privateDir);
 await fs.writeFile(path.join(root,'project-plan_v1.txt'),'never publish this');await fs.writeFile(path.join(root,'project-plan_v2.txt'),'private text');
 const db=path.join(privateDir,'graph.sqlite');configureRecoveryRegistry(path.join(privateDir,'registry'));
 const policy=()=>({privateRoots:[privateDir]});const store=new GraphStore(db,{policy});
 const recycled=[];const trash=async file=>{const target=path.join(privateDir,"recycled-"+recycled.length+".html");await fs.rename(file,target);recycled.push(target);};
 const exporter=new InitialGraphExport({workspace:path.join(privateDir,'stage'),options:policy,saveRecord:(r,s,e)=>store.save(r,s,e),loadRegistered:id=>store.registeredSnapshot(id),trash});
 return {dir,root,privateDir,db,policy,store,exporter,recycled,target:path.join(root,OUTPUT)};
}
test('actual persistent production graph export, inferred relation, restart and exact verified open',async t=>{
 const f=await fixture(t);assert.deepEqual(await f.store.list(),[]);
 const p=await f.exporter.preview(f.root);assert.equal(p.fileCount,2);const r=await f.exporter.confirm(p.token);assert.equal(r.complete,true);
 const restarted=new GraphStore(f.db,{policy:f.policy});assert.equal((await restarted.list())[0].id,r.record.id);
 const snap=await restarted.snapshot(r.record.id);assert.equal(snap.entries.length,2);assert.equal(await restarted.verifiedFile(r.record.id),f.target);
 const html=await fs.readFile(f.target,'utf8');assert.match(html,/"evidence":"name-overlap"/);assert.ok(!html.includes('never publish this'));assert.ok(!html.includes(f.privateDir));
 await fs.appendFile(f.target,'tampering');await assert.rejects(restarted.verifiedFile(r.record.id),/变化|改变/);
});
test('root replacement blocks opening; evidence remains in private database',async t=>{
 const f=await fixture(t),p=await f.exporter.preview(f.root),r=await f.exporter.confirm(p.token);
 await fs.rename(f.root,f.root+'-old');await fs.mkdir(f.root);await fs.copyFile(path.join(f.root+'-old',OUTPUT),f.target);
 await assert.rejects(f.store.verifiedFile(r.record.id),/身份变化/);assert.equal((await f.store.list()).length,1);
});
test('database symlink or unexpected journal refuses writes and leaves files untouched',async t=>{
 const f=await fixture(t),other=path.join(f.privateDir,'other');await fs.writeFile(other,'protected fixture');
 // Native symlink support isn't universal on Windows; use hardlink fixture instead.
 await fs.link(other,f.db);await assert.rejects(f.store.list(),/不安全/);assert.equal(await fs.readFile(other,'utf8'),'protected fixture');
 await fs.unlink(f.db);await fs.writeFile(f.db+'-journal','unknown journal');await assert.rejects(f.store.list(),/未核验/);assert.equal(await fs.readFile(f.db+'-journal','utf8'),'unknown journal');
});
test('name inference is symmetric evidence only, bounded groups, never content proof',()=>{
 const all=Array.from({length:1000},(_,i)=>({id:String(i),relative:'project-plan_v'+i+'.txt'}));const r=inferNameRelations(all);
 assert.ok(r.length>0&&r.length<=120);assert.ok(r.every(e=>e.type==='similar'&&e.evidence==='name-overlap'&&e.confidence<1));
});
test('reserved graph output is excluded from normal metadata scan, rule planning and rename',async t=>{
 const f=await fixture(t),p=await f.exporter.preview(f.root);await f.exporter.confirm(p.token);
 const {scanGraphRoot}=require('../../src/main/graph-index.cjs');const s=await scanGraphRoot(f.root,{privateRoots:[f.privateDir]});assert.equal(s.complete,true);assert.equal(s.entries.length,2);
 const {plan}=require('../../src/main/organizer');const result=await plan(f.target,{},true);assert.ok(result.skipped);
 const {isTemporaryName,isGraphPath}=require('../../src/main/temporary-files');assert.ok(isTemporaryName(OUTPUT));assert.ok(isGraphPath(f.target));
 assert.throws(()=>require('../../src/main/rename-history').validateFileName(OUTPUT),/文件名/);
 const {snapshotTree}=require('../../src/main/directory-tree');await assert.rejects(snapshotTree(f.root),/图谱/);
});
test('actual duplicate index and local incremental sync do not process or replicate graph HTML',async t=>{
 const f=await fixture(t),p=await f.exporter.preview(f.root);await f.exporter.confirm(p.token);
 const {DuplicateIndex}=require('../../src/main/duplicate-index'),idx=new DuplicateIndex(path.join(f.privateDir,'dupes.sqlite'));await idx.load();try{
 assert.deepEqual((await idx.targetFiles(f.root)).sort(),[path.join(f.root,'project-plan_v1.txt'),path.join(f.root,'project-plan_v2.txt')].sort());
 assert.equal(await idx.inspect(f.target),null);await assert.rejects(idx.walk(f.root,()=>{}),/图谱/);
 const dest=path.join(f.dir,'destination');await fs.mkdir(dest);
 const {buildSyncPlan}=require('../../src/main/incremental-sync');const sync=await buildSyncPlan(f.root,dest,{residency:async()=>true});
 assert.equal(sync.rows.find(row=>row.relative===OUTPUT).status,'ignored');
 await fs.writeFile(path.join(dest,OUTPUT),'user graph content');const next=await buildSyncPlan(f.root,dest,{residency:async()=>true});assert.equal(next.rows.find(row=>row.relative===OUTPUT).status,'ignored');
 assert.equal(await fs.readFile(path.join(dest,OUTPUT),'utf8'),'user graph content');
 }finally{idx.close();}
});
test('registered refresh uses CAS, verified old copy, unchanged no-write and restart',async t=>{
 const f=await fixture(t),p=await f.exporter.preview(f.root),r=await f.exporter.confirm(p.token),id=r.record.id;
 const original=await fs.readFile(f.target),before=await fs.stat(f.target);
 const unchanged=await f.exporter.previewRefresh(id);assert.equal(unchanged.unchanged,true);assert.equal((await fs.stat(f.target)).ino,before.ino);
 await fs.rename(path.join(f.root,'project-plan_v1.txt'),path.join(f.root,'renamed_v1.txt'));
 await fs.unlink(path.join(f.root,'project-plan_v2.txt'));await fs.writeFile(path.join(f.root,'new.txt'),'new original');
 const previous=await f.store.get(id),next=await f.exporter.previewRefresh(id);
 assert.equal(next.delta.added,1);assert.equal(next.delta.removed,1);assert.equal(next.delta.moved,1);
 assert.deepEqual(await fs.readFile(f.target),original);
 const done=await f.exporter.confirm(next.token);assert.equal(done.complete,true,done.warning);assert.equal(done.refreshed,true);
 assert.deepEqual(await fs.readFile(f.recycled[0]),original);assert.equal(f.recycled.length,1);
 const reopened=new GraphStore(f.db,{policy:f.policy});assert.equal((await reopened.get(id)).revision,2);assert.equal(await reopened.verifiedFile(id),f.target);
 assert.deepEqual((await reopened.snapshot(id)).entries.map(e=>e.relative).sort(),['new.txt','renamed_v1.txt']);
 assert.equal(await fs.readFile(path.join(f.root,'new.txt'),'utf8'),'new original');
 await assert.rejects(f.exporter.confirm(next.token),/过期/);
 await assert.rejects(f.store.save({...done.record},await reopened.snapshot(id),previous),/冲突/);
 assert.equal((await f.store.get(id)).revision,2);
});
test('refresh blocks changed, missing or replaced generated target, and changes after preview',async t=>{
 const f=await fixture(t),p=await f.exporter.preview(f.root),r=await f.exporter.confirm(p.token),id=r.record.id;
 await fs.writeFile(path.join(f.root,'new.txt'),'1');let next=await f.exporter.previewRefresh(id);
 await fs.writeFile(path.join(f.root,'new.txt'),'2');
 await assert.rejects(f.exporter.confirm(next.token),/变化/);
 next=await f.exporter.previewRefresh(id);await fs.appendFile(f.target,'user edit');
 await assert.rejects(f.exporter.confirm(next.token),/变化|改变/);
 assert.match(await fs.readFile(f.target,'utf8'),/user edit$/);
 await assert.rejects(f.exporter.previewRefresh(id),/变化|改变/);
 await fs.unlink(f.target);await assert.rejects(f.exporter.previewRefresh(id));
 await fs.writeFile(f.target,'unrelated user file');await assert.rejects(f.exporter.previewRefresh(id),/变化|改变/);
 assert.equal(await fs.readFile(f.target,'utf8'),'unrelated user file');assert.equal((await f.store.get(id)).revision,1);assert.equal(f.recycled.length,0);
});
test('index persistence failure keeps both generated versions and recovery registration, never trashes old',async t=>{
 const f=await fixture(t),p=await f.exporter.preview(f.root),r=await f.exporter.confirm(p.token),id=r.record.id,old=await fs.readFile(f.target);
 await fs.writeFile(path.join(f.root,'another.txt'),'original');
 const next=await f.exporter.previewRefresh(id);f.exporter.saveRecord=async()=>{throw Error('injected index failure')};
 await assert.rejects(f.exporter.confirm(next.token),/injected index failure.*保留旧图谱/);
 assert.equal((await f.store.get(id)).revision,1);assert.equal(f.recycled.length,0);assert.notDeepEqual(await fs.readFile(f.target),old);
 const recover=(await fs.readdir(f.root)).find(x=>x.startsWith('.shinian-overwrite-'));assert.ok(recover);
 assert.deepEqual(await fs.readFile(path.join(f.root,recover,'previous',OUTPUT)),old);
 assert.equal(await fs.readFile(path.join(f.root,'another.txt'),'utf8'),'original');
 await assert.rejects(f.store.verifiedFile(id),/变化|改变/);
});
test('interrupted old-version recycle retains prior copy after durable new registration',async t=>{
 const f=await fixture(t),p=await f.exporter.preview(f.root),r=await f.exporter.confirm(p.token),id=r.record.id,old=await fs.readFile(f.target);
 await fs.writeFile(path.join(f.root,'another.txt'),'original');const next=await f.exporter.previewRefresh(id);
 f.exporter.trash=async()=>{throw Error('injected recycle failure')};
 const result=await f.exporter.confirm(next.token);assert.equal(result.refreshed,true);assert.equal(result.complete,false);assert.equal((await f.store.get(id)).revision,2);
 const recover=(await fs.readdir(f.root)).find(x=>x.startsWith('.shinian-overwrite-'));assert.ok(recover);
 assert.deepEqual(await fs.readFile(path.join(f.root,recover,'previous',OUTPUT)),old);
 assert.equal(await f.store.verifiedFile(id),f.target);
});
test('two refresh previews cannot replay old registered revision, no second recycle',async t=>{
 const f=await fixture(t),p=await f.exporter.preview(f.root),r=await f.exporter.confirm(p.token),id=r.record.id;
 await fs.writeFile(path.join(f.root,'additional.txt'),'original');
 const a=await f.exporter.previewRefresh(id),b=await f.exporter.previewRefresh(id);
 assert.equal((await f.exporter.confirm(a.token)).complete,true);
 await assert.rejects(f.exporter.confirm(b.token),/修订变化/);
 assert.equal(f.recycled.length,1);assert.equal((await f.store.get(id)).revision,2);
 assert.equal((await f.exporter.previewRefresh(id)).unchanged,true);
});
test('trusted graph refresh applies actual SQLite entry delta, not delete/reinsert unchanged entries',async t=>{
 const f=await fixture(t);await fs.writeFile(path.join(f.root,'unchanged.txt'),'same');
 const p=await f.exporter.preview(f.root),r=await f.exporter.confirm(p.token),id=r.record.id;
 const {DatabaseSync}=require('node:sqlite'),db=new DatabaseSync(f.db);
 try {db.exec("CREATE TABLE audit(op TEXT); CREATE TRIGGER graph_insert AFTER INSERT ON graph_entries BEGIN INSERT INTO audit VALUES('insert'); END; CREATE TRIGGER graph_update AFTER UPDATE ON graph_entries BEGIN INSERT INTO audit VALUES('update'); END; CREATE TRIGGER graph_delete AFTER DELETE ON graph_entries BEGIN INSERT INTO audit VALUES('delete'); END;");}finally{db.close();}
 await fs.appendFile(path.join(f.root,'project-plan_v1.txt'),'changed');
 await fs.unlink(path.join(f.root,'project-plan_v2.txt'));await fs.writeFile(path.join(f.root,'new.txt'),'new original');
 const refresh=await f.exporter.previewRefresh(id);assert.equal(refresh.delta.unchanged,1);
 assert.equal((await f.exporter.confirm(refresh.token)).complete,true);
 const read=new DatabaseSync(f.db,{readOnly:true});
 try{assert.deepEqual(read.prepare('SELECT op FROM audit ORDER BY op').all().map(r=>r.op),['delete','insert','update']);}finally{read.close();}
 assert.equal((await f.store.get(id)).revision,2);
 assert.deepEqual((await f.store.snapshot(id)).entries.map(e=>e.relative).sort(),['new.txt','project-plan_v1.txt','unchanged.txt']);
 assert.equal(await fs.readFile(path.join(f.root,'unchanged.txt'),'utf8'),'same');
});
