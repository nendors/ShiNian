'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{randomUUID}=require('node:crypto'),{DatabaseSync}=require('node:sqlite');
const {execute}=require('../../src/main/organizer'),{finalizeVerifiedCopy}=require('../../src/main/verified-copy'),filesystem=require('../../src/main/filesystem');
const {configureRecoveryRegistry,inspectRecoveryTransaction,prepareRecoveryCopy,confirmRecoveryCopy,previewEmptyRecovery}=require('../../src/main/recovery-registry');
const {reserveCustody,MAX_COUNT,MAX_BYTES}=require('../../src/main/move-custody-capacity');
async function fixture(t,cross=false){
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'shinian-custody-'))),out=cross?await fs.mkdtemp(path.join(process.env.HAZEL_CROSS_VOLUME_TEST_ROOT,'custody-out-')):path.join(root,'out');
 await fs.mkdir(out,{recursive:true});t.after(async()=>{await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:50});if(cross)await fs.rm(out,{recursive:true,force:true});});
 const registryDir=path.join(root,'registry'),registry=configureRecoveryRegistry(registryDir),source=path.join(root,'source.txt'),target=path.join(out,'target.txt');
 await fs.writeFile(source,'unique verified bytes');if(cross)assert.notEqual((await fs.stat(root)).dev,(await fs.stat(out)).dev);
 return {root,out,registryDir,registry,source,target,item:{source,target,action:'move',allowFastMove:false}};
}
async function durable(root,item){const f=await fs.open(path.join(root,'history.json'),'wx');try{await f.writeFile(JSON.stringify([item]));await f.sync();}finally{await f.close();}}
async function read(file){return fs.readFile(file,'utf8');}
const linux=process.platform==='linux';
test('Linux registered nonfast move restores public move with independent custody, durable history, visible recovery and no payload cleanup',{skip:!linux},async t=>{
 const f=await fixture(t),m=await execute(f.item),d=m.copyRecovery;
 assert.ok(d.custodyMove);await assert.rejects(fs.access(f.source));assert.equal(await read(f.target),'unique verified bytes');
 const stats=await Promise.all([f.target,d.custody,d.quarantined].map(p=>fs.stat(p,{bigint:true})));assert.equal(new Set(stats.map(s=>s.dev+':'+s.ino)).size,3);
 await durable(f.root,m);const finish=await finalizeVerifiedCopy(m);assert.equal(finish.complete,false);assert.equal(finish.moved,true);assert.equal(finish.custodyRetained,true);
 const report=await inspectRecoveryTransaction(d.id);assert.equal(report.phase,'custody-retained');assert.ok(report.copyCandidates.some(x=>x.key==='custody'));assert.equal(await read(d.custody),'unique verified bytes');
 const restore=path.join(f.root,'export');await fs.mkdir(restore);const pre=await prepareRecoveryCopy(d.id,'custody',restore),saved=await confirmRecoveryCopy(pre.token);assert.equal(await read(saved.file),'unique verified bytes');
 assert.equal((await previewEmptyRecovery(d.id,[])).eligible,false);
});
test('held original source write handle and external target edit after source isolation cannot change custody; no private unlink',{skip:!linux},async t=>{
 const f=await fixture(t),handle=await fs.open(f.source,'r+');t.after(()=>handle.close());
 const m=await execute(f.item),d=m.copyRecovery;await durable(f.root,m);
 await handle.truncate(0);await handle.writeFile('later source writer');await fs.writeFile(f.target,'external target writer');
 const unlink=t.mock.method(filesystem,'unlink',async()=>assert.fail('custody finalizer must not delete any original'));
 const done=await finalizeVerifiedCopy(m);assert.equal(done.complete,false);assert.equal(await read(d.custody),'unique verified bytes');assert.equal(await read(d.quarantined),'later source writer');assert.equal(await read(f.target),'external target writer');assert.equal(unlink.mock.calls.length,0);
 assert.equal((await inspectRecoveryTransaction(d.id)).phase,'cleanup-pending');
});
test('target delete or replacement after fingerprint returns still cannot retire standalone original custody',{skip:!linux},async t=>{
 for(const action of ['remove','replace','edit'])await t.test(action,async sub=>{
  const f=await fixture(sub),m=await execute(f.item),d=m.copyRecovery;await durable(f.root,m);const hash=filesystem.fingerprint;let injected=0;
  sub.mock.method(filesystem,'fingerprint',async(file,...args)=>{const h=await hash(file,...args);if(file===f.target&&!injected++){if(action==='edit')await fs.writeFile(file,'outside edit');else{await fs.unlink(file);if(action==='replace')await fs.writeFile(file,'outside replacement');}}return h;});
  await finalizeVerifiedCopy(m);assert.equal(await read(d.custody),'unique verified bytes');assert.equal(await read(d.quarantined),'unique verified bytes');
  if(action==='remove')await assert.rejects(fs.access(f.target));else assert.match(await read(f.target),/outside/);
  const report=await inspectRecoveryTransaction(d.id);assert.ok(report.copyCandidates.some(x=>x.key==='custody'));
 });
});
test('actual separate-volume ordinary custody movement keeps independent original on source volume',{skip:!linux||!process.env.HAZEL_CROSS_VOLUME_TEST_ROOT},async t=>{
 const f=await fixture(t,true),m=await execute(f.item),d=m.copyRecovery;assert.notEqual(d.custodyProof.devExact,d.targetProof.devExact);
 await durable(f.root,m);assert.equal((await finalizeVerifiedCopy(m)).custodyRetained,true);assert.equal(await read(f.target),'unique verified bytes');assert.equal(await read(d.custody),'unique verified bytes');await assert.rejects(fs.access(f.source));
});
test('capacity reservations survive reopen, cap count and size, unknown anchor refuses instead of resetting',{skip:!linux},async t=>{
 const f=await fixture(t);await fs.mkdir(f.registryDir);for(let i=0;i<MAX_COUNT;i++)reserveCustody(f.registryDir,randomUUID(),1);
 assert.throws(()=>reserveCustody(f.registryDir,randomUUID(),1),{code:'MOVE_CUSTODY_CAPACITY'});
 const db=new DatabaseSync(path.join(f.registryDir,'.move-custody-capacity.sqlite'),{readOnly:true});assert.equal(db.prepare('SELECT count(*) n FROM reservations').get().n,MAX_COUNT);db.close();
 await assert.rejects(execute(f.item),{code:'MOVE_CUSTODY_CAPACITY'});assert.equal(await read(f.source),'unique verified bytes');assert.deepEqual(await fs.readdir(f.out),[]);
 const other=path.join(f.root,'other');await fs.mkdir(other);reserveCustody(other,randomUUID(),MAX_BYTES);assert.throws(()=>reserveCustody(other,randomUUID(),1),{code:'MOVE_CUSTODY_CAPACITY'});
 await fs.unlink(path.join(other,'.move-custody-capacity.sqlite.identity.json'));assert.throws(()=>reserveCustody(other,randomUUID(),1),{code:'MOVE_CUSTODY_CAPACITY'});
});

test('crash-like interruption immediately after durable independent custody verification leaves source and exportable custody before target publication',{skip:!linux},async t=>{
 const f=await fixture(t),mark=f.registry.mark.bind(f.registry);let id;
 t.mock.method(f.registry,'mark',async(i,phase,detail)=>{await mark(i,phase,detail);if(phase==='custody-verified'){id=i;throw Error('injected loss of acknowledgment');}});
 await assert.rejects(execute(f.item),{code:'SOURCE_CLEANUP_FAILED'});assert.ok(id);configureRecoveryRegistry(f.registryDir);assert.equal(await read(f.source),'unique verified bytes');await assert.rejects(fs.access(f.target));
 const report=await inspectRecoveryTransaction(id);assert.equal(report.phase,'recovery-required');assert.ok(report.copyCandidates.some(x=>x.key==='custody'));
 const out=path.join(f.root,'salvage');await fs.mkdir(out);const plan=await prepareRecoveryCopy(id,'custody',out);const saved=await confirmRecoveryCopy(plan.token);assert.equal(await read(saved.file),'unique verified bytes');
});

test('real different-volume pipeline persists successful public move and explicit custody retention warning',{skip:!linux||!process.env.HAZEL_CROSS_VOLUME_TEST_ROOT},async t=>{
 const f=await fixture(t,true),{processPathsNow}=require('../../src/main/pipeline'),{DateNormalizer}=require('../../src/main/dates-service'),{DuplicateIndex}=require('../../src/main/duplicate-index-service');
 const dates=new DateNormalizer(),index=new DuplicateIndex(path.join(f.root,'index.sqlite'));t.after(async()=>{await dates.close();await index.close();});
 const config={destination:f.out,rules:[],watches:[],history:[],datePolicy:{enabled:false}};let saves=0;
 const [row]=await processPathsNow({paths:[f.source],rules:false,configStore:{config,save:async()=>{saves++;await fs.writeFile(path.join(f.root,'history.json'),JSON.stringify(config.history));}},dateNormalizer:dates,duplicateIndex:index,reportProgress:()=>{},currentTask:{id:'custody',label:'整理'},broadcast:()=>{},trash:async()=>assert.fail('must not trash'),cloudCheck:async()=>new Set()});
 assert.equal(saves,2);assert.equal(row.custodyRetention.state,'retained');assert.match(row.cleanupWarning,/未执行永久清理/);assert.equal(await read(row.target),'unique verified bytes');await assert.rejects(fs.access(f.source));assert.equal(await read(row.copyRecovery.custody),'unique verified bytes');
 assert.equal((await inspectRecoveryTransaction(row.copyRecovery.id)).phase,'custody-retained');
});

test('capacity never releases an externally enlarged retained original; next registered move is refused without touching the new source',{skip:!linux},async t=>{
 const f=await fixture(t),m=await execute(f.item);await durable(f.root,m);await finalizeVerifiedCopy(m);
 await fs.appendFile(m.copyRecovery.quarantined,'external writer enlarged original');
 const source=path.join(f.root,'second.txt'),target=path.join(f.out,'second.txt');await fs.writeFile(source,'second source');
 await assert.rejects(execute({source,target,action:'move',allowFastMove:false}),{code:'MOVE_CUSTODY_CAPACITY'});assert.equal(await read(source),'second source');await assert.rejects(fs.access(target));assert.equal(await read(m.copyRecovery.custody),'unique verified bytes');
});
test('competing public target arriving at exclusive publication is not overwritten and source remains public with independent custody',{skip:!linux},async t=>{
 const f=await fixture(t),q=require('../../src/main/private-quarantine'),move=q.moveExclusive;let hit=false;
 t.mock.method(q,'moveExclusive',async(from,to)=>{if(to===f.target&&!hit){hit=true;await fs.writeFile(to,'competing file',{flag:'wx'});}return move(from,to);});
 await assert.rejects(execute(f.item),{code:'SOURCE_CLEANUP_FAILED'});assert.ok(hit);assert.equal(await read(f.source),'unique verified bytes');assert.equal(await read(f.target),'competing file');
 const list=await f.registry.list();assert.equal(list.transactions.length,1);assert.ok(list.transactions[0].copyCandidates.some(x=>x.key==='custody'));
});
test('registered nonfast source validation failure creates no output or reservation; successful retry explicitly uses custody',{skip:!linux},async t=>{
 const f=await fixture(t);await assert.rejects(execute(f.item,async()=>{throw Object.assign(Error('source changed'),{code:'FILE_CHANGED'});}),{code:'FILE_CHANGED'});
 assert.equal(await read(f.source),'unique verified bytes');assert.deepEqual(await fs.readdir(f.out),[]);await assert.rejects(fs.access(f.registryDir));
 const moved=await execute(f.item);await durable(f.root,moved);const result=await finalizeVerifiedCopy(moved);
 assert.equal(result.moved,true);assert.equal(result.complete,false);assert.equal(await read(moved.copyRecovery.custody),'unique verified bytes');await assert.rejects(fs.access(f.source));
});

test('failed durable registration rolls back only unused capacity and preserves original and any registration residue',{skip:!linux},async t=>{
 const f=await fixture(t),native=require('node:fs'),open=native.openSync,sync=native.fsyncSync;let fileDescriptor,id;
 t.mock.method(native,'openSync',(file,...args)=>{const fd=open(file,...args);if(typeof file==='string'&&path.dirname(file)===f.registryDir&&/^[a-f0-9-]{36}\.json$/.test(path.basename(file))){fileDescriptor=fd;id=path.basename(file,'.json');}return fd;});
 let failed=false;t.mock.method(native,'fsyncSync',fd=>{if(fd===fileDescriptor&&!failed){failed=true;throw Error('registration sync acknowledgment lost');}return sync(fd);});
 await assert.rejects(execute(f.item),/registration sync acknowledgment lost/);assert.ok(failed&&id);
 assert.equal(await read(f.source),'unique verified bytes');await assert.rejects(fs.access(f.target));
 const db=new DatabaseSync(path.join(f.registryDir,'.move-custody-capacity.sqlite'),{readOnly:true});assert.equal(db.prepare('SELECT count(*) n FROM reservations').get().n,0);db.close();
 assert.ok(await read(path.join(f.registryDir,id+'.json')));configureRecoveryRegistry(f.registryDir);
 const second=await execute(f.item);await durable(f.root,second);assert.equal((await finalizeVerifiedCopy(second)).custodyRetained,true);
 const db2=new DatabaseSync(path.join(f.registryDir,'.move-custody-capacity.sqlite'),{readOnly:true});assert.equal(db2.prepare('SELECT count(*) n FROM reservations').get().n,1);db2.close();
});

test('externally missing committed registration blocks new move without releasing or deleting independent original',{skip:!linux},async t=>{
 const f=await fixture(t),m=await execute(f.item);await durable(f.root,m);await finalizeVerifiedCopy(m);
 const record=path.join(f.registryDir,m.copyRecovery.id+'.json');await fs.rename(record,path.join(f.root,'external-registration-backup.json'));
 const source=path.join(f.root,'new-source.txt'),target=path.join(f.out,'new-target.txt');await fs.writeFile(source,'new bytes');
 await assert.rejects(execute({source,target,action:'move',allowFastMove:false}),/已预约保管登记缺失/);
 assert.equal(await read(source),'new bytes');await assert.rejects(fs.access(target));assert.equal(await read(m.copyRecovery.custody),'unique verified bytes');
 const db=new DatabaseSync(path.join(f.registryDir,'.move-custody-capacity.sqlite'),{readOnly:true});assert.equal(db.prepare('SELECT count(*) n FROM reservations').get().n,1);db.close();
});

test('externally removed all public and private paths cannot dismiss a retained custody registration',{skip:!linux},async t=>{
 const f=await fixture(t),m=await execute(f.item);await durable(f.root,m);await finalizeVerifiedCopy(m);
 await fs.unlink(f.target);await fs.rm(m.copyRecovery.root,{recursive:true});await fs.rm(m.copyRecovery.sourceRoot,{recursive:true});
 const report=await f.registry.list();assert.equal(report.transactions.length,1);assert.equal(report.transactions[0].dismissAvailable,false);
 await assert.rejects(f.registry.dismissAbsent(m.copyRecovery.id,[]),/任何位置缺失都不是释放凭证/);
 assert.equal(await read(path.join(f.registryDir,m.copyRecovery.id+'.json')).then(Boolean),true);
 assert.equal((await previewEmptyRecovery(m.copyRecovery.id,[])).eligible,false);
});

test('finite admission fault model distinguishes uncommitted reservation from ambiguous admitted custody',()=>{
 let visited=0;const initial={disk:false,registry:false,commit:false,returned:false,stage:false,custody:false,target:false,isolated:false,crash:false};
 const q=[initial],seen=new Set();while(q.length){const s=q.shift(),k=JSON.stringify(s);if(seen.has(k))continue;seen.add(k);visited++;
  assert.ok(!s.stage||s.commit);assert.ok(!s.isolated||s.custody);assert.ok(!s.returned||s.commit&&s.registry);assert.ok(s.commit||!s.stage&&!s.custody&&!s.isolated);
  if(s.crash)continue;
  const push=x=>q.push({...s,...x});push({crash:true});
  if(!s.disk)push({disk:true});if(s.disk&&!s.registry)push({registry:true});if(s.registry&&!s.commit)push({commit:true});if(s.commit&&!s.returned)push({returned:true});
  if(s.returned&&!s.stage)push({stage:true});if(s.stage&&!s.custody)push({custody:true});if(s.custody&&!s.target)push({target:true});if(s.target&&!s.isolated)push({isolated:true});
 }
 assert.ok(visited>=16);
 const initialCopies={public:true,isolated:true,custody:true},reachable=[initialCopies],states=new Set();let unsafe=0;
 while(reachable.length){const s=reachable.pop(),key=JSON.stringify(s);if(states.has(key))continue;states.add(key);
  assert.equal(s.custody,true);
  if(s.public)reachable.push({...s,public:false});if(s.isolated)reachable.push({...s,isolated:false});
  if(!s.public&&!s.isolated){const retired={...s,custody:false};assert.ok(!Object.values(retired).some(Boolean));unsafe++;}
 }
 assert.equal(states.size,4);assert.equal(unsafe,1);
});

test('changed committed registry bytes are detected before reserving a new actual move',{skip:!linux},async t=>{
 const f=await fixture(t),m=await execute(f.item);await durable(f.root,m);await finalizeVerifiedCopy(m);
 const registration=path.join(f.registryDir,m.copyRecovery.id+'.json');await fs.appendFile(registration,' ');
 const source=path.join(f.root,'new.txt'),target=path.join(f.out,'new.txt');await fs.writeFile(source,'new bytes');
 await assert.rejects(execute({source,target,action:'move',allowFastMove:false}),/已授权保管登记摘要不一致/);
 assert.equal(await read(source),'new bytes');await assert.rejects(fs.access(target));assert.equal(await read(m.copyRecovery.custody),'unique verified bytes');
});

test('legacy capacity schema migration retains old reservations even when their registration is missing',{skip:!linux},async t=>{
 const f=await fixture(t);await fs.mkdir(f.registryDir);const id=randomUUID(),ledger=randomUUID(),file=path.join(f.registryDir,'.move-custody-capacity.sqlite');
 const db=new DatabaseSync(file);db.exec('CREATE TABLE identity(id TEXT NOT NULL UNIQUE); CREATE TABLE reservations(id TEXT PRIMARY KEY,bytes INTEGER NOT NULL CHECK(bytes>=0),created TEXT NOT NULL);');
 db.prepare('INSERT INTO identity VALUES(?)').run(ledger);db.prepare('INSERT INTO reservations VALUES(?,?,?)').run(id,1,new Date().toISOString());db.close();
 const st=await fs.stat(file,{bigint:true});await fs.writeFile(file+'.identity.json',JSON.stringify({id:ledger,device:String(st.dev),inode:String(st.ino)}));
 await assert.rejects(execute(f.item),/已预约保管登记缺失/);assert.equal(await read(f.source),'unique verified bytes');await assert.rejects(fs.access(f.target));
 const check=new DatabaseSync(file,{readOnly:true});assert.equal(check.prepare('SELECT count(*) n FROM reservations').get().n,1);check.close();
});

test('capacity database and anchor both missing cannot reset admission while durable custody registration remains',{skip:!linux},async t=>{
 const f=await fixture(t),m=await execute(f.item);await durable(f.root,m);await finalizeVerifiedCopy(m);
 const ledger=path.join(f.registryDir,'.move-custody-capacity.sqlite');await fs.rename(ledger,path.join(f.root,'ledger-backup'));await fs.rename(ledger+'.identity.json',path.join(f.root,'anchor-backup'));
 const source=path.join(f.root,'second-source.txt'),target=path.join(f.out,'second-target.txt');await fs.writeFile(source,'new bytes');
 await assert.rejects(execute({source,target,action:'move',allowFastMove:false}),/仍存在独立保管登记但容量账本缺失/);
 assert.equal(await read(source),'new bytes');await assert.rejects(fs.access(target));await assert.rejects(fs.access(ledger));assert.equal(await read(m.copyRecovery.custody),'unique verified bytes');
});
