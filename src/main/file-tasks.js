'use strict';
const {randomUUID}=require('node:crypto');

// A single writer queue remains the safety boundary. Pending functions are
// held explicitly rather than in a promise chain; cancellation/expiry releases
// their closures immediately. Active transactions are never force-cancelled.
class FileTasks {
  constructor(onChange=()=>{}, {maxQueued=64,queueTimeoutMs=30*60*1000,beforeStart=()=>{}}={}) {
    if(!Number.isInteger(maxQueued)||maxQueued<1||maxQueued>10000||!Number.isFinite(queueTimeoutMs)||queueTimeoutMs<0)throw Error('无效任务队列参数');
    if(typeof beforeStart!=='function')throw Error('无效任务执行门禁');this.beforeStart=beforeStart;
    this.onChange=onChange;this.maxQueued=maxQueued;this.queueTimeoutMs=queueTimeoutMs;
    this.queue=[];this._running=null;this.active=null;this.lastProgressAt=0;this.suspended=false;this.scheduled=false;
  }
  get waiting(){return this.queue.length;}
  // Expose only current metadata, as older callers use current.id/label for
  // durable history. The queued closures are never included in status/IPC.
  get current(){return this._running?.task||null;}
  status(){
    const tasks=[...(this.current?[this.current]:[]),...this.queue.map(entry=>entry.task)];
    return {busy:this.active!==null||this.waiting>0,active:this.active,waiting:this.waiting,tasks:tasks.map(task=>({...task,progress:task.progress?{...task.progress}:null}))};
  }
  update(progress){
    if(!this.current)return false;const task=this.current,phase=task.progress?.phase;task.progress={...task.progress,...progress};
    if(phase!==task.progress.phase||Date.now()-this.lastProgressAt>=100){this.lastProgressAt=Date.now();this.onChange(this.status());return true;}return false;
  }
  removeQueued(id,code,message){
    const i=this.queue.findIndex(entry=>entry.task.id===id);
    if(i<0)return false;
    const [entry]=this.queue.splice(i,1);
    clearTimeout(entry.timer);entry.operation=null;
    entry.reject(Object.assign(new Error(message),{code}));this.onChange(this.status());
    return true;
  }
  cancel(id){return this.removeQueued(id,'TASK_CANCELLED','任务已取消');}
  suspendIfIdle(){if(this.suspended||this.status().busy)return false;this.suspended=true;return true;}
  resume(){this.suspended=false;}
  schedule(){
    if(this.scheduled||this.current||!this.queue.length)return;
    this.scheduled=true;
    queueMicrotask(()=>{this.scheduled=false;this.startNext();});
  }
  startNext(){
    if(this.current||!this.queue.length)return;
    const entry=this.queue.shift(),task=entry.task;
    clearTimeout(entry.timer);this._running=entry;this.active=task.label;task.state='running';task.startedAt=Date.now();this.lastProgressAt=0;this.onChange(this.status());
    (async()=>{
      let value,error,failed=false;
      const operation=entry.operation;entry.operation=null;
      try{this.beforeStart(task);value=await operation();}catch(e){failed=true;error=e;}
      finally{this._running=null;this.active=null;this.onChange(this.status());}
      if(failed)entry.reject(error);else entry.resolve(value);
      this.schedule();
    })();
  }
  run(operation,label='整理文件',details={}){
    if(this.suspended)return Promise.reject(Object.assign(Error('应用正在准备更新，暂不接受新文件任务'),{code:'UPDATE_PREPARING'}));
    if(typeof operation!=='function')return Promise.reject(Error('无效任务'));
    if(this.queue.length>=this.maxQueued)return Promise.reject(Object.assign(Error('任务排队已满，未执行新任务；请等待当前任务完成后再试'),{code:'TASK_QUEUE_FULL'}));
    const task={id:randomUUID(),label,scope:details.scope||'',source:details.source||'',state:'queued',createdAt:Date.now(),startedAt:null,progress:null,allowFrozenRead:details.allowFrozenRead===true};
    let entry;const result=new Promise((resolve,reject)=>{entry={task,operation,resolve,reject,timer:null};});
    // Like the old tail's catch, avoid an unhandled rejection during early
    // cancellation while preserving rejection to the original caller.
    result.catch(()=>{});
    if(this.queueTimeoutMs>0){
      entry.timer=setTimeout(()=>this.removeQueued(task.id,'TASK_QUEUE_TIMEOUT','任务等待超时，尚未执行，原文件保留；请重新提交'),this.queueTimeoutMs);
      entry.timer.unref?.();
    }
    this.queue.push(entry);this.onChange(this.status());this.schedule();
    return result;
  }
}
module.exports={FileTasks};
