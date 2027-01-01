const {test}=require('node:test');
const assert=require('node:assert/strict');
const {FileTasks}=require('../../src/main/file-tasks');
test('并发请求按提交顺序串行处理，每个调用收到自己的结果',async()=>{
  const states=[],order=[];let release;
  const blocked=new Promise(resolve=>{release=resolve;});
  const tasks=new FileTasks(state=>states.push(state));let active=0,maxActive=0;
  const operation=async(id,wait=false)=>{active++;maxActive=Math.max(maxActive,active);order.push(id);if(wait)await blocked;active--;return id;};
  const first=tasks.run(()=>operation('first',true),'first');
  await Promise.resolve();
  const second=tasks.run(()=>operation('second'),'second'),third=tasks.run(()=>operation('third'),'third');
  assert.equal(tasks.status().waiting,2);assert.equal(tasks.status().active,'first');release();
  assert.deepEqual(await Promise.all([first,second,third]),['first','second','third']);assert.deepEqual(order,['first','second','third']);assert.equal(maxActive,1);assert.equal(tasks.status().busy,false);assert.ok(states.some(s=>s.waiting===2));
});
test('一次核验失败不会阻断后续请求，运行状态最终恢复空闲',async()=>{
  const tasks=new FileTasks();const first=tasks.run(async()=>{throw new Error('文件发生变化');});const second=tasks.run(async()=>42);
  await assert.rejects(first,/文件发生变化/);assert.equal(await second,42);assert.deepEqual(tasks.status(),{busy:false,active:null,waiting:0,tasks:[]});
});
test('任务快照包含阶段、当前文件与排队信息，结束后移出进行中列表',async()=>{
  const queue=new FileTasks();let release;const hold=new Promise(resolve=>{release=resolve;});
  const first=queue.run(async()=>{queue.update({phase:'verification',message:'核验中',source:'a.txt',processed:1,total:3});await hold;},'扫描',{scope:'3 项'});await Promise.resolve();
  const second=queue.run(async()=>{},'预览规则');const snapshot=queue.status();assert.equal(snapshot.tasks.length,2);assert.equal(snapshot.tasks[0].state,'running');assert.equal(snapshot.tasks[0].progress.source,'a.txt');assert.equal(snapshot.tasks[1].state,'queued');
  snapshot.tasks[0].progress.source='tampered';assert.equal(queue.status().tasks[0].progress.source,'a.txt');release();await Promise.all([first,second]);assert.equal(queue.status().tasks.length,0);
});

test('bounded queue rejects overflow and cancellation releases queued work before active finishes',async()=>{
 const tasks=new FileTasks(()=>{},{maxQueued:2,queueTimeoutMs:0});let release;let ran=false;
 const gate=new Promise(r=>release=r);const first=tasks.run(()=>gate,'active');await Promise.resolve();
 const second=tasks.run(()=>{ran=true;},'queued1'),third=tasks.run(()=>42,'queued2');
 await assert.rejects(tasks.run(()=>{ran=true;},'overflow'),{code:'TASK_QUEUE_FULL'});
 const id=tasks.status().tasks.find(x=>x.label==='queued1').id;assert.equal(tasks.cancel(id),true);
 await assert.rejects(second,{code:'TASK_CANCELLED'});assert.equal(tasks.waiting,1);assert.equal(ran,false);assert.equal(tasks.status().active,'active');
 const fourth=tasks.run(()=>43,'queued3');release();await first;assert.equal(await third,42);assert.equal(await fourth,43);assert.equal(tasks.status().busy,false);
});
test('queue timeout never starts expired work and does not interrupt the active write',async()=>{
 const tasks=new FileTasks(()=>{},{maxQueued:2,queueTimeoutMs:25});let release,ran=false;
 const first=tasks.run(()=>new Promise(r=>release=r),'active');await Promise.resolve();
 const expired=tasks.run(()=>{ran=true;},'wait');await new Promise(r=>setTimeout(r,40));
 await assert.rejects(expired,{code:'TASK_QUEUE_TIMEOUT'});assert.equal(ran,false);assert.equal(tasks.status().active,'active');release();await first;assert.equal(tasks.status().busy,false);
});
