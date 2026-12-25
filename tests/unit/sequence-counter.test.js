'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const counters=require('../../src/main/sequence-counter');
const base={id:'seq-rule',name:'编号',action:'copy',counterVersion:1,counterScope:'lifetime',counterStart:7,counterWidth:4,renameTemplate:'编号_{counter}{ext}',conflictPolicy:'skip'};
async function fixture(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-counter-')),db=path.join(root,'counter.sqlite'),a=path.join(root,'a.txt'),b=path.join(root,'b.txt'),cleanup=[];await fs.writeFile(a,'alpha');await fs.writeFile(b,'beta');counters.configureCounter(db);t.after(async()=>{for(const fn of cleanup)await fn();counters.closeCounter();await fs.rm(root,{recursive:true,force:true,maxRetries:7,retryDelay:100});});return{root,db,a,b,cleanup};}
test('read-only batch preview predicts unique padded numbers without DB creation; actual reservations and restart reuse exact identity/content',async t=>{
 const f=await fixture(t),d=new Date(2026,11,25),preview=counters.createCounterContext(true);
 const a=await counters.reserveCounter(base,f.a,d,preview),b=await counters.reserveCounter(base,f.b,d,preview);
 assert.equal(a.text,'0007');assert.equal(b.text,'0008');assert.equal((await counters.reserveCounter(base,f.a,d,preview)).text,'0007');await assert.rejects(fs.access(f.db));
 const actual=counters.createCounterContext(false);assert.equal((await counters.reserveCounter(base,f.a,d,actual)).text,'0007');assert.equal((await counters.reserveCounter(base,f.b,d,actual)).text,'0008');
 counters.closeCounter();counters.configureCounter(f.db);assert.equal((await counters.reserveCounter(base,f.a,d,actual)).existing,true);assert.equal((await counters.reserveCounter(base,f.a,d,actual)).text,'0007');
 await fs.writeFile(f.a,'new bytes');assert.equal((await counters.reserveCounter(base,f.a,d,actual)).text,'0009');await assert.rejects(counters.verifyCounterSource(f.a,a.sourceProof),/变化/);
});
test('period scope and start bound: independent archive months, no backward reset or wrap, higher start skips unused sequence',async t=>{
 const f=await fixture(t),m={...base,counterScope:'month'},actual=counters.createCounterContext(false),dec=new Date(2026,11,25),jan=new Date(2027,0,1);
 assert.equal((await counters.reserveCounter(m,f.a,dec,actual)).value,7);assert.equal((await counters.reserveCounter(m,f.b,jan,actual)).value,7);
 assert.equal((await counters.reserveCounter({...m,counterStart:20},f.a,jan,actual)).value,20);
 await fs.writeFile(f.b,'another file revision');assert.equal((await counters.reserveCounter({...m,counterStart:1},f.b,jan,actual)).value,21);
 const max={...base,id:'maximum',counterStart:99999999};assert.equal((await counters.reserveCounter(max,f.a,dec,actual)).value,99999999);await assert.rejects(counters.reserveCounter(max,f.b,dec,actual),/用尽/);
});
test('counter validation rejects missing explicit setup, overwrite, folder tokens, unknown variables and invalid number',()=>{
 assert.throws(()=>counters.validateCounter({...base,counterVersion:null}),/显式启用/);
 assert.throws(()=>counters.validateCounter({...base,conflictPolicy:'overwrite'}),/跳过/);
 assert.throws(()=>counters.validateCounter({...base,subfolderTemplate:'{counter}'}),/仅文件名/);
 assert.throws(()=>counters.validateCounter({...base,renameTemplate:'{counter}_{unknown}{ext}'}),/未知变量/);
 assert.throws(()=>counters.validateCounter({...base,counterStart:0}),/起始/);
 assert.throws(()=>counters.validateCounter({...base,counterWidth:9}),/位宽/);
 assert.doesNotThrow(()=>require('../../src/main/rule-sources').validateRuleConditions({...base,captureVersion:1,capturePattern:'^(?<label>.+)[.]txt$',captureDefinitions:[{name:'label',type:'text'}],renameTemplate:'{capture.label}_{counter}{ext}'}));
});
async function pipelineFixture(t){
 const f=await fixture(t),sourceDir=path.join(f.root,'source'),archive=path.join(f.root,'archive');await fs.mkdir(sourceDir);const a=path.join(sourceDir,'Alpha.txt'),b=path.join(sourceDir,'Beta.txt');await fs.writeFile(a,'alpha distinct');await fs.writeFile(b,'beta distinct');
 const {processPathsNow}=require('../../src/main/pipeline'),{DateNormalizer}=require('../../src/main/dates-service'),{DuplicateIndex}=require('../../src/main/duplicate-index-service'),{configureRecoveryRegistry}=require('../../src/main/recovery-registry'),{configureWorkflowJournal,closeWorkflowJournal}=require('../../src/main/workflow-journal');
 const dates=new DateNormalizer(),idx=new DuplicateIndex(path.join(f.root,'index.sqlite'));configureRecoveryRegistry(path.join(f.root,'recovery'));configureWorkflowJournal(path.join(f.root,'workflow.sqlite'));f.cleanup.push(async()=>{closeWorkflowJournal();await dates.close();await idx.close();});
 const rule={...base,enabled:true,kind:'file',sources:[sourceDir],destination:archive,grouping:'year',captureVersion:1,capturePattern:'^(?<label>.+)[.]txt$',captureDefinitions:[{name:'label',type:'text'}],renameTemplate:'{capture.label}_{counter}{ext}'},cfg={rules:[rule],history:[],watches:[sourceDir],datePolicy:{enabled:false}};
 const run=(preview,paths=[a,b])=>processPathsNow({paths,rules:true,preview,configStore:{config:cfg,save:async()=>{}},dateNormalizer:dates,duplicateIndex:idx,reportProgress:()=>{},currentTask:{id:'counter',label:'编号'},broadcast:()=>{},trash:async()=>assert.fail('unexpected recycle'),cloudCheck:async()=>new Set()});
 return{...f,sourceDir,archive,a,b,rule,cfg,idx,run};
}
test('actual multi-file counter archive preserves exact planned names, original bytes, capture, restart and skip on occupied number',async t=>{
 const f=await pipelineFixture(t),preview=await f.run(true);assert.equal(preview.length,2);assert.deepEqual(preview.map(x=>x.counterEvidence.number).sort((x,y)=>x-y),[7,8]);await assert.rejects(fs.access(f.db));await assert.rejects(fs.access(f.archive));
 const done=await f.run(false);assert.equal(done.length,2);for(const row of done){assert.ok(!row.error&&!row.skipped,JSON.stringify(row));assert.equal(path.basename(row.target),path.parse(row.source).name+'_'+row.counterEvidence.text+'.txt');assert.equal(await fs.readFile(row.target,'utf8'),await fs.readFile(row.source,'utf8'));}
 counters.closeCounter();counters.configureCounter(f.db);const again=await f.run(false);assert.ok(again.every(row=>row.skipped&&row.counterCompleted));assert.equal((await fs.readdir(path.dirname(done[0].target))).length,2);await fs.unlink(done[0].target);const [notRepeat]=await f.run(true,[done[0].source]);assert.equal(notRepeat.counterCompleted,true);
});
test('same-name conflict arriving after plan is never renamed or overwritten; preserves source and reservation',async t=>{
 const f=await pipelineFixture(t),[preview]=await f.run(true,[f.a]),target=preview.target;let injected=false;
 const original=f.idx.verifySource.bind(f.idx);f.idx.verifySource=async(...args)=>{const r=await original(...args);if(!injected){injected=true;await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target,'competing',{flag:'wx'});}return r;};
 const [done]=await f.run(false,[f.a]);assert.equal(injected,true);assert.match(done.skipped||done.error,/占用|存在/);assert.equal(await fs.readFile(target,'utf8'),'competing');assert.equal(await fs.readFile(f.a,'utf8'),'alpha distinct');assert.deepEqual(await fs.readdir(path.dirname(target)),[path.basename(target)]);
 const [again]=await f.run(true,[f.a]);assert.match(again.skipped,/已存在/);
});
