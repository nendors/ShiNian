'use strict';

// Serialize policy changes alongside normal file transactions. The pending
// fence is raised at acceptance, not when the task reaches the head, so
// old rules cannot start further effects while a user-requested policy
// change waits. Already isolated/published file effects retain their normal
// durable completion or recovery path.
function configurationPending(store){return Number(store.pendingPolicyWrites||0)>0;}
function runConfigWrite(store,tasks,operation,{label='保存应用设置',policy=true,onFrozen=()=>{}}={}){
  if(store.recoveryBlocked)return Promise.reject(Object.assign(Error('配置或历史等待核验，已暂停写入'),{code:'CONFIG_BLOCKED'}));
  if(policy)store.pendingPolicyWrites=Number(store.pendingPolicyWrites||0)+1;
  const release=()=>{if(policy)store.pendingPolicyWrites=Math.max(0,Number(store.pendingPolicyWrites||0)-1);};
  let result;
  try{
    result=tasks.run(async()=>{
      if(store.recoveryBlocked)throw Object.assign(Error('配置或历史等待核验，已暂停写入'),{code:'CONFIG_BLOCKED'});
      // A failed save may have reached disk before the archive commit
      // acknowledgment. Never blindly roll back an in-memory object or
      // overwrite the uncertain disk state. Freeze mutations, preserve all
      // history and recovery evidence, and demand reload/reconciliation.
      async function persist(){
        try{await store.save();}
        catch(error){
          store.recoveryBlocked=true;
          store.config.paused=true;
          store.config.configWarning='设置保存结果未确认，已暂停整理及写入。请先保留原始配置和恢复资料，重新启动核对。';
          try{store.onPaused?.();}catch{}
          try{onFrozen();}catch{}
          const wrapped=Object.assign(Error('设置保存结果未确认，已暂停整理；原始配置、历史及恢复资料保留：'+(error?.message||String(error))),{code:'CONFIG_SAVE_UNCERTAIN',cause:error});
          throw wrapped;
        }
      }
      return operation(persist);
    },label);
  }catch(error){release();throw error;}
  return Promise.resolve(result).finally(release);
}
module.exports={configurationPending,runConfigWrite};
