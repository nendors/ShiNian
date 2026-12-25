const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {RuleRegexService}=require('../../src/main/rule-regex-service');
const {evaluateRuleConditions,evaluateOrderedRules,metadataDecision,validateRuleRegex}=require('../../src/main/rule-sources');
const {plan,diagnose}=require('../../src/main/organizer');
const {monitoredPaths,processPathsNow,filterMisplacedArchiveFiles}=require('../../src/main/pipeline');
const {needsContent}=require('../../src/main/content');
const {ruleMetadata}=require('../../src/main/dates');
const base={id:'first',name:'优先规则',enabled:true,action:'move'};
const stat={type:'file',size:18,mtimeMs:Date.now()-86400000,birthtimeMs:Date.now()-86400000*30};
const risky='^(a|aa)+$';

test('ECMAScript正则隔离执行：允许正常前瞻/后顾/反向引用，超时终止并重建',async t=>{
  const service=new RuleRegexService({timeoutMs:300});
  t.after(()=>service.close());
  assert.equal(await service.test('^(?=IMG_)(IMG)_\\d{8}_\\1\\.jpg$','img_20261225_IMG.jpg'),true);
  assert.equal(await service.test('(?<=report)\\.pdf$','report.pdf'),true);
  assert.equal(await service.test('^合同\\d+\\.pdf$','合同123.txt'),false);
  assert.throws(()=>validateRuleRegex({...base,nameRegex:'(a+)+$'}),/高风险/);
  assert.doesNotThrow(()=>validateRuleRegex({...base,nameRegex:risky}));
  let ticks=0;const timer=setInterval(()=>ticks++,15);
  try{await assert.rejects(service.test(risky,'a'.repeat(185)+'!'),{code:'RULE_REGEX_TIMEOUT'});assert.ok(ticks>=5,`可响应心跳：${ticks}`);}
  finally{clearInterval(timer);}
  assert.equal(await service.test('^ok','OK.txt'),true);
  await assert.rejects(service.test('[','file'),{code:'RULE_REGEX_INVALID'});
  assert.equal(await service.test('ok','ok'),true);
});

test('隔离队列有限，正在执行正则时等待任务不无限积压，超时后仍可复用',async t=>{
  const service=new RuleRegexService({timeoutMs:350,waitMs:100,maxQueue:1});t.after(()=>service.close());
  assert.equal(await service.test('warm','warm'),true);
  const active=assert.rejects(service.test(risky,'a'.repeat(180)+'!'),{code:'RULE_REGEX_TIMEOUT'});
  const queued=assert.rejects(service.test('x','x'),{code:'RULE_REGEX_QUEUE'});
  await assert.rejects(service.test('y','y'),{code:'RULE_REGEX_QUEUE'});
  await Promise.all([active,queued]);
  // Timeout rejects before termination is necessarily complete. This test's
  // deliberately short 100ms queue deadline is for the queued request above;
  // wait for actual stop before asserting the new worker can be reused.
  if(service.stopping)await service.stopping;
  assert.equal(await service.test('done','done'),true);
});

test('廉价条件先求值，ANY/ALL短路后正则及内容均不执行，证据不是假失败',async()=>{
  let regexCalls=0,ocrCalls=0;
  const options={matchRegex:async()=>{regexCalls++;return false;},extractText:async()=>{ocrCalls++;return 'needle';}};
  const matched=await evaluateRuleConditions({...base,matchMode:'any',contains:'TEXT',nameRegex:risky,contentContains:'needle'},'text.txt',stat,options);
  const missed=await evaluateRuleConditions({...base,kind:'folder',nameRegex:risky,contentContains:'needle'},'text.txt',stat,options);
  assert.equal(matched.matched,true);assert.equal(missed.matched,false);
  for(const result of [matched,missed])for(const key of ['nameRegex','contentContains']){
    const check=result.checks.find(x=>x.key===key);assert.equal(check.passed,null);assert.equal(check.status,'not-evaluated');
  }
  assert.equal(regexCalls,0);assert.equal(ocrCalls,0);
  const deferred=await evaluateRuleConditions({...base,matchMode:'any',contains:'miss',nameRegex:'x',contentContains:'needle'},'text.txt',stat,options);
  assert.equal(deferred.matched,true);assert.equal(regexCalls,1);assert.equal(ocrCalls,1);
});

test('首选规则胜出后不运行后续昂贵规则，真正异常中止不回退',async()=>{
  let calls=0;
  const rules=[{...base,contains:'text'},{...base,id:'later',nameRegex:risky,action:'trash'}];
  const first=await evaluateOrderedRules(rules,'text.txt',stat,{matchRegex:async()=>{calls++;throw new Error('不应执行');}});
  assert.equal(first.evidence.winnerRuleId,'first');assert.equal(first.evidence.winnerIndex,0);assert.equal(calls,0);
  assert.equal(first.evidence.rules[1].status,'not-evaluated');assert.equal(first.evidence.rules[1].checks[0].passed,null);
  const timeout=Object.assign(new Error('真实正则超时'),{code:'RULE_REGEX_TIMEOUT'});
  const blocked=await evaluateOrderedRules([{...base,nameRegex:risky},{...base,id:'trash',action:'trash'}],'text.txt',stat,{matchRegex:async()=>{throw timeout;}});
  assert.equal(blocked.evidence.blocked,true);assert.equal(blocked.winner,null);assert.equal(blocked.evidence.blockedByRuleId,'first');
  assert.equal(blocked.evidence.rules[0].checks[0].status,'error');assert.equal(blocked.evidence.rules[0].checks[0].passed,null);
  assert.equal(blocked.evidence.rules[1].status,'not-evaluated');assert.equal(blocked.error.ruleEvidence,blocked.evidence);
});

test('真实plan、diagnose及pipeline面对耗时正则均保留来源，绝不进入后续trash',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'hazel-rule-2-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const source=path.join(root,'a'.repeat(180)+'!'),out=path.join(root,'archive');await fs.writeFile(source,'keep me');
  const rules=[{...base,sources:[root],nameRegex:risky},{...base,id:'trash',sources:[root],action:'trash'}];
  const config={destination:out,keywords:[],datePolicy:{enabled:false},watches:[root],watchExclusions:{},history:[],rules};
  const diag=await diagnose(source,config);
  assert.equal(diag.blocked,true);assert.equal(diag.winnerRuleId,null);assert.equal(diag.rules[0].error.code,'RULE_REGEX_TIMEOUT');
  assert.equal(diag.rules[1].status,'not-evaluated');assert.equal(diag.rules[1].previewTarget,null);
  await assert.rejects(plan(source,config,'fallback'),err=>err.code==='RULE_REGEX_TIMEOUT'&&err.ruleEvidence.blocked);
  let trashed=false;const l=await fs.lstat(source);
  const dateNormalizer={prepare:async()=>new Map([[source,{errors:[],info:{date:new Date().toISOString()},metadata:{type:'file',size:l.size,mtimeMs:l.mtimeMs},snapshot:new Map(),changed:0,proposed:0}]]),release:async()=>{}};
  const result=await processPathsNow({paths:[source],preview:false,configStore:{config,save:async()=>{}},dateNormalizer,duplicateIndex:{check:async()=>{throw new Error('不应核验');}},reportProgress:()=>{},trash:async()=>{trashed=true;},currentTask:{id:'test',label:'test'},broadcast:()=>{},cloudCheck:async()=>new Set()});
  assert.equal(result.length,1);assert.equal(result[0].ruleEvidence.blocked,true);assert.equal(result[0].ruleEvidence.rules[0].error.code,'RULE_REGEX_TIMEOUT');
  assert.equal(config.history[0].ruleEvidence.blockedByRuleId,'first');assert.equal(trashed,false);assert.equal(await fs.readFile(source,'utf8'),'keep me');
});

test('递归扫描的目录规则异常保留整棵目录，归档纠偏必要异常同样传递历史证据',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'hazel-rule-dir-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const inbox=path.join(root,'inbox'),folder=path.join(inbox,'folder'),child=path.join(folder,'child.txt'),archive=path.join(root,'archive'),archived=path.join(archive,'test.txt');
  await fs.mkdir(folder,{recursive:true});await fs.writeFile(child,'keep child');await fs.mkdir(archive);await fs.writeFile(archived,'keep archived');
  // Invalid persisted rule simulates legacy config corruption (new saves reject syntax).
  const rules=[{...base,sources:[inbox],destination:archive,kind:'folder',nameRegex:'['},{...base,id:'later',sources:[inbox],recursive:true,maxDepth:10,action:'trash'}];
  const config={rules,destination:archive,keywords:[],datePolicy:{enabled:false},watches:[inbox],watchExclusions:{},history:[]};
  const discovered=await monitoredPaths(config,()=>false);assert.deepEqual(discovered,[folder]);assert.equal(discovered.ruleFailures.get(folder).code,'RULE_REGEX_INVALID');
  const args={preview:false,configStore:{config,save:async()=>{}},dateNormalizer:{prepare:async()=>{throw new Error('不应做日期准备');}},reportProgress:()=>{},trash:async()=>{throw new Error('不应回收');},currentTask:{id:'test',label:'test'},broadcast:()=>{},cloudCheck:async()=>new Set()};
  const results=await processPathsNow({...args,paths:discovered});assert.equal(results[0].ruleEvidence.blocked,true);assert.equal(await fs.readFile(child,'utf8'),'keep child');
  config.rules=[{...rules[0],kind:'file'},rules[1]];
  const misplaced=await filterMisplacedArchiveFiles([archived],config);assert.deepEqual(misplaced,[archived]);
  const correction=await processPathsNow({...args,paths:misplaced,rules:'archive'});assert.equal(correction[0].ruleEvidence.blocked,true);assert.equal(await fs.readFile(archived,'utf8'),'keep archived');
});

test('预识别仅廉价推断，不运行regex，廉价ANY命中不误做OCR',()=>{
  assert.equal(needsContent('text.txt',stat,[{...base,matchMode:'any',kind:'file',nameRegex:risky,contentContains:'needle'}]),false);
  assert.equal(needsContent('text.txt',stat,[{...base,nameRegex:risky},{...base,contentContains:'needle'}]),false);
  assert.equal(metadataDecision({...base,contains:'miss',nameRegex:risky},'text.txt',stat),'not-matched');
  assert.equal(needsContent('text.txt',stat,[{...base,contains:'miss'},{...base,contentContains:'needle'}]),true);
});

test('旧created条件保持1.4真实执行的mtime语义，预览时间投影不伪造birthtime',async()=>{
  const old=await evaluateRuleConditions({...base,age:10,ageType:'created'},'text.txt',stat);
  assert.equal(old.matched,false);assert.match(old.checks[0].detail,/1\.4 实际修改时间/);
  const native={size:10,mtimeMs:100,birthtimeMs:0,isFile:()=>true,isDirectory:()=>false};
  const meta=ruleMetadata(native,{modified:'2000-01-01T00:00:00.000Z',creation:'2000-01-02T00:00:00.000Z'},true);
  assert.equal(meta.mtimeMs,Date.parse('2000-01-01T00:00:00.000Z'));assert.equal(meta.birthtimeMs,null);assert.equal(meta.ruleTimeProjected.mtime,true);
});

test('cold worker readiness does not consume the bounded regex execution budget',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'hazel-regex-ready-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const workerFile=path.join(root,'delayed.cjs');
  await fs.writeFile(workerFile,"const {parentPort}=require('node:worker_threads');setTimeout(()=>{parentPort.on('message',m=>parentPort.postMessage({id:m.id,matched:true}));parentPort.postMessage({ready:true});},400);");
  const service=new RuleRegexService({timeoutMs:250,startTimeoutMs:10000,workerFile});t.after(()=>service.close());
  assert.equal(await service.test('normal','normal'),true);
});
