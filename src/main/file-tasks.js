const {randomUUID}=require('node:crypto');
class FileTasks {
  constructor(onChange = () => {}) { this.onChange = onChange; this.tail = Promise.resolve(); this.waiting = 0; this.active = null; this.tasks=[];this.current=null;this.lastProgressAt=0;this.suspended=false; }
  status() { return { busy: this.active !== null || this.waiting > 0, active: this.active, waiting: this.waiting, tasks:this.tasks.map(task=>({...task,progress:task.progress?{...task.progress}:null})) }; }
  update(progress){
    if(!this.current)return false;const phase=this.current.progress?.phase;this.current.progress={...this.current.progress,...progress};
    if(phase!==this.current.progress.phase||Date.now()-this.lastProgressAt>=100){this.lastProgressAt=Date.now();this.onChange(this.status());return true;}return false;
  }
  cancel(id){
    const task=this.tasks.find(item=>item.id===id);
    if(!task||task.state!=='queued'||task.cancelled)return false;
    task.cancelled=true;this.waiting--;this.tasks.splice(this.tasks.indexOf(task),1);this.onChange(this.status());return true;
  }
  suspendIfIdle(){if(this.suspended||this.status().busy)return false;this.suspended=true;return true;}
  resume(){this.suspended=false;}
  run(operation, label = '整理文件', details={}) {
    if(this.suspended)return Promise.reject(Object.assign(Error('应用正在准备更新，暂不接受新文件任务'),{code:'UPDATE_PREPARING'}));
    const task={id:randomUUID(),label,scope:details.scope||'',source:details.source||'',state:'queued',createdAt:Date.now(),startedAt:null,progress:null};this.tasks.push(task);
    this.waiting++; this.onChange(this.status());
    const result = this.tail.then(async () => {
      if(task.cancelled)throw Object.assign(new Error('任务已取消'),{code:'TASK_CANCELLED'});
      this.waiting--; this.active = label;this.current=task;task.state='running';task.startedAt=Date.now();this.lastProgressAt=0; this.onChange(this.status());
      try { return await operation(); }
      finally { this.active = null;this.current=null;this.tasks.splice(this.tasks.indexOf(task),1); this.onChange(this.status()); }
    });
    this.tail = result.catch(() => {});
    return result;
  }
}
module.exports = { FileTasks };
