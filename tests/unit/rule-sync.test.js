'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const sync=require('../../src/main/rule-sync');
const root=path.resolve('sync-source'),base={id:'r',name:'original',enabled:true,sources:[root],destination:path.join(root,'output'),action:'copy',grouping:'year',kind:'file'};
async function fixture(t){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-sync-rules-'));t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));return dir;}
test('snapshot exchanges only explicit rule config, strips script bindings and unknown private fields and refuses overwrite',async t=>{
 const dir=await fixture(t),file=path.join(dir,'rules.json'),r={...base,script:path.join(dir,'private.cjs'),apiKey:'secret',history:['private']};
 const saved=await sync.exportSnapshot(file,[r]);const bytes=await fs.readFile(file,'utf8');
 assert.doesNotMatch(bytes,/private\.cjs|secret|history/);assert.equal(saved.snapshot.rules[0].script,'');assert.equal(saved.snapshot.rules[0].enabled,true);
 assert.equal((await sync.readSnapshot(file)).digest,saved.digest);await assert.rejects(sync.exportSnapshot(file,[{...base,name:'changed'}]),{code:'EEXIST'});assert.equal(await fs.readFile(file,'utf8'),bytes);
});
test('new snapshot merges incoming rules disabled, never propagates deletions, and requires explicit conflict choice',()=>{
 const snap=sync.makeSnapshot([{...base,name:'remote'},{...base,id:'new'}]);const keep={...base,id:'local-only'};
 const plan=sync.buildPlan([base,keep],snap);assert.deepEqual(plan.rows.map(r=>r.status),['conflict','local-only','incoming-only']);
 assert.throws(()=>sync.mergePlan([base,keep],snap,{},{}),/未选择/);
 const result=sync.mergePlan([base,keep],snap,{}, {r:'incoming'});assert.equal(result.rules[0].name,'remote');assert.equal(result.rules[0].enabled,false);assert.equal(result.rules[1],keep);assert.equal(result.rules[2].enabled,false);
 const newer=sync.makeSnapshot([{...base,name:'remote revised'}],snap.channel,snap.revision);
 const changes=sync.buildPlan(result.rules,newer,result.sync);assert.equal(changes.rows[0].status,'remote-change');assert.equal(changes.rows.find(r=>r.id==='new').status,'local-only');assert.equal(sync.mergePlan(result.rules,newer,result.sync).rules.length,3);
});
test('both sides edited rules remain conflicts after re-reading unchanged remote; stale snapshots rejected',()=>{
 const first=sync.makeSnapshot([base]);const initial=sync.mergePlan([],first,{}),edited=initial.rules.map(r=>({...r,name:'local edit'}));
 const redundant=sync.mergePlan(edited,first,initial.sync);assert.equal(redundant.plan.rows[0].status,'local-change');
 const remote=sync.makeSnapshot([{...base,name:'remote edit'}],first.channel,first.revision);
 assert.equal(sync.buildPlan(edited,remote,redundant.sync).rows[0].status,'conflict');
 const selected=sync.mergePlan(edited,remote,redundant.sync,{r:'local'});assert.equal(selected.rules[0].name,'local edit');
 assert.throws(()=>sync.buildPlan(edited,first,selected.sync),/取代/);
 const fork=sync.makeSnapshot([{...base,name:'fork'}],first.channel,'other-revision');assert.equal(sync.buildPlan(edited,fork,selected.sync).rows[0].status,'conflict');
});
test('preview cannot modify original files or state; confirm rejects changed bytes and rule revision',async t=>{
 const dir=await fixture(t),file=path.join(dir,'remote.json'),saved=await sync.exportSnapshot(file,[base]),session=new sync.RuleSyncSession();
 let p=await session.preview(file,[],null);assert.equal(p.rows[0].status,'incoming-only');assert.deepEqual((await sync.readSnapshot(file)).snapshot,saved.snapshot);
 await fs.appendFile(file,'\n');await assert.rejects(session.confirm(p.token,{},[],null),/已变化/);
 p=await session.preview(file,[],null);await assert.rejects(session.confirm(p.token,{},[base],null),/已变化/);
 p=await session.preview(file,[],null);const result=await session.confirm(p.token,{},[],null);assert.equal(result.rules[0].enabled,false);await assert.rejects(session.confirm(p.token,{},[],null),/失效/);
});
test('incompatible source and duplicate IDs fail without applying data',()=>{
 assert.throws(()=>sync.makeSnapshot([base,base]),/编号重复/);
 assert.throws(()=>sync.makeSnapshot([{...base,sources:['relative']}]),/来源目录/);
});
test('a local-only script binding creates an explicit conflict rather than silently losing authorization',()=>{
 const first=sync.makeSnapshot([base]),initial=sync.mergePlan([],first,{});
 const local=initial.rules.map(r=>({...r,script:path.join(root,'local.cjs')}));
 const remote=sync.makeSnapshot([{...base,name:'remote change'}],first.channel,first.revision);
 const plan=sync.buildPlan(local,remote,initial.sync);assert.equal(plan.rows[0].status,'conflict');assert.equal(plan.rows[0].local.localScript,true);
 assert.equal(sync.mergePlan(local,remote,initial.sync,{r:'local'}).rules[0].script,path.join(root,'local.cjs'));
 assert.equal(sync.mergePlan(local,remote,initial.sync,{r:'incoming'}).rules[0].script,'');
});
test('specific local application authorization is never exported or silently overwritten in sync',()=>{
 const first=sync.makeSnapshot([base]),initial=sync.mergePlan([],first,{}),localPath=path.join(root,'local-app.exe');
 const local=initial.rules.map(r=>({...r,workflowVersion:1,workflow:[{id:'open',type:'openWith',application:{path:localPath,platform:process.platform,sha256:'a'.repeat(64)},confirmExternal:true}]}));
 const snapshot=sync.makeSnapshot(local);assert.equal(snapshot.rules[0].workflow,undefined);assert.doesNotMatch(JSON.stringify(snapshot),/local-app\.exe/);
 const remote=sync.makeSnapshot([{...base,name:'remote revision'}],first.channel,first.revision);
 assert.equal(sync.buildPlan(local,remote,initial.sync).rows[0].status,'conflict');assert.deepEqual(sync.mergePlan(local,remote,initial.sync,{r:'local'}).rules[0].workflow,local[0].workflow);
});
test('macOS AppleScript authorization is local only and requires explicit conflict resolution',()=>{
 const first=sync.makeSnapshot([base]),initial=sync.mergePlan([],first,{}),localPath=path.join(root,'local.applescript');
 const local=initial.rules.map(r=>({...r,workflowVersion:1,workflow:[{id:'script',type:'appleScript',appleScript:{path:localPath,sha256:'a'.repeat(64)},confirmExternal:true}]}));
 assert.equal(sync.makeSnapshot(local).rules[0].workflow,undefined);assert.doesNotMatch(JSON.stringify(sync.makeSnapshot(local)),/local\.applescript/);
 const remote=sync.makeSnapshot([{...base,name:'remote revision'}],first.channel,first.revision);assert.equal(sync.buildPlan(local,remote,initial.sync).rows[0].status,'conflict');
 assert.deepEqual(sync.mergePlan(local,remote,initial.sync,{r:'local'}).rules[0].workflow,local[0].workflow);
});
test('mutable native Shortcuts authorization never travels in shared rule exports',()=>{
 const first=sync.makeSnapshot([base]),initial=sync.mergePlan([],first,{}),local=initial.rules.map(r=>({...r,workflowVersion:1,workflow:[{id:'shortcut',type:'macShortcut',shortcut:{name:'private-shortcut',id:'ABCDEF01-1234-4567-89AB-CDEF01234567'},confirmExternal:true,confirmMutable:true}]}));
 const payload=sync.makeSnapshot(local);assert.equal(payload.rules[0].workflow,undefined);assert.doesNotMatch(JSON.stringify(payload),/private-shortcut/);
 const newer=sync.makeSnapshot([{...base,name:'remote revision'}],first.channel,first.revision);assert.equal(sync.buildPlan(local,newer,initial.sync).rows[0].status,'conflict');
});
test('local Automator package authorization is stripped from rule synchronization',()=>{
 const first=sync.makeSnapshot([base]),initial=sync.mergePlan([],first,{}),local=initial.rules.map(r=>({...r,workflowVersion:1,workflow:[{id:'auto',type:'automator',automator:{path:path.join(root,'private.workflow'),sha256:'a'.repeat(64)},confirmExternal:true}]}));
 const payload=sync.makeSnapshot(local);assert.equal(payload.rules[0].workflow,undefined);assert.doesNotMatch(JSON.stringify(payload),/private\.workflow/);
 const newer=sync.makeSnapshot([{...base,name:'remote revision'}],first.channel,first.revision);assert.equal(sync.buildPlan(local,newer,initial.sync).rows[0].status,'conflict');
});

test('standalone rename rule sync validates no overwrite or side effects, imports stopped and excludes private attempts',()=>{
 const r={id:'rename',name:'rename',enabled:true,sources:[root],action:'rename',conflictPolicy:'skip',renameTemplate:'new-{name}{ext}',renameAttemptId:'private-attempt'};
 const snapshot=sync.makeSnapshot([r]);assert.doesNotMatch(JSON.stringify(snapshot),/private-attempt/);assert.equal(snapshot.rules[0].action,'rename');assert.equal(sync.mergePlan([],snapshot,{}).rules[0].enabled,false);
 assert.throws(()=>sync.makeSnapshot([{...r,conflictPolicy:'overwrite'}]),/单一命名动作/);
 assert.throws(()=>sync.makeSnapshot([{...r,destination:root}]),/单一命名动作/);
});
