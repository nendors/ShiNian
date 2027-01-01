const {createReadStream}=require('node:fs');
const {spawn}=require('node:child_process');
const readline=require('node:readline');
const path=require('node:path');
function timeoutError(file){return Object.assign(new Error(`文件长时间没有读取或复制进展，已暂停并保留源文件：${file}`),{code:'FILE_TIMEOUT',path:file});}
function readStream(file,{idleMs=30000,open=createReadStream,...options}={}){
  const stream=open(file,options);let timer;
  const reset=()=>{clearTimeout(timer);timer=setTimeout(()=>stream.destroy(timeoutError(file)),idleMs);};
  reset();stream.on('data',reset);stream.once('close',()=>clearTimeout(timer));stream.once('end',()=>clearTimeout(timer));return stream;
}
function isolatedCopy(source,target,{idleMs=30000,progress=()=>{},script=path.join(__dirname,'copy-worker.cjs')}={}){
  return new Promise((resolve,reject)=>{
    const env={...process.env};if(process.versions.electron)env.ELECTRON_RUN_AS_NODE='1';
    const child=spawn(process.execPath,[script,source,target],{env,windowsHide:true,stdio:['ignore','pipe','pipe']});let timer,error,complete=false,stderr='';
    const reset=()=>{clearTimeout(timer);timer=setTimeout(()=>{error=timeoutError(source);child.kill();},idleMs);};reset();
    child.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-3000);});
    readline.createInterface({input:child.stdout}).on('line',line=>{
      let value;try{value=JSON.parse(line);}catch{return;}
      if(error)return;reset();if(value.type==='progress')progress(value);else if(value.type==='done')complete=true;else if(value.type==='error')error=Object.assign(new Error(value.message),{code:value.code,path:value.path||source});
    });
    child.once('error',reason=>{error=reason;});
    // Never roll back a destination while a timed-out process can still write it.
    child.once('close',code=>{clearTimeout(timer);error?reject(error):complete&&code===0?resolve():reject(new Error(stderr||'文件复制进程异常结束'));});
  });
}
class CopyService{
  constructor(){this.child=null;this.active=null;this.serial=0;this.tail=Promise.resolve();}
  references(value){if(!this.child)return;this.child[value?'ref':'unref']();for(const stream of [this.child.stdin,this.child.stdout,this.child.stderr])stream[value?'ref':'unref']?.();}
  start(){
    if(this.child)return;const env={...process.env};if(process.versions.electron)env.ELECTRON_RUN_AS_NODE='1';
    const child=spawn(process.execPath,[path.join(__dirname,'copy-worker.cjs'),'--server'],{env,windowsHide:true,stdio:['pipe','pipe','pipe']});this.child=child;
    let stderr='';child.stderr.on('data',data=>{stderr=(stderr+data).slice(-3000);});
    readline.createInterface({input:child.stdout}).on('line',line=>{
      let value;try{value=JSON.parse(line);}catch{return;}const request=this.active;if(!request||value.id!==request.id||request.stopping)return;
      if(value.type==='progress'){request.reset();request.progress(value);return;}
      this.finish(value.type==='done'?null:Object.assign(new Error(value.message||'复制失败'),{code:value.code,path:value.path}),value.result);
    });
    child.on('error',error=>{if(this.active)this.active.error=error;});child.stdin.on('error',error=>{if(this.active)this.active.error=error;child.kill();});
    child.once('close',()=>{if(this.child!==child)return;this.child=null;this.finish(this.active?.error||new Error(stderr||'复制进程已结束'));});
  }
  finish(error,result){const request=this.active;if(!request)return;this.active=null;clearTimeout(request.timer);this.references(false);error?request.reject(error):request.resolve(result);}
  copy(source,target,{idleMs=30000,progress=()=>{},exclusive=false,expectedSource=null}={}){
    const operation=this.tail.then(()=>new Promise((resolve,reject)=>{
      this.start();this.references(true);const request={id:++this.serial,resolve,reject,progress,stopping:false};
      request.reset=()=>{clearTimeout(request.timer);request.timer=setTimeout(()=>{request.stopping=true;request.error=timeoutError(source);this.child?.kill();},idleMs);};
      this.active=request;request.reset();this.child.stdin.write(JSON.stringify({id:request.id,source,target,exclusive:exclusive===true,expectedSource})+'\n');
    }));this.tail=operation.catch(()=>{});return operation;
  }
  close(){this.child?.kill();}
}
const service=new CopyService();
function copy(source,target,options={}){return options.script?isolatedCopy(source,target,options):service.copy(source,target,options);}
module.exports={readStream,copy,timeoutError,close:()=>service.close()};
