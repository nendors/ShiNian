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
 const exporter=new InitialGraphExport({workspace:path.join(privateDir,'stage'),options:policy,saveRecord:(r,s,e,change)=>store.save(r,s,e,change),loadRegistered:id=>store.registeredSnapshot(id),trash});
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

test('manual graph relation add/remove, exact source IDs, persisted revision, no original writes',async t=>{
 const f=await fixture(t),initial=await f.exporter.confirm((await f.exporter.preview(f.root)).token),id=initial.record.id;
 const a=await f.store.relationPage(id,{revision:1,search:'project-plan_v1'}),b=await f.store.relationPage(id,{revision:1,search:'project-plan_v2'});
 const from=a.items[0].id,to=b.items[0].id;assert.equal(a.items.length,1);assert.equal(b.items.length,1);
 const old=await fs.readFile(f.target),edit={op:'add',from,to},preview=await f.exporter.previewRelation(id,1,edit);
 assert.equal(preview.relationPreview.op,'add');assert.equal(preview.delta.unchanged,2);assert.deepEqual(await fs.readFile(f.target),old);
 const result=await f.exporter.confirm(preview.token);assert.equal(result.complete,true);
 const restarted=new GraphStore(f.db,{policy:f.policy}),record=await restarted.get(id);assert.equal(record.revision,2);
 assert.equal(record.explicitRelations.length,1);assert.equal(record.explicitRelations[0].evidence,'user-confirmed');
 assert.match(await fs.readFile(f.target,'utf8'),/"type":"manual"/);
 assert.deepEqual(await fs.readFile(f.recycled[0]),old);
 const page=await restarted.relationPage(id,{revision:2,anchor:from});assert.deepEqual(page.items.find(x=>x.id===to).relation,{from:record.explicitRelations[0].from,to:record.explicitRelations[0].to});
 await assert.rejects(f.exporter.previewRelation(id,2,{op:'add',from:to,to:from}),/已存在/);
 await assert.rejects(f.exporter.previewRelation(id,1,edit),/修订/);
 await assert.rejects(f.exporter.previewRelation(id,2,{op:'add',from,to:'c'.repeat(64)}),/不在/);
 const oldLink=page.items.find(x=>x.id===to).relation;
 const removal=await f.exporter.previewRelation(id,2,{op:'remove',...oldLink});
 assert.equal((await f.exporter.confirm(removal.token)).complete,true);
 assert.equal((await restarted.get(id)).explicitRelations.length,0);assert.equal((await restarted.get(id)).revision,3);
 const after=await fs.readFile(f.target,'utf8');assert.doesNotMatch(after,/"type":"manual"/);assert.match(after,/"type":"similar"/);
 assert.equal(await fs.readFile(path.join(f.root,'project-plan_v1.txt'),'utf8'),'never publish this');
 assert.equal(await fs.readFile(path.join(f.root,'project-plan_v2.txt'),'utf8'),'private text');
});
test('relation edit rejects stale evidence, unsafe payload, tampered output and disappearing files',async t=>{
 const f=await fixture(t),initial=await f.exporter.confirm((await f.exporter.preview(f.root)).token),id=initial.record.id;
 const snap=await f.store.snapshot(id),[a,b]=snap.entries.map(e=>e.id),edit={op:'add',from:a,to:b};
 await assert.rejects(f.exporter.previewRelation(id,1,{...edit,evidence:'forged'}),/无效/);
 await assert.rejects(f.exporter.previewRelation(id,1,{...edit,to:a}),/无效/);
 await assert.rejects(f.store.relationPage(id,{revision:1,offset:-1}),/范围/);
 await assert.rejects(f.store.relationPage(id,{revision:1,search:'x'.repeat(257)}),/范围/);
 const p=await f.exporter.previewRelation(id,1,edit);
 await fs.writeFile(path.join(f.root,'new.txt'),'new');
 await assert.rejects(f.exporter.confirm(p.token),/变化/);assert.equal((await f.store.get(id)).revision,1);
 const p2=await f.exporter.previewRelation(id,1,edit);
 await fs.appendFile(f.target,'user file change');
 await assert.rejects(f.exporter.confirm(p2.token),/变化|改变/);
 assert.match(await fs.readFile(f.target,'utf8'),/user file change$/);
 assert.equal(f.recycled.length,0);
});
test('manual relations survive rename, missing endpoint retained and never assigned to replacement file',async t=>{
 const f=await fixture(t),initial=await f.exporter.confirm((await f.exporter.preview(f.root)).token),id=initial.record.id;
 const snap=await f.store.snapshot(id),source=snap.entries.find(e=>e.relative==='project-plan_v1.txt'),other=snap.entries.find(e=>e.id!==source.id);
 const p=await f.exporter.previewRelation(id,1,{op:'add',from:source.id,to:other.id});await f.exporter.confirm(p.token);
 const previous=(await f.store.get(id)).explicitRelations;
 // Rename on the same root preserves identity and the explicit relation.
 await fs.rename(path.join(f.root,source.relative),path.join(f.root,'moved # %.txt'));
 await f.exporter.confirm((await f.exporter.previewRefresh(id)).token);
 assert.deepEqual((await f.store.get(id)).explicitRelations,previous);
 assert.match(await fs.readFile(f.target,'utf8'),/"type":"manual"/);
 // Move original outside root but keep it alive, then create a replacement
 // at its relative path. This cannot be mistaken for the old stable identity.
 const outside=path.join(f.dir,'old.txt');await fs.rename(path.join(f.root,'moved # %.txt'),outside);await fs.writeFile(path.join(f.root,'moved # %.txt'),'unrelated');
 await f.exporter.confirm((await f.exporter.previewRefresh(id)).token);
 assert.deepEqual((await f.store.get(id)).explicitRelations,previous);
 assert.doesNotMatch(await fs.readFile(f.target,'utf8'),/"type":"manual"/);
 const newId=(await f.store.snapshot(id)).entries.find(e=>e.relative==='moved # %.txt').id;assert.notEqual(newId,source.id);
 const found=await f.store.relationPage(id,{revision:4,anchor:other.id});assert.equal(found.items.find(e=>e.id===newId).relation,null);
});
test('manual relation persistence independently rejects unapproved mutation of previous explicit edges',async t=>{
 const f=await fixture(t),initial=await f.exporter.confirm((await f.exporter.preview(f.root)).token),id=initial.record.id;
 const {record,snapshot}=await f.store.registeredSnapshot(id);const [from,to]=snapshot.entries.map(e=>e.id).sort();
 const relation={from,to,type:'manual',confidence:1,evidence:'user-confirmed'};
 await assert.rejects(f.store.save({...record,explicitRelations:[relation]},snapshot,record),/刷新不能改变/);
 await assert.rejects(f.store.save({...record,explicitRelations:[{...relation,confidence:.2}]},snapshot,record,{op:'add',from,to}),/不一致/);
 assert.equal((await f.store.get(id)).revision,1);assert.equal((await f.store.get(id)).explicitRelations.length,0);
});
test('relation candidate search paginates, never returns absolute paths, no file reads',async t=>{
 const f=await fixture(t);
 for(let i=0;i<35;i++)await fs.writeFile(path.join(f.root,'样本 # '+String(i).padStart(2,'0')+'.txt'),'private');
 const {record}=await f.exporter.confirm((await f.exporter.preview(f.root)).token);
 let p=await f.store.relationPage(record.id,{revision:1,search:'样本'});assert.equal(p.items.length,30);assert.equal(p.nextOffset,30);
 const next=await f.store.relationPage(record.id,{revision:1,search:'样本',offset:30});
 assert.equal(next.items.length,5);assert.equal(next.nextOffset,null);
 const all=p.items.concat(next.items);assert.equal(new Set(all.map(x=>x.id)).size,35);
 assert.ok(all.every(x=>!path.isAbsolute(x.relative)&&x.relative.startsWith('样本 #')));
});
test('ambiguous manual relation persistence leaves prior HTML and all original files recoverable',async t=>{
 const f=await fixture(t),initial=await f.exporter.confirm((await f.exporter.preview(f.root)).token),id=initial.record.id;
 const snap=await f.store.snapshot(id),[from,to]=snap.entries.map(e=>e.id),old=await fs.readFile(f.target);
 const p=await f.exporter.previewRelation(id,1,{op:'add',from,to});f.exporter.saveRecord=async()=>{throw Error('injected relation database error')};
 await assert.rejects(f.exporter.confirm(p.token),/injected relation database error.*保留旧图谱/);
 assert.equal((await f.store.get(id)).revision,1);assert.equal(f.recycled.length,0);
 const recover=(await fs.readdir(f.root)).find(x=>x.startsWith('.shinian-overwrite-'));assert.ok(recover);
 assert.deepEqual(await fs.readFile(path.join(f.root,recover,'previous',OUTPUT)),old);
 assert.equal(await fs.readFile(path.join(f.root,'project-plan_v1.txt'),'utf8'),'never publish this');
 assert.equal(await fs.readFile(path.join(f.root,'project-plan_v2.txt'),'utf8'),'private text');
 await assert.rejects(f.store.verifiedFile(id),/变化|改变/);
});
