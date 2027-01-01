'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {ConfigStore}=require('../../src/main/config-store');
const {FileTasks}=require('../../src/main/file-tasks');
const {runConfigWrite,configurationPending}=require('../../src/main/config-write');

test('policy fence begins before queued write and persists serialized changes without losing already recorded history',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-config-barrier-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const file=path.join(dir,'settings.json'),store=new ConfigStore(file);await store.load();await store.save();
 const tasks=new FileTasks();let release;const active=tasks.run(async()=>{await new Promise(r=>release=r);store.config.history.unshift({id:'completed-file',source:'synthetic'});await store.save();},'已开始的事务');
 await Promise.resolve();const first=runConfigWrite(store,tasks,async persist=>{store.applyRuleUpdate({destination:path.join(dir,'destination')});await persist();});
 const second=runConfigWrite(store,tasks,async persist=>{store.applyRuleUpdate({paused:true});await persist();});
 assert.equal(configurationPending(store),true);assert.notEqual(store.config.destination,path.join(dir,'destination'));
 release();await active;await first;await second;assert.equal(configurationPending(store),false);
 const disk=JSON.parse(await fs.readFile(file,'utf8'));assert.equal(disk.destination,path.join(dir,'destination'));assert.equal(disk.paused,true);assert.equal(disk.history[0].id,'completed-file');
});
test('uncertain policy save freezes future configuration without rolling back an already completed history entry',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-config-freeze-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const file=path.join(dir,'settings.json'),store=new ConfigStore(file);await store.load();store.config.history.push({id:'record',source:'fixture'});await store.save();const before=await fs.readFile(file);
 const tasks=new FileTasks();let notified=0;const oldSave=store.save.bind(store);
 store.save=async()=>{throw Error('injected disk persistence uncertainty');};
 await assert.rejects(runConfigWrite(store,tasks,async persist=>{store.applyRuleUpdate({destination:path.join(dir,'unconfirmed')});await persist();},{onFrozen:()=>notified++}),{code:'CONFIG_SAVE_UNCERTAIN'});
 assert.equal(configurationPending(store),false);assert.equal(store.recoveryBlocked,true);assert.equal(store.config.paused,true);assert.equal(notified,1);assert.equal(store.config.history[0].id,'record');assert.deepEqual(await fs.readFile(file),before);
 store.save=oldSave;
 await assert.rejects(runConfigWrite(store,tasks,async()=>assert.fail('no subsequent write')),{code:'CONFIG_BLOCKED'});
 await assert.rejects(store.save(),/原配置未覆盖/);assert.deepEqual(await fs.readFile(file),before);
});
test('pre-persistence validation failure and queue cancellation release the fence without freezing valid configuration',async()=>{
 const store={config:{paused:false},recoveryBlocked:false,save:async()=>{}};const tasks=new FileTasks();
 await assert.rejects(runConfigWrite(store,tasks,async()=>{throw Error('invalid rule');}),/invalid rule/);
 assert.equal(configurationPending(store),false);assert.equal(store.recoveryBlocked,false);
 let release;const active=tasks.run(()=>new Promise(r=>release=r),'active');await Promise.resolve();
 const rejected=runConfigWrite(store,tasks,async()=>assert.fail('cancelled operation'));const id=tasks.status().tasks.find(t=>t.state==='queued').id;
 assert.equal(configurationPending(store),true);assert.equal(tasks.cancel(id),true);await assert.rejects(rejected,{code:'TASK_CANCELLED'});assert.equal(configurationPending(store),false);assert.equal(store.recoveryBlocked,false);release();await active;
});

test('a previously admitted later file task is barred at queue head after uncertain settings persistence',async()=>{
 const store={config:{paused:false},recoveryBlocked:false,save:async()=>{throw Error('uncertain');}};
 const tasks=new FileTasks(()=>{},{beforeStart:()=>{if(store.recoveryBlocked)throw Object.assign(Error('frozen'),{code:'CONFIG_BLOCKED'});}});
 let attempted=false;
 const change=runConfigWrite(store,tasks,async persist=>{store.config.paused=false;await persist();});
 const later=tasks.run(()=>{attempted=true;},'previously admitted file mutation');
 await assert.rejects(change,{code:'CONFIG_SAVE_UNCERTAIN'});await assert.rejects(later,{code:'CONFIG_BLOCKED'});
 assert.equal(attempted,false);assert.equal(store.recoveryBlocked,true);assert.equal(tasks.status().busy,false);
});
