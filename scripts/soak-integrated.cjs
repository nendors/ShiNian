'use strict';
// Actual monitor -> rule pipeline -> real disk transactions -> durable history/journal.
// No real user folders; only generated files under a unique temporary directory.
// The acceptance mode is exactly two hours. A shorter rehearsal cannot pass A04.
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {performance}=require('node:perf_hooks');
const {SourceMonitor}=require('../src/main/source-monitor');
const {processPathsNow}=require('../src/main/pipeline');
const {ConfigStore}=require('../src/main/config-store');
const {DateNormalizer}=require('../src/main/dates-service');
const {DuplicateIndex}=require('../src/main/duplicate-index-service');
const {configureRecoveryRegistry}=require('../src/main/recovery-registry');
const {configureWorkflowJournal,closeWorkflowJournal,getWorkflowJournal}=require('../src/main/workflow-journal');
const filesystem=require('../src/main/filesystem');
const ruleState=require('../src/main/rule-state');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const rehearsal=process.argv.includes('--rehearsal');
const duration=rehearsal?45000:7200000,interval=rehearsal?5000:60000,restartInterval=rehearsal?15000:600000;
// Worker IPC is intentionally unref'ed between requests. Keep the harness
// alive until all real workers close; an unresolved promise alone cannot do so.
const keepAlive=setInterval(()=>{},1000);let succeeded=false;
process.on('beforeExit',()=>{if(!succeeded)process.exitCode=1;});
(async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-integrated-soak-')),source=path.join(root,'source'),archive=path.join(root,'archive'),backup=path.join(root,'backup'),settingsFile=path.join(root,'settings.json'),journalFile=path.join(root,'workflow.sqlite'),indexFile=path.join(root,'index.sqlite'),stateFile=path.join(root,'rule-state.sqlite');
 let monitor=new SourceMonitor({interval:300000}),store=new ConfigStore(settingsFile),dates=new DateNormalizer(),index=new DuplicateIndex(indexFile);
 const expected=new Map(),expectedBytes=new Map(),known=new Map(),outputs=new Map(),historyIds=new Set(),rec={[source]:{recursive:true,maxDepth:0}};
 const registeredTypeProvider={win32:'windowsDeclaredMime',linux:'linuxDeclaredMime',darwin:'macDeclaredType'}[process.platform];
 assert.ok(registeredTypeProvider,'native registration provider required for this workload');
 const registeredValue=process.platform==='darwin'?{identifier:'public.plain-text',match:'conforms'}:{mime:'text/*'};
 let polls=0,errors=0,corrections=0,rounds=0,actions=0,duplicates=0,restarts=0,mutations=0,maxPoll=0,initialMs=0,started=0,registeredTypeRounds=0;
 const report=()=>({mode:rehearsal?'rehearsal':'acceptance',platform:process.platform,node:process.version,elapsedSeconds:started?Math.floor((Date.now()-started)/1000):0,initialFiles:10000,initialMs:Math.round(initialMs),monitored:known.size,polls,errors,corrections,rounds,actions,duplicates,restarts,mutations,history:historyIds.size,outputs:outputs.size,registeredTypeProvider,registeredTypeRounds,ruleState:ruleState.stats(),maxPollMs:Math.round(maxPoll)});
 async function put(file,content){await fs.writeFile(file,content);expected.set(file,Buffer.byteLength(content));expectedBytes.set(file,content);}
 async function poll(){const t=performance.now(),r=await monitor.poll([source],{},[],rec);polls++;maxPoll=Math.max(maxPoll,performance.now()-t);errors+=r.errors.length;assert.deepEqual(r.errors,[]);await ruleState.observeBatch(r.updates,r.removed);for(const f of r.removed)known.delete(f);for(const {file,stat} of r.updates)if(stat.type==='file')known.set(file,stat.size);return new Set(r.updates.filter(x=>x.stat.type==='file').map(x=>x.file));}
 function consistent(){if(expected.size!==known.size)return false;for(const [f,n] of expected)if(known.get(f)!==n)return false;return true;}
 async function reconcile(){await poll();if(!consistent()){await sleep(1000);await poll();}if(!consistent()){corrections++;monitor.invalidate();await poll();}assert.ok(consistent(),'monitor map differs from actual expected population');}
 async function run(paths,preview=false){return processPathsNow({paths,rules:true,preview,configStore:store,dateNormalizer:dates,duplicateIndex:index,reportProgress:()=>{},currentTask:{id:'soak-'+rounds,label:'synthetic long run'},broadcast:()=>{},trash:async()=>assert.fail('unrequested recycle')});}
 async function verifyHistory(){const disk=JSON.parse(await fs.readFile(settingsFile,'utf8'));assert.equal(disk.history.length,historyIds.size);assert.equal(ruleState.stats().successes,historyIds.size);assert.deepEqual(new Set(disk.history.map(h=>h.id)),historyIds);for(const h of disk.history){assert.equal(h.workflowStatus,'completed');assert.equal(getWorkflowJournal().get(h.workflowRunId).phase,'done');}}
 try{
  await fs.mkdir(source);await fs.mkdir(archive);await fs.mkdir(backup);
  configureRecoveryRegistry(path.join(root,'recovery'));configureWorkflowJournal(journalFile);ruleState.configureRuleState(stateFile);
  const base={enabled:true,kind:'file',sources:[source],destination:archive,grouping:'year',conflictPolicy:'rename',recursive:true,workflowVersion:1,workflow:[{id:'backup',type:'copy',directory:backup,conflictPolicy:'rename'}]};
  const copyRule={...base,id:'copy',name:'copy with registered native type',kind:'any',action:'copy',conditionVersion:2,conditionTree:{type:'group',op:'all',children:[{type:'condition',key:'kind',value:'file'},{type:'condition',key:'contains',value:'job-copy-'},{type:'condition',key:registeredTypeProvider,value:registeredValue}]}};
  store.config={...store.config,rules:[{...base,id:'move',name:'move',contains:'job-move-',action:'move'},copyRule],watches:[source],datePolicy:{enabled:false},syncProtectedRoots:[],history:[],paused:false};
  await store.save();
  for(let b=0;b<100;b++){const folder=path.join(source,'batch-'+String(b).padStart(3,'0'));await fs.mkdir(folder);for(let i=0;i<100;i+=16)await Promise.all(Array.from({length:Math.min(16,100-i)},(_,j)=>put(path.join(folder,'file-'+String(i+j).padStart(3,'0')+'.txt'),'initial-'+b+'-'+(i+j))));}
  const t=performance.now();await poll();initialMs=performance.now()-t;assert.equal(expected.size,10000);assert.ok(consistent());console.log('INITIAL',JSON.stringify(report()));assert.ok(initialMs<=30000,'10k files initial scan exceeded 30s');
  started=Date.now();let nextMutation=started,nextRestart=started+restartInterval,nextCheck=started+60000;
  while(Date.now()-started<duration){
   if(Date.now()>=nextMutation){
    rounds++;nextMutation+=interval;
    const original=path.join(source,'batch-'+String(rounds%100).padStart(3,'0'),'file-'+String(rounds%100).padStart(3,'0')+'.txt');
    await put(original,'updated-'+rounds+'-'+'.'.repeat(rounds%40));mutations++;
    const names=Array.from({length:4},(_,i)=>path.join(source,'job-'+(i===3?'copy':'move')+'-'+rounds+'-'+i+'.txt'));
    for(let i=0;i<names.length;i++)await put(names[i],'job-content-'+rounds+'-'+i);const originalStats=new Map();for(const f of names)originalStats.set(f,await filesystem.lstat(f));
    await sleep(1000);let discovered=await poll();
    if(names.some(f=>!discovered.has(f))){await sleep(1000);const more=await poll();for(const f of more)discovered.add(f);}
    if(names.some(f=>!discovered.has(f))){corrections++;monitor.invalidate();const more=await poll();for(const f of more)discovered.add(f);}
    assert.ok(names.every(f=>discovered.has(f)),'new operation input not in actual monitor events');
    const preview=await run(names,true);assert.equal(preview.length,4);assert.ok(preview.every(x=>!x.error&&!x.skipped&&x.workflowPlan));assert.equal(store.config.history.length,historyIds.size);
    const copyPreview=preview.find(x=>x.source===names[3]);
    assert.equal(copyPreview.ruleId,'copy');
    const registeredEvidence=row=>row?.ruleEvidence?.rules?.some(rule=>rule.checks?.some(ch=>ch.key===registeredTypeProvider&&ch.passed===true));
    assert.ok(registeredEvidence(copyPreview),'real source preview did not match native registration');
    const results=await run(names);assert.equal(results.length,4);
    const registeredCopy=results.find(x=>x.source===names[3]);assert.equal(registeredCopy?.ruleId,'copy');assert.ok(registeredEvidence(registeredCopy),'real execution did not record native registration proof');registeredTypeRounds++;
    for(const r of results){assert.equal(r.workflowStatus,'completed',JSON.stringify({error:r.error,skipped:r.skipped,steps:r.workflowSteps}));assert.equal(r.workflowSteps.length,2);historyIds.add(r.id);actions++;assert.equal(ruleState.lastSuccess(store.config.rules.find(rule=>rule.id===r.ruleId),originalStats.get(r.source)).history_id,r.id);const i=names.indexOf(r.source);assert.ok(i>=0);const bytes='job-content-'+rounds+'-'+i;for(const step of r.workflowSteps){assert.equal(await fs.readFile(step.output,'utf8'),bytes);assert.ok(!outputs.has(step.output),'unexpected duplicate target');outputs.set(step.output,bytes);}if(i<3){await assert.rejects(fs.access(r.source));expected.delete(r.source);expectedBytes.delete(r.source);}else{assert.equal(await fs.readFile(r.source,'utf8'),bytes);const previous=store.config.history.length;const again=await run([r.source]);assert.equal(again[0].workflowStatus,'already-done');assert.equal(store.config.history.length,previous);duplicates++;}}
    await sleep(1000);await reconcile();
    await verifyHistory();
   }else await poll();
   if(Date.now()>=nextRestart){
    monitor.close();monitor=new SourceMonitor({interval:300000});known.clear();closeWorkflowJournal();configureWorkflowJournal(journalFile);ruleState.closeRuleState();ruleState.configureRuleState(stateFile);
    await dates.close();await index.close();dates=new DateNormalizer();index=new DuplicateIndex(indexFile);
    const newStore=new ConfigStore(settingsFile);await newStore.load();store=newStore;await verifyHistory();await reconcile();restarts++;nextRestart+=restartInterval;
   }
   if(Date.now()>=nextCheck){console.log('SOAK',JSON.stringify(report()));nextCheck+=60000;}
   await sleep(rehearsal?500:3000);
  }
  monitor.invalidate();await reconcile();await verifyHistory();
  for(const [file,bytes]of outputs)assert.equal(await fs.readFile(file,'utf8'),bytes);
  const originals=[...expectedBytes];for(let i=0;i<originals.length;i+=16)await Promise.all(originals.slice(i,i+16).map(async([file,bytes])=>assert.equal(await fs.readFile(file,'utf8'),bytes)));
  assert.equal(errors,0);assert.equal(ruleState.stats().present,known.size);assert.equal(actions,rounds*4);assert.equal(duplicates,rounds);assert.equal(registeredTypeRounds,rounds);assert.ok(restarts>=1);
  const final={...report(),commit:process.env.GITHUB_SHA||null,runId:process.env.GITHUB_RUN_ID||null,result:rehearsal?'PASS_REHEARSAL_ONLY':'PASS_INTEGRATED_TWO_HOUR',finishedAt:new Date().toISOString()};
  if(!rehearsal){assert.ok(final.elapsedSeconds>=7200);assert.ok(rounds>=110,'insufficient active operation rounds');assert.ok(restarts>=10,'insufficient actual service restarts');}
  console.log('FINAL',JSON.stringify(final));if(process.env.HAZEL_SOAK_REPORT)await fs.writeFile(process.env.HAZEL_SOAK_REPORT,JSON.stringify(final,null,2));
 }finally{monitor.close();closeWorkflowJournal();ruleState.closeRuleState();await dates.close();await index.close();await filesystem.close();await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});}
})().then(()=>{succeeded=true;}).catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>clearInterval(keepAlive));
