'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {processPathsNow}=require('../../src/main/pipeline'),{DateNormalizer}=require('../../src/main/dates-service'),{DuplicateIndex}=require('../../src/main/duplicate-index-service'),{configureRecoveryRegistry,inspectRecoveryTransaction}=require('../../src/main/recovery-registry'),{configureWorkflowJournal,getWorkflowJournal,closeWorkflowJournal}=require('../../src/main/workflow-journal');
const linux={skip:process.platform!=='linux'},present=f=>fs.access(f).then(()=>true,()=>false);
async function fixture(t,action='copy'){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'workflow-chain-custody-')),source=path.join(root,'source.txt'),destination=path.join(root,'archive'),backup=path.join(root,'backup'),folder=path.join(root,'recovery'),journal=path.join(root,'workflow.sqlite');
 await fs.writeFile(source,'original workflow bytes');await fs.mkdir(destination);await fs.mkdir(backup);
 const dates=new DateNormalizer(),index=new DuplicateIndex(path.join(root,'index.sqlite')),registry=configureRecoveryRegistry(folder);configureWorkflowJournal(journal);
 t.after(async()=>{closeWorkflowJournal();await dates.close();await index.close();await fs.rm(root,{recursive:true,force:true});});
 const rule={id:'chain',name:'chain',enabled:true,kind:'file',sources:[root],destination,grouping:'year',action,conflictPolicy:'rename',workflowVersion:1,workflow:[{id:'copy',type:'copy',directory:backup,conflictPolicy:'rename'},{id:'rename',type:'rename',name:'finished_{name}{ext}'}]},config={rules:[rule],watches:[root],history:[],destination,datePolicy:{enabled:false}};
 let saves=0;const store={config,save:async()=>{}};const run=(preview=false,failSave=false,afterSave)=>{store.save=async()=>{if(failSave)throw Error('synthetic workflow history fsync failed');const h=await fs.open(path.join(root,'history-'+(++saves)+'.json'),'wx');try{await h.writeFile(JSON.stringify(config));await h.sync();}finally{await h.close();}if(afterSave)await afterSave(config,saves);};return processPathsNow({paths:[source],rules:true,preview,configStore:store,dateNormalizer:dates,duplicateIndex:index,reportProgress:()=>{},currentTask:{id:'workflow',label:'动作链'},broadcast:()=>{},trash:async()=>assert.fail('unexpected recycle'),cloudCheck:async()=>new Set()});};
 return {root,source,destination,backup,folder,journal,registry,rule,config,run};
}
test('actual chain recovery target remains equal to immutable per-step registration even when public aggregate advances',linux,async t=>{
 const f=await fixture(t),[item]=await f.run();assert.equal(item.workflowStatus,'completed');
 assert.equal(item.target,path.join(f.backup,'finished_source.txt'));assert.equal(item.source,f.source);
 for(const r of item.workflowRecoveries){
  const d=r.copyRecovery,id=d.id,record=JSON.parse(await fs.readFile(path.join(f.folder,id+'.json'),'utf8'));
  console.log('mapping evidence',JSON.stringify({registered:record.target===r.target,stepTarget:path.basename(record.target),historyTarget:path.basename(r.target)}));
  assert.equal(r.target,record.target);
 }
});
test('workflow partial failure has a durable verified prefix and does not replay, even after history loss',linux,async t=>{
 const f=await fixture(t),script=path.join(f.root,'failed.cjs');await fs.writeFile(script,'process.exitCode=1;');f.rule.workflow=[{id:'fail',type:'script',script},{id:'later',type:'copy',directory:f.backup,conflictPolicy:'rename'}];
 const [item]=await f.run();assert.equal(item.workflowStatus,'partial');assert.equal(item.workflowLastVerifiedTarget,item.workflowSteps[0].output);
 const j=getWorkflowJournal().get(item.workflowRunId),chain=require('../../src/main/workflow-chain'),proof=chain.assertChain(item,j);assert.equal(proof.failed,true);assert.equal(proof.records.length,1);assert.equal(item.workflowSteps[2].status,'not-run');await chain.assertRegistration(proof.records[0]);
 assert.equal(await fs.readFile(f.source,'utf8'),'original workflow bytes');assert.equal(await fs.readFile(proof.lastVerifiedTarget,'utf8'),'original workflow bytes');assert.deepEqual(await fs.readdir(f.backup),[]);
 f.config.history=[];closeWorkflowJournal();configureWorkflowJournal(f.journal);const [again]=await f.run();assert.equal(again.workflowStatus,'blocked');
});
test('workflow history persistence failure preserves per-step receipts and every registered mapping on reopen',linux,async t=>{
 const f=await fixture(t);await assert.rejects(f.run(false,true),/history fsync/);
 const item=f.config.history[0],chain=require('../../src/main/workflow-chain'),j=getWorkflowJournal().get(item.workflowRunId);
 assert.equal(j.phase,'steps-completed');const proof=chain.assertChain(item,j);assert.equal(proof.records.length,3);
 for(const r of proof.records){const info=await chain.assertRegistration(r);assert.notEqual(info.phase,'completed');}
 f.config.history=[];closeWorkflowJournal();configureWorkflowJournal(f.journal);const reopened=getWorkflowJournal().get(item.workflowRunId);assert.deepEqual(reopened.evidence,j.evidence);const [again]=await f.run();assert.equal(again.workflowStatus,'blocked');
 for(const row of reopened.evidence.filter(x=>x.recovery)){const info=await inspectRecoveryTransaction(row.recovery.id);assert.equal(info.locations.source.file,row.recovery.source);assert.equal(info.locations.target.file,row.recovery.target);}
});
test('chain model rejects duplicate step recovery IDs, missing receipts, changed original source and aggregate target',linux,async t=>{
 const f=await fixture(t),[item]=await f.run(false,true).catch(()=>f.config.history),chain=require('../../src/main/workflow-chain'),j=getWorkflowJournal().get(item.workflowRunId);assert.equal(chain.assertChain(item,j).records.length,3);
 const cases=[
  x=>x.workflowRecoveries[1].copyRecovery.id=x.workflowRecoveries[0].copyRecovery.id,
  x=>{delete x.workflowSteps[1].recovery;x.workflowRecoveries.splice(1,1);},
  x=>x.source=x.target,
  x=>x.target=x.workflowRecoveries[0].target,
  x=>x.workflowRecoveries[1].target=x.target,
  x=>x.workflowRecoveries[1].copyRecovery.root=path.join(f.root,'injected'),
  x=>x.workflowSteps[1].input=x.source
 ];
 for(const change of cases){const candidate=structuredClone(item);change(candidate);const fakeJournal={...j,evidence:candidate.workflowSteps};assert.throws(()=>chain.assertChain(candidate,fakeJournal),/动作链独立登记/);}
});
test('actual independent v2 step registrations can form immutable pure movement chain without borrowing aggregate target',linux,async t=>{
 const f=await fixture(t,'move'),{execute}=require('../../src/main/organizer'),chain=require('../../src/main/workflow-chain'),before=await fs.stat(f.source,{bigint:true}),first=await execute({source:f.source,target:path.join(f.destination,'stage.txt'),action:'move'}),second=await execute({source:first.target,target:path.join(f.backup,'finish.txt'),action:'move'});
 assert.equal(first.copyRecovery.custodyVersion,2);assert.equal(second.copyRecovery.custodyVersion,2);
 const a=chain.recoveryOf(first,0),b=chain.recoveryOf(second,1),records=[a,b],id=require('node:crypto').randomUUID(),rows=[{index:0,type:'move',input:f.source,target:a.target,status:'completed',output:a.target,fingerprint:a.undoFingerprint,recovery:chain.linkOf(a)},{index:1,type:'rename',input:a.target,target:b.target,status:'completed',output:b.target,fingerprint:b.undoFingerprint,recovery:chain.linkOf(b)}];
 const item={workflowChainVersion:1,workflowRunId:id,source:f.source,target:b.target,action:'move',workflowPlan:{ruleVersion:'test',steps:[{type:'rename'}]},workflowStatus:'steps-completed',workflowLastVerifiedTarget:b.target,workflowSteps:rows,workflowRecoveries:records},run={id,source_key:f.source,rule_id:null,rule_version:'test',plan:item.workflowPlan,evidence:rows};
 assert.equal(chain.assertChain(item,run).lastVerifiedTarget,b.target);for(const r of records)await chain.assertRegistration(r);
 assert.equal((await fs.stat(b.target,{bigint:true})).ino,before.ino);assert.equal(await present(a.target),false);assert.notEqual((await fs.stat(a.copyRecovery.quarantined,{bigint:true})).ino,(await fs.stat(b.copyRecovery.quarantined,{bigint:true})).ino);
 for(const r of records)assert.equal(await fs.readFile(r.copyRecovery.quarantined,'utf8'),'original workflow bytes');
 const {DatabaseSync}=require('node:sqlite'),db=new DatabaseSync(path.join(f.folder,'.move-custody-capacity.sqlite'),{readOnly:true});try{assert.equal(db.prepare('SELECT count(*) n FROM reservations').get().n,2);}finally{db.close();}
});
test('durable history proof mutation before finalization prevents false workflow completion and keeps all step stages',linux,async t=>{
 const f=await fixture(t),[item]=await f.run(false,false,async(config,n)=>{
  if(n===1)config.history[0].workflowRecoveries[1].copyRecovery.root=path.join(f.root,'forged-root');
 });
 assert.equal(item.workflowStatus,'partial');assert.match(item.error,/独立登记/);assert.equal(getWorkflowJournal().get(item.workflowRunId).phase,'failed');
 for(const row of item.workflowSteps.filter(x=>x.recovery)){const info=await inspectRecoveryTransaction(row.recovery.id);assert.notEqual(info.phase,'completed');assert.equal(info.locations.target.file,row.recovery.target);}
 assert.equal(await fs.readFile(f.source,'utf8'),'original workflow bytes');assert.equal(await fs.readFile(item.target,'utf8'),'original workflow bytes');
});
