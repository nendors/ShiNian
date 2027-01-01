'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {processPathsNow}=require('../../src/main/pipeline'),{DateNormalizer}=require('../../src/main/dates-service'),{DuplicateIndex}=require('../../src/main/duplicate-index-service');
const {configureRecoveryRegistry,inspectRecoveryTransaction,prepareRecoveryCopy,confirmRecoveryCopy}=require('../../src/main/recovery-registry');
const quarantine=require('../../src/main/private-quarantine'),historyModel=require('../../src/shared/task-history');
async function fixture(t,directory=false){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'rule-trash-')),dates=new DateNormalizer(),index=new DuplicateIndex(path.join(root,'index.sqlite'));
 t.after(async()=>{try{await dates.close();}finally{try{await index.close();}finally{await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});}}});
 const source=path.join(root,directory?'source':'source.txt');if(directory){await fs.mkdir(path.join(source,'empty'),{recursive:true});await fs.writeFile(path.join(source,'a.txt'),'original');}else await fs.writeFile(source,'original');
 configureRecoveryRegistry(path.join(root,'recovery'));
 const config={rules:[{id:'trash',enabled:true,name:'trash',action:'trash',kind:directory?'folder':'file',sources:[root]}],history:[],watches:[root],datePolicy:{enabled:false}};
 const recycled=path.join(root,'recycled'),read=file=>fs.readFile(directory?path.join(file,'a.txt'):file,'utf8');
 let calls=0;
 const trash=async file=>{calls++;assert.match(file,/\.shinian-rule-trash-/);assert.notEqual(file,source);assert.equal(path.basename(file),path.basename(source));await fs.rename(file,recycled);};
 const run=(save,customTrash=trash,options={})=>processPathsNow({paths:[source],rules:true,configStore:{config,save},dateNormalizer:dates,duplicateIndex:index,reportProgress:()=>{},currentTask:{id:'rule-trash',label:'规则回收'},broadcast:()=>{},trash:customTrash,cloudCheck:async()=>new Set(),...options});
 return{root,source,config,recycled,run,read,trash,calls:()=>calls};
}
test('actual rule trash quarantines until durable history, then calls system recycle only with private name',async t=>{
 const f=await fixture(t);let saves=0;
 const [result]=await f.run(async()=>{
  const entry=f.config.history[0];
  if(++saves===1){assert.equal(entry.trashed,false);assert.equal(entry.pendingTrash,true);assert.equal(f.calls(),0);assert.equal(await f.read(entry.trashRecovery.quarantined),'original');}
  else{assert.equal(entry.trashed,true);assert.equal(entry.pendingTrash,false);assert.equal(f.calls(),1);}
 });
 assert.equal(saves,2);assert.equal(result.trashed,true);assert.equal(await f.read(f.recycled),'original');await assert.rejects(fs.access(f.source));assert.equal((await inspectRecoveryTransaction(result.trashRecovery.id)).phase,'completed');
});
test('actual rule trash history disk failure keeps private original, never invokes recycle',async t=>{
 const f=await fixture(t);
 await assert.rejects(f.run(async()=>{throw Error('history disk full');}),/history disk full/);
 const d=f.config.history[0].trashRecovery;assert.equal(f.calls(),0);assert.equal(await f.read(d.quarantined),'original');assert.equal((await inspectRecoveryTransaction(d.id)).phase,'source-cleanup-finished');
});
test('failed system recycle keeps recoverable private bytes, not success or automatic retry',async t=>{
 const f=await fixture(t),[result]=await f.run(async()=>{},async()=>{throw Error('recycle denied');});const d=result.trashRecovery;
 assert.equal(result.trashed,false);assert.equal(result.pendingTrash,true);assert.match(result.trashWarning,/recycle denied/);assert.equal(await f.read(d.quarantined),'original');
 assert.ok(historyModel.matches(result,'todo'));assert.equal(historyModel.pending([result]).length,0);assert.equal(historyModel.summary([result]).success,0);assert.equal((await inspectRecoveryTransaction(d.id)).phase,'cleanup-pending');
 const out=path.join(f.root,'manual');await fs.mkdir(out);const p=await prepareRecoveryCopy(d.id,'quarantined',out),saved=await confirmRecoveryCopy(p.token);assert.equal(await fs.readFile(saved.file,'utf8'),'original');
});
test('new file at source path after isolation is preserved; only verified original recycled',async t=>{
 const f=await fixture(t),move=quarantine.moveExclusive;t.mock.method(quarantine,'moveExclusive',async(from,to)=>{await move(from,to);if(from===f.source)await fs.writeFile(from,'new arrival',{flag:'wx'});});
 const [result]=await f.run(async()=>{});assert.equal(result.trashed,true);assert.equal(await f.read(f.source),'new arrival');assert.equal(await f.read(f.recycled),'original');
});
test('whole directory rule trash isolates complete tree and empty folders until history',async t=>{
 const f=await fixture(t,true);const [result]=await f.run(async()=>{const entry=f.config.history[0];if(entry.pendingTrash)assert.deepEqual(await fs.readdir(path.join(entry.trashRecovery.quarantined,'empty')),[]);});
 assert.equal(result.trashed,true);assert.equal(await f.read(f.recycled),'original');assert.deepEqual(await fs.readdir(path.join(f.recycled,'empty')),[]);
});

test('rule change after planning prevents the old trash action and preserves source',async t=>{
 const f=await fixture(t),store={config:f.config,save:async()=>{}};
 let changed=false;
 const [result]=await f.run(async()=>{},async()=>assert.fail('must not recycle'),{configStore:store,reportProgress:(message,progress)=>{if(progress?.phase==='organizing'&&!changed){changed=true;store.config={...store.config,rules:[{...store.config.rules[0],enabled:false}]};}}});
 assert.equal(changed,true);assert.equal(result.configurationChanged,true);assert.equal(await f.read(f.source),'original');assert.equal(f.calls(),0);
 assert.equal((await fs.readdir(f.root)).some(x=>x.startsWith('.shinian-rule-trash-')),false);
});
test('automatic trash queued while paused is blocked, unlike explicit manual execution',async t=>{
 const f=await fixture(t);f.config.paused=true;
 const [result]=await f.run(async()=>{},async()=>assert.fail('must not recycle'),{automaticExecution:true});
 assert.equal(result.configurationChanged,true);assert.equal(await f.read(f.source),'original');
 const [manual]=await f.run(async()=>{});assert.equal(manual.trashed,true);assert.equal(await f.read(f.recycled),'original');
});

test('a newly pending policy write stops an old trash plan before source isolation',async t=>{
 const f=await fixture(t),store={config:f.config,save:async()=>{},pendingPolicyWrites:0};
 const [result]=await f.run(async()=>{},async()=>assert.fail('must not recycle'),{configStore:store,reportProgress:(message,progress)=>{if(progress?.phase==='organizing')store.pendingPolicyWrites=1;}});
 assert.equal(result.configurationChanged,true);assert.equal(await f.read(f.source),'original');assert.equal(f.calls(),0);
});
