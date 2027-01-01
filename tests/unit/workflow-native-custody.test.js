'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {execute}=require('../../src/main/organizer'),chain=require('../../src/main/workflow-chain'),{configureRecoveryRegistry,inspectRecoveryTransaction}=require('../../src/main/recovery-registry'),{DatabaseSync}=require('node:sqlite');
const linux={skip:process.platform!=='linux'},present=f=>fs.access(f).then(()=>true,()=>false),data='original unique workflow file';
async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-native-chain-')),source=path.join(root,'source.txt'),middle=path.join(root,'middle.txt'),target=path.join(root,'finish.txt'),folder=path.join(root,'registry');
 t.after(()=>fs.rm(root,{recursive:true,force:true}));await fs.writeFile(source,data);configureRecoveryRegistry(folder);
 const before=await fs.stat(source,{bigint:true}),first=await execute({action:'move',source,target:middle,requireNativeCustody:true}),second=await execute({action:'move',source:middle,target,requireNativeCustody:true}),records=[chain.recoveryOf(first,0),chain.recoveryOf(second,1)],id=randomUUID();
 const rows=records.map((r,i)=>({index:i,type:i?'rename':'move',input:r.source,target:r.target,output:r.target,status:'completed',fingerprint:r.undoFingerprint,recovery:chain.linkOf(r)}));
 const item={action:'move',source,target,workflowChainVersion:1,workflowRunId:id,workflowStatus:'steps-completed',workflowLastVerifiedTarget:target,workflowPlan:{ruleVersion:'test',steps:[{type:'rename'}]},workflowSteps:rows,workflowRecoveries:records},run={phase:'steps-completed',id,source_key:source,rule_id:null,rule_version:'test',plan:item.workflowPlan,evidence:rows};
 return {root,source,middle,target,folder,before,records,item,run};
}
async function assertPreserved(f){
 for(const r of f.records)assert.equal(await fs.readFile(r.copyRecovery.quarantined,'utf8'),data);
 const db=new DatabaseSync(path.join(f.folder,'.move-custody-capacity.sqlite'),{readOnly:true});
 try{assert.equal(db.prepare('SELECT count(*) n FROM reservations').get().n,2);}finally{db.close();}
}
test('old step has no standalone public witness; full native chain proves the same inode with separate retained backups',linux,async t=>{
 const f=await fixture(t);
 const module=require('../../src/main/workflow-native-custody'),verified=await module.verify(f.item,f.run);
 assert.equal(verified.length,2);assert.equal(await present(f.middle),false);
 const result=await module.finalize(f.item,f.run);assert.equal(result.custodyRetained,true);assert.equal(result.complete,false);
 assert.equal((await fs.stat(f.target,{bigint:true})).ino,f.before.ino);assert.equal(await fs.readFile(f.target,'utf8'),data);await assertPreserved(f);
 for(const r of f.records)assert.equal((await inspectRecoveryTransaction(r.copyRecovery.id)).phase,'custody-retained');
 assert.equal((await module.finalize(f.item,f.run)).custodyRetained,true);await assertPreserved(f);
 for(const r of f.records)assert.equal((await inspectRecoveryTransaction(r.copyRecovery.id)).phase,'custody-retained');
});
test('native chain rejects replaced or missing final target and recreated intermediary while keeping each independent historical copy',linux,async t=>{
 const module=require('../../src/main/workflow-native-custody');
 for(const mode of ['replacement','missing','middle'])await t.test(mode,async sub=>{
  const f=await fixture(sub);
  if(mode==='middle')await fs.writeFile(f.middle,data);
  else{await fs.rename(f.target,path.join(f.root,'external.txt'));if(mode==='replacement')await fs.writeFile(f.target,data);}
  await assert.rejects(module.finalize(f.item,f.run),/动作链独立保管/);await assertPreserved(f);
  for(const r of f.records)assert.equal((await inspectRecoveryTransaction(r.copyRecovery.id)).phase,'source-cleanup-finished');
 });
});
test('native chain rejects even equal bytes from substituted private inode and mismatched ledger',linux,async t=>{
 const module=require('../../src/main/workflow-native-custody');
 for(const mode of ['private','ledger'])await t.test(mode,async sub=>{
  const f=await fixture(sub),d=f.records[0].copyRecovery;
  if(mode==='private'){await fs.rename(d.quarantined,path.join(f.root,'saved-original'));await fs.writeFile(d.quarantined,data);}
  else{const db=new DatabaseSync(path.join(f.folder,'.move-custody-capacity.sqlite'));try{db.prepare('UPDATE reservations SET digest=? WHERE id=?').run('0'.repeat(64),d.id);}finally{db.close();}}
  await assert.rejects(module.finalize(f.item,f.run));assert.equal(await fs.readFile(f.target,'utf8'),data);await assertPreserved(f);
 });
});
async function pipelineFixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-native-chain-entry-')),source=path.join(root,'source.txt'),destination=path.join(root,'archive'),backup=path.join(root,'backup'),folder=path.join(root,'registry'),workflowDb=path.join(root,'workflow.sqlite');
 const {processPathsNow}=require('../../src/main/pipeline'),{DateNormalizer}=require('../../src/main/dates-service'),{DuplicateIndex}=require('../../src/main/duplicate-index-service'),{configureWorkflowJournal,closeWorkflowJournal}=require('../../src/main/workflow-journal');
 await fs.writeFile(source,data);await fs.mkdir(destination);await fs.mkdir(backup);
 const dates=new DateNormalizer(),index=new DuplicateIndex(path.join(root,'index.sqlite'));configureRecoveryRegistry(folder);configureWorkflowJournal(workflowDb);
 t.after(async()=>{closeWorkflowJournal();await dates.close();await index.close();await fs.rm(root,{recursive:true,force:true});});
 const config={rules:[{id:'native-chain',name:'native-chain',enabled:true,kind:'file',sources:[root],destination,grouping:'year',action:'move',conflictPolicy:'rename',workflowVersion:1,workflow:[{id:'move',type:'move',directory:backup,conflictPolicy:'rename'},{id:'rename',type:'rename',name:'finished_{name}{ext}'}]}],watches:[root],history:[],destination,datePolicy:{enabled:false}};
 const before=await fs.stat(source,{bigint:true});let saves=0;
 const run=(preview=false,afterSave)=>processPathsNow({paths:[source],rules:true,preview,configStore:{config,save:async()=>{const h=await fs.open(path.join(root,'history-'+(++saves)+'.json'),'wx');try{await h.writeFile(JSON.stringify(config));await h.sync();}finally{await h.close();}await afterSave?.(config,saves);}},dateNormalizer:dates,duplicateIndex:index,reportProgress:()=>{},currentTask:{id:'native-chain',label:'动作链'},broadcast:()=>{},trash:async()=>assert.fail('unexpected recycle'),cloudCheck:async()=>new Set()});
 return {root,source,destination,backup,folder,config,before,run,workflowDb};
}
test('actual pipeline pure move and rename completes with immutable registrations and no automatic private retirement',linux,async t=>{
 const f=await pipelineFixture(t),[preview]=await f.run(true);assert.equal(preview.workflowPlan.steps.length,2);assert.equal(await present(f.folder),false);
 const [item]=await f.run();assert.equal(item.workflowStatus,'completed',JSON.stringify(item.workflowSteps));assert.equal(item.workflowCustodyRetained,true);assert.equal(item.source,f.source);assert.equal(item.target,path.join(f.backup,'finished_source.txt'));assert.equal(item.workflowRecoveries.length,3);assert.equal((await fs.stat(item.target,{bigint:true})).ino,f.before.ino);assert.equal(await fs.readFile(item.target,'utf8'),data);
 for(const r of item.workflowRecoveries){assert.equal(r.copyRecovery.custodyVersion,2);assert.equal(await fs.readFile(r.copyRecovery.quarantined,'utf8'),data);assert.equal((await inspectRecoveryTransaction(r.copyRecovery.id)).phase,'custody-retained');}
 assert.equal(await present(f.source),false);assert.equal(await present(item.workflowRecoveries[0].target),false);assert.equal(await present(item.workflowRecoveries[1].target),false);
});
test('actual pipeline finalization cannot borrow a same-byte replacement or last missing path after history persistence',linux,async t=>{
 for(const mode of ['replace','delete'])await t.test(mode,async sub=>{
  const f=await pipelineFixture(sub),[item]=await f.run(false,async(config,n)=>{
   if(n!==1)return;const target=config.history[0].target;await fs.rename(target,path.join(f.root,'external-preserved.txt'));if(mode==='replace')await fs.writeFile(target,data);
  });
  assert.equal(item.workflowStatus,'partial');assert.match(item.error,/动作链独立保管/);assert.equal(require('../../src/main/workflow-journal').getWorkflowJournal().get(item.workflowRunId).phase,'failed');
  for(const r of item.workflowRecoveries){assert.equal(await fs.readFile(r.copyRecovery.quarantined,'utf8'),data);assert.equal((await inspectRecoveryTransaction(r.copyRecovery.id)).phase,'source-cleanup-finished');}
  assert.equal(await fs.readFile(path.join(f.root,'external-preserved.txt'),'utf8'),data);
 });
});
test('native dual-parent chains reject both source and destination higher-ancestor replacement at helper entry',linux,async t=>{
 for(const mode of ['source','destination'])await t.test(mode,async sub=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-native-chain-ancestors-')),fromOuter=path.join(root,'from'),toOuter=path.join(root,'to'),from=path.join(fromOuter,'inner'),to=path.join(toOuter,'inner'),source=path.join(from,'old.txt'),target=path.join(to,'new.txt'),folder=path.join(root,'registry');
  sub.after(()=>fs.rm(root,{recursive:true,force:true}));await fs.mkdir(from,{recursive:true});await fs.mkdir(to,{recursive:true});await fs.writeFile(source,data);
  configureRecoveryRegistry(folder);
  const handoff=require('../../src/main/custody-handoff'),move=handoff.moveBound;
  sub.mock.method(handoff,'moveBound',async plan=>{
   assert.ok(plan.sourceAncestorChain.length>=3);assert.ok(plan.targetAncestorChain.length>=3);
   const outer=mode==='source'?fromOuter:toOuter,previous=outer+'-previous';
   await fs.rename(outer,previous);await fs.mkdir(outer);await fs.rename(path.join(previous,'inner'),path.join(outer,'inner'));
   return move(plan);
  });
  await assert.rejects(execute({action:'move',source,target,requireNativeCustody:true}),/原生移动未确认/);
  assert.equal(await fs.readFile(source,'utf8'),data);assert.equal(await present(target),false);
  const ids=(await fs.readdir(folder)).filter(f=>/^[a-f0-9-]{36}\.json$/.test(f));assert.equal(ids.length,1);
  const info=await inspectRecoveryTransaction(ids[0].slice(0,-5));assert.equal(info.phase,'recovery-required');assert.equal(await fs.readFile(info.locations.quarantined.file,'utf8'),data);
 });
});
test('native workflow history write interruption leaves every original reservation and no false completion',linux,async t=>{
 const f=await pipelineFixture(t);
 await assert.rejects(f.run(false,async(_,n)=>{if(n===1)throw Error('history write acknowledgement failure');}),/history write acknowledgement/);
 const item=f.config.history[0];assert.equal(item.workflowStatus,'steps-completed');assert.equal(require('../../src/main/workflow-journal').getWorkflowJournal().get(item.workflowRunId).phase,'steps-completed');
 assert.equal(await fs.readFile(item.target,'utf8'),data);
 for(const r of item.workflowRecoveries){assert.equal(await fs.readFile(r.copyRecovery.quarantined,'utf8'),data);assert.equal((await inspectRecoveryTransaction(r.copyRecovery.id)).phase,'source-cleanup-finished');}
 const db=new DatabaseSync(path.join(f.folder,'.move-custody-capacity.sqlite'),{readOnly:true});try{assert.equal(db.prepare('SELECT count(*) n FROM reservations').get().n,3);}finally{db.close();}
});
test('native pure workflow second custody event failure preserves all payloads and reports partial',linux,async t=>{
 const f=await pipelineFixture(t),registry=configureRecoveryRegistry(f.folder),mark=registry.mark.bind(registry);
 let count=0;t.mock.method(registry,'mark',async(...args)=>{if(args[1]==='custody-retained'&&++count===2)throw Error('retention receipt unavailable');return mark(...args);});
 const [item]=await f.run();assert.equal(item.workflowStatus,'partial');assert.match(item.error,/独立保管事件未确认/);assert.equal(require('../../src/main/workflow-journal').getWorkflowJournal().get(item.workflowRunId).phase,'failed');
 assert.equal(await fs.readFile(item.target,'utf8'),data);
 for(const [i,r]of item.workflowRecoveries.entries()){assert.equal(await fs.readFile(r.copyRecovery.quarantined,'utf8'),data);assert.equal((await inspectRecoveryTransaction(r.copyRecovery.id)).phase,i<2?'cleanup-pending':'source-cleanup-finished');}
 const db=new DatabaseSync(path.join(f.folder,'.move-custody-capacity.sqlite'),{readOnly:true});try{assert.equal(db.prepare('SELECT count(*) n FROM reservations').get().n,3);}finally{db.close();}
});
test('persisted native workflow parent lineage rejects replacement after history save, even if same inner directory returns',linux,async t=>{
 const f=await pipelineFixture(t),[item]=await f.run(false,async(config,n)=>{
  if(n!==1)return;const outer=f.destination,inner=path.dirname(config.history[0].workflowRecoveries[0].target),previous=outer+'-previous';
  assert.notEqual(outer,inner);
  await fs.rename(outer,previous);await fs.mkdir(outer);await fs.rename(path.join(previous,path.basename(inner)),inner);
 });
 assert.equal(item.workflowStatus,'partial');assert.match(item.error,/目录身份已变化/);assert.equal(await fs.readFile(item.target,'utf8'),data);
 for(const r of item.workflowRecoveries){assert.equal(await fs.readFile(r.copyRecovery.quarantined,'utf8'),data);assert.equal((await inspectRecoveryTransaction(r.copyRecovery.id)).phase,'source-cleanup-finished');}
});
test('pure workflow insufficient whole-chain capacity refuses before first public effect',linux,async t=>{
 const f=await pipelineFixture(t),registryDir=f.folder;
 for(let i=0;i<13;i++){
  const source=path.join(f.root,'other-'+i+'.txt'),target=path.join(f.root,'retained-'+i+'.txt');
  await fs.writeFile(source,data);await execute({source,target,action:'move'});
 }
 const db=new DatabaseSync(path.join(registryDir,'.move-custody-capacity.sqlite'),{readOnly:true});
 try{
  assert.equal(db.prepare('SELECT count(*) AS n FROM reservations').get().n,13);
  const [item]=await f.run();console.log('whole-chain-capacity evidence',JSON.stringify({sourceStillPresent:await present(f.source),archiveNames:(await fs.readdir(f.destination)).length,reservations:db.prepare('SELECT count(*) AS n FROM reservations').get().n,firstStatus:item.workflowSteps?.[0]?.status??'not-started'}));assert.match(item.error,/容量/);assert.equal(await fs.readFile(f.source,'utf8'),data);assert.equal((await fs.readdir(f.destination)).length,0);assert.equal(db.prepare('SELECT count(*) AS n FROM reservations').get().n,13);
 }finally{db.close();}
});
test('pure workflow later cross-volume route refuses before first archive',linux,async t=>{
 const f=await pipelineFixture(t);let other;try{other=await fs.mkdtemp(path.join(process.env.HAZEL_CROSS_VOLUME_TEST_ROOT||'/dev/shm','shinian-chain-volume-'));}catch(error){if(['ENOENT','EACCES','EROFS','EPERM'].includes(error.code)){t.skip('second volume not available');return;}throw error;}t.after(()=>fs.rm(other,{recursive:true,force:true}));
 if((await fs.stat(f.source,{bigint:true})).dev===(await fs.stat(other,{bigint:true})).dev){t.skip('same volume');return;}
 f.config.rules[0].workflow[0].directory=other;
 const [item]=await f.run();console.log('cross-volume evidence',JSON.stringify({sourceStillPresent:await present(f.source),archiveNames:(await fs.readdir(f.destination)).length,firstStatus:item.workflowSteps?.[0]?.status??'not-started'}));assert.match(item.error,/同卷/);assert.equal(await fs.readFile(f.source,'utf8'),data);assert.deepEqual(await fs.readdir(other),[]);assert.deepEqual(await fs.readdir(f.destination),[]);assert.equal(await present(f.folder),false);
});
async function existingReservation(f){
 const source=path.join(f.root,'reserved-source.txt'),target=path.join(f.root,'reserved-target.txt');
 await fs.writeFile(source,data);return execute({source,target,action:'move'});
}
test('native chain capacity read-only exact count and byte boundaries preserve all ledger state',linux,async t=>{
 const f=await pipelineFixture(t),{assertCapacityAvailable,MAX_COUNT,MAX_BYTES}=require('../../src/main/move-custody-capacity');
 assert.doesNotThrow(()=>assertCapacityAvailable(f.folder,MAX_COUNT,MAX_BYTES));assert.equal(await present(f.folder),false);
 for(const args of [[MAX_COUNT+1,0],[1,MAX_BYTES+1],[0,0],[1,-1]])assert.throws(()=>assertCapacityAvailable(f.folder,...args),/容量/);
 assert.equal(await present(f.folder),false);
 const existing=await existingReservation(f),ledger=path.join(f.folder,'.move-custody-capacity.sqlite'),anchor=ledger+'.identity.json',before=await fs.readFile(ledger),marker=await fs.readFile(anchor),names=(await fs.readdir(f.folder)).sort();
 const used=existing.copyRecovery.custodyBytes;
 assert.doesNotThrow(()=>assertCapacityAvailable(f.folder,MAX_COUNT-1,MAX_BYTES-used));
 for(const args of [[MAX_COUNT,0],[1,MAX_BYTES-used+1]])assert.throws(()=>assertCapacityAvailable(f.folder,...args),/容量/);
 assert.deepEqual(await fs.readFile(ledger),before);assert.deepEqual(await fs.readFile(anchor),marker);assert.deepEqual((await fs.readdir(f.folder)).sort(),names);
 assert.equal(await fs.readFile(existing.copyRecovery.quarantined,'utf8'),data);
});
test('pure workflow refuses missing, enlarged, malformed or unanchored existing custody and does not create a new operation',linux,async t=>{
 for(const mode of ['anchor-missing','ledger-missing','both-missing','registration-missing','registration-mutated','backup-enlarged','null-digest','invalid-row-id'])await t.test(mode,async sub=>{
  const f=await pipelineFixture(sub),existing=await existingReservation(f),id=existing.copyRecovery.id,ledger=path.join(f.folder,'.move-custody-capacity.sqlite'),anchor=ledger+'.identity.json',registration=path.join(f.folder,id+'.json');
  if(mode==='anchor-missing'||mode==='both-missing')await fs.rename(anchor,path.join(f.root,'saved-anchor'));
  if(mode==='ledger-missing'||mode==='both-missing')await fs.rename(ledger,path.join(f.root,'saved-ledger'));
  if(mode==='registration-missing')await fs.rename(registration,path.join(f.root,'saved-registration'));
  if(mode==='registration-mutated')await fs.appendFile(registration,' ');
  if(mode==='backup-enlarged')await fs.appendFile(existing.copyRecovery.quarantined,'outside enlargement');
  if(mode==='null-digest'||mode==='invalid-row-id'){
   const db=new DatabaseSync(ledger);
   try{if(mode==='null-digest')db.prepare('UPDATE reservations SET digest=NULL WHERE id=?').run(id);else db.prepare('UPDATE reservations SET id=? WHERE id=?').run('../bad',id);}finally{db.close();}
  }
  const names=(await fs.readdir(f.folder)).sort(),[item]=await f.run();
  assert.ok(item.error,mode);assert.equal(item.workflowSteps,undefined);assert.equal(await fs.readFile(f.source,'utf8'),data);assert.deepEqual(await fs.readdir(f.destination),[]);assert.deepEqual((await fs.readdir(f.folder)).sort(),names);
  assert.equal(await fs.readFile(existing.target,'utf8'),data);
  assert.equal(await fs.readFile(existing.copyRecovery.quarantined,'utf8'),data+(mode==='backup-enlarged'?'outside enlargement':''));
  const journal=require('../../src/main/workflow-journal').getWorkflowJournal();assert.equal(journal.list({includeCompleted:true}).total,0);
 });
});
