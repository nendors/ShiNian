'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {trace,verifyPublicWitnesses}=require('../../src/main/workflow-mixed-witness'),{execute}=require('../../src/main/organizer'),{configureRecoveryRegistry,nativeChainRegistration,nativeCopyRegistration}=require('../../src/main/recovery-registry');
const data='mixed-workflow object identity',digest='a'.repeat(64),linux={skip:process.platform!=='linux'},present=f=>fs.access(f).then(()=>true,()=>false);
function synthetic(id,ctime=1){return {kind:'file',dev:1,ino:id,size:8,mtimeMs:1,ctimeMs:ctime,devExact:'1',inoExact:String(id),sizeExact:'8',mtimeNsExact:'1',ctimeNsExact:String(ctime),birthtimeNsExact:'1'};}
function model(types){
 let b=synthetic(1),objects=1;return types.map((type,index)=>{const sourceProof=b;b=type==='copy'?synthetic(++objects):synthetic(b.ino,b.ctimeMs+1);return {index,type,source:path.resolve('/w',String(index)),target:path.resolve('/w',String(index+1)),sourceProof,targetProof:b,fingerprint:digest};});
}
test('exhaustive bounded branches preserve exactly every copied source plus final current object',()=>{
 let count=0;
 for(let n=1;n<=6;n++)for(let x=0;x<3**n;x++){
  let v=x;const types=Array.from({length:n},()=>{const t=['copy','move','rename'][v%3];v=Math.floor(v/3);return t;});
  const steps=model(types),result=trace(steps),live=types.flatMap((type,i)=>type==='copy'?[steps[i].source]:[]).concat(steps.at(-1).target),retired=types.flatMap((type,i)=>type==='copy'?[]:[steps[i].source]);
  assert.deepEqual(result.live.map(x=>x.file),live);assert.deepEqual(result.retired,retired);assert.equal(new Set(result.live.map(x=>x.proof.inoExact)).size,live.length);assert.equal(result.active,steps.at(-1).target);count++;
 }
 assert.equal(count,1092);
});
test('rejects malformed lineage, recycled inode, changed source revision, target birth and path alias',()=>{
 for(const mode of ['alias','copy-reuse','source-revision','move-birth','digest','size','index','unsupported','source-path','copy-self']){
  const rows=model(['copy','move','copy']);
  if(mode==='alias')rows[2].target=rows[0].source;
  if(mode==='copy-reuse')rows[2].targetProof=rows[0].sourceProof;
  if(mode==='source-revision')rows[1].sourceProof={...rows[1].sourceProof,ctimeNsExact:'99'};
  if(mode==='move-birth')rows[1].targetProof={...rows[1].targetProof,birthtimeNsExact:'2'};
  if(mode==='digest')rows[1].fingerprint='b'.repeat(64);
  if(mode==='size')rows[2].targetProof={...rows[2].targetProof,sizeExact:'7'};
  if(mode==='index')rows[1].index=8;
  if(mode==='unsupported')rows[1].type='zip';
  if(mode==='source-path')rows[1].source=rows[0].source;
  if(mode==='copy-self')rows[0].targetProof=rows[0].sourceProof;
  assert.throws(()=>trace(rows),/混合动作链见证/,mode);
 }
});
async function fixture(t,types=['copy','move','copy','rename']){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-mixed-witness-')),source=path.join(root,'f0'),folder=path.join(root,'registry');t.after(()=>fs.rm(root,{recursive:true,force:true}));await fs.writeFile(source,data);configureRecoveryRegistry(folder);
 const steps=[],results=[];let active=source;
 for(const [index,type]of types.entries()){
  const target=path.join(root,'f'+(index+1)),copy=type==='copy',r=await execute({source:active,target,action:copy?'copy':'move',...(copy?{requireNativeCopy:true}:{requireNativeCustody:true})}),reg=await (copy?nativeCopyRegistration:nativeChainRegistration)(r.copyRecovery.id);
  steps.push({index,type,source:active,target,sourceProof:reg.record.sourceProof,targetProof:r.copyRecovery.targetProof,fingerprint:r.undoFingerprint,workflowBinding:reg.record.workflowBinding});results.push(r);active=target;
 }
 return {root,source,steps,results};
}
test('actual independent copy-move-copy-rename lineage verifies all retained originals and original inode movements',linux,async t=>{
 const f=await fixture(t),w=await verifyPublicWitnesses(f.steps);
 assert.deepEqual(w.live.map(x=>path.basename(x.file)),['f0','f2','f4']);assert.deepEqual(w.retired.map(x=>path.basename(x)),['f1','f3']);
 for(const x of w.live)assert.equal(await fs.readFile(x.file,'utf8'),data);
 for(const x of w.retired)assert.equal(await present(x),false);
 for(const r of f.results)if(r.copyRecovery.nativeMove)assert.equal(await fs.readFile(r.copyRecovery.quarantined,'utf8'),data);
});
test('actual mixed witness refuses source branch replacement, resurrected path, hardlink and final target mutation',linux,async t=>{
 for(const mode of ['branch','retired','hardlink','final'])await t.test(mode,async sub=>{
  const f=await fixture(sub,['copy','move']),w=trace(f.steps),first=w.live[0].file,last=w.live.at(-1).file;
  if(mode==='branch'){await fs.rename(first,path.join(f.root,'external-original'));await fs.writeFile(first,data);}
  if(mode==='retired')await fs.writeFile(w.retired[0],data);
  if(mode==='hardlink')await fs.link(first,path.join(f.root,'external-alias'));
  if(mode==='final')await fs.appendFile(last,'change');
  await assert.rejects(verifyPublicWitnesses(f.steps),/混合动作链见证/);
  for(const r of f.results)if(r.copyRecovery.nativeMove)assert.equal(await fs.readFile(r.copyRecovery.quarantined,'utf8'),data);
  assert.ok(await present(first));assert.ok(await present(last));
 });
});
const registered=f=>f.results.map((r,i)=>require('../../src/main/workflow-chain').recoveryOf(r,i));
test('actual mixed immutable step registrations, staged copy receipts and separate move custody verify without retiring payload',linux,async t=>{
 const f=await fixture(t),records=registered(f),types=f.steps.map(s=>s.type),verify=require('../../src/main/workflow-mixed-witness').verifyRegisteredMixed;
 const w=await verify(records,types);assert.equal(w.live.length,3);assert.equal(w.retired.length,2);
 for(const r of records){
  const d=r.copyRecovery,reg=await (d.nativeMove?nativeChainRegistration:nativeCopyRegistration)(d.id);
  assert.equal(reg.phase,d.nativeMove?'source-cleanup-finished':'target-installed');
  if(d.nativeMove)assert.equal(await fs.readFile(d.quarantined,'utf8'),data);
 }
});
test('registered mixed witness rejects changed private payload, copy receipt, registry capacity and duplicate history IDs',linux,async t=>{
 for(const mode of ['payload','receipt','ledger','duplicate','extra'])await t.test(mode,async sub=>{
  const f=await fixture(sub,['copy','move']),rows=registered(f),types=f.steps.map(s=>s.type),copy=rows[0].copyRecovery,move=rows[1].copyRecovery;
  if(mode==='payload'){await fs.rename(move.quarantined,path.join(f.root,'saved-custody'));await fs.writeFile(move.quarantined,data);}
  if(mode==='receipt'){const p=path.join(f.root,'registry',copy.id+'.jsonl'),events=(await fs.readFile(p,'utf8')).trim().split('\n').map(JSON.parse);events[1].copyObjectProof.birthtimeNsExact='1';await fs.writeFile(p,events.map(e=>JSON.stringify(e)).join('\n')+'\n');}
  if(mode==='ledger'){const db=new (require('node:sqlite').DatabaseSync)(path.join(f.root,'registry','.move-custody-capacity.sqlite'));try{db.prepare('UPDATE reservations SET digest=? WHERE id=?').run('0'.repeat(64),move.id);}finally{db.close();}}
  if(mode==='duplicate')rows[1].copyRecovery.id=copy.id;
  if(mode==='extra')await fs.writeFile(path.join(copy.root,'unexpected'),'do not delete');
  await assert.rejects(require('../../src/main/workflow-mixed-witness').verifyRegisteredMixed(rows,types));
  assert.equal(await fs.readFile(f.source,'utf8'),data);assert.equal(await fs.readFile(f.steps.at(-1).target,'utf8'),data);assert.equal(await fs.readFile(move.quarantined,'utf8'),data);
 });
});
async function historyFixture(t){
 const f=await fixture(t,['copy','move','copy','rename']),records=registered(f),types=f.steps.map(s=>s.type),chain=require('../../src/main/workflow-chain'),{WorkflowJournal}=require('../../src/main/workflow-journal');
 const rows=records.map((r,index)=>({index,type:types[index],input:r.source,target:r.target,output:r.target,status:'completed',fingerprint:r.undoFingerprint,recovery:chain.linkOf(r)}));
 const item={action:types[0],source:f.source,target:rows.at(-1).output,workflowChainVersion:1,workflowStatus:'steps-completed',workflowLastVerifiedTarget:rows.at(-1).output,workflowPlan:{ruleVersion:'mixed-test',steps:types.slice(1).map(type=>({type}))},workflowSteps:rows,workflowRecoveries:records};
 const journal=new WorkflowJournal(path.join(f.root,'workflow.sqlite'));t.after(()=>journal.close());
 const start={...f.steps[0].sourceProof,workflowFingerprint:f.steps[0].fingerprint};item.workflowRunId=journal.begin(item,start).id;
 for(let i=0;i<rows.length;i++)journal.update(item.workflowRunId,i===rows.length-1?'steps-completed':'running',i,rows.slice(0,i+1));
 const h=await fs.open(path.join(f.root,'history.json'),'wx');try{await h.writeFile(JSON.stringify(item));await h.sync();}finally{await h.close();}
 return {...f,records,types,item,journal};
}
test('mixed receipt finalization is bound to durable journal and history, idempotent and preserves all branches and custody',linux,async t=>{
 const f=await historyFixture(t),finalize=require('../../src/main/workflow-mixed-witness').finalizeRegisteredMixed;
 const r=await finalize(f.item,f.journal.get(f.item.workflowRunId));assert.equal(r.complete,false);assert.equal(r.custodyRetained,true);assert.equal(r.metadataRetained,true);
 assert.deepEqual(await finalize(f.item,f.journal.get(f.item.workflowRunId)),r);
 for(const row of f.records){
  const d=row.copyRecovery,reg=await (d.nativeMove?nativeChainRegistration:nativeCopyRegistration)(d.id);assert.equal(reg.phase,d.nativeMove?'custody-retained':'cleanup-pending');
  if(d.nativeMove)assert.equal(await fs.readFile(d.quarantined,'utf8'),data);
 }
 for(const x of trace(f.steps).live)assert.equal(await fs.readFile(x.file,'utf8'),data);
});
test('mixed receipt failure or tampered durable history cannot advance later registrations or delete bytes',linux,async t=>{
 for(const mode of ['history','marker'])await t.test(mode,async sub=>{
  const f=await historyFixture(sub),finalize=require('../../src/main/workflow-mixed-witness').finalizeRegisteredMixed,registry=require('../../src/main/recovery-registry');
  if(mode==='history')f.item.workflowSteps[0].output=path.join(f.root,'tampered');
  else{
   const mark=registry.markRecovery,stopId=f.records[1].copyRecovery.id;
   sub.mock.method(registry,'markRecovery',async(id,phase,detail)=>id===stopId&&phase==='custody-retained'?false:mark(id,phase,detail));
  }
  await assert.rejects(finalize(f.item,f.journal.get(f.item.workflowRunId)));
  const last=f.records.at(-1).copyRecovery;assert.equal((await nativeChainRegistration(last.id)).phase,'source-cleanup-finished');
  for(const row of f.records)if(row.copyRecovery.nativeMove)assert.equal(await fs.readFile(row.copyRecovery.quarantined,'utf8'),data);
  for(const x of trace(f.steps).live)assert.equal(await fs.readFile(x.file,'utf8'),data);
 });
});
async function pipelineFixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-mixed-pipeline-')),source=path.join(root,'source.txt'),destination=path.join(root,'archive'),backup=path.join(root,'backup'),folder=path.join(root,'registry'),third=path.join(root,'third');
 await fs.writeFile(source,data);for(const d of [destination,backup,third])await fs.mkdir(d);
 const {processPathsNow}=require('../../src/main/pipeline'),{DateNormalizer}=require('../../src/main/dates-service'),{DuplicateIndex}=require('../../src/main/duplicate-index-service'),{configureWorkflowJournal,closeWorkflowJournal,getWorkflowJournal}=require('../../src/main/workflow-journal');
 const dates=new DateNormalizer(),index=new DuplicateIndex(path.join(root,'index.sqlite'));configureRecoveryRegistry(folder);configureWorkflowJournal(path.join(root,'workflow.sqlite'));
 t.after(async()=>{closeWorkflowJournal();await dates.close();await index.close();await fs.rm(root,{recursive:true,force:true});});
 const config={rules:[{id:'mixed',name:'mixed',enabled:true,kind:'file',sources:[root],destination,grouping:'year',action:'copy',conflictPolicy:'rename',workflowVersion:1,workflow:[{id:'move',type:'move',directory:backup,conflictPolicy:'rename'},{id:'copy',type:'copy',directory:third,conflictPolicy:'rename'},{id:'rename',type:'rename',name:'finished_{name}{ext}'}]}],watches:[root],history:[],destination,datePolicy:{enabled:false}};
 let saves=0;const run=(preview=false,afterSave,beforeSave)=>processPathsNow({paths:[source],rules:true,preview,configStore:{config,save:async()=>{await beforeSave?.(config,saves+1);const h=await fs.open(path.join(root,'history-'+(++saves)+'.json'),'wx');try{await h.writeFile(JSON.stringify(config));await h.sync();}finally{await h.close();}await afterSave?.(config,saves);}},dateNormalizer:dates,duplicateIndex:index,reportProgress:()=>{},currentTask:{id:'mixed',label:'动作链'},broadcast:()=>{},trash:async()=>assert.fail('unexpected recycle'),cloudCheck:async()=>new Set()});
 return {root,source,destination,backup,third,folder,config,run,getWorkflowJournal,dates};
}
test('actual pipeline copy-move-copy-rename preserves all branches and records metadata or custody retention',linux,async t=>{
 const f=await pipelineFixture(t),[preview]=await f.run(true);assert.equal(preview.workflowPlan.steps.length,3);assert.equal(await present(f.folder),false);
 const [item]=await f.run();assert.equal(item.workflowStatus,'completed',JSON.stringify(item.workflowSteps));assert.equal(item.workflowCustodyRetained,true);assert.equal(item.workflowRecoveries.length,4);assert.equal(await fs.readFile(f.source,'utf8'),data);
 assert.deepEqual(item.workflowRecoveries.map(r=>!!r.copyRecovery.nativeMove),[false,true,false,true]);
 for(const r of item.workflowRecoveries){const d=r.copyRecovery,reg=await (d.nativeMove?nativeChainRegistration:nativeCopyRegistration)(d.id);assert.equal(reg.phase,d.nativeMove?'custody-retained':'cleanup-pending');if(d.nativeMove)assert.equal(await fs.readFile(d.quarantined,'utf8'),data);}
 assert.equal(await present(item.workflowRecoveries[0].target),false);assert.equal(await fs.readFile(item.workflowRecoveries[1].target,'utf8'),data);assert.equal(await present(item.workflowRecoveries[2].target),false);assert.equal(await fs.readFile(item.target,'utf8'),data);assert.equal(f.getWorkflowJournal().get(item.workflowRunId).phase,'done');
 const [repeat]=await f.run();assert.equal(repeat.workflowStatus,'already-done');
});
test('actual mixed pipeline history-after-save branch replacement blocks every retention receipt',linux,async t=>{
 const f=await pipelineFixture(t),[item]=await f.run(false,async(config,n)=>{if(n===1){const target=config.history[0].workflowRecoveries[1].target;await fs.rename(target,path.join(f.root,'external-original'));await fs.writeFile(target,data);}});
 assert.equal(item.workflowStatus,'partial');assert.equal(f.getWorkflowJournal().get(item.workflowRunId).phase,'failed');
 for(const row of item.workflowRecoveries){const d=row.copyRecovery,reg=await (d.nativeMove?nativeChainRegistration:nativeCopyRegistration)(d.id);assert.equal(reg.phase,d.nativeMove?'source-cleanup-finished':'target-installed');if(d.nativeMove)assert.equal(await fs.readFile(d.quarantined,'utf8'),data);}
 assert.equal(await fs.readFile(path.join(f.root,'external-original'),'utf8'),data);assert.equal(await fs.readFile(f.source,'utf8'),data);
});
test('mixed pipeline capacity counts only moves and rejects before first copy when actual ledger cannot fit both reservations',linux,async t=>{
 const f=await pipelineFixture(t),dbPath=path.join(f.folder,'.move-custody-capacity.sqlite');
 for(let i=0;i<14;i++){const source=path.join(f.root,'other-'+i),target=path.join(f.root,'retained-'+i);await fs.writeFile(source,data);await execute({source,target,action:'move'});}
 const db=new (require('node:sqlite').DatabaseSync)(dbPath,{readOnly:true});try{
  const count=()=>db.prepare('SELECT count(*) AS n FROM reservations').get().n;
  assert.equal(count(),14);const [item]=await f.run();assert.match(item.error,/容量/);assert.equal(item.workflowSteps,undefined);assert.deepEqual(await fs.readdir(f.destination),[]);assert.equal(await fs.readFile(f.source,'utf8'),data);assert.equal(count(),14);assert.equal(f.getWorkflowJournal().list({includeCompleted:true}).total,0);
 }finally{db.close();}
});
test('mixed pipeline rejects actual second-volume target and unavailable disk budget before first copy',linux,async t=>{
 for(const mode of ['volume','disk'])await t.test(mode,async sub=>{
  const f=await pipelineFixture(sub);
  if(mode==='volume'){
   let other;try{other=await fs.mkdtemp(path.join(process.env.HAZEL_CROSS_VOLUME_TEST_ROOT||'/dev/shm','shinian-mixed-volume-'));}catch(error){if(['ENOENT','EACCES','EROFS','EPERM'].includes(error.code)){sub.skip('second volume not available');return;}throw error;}
   sub.after(()=>fs.rm(other,{recursive:true,force:true}));
   if((await fs.stat(f.source,{bigint:true})).dev===(await fs.stat(other,{bigint:true})).dev){sub.skip('same volume');return;}
   f.config.rules[0].workflow[1].directory=other;
  }else sub.mock.method(fs,'statfs',async()=>({bavail:0n,bsize:4096n}));
  const [item]=await f.run();assert.match(item.error,mode==='volume'?/同卷/:/磁盘空间/);assert.equal(item.workflowSteps,undefined);assert.equal(await fs.readFile(f.source,'utf8'),data);assert.deepEqual(await fs.readdir(f.destination),[]);assert.equal(await present(f.folder),false);assert.equal(f.getWorkflowJournal().list({includeCompleted:true}).total,0);
 });
});
test('actual mixed pipeline policy changes after first durable copy prevent the next move and preserve source and copy',linux,async t=>{
 const f=await pipelineFixture(t),journal=f.getWorkflowJournal(),update=journal.update.bind(journal);let changed=false;
 t.mock.method(journal,'update',(id,phase,step,rows)=>{const out=update(id,phase,step,rows);if(!changed&&step===0&&rows[0]?.status==='completed'){changed=true;f.config.rules[0].enabled=false;}return out;});
 const [item]=await f.run();assert.equal(changed,true);assert.equal(item.workflowStatus,'partial');assert.equal(item.workflowSteps[0].status,'completed');assert.equal(item.workflowSteps[1].status,'failed');assert.equal(item.workflowSteps[2].status,'not-run');assert.equal(item.workflowRecoveries.length,1);assert.equal(await fs.readFile(f.source,'utf8'),data);assert.equal(await fs.readFile(item.workflowRecoveries[0].target,'utf8'),data);assert.deepEqual(await fs.readdir(f.backup),[]);assert.equal((await nativeCopyRegistration(item.workflowRecoveries[0].copyRecovery.id)).phase,'target-installed');assert.equal(journal.get(item.workflowRunId).phase,'failed');
});
test('actual mixed pipeline date restore service receives existing staged copy before public publication',linux,async t=>{
 const f=await pipelineFixture(t),restore=f.dates.restore.bind(f.dates);let targetSeen;
 t.mock.method(f.dates,'restore',async(report,source,target)=>{assert.equal(source,f.source);assert.equal(path.basename(target),'incoming');assert.equal(await fs.readFile(target,'utf8'),data);assert.equal(await fs.readFile(source,'utf8'),data);targetSeen=target;await restore(report,source,target);});
 const [item]=await f.run();assert.equal(item.workflowStatus,'completed',item.error);assert.ok(targetSeen);assert.equal(targetSeen,path.join(item.workflowRecoveries[0].copyRecovery.root,'incoming'));assert.equal(await present(targetSeen),false);assert.equal(await fs.readFile(f.source,'utf8'),data);
});
test('actual mixed pipeline history persistence failure before fsync or lost acknowledgement keeps original registration layout and prevents replay',linux,async t=>{
 for(const mode of ['before','after'])await t.test(mode,async sub=>{
  const f=await pipelineFixture(sub),stop=async(_,n)=>{if(n===1)throw Error('synthetic mixed history persistence failure');};
  await assert.rejects(f.run(false,mode==='after'?stop:null,mode==='before'?stop:null),/history persistence failure/);
  const item=f.config.history[0];assert.equal(item.workflowStatus,'steps-completed');assert.equal(f.getWorkflowJournal().get(item.workflowRunId).phase,'steps-completed');
  assert.equal(await present(path.join(f.root,'history-1.json')),mode==='after');
  const rows=item.workflowRecoveries,types=item.workflowSteps.map(s=>s.type),w=await require('../../src/main/workflow-mixed-witness').verifyRegisteredMixed(rows,types);
  for(const row of rows){
   const d=row.copyRecovery,reg=await (d.nativeMove?nativeChainRegistration:nativeCopyRegistration)(d.id);assert.equal(reg.phase,d.nativeMove?'source-cleanup-finished':'target-installed');
   assert.deepEqual((await fs.readdir(d.root)).sort(),d.nativeMove?['RECOVERY.json','original']:['RECOVERY.json']);
   if(d.nativeMove)assert.equal(await fs.readFile(d.quarantined,'utf8'),data);
  }
  for(const x of w.live)assert.equal(await fs.readFile(x.file,'utf8'),data);
  const {closeWorkflowJournal,configureWorkflowJournal}=require('../../src/main/workflow-journal');closeWorkflowJournal();configureWorkflowJournal(path.join(f.root,'workflow.sqlite'));f.config.history=[];
  const [again]=await f.run();assert.equal(again.workflowStatus,'blocked');assert.equal(f.getWorkflowJournal().get(item.workflowRunId).phase,'steps-completed');
  for(const x of w.live)assert.equal(await fs.readFile(x.file,'utf8'),data);
  assert.equal((await require('../../src/main/workflow-mixed-witness').verifyRegisteredMixed(rows,types)).live.length,w.live.length);
 });
});
test('mixed preflight with 13 existing reservations admits exactly two more moves, not the two copies',linux,async t=>{
 const f=await pipelineFixture(t),dbPath=path.join(f.folder,'.move-custody-capacity.sqlite');
 for(let i=0;i<13;i++){const source=path.join(f.root,'other-'+i),target=path.join(f.root,'retained-'+i);await fs.writeFile(source,data);await execute({source,target,action:'move'});}
 const db=new (require('node:sqlite').DatabaseSync)(dbPath,{readOnly:true});try{
  const count=()=>db.prepare('SELECT count(*) AS n FROM reservations').get().n;
  const registry=require('../../src/main/recovery-registry'),check=registry.assertNativeChainCapacity;let calls=0;
  t.mock.method(registry,'assertNativeChainCapacity',async(count,bytes)=>{calls++;assert.equal(count,2);assert.equal(bytes,2*(Buffer.byteLength(data)+256*1024*1024));return check(count,bytes);});
  assert.equal(count(),13);const [item]=await f.run();assert.equal(item.workflowStatus,'completed',item.error);assert.equal(count(),15);assert.equal(calls,1);assert.equal(await fs.readFile(f.source,'utf8'),data);
 }finally{db.close();}
});
test('actual completed copy-copy-rename audit distinguishes two payload-free metadata registrations from real independent move custody, never cleans either',linux,async t=>{
 const f=await pipelineFixture(t);f.config.rules[0].workflow=[{id:'copy',type:'copy',directory:f.backup,conflictPolicy:'rename'},{id:'rename',type:'rename',name:'finished_{name}{ext}'}];
 const [item]=await f.run();assert.equal(item.workflowStatus,'completed',item.error);const rows=item.workflowRecoveries,events=async()=>Promise.all(rows.map(r=>fs.readFile(path.join(f.folder,r.copyRecovery.id+'.jsonl')))),before=await events(),audit=require('../../src/main/workflow-mixed-witness').auditCompletedMixedMetadata;
 const evidence=await audit(item);assert.equal(evidence.metadataOnlyCount,2);assert.equal(evidence.custodyRetainedCount,1);assert.equal(evidence.noDelete,true);assert.equal(evidence.completeCleanup,false);assert.equal(evidence.capacityReleased,false);assert.deepEqual(await events(),before);
 for(const e of evidence.entries){assert.equal(await fs.readFile(e.liveObject,'utf8'),data);if(e.kind==='metadata-only-verified')assert.deepEqual(await fs.readdir(e.root),['RECOVERY.json']);else assert.equal(await fs.readFile(e.retainedObject,'utf8'),data);}
 assert.equal(evidence.entries[1].liveObject,item.target);assert.equal(await present(rows[1].target),false);assert.equal((await nativeCopyRegistration(rows[0].copyRecovery.id)).phase,'cleanup-pending');assert.equal((await nativeChainRegistration(rows[2].copyRecovery.id)).phase,'custody-retained');
 const extra=path.join(evidence.entries[0].root,'external-payload');await fs.writeFile(extra,'preserve');await assert.rejects(audit(item),/私有目录或清单变化/);assert.equal(await fs.readFile(extra,'utf8'),'preserve');assert.deepEqual(await events(),before);
});
test('payload-free audit cannot adopt mismatched or incomplete actual workflow history',linux,async t=>{
 const f=await pipelineFixture(t),audit=require('../../src/main/workflow-mixed-witness').auditCompletedMixedMetadata,[item]=await f.run();assert.equal(item.workflowStatus,'completed',item.error);
 const forged=structuredClone(item);forged.workflowSteps[0].output=path.join(f.root,'alternate');await assert.rejects(audit(forged),/持久证据/);
 const pending=structuredClone(item);pending.workflowStatus='steps-completed';await assert.rejects(audit(pending),/未持久完成/);
 await assert.rejects(audit(item,[item.workflowRecoveries[0].copyRecovery.root]),/同步保护/);
 assert.equal(await fs.readFile(item.target,'utf8'),data);for(const r of item.workflowRecoveries)assert.ok(await present(r.copyRecovery.root));
});
