'use strict';
const active=new Map();let shuttingDown=false;
function cancelled(){return Object.assign(Error('用户取消动作链等待，保留已完成的操作与恢复证据'),{code:'WORKFLOW_WAIT_CANCELLED'});}
function waitFor(id,deadline,progress=()=>{}){
 if(shuttingDown)throw cancelled();
 if(typeof id!=='string'||active.has(id)||!Number.isFinite(deadline)||deadline>Date.now()+301000)throw Error('动作链等待登记无效');
 return new Promise((resolve,reject)=>{
  let timer,finished=false;
  const finish=error=>{if(finished)return;finished=true;clearTimeout(timer);active.delete(id);error?reject(error):resolve();};
  active.set(id,()=>finish(cancelled()));
  const tick=()=>{if(finished)return;const remaining=Math.max(0,deadline-Date.now());if(!remaining){finish();return;}try{progress(remaining);}catch(error){finish(error);return;}if(!finished)timer=setTimeout(tick,Math.min(1000,remaining));};
  tick();
 });
}
function cancelWait(id){const stop=active.get(id);if(!stop)return false;stop();return true;}
function cancelAll(stopFuture=false){if(stopFuture)shuttingDown=true;for(const stop of [...active.values()])stop();}
module.exports={waitFor,cancelWait,cancelAll};
