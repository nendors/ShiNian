'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),{DatabaseSync}=require('node:sqlite');
const {HistoryArchive}=require('../../src/main/history-archive');
async function fixture(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-history-backup-')),file=path.join(root,'archive.sqlite');t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));return {root,file,archive:new HistoryArchive(file)};}
test('independent history archive stores only changed record versions, preserves exact order and duplicate IDs, unchanged snapshot does not add a generation',async t=>{
 const {file,archive}=await fixture(t),old=[{id:'x',source:'a',target:'b'},{id:'x',source:'c',target:'d'},{id:'z',data:{text:'旧记录'}}];
 assert.equal(archive.status().available,false);await assert.rejects(fs.access(file));
 const initial=archive.observeDurable(old);assert.equal(initial.newRows,3);assert.deepEqual(archive.latestCommitted().history,old);
 const next=[{id:'new',source:'e'},old[0],{...old[1],undoneAt:'2026-12-25T00:00:00Z'},old[2]];
 const prepared=archive.prepare(next);assert.equal(prepared.newRows,2);assert.equal(archive.status().prepared,1);assert.deepEqual(archive.latestCommitted().history,old);
 archive.commit(prepared);const saved=new HistoryArchive(file);assert.deepEqual(saved.latestCommitted().history,next);assert.equal(saved.status().rowVersions,5);assert.equal(saved.status().generations,2);
 assert.equal(saved.observeDurable(next).newRows,0);assert.equal(saved.status().generations,2);
});
test('prepared but uncommitted history is not exported as durable; actual JSON proof reconciles matching generation',async t=>{
 const {file,archive}=await fixture(t);const old=[{id:'old'}],newRows=[{id:'new'},...old];archive.observeDurable(old);const token=archive.prepare(newRows);
 const afterRestart=new HistoryArchive(file);assert.deepEqual(afterRestart.latestCommitted().history,old);assert.equal(afterRestart.status().prepared,1);
 const reconciled=afterRestart.observeDurable(newRows);assert.equal(reconciled.id,token.id);assert.deepEqual(afterRestart.latestCommitted().history,newRows);assert.equal(afterRestart.status().prepared,0);
});
test('corrupted content-addressed archive row is not treated as a verified export or startup backup',async t=>{
 const {file,archive}=await fixture(t),rows=[{id:'x',proof:'real'}];archive.observeDurable(rows);
 const db=new DatabaseSync(file);try{db.prepare("UPDATE history_rows SET json='{\"id\":\"x\",\"proof\":\"tampered\"}'").run();}finally{db.close();}
 assert.throws(()=>archive.latestCommitted(),/缺失或损坏/);assert.throws(()=>archive.observeDurable(rows),/缺失或内容不一致/);
});

test('official upgrade preserves independent history, prepared save failure leaves original settings and committed backup intact',async t=>{
 const {root}=await fixture(t),file=path.join(root,'settings.json'),old={history:[{id:'old',source:'a',target:'b'}],savedAppVersion:'2.0-test'};
 await fs.writeFile(file,JSON.stringify(old));const {ConfigStore}=require('../../src/main/config-store'),store=new ConfigStore(file);await store.load({appVersion:'2.0-test'});
 assert.deepEqual(store.historyArchive.latestCommitted().history,old.history);
 store.config.history.unshift({id:'new',target:'c'});const rename=fs.rename;t.mock.method(fs,'rename',async(from,to)=>{if(to===file)throw Error('synthetic rename failure');return rename(from,to);});
 await assert.rejects(store.save(),/synthetic rename failure/);assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')).history,old.history);
 assert.deepEqual(store.historyArchive.latestCommitted().history,old.history);assert.equal(store.historyArchive.status().prepared,1);assert.ok((await fs.readdir(root)).some(n=>n.startsWith('settings.json.tmp-')));
});
test('actual settings committed but archive marker failure reconciles safely after restart; historic larger generation stays selectable',async t=>{
 const {root}=await fixture(t),file=path.join(root,'settings.json'),{ConfigStore}=require('../../src/main/config-store');
 await fs.writeFile(file,JSON.stringify({savedAppVersion:'2.0-test',history:[{id:'a'},{id:'b'}]}));let store=new ConfigStore(file);await store.load({appVersion:'2.0-test'});
 const real=store.historyArchiveCall.bind(store);store.historyArchiveCall=(method,args)=>method==='commit'?Promise.reject(Error('synthetic archive marker failure')):real(method,args);
 store.config.history.unshift({id:'new'});await assert.rejects(store.save(),/marker failure/);assert.equal(JSON.parse(await fs.readFile(file,'utf8')).history.length,3);assert.equal(store.historyArchive.status().prepared,1);store.historyArchiveCall=real;await store.closeArchive();
 store=new ConfigStore(file);await store.load({appVersion:'2.0-test'});assert.equal(store.historyArchive.status().prepared,0);assert.equal(store.historyArchive.latestCommitted().count,3);
 store.config.history=[{id:'new'}];await store.save();const status=store.historyArchive.status();assert.equal(status.committed.count,1);assert.equal(status.largest.count,3);assert.equal(store.historyArchive.latestCommitted(status.largest.id).history.length,3);
});
test('missing independent history DB after it was registered and externally changed settings both fail closed',async t=>{
 const {root}=await fixture(t),file=path.join(root,'settings.json'),{ConfigStore}=require('../../src/main/config-store');
 await fs.writeFile(file,JSON.stringify({savedAppVersion:'2.0-test',history:[{id:'a'}]}));let store=new ConfigStore(file);await store.load({appVersion:'2.0-test'});await store.save();await fs.unlink(file+'.history.sqlite');
 store=new ConfigStore(file);await store.load({appVersion:'2.0-test'});assert.equal(store.recoveryBlocked,true);assert.equal(JSON.parse(await fs.readFile(file,'utf8')).history[0].id,'a');await assert.rejects(store.save());
 const other=path.join(root,'other.json');await fs.writeFile(other,JSON.stringify({history:[{id:'old'}]}));const check=new ConfigStore(other);await check.load();check.config.history.push({id:'new'});await fs.writeFile(other,JSON.stringify({history:[{id:'external'}]}));
 await assert.rejects(check.save(),/外部修改/);assert.equal(JSON.parse(await fs.readFile(other,'utf8')).history[0].id,'external');assert.ok((await fs.readdir(root)).some(n=>n.startsWith('other.json.tmp-')));
});
test('missing live settings with an independent history archive cannot generate an empty replacement',async t=>{
 const {root}=await fixture(t),file=path.join(root,'settings.json'),{ConfigStore}=require('../../src/main/config-store');
 await fs.writeFile(file,JSON.stringify({savedAppVersion:'2.0-test',history:[{id:'kept'}]}));let store=new ConfigStore(file);await store.load({appVersion:'2.0-test'});await store.save();await fs.unlink(file);
 store=new ConfigStore(file);await store.load({appVersion:'2.0-test'});assert.equal(store.recoveryBlocked,true);assert.equal(store.historyArchive.latestCommitted().history[0].id,'kept');await assert.rejects(store.save());await assert.rejects(fs.access(file));
});
test('same exact settings object with metadata-only change may save after full bytes match; different content cannot',async t=>{
 const {root}=await fixture(t),file=path.join(root,'metadata.json'),{ConfigStore}=require('../../src/main/config-store');
 await fs.writeFile(file,JSON.stringify({history:[{id:'old'}]}));const store=new ConfigStore(file);await store.load();
 await fs.utimes(file,new Date('2025-01-01'),new Date('2025-01-02'));store.config.history.push({id:'new'});await store.save();assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')).history.map(x=>x.id),['old','new']);
});
test('ten thousand actual SQLite records keep full ordered history while appending just one row version',async t=>{
 const {archive}=await fixture(t),history=Array.from({length:10000},(_,i)=>({id:'h-'+i,source:'source-'+i,target:'archive-'+i,undoFingerprint:'proof-'+i,time:'2026-12-25T00:00:00Z'}));
 const t0=performance.now(),first=archive.observeDurable(history),initial=performance.now()-t0;
 const added=[{id:'new',source:'new-source',target:'new-target'},...history],t1=performance.now(),next=archive.prepare(added);archive.commit(next);const incremental=performance.now()-t1;
 assert.equal(first.newRows,10000);assert.equal(next.newRows,1);assert.equal(archive.status().rowVersions,10001);assert.equal(archive.status().generations,2);assert.equal(archive.latestCommitted().history.length,10001);assert.equal(archive.latestCommitted(first.id).history.at(-1).id,'h-9999');
 console.log('HISTORY ARCHIVE 10K',JSON.stringify({initialMs:initial,appendMs:incremental,rowVersions:10001}));
});
test('large archive generation runs in separate service while main event loop remains responsive',async t=>{
 const {root}=await fixture(t),file=path.join(root,'settings.json'),{ConfigStore}=require('../../src/main/config-store');const store=new ConfigStore(file);t.after(()=>store.closeArchive());
 const history=Array.from({length:10000},(_,i)=>({id:'async-'+i,source:'source-'+i,target:'archive-'+i}));
 await store.load({appVersion:'2.0-test'});store.config.history=history;
 let ticks=0;const timer=setInterval(()=>ticks++,10),start=performance.now();try{await store.save();}finally{clearInterval(timer);}
 const elapsed=performance.now()-start;assert.ok(ticks>=2,'main event loop did not tick during archive IO');assert.equal((await store.historyArchiveCall('status')).committed.count,10000);console.log('HISTORY WORKER 10K',JSON.stringify({elapsedMs:elapsed,eventLoopTicks:ticks}));
});
test('linked settings or history parent is not read or written, including actual Windows junction where available',async t=>{
 const {root}=await fixture(t),real=path.join(root,'real'),link=path.join(root,'link');await fs.mkdir(real);const bytes=JSON.stringify({history:[{id:'protected'}]});await fs.writeFile(path.join(real,'settings.json'),bytes);
 try{await fs.symlink(real,link,'junction');}catch(e){if(['EPERM','EACCES','ENOSYS'].includes(e.code))return t.skip('platform unavailable junction');throw e;}
 const {ConfigStore}=require('../../src/main/config-store'),store=new ConfigStore(path.join(link,'settings.json'));await store.load({appVersion:'2.0-test'});assert.equal(store.recoveryBlocked,true);await assert.rejects(store.save());assert.equal(await fs.readFile(path.join(real,'settings.json'),'utf8'),bytes);
 assert.throws(()=>new HistoryArchive(path.join(link,'archive.sqlite')).observeDurable([{id:'blocked'}]),/链接/);await assert.rejects(fs.access(path.join(real,'archive.sqlite')));
});
test('large ordered manifests use bounded incremental checkpoints and still export old and current versions losslessly',async t=>{
 const {file,archive}=await fixture(t),history=Array.from({length:10000},(_,i)=>({id:'h-'+i,target:'archive-'+i}));
 const original=archive.observeDurable(history);let current=history,savedTokens=[];
 for(let i=0;i<38;i++){current=[{id:'new-'+i},...current];let token=archive.prepare(current);archive.commit(token);savedTokens.push(token);}
 const pivot=100,changed=current.map((r,i)=>i===pivot?{...r,undoneAt:'later'}:r);
 let token=archive.prepare(changed);archive.commit(token);
 assert.deepEqual(archive.latestCommitted().history,changed);
 assert.deepEqual(archive.latestCommitted(original.id).history,history);
 assert.equal(archive.latestCommitted(savedTokens[17].id).history[0].id,'new-17');
 const truncated=changed.slice(12,3000);const last=archive.prepare(truncated);archive.commit(last);
 assert.deepEqual(archive.latestCommitted().history,truncated);assert.equal(archive.observeDurable(truncated).id,last.id);
 const db=new DatabaseSync(file);try{
  const all=db.prepare('SELECT id,count,manifest FROM generations ORDER BY id').all();
  const bytes=all.reduce((sum,r)=>sum+r.manifest.length,0),full=all.reduce((sum,r)=>sum+2+67*r.count,0);
  assert.ok(all.some(r=>r.manifest.startsWith('{')));assert.ok(all.filter(r=>r.manifest.startsWith('[')).length>=2);
  assert.ok(bytes<full*.14,'incremental manifest should consume less than 14% of full copies');
  console.log('HISTORY MANIFEST 10K',JSON.stringify({generations:all.length,manifestBytes:bytes,fullManifestBytes:full,ratio:bytes/full}));
 }finally{db.close();}
});
test('corrupt incremental base or range must not be exported as verified history',async t=>{
 const {file,archive}=await fixture(t),initial=Array.from({length:100},(_,i)=>({id:'old-'+i}));
 const old=archive.observeDurable(initial);const token=archive.prepare([{id:'new'},...initial]);archive.commit(token);
 const db=new DatabaseSync(file);try{
  let manifest=JSON.parse(db.prepare('SELECT manifest FROM generations WHERE id=?').get(token.id).manifest);assert.equal(manifest.v,1);manifest.base=token.id;db.prepare('UPDATE generations SET manifest=? WHERE id=?').run(JSON.stringify(manifest),token.id);
 }finally{db.close();}
 assert.throws(()=>archive.latestCommitted(),/增量顺序损坏/);assert.deepEqual(archive.latestCommitted(old.id).history,initial);
 assert.throws(()=>archive.prepare([{id:'new'},...initial]),/增量顺序损坏/);
});
test('registered history database cannot be silently replaced by a foreign or older same-ID snapshot',async t=>{
 const {root}=await fixture(t),file=path.join(root,'settings.json'),dbFile=file+'.history.sqlite',{ConfigStore}=require('../../src/main/config-store');
 const config={savedAppVersion:'2.0-test',history:[{id:'old'}]};await fs.writeFile(file,JSON.stringify(config));
 let store=new ConfigStore(file);await store.load({appVersion:'2.0-test'});await store.save();await store.closeArchive();
 const original=await fs.readFile(dbFile),oldSettings=JSON.parse(await fs.readFile(file,'utf8'));assert.match(oldSettings.historyArchiveId,/^[a-f0-9-]{36}$/);
 store=new ConfigStore(file);await store.load({appVersion:'2.0-test'});store.config.history.unshift({id:'new'});await store.save();await store.closeArchive();
 const current=await fs.readFile(dbFile),currentSettings=await fs.readFile(file,'utf8');assert.notDeepEqual(current,original);
 await fs.writeFile(dbFile,original);store=new ConfigStore(file);await store.load({appVersion:'2.0-test'});assert.equal(store.recoveryBlocked,true);await assert.rejects(store.save());assert.equal(await fs.readFile(file,'utf8'),currentSettings);await store.closeArchive();
 await fs.writeFile(dbFile,current);store=new ConfigStore(file);await store.load({appVersion:'2.0-test'});assert.equal(store.recoveryBlocked,false);await store.closeArchive();
 const foreign=path.join(root,'foreign.sqlite');new HistoryArchive(foreign).observeDurable([{id:'new'},{id:'old'}]);
 await fs.writeFile(dbFile,await fs.readFile(foreign));store=new ConfigStore(file);await store.load({appVersion:'2.0-test'});assert.equal(store.recoveryBlocked,true);await assert.rejects(store.save());assert.equal(await fs.readFile(file,'utf8'),currentSettings);await store.closeArchive();
});
test('in-session archive replacement or rollback also blocks unchanged-history settings saves',async t=>{
 const {root}=await fixture(t),file=path.join(root,'settings.json'),dbFile=file+'.history.sqlite',{ConfigStore}=require('../../src/main/config-store');
 await fs.writeFile(file,JSON.stringify({savedAppVersion:'2.0-test',history:[{id:'old'}]}));const store=new ConfigStore(file);t.after(()=>store.closeArchive());await store.load({appVersion:'2.0-test'});await store.save();
 const old=await fs.readFile(dbFile);store.config.history.unshift({id:'new'});await store.save();const saved=await fs.readFile(file,'utf8');
 await fs.writeFile(dbFile,old);store.config.theme='dark';await assert.rejects(store.save(),/回退|摘要不匹配/);assert.equal(await fs.readFile(file,'utf8'),saved);
 store.config.history.unshift({id:'another'});await assert.rejects(store.save(),/回退|摘要不匹配/);assert.equal(await fs.readFile(file,'utf8'),saved);
});
test('legacy full-manifest archive without an identity is migrated without losing old generations',async t=>{
 const {root}=await fixture(t),file=path.join(root,'settings.json'),dbFile=file+'.history.sqlite',{ConfigStore}=require('../../src/main/config-store');
 const archive=new HistoryArchive(dbFile),older=[{id:'old'}],current=[{id:'older-record'},...older];
 const old=archive.observeDurable(older);archive.observeDurable(current);
 const db=new DatabaseSync(dbFile);try{db.exec('DROP TABLE archive_identity');}finally{db.close();}
 await fs.writeFile(file,JSON.stringify({savedAppVersion:'2.0-test',historyArchiveVersion:1,history:current}));
 const store=new ConfigStore(file);t.after(()=>store.closeArchive());await store.load({appVersion:'2.0-test'});assert.equal(store.recoveryBlocked,false);await store.save();
 const marker=JSON.parse(await fs.readFile(file,'utf8')).historyArchiveId;assert.match(marker,/^[a-f0-9-]{36}$/);
 assert.deepEqual(archive.latestCommitted(old.id).history,older);assert.deepEqual(archive.latestCommitted().history,current);assert.equal(archive.status().generations,2);
});

test('streaming confirmed pagination and bounded filter preserve exact order, reject uncommitted generations, and verify off-page corruption',async t=>{
 const {file,archive}=await fixture(t);
 const source=Array.from({length:10000},(_,i)=>({id:'id-'+i,source:'synthetic/item-'+i+'.txt',target:'fixture/'+i+'.txt',action:'copy',time:'2026-12-31T00:00:00Z',...(i%10===0?{error:'synthetic-test-error'}:{})}));
 const token=archive.observeDurable(source);
 const first=archive.pageCommitted(token.id,0,token.archiveId);assert.equal(first.count,10000);assert.equal(first.rows.length,20);assert.deepEqual(first.rows.map(r=>r.id),source.slice(0,20).map(r=>r.id));
 const middle=archive.pageCommitted(token.id,5000,token.archiveId);assert.equal(middle.rows[0].id,'id-5000');assert.equal(middle.nextOffset,5020);
 const filtered=archive.pageCommitted(token.id,20,token.archiveId,{filter:'error',query:'synthetic-test-error'});assert.equal(filtered.matched,1000);assert.equal(filtered.rows[0].id,'id-200');assert.equal(filtered.rows.length,20);
 const pending=archive.prepare([{id:'pending'},...source]);assert.throws(()=>archive.pageCommitted(pending.id,0,token.archiveId),/没有已确认/);
 assert.throws(()=>archive.pageCommitted(token.id,-1,token.archiveId),/分页参数/);
 const db=new DatabaseSync(file);try{db.prepare("UPDATE history_rows SET json=? WHERE entry_id='id-9999'").run(JSON.stringify({id:'id-9999',source:'tampered'}));}finally{db.close();}
 assert.throws(()=>archive.pageCommitted(token.id,0,token.archiveId),/缺失或损坏/);
});
