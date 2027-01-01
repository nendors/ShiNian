const {fork,spawn}=require('node:child_process');
const path=require('node:path');
function stopProcess(child){if(!child||!child.pid||child._serviceClosed||child.exitCode!==null||child.signalCode!==null)return Promise.resolve();return process.platform==='win32'?new Promise(resolve=>{const killer=spawn('taskkill',['/pid',String(child.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});killer.once('error',()=>{child.kill();resolve();});killer.once('close',resolve);}):Promise.resolve().then(()=>{try{process.kill(-child.pid,'SIGKILL');}catch{child.kill();}});}
async function terminateProcess(child){if(!child)return;const exited=child._serviceClosed?Promise.resolve():new Promise(resolve=>child.once('close',resolve));await Promise.all([exited,stopProcess(child)]);}
class ProcessService{
  constructor(kind,options={},onProgress=()=>{},{idleMs=0,maxPending=256,queueTimeoutMs=10*60*1000}={}){if(!Number.isInteger(maxPending)||maxPending<1||maxPending>10000||!Number.isFinite(queueTimeoutMs)||queueTimeoutMs<0)throw Error('无效后台队列参数');this.maxPending=maxPending;this.queueTimeoutMs=queueTimeoutMs;this.idleMs=idleMs;this.pending=0;this.kind=kind;this.options=options;this.onProgress=onProgress;this.child=null;this.active=null;this.serial=0;this.epoch=0;this.tail=Promise.resolve();}
  start(){
    if(this.child)return;
    const child=fork(path.join(__dirname,'service-worker.cjs'),[],{serialization:'advanced',windowsHide:true,detached:process.platform!=='win32',env:{...process.env,ELECTRON_RUN_AS_NODE:'1',SHI_NIAN_SERVICE_WORKER:'1'},execArgv:[],stdio:['ignore','ignore','pipe','ipc']});this.child=child;
    child.on('message',message=>{
      if(message.event){this.onEvent?.(message.event);return;}
      const request=this.active;if(!request||message.id!==request.id||request.stopping)return;
      if(message.progress){request.reset();this.onProgress(...message.progress);request.progress?.(...message.progress);return;}
      if(message.error)this.finish(Object.assign(new Error(message.error.message),message.error));else this.finish(null,message.result);
    });
    let stderr='';child.stderr.on('data',data=>{stderr=(stderr+data).slice(-2000);});child.on('error',error=>{if(this.active)this.active.error=error;});
    child.once('close',async()=>{child._serviceClosed=true;if(this.child!==child)return;await this.stopping;this.child=null;this.onEvent?.({type:'service-exit'});this.finish(this.active?.error||Object.assign(new Error(stderr||'后台进程已退出'),{code:'SERVICE_EXIT'}));});
  }
  references(enabled){if(!this.child)return;this.child[enabled?'ref':'unref']();this.child.channel?.[enabled?'ref':'unref']?.();this.child.stderr?.[enabled?'ref':'unref']?.();}
  finish(error,result){const request=this.active;if(!request)return;this.active=null;clearTimeout(request.timer);this.references(false);error?request.reject(error):request.resolve(result);}
  scheduleIdle(){
    clearTimeout(this.idleTimer);
    if(!this.idleMs||this.pending||!this.child)return;
    this.idleTimer=setTimeout(()=>{
      if(this.pending||!this.child)return;
      // Only durable, non-watching services opt in.
      const retirement=this.tail.then(()=>{if(!this.pending&&!this.active&&this.child)return this.close();});
      this.tail=retirement.catch(()=>{});
    },this.idleMs);this.idleTimer.unref?.();
  }
  call(method,args=[],{timeout=30000,progress}={}){
    // Bound active + pending requests. Expiry only applies before start;
    // active writes still use their existing progress timeout/recovery path.
    if(this.pending>=this.maxPending)return Promise.reject(Object.assign(Error('后台任务队列已满，新请求未执行'),{code:'SERVICE_QUEUE_FULL'}));
    clearTimeout(this.idleTimer);this.pending++;
    const epoch=this.epoch,queued={args,progress,expired:null,timer:null};args=null;progress=null;
    let rejectWaiting;const waiting=new Promise((_,reject)=>{rejectWaiting=reject;});
    if(this.queueTimeoutMs>0){queued.timer=setTimeout(()=>{queued.expired=Object.assign(Error('后台请求等待超时，未执行'),{code:'SERVICE_QUEUE_TIMEOUT'});queued.args=null;queued.progress=null;rejectWaiting(queued.expired);},this.queueTimeoutMs);queued.timer.unref?.();}
    const operation=this.tail.then(()=>new Promise((resolve,reject)=>{
      clearTimeout(queued.timer);
      if(queued.expired){reject(queued.expired);return;}
      if(epoch!==this.epoch){queued.args=null;queued.progress=null;reject(Object.assign(new Error('后台服务已关闭，旧请求已取消'),{code:'SERVICE_CLOSED'}));return;}
      this.start();this.references(true);const request={id:++this.serial,resolve,reject,progress:queued.progress};
      request.reset=()=>{clearTimeout(request.timer);request.timer=setTimeout(()=>{request.stopping=true;request.error=Object.assign(new Error(`${this.kind} 长时间没有进展，后台操作已终止，可稍后重试`),{code:'FILE_TIMEOUT'});this.onProgress('后台操作超时，正在终止进程，等待系统释放文件…',{phase:'waiting-system'});this.stop();},timeout);};
      this.active=request;request.reset();const failed=error=>{if(error&&this.active===request){request.stopping=true;request.error=Object.assign(error,{code:'SERVICE_EXIT'});this.stop();}};try{this.child.send({id:request.id,kind:this.kind,options:this.options,method,args:queued.args},failed);}catch(error){failed(error);}finally{queued.args=null;queued.progress=null;}
    }));const completed=operation.finally(()=>{clearTimeout(queued.timer);queued.args=null;queued.progress=null;this.pending--;this.scheduleIdle();});this.tail=completed.catch(()=>{});const response=Promise.race([completed,waiting]);response.catch(()=>{});return response;
  }
  stop(){this.stopping=stopProcess(this.child);}
  async close(){clearTimeout(this.idleTimer);this.epoch++;const child=this.child;if(!child)return;const exited=child._serviceClosed?Promise.resolve():new Promise(resolve=>child.once('close',resolve));this.stop();await Promise.all([exited,this.stopping]);}
}
module.exports={ProcessService,terminateProcess};
