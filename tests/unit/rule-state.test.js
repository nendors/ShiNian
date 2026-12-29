'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),state=require('../../src/main/rule-state');
const filesystem=require('../../src/main/filesystem'),{evaluateRuleConditions}=require('../../src/main/rule-sources'),{processPathsNow}=require('../../src/main/pipeline'),{DateNormalizer}=require('../../src/main/dates-service'),{DuplicateIndex}=require('../../src/main/duplicate-index-service'),{configureRecoveryRegistry}=require('../../src/main/recovery-registry');
async function fixture(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-rule-state-')),file=path.join(root,'file.txt'),db=path.join(root,'state.sqlite');await fs.writeFile(file,'real file');state.configureRuleState(db);configureRecoveryRegistry(path.join(root,'recovery'));t.after(async()=>{state.closeRuleState();await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});});return{root,file,db};}
const rule=(root,key,value)=>({id:'test-rule',name:'测试规则',enabled:true,kind:'any',sources:[root],conditionVersion:2,conditionTree:{type:'group',op:'all',children:[{type:'condition',key,value}]}});
test('actual monitor arrival is unknown until observed, does not create state on read and resets only after recorded departure',async t=>{
 const f=await fixture(t),st=await filesystem.lstat(f.file),r=rule(f.root,'firstSeenWithinDays',2),now=Date.now();assert.equal(state.arrival(f.file,st),null);await assert.rejects(fs.access(f.db));await assert.rejects(evaluateRuleConditions(r,f.file,st,{now}),/首次监控/);
 await state.observeBatch([{file:f.file,stat:st}],[],now-86400000);assert.equal((await evaluateRuleConditions(r,f.file,st,{now})).matched,true);
 await state.observeBatch([{file:f.file,stat:st}],[],now);assert.equal(state.arrival(f.file,st).first_seen,now-86400000);
 await state.observeBatch([],[f.file],now+1);assert.equal(state.arrival(f.file,st),null);await state.observeBatch([{file:f.file,stat:st}],[],now+2);assert.equal(state.arrival(f.file,st).first_seen,now+2);
});
test('successful execution state is current rule revision only; failed/skipped work and empty history do not count',async t=>{
 const f=await fixture(t),st=await filesystem.lstat(f.file),r=rule(f.root,'lastSuccessNever',true);
 assert.equal((await evaluateRuleConditions(r,f.file,st)).matched,true);const e=state.makeSuccessEvidence(r,st),now=Date.now();
 state.recordSuccess([{id:'failed',target:f.file,error:'fault',ruleStateEvidence:e},{id:'skipped',target:f.file,skipped:'not done',ruleStateEvidence:e}],now);assert.equal(state.lastSuccess(r,st),null);
 state.recordSuccess([{id:'success',target:f.file,ruleStateEvidence:e}],now);assert.equal((await evaluateRuleConditions(r,f.file,st)).matched,false);assert.equal(state.lastSuccess(r,st).history_id,'success');
 assert.equal(state.lastSuccess({...r,name:'revision changed'},st),null);assert.equal(state.recentSuccess(st).length,1);
});
test('actual rule copy records success only after durable history, preview is read only',async t=>{
 const f=await fixture(t),r={id:'copy-rule',name:'copy-rule',enabled:true,kind:'file',sources:[f.root],destination:path.join(f.root,'archive'),action:'copy',grouping:'year'},cfg={rules:[r],watches:[f.root],history:[],datePolicy:{enabled:false}},dates=new DateNormalizer(),index=new DuplicateIndex(path.join(f.root,'index.sqlite'));
 let saves=0;const run=(preview=false)=>processPathsNow({paths:[f.file],rules:true,preview,configStore:{config:cfg,save:async()=>{saves++;assert.equal(state.lastSuccess(r,await filesystem.lstat(f.file)),null);}},dateNormalizer:dates,duplicateIndex:index,reportProgress:()=>{},currentTask:{id:'state',label:'state'},broadcast:()=>{},trash:async()=>assert.fail('no recycle')});
 try{await run(true);assert.equal(saves,0);await assert.rejects(fs.access(f.db));const [done]=await run();assert.equal(state.lastSuccess(r,await filesystem.lstat(f.file)).history_id,done.id);assert.equal(await fs.readFile(done.target,'utf8'),'real file');}finally{await dates.close();await index.close();}
});
test('verified same-object creation stamp migration preserves actual arrival and successful rule record but rejects different identity',async t=>{
 const f=await fixture(t),st=await filesystem.lstat(f.file),now=Date.now(),r=rule(f.root,'lastSuccessNever',true);await state.observeBatch([{file:f.file,stat:st}],[],now-1000);
 state.recordSuccess([{id:'old',target:f.file,ruleStateEvidence:state.makeSuccessEvidence(r,st)}],now);
 const changed={...st,birthtimeNsExact:String(BigInt(st.birthtimeNsExact)+1000000000n)};state.transferAfterDateWrite(f.file,st,changed);assert.equal(state.arrival(f.file,changed).first_seen,now-1000);assert.equal(state.lastSuccess(r,changed).history_id,'old');
 const other={...changed,inoExact:String(BigInt(changed.inoExact)+1n)};state.transferAfterDateWrite(f.file,changed,other);assert.equal(state.arrival(f.file,other),null);assert.equal(state.lastSuccess(r,other),null);
});

test('restart reconstruction from durable history preserves actual timestamps and never overwrites newer with older',async t=>{
 const f=await fixture(t),st=await filesystem.lstat(f.file),r=rule(f.root,'lastSuccessNever',true),e=state.makeSuccessEvidence(r,st);
 const oldTime='2026-01-01T00:00:00.000Z',newTime='2026-02-01T00:00:00.000Z';
 await state.reconcileHistory([{id:'new',time:newTime,target:f.file,ruleStateEvidence:e},{id:'old',time:oldTime,target:f.file,ruleStateEvidence:e},{id:'failed',time:'2026-12-01T00:00:00.000Z',target:f.file,error:'fault',ruleStateEvidence:e}]);
 state.closeRuleState();state.configureRuleState(f.db);const last=state.lastSuccess(r,st);assert.equal(last.history_id,'new');assert.equal(last.last_success,Date.parse(newTime));
});

test('ordinary rule copy repeats only when bytes or rule revision change, survives restart and history loss',async t=>{
 const f=await fixture(t),r={id:'copy-rule',name:'copy-rule',enabled:true,kind:'file',sources:[f.root],destination:path.join(f.root,'archive'),action:'copy',grouping:'year'},cfg={rules:[r],watches:[f.root],history:[],datePolicy:{enabled:false}},dates=new DateNormalizer(),index=new DuplicateIndex(path.join(f.root,'index.sqlite'));
 const run=(preview=false)=>processPathsNow({paths:[f.file],rules:true,preview,configStore:{config:cfg,save:async()=>{}},dateNormalizer:dates,duplicateIndex:index,reportProgress:()=>{},currentTask:{id:'copy',label:'copy'},broadcast:()=>{},trash:async()=>assert.fail('no recycle')});
 try{
  const [done]=await run();assert.ok(done.copyAttemptId);assert.equal(state.listCopyAttempts({includeCompleted:true}).rows[0].phase,'done');
  await fs.utimes(f.file,new Date(),new Date());state.closeRuleState();state.configureRuleState(f.db);cfg.history=[];
  const [preview]=await run(true);assert.equal(preview.copyAttemptBlocked,true);assert.equal(cfg.history.length,0);const [duplicate]=await run();assert.equal(duplicate.copyAttemptBlocked,true);assert.equal(duplicate.copyAttemptId,done.copyAttemptId);assert.equal(cfg.history.length,0);
  await fs.writeFile(f.file,'new version');const [next]=await run();assert.notEqual(next.copyAttemptId,done.copyAttemptId);assert.equal(await fs.readFile(next.target,'utf8'),'new version');
  r.name='new rule revision';const [revision]=await run();assert.notEqual(revision.copyAttemptId,next.copyAttemptId);
 }finally{await dates.close();await index.close();}
});
test('interrupted copy before durable history blocks even changed rules and bytes; explicit abandonment does not replay same revision',async t=>{
 const f=await fixture(t),r={id:'copy-rule',name:'copy-rule',enabled:true,kind:'file',sources:[f.root],destination:path.join(f.root,'archive'),action:'copy',grouping:'year'},cfg={rules:[r],watches:[f.root],history:[],datePolicy:{enabled:false}},dates=new DateNormalizer(),index=new DuplicateIndex(path.join(f.root,'index.sqlite'));
 let failSave=true;const run=()=>processPathsNow({paths:[f.file],rules:true,configStore:{config:cfg,save:async()=>{if(failSave)throw Error('power failure');}},dateNormalizer:dates,duplicateIndex:index,reportProgress:()=>{},currentTask:{id:'copy',label:'copy'},broadcast:()=>{},trash:async()=>assert.fail('no recycle')});
 try{
  await assert.rejects(run(),/power failure/);const [attempt]=state.listCopyAttempts().rows;assert.equal(attempt.phase,'running');assert.equal(await fs.readFile(attempt.target,'utf8'),'real file');
  cfg.history=[];failSave=false;state.closeRuleState();state.configureRuleState(f.db);const [again]=await run();assert.equal(again.copyAttemptId,attempt.id);assert.equal(again.copyAttemptBlocked,true);
  r.name='changed rule';await fs.writeFile(f.file,'changed bytes');assert.equal((await run())[0].copyAttemptBlocked,true);
  state.abandonCopy(attempt.id);r.name='copy-rule';await fs.writeFile(f.file,'real file');assert.equal((await run())[0].copyAttemptBlocked,true);
 }finally{await dates.close();await index.close();}
});

test('ordinary copy attempt is recovered only from durable successful history with matching fingerprint',async t=>{
 const f=await fixture(t),r=rule(f.root,'lastSuccessNever',true),st=await filesystem.lstat(f.file),content=await filesystem.fingerprint(f.file),target=path.join(f.root,'copy.txt');
 const a=state.beginCopy({source:f.file,target},r,st,content);assert.equal(a.blocked,false);
 state.closeRuleState();state.configureRuleState(f.db);
 await state.reconcileHistory([{id:'actual-history',copyAttemptId:a.id,target,undoFingerprint:content,time:new Date().toISOString()}]);
 assert.equal(state.listCopyAttempts({includeCompleted:true}).rows[0].phase,'done');assert.equal(state.priorCopy({source:f.file},r,st,content).phase,'done');
});

test('real standalone rename previews without dates or state writes; commits once and undo survives reopen',async t=>{
 const f=await fixture(t),file=path.join(f.root,'2020-report (2).txt');await fs.rename(f.file,file);
 const before=await filesystem.lstat(file),r={id:'rename-rule',name:'原地模板',enabled:true,kind:'file',sources:[f.root],action:'rename',conflictPolicy:'skip',renameTemplate:'prefix-{name}{ext}',pruneEmptyDirs:false};
 const cfg={rules:[r],watches:[f.root],history:[],datePolicy:{enabled:true}},dates=new DateNormalizer(),index=new DuplicateIndex(path.join(f.root,'index.sqlite'));
 const store={config:cfg,save:async()=>{}},run=(p,preview=false)=>processPathsNow({paths:[p],rules:true,preview,configStore:store,dateNormalizer:dates,duplicateIndex:index,reportProgress:()=>{},currentTask:{id:'rename',label:'rename'},broadcast:()=>{},trash:async()=>assert.fail('no recycle')});
 try{
  const [preview]=await run(file,true);assert.equal(preview.target,path.join(f.root,'prefix-2020-report (2).txt'));assert.equal(preview.dateNormalization.changed,0);assert.equal(cfg.history.length,0);await assert.rejects(fs.access(f.db));assert.equal(await fs.readFile(file,'utf8'),'real file');
  const [done]=await run(file);assert.equal(done.error,undefined);assert.equal(done.skipped,undefined);assert.ok(done.renameAttemptId);assert.equal(done.fastMove,true);assert.equal(done.dateNormalization.changed,0);await assert.rejects(fs.access(file));assert.equal(await fs.readFile(done.target,'utf8'),'real file');
  const after=await filesystem.lstat(done.target);assert.equal(after.inoExact,before.inoExact);assert.equal(after.mtimeNsExact,before.mtimeNsExact);
  state.closeRuleState();state.configureRuleState(f.db);r.enabled=false;r.enabled=true;r.name='修改显示名';
  const [again]=await run(done.target);assert.equal(again.renameAttemptBlocked,true);assert.equal(again.renameAttemptId,done.renameAttemptId);assert.equal(cfg.history.length,1);
  const undone=await require('../../src/main/undo').undo(done);assert.equal(await fs.readFile(file,'utf8'),'real file');await require('../../src/main/undo').persistUndoHistory(store,[undone]);
  assert.equal((await run(file))[0].renameAttemptBlocked,true);
  await fs.rename(file,path.join(f.root,'old.txt'));await fs.writeFile(file,'new distinct content');const [fresh]=await run(file);assert.notEqual(fresh.renameAttemptId,done.renameAttemptId);assert.equal(await fs.readFile(fresh.target,'utf8'),'new distinct content');
 }finally{await dates.close();await index.close();}
});
test('interrupted standalone rename cannot replay a different template after state restart',async t=>{
 const f=await fixture(t),r={id:'rename',name:'rename',enabled:true,kind:'file',sources:[f.root],action:'rename',conflictPolicy:'skip',renameTemplate:'new-{name}{ext}',pruneEmptyDirs:false};
 const cfg={rules:[r],watches:[f.root],history:[],datePolicy:{enabled:false}},dates=new DateNormalizer(),index=new DuplicateIndex(path.join(f.root,'index.sqlite'));let failSave=true;
 const run=p=>processPathsNow({paths:[p],rules:true,configStore:{config:cfg,save:async()=>{if(failSave)throw Error('power failure');}},dateNormalizer:dates,duplicateIndex:index,reportProgress:()=>{},currentTask:{id:'rename',label:'rename'},broadcast:()=>{},trash:async()=>assert.fail('no recycle')});
 try{await assert.rejects(run(f.file),/power failure/);const target=path.join(f.root,'new-file.txt');assert.equal(await fs.readFile(target,'utf8'),'real file');state.closeRuleState();state.configureRuleState(f.db);cfg.history=[];failSave=false;r.renameTemplate='other-{name}{ext}';const [blocked]=await run(target);assert.ok(blocked.renameAttemptBlocked||blocked.error||blocked.skipped);await assert.rejects(fs.access(path.join(f.root,'other-new-file.txt')));assert.equal(await fs.readFile(target,'utf8'),'real file');assert.equal(state.listRenameAttempts().rows[0].phase,'running');r.action='move';r.destination=path.join(f.root,'must-not-move');const [other]=await run(target);assert.equal(other.renameAttemptBlocked,true);await assert.rejects(fs.access(r.destination));}finally{await dates.close();await index.close();}
});

test('standalone numeric suffix rule skips an occupied name without retiring duplicate bytes and leaves dates intact',async t=>{
 const f=await fixture(t),source=path.join(f.root,'report 2012 (1).txt'),target=path.join(f.root,'report 2012.txt');await fs.rename(f.file,source);await fs.writeFile(target,'real file');
 const r={id:'clean',name:'clean',enabled:true,kind:'file',sources:[f.root],action:'rename',conflictPolicy:'skip',cleanNumberSuffix:true,pruneEmptyDirs:false},cfg={rules:[r],watches:[f.root],history:[],datePolicy:{enabled:true,fixModified:true}},dates=new DateNormalizer(),index=new DuplicateIndex(path.join(f.root,'index.sqlite'));
 const run=()=>processPathsNow({paths:[source],rules:true,configStore:{config:cfg,save:async()=>{}},dateNormalizer:dates,duplicateIndex:index,reportProgress:()=>{},currentTask:{id:'rename',label:'rename'},broadcast:()=>{},trash:async()=>assert.fail('no recycle')});
 try{const st=await filesystem.lstat(source),[blocked]=await run();assert.match(blocked.skipped,/已存在/);assert.equal(await fs.readFile(source,'utf8'),'real file');assert.equal(await fs.readFile(target,'utf8'),'real file');assert.equal((await filesystem.lstat(source)).mtimeNsExact,st.mtimeNsExact);await fs.unlink(target);const [done]=await run();assert.equal(done.error,undefined);assert.equal(done.target,target);assert.equal(await fs.readFile(target,'utf8'),'real file');const final=await filesystem.lstat(target);assert.equal(final.mtimeNsExact,st.mtimeNsExact);assert.equal(final.birthtimeNsExact,st.birthtimeNsExact);assert.equal(final.inoExact,st.inoExact);await assert.rejects(fs.access(source));}finally{await dates.close();await index.close();}
});
