'use strict';
const path=require('node:path');
const {Worker}=require('node:worker_threads');

const DEFAULT_TIMEOUT_MS=1000;
const DEFAULT_WAIT_MS=5000;
const MAX_QUEUE=64;
const regexError=(code,message)=>Object.assign(new Error(message),{code});

class RuleRegexService{
  constructor({timeoutMs=DEFAULT_TIMEOUT_MS,startTimeoutMs=10000,waitMs=DEFAULT_WAIT_MS,maxQueue=MAX_QUEUE,workerFile=path.join(__dirname,'rule-regex-worker.js')}={}){
    this.timeoutMs=timeoutMs;this.startTimeoutMs=startTimeoutMs;this.waitMs=waitMs;this.maxQueue=maxQueue;this.workerFile=workerFile;
    this.worker=null;this.active=null;this.queue=[];this.stopping=null;this.closed=false;this.serial=0;
  }

  test(pattern,input){return this.request(pattern,input,'test');}
  capture(pattern,input){return this.request(pattern,input,'capture');}
  request(pattern,input,mode){
    if(this.closed)return Promise.reject(regexError('RULE_REGEX_SERVICE','文件名正则服务已停止'));
    if(typeof pattern!=='string'||pattern.length>256||typeof input!=='string'||input.length>4096){
      return Promise.reject(regexError('RULE_REGEX_INVALID','文件名正则或名称超出支持长度'));
    }
    if(this.queue.length>=this.maxQueue)return Promise.reject(regexError('RULE_REGEX_QUEUE','文件名正则等待队列已满，已保留源项目'));
    return new Promise((resolve,reject)=>{
      const job={id:++this.serial,pattern,input,mode,resolve,reject};
      job.waitTimer=setTimeout(()=>{
        const at=this.queue.indexOf(job);
        if(at<0)return;
        this.queue.splice(at,1);
        reject(regexError('RULE_REGEX_QUEUE','文件名正则等待超时，已保留源项目'));
      },this.waitMs);
      this.queue.push(job);this.drain();
    });
  }

  start(){
    const worker=new Worker(this.workerFile,{resourceLimits:{maxOldGenerationSizeMb:64,maxYoungGenerationSizeMb:16,stackSizeMb:4}});
    this.worker=worker;worker.ready=false;
    worker.on('message',result=>{
      if(this.worker!==worker)return;
      // 'online' only means the thread started; wait for its actual protocol
      // readiness. Cold-start scheduling has a separate bounded budget.
      if(result?.ready===true) {
        if(!worker.ready) {
          worker.ready=true;
          if(this.active?.waitingForWorker)this.dispatch(worker,this.active);
        }
        return;
      }
      if(!this.active||result.id!==this.active.id)return;
      if(result.error)this.finish(regexError(result.code||'RULE_REGEX_SERVICE','文件名正则无法执行：'+result.error));
      else if(typeof result.matched==='boolean'&&this.active.mode==='capture'){if(!Array.isArray(result.captures)||result.captures.length>16||result.captures.some(e=>!Array.isArray(e)||e.length!==2||typeof e[0]!=='string'||typeof e[1]!=='string'||e[0].length>32||e[1].length>240))this.stop(regexError('RULE_REGEX_SERVICE','捕获结果格式无效'));else this.finish(null,{matched:result.matched,captures:result.captures});}
      else if(typeof result.matched==='boolean')this.finish(null,result.matched);
      else this.stop(regexError('RULE_REGEX_SERVICE','文件名正则服务返回无效结果'));
    });
    worker.on('error',()=>{if(this.worker===worker)this.stop(regexError('RULE_REGEX_SERVICE','文件名正则服务异常，已保留源项目'));});
    worker.on('exit',code=>{if(this.worker===worker){this.worker=null;this.finish(regexError('RULE_REGEX_SERVICE','文件名正则服务提前结束（'+code+'）'));}});
    return worker;
  }

  settle(error,result){
    const job=this.active;if(!job)return;
    this.active=null;clearTimeout(job.timer);clearTimeout(job.waitTimer);
    error?job.reject(error):job.resolve(result);
  }

  finish(error,result){
    this.settle(error,result);
    if(!this.queue.length)this.worker?.unref();
    this.drain();
  }

  drain(){
    if(this.closed||this.stopping||this.active||!this.queue.length)return;
    const job=this.queue.shift();clearTimeout(job.waitTimer);this.active=job;
    try{
      const worker=this.worker||this.start();worker.ref();
      if(worker.ready)this.dispatch(worker,job);
      else{
        // Cold process scheduling/initialization is not part of the expression
        // execution budget, but it also cannot wait forever.
        job.waitingForWorker=true;
        job.timer=setTimeout(()=>this.stop(regexError('RULE_REGEX_SERVICE','文件名正则服务启动超时，已保留源项目')),this.startTimeoutMs);
      }
    }catch{this.stop(regexError('RULE_REGEX_SERVICE','文件名正则服务无法启动，已保留源项目'));}
  }

  dispatch(worker,job){
    clearTimeout(job.timer);job.waitingForWorker=false;
    // Terminate the worker, wait for actual exit, and only then allow another
    // expression to run.
    job.timer=setTimeout(()=>this.stop(regexError('RULE_REGEX_TIMEOUT','文件名正则执行超时，已保留源项目；请简化表达式后重试')),this.timeoutMs);
    try{worker.postMessage({id:job.id,pattern:job.pattern,input:job.input,mode:job.mode});}
    catch{this.stop(regexError('RULE_REGEX_SERVICE','文件名正则服务无法通信，已保留源项目'));}
  }

  stop(error){
    if(this.stopping)return this.stopping;
    const worker=this.worker;this.worker=null;
    this.settle(error);
    this.stopping=Promise.resolve().then(()=>worker?.terminate()).catch(()=>{this.closed=true;const failed=regexError('RULE_REGEX_SERVICE','文件名正则服务无法停止，已保留源项目');for(const job of this.queue){clearTimeout(job.waitTimer);job.reject(failed);}this.queue=[];}).finally(()=>{this.stopping=null;this.drain();});
    return this.stopping;
  }

  async close(){
    this.closed=true;
    const error=regexError('RULE_REGEX_SERVICE','文件名正则服务已停止');
    for(const job of this.queue){clearTimeout(job.waitTimer);job.reject(error);}
    this.queue=[];
    await this.stop(error);
  }
}

const defaultService=new RuleRegexService();
module.exports={RuleRegexService,defaultService};
