const {isPending,canDeleteRetry}=require('../shared/task-history');
const {pathKey,samePath}=require('../shared/path-key');
const MAX_ATTEMPTS=5;
function retryable(error){if(error.code==='SOURCE_CLEANUP_FAILED')return false;return ['FILE_CHANGED','FILE_TIMEOUT','SERVICE_EXIT','SERVICE_CLOSED','EBUSY','EACCES','EPERM','EAGAIN','ETIMEDOUT','ENOENT'].includes(error.code)||/sharing violation|used by another process|access.*denied|正在使用|另一个进程|拒绝访问/i.test(error.message||'');}
function schedule(history,results,automatic=false,now=Date.now(),maxAttempts=MAX_ATTEMPTS){
  const limit=Math.max(1,Math.min(20,Number(maxAttempts)||MAX_ATTEMPTS));
  for(const result of results){
    const previous=result.source?history.find(item=>item.source&&samePath(item.source,result.source)&&isPending(item)):null;
    if(result.verificationPending){
      result.retryAttempts=automatic?(previous?.retryAttempts||0)+1:0;
      result.retryExhausted=Boolean(result.retainedTarget||result.continuationFrom)||result.retryAttempts>=limit;
      result.retryAfter=result.retryExhausted?null:now+Math.min(300000,30000*2**result.retryAttempts);
    }else if(result.source&&(result.error||result.skipped&&result.skipped!=='已位于目标目录')){
      // A permanent error or changed rule needs manual attention; don't keep
      // selecting an older pending record forever.
      for(const old of history)if(old.source&&samePath(old.source,result.source)&&isPending(old)){old.retryExhausted=true;old.retryAfter=null;old.retryLastError=result.error||result.skipped;}
    }
  }
}
function due(history,now=Date.now(),limit=10,eligible=()=>true){
  const seen=new Set(),items=[];
  for(const item of history)if(isPending(item)&&item.source){
    const key=pathKey(item.source);
    if(seen.has(key))continue;
    seen.add(key);
    if(eligible(item)&&!item.retryExhausted&&Number.isFinite(item.retryAfter)&&item.retryAfter<=now){items.push({source:item.source,rules:item.rules??!item.verificationPending});if(items.length>=limit)break;}
  }
  return items;
}
function initialize(history,now=Date.now()){for(const item of history)if(item.verificationPending&&!item.resolvedAt&&!item.retryExhausted){item.retryAttempts||=0;item.retryAfter=Math.max(Number(item.retryAfter)||0,now+30000);}}
function deleteExhausted(history,id,now=new Date().toISOString()){
  if(!id||!(typeof id==='string'||typeof id==='number'&&Number.isFinite(id)))throw Error('无效的待办记录标识');
  const index=history.findIndex(item=>item.id===id);
  const selected=history[index];
  // The renderer's snapshot can be older than this serialized file task:
  // an earlier retry may have completed in the meantime. Never mutate a
  // different/newer record or reopen a handled record on a repeated click.
  if(!selected)return {history,status:'not-found',closedCount:0};
  if(history.some((item,position)=>position!==index&&item.id===id))return {history,status:'state-changed',closedCount:0};
  if(!isPending(selected))return {history,status:'already-handled',closedCount:0};
  if(!canDeleteRetry(selected))return {history,status:'state-changed',closedCount:0};
  // Older pending records would become eligible for retry again after closure.
  // Keep newer records, successful history and unrelated sources unchanged.
  let closedCount=0;
  const updated=history.map((item,position)=>{
    if(position<index||!isPending(item)||!item.source||!samePath(item.source,selected.source))return item;
    closedCount++;
    return {...item,resolvedAt:now,resolution:'用户关闭待办；保留历史记录',retryExhausted:true,retryAfter:null};
  });
  return {history:updated,status:'closed',closedCount};
}
// Batch actions operate on latest pending records. A partial transaction is
// never retried/closed merely because its retry count is high.
function needsRecovery(item){return Boolean(item.retainedTarget||item.pendingTrash||item.pendingRecycle?.length||item.workflowRunId||item.continuationFrom||item.copyRecovery?.id||item.retireRecoveries?.length);}
function manualPending(history){
  const groups=new Map();for(const h of history)if(isPending(h)&&h.source){const k=pathKey(h.source);if(!groups.has(k))groups.set(k,[]);groups.get(k).push(h);}
  return [...groups.values()].filter(rows=>rows[0].verificationPending&&!rows.some(needsRecovery)&&Number(rows[0].retryAttempts||0)<3).map(rows=>rows[0]);
}
function closeRepeated(history,now=new Date().toISOString()){
  const groups=new Map();for(const h of history)if(isPending(h)&&h.source){const k=pathKey(h.source);if(!groups.has(k))groups.set(k,[]);groups.get(k).push(h);}
  const eligible=new Set();let blocked=0;
  for(const [k,rows] of groups)if(Number(rows[0].retryAttempts||0)>=3){if(rows.some(needsRecovery)){blocked++;continue;}eligible.add(k);}
  let closedCount=0;const updated=history.map(h=>{
    if(!isPending(h)||!h.source||!eligible.has(pathKey(h.source)))return h;
    closedCount++;return {...h,resolvedAt:now,resolution:'用户批量终止三次以上失败待办；保留原文件与历史',retryExhausted:true,retryAfter:null};
  });
  return {history:updated,closedCount,sourceCount:eligible.size,blocked};
}
module.exports={needsRecovery,manualPending,closeRepeated,retryable,schedule,due,initialize,deleteExhausted,MAX_ATTEMPTS};
