const {test}=require('node:test');
const assert=require('node:assert/strict');
const {evaluateRuleConditions:evaluate,evaluateOrderedRules,metadataDecision,validateRuleConditions,legacyConditionTree,migrateRuleToConditionTree:migrate}=require('../../src/main/rule-sources');
const {needsContent}=require('../../src/main/content');
const {isRecoveryName,hasRecoveryPath}=require('../../src/main/temporary-files');
const stat={type:'file',size:18,mtimeMs:Date.now()-86400000,birthtimeMs:Date.now()-30*86400000};
const leaf=(key,value)=>({type:'condition',key,value});
const group=(op,...children)=>({type:'group',op,children});
const base={id:'first',enabled:true,name:'first'};
const rule=conditionTree=>({...base,conditionVersion:2,conditionTree});
const get=(result,path)=>result.checks.find(x=>x.nodePath===path);
test('nested AND/OR/NONE: global cost phases skip unnecessary regex, reuse content',async()=>{
 let regex=0,content=0;
 const options={matchRegex:async()=>{regex++;return false;},extractText:async()=>{content++;return 'approved invoice';}};
 const r=rule(group('all',group('any',leaf('contains','invoice'),leaf('nameRegex','^x')),group('none',leaf('extension','exe'),leaf('contentContains','draft')),leaf('contentContains','approved'),leaf('contentContains','invoice')));
 const result=await evaluate(r,'invoice.txt',stat,options);
 assert.equal(result.matched,true);assert.equal(regex,0);assert.equal(content,1);
 assert.equal(get(result,'root.0.1').status,'not-evaluated');assert.equal(get(result,'root.0.1').passed,null);
 assert.equal(get(result,'root.1').passed,true);assert.equal(get(result,'root.1.1').passed,false);
 assert.equal(new Set(result.checks.map(x=>x.nodePath)).size,result.checks.length);
 assert.equal(metadataDecision(r,'invoice.txt',stat),'content');assert.equal(needsContent('invoice.txt',stat,[r]),true);
});
test('cheap branch wins before expensive earlier branch, NONE distinguishes false/error',async()=>{
 const r=rule(group('any',group('all',leaf('nameRegex','^x'),leaf('kind','file')),leaf('contains','invoice')));
 const res=await evaluate(r,'invoice.txt',stat,{matchRegex:async()=>{throw Error('unnecessary');}});
 assert.equal(res.matched,true);assert.equal(get(res,'root.0.0').status,'not-evaluated');
 const timeout=Object.assign(Error('timeout'),{code:'RULE_REGEX_TIMEOUT'});
 const blocked=await evaluateOrderedRules([rule(group('none',leaf('nameRegex','^x'))),{...base,id:'later',action:'trash'}],'invoice.txt',stat,{matchRegex:async()=>{throw timeout;}});
 assert.equal(blocked.winner,null);assert.equal(blocked.evidence.blocked,true);assert.equal(blocked.evidence.rules[1].status,'not-evaluated');
 assert.equal(get(blocked.evidence.rules[0],'root').status,'error');assert.equal(get(blocked.evidence.rules[0],'root.0').status,'error');
});
test('explicit migration preserves old matching and legacy-created; real creation only explicit',async()=>{
 for(const old of [{...base},{...base,kind:'file',matchMode:'all',contains:'invoice',extension:'txt'},{...base,matchMode:'any',contains:'invoice',extension:'exe'},{...base,age:10,ageType:'created'}]){
  const original=structuredClone(old),draft=legacyConditionTree(old),m=migrate(old,draft);assert.deepEqual(old,original);assert.equal(m.conditionVersion,2);
  assert.equal(m.kind,'any');assert.equal(m.contains,'');assert.equal(m.age,0);
  for(const name of ['invoice.txt','other.exe'])assert.equal((await evaluate(old,name,stat)).matched,(await evaluate(m,name,stat)).matched);
 }
 const r=rule(group('all',leaf('age',{days:10,basis:'created'})));
 assert.equal((await evaluate(r,'invoice.txt',stat)).matched,true);
 await assert.rejects(evaluate(r,'invoice.txt',{...stat,birthtimeMs:null}),{code:'RULE_METADATA_UNAVAILABLE'});
});
test('invalid/mixed/deep/oversized/cyclic tree blocks rather than falling through',async()=>{
 let deep=leaf('always',true);for(let i=0;i<7;i++)deep=group('all',deep);
 const cyclic=group('all');cyclic.children.push(cyclic);
 const invalid=[{...base,conditionVersion:9},rule(group('all')),rule(deep),rule(group('all',...Array.from({length:64},()=>leaf('always',true)))),rule(cyclic),rule(group('bogus',leaf('always',true))),rule(group('all',leaf('age',{days:-1,basis:'created'}))),{...rule(group('all',leaf('always',true))),contains:'old'},{...rule(group('all',leaf('always',true))),age:-1}];
 for(const r of invalid){assert.throws(()=>validateRuleConditions(r),{code:'RULE_SCHEMA_INVALID'});const out=await evaluateOrderedRules([r,{...base,id:'later',action:'trash'}],'invoice.txt',stat);assert.equal(out.evidence.blocked,true);assert.equal(out.error.code,'RULE_SCHEMA_INVALID');assert.equal(out.winner,null);}
 assert.throws(()=>validateRuleConditions(rule(group('all',leaf('nameRegex','[')))),{code:'RULE_SCHEMA_INVALID'});
});
test('real regex worker supports nested group and recovery-copy names never ordinary candidates',async()=>{
 const r=rule(group('all',leaf('contains','invoice'),leaf('nameRegex','^invoice\\.txt$')));
 assert.equal((await evaluate(r,'invoice.txt',stat)).matched,true);
 assert.equal((await evaluate(r,'invoice.exe',stat)).matched,false);
 assert.ok(isRecoveryName('.shinian-recovery-copy-uuid'));assert.ok(hasRecoveryPath('/tmp/.shinian-recovery-copy-uuid/nested/file.txt'));
});

test('recovery-copy temp excludes stale index, monitor scans and direct trash pipeline',async t=>{
 const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
 const {DuplicateIndex}=require('../../src/main/duplicate-index');
 const {monitoredPaths,processPathsNow}=require('../../src/main/pipeline');
 const {inspectDirectory}=require('../../src/main/filesystem-worker');
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-rec-copy-'));
 const index=new DuplicateIndex(path.join(root,'index.sqlite'));t.after(async()=>{index.close();await fs.rm(root,{recursive:true,force:true});});
 const archive=path.join(root,'archive'),hidden=path.join(archive,'.shinian-recovery-copy-uuid'),copy=path.join(hidden,'copy.txt'),source=path.join(root,'source.txt');
 await fs.mkdir(hidden,{recursive:true});await fs.writeFile(copy,'same');await fs.writeFile(source,'same');
 assert.equal((await index.check([{source,target:path.join(archive,'target.txt')}])).groups.length,0);
 assert.equal(index.record(copy),undefined);
 assert.equal((await inspectDirectory(archive,null,{}, {recursive:true})).items.length,0);
 const config={rules:[{...base,action:'trash',sources:[archive],recursive:true}],watches:[archive],destination:archive,keywords:[],history:[],watchExclusions:{},datePolicy:{enabled:false}};
 assert.deepEqual(await monitoredPaths(config,()=>false),[]);
 let trashed=false;
 const results=await processPathsNow({paths:[copy],preview:false,configStore:{config,save:async()=>{}},dateNormalizer:{prepare:async()=>new Map(),release:async()=>{}},reportProgress:()=>{},trash:async()=>{trashed=true;},currentTask:{id:'test',label:'test'},broadcast:()=>{},cloudCheck:async()=>new Set()});
 assert.equal(trashed,false);assert.equal(results[0].skipped,'临时文件');assert.equal(await fs.readFile(copy,'utf8'),'same');
});
