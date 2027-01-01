'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),{DatabaseSync}=require('node:sqlite'),{createHash,randomUUID}=require('node:crypto');
const {ConfigStore}=require('../../src/main/config-store'),{HistoryShadowIndex}=require('../../src/main/history-shadow-index');
const hash=text=>createHash('sha256').update(text).digest('hex');
const anchor=(rows,generation=1,archiveId=identity)=>({archiveId,generation,digest:hash(JSON.stringify(rows)),count:rows.length});
const identity=randomUUID();
async function fixture(t){
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'shinian-history-shadow-')));
 t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:50}));
 return {root,file:path.join(root,'shadow.sqlite')};
}
function inspect(file){
 const db=new DatabaseSync(file,{readOnly:true});
 try{return {meta:db.prepare('SELECT * FROM shadow_meta').get(),rows:db.prepare('SELECT slot,entry_id,json,hash FROM shadow_rows ORDER BY slot').all().map(row=>({...row,json:JSON.parse(row.json)}))};}finally{db.close();}
}
function exec(file,sql){const db=new DatabaseSync(file);try{db.exec(sql);}finally{db.close();}}
test('shadow keeps identical IDs, order, undo and recovery states and incrementally prepends/mutates without changing old slots',async t=>{
 const {file}=await fixture(t),idx=new HistoryShadowIndex(file);
 const old=[{id:'same',source:'/fixture/a',error:'retry',pendingTrash:true},{id:'same',undoneAt:'2026-12-31',target:'/fixture/b'},{id:'same',target:'/fixture/b'},{source:'/fixture/no-id'}];
 const first=idx.reconcile(JSON.stringify(old),anchor(old));assert.equal(first.written,4);assert.equal(first.authority,false);
 const before=inspect(file);assert.deepEqual(before.rows.map(x=>x.json),old);
 const next=[{id:'new'},...old];const second=idx.reconcile(JSON.stringify(next),anchor(next,2));
 assert.equal(second.written,1);assert.equal(second.reused,4);assert.deepEqual(inspect(file).rows.slice(1),before.rows);
 next[2]={...next[2],resolvedAt:'2026-12-31'};
 const edit=idx.reconcile(JSON.stringify(next),anchor(next,3));assert.equal(edit.written,1);assert.equal(edit.reused,4);assert.deepEqual(inspect(file).rows.map(x=>x.json),next);
 const reordered=[next[4],next[0],next[1]];const reorder=idx.reconcile(JSON.stringify(reordered),anchor(reordered,4));
 assert.equal(reorder.removed,2);assert.deepEqual(inspect(file).rows.map(x=>x.json),reordered);
 const repeated=idx.reconcile(JSON.stringify(reordered),anchor(reordered,4));assert.equal(repeated.written,0);assert.equal(repeated.reused,3);
});
test('shadow failure mid-SQL transaction preserves exact prior rows and version and can retry safely',async t=>{
 const {file}=await fixture(t),idx=new HistoryShadowIndex(file),old=[{id:'a'},{id:'b'}],next=[{id:'a',note:'changed'},{id:'b',note:'fail'}];
 idx.reconcile(JSON.stringify(old),anchor(old));const before=inspect(file);
 exec(file,"CREATE TRIGGER injected BEFORE UPDATE ON shadow_rows WHEN OLD.entry_id='b' BEGIN SELECT RAISE(ABORT,'fault injection'); END");
 assert.throws(()=>idx.reconcile(JSON.stringify(next),anchor(next,2)),/fault injection/);
 assert.deepEqual(inspect(file),before);
 exec(file,'DROP TRIGGER injected');assert.equal(idx.reconcile(JSON.stringify(next),anchor(next,2)).written,2);
 assert.deepEqual(inspect(file).rows.map(x=>x.json),next);
});
test('corruption outside first page, foreign identity, rollback and invalid snapshot are rejected without overwriting shadow',async t=>{
 const {file}=await fixture(t),idx=new HistoryShadowIndex(file),old=Array.from({length:60},(_,i)=>({id:String(i),path:'fixture'}));
 idx.reconcile(JSON.stringify(old),anchor(old,4));const before=inspect(file);
 assert.throws(()=>idx.reconcile(JSON.stringify(old),anchor(old,3)),/回滚/);
 assert.throws(()=>idx.reconcile(JSON.stringify(old),anchor(old,5,randomUUID())),/另一备份身份/);
 assert.throws(()=>idx.reconcile(JSON.stringify(old),{...anchor(old,5),digest:'0'.repeat(64)}),/摘要/);
 assert.throws(()=>idx.reconcile(JSON.stringify([{id:'other'}]),anchor([{id:'other'}],4)),/同一版本/);assert.deepEqual(inspect(file),before);
 exec(file,"UPDATE shadow_rows SET json='{}' WHERE slot=59");
 const damaged=inspect(file);assert.throws(()=>idx.reconcile(JSON.stringify(old),anchor(old,5)),/摘要损坏/);assert.deepEqual(inspect(file),damaged);
});
test('ConfigStore explicit reconciliation uses persisted history and independent committed backup, not unsaved edits',async t=>{
 const {root}=await fixture(t),settings=path.join(root,'settings.json'),dbFile=settings+'.history.sqlite',shadow=dbFile+'.shadow.sqlite';
 await fs.writeFile(settings,JSON.stringify({savedAppVersion:'dev-test',history:[{id:'old',source:'fixture',error:'review requested'}]}));
 const store=new ConfigStore(settings);t.after(()=>store.closeArchive());
 await store.load({appVersion:'dev-test'});await store.save();
 const diskBefore=await fs.readFile(settings),backupBefore=await fs.readFile(dbFile);
 store.config.history.unshift({id:'unsaved',source:'fixture'});
 const first=await store.reconcileHistoryShadow();assert.equal(first.verified,true);assert.equal(first.authority,false);
 assert.deepEqual(inspect(shadow).rows.map(x=>x.json),JSON.parse(diskBefore).history);
 assert.deepEqual(await fs.readFile(settings),diskBefore);assert.deepEqual(await fs.readFile(dbFile),backupBefore);
 await store.save();const persisted=await fs.readFile(settings),next=await store.reconcileHistoryShadow();
 assert.equal(next.written,1);assert.equal(next.reused,first.count);assert.deepEqual(inspect(shadow).rows.map(x=>x.json),JSON.parse(persisted).history);
 assert.deepEqual(await fs.readFile(settings),persisted);
 // Inject failure: old shadow is still readable but can never authorize a
 // live action; authoritative settings continue to save independently.
 exec(shadow,"CREATE TRIGGER injected BEFORE INSERT ON shadow_rows BEGIN SELECT RAISE(ABORT,'shadow failure'); END");
 store.config.history.unshift({id:'saved-despite-shadow'});await store.save();
 const current=await fs.readFile(settings),oldShadow=inspect(shadow);
 await assert.rejects(store.reconcileHistoryShadow(),/shadow failure/);
 assert.deepEqual(inspect(shadow),oldShadow);assert.deepEqual(await fs.readFile(settings),current);
 exec(shadow,'DROP TRIGGER injected');await store.reconcileHistoryShadow();
 assert.deepEqual(inspect(shadow).rows.map(x=>x.json),JSON.parse(current).history);
});
test('ConfigStore refuses external settings changes and damaged committed backup without generating shadow',async t=>{
 const {root}=await fixture(t),settings=path.join(root,'settings.json'),dbFile=settings+'.history.sqlite',shadow=dbFile+'.shadow.sqlite';
 const rows=Array.from({length:50},(_,i)=>({id:String(i),source:'fixture'}));
 await fs.writeFile(settings,JSON.stringify({savedAppVersion:'dev-test',history:rows}));
 const store=new ConfigStore(settings);t.after(()=>store.closeArchive());
 await store.load({appVersion:'dev-test'});await store.save();
 const persisted=await fs.readFile(settings);
 await fs.writeFile(settings,JSON.stringify({savedAppVersion:'dev-test',history:[]}));
 await assert.rejects(store.reconcileHistoryShadow(),/设置内容变化/);await assert.rejects(fs.access(shadow));
 await fs.writeFile(settings,persisted);
 exec(dbFile,"UPDATE history_rows SET json='{}' WHERE entry_id='49'");
 await assert.rejects(store.reconcileHistoryShadow(),/缺失或损坏/);await assert.rejects(fs.access(shadow));
 assert.deepEqual(await fs.readFile(settings),persisted);
});
test('unexpected existing file is retained and not reformatted into shadow database',async t=>{
 const {file}=await fixture(t),idx=new HistoryShadowIndex(file),rows=[{id:'new'}],prior=Buffer.from('unknown content');
 await fs.writeFile(file,prior);
 assert.throws(()=>idx.reconcile(JSON.stringify(rows),anchor(rows)));
 assert.deepEqual(await fs.readFile(file),prior);
 const unsigned=path.join(path.dirname(file),'unknown.sqlite');
 exec(unsigned,'CREATE TABLE shadow_meta(singleton INTEGER); CREATE TABLE shadow_rows(slot INTEGER)');
 assert.throws(()=>new HistoryShadowIndex(unsigned).reconcile(JSON.stringify(rows),anchor(rows)),/缺少版本登记/);
 const db=new DatabaseSync(unsigned,{readOnly:true});try{assert.equal(db.prepare('SELECT count(*) n FROM shadow_rows').get().n,0);}finally{db.close();}
});
test('seeded edit/insert/prepend/delete/reorder property: every accepted generation equals exact ordered source and flags, rollback never becomes current',async t=>{
 const {file}=await fixture(t),idx=new HistoryShadowIndex(file);let seed=0x5231fe2,serial=0;
 const rand=n=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return (seed>>>0)%n;};
 const row=()=>({id:'duplicate-'+rand(5),source:'fixture/'+serial++,pendingTrash:!!rand(2),undoneAt:rand(2)?'done':null,error:rand(2)?'review':null,extra:{n:rand(100)}});
 let rows=Array.from({length:24},row);
 for(let gen=1;gen<=90;gen++){
  switch(rand(5)){
   case 0:rows.unshift(row());break;
   case 1:rows.splice(rand(rows.length+1),0,row());break;
   case 2:if(rows.length){const i=rand(rows.length);rows[i]={...rows[i],resolvedAt:'resolved-'+gen,extra:{n:rand(100)}};}break;
   case 3:if(rows.length)rows.splice(rand(rows.length),1);break;
   case 4:if(rows.length>1){const a=rand(rows.length),b=rand(rows.length);[rows[a],rows[b]]=[rows[b],rows[a]];}break;
  }
  const expected=anchor(rows,gen),result=idx.reconcile(JSON.stringify(rows),expected),state=inspect(file);
  assert.equal(result.digest,expected.digest);assert.equal(result.count,rows.length);assert.equal(result.written+result.reused,rows.length);
  assert.equal(state.meta.generation,gen);assert.equal(state.meta.digest,expected.digest);assert.deepEqual(state.rows.map(x=>x.json),rows);
  if(gen>1){assert.throws(()=>idx.reconcile(JSON.stringify(rows),anchor(rows,gen-1)),/回滚/);assert.deepEqual(inspect(file),state);}
 }
});
test('reconciliation and normal save serialize; a later save leaves shadow explicitly one version behind until next rehearsal',async t=>{
 const {root}=await fixture(t),settings=path.join(root,'settings.json'),shadow=settings+'.history.sqlite.shadow.sqlite';
 await fs.writeFile(settings,JSON.stringify({savedAppVersion:'dev-test',history:[{id:'first',source:'fixture'}]}));
 const store=new ConfigStore(settings);t.after(()=>store.closeArchive());await store.load({appVersion:'dev-test'});await store.save();
 const before=await fs.readFile(settings);
 let release,entered;const reached=new Promise(r=>entered=r),gate=new Promise(r=>release=r),original=store.historyArchiveCall.bind(store);
 store.historyArchiveCall=async(method,args)=>{if(method==='reconcileShadow'){entered();await gate;}return original(method,args);};
 const rehearsal=store.reconcileHistoryShadow();await reached;
 store.config.history.unshift({id:'next',source:'fixture'});const later=store.save();
 assert.deepEqual(await fs.readFile(settings),before);
 release();const done=await rehearsal;await later;
 assert.deepEqual(inspect(shadow).rows.map(x=>x.json),JSON.parse(before).history);
 assert.equal(inspect(shadow).meta.generation,done.generation);
 store.historyArchiveCall=original;const caughtUp=await store.reconcileHistoryShadow();
 assert.ok(caughtUp.generation>done.generation);assert.deepEqual(inspect(shadow).rows.map(x=>x.json),JSON.parse(await fs.readFile(settings,'utf8')).history);
});
