'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {processPathsNow,monitoredPaths}=require('../../src/main/pipeline'),{evaluateOrderedRules,validateRuleRegex}=require('../../src/main/rule-sources'),{DateNormalizer}=require('../../src/main/dates-service'),{DuplicateIndex}=require('../../src/main/duplicate-index-service'),{configureRecoveryRegistry}=require('../../src/main/recovery-registry'),filesystem=require('../../src/main/filesystem');
const fixture=async t=>{const parent=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-ignore-')),root=path.join(parent,'src'),dest=path.join(parent,'dest');await fs.mkdir(root);const dates=new DateNormalizer(),index=new DuplicateIndex(path.join(parent,'index.sqlite'));configureRecoveryRegistry(path.join(parent,'recovery'));t.after(async()=>{await dates.close();await index.close();await fs.rm(parent,{recursive:true,force:true,maxRetries:5,retryDelay:100});});const cfg={watches:[root],rules:[],history:[],datePolicy:{enabled:true,fixModified:true}};const rule=(id,action,condition={})=>({id,name:id,action,enabled:true,sources:[root],destination:dest,kind:'any',grouping:'year',...condition});let saves=0;const run=(paths,preview=false)=>processPathsNow({paths,rules:true,preview,configStore:{config:cfg,save:async()=>{saves++;}},dateNormalizer:dates,duplicateIndex:index,contentRecognizer:{text:async()=>''},reportProgress:()=>{},currentTask:{id:'ignore',label:'ignore'},broadcast:()=>{},trash:async()=>assert.fail('ignored source must not recycle')});return{root,dest,cfg,rule,run,saves:()=>saves};};
test('explicit continue records passed condition without taking priority; ignore terminates before later trash',async t=>{
 const f=await fixture(t),file=path.join(f.root,'保留2012年.txt');await fs.writeFile(file,'retain actual bytes');
 const before=await filesystem.lstat(file);f.cfg.rules=[f.rule('pass','continue'),f.rule('ignore','ignore',{contains:'保留'}),f.rule('danger','trash')];
 const result=await evaluateOrderedRules(f.cfg.rules,file,before);assert.equal(result.winner.id,'ignore');assert.equal(result.evidence.rules[0].status,'matched-continue');assert.equal(result.evidence.rules[2].status,'not-evaluated');
 const [preview]=await f.run([file],true);assert.equal(preview.ignoredByRule,true);
 const [actual]=await f.run([file]);assert.equal(actual.ignoredByRule,true);assert.equal(f.saves(),0);assert.equal((await filesystem.lstat(file)).mtimeNsExact,before.mtimeNsExact);assert.equal((await filesystem.lstat(file)).birthtimeNsExact,before.birthtimeNsExact);assert.equal(await fs.readFile(file,'utf8'),'retain actual bytes');await assert.rejects(fs.access(f.dest));
 assert.throws(()=>validateRuleRegex({...f.rule('bad','ignore'),script:'unsafe.js'}),/无副作用/);
});
test('actual flattened child under first-matching ignored folder and entire containing folder are protected before date writes',async t=>{
 const f=await fixture(t),folder=path.join(f.root,'hold'),child=path.join(folder,'2011年.txt');await fs.mkdir(folder);await fs.writeFile(child,'retain nested');
 f.cfg.rules=[f.rule('hold','ignore',{kind:'folder',contains:'hold',recursive:true}),f.rule('move','move',{recursive:true})];
 const [preview]=await f.run([child],true);assert.equal(preview.ignoredFolder,folder);
 const [actual]=await f.run([child]);assert.equal(actual.ignoredFolder,folder);assert.equal(await fs.readFile(child,'utf8'),'retain nested');
 assert.ok((await monitoredPaths(f.cfg,()=>false)).includes(folder));
 f.cfg.rules=[f.rule('ignore-child','ignore',{kind:'file',contains:'2011',recursive:true}),f.rule('move-folder','move',{kind:'folder',recursive:false})];
 const [whole]=await f.run([folder]);assert.equal(whole.ignoredByRule,true);assert.match(whole.skipped,/可能受忽略规则/);assert.equal(await fs.readFile(child,'utf8'),'retain nested');
});
test('continue with no subsequent action leaves dates alone; continue with valid next action processes normally',async t=>{
 const f=await fixture(t),file=path.join(f.root,'2011年.txt');await fs.writeFile(file,'content');const before=await filesystem.lstat(file);f.cfg.rules=[f.rule('pass','continue')];
 assert.equal((await f.run([file]))[0].action,'continue');assert.equal((await filesystem.lstat(file)).mtimeNsExact,before.mtimeNsExact);
 const active=path.join(f.root,'active.txt');await fs.writeFile(active,'active');f.cfg.rules.push(f.rule('move','move',{contains:'active'}));const [done]=await f.run([active]);assert.equal(done.ruleId,'move');assert.equal(await fs.readFile(done.target,'utf8'),'active');
});
test('date writer rejects actual source revision replaced after read-only no-action precheck',async t=>{
 const f=await fixture(t),file=path.join(f.root,'2011年.txt');await fs.writeFile(file,'original');const d=new DateNormalizer();
 try{
  const reports=await d.prepare([file],{enabled:true,fixModified:true},true),expected=new Map([[file,reports.get(file).sourceRevision]]);
  await fs.rename(file,file+'.saved');await fs.writeFile(file,'replacement');const before=await filesystem.lstat(file);
  const actual=await d.prepare([file],{enabled:true,fixModified:true},false,expected);
  assert.match(actual.get(file).errors[0].reason,/预检后变化/);assert.equal(actual.get(file).changed,0);assert.equal((await filesystem.lstat(file)).mtimeNsExact,before.mtimeNsExact);assert.equal(await fs.readFile(file,'utf8'),'replacement');
 }finally{await d.close();}
});
