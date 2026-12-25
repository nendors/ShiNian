'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {ConfigStore}=require('../../src/main/config-store'),{processPathsNow}=require('../../src/main/pipeline'),{DateNormalizer}=require('../../src/main/dates-service'),{DuplicateIndex}=require('../../src/main/duplicate-index-service'),state=require('../../src/main/rule-state');
const {configureRecoveryRegistry}=require('../../src/main/recovery-registry'),{validateRuleRegex}=require('../../src/main/rule-sources');
async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-continue-copy-')),sourceRoot=path.join(root,'input'),file=path.join(sourceRoot,'file.txt'),configFile=path.join(root,'settings.json');await fs.mkdir(sourceRoot);await fs.writeFile(file,'original bytes');
 const store=new ConfigStore(configFile);await store.load();store.config.datePolicy={enabled:false};state.configureRuleState(path.join(root,'state.sqlite'));configureRecoveryRegistry(path.join(root,'recovery'));
 const dates=new DateNormalizer(),index=new DuplicateIndex(path.join(root,'index.sqlite'));
 t.after(async()=>{try{await dates.close();await index.close();}finally{state.closeRuleState();await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});}});
 const rule=(id,action,extra={})=>({id,name:id,action,enabled:true,kind:'file',sources:[sourceRoot],destination:path.join(root,id),grouping:'year',conflictPolicy:'rename',...extra});
 const rules=async list=>{store.applyRuleUpdate({rules:list,paused:true});await store.save();};
 const run=(preview=false,mode=true)=>processPathsNow({paths:[file],rules:mode,preview,configStore:store,dateNormalizer:dates,duplicateIndex:index,reportProgress:()=>{},currentTask:{id:'continue',label:'continue'},broadcast:()=>{},trash:async()=>assert.fail('continuation must not recycle')});
 return {root,file,store,rule,rules,run,configFile};
}
test('actual copy continuation previews remaining rules read-only, persists each copy and moves only after previous proof',async t=>{
 const f=await fixture(t);await f.rules([f.rule('copyA','copy',{continueAfterCopy:true}),f.rule('copyB','copy',{continueAfterCopy:true}),f.rule('moveC','move')]);
 const before=await fs.readFile(f.configFile);const p=await f.run(true);assert.equal(p.length,3,JSON.stringify(p));assert.deepEqual(p.map(x=>x.ruleId),['copyA','copyB','moveC']);assert.deepEqual(await fs.readFile(f.configFile),before);
 for(const id of ['copyA','copyB','moveC'])await assert.rejects(fs.access(path.join(f.root,id)));assert.equal(await fs.readFile(f.file,'utf8'),'original bytes');
 const results=await f.run();assert.equal(results.length,3,JSON.stringify(results));assert.deepEqual(results.map(x=>x.ruleId),['copyA','copyB','moveC']);for(const r of results)assert.equal(await fs.readFile(r.target,'utf8'),'original bytes');await assert.rejects(fs.access(f.file));
 const disk=JSON.parse(await fs.readFile(f.configFile,'utf8'));assert.equal(disk.history.length,3);assert.equal(disk.history.find(h=>h.ruleId==='copyA').continuationIntent.status,'completed');assert.equal(disk.history.find(h=>h.ruleId==='copyB').continuationIntent.status,'completed');assert.equal(state.listCopyAttempts({includeCompleted:true}).rows.filter(r=>r.phase==='done').length,2);
});
test('later destructive or external rule is blocked before any effect; first copy is not replayed',async t=>{
 const f=await fixture(t);await f.rules([f.rule('copyA','copy',{continueAfterCopy:true}),f.rule('danger','trash')]);
 const results=await f.run();assert.equal(results.length,2,JSON.stringify(results));assert.equal(results[0].continuationIntent.status,'blocked');assert.equal(results[1].continuationBlocked,true);assert.equal(await fs.readFile(f.file,'utf8'),'original bytes');assert.equal(await fs.readFile(results[0].target,'utf8'),'original bytes');
 const [repeat]=await f.run();assert.equal(repeat.copyAttemptBlocked,true);assert.equal(f.store.config.history.filter(h=>h.ruleId==='copyA').length,1);
});
test('source changed after durable first copy blocks subsequent rule and preserves both versions',async t=>{
 const f=await fixture(t);await f.rules([f.rule('copyA','copy',{continueAfterCopy:true}),f.rule('moveB','move')]);const real=f.store.save.bind(f.store);let changed=false;
 f.store.save=async()=>{await real();if(!changed&&f.store.config.history.some(h=>h.ruleId==='copyA')){changed=true;await fs.writeFile(f.file,'later bytes');}};
 const [first]=await f.run();assert.equal(first.continuationIntent.status,'blocked',JSON.stringify(first));assert.equal(await fs.readFile(f.file,'utf8'),'later bytes');assert.equal(await fs.readFile(first.target,'utf8'),'original bytes');await assert.rejects(fs.access(path.join(f.root,'moveB')));
});
test('single selected rule never advances; modified rule order and unsafe combinations are rejected',async t=>{
 const f=await fixture(t);const first=f.rule('copyA','copy',{continueAfterCopy:true});await f.rules([first,f.rule('moveB','move')]);const r=await f.run(false,'copyA');assert.equal(r.length,1);assert.equal(r[0].continuationIntent,undefined);assert.equal(await fs.readFile(f.file,'utf8'),'original bytes');await assert.rejects(fs.access(path.join(f.root,'moveB')));
 assert.throws(()=>validateRuleRegex({...first,action:'move'}),/普通本地复制/);assert.throws(()=>validateRuleRegex({...first,conflictPolicy:'overwrite'}),/无覆盖/);
});
test('failed durable first copy history prevents any later action and preserves source/verified copy',async t=>{
 const f=await fixture(t);await f.rules([f.rule('copyA','copy',{continueAfterCopy:true}),f.rule('moveB','move')]);f.store.save=async()=>{throw Error('synthetic disk full');};
 await assert.rejects(f.run(),/synthetic disk full/);assert.equal(await fs.readFile(f.file,'utf8'),'original bytes');assert.equal(await fs.readFile(f.store.config.history[0].target,'utf8'),'original bytes');await assert.rejects(fs.access(path.join(f.root,'moveB')));
});
test('changing rule order after first history save blocks the remaining rule without touching source',async t=>{
 const f=await fixture(t);await f.rules([f.rule('copyA','copy',{continueAfterCopy:true}),f.rule('moveB','move')]);const real=f.store.save.bind(f.store);let changed=false;
 f.store.save=async()=>{await real();if(!changed&&f.store.config.history.some(h=>h.ruleId==='copyA')){changed=true;f.store.config.rules[1].name='changed during work';}};
 const [first]=await f.run();assert.equal(first.continuationIntent.status,'blocked');assert.match(first.continuationIntent.reason,/规则顺序/);assert.equal(await fs.readFile(f.file,'utf8'),'original bytes');await assert.rejects(fs.access(path.join(f.root,'moveB')));
});
