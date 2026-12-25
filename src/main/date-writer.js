const {spawn}=require('node:child_process');
const path=require('node:path');
const readline=require('node:readline');
class WindowsDateWriter{
  constructor(){this.child=null;this.pending=new Map();this.serial=0;this.tail=Promise.resolve();}
  start(){
    if(this.child)return;
    const command=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    const child=spawn(command,['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(__dirname,'platform/windows/normalize-dates.ps1')],{windowsHide:true,stdio:['pipe','pipe','pipe']});this.child=child;
    let stderr='';child.stderr.on('data',data=>{stderr=(stderr+data).slice(-3000);});
    readline.createInterface({input:child.stdout}).on('line',line=>{
      let value;try{value=JSON.parse(line);}catch{return;}
      const request=this.pending.get(value.id);if(!request)return;
      if(value.type==='progress'){request.progress?.(value.done);return;}
      clearTimeout(request.timer);this.pending.delete(value.id);value.type==='result'?request.resolve(value.results||[]):request.reject(new Error(value.error||'日期写入失败'));
    });
    child.on('error',error=>this.fail(error));child.on('exit',()=>{if(this.child===child){this.child=null;this.fail(new Error(stderr||'日期辅助进程已结束'));}});
    child.stdin.on('error',error=>this.fail(error));
  }
  fail(error){for(const request of this.pending.values()){clearTimeout(request.timer);request.reject(error);}this.pending.clear();}
  write(entries,progress){
    const operation=this.tail.then(()=>{this.start();const id=++this.serial;return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{this.child?.kill();this.child=null;this.fail(Object.assign(new Error('日期写入超过 120 秒，本次迁移已暂停'),{code:'FILE_TIMEOUT'}));},120000);this.pending.set(id,{resolve,reject,timer,progress});this.child.stdin.write(JSON.stringify({id,entries})+'\n');});});
    this.tail=operation.catch(()=>{});return operation;
  }
  close(){const child=this.child;this.child=null;child?.stdin.end();child?.kill();this.fail(new Error('应用正在退出'));}
}
module.exports={WindowsDateWriter};
