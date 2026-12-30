(function(root){
  const pinyin=typeof require==='function'?require('./pinyin-search'):root.PinyinSearch;
  function isPending(item){return !item.resolvedAt&&(item.verificationPending||item.duplicates?.length&&item.skipped);}
  function needsRecovery(item){return Boolean(item?.retainedTarget||item?.pendingTrash||item?.pendingRecycle?.length||item?.workflowRunId||item?.continuationFrom||item?.copyRecovery?.id||item?.retireRecoveries?.length);}
  function openRecovery(item){return Boolean(item&&!item.resolvedAt&&!item.undoneAt&&(item.pendingTrash||item.pendingRecycle?.length||item.retainedTarget||['partial','blocked','history-pending'].includes(item.workflowStatus)||isPending(item)&&needsRecovery(item)||item.error&&(item.copyRecovery?.id||item.retireRecoveries?.length||item.continuationFrom||item.renameAttemptId||item.copyAttemptId)));}
  function canDeleteRetry(item){return Boolean(item?.id && item.source && item.retryExhausted && isPending(item)&&!openRecovery(item));}
  function pendingKey(source){return /^[A-Za-z]:[\\/]|^\\\\/.test(source)?source.replace(/\\/g,'/').toLowerCase():source;}
  function pendingOverview(history,{autoRetry=true,paused=false,key=pendingKey}={}){
    const grouped=new Map();
    for(const item of history)if(item.source&&(isPending(item)||openRecovery(item))){const k=key(item.source);if(!grouped.has(k))grouped.set(k,[]);grouped.get(k).push(item);}
    const result={total:grouped.size,automatic:0,manual:0,recovery:0,retryable:0,closable:0,dispositions:new Map(),sources:[]};
    for(const [k,rows] of grouped){const h=rows[0];let phase;
      if(rows.some(openRecovery))phase='recovery';
      else if(autoRetry!==false&&h.verificationPending&&!h.retryExhausted&&Number.isFinite(h.retryAfter))phase='automatic';
      else phase='manual';
      result[phase]++;result.dispositions.set(k,phase);
      // One current task per source; any older unresolved recovery overrides
      // a newer retry. Keep historical rows available in Activity History.
      const representative=phase==='recovery'?rows.find(openRecovery):h;
      result.sources.push({key:k,phase,latest:h,representative,recordCount:rows.length,
        recoveryCount:rows.filter(openRecovery).length,
        retryable:phase!=='recovery'&&Boolean(h.verificationPending),
        batchRetryable:phase!=='recovery'&&Boolean(h.verificationPending)&&Number(h.retryAttempts||0)<3,
        canClose:phase!=='recovery'&&canDeleteRetry(h),
        duplicateReview:phase!=='recovery'&&Boolean(h.duplicates?.length&&h.skipped&&!h.resolvedAt)});
      if(phase!=='recovery'){result.closable++;if(h.verificationPending&&Number(h.retryAttempts||0)<3)result.retryable++;}
    }
    return result;
  }
  function archiveDateDescription(item,formatDate=value=>new Date(value).toLocaleDateString()){
    const label=({filename:'名称年份优先',exif:'使用照片拍摄日期',modified:'使用较早的修改日期',created:'使用创建日期'})[item.dateSource]||'历史日期记录';
    return `归档日期：${formatDate(item.date)} · ${label}${item.dateNormalization?.creationUnsupported>0?' · 系统不支持写创建日期，已按文件名年份归档':''}`;
  }
  function pending(history,key=source=>source){const sources=new Map();for(const item of history)if(isPending(item)&&item.source){const id=key(item.source);if(!sources.has(id))sources.set(id,{source:item.source,rules:item.rules??!item.verificationPending});}return [...sources.values()];}
  function matches(item,filter){return filter==='all'||filter==='todo'&&(isPending(item)||openRecovery(item))||filter==='review'&&!item.resolvedAt&&item.duplicates?.length&&item.skipped||filter==='error'&&!!item.error||filter==='undone'&&!!item.undoneAt||filter==='success'&&(item.target||item.trashed)&&!item.error&&!item.skipped&&!item.undoneAt;}
  function summary(items){const files=items.filter(item=>!item.taskOnly);return{total:files.length,success:files.filter(item=>(item.target||item.trashed)&&!item.error&&!item.skipped).length,pending:files.filter(item=>isPending(item)||openRecovery(item)).length,failed:files.filter(item=>item.error).length,skipped:files.filter(item=>item.skipped).length,recycled:files.reduce((count,item)=>count+(item.recycledDuplicates?.length||0),0)};}
  function stamp(items,task){const result=items.length?items:[{id:task.id+'-empty',taskOnly:true,time:new Date().toISOString()}];const totals=summary(result);for(const item of result){item.taskId=task.id;item.taskLabel=task.label;item.taskStartedAt=task.startedAt;item.taskSummary=totals;}return result;}
  function searchMatches(item,query){const text=String(query||'').trim();return !text||[item.source,item.target,item.replacement,item.rule,item.taskLabel,item.keyword,item.error,item.skipped].some(value=>typeof value==='string'&&pinyin.matches(value,text));}
  function dayKey(value){const date=new Date(value);return Number.isFinite(date.getTime())?`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`:'';}
  function activity(history){const counts=new Map(),seen=new Set();for(const [index,item] of history.entries()){const id=item.taskId||`legacy-${item.id||index}`;if(seen.has(id))continue;seen.add(id);const day=dayKey(item.taskStartedAt||item.time);if(day)counts.set(day,(counts.get(day)||0)+1);}return counts;}
  function group(history,filter='all',query='',day=''){
    const groups=new Map();
    for(const item of history){const id=item.taskId||'legacy';let task=groups.get(id);if(!task){task={id,label:item.taskLabel||(id==='legacy'?'旧版历史记录':'整理任务'),time:item.taskStartedAt||item.time,items:[],savedSummary:item.taskSummary};groups.set(id,task);}task.items.push(item);}
    return [...groups.values()].map(task=>({...task,summary:summary(task.items),visible:task.items.filter(item=>!item.taskOnly&&matches(item,filter)&&searchMatches(item,query)&&(!day||dayKey(item.taskStartedAt||item.time)===day))})).filter(task=>filter==='all'&&!String(query).trim()&&!day||task.visible.length||day&&filter==='all'&&!String(query).trim()&&task.items.some(item=>item.taskOnly&&dayKey(item.taskStartedAt||item.time)===day));
  }
  const api={group,stamp,summary,isPending,needsRecovery,openRecovery,pendingOverview,pendingKey,canDeleteRetry,archiveDateDescription,pending,matches,searchMatches,dayKey,activity};if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.HistoryModel=api;
})(globalThis);
