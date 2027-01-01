'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {processPathsNow}=require('../../src/main/pipeline'),{DateNormalizer}=require('../../src/main/dates-service'),{DuplicateIndex}=require('../../src/main/duplicate-index-service');
const {configureRecoveryRegistry,inspectRecoveryTransaction}=require('../../src/main/recovery-registry');
const {configureWorkflowJournal,getWorkflowJournal,closeWorkflowJournal}=require('../../src/main/workflow-journal');
const {validateWorkflow}=require('../../src/main/workflow-schema');
const filesystem=require('../../src/main/filesystem');
async function fixture(t,action='copy',sourceName='source.txt'){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-workflow-')),source=path.join(root,sourceName),destination=path.join(root,'archive'),backup=path.join(root,'backup'),journalFile=path.join(root,'workflow.sqlite');
 await fs.writeFile(source,'workflow content');await fs.mkdir(backup);
 const dates=new DateNormalizer(),index=new DuplicateIndex(path.join(root,'index.sqlite'));
 configureRecoveryRegistry(path.join(root,'recovery'));configureWorkflowJournal(journalFile);
 t.after(async()=>{try{closeWorkflowJournal();require('../../src/main/local-metadata').closeLocalMetadata();await dates.close();}finally{try{await index.close();}finally{await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});}}});
 const rule={id:'chain',name:'chain',enabled:true,kind:'file',sources:[root],destination,grouping:'year',action,conflictPolicy:'rename',workflowVersion:1,workflow:[{id:'copy',type:'copy',directory:backup,conflictPolicy:'rename'},{id:'rename',type:'rename',name:'finished_{name}{ext}'}]};
 const config={rules:[rule],watches:[root],history:[],destination,datePolicy:{enabled:false}};
 const store={config,save:async()=>{}};
 const run=(preview=false,save=async()=>{},notifyWorkflow,desktopWorkflow,reportProgress=()=>{})=>{store.save=save;return processPathsNow({paths:[source],rules:true,preview,configStore:store,dateNormalizer:dates,duplicateIndex:index,reportProgress,currentTask:{id:'workflow',label:'动作链'},broadcast:()=>{},trash:async()=>assert.fail('unexpected recycle'),cloudCheck:async()=>new Set(),notifyWorkflow,desktopWorkflow});};
 return {root,source,destination,backup,journalFile,rule,config,store,run};
}
test('actual preview shows ordered chain without creating workflow SQLite or modifying files/history',async t=>{
 const f=await fixture(t),[p]=await f.run(true,async()=>assert.fail('preview must not save history'));
 assert.equal(p.workflowPlan.preview.length,2);assert.equal(p.workflowPlan.preview[0].type,'copy');assert.equal(p.workflowPlan.preview[1].target,path.join(f.backup,'finished_source.txt'));await assert.rejects(fs.access(f.journalFile));
 assert.deepEqual(await fs.readdir(f.backup),[]);assert.equal(await fs.readFile(f.source,'utf8'),'workflow content');assert.equal(f.config.history.length,0);await assert.rejects(fs.access(f.destination));
});
test('real copy then copy then rename workflow is ordered, durable, leaves original and never repeats same revision',async t=>{
 const f=await fixture(t);let saves=0;
 const [result]=await f.run(false,async()=>{if(++saves===1){assert.equal(getWorkflowJournal().get(f.config.history[0].workflowRunId).phase,'steps-completed');assert.ok(f.config.history[0].workflowRecoveries.length===3);} });
 assert.equal(result.workflowStatus,'completed');assert.equal(result.workflowSteps.length,3);assert.ok(result.workflowSteps.every(s=>s.status==='completed'));assert.equal(result.target,path.join(f.backup,'finished_source.txt'));assert.equal(await fs.readFile(result.target,'utf8'),'workflow content');assert.equal(await fs.readFile(f.source,'utf8'),'workflow content');assert.equal(await fs.readFile(result.workflowSteps[0].output,'utf8'),'workflow content');
 assert.equal(result.undoFingerprint,undefined);assert.match(result.undoUnavailable,/完整链路/);assert.equal(getWorkflowJournal().get(result.workflowRunId).phase,'done');assert.equal(saves,2);
 for(const data of result.workflowRecoveries){const d=data.copyRecovery,report=await inspectRecoveryTransaction(d.id);if(d.nativeMove){assert.equal(report.phase,'custody-retained');assert.equal(await fs.readFile(d.quarantined,'utf8'),'workflow content');}else if(d.sourceRoot){assert.equal(report.phase,'cleanup-pending');assert.equal(await fs.readFile(d.quarantined,'utf8'),'workflow content');assert.ok((await fs.lstat(d.root)).isDirectory());assert.ok((await fs.lstat(path.join(d.root,'RECOVERY.json'))).isFile());}else if(d.copyPublication==='linux-rename-v1'){assert.equal(report.phase,'cleanup-pending');assert.deepEqual(await fs.readdir(d.root),['RECOVERY.json']);}else if(report.phase==='completed'){await assert.rejects(fs.stat(d.root),{code:'ENOENT'});}else{assert.equal(report.phase,'cleanup-pending');assert.equal(data.target,result.workflowSteps[2].input);await assert.rejects(fs.stat(data.target),{code:'ENOENT'});assert.deepEqual((await fs.readdir(d.root)).sort(),['RECOVERY.json','incoming'].sort());assert.equal(await fs.readFile(path.join(d.root,'incoming'),'utf8'),'workflow content');assert.equal(report.journal.status,'mapping-matches');assert.equal((await fs.lstat(path.join(d.root,'incoming'),{bigint:true})).ino.toString(),d.stagedProof.inoExact);}}
 const oldCount=f.config.history.length;const [again]=await f.run();assert.equal(again.workflowStatus,'already-done');assert.equal(f.config.history.length,oldCount);const retained=[];for(const r of result.workflowRecoveries)for(const p of [r.copyRecovery.root,r.copyRecovery.sourceRoot].filter(p=>p&&path.dirname(p)===f.backup)){const report=await inspectRecoveryTransaction(r.copyRecovery.id);if(report.phase==='completed'){await assert.rejects(fs.stat(p),{code:'ENOENT'});continue;}assert.ok((await fs.lstat(p)).isDirectory());retained.push(path.basename(p));}assert.deepEqual((await fs.readdir(f.backup)).sort(),['finished_source.txt',...new Set(retained)].sort());
});
test('script failing after primary cannot automatically rerun or execute the remaining copy, even after journal restart',async t=>{
 const f=await fixture(t),counter=path.join(f.root,'counter.txt'),script=path.join(f.root,'fail.cjs');
 await fs.writeFile(script,`require('node:fs').appendFileSync(${JSON.stringify(counter)},'run\\n');process.exitCode=1;`);
 f.rule.workflow=[{id:'script',type:'script',script},{id:'later',type:'copy',directory:f.backup,conflictPolicy:'rename'}];
 const [first]=await f.run();assert.equal(first.workflowStatus,'partial');assert.equal(first.workflowSteps[0].status,'completed');assert.equal(first.workflowSteps[1].status,'failed');assert.equal(first.workflowSteps[2].status,'not-run');assert.equal(await fs.readFile(counter,'utf8'),'run\n');assert.deepEqual(await fs.readdir(f.backup),[]);
 closeWorkflowJournal();configureWorkflowJournal(f.journalFile);const [second]=await f.run();assert.equal(second.workflowStatus,'blocked');assert.equal(await fs.readFile(counter,'utf8'),'run\n');assert.equal(getWorkflowJournal().get(first.workflowRunId).phase,'failed');
});
test('workflow history write failure blocks restart replay and preserves real outputs and registered stages',async t=>{
 const f=await fixture(t);await assert.rejects(f.run(false,async()=>{throw Error('synthetic workflow history save failed');}),/synthetic workflow history save failed/);
 const row=f.config.history[0];assert.equal(getWorkflowJournal().get(row.workflowRunId).phase,'steps-completed');assert.equal(await fs.readFile(path.join(f.backup,'finished_source.txt'),'utf8'),'workflow content');
 for(const data of row.workflowRecoveries){assert.notEqual((await inspectRecoveryTransaction(data.copyRecovery.id)).phase,'completed');}
 closeWorkflowJournal();configureWorkflowJournal(f.journalFile);const [again]=await f.run();assert.equal(again.workflowStatus,'blocked');const retained=row.workflowRecoveries.flatMap(r=>[r.copyRecovery.root,r.copyRecovery.sourceRoot].filter(p=>p&&path.dirname(p)===f.backup).map(p=>path.basename(p)));assert.deepEqual((await fs.readdir(f.backup)).sort(),['finished_source.txt',...retained].sort());
 for(const r of row.workflowRecoveries){const d=r.copyRecovery;assert.ok((await fs.stat(d.root)).isDirectory());assert.ok((await fs.stat(path.join(d.root,'RECOVERY.json'))).isFile());if(d.quarantined)assert.equal(await fs.readFile(d.quarantined,'utf8'),'workflow content');}assert.equal(await fs.readFile(f.source,'utf8'),'workflow content');
});
test('preflight prevents primary movement if a secondary path is a protected sync directory',async t=>{
 const f=await fixture(t,'move');f.config.syncProtectedRoots=[f.backup];
 const [r]=await f.run();assert.match(r.skipped,/同步保护/);assert.equal(await fs.readFile(f.source,'utf8'),'workflow content');await assert.rejects(fs.access(f.destination));await assert.rejects(fs.access(f.journalFile));
});
test('workflow secondary name is contested after primary, preserve competing file and stop later notification',async t=>{
 const f=await fixture(t,'move');f.rule.workflow=[{id:'backup',type:'copy',directory:f.backup,conflictPolicy:'rename'},{id:'notify',type:'notify',message:'done'}];
 const link=filesystem.link,competitor=path.join(f.backup,'source.txt');let notifications=0;
 t.mock.method(filesystem,'link',async(from,to)=>{if(to===competitor)await fs.writeFile(to,'competitor',{flag:'wx'});return link(from,to);});
 const [r]=await f.run(false,async()=>{},async()=>{notifications++;});assert.equal(r.workflowStatus,'partial');assert.equal(notifications,0);assert.equal(await fs.readFile(competitor,'utf8'),'competitor');assert.equal(await fs.readFile(r.workflowSteps[0].output,'utf8'),'workflow content');assert.equal(r.workflowSteps[2].status,'not-run');
});
test('explicit workflow rejects mixed legacy scripts, trash primary, untrusted paths and unknown actions',()=>{
 const steps=[{id:'one',type:'rename',name:'new_{name}{ext}'}];
 assert.throws(()=>validateWorkflow({action:'trash',workflowVersion:1,workflow:steps}),/主动作/);
 assert.throws(()=>validateWorkflow({action:'copy',script:'old.js',workflowVersion:1,workflow:steps}),/避免重复/);
 assert.throws(()=>validateWorkflow({action:'copy',workflowVersion:1,workflow:[{id:'one',type:'copy',directory:'relative',conflictPolicy:'rename'}]}),/绝对路径/);
 assert.throws(()=>validateWorkflow({action:'copy',workflowVersion:1,workflow:[{id:'one',type:'unknown'}]}),/未知/);
 assert.equal(validateWorkflow({action:'copy',script:'old.js'}),null);
});

test('manual termination does not replay the same failed revision but permits an actually modified revision later',async t=>{
 const f=await fixture(t),script=path.join(f.root,'once.cjs'),counter=path.join(f.root,'counter.txt');
 await fs.writeFile(script,`require('node:fs').appendFileSync(${JSON.stringify(counter)},'attempt\\n');process.exitCode=1;`);
 f.rule.workflow=[{id:'fail',type:'script',script}];
 const [first]=await f.run();assert.equal(first.workflowStatus,'partial');const j=getWorkflowJournal();j.abandon(first.workflowRunId);
 const [same]=await f.run();assert.equal(same.workflowStatus,'blocked');assert.equal(await fs.readFile(counter,'utf8'),'attempt\n');
 await fs.writeFile(f.source,'different revision');const [modified]=await f.run();assert.equal(modified.workflowStatus,'partial');assert.notEqual(modified.workflowRunId,first.workflowRunId);assert.equal(await fs.readFile(counter,'utf8'),'attempt\nattempt\n');
});

test('journal recovery listing finds interrupted work even when ordinary history is absent, and closes without deleting files',async t=>{
 const f=await fixture(t);
 await assert.rejects(f.run(false,async()=>{throw Error('synthetic history missing');}),/synthetic history missing/);
 const id=f.config.history[0].workflowRunId;f.config.history=[];
 closeWorkflowJournal();configureWorkflowJournal(f.journalFile);
 const {listWorkflowRuns}=require('../../src/main/workflow-journal');
 const active=listWorkflowRuns({limit:1});assert.equal(active.total,1);assert.equal(active.rows[0].id,id);assert.equal(active.rows[0].phase,'steps-completed');assert.equal(active.rows[0].evidence.length,3);
 getWorkflowJournal().abandon(id);assert.equal(listWorkflowRuns({}).total,0);assert.equal(listWorkflowRuns({includeCompleted:true}).rows[0].phase,'abandoned');
 assert.equal(await fs.readFile(path.join(f.backup,'finished_source.txt'),'utf8'),'workflow content');
});

test('actual copy to ZIP then secure extract workflow preserves the original, ZIP and extracted bytes; registered stages remain after history',async t=>{
 const f=await fixture(t),unpacked=path.join(f.root,'unpacked');await fs.mkdir(unpacked);f.rule.workflow=[{id:'zip',type:'zip',directory:f.backup,conflictPolicy:'skip'},{id:'unzip',type:'unzip',directory:unpacked,conflictPolicy:'skip'}];
 const [preview]=await f.run(true);assert.equal(preview.workflowPlan.preview[0].target,path.join(f.backup,'source.txt.zip'));assert.ok(preview.workflowPlan.preview[1].target.endsWith('source.txt-解压'));assert.deepEqual(await fs.readdir(f.backup),[]);
 const [result]=await f.run();assert.equal(result.workflowStatus,'completed',JSON.stringify({error:result.error,steps:result.workflowSteps}));assert.equal(result.workflowSteps.length,3);const zip=result.workflowSteps[1].output,extraction=result.workflowSteps[2].output;
 assert.equal(await fs.readFile(path.join(extraction,'source.txt'),'utf8'),'workflow content');assert.equal(await fs.readFile(f.source,'utf8'),'workflow content');assert.equal(await fs.readFile(result.workflowSteps[0].output,'utf8'),'workflow content');assert.equal(require('../../src/main/secure-zip').inspectZip(await fs.readFile(zip)).entries.length,1);
 assert.equal(result.workflowStages.length,2);assert.equal(result.workflowStageRetention.length,2);
 for(const stage of result.workflowStages){const evidence=await require('../../src/main/workflow-stage-audit').auditStage(result,stage);assert.equal(evidence.state,'retained');assert.ok(await fs.stat(evidence.payload));}
 assert.equal((await f.run())[0].workflowStatus,'already-done');
});
test('malicious ZIP workflow stops at extraction, never publishes external path or later action, retains real source and private evidence',async t=>{
 const f=await fixture(t,'copy','unsafe.zip'),zip=new(require('jszip'))();zip.file('../outside.txt','unsafe');await fs.writeFile(f.source,await zip.generateAsync({type:'nodebuffer'}));f.rule.workflow=[{id:'unzip',type:'unzip',directory:f.backup,conflictPolicy:'skip'},{id:'later',type:'notify',message:'not allowed after failure'}];let notified=0;
 const [r]=await f.run(false,async()=>{},async()=>{notified++;});assert.equal(r.workflowStatus,'partial');assert.equal(r.workflowSteps[1].status,'failed');assert.equal(r.workflowSteps[2].status,'not-run');assert.equal(notified,0);assert.ok(r.workflowSteps[1].stagingPath);assert.equal((await fs.lstat(r.workflowSteps[1].stagingPath)).isDirectory(),true);
 assert.equal(getWorkflowJournal().get(r.workflowRunId).phase,'failed');await fs.access(f.source);await assert.rejects(fs.access(path.join(f.root,'outside.txt')));await assert.rejects(fs.access(path.join(f.backup,'unsafe-解压')));
 const again=await f.run(false,async()=>{},async()=>{notified++;});assert.equal(again[0].workflowStatus,'blocked');assert.equal(notified,0);
});

test('actual local metadata action chain preserves original bytes and local attributes across database reopen',async t=>{
 const f=await fixture(t),metadata=require('../../src/main/local-metadata'),db=path.join(f.root,'local-meta.sqlite');metadata.configureLocalMetadata(db);
 f.rule.workflow=[{id:'tag',type:'localMetadata',mode:'addTags',tags:['归档','待审']},{id:'color',type:'localMetadata',mode:'setColor',color:'green'},{id:'comment',type:'localMetadata',mode:'setComment',comment:'本地备注'},{id:'remove',type:'localMetadata',mode:'removeTags',tags:['待审']}];
 const [preview]=await f.run(true);assert.equal(preview.workflowPlan.preview.length,4);await assert.rejects(fs.access(db));
 const [r]=await f.run();assert.equal(r.workflowStatus,'completed',JSON.stringify(r.workflowSteps));assert.equal(r.workflowSteps.length,5);
 assert.equal(r.workflowSteps[3].localMetadata.after.commentLength,4);assert.equal(JSON.stringify(r.workflowSteps).includes('本地备注'),false);
 metadata.closeLocalMetadata();metadata.configureLocalMetadata(db);
 assert.deepEqual(await metadata.readLocalMetadata(r.target,await filesystem.lstat(r.target)),{tags:['归档'],color:'green',comment:'本地备注'});
 assert.deepEqual(await metadata.readLocalMetadata(f.source,await filesystem.lstat(f.source)),{tags:[],color:'none',comment:''});
 assert.equal(await fs.readFile(r.target,'utf8'),'workflow content');assert.equal(await fs.readFile(f.source,'utf8'),'workflow content');
});

test('explicit desktop workflow previews without effects, submits only actual verified output and never repeats',async t=>{
 const f=await fixture(t,'copy','example.pdf');await fs.writeFile(f.source,'%PDF-1.4\nsynthetic');
 f.rule.workflow=[{id:'reveal',type:'reveal',confirmExternal:true},{id:'open',type:'openDefault',confirmExternal:true}];const calls=[];
 const desktop=async(type,file)=>{calls.push([type,file]);assert.equal(await fs.readFile(file,'utf8'),'%PDF-1.4\nsynthetic');};
 const [preview]=await f.run(true,async()=>assert.fail('preview persists'),undefined,desktop);assert.equal(preview.workflowPlan.preview.length,2);assert.equal(calls.length,0);
 const [r]=await f.run(false,async()=>{},undefined,desktop);assert.equal(r.workflowStatus,'completed');assert.deepEqual(calls,[['reveal',r.target],['openDefault',r.target]]);assert.equal(r.workflowSteps[2].applicationOpened,'unverified');assert.equal((await f.run(false,async()=>{},undefined,desktop))[0].workflowStatus,'already-done');assert.equal(calls.length,2);
});
test('desktop action rejects executable extension before primary and mismatched real content before shell invocation',async t=>{
 const f=await fixture(t,'copy','payload.exe');f.rule.workflow=[{id:'open',type:'openDefault',confirmExternal:true}];let calls=0;const desktop=async()=>{calls++;};
 const [blocked]=await f.run(false,async()=>{},undefined,desktop);assert.match(blocked.skipped,/只支持/);await assert.rejects(fs.access(f.destination));assert.equal(calls,0);
 assert.throws(()=>validateWorkflow({action:'copy',workflowVersion:1,workflow:[{id:'open',type:'openDefault'}]}),/明确启用/);
});
test('desktop action stops after real content mismatch and keeps output and original without invoking shell',async t=>{
 const f=await fixture(t,'copy','fake.pdf');f.rule.workflow=[{id:'open',type:'openDefault',confirmExternal:true},{id:'notify',type:'notify',message:'later'}];let calls=0;const [r]=await f.run(false,async()=>{},async()=>{calls++;},async()=>{calls++;});assert.equal(r.workflowStatus,'partial');assert.equal(calls,0);assert.match(r.error,/类型与扩展名不一致/);assert.equal(await fs.readFile(f.source,'utf8'),'workflow content');assert.equal(await fs.readFile(r.target,'utf8'),'workflow content');
});

test('shortcut schema requires last step and a safe explicit destination, preview on non-Windows refuses before primary',async t=>{
 const f=await fixture(t),step={id:'link',type:'shortcut',directory:f.backup,conflictPolicy:'rename'};f.rule.workflow=[step];
 assert.throws(()=>validateWorkflow({...f.rule,workflow:[step,{id:'n',type:'notify',message:'after'}]}),/最后一个/);
 const {resolveStep}=require('../../src/main/workflow-schema');assert.equal(resolveStep(step,path.join(f.root,'hello.txt'),false),path.join(f.backup,'hello.txt.lnk'));
 if(process.platform!=='win32'){const [blocked]=await f.run(false,async()=>{},undefined,async()=>assert.fail('unsupported desktop'));assert.match(blocked.skipped,/仅在实际Windows/);await assert.rejects(fs.access(f.destination));}
});
test('native shortcut metadata tolerance never permits changed bytes or replaced target identity',async t=>{
 const f=await fixture(t),{verifyShortcutTarget}=require('../../src/main/workflow-runner'),stat=await filesystem.lstat(f.source),proof=await filesystem.fingerprint(f.source);
 await fs.chmod(f.source,0o400);await verifyShortcutTarget(f.source,stat,proof);await fs.chmod(f.source,0o600);
 await fs.writeFile(f.source,'altered bytes');await assert.rejects(verifyShortcutTarget(f.source,stat,proof),{code:'FILE_CHANGED'});
 await fs.rename(f.source,f.source+'.old');await fs.writeFile(f.source,'workflow content');await assert.rejects(verifyShortcutTarget(f.source,stat,proof),{code:'FILE_CHANGED'});
});
test('wait is durable before timer, completes without blocking event loop and does not replay same revision',async t=>{
 const f=await fixture(t);f.rule.workflow=[{id:'wait',type:'wait',seconds:3},{id:'copy',type:'copy',directory:f.backup,conflictPolicy:'rename'}];
 const start=Date.now(),running=f.run();let evidence;
 for(let i=0;i<750;i++){const current=getWorkflowJournal().list().rows.find(r=>r.evidence.some(e=>e.type==='wait'&&e.waitingUntil&&e.status==='running'));if(current){evidence=current.evidence.find(e=>e.type==='wait'&&e.waitingUntil&&e.status==='running');break;}await new Promise(r=>setTimeout(r,20));}
 assert.ok(evidence?.waitingUntil);assert.equal(evidence.status,'running');const [done]=await running;
 assert.ok(Date.now()-start>=3000);assert.equal(done.workflowStatus,'completed');assert.equal(done.workflowSteps[1].waitCompleted,true);assert.equal(await fs.readFile(done.target,'utf8'),'workflow content');assert.equal((await f.run())[0].workflowStatus,'already-done');
});
test('cancel an active deliberate wait immediately and retain verified primary and stopped later steps',async t=>{
 const f=await fixture(t);f.rule.workflow=[{id:'wait',type:'wait',seconds:30},{id:'copy',type:'copy',directory:f.backup,conflictPolicy:'rename'}];
 let row,cancelled=false;
 const [done]=await f.run(false,undefined,undefined,undefined,(_message,progress)=>{
  if(progress.phase!=='workflow-wait'||row)return;
  row=getWorkflowJournal().get(progress.workflowWaitId);
  assert.ok(row?.evidence.some(e=>e.type==='wait'&&e.waitingUntil&&e.status==='running'));
  cancelled=require('../../src/main/workflow-wait').cancelWait(row.id);
 });
 assert.ok(row);assert.equal(cancelled,true);assert.equal(done.workflowStatus,'partial');assert.equal(done.workflowSteps[1].status,'failed');assert.equal(done.workflowSteps[2].status,'not-run');assert.equal(await fs.readFile(done.workflowSteps[0].output,'utf8'),'workflow content');assert.deepEqual(await fs.readdir(f.backup),[]);assert.equal(require('../../src/main/workflow-wait').cancelWait(row.id),false);
 assert.throws(()=>validateWorkflow({...f.rule,workflow:[{id:'wait',type:'wait',seconds:301}]}),/1至300/);
});

test('dynamic local metadata resolves original filename and typed captures before actual copy, previews without writing, and survives reopen',async t=>{
 const f=await fixture(t,'copy','Report_007_20260302.txt'),metadata=require('../../src/main/local-metadata'),db=path.join(f.root,'local-meta.sqlite');metadata.configureLocalMetadata(db);
 f.rule.captureVersion=1;f.rule.capturePattern='^(?<kind>Report)_(?<n>[0-9]+)_(?<date>[0-9]{8})[.]txt$';f.rule.captureDefinitions=[{name:'kind',type:'text'},{name:'n',type:'integer'},{name:'date',type:'date'}];
 f.rule.workflow=[{id:'tag',type:'localMetadata',mode:'addTags',template:true,tags:['{capture.kind:lower}','组{capture.n:pad4}','{capture.date:yyyy-MM}']},{id:'comment',type:'localMetadata',mode:'setComment',template:true,comment:'原始: {name}{ext} | {rule}'}];
 const [p]=await f.run(true);assert.deepEqual(p.workflowPlan.preview[0].metadataPreview.tags,['report','组0007','2026-03']);await assert.rejects(fs.access(db));await assert.rejects(fs.access(f.destination));
 const [r]=await f.run();assert.equal(r.workflowStatus,'completed',JSON.stringify(r.workflowSteps));metadata.closeLocalMetadata();metadata.configureLocalMetadata(db);
 assert.deepEqual(await metadata.readLocalMetadata(r.target),{tags:['report','组0007','2026-03'],color:'none',comment:'原始: Report_007_20260302.txt | chain'});assert.deepEqual(await metadata.readLocalMetadata(f.source),{tags:[],color:'none',comment:''});assert.equal(await fs.readFile(r.target,'utf8'),'workflow content');
});
test('dynamic local metadata rejects unknown, unavailable and overflowing variables before primary; old literal braces unchanged',async t=>{
 const f=await fixture(t),metadata=require('../../src/main/local-metadata'),db=path.join(f.root,'local-meta.sqlite');metadata.configureLocalMetadata(db);
 assert.throws(()=>validateWorkflow({...f.rule,workflow:[{id:'bad',type:'localMetadata',mode:'addTags',template:true,tags:['{unknown}']}]}),/未知动态变量/);
 assert.throws(()=>require('../../src/main/capture-variables').captureConfig({...f.rule,workflow:[{id:'bad',type:'localMetadata',mode:'addTags',template:true,tags:['{capture.x}']}]}),/显式启用/);
 assert.throws(()=>metadata.expandMetadataAction({mode:'addTags',template:true,tags:['{name}']},{name:'x'.repeat(81)}),/标签需/);
 f.rule.workflow=[{id:'tag',type:'localMetadata',mode:'addTags',template:true,tags:['{keyword}']}];const [r]=await f.run();assert.match(r.error||r.skipped,/动态变量无值/);await assert.rejects(fs.access(f.destination));await assert.rejects(fs.access(db));
 f.rule.workflow=[{id:'literal',type:'localMetadata',mode:'addTags',tags:['{unknown}']}];const [ok]=await f.run();assert.equal(ok.workflowStatus,'completed',JSON.stringify(ok.workflowSteps));assert.deepEqual((await metadata.readLocalMetadata(ok.target)).tags,['{unknown}']);
});

test('explicit resume after journal restart preserves completed effects and original deadline',async t=>{
 const f=await fixture(t);f.rule.workflow=[{id:'wait',type:'wait',seconds:4},{id:'copy',type:'copy',directory:f.backup,conflictPolicy:'rename'}];
 const pending=f.run();let j;for(let i=0;i<1500;i++){j=getWorkflowJournal().list().rows.find(r=>r.evidence.some(e=>e.type==='wait'&&e.waitingUntil));if(j)break;await new Promise(r=>setTimeout(r,20));}
 assert.ok(j);assert.equal(require('../../src/main/workflow-wait').cancelWait(j.id),true);const [partial]=await pending;assert.equal(partial.workflowSteps[1].resumeEligible,true);
 const original=partial.workflowSteps[0].output,deadline=partial.workflowSteps[1].waitingUntil;
 closeWorkflowJournal();configureWorkflowJournal(f.journalFile);
 const runner=require('../../src/main/workflow-runner');
 await assert.rejects(runner.runWorkflow(partial,{resume:true,stillAllowed:()=>false}),{code:'WORKFLOW_POLICY_CHANGED'});
 assert.equal(getWorkflowJournal().get(j.id).phase,'failed');assert.deepEqual(await fs.readdir(f.backup),[]);
 const result=await runner.runWorkflow(partial,{resume:true,executePrimary:()=>assert.fail('must not replay primary')});
 assert.equal(result.workflowStatus,'steps-completed',JSON.stringify(result.workflowSteps));assert.equal(result.workflowSteps[1].waitingUntil,deadline);assert.equal(result.workflowSteps[1].resumeAttempts.length,1);assert.equal(result.workflowSteps[0].output,original);
 assert.equal(await fs.readFile(original,'utf8'),'workflow content');assert.equal(await fs.readFile(result.target,'utf8'),'workflow content');await runner.finalizeWorkflow(result,()=>assert.fail('unexpected trash'));assert.equal(result.workflowStatus,'completed');assert.equal(getWorkflowJournal().get(j.id).phase,'done');assert.deepEqual(await fs.readdir(f.backup),['source.txt']);
 await assert.rejects(runner.runWorkflow(partial,{resume:true}),/禁止恢复/);
});
test('explicit resume refuses changed active file and ambiguous running journal',async t=>{
 const f=await fixture(t);f.rule.workflow=[{id:'wait',type:'wait',seconds:30},{id:'copy',type:'copy',directory:f.backup,conflictPolicy:'rename'}];
 const pending=f.run();let j;for(let i=0;i<1500;i++){j=getWorkflowJournal().list().rows.find(r=>r.evidence.some(e=>e.type==='wait'&&e.waitingUntil));if(j)break;await new Promise(r=>setTimeout(r,20));}
 assert.ok(j);require('../../src/main/workflow-wait').cancelWait(j.id);const [partial]=await pending;
 const runner=require('../../src/main/workflow-runner');await fs.writeFile(partial.target,'changed');
 await assert.rejects(runner.runWorkflow(partial,{resume:true}),{code:'FILE_CHANGED'});assert.deepEqual(await fs.readdir(f.backup),[]);
 getWorkflowJournal().resumeWait(j.id,1,partial.workflowSteps);
 await assert.rejects(runner.runWorkflow(partial,{resume:true}),/禁止恢复/);assert.deepEqual(await fs.readdir(f.backup),[]);
});

test('resume after a previously completed notification does not call it again',async t=>{
 const f=await fixture(t);f.rule.workflow=[{id:'notify',type:'notify',message:'once'},{id:'wait',type:'wait',seconds:4},{id:'copy',type:'copy',directory:f.backup,conflictPolicy:'rename'}];let calls=0;
 const pending=f.run(false,async()=>{},async()=>{calls++;});let j;
 for(let i=0;i<1500;i++){j=getWorkflowJournal().list().rows.find(r=>r.evidence.some(e=>e.type==='wait'&&e.waitingUntil));if(j)break;await new Promise(r=>setTimeout(r,20));}
 assert.ok(j);require('../../src/main/workflow-wait').cancelWait(j.id);const [partial]=await pending;assert.equal(calls,1);assert.equal(partial.workflowSteps[1].externalEffects,true);
 const runner=require('../../src/main/workflow-runner'),result=await runner.runWorkflow(partial,{resume:true,notifyWorkflow:async()=>{calls++;}});
 assert.equal(result.workflowStatus,'steps-completed',JSON.stringify(result.workflowSteps));assert.equal(calls,1);await runner.finalizeWorkflow(result,()=>assert.fail('unexpected trash'));assert.equal(result.workflowStatus,'completed');
});

test('explicit JavaScript workflow preflight never executes; actual ESM runs once and records checksum not stdout',async t=>{
 const f=await fixture(t),script=path.join(f.root,'script.mjs'),marker=path.join(f.root,'ran.txt');
 await fs.writeFile(script,'import {appendFileSync} from "node:fs"; appendFileSync('+JSON.stringify(marker)+',"one"); console.log("private output");');
 f.rule.workflow=[{id:'js',type:'javascript',script,confirmExternal:true},{id:'copy',type:'copy',directory:f.backup,conflictPolicy:'rename'}];
 const [p]=await f.run(true);assert.match(p.workflowPlan.preview[0].scriptPreview.sha256,/^[a-f0-9]{64}$/);await assert.rejects(fs.access(marker));
 const [r]=await f.run();assert.equal(r.workflowStatus,'completed',JSON.stringify(r.workflowSteps));assert.equal(await fs.readFile(marker,'utf8'),'one');assert.equal(r.workflowSteps[1].javascriptEvidence.sha256,p.workflowPlan.preview[0].scriptPreview.sha256);assert.ok(!JSON.stringify(r.workflowSteps).includes('private output'));assert.equal(await fs.readFile(r.target,'utf8'),'workflow content');
 assert.equal((await f.run())[0].workflowStatus,'already-done');assert.equal(await fs.readFile(marker,'utf8'),'one');
});
test('changed preflight JavaScript after explicit wait fails without executing external code',async t=>{
 const f=await fixture(t),script=path.join(f.root,'script.cjs'),marker=path.join(f.root,'ran.txt');
 await fs.writeFile(script,'require("node:fs").writeFileSync('+JSON.stringify(marker)+',"original")');
 f.rule.workflow=[{id:'wait',type:'wait',seconds:4},{id:'js',type:'javascript',script,confirmExternal:true}];
 const pending=f.run();let row;for(let i=0;i<1500;i++){row=getWorkflowJournal().list().rows.find(r=>r.evidence.some(e=>e.type==='wait'&&e.waitingUntil));if(row)break;await new Promise(r=>setTimeout(r,20));}
 assert.ok(row);await fs.writeFile(script,'require("node:fs").writeFileSync('+JSON.stringify(marker)+',"changed")');
 const [r]=await pending;assert.equal(r.workflowStatus,'partial');assert.match(r.error,/脚本在预检后被修改/);await assert.rejects(fs.access(marker));assert.equal(await fs.readFile(r.target,'utf8'),'workflow content');
});
test('cancelled wait cannot resume when the planned JavaScript has changed',async t=>{
 const f=await fixture(t),script=path.join(f.root,'later.cjs'),marker=path.join(f.root,'ran.txt');
 await fs.writeFile(script,'require("node:fs").writeFileSync('+JSON.stringify(marker)+',"first")');
 f.rule.workflow=[{id:'wait',type:'wait',seconds:30},{id:'js',type:'javascript',script,confirmExternal:true}];
 const pending=f.run();let row;for(let i=0;i<1500;i++){row=getWorkflowJournal().list().rows.find(r=>r.evidence.some(e=>e.type==='wait'&&e.waitingUntil));if(row)break;await new Promise(r=>setTimeout(r,20));}
 assert.ok(row);require('../../src/main/workflow-wait').cancelWait(row.id);const [partial]=await pending;
 await fs.writeFile(script,'require("node:fs").writeFileSync('+JSON.stringify(marker)+',"second")');
 await assert.rejects(require('../../src/main/workflow-runner').runWorkflow(partial,{resume:true}),/等待期间JavaScript脚本发生变化/);assert.equal(getWorkflowJournal().get(row.id).phase,'failed');await assert.rejects(fs.access(marker));
});

test('actual local media library workflow verifies photo bytes and retains independent source, primary archive and library copy',async t=>{
 const f=await fixture(t,'copy','picture.png'),bytes=require('../fixtures/synthetic-media.cjs')['solid.png'];await fs.writeFile(f.source,bytes);
 f.rule.workflow=[{id:'library',type:'mediaLibrary',libraryType:'photo',directory:f.backup,conflictPolicy:'rename',confirmLibrary:true}];
 const [preview]=await f.run(true);assert.equal(preview.workflowPlan.preview[0].mediaPreview.format,'png');assert.deepEqual(await fs.readdir(f.backup),[]);await assert.rejects(fs.access(f.destination));
 const [done]=await f.run();assert.equal(done.workflowStatus,'completed',JSON.stringify(done.workflowSteps));assert.equal(done.workflowSteps[1].mediaLibraryEvidence.localCopyVerified,true);assert.equal(done.workflowSteps[1].mediaLibraryEvidence.applicationIndex,'unverified');
 for(const file of [f.source,done.workflowSteps[0].output,done.target])assert.deepEqual(await fs.readFile(file),bytes);
 assert.equal((await f.run())[0].workflowStatus,'already-done');assert.deepEqual(await fs.readdir(f.backup),['picture.png']);
});
test('media preflight blocks an audio file renamed video and a competing local library path before primary writes',async t=>{
 const f=await fixture(t,'copy','video.mp4'),media=require('../fixtures/synthetic-media.cjs');await fs.writeFile(f.source,media['silence.m4a']);
 f.rule.workflow=[{id:'library',type:'mediaLibrary',libraryType:'video',directory:f.backup,conflictPolicy:'skip',confirmLibrary:true}];
 const [bad]=await f.run();assert.match(bad.skipped,/媒体扩展名与可核验/);await assert.rejects(fs.access(f.destination));
 await fs.writeFile(f.source,media['solid.mp4']);const rival=path.join(f.backup,'video.mp4');await fs.writeFile(rival,'existing unrelated');
 const [conflict]=await f.run();assert.match(conflict.skipped,/目标已存在/);await assert.rejects(fs.access(f.destination));assert.equal(await fs.readFile(rival,'utf8'),'existing unrelated');
});

test('actual Linux XDG file link action is a verified local URL, has no command and preserves original and archived file',{skip:process.platform!=='linux'},async t=>{
 const f=await fixture(t);f.rule.workflow=[{id:'xdg-link',type:'linuxLink',directory:f.backup,conflictPolicy:'rename'}];
 const preview=await f.run(true);assert.equal(preview[0].workflowPlan.preview[0].type,'linuxLink');assert.deepEqual(await fs.readdir(f.backup),[]);
 const [result]=await f.run(false);assert.equal(result.workflowStatus,'completed');assert.match(result.target,/\.desktop$/);assert.equal(result.workflowSteps[1].shortcutEvidence.format,'xdg-file-link');
 const content=await fs.readFile(result.target,'utf8'),previous=result.workflowSteps[0].output;assert.ok(content.includes('Type=Link'));assert.ok(content.includes('URL=file:'));assert.ok(!content.includes('Exec='));
 assert.equal(content,require('../../src/main/platform-link').desktopLink(previous));await assert.rejects(require('../../src/main/platform-link').verify('linuxLink',f.source,result.target),/不一致/);assert.equal(await fs.readFile(previous,'utf8'),'workflow content');assert.equal(await fs.readFile(f.source,'utf8'),'workflow content');
 const check=require('../../src/main/workflow-runner').verifiedRetainedAliasArtifact,last=result.workflowSteps.at(-1),outcomes=[];
 for(const record of result.workflowRecoveries){const state=await inspectRecoveryTransaction(record.copyRecovery.id);outcomes.push({record,result:{complete:state.phase==='completed'}});}
 assert.equal(await check(result,last,outcomes),true);
 const data=result.workflowRecoveries.at(-1).copyRecovery,unknown=path.join(data.root,'unexpected.txt');await fs.writeFile(unknown,'keep unknown');
 await assert.rejects(check(result,last,outcomes),/身份或清单变化/);assert.equal(await fs.readFile(unknown,'utf8'),'keep unknown');assert.equal(await fs.readFile(result.target,'utf8'),content);
});
test('actual macOS Finder alias action generates a native bookmark that resolves to the verified archived file',{skip:process.platform!=='darwin'},async t=>{
 const f=await fixture(t);f.rule.workflow=[{id:'finder-alias',type:'macAlias',directory:f.backup,conflictPolicy:'rename'}];
 const [preview]=await f.run(true);assert.equal(preview.workflowPlan.preview[0].type,'macAlias');assert.deepEqual(await fs.readdir(f.backup),[]);
 const [result]=await f.run(false);assert.equal(result.workflowStatus,'completed',JSON.stringify(result.workflowSteps));assert.match(result.target,/\.alias$/);assert.equal(result.workflowSteps[1].shortcutEvidence.format,'finder-alias');assert.equal(result.workflowSteps[1].shortcutEvidence.postCleanupVerified,true);
 const previous=result.workflowSteps[0].output;assert.equal((await require('../../src/main/platform-link').verify('macAlias',previous,result.target)).nativeVerified,true);await assert.rejects(require('../../src/main/platform-link').verify('macAlias',f.source,result.target));
 assert.equal(await fs.readFile(previous,'utf8'),'workflow content');assert.equal(await fs.readFile(f.source,'utf8'),'workflow content');
});

test('Linux real explicitly selected application is previewed without effects and independently receives the archived bytes once', {skip:process.platform!=='linux'}, async t=>{
 const f=await fixture(t,'copy','example.png'),bytes=require('../fixtures/synthetic-media.cjs')['solid.png'];await fs.writeFile(f.source,bytes);
 const {createReceiptApp,waitForReceipt}=require('../fixtures/native-open-receipt.cjs'),native=await createReceiptApp(f.root);
 const {snapshotApplication}=require('../../src/main/open-application'),proof=await snapshotApplication(native.application);
 f.rule.workflow=[{id:'specific',type:'openWith',application:proof.application,confirmExternal:true}];
 const [p]=await f.run(true,async()=>assert.fail('preview persists'));assert.equal(p.workflowPlan.preview[0].applicationPreview.application.sha256,proof.application.sha256);await assert.rejects(fs.access(f.destination));await assert.rejects(fs.access(native.receipt));
 const [r]=await f.run();assert.equal(r.workflowStatus,'completed');assert.equal(r.workflowSteps[1].desktopRequest,'submitted');assert.equal(r.workflowSteps[1].applicationOpened,'unverified');await waitForReceipt(native,r.target,bytes);assert.deepEqual(await fs.readFile(r.target),bytes);assert.deepEqual(await fs.readFile(f.source),bytes);
 assert.equal((await f.run())[0].workflowStatus,'already-done');
});

test('AppleScript workflow refuses the wrong platform before primary; native macOS submits exact script only once and records no raw output',async t=>{
 const f=await fixture(t),A=require('../../src/main/apple-script-action'),script=path.join(f.root,'verify.applescript');
 await fs.writeFile(script,'on run argv\nif (count of argv) is not 2 then error "invalid"\nreturn "verified"\nend run\n');const snap=await A.snapshotScript(script);
 f.rule.workflow=[{id:'apple',type:'appleScript',appleScript:{path:script,sha256:snap.proof.sha256},confirmExternal:true}];
 if(process.platform!=='darwin'){const [blocked]=await f.run(false);assert.match(blocked.skipped,/不支持原生AppleScript/);await assert.rejects(fs.access(f.destination));assert.equal(await fs.readFile(f.source,'utf8'),'workflow content');return;}
 const [p]=await f.run(true,async()=>assert.fail('preview persists'));assert.equal(p.workflowPlan.preview[0].scriptPreview.sha256,snap.proof.sha256);await assert.rejects(fs.access(f.destination));
 const [r]=await f.run(false);assert.equal(r.workflowStatus,'completed');assert.equal(r.workflowSteps[1].appleScriptEvidence.stdoutBytes,9);assert.equal(r.workflowSteps[1].appleScriptEvidence.stdout,undefined);assert.equal(await fs.readFile(f.source,'utf8'),'workflow content');assert.equal(await fs.readFile(r.target,'utf8'),'workflow content');assert.equal((await f.run())[0].workflowStatus,'already-done');
});

test('Finder extension action is blocked on wrong platform and native macOS only writes after recovery cleanup',async t=>{
 const f=await fixture(t,'copy','example.txt');f.rule.workflow=[{id:'hidden',type:'hiddenExtension',hidden:true,confirmNative:true}];
 if(process.platform!=='darwin'){const [blocked]=await f.run();assert.match(blocked.skipped,/仅支持macOS/);await assert.rejects(fs.access(f.destination));return;}
 let pending=false;const [r]=await f.run(false,async()=>{const row=f.config.history[0]?.workflowSteps?.[1];if(row?.status==='pending-finalize')pending=true;});
 assert.ok(pending,'durable pending record before native change');assert.equal(r.workflowStatus,'completed');assert.equal(r.workflowSteps[1].hiddenEvidence.after,true);assert.equal(r.workflowSteps[1].hiddenEvidence.contentVerified,true);assert.equal((await fs.lstat(r.target)).nlink,1);assert.equal(await fs.readFile(f.source,'utf8'),'workflow content');assert.equal(await fs.readFile(r.target,'utf8'),'workflow content');
});

test('macOS Shortcuts on other platforms refuses before primary without modifying any file',{skip:process.platform==='darwin'},async t=>{
 const f=await fixture(t);f.rule.workflow=[{id:'shortcut',type:'macShortcut',shortcut:{name:'synthetic shortcut',id:'ABCDEF01-1234-4567-89AB-CDEF01234567'},confirmExternal:true,confirmMutable:true}];
 const [r]=await f.run();assert.match(r.skipped,/不支持Apple Shortcuts/);await assert.rejects(fs.access(f.destination));assert.equal(await fs.readFile(f.source,'utf8'),'workflow content');
});

test('Automator wrong platform is refused before the archive is made',{skip:process.platform==='darwin'},async t=>{
 const f=await fixture(t),workflow=path.join(f.root,'fixture.workflow');await fs.writeFile(workflow,'synthetic');
 f.rule.workflow=[{id:'automator',type:'automator',automator:{path:workflow,sha256:'a'.repeat(64)},confirmExternal:true}];
 const [r]=await f.run();assert.match(r.skipped,/不支持原生Automator/);await assert.rejects(fs.access(f.destination));assert.equal(await fs.readFile(f.source,'utf8'),'workflow content');
});

test('native Finder rule requires explicit authorization, is terminal, and never carries local mutation through rule sync',()=>{
 const step={id:'finder',type:'finderMetadata',mode:'addTag',tag:'项目',color:'blue',confirmNative:true},rule={id:'r',name:'Rule',action:'copy',enabled:true,workflowVersion:1,workflow:[step]};
 assert.deepEqual(validateWorkflow(rule),[step]);
 assert.throws(()=>validateWorkflow({...rule,workflow:[{...step,confirmNative:false}]}),/明确确认/);
 assert.throws(()=>validateWorkflow({...rule,workflow:[step,{id:'later',type:'notify',message:'done'}]}),/最后一步/);
 assert.throws(()=>validateWorkflow({...rule,workflow:[{...step,tag:'bad\nname'}]}),/标签名称/);
 assert.throws(()=>validateWorkflow({...rule,workflow:[{...step,color:'constructor'}]}),/颜色无效/);
 const exported=require('../../src/main/rule-sync').makeSnapshot([rule]).rules[0];
 assert.equal(exported.enabled,false);assert.equal(exported.workflow,undefined);
});

test('native Finder terminal workflow preview is read-only; real Mac executes after durable history, restores exact metadata and preserves source',async t=>{
 const f=await fixture(t),j=require('../../src/main/mac-finder-edit-journal'),privateRoot=path.join(f.root,'finder-private');
 j.configureFinderEditJournal(privateRoot);
 const step={id:'finder',type:'finderMetadata',mode:'addTag',tag:'项目',color:'blue',confirmNative:true};
 f.rule.workflow=[step];
 const [preview]=await f.run(true,async()=>assert.fail('preview writes history'));
 await assert.rejects(fs.access(privateRoot));await assert.rejects(fs.access(f.destination));
 if(process.platform!=='darwin'){assert.match(preview.skipped,/macOS/);return;}
 assert.equal(preview.workflowPlan.preview[0].finderPreview.tag,'项目');
 const attrs=require('../../src/main/posix-xattrs'),native=require('../../src/main/mac-finder-metadata'),tag=native.ATTRS.macFinderTag;
 assert.equal(attrs.list(f.source).includes(tag),false);
 let saves=0;
 const [r]=await f.run(false,async()=>{if(++saves===1){assert.equal(f.config.history[0].workflowSteps.at(-1).status,'pending-finalize');await assert.rejects(fs.access(privateRoot));}});
 assert.equal(r.workflowStatus,'completed',r.error);assert.equal(saves,2);
 const row=r.workflowSteps.at(-1);
 assert.equal(row.finderEvidence.status,'committed');assert.equal(row.finderEvidence.eventId,r.workflowRunId);
 assert.deepEqual(native.decodeBinary(attrs.get(r.target,tag)),['项目\n4']);
 assert.equal(attrs.list(f.source).includes(tag),false);
 assert.equal(await fs.readFile(r.target,'utf8'),'workflow content');
 assert.equal(await fs.readFile(f.source,'utf8'),'workflow content');
 assert.equal(JSON.stringify(row).includes('bplist00'),false);
 const journal=j.getFinderEditJournal();
 await assert.rejects(journal.undo(r.workflowRunId,{confirmNative:true,expectedFile:f.source,expectedFingerprint:row.finderEvidence.fingerprint}),/历史文件/);
 const restored=await journal.undo(r.workflowRunId,{confirmNative:true,expectedFile:r.target,expectedFingerprint:row.finderEvidence.fingerprint});
 assert.equal(restored.status,'undone');assert.equal(attrs.list(r.target).includes(tag),false);
 await assert.rejects(journal.undo(r.workflowRunId,{confirmNative:true}),/禁止自动重试/);
 const [again]=await f.run();assert.equal(again.workflowStatus,'already-done');
});

test('real primary copy then queued policy disable stops all later workflow steps and preserves durable recovery',async t=>{
 const f=await fixture(t),{FileTasks}=require('../../src/main/file-tasks'),{runConfigWrite,configurationPending}=require('../../src/main/config-write');
 const tasks=new FileTasks();let pending,notifications=0;
 f.rule.workflow=[{id:'later',type:'copy',directory:f.backup,conflictPolicy:'rename'},{id:'notify',type:'notify',message:'done'}];
 const [preview]=await f.run(true),target=preview.target,link=filesystem.link;
 t.mock.method(filesystem,'link',async(from,to)=>{const result=await link(from,to);if(to===target&&!pending){
  pending=runConfigWrite(f.store,tasks,async persist=>{f.rule.enabled=false;await persist();});
  assert.equal(configurationPending(f.store),true);assert.equal(f.rule.enabled,true);
 }return result;});
 const [r]=await tasks.run(()=>f.run(false,async()=>{},async()=>{notifications++;}),'automatic workflow');
 assert.ok(pending,'real target publication must trigger queued policy change');await pending;
 assert.equal(f.rule.enabled,false);assert.equal(r.workflowStatus,'partial');assert.equal(r.configurationChanged,true);
 assert.equal(r.workflowSteps[0].status,'completed');assert.equal(r.workflowSteps[1].policyBlocked,true);
 assert.equal(r.workflowSteps[2].status,'not-run');assert.equal(notifications,0);
 assert.equal(await fs.readFile(f.source,'utf8'),'workflow content');assert.equal(await fs.readFile(target,'utf8'),'workflow content');
 assert.deepEqual(await fs.readdir(f.backup),[]);assert.equal(getWorkflowJournal().get(r.workflowRunId).phase,'failed');
 assert.equal(f.config.history[0].workflowRunId,r.workflowRunId);assert.ok(r.workflowRecoveries.length);
 assert.notEqual((await inspectRecoveryTransaction(r.workflowRecoveries[0].copyRecovery.id)).phase,'completed');
});
test('policy change during first durable history save blocks deferred native readonly but completes primary copy recovery',async t=>{
 const f=await fixture(t);f.rule.workflow=[{id:'readonly',type:'nativeReadonly',readonly:true,attribute:'writeBits',confirmNative:true}];
 let saves=0;
 const [r]=await f.run(false,async()=>{if(++saves===1){assert.equal(f.config.history[0].workflowSteps[1].status,'pending-finalize');f.rule.enabled=false;}});
 assert.equal(r.workflowStatus,'partial');assert.equal(r.workflowSteps[1].policyBlocked,true);assert.equal(r.configurationChanged,true);
 assert.ok((await fs.stat(r.target)).mode&0o222);assert.equal(await fs.readFile(r.target,'utf8'),'workflow content');
 assert.equal(await fs.readFile(f.source,'utf8'),'workflow content');
 assert.equal((await inspectRecoveryTransaction(r.workflowRecoveries[0].copyRecovery.id)).phase,'completed');
 assert.equal(getWorkflowJournal().get(r.workflowRunId).phase,'failed');assert.equal(saves,2);
});
