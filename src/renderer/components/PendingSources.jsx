import React,{useMemo,useState,useEffect} from 'react';
import HistoryModel from '../../shared/task-history.js';

const labels={manual:'需要人工',automatic:'自动等待',recovery:'需要恢复',all:'全部'};
const pageLimit=30;

// Status comes exclusively from the saved pending history, not a promise
// that the path is currently on disk. Every action uses existing IPC gates.
export function PendingSources({summary,paused,disabled,onRetry,onClose,onReview,onRecovery,onHistory}){
 const [filter,setFilter]=useState('manual'),[query,setQuery]=useState(''),[page,setPage]=useState(0),[active,setActive]=useState(null);
 const entries=useMemo(()=>summary.sources.filter(row=>(filter==='all'||row.phase===filter)&&
   (HistoryModel.searchMatches(row.latest,query)||HistoryModel.searchMatches(row.representative,query))),[summary.sources,filter,query]);
 useEffect(()=>setPage(0),[filter,query]);
 const pages=Math.max(1,Math.ceil(entries.length/pageLimit)),current=Math.min(page,pages-1);
 const unavailable=disabled||active!==null;
 async function perform(key,task){if(unavailable)return;setActive(key);try{await task();}finally{setActive(null);}}
 return <section className="panel pending-sources" aria-label="按文件显示当前待办">
  <div className="section-head"><div><h3>当前待办 · 每个来源只显示一次</h3><p>以下是已保存的处理状态；不是文件仍存在的证明。已关闭的记录仍可在活动记录中查看。</p></div><button className="btn-ghost" onClick={onHistory}>查看完整历史</button></div>
  <div className="filter-pills" aria-label="当前待办分类">{['manual','automatic','recovery','all'].map(key=><button type="button" key={key} aria-pressed={filter===key} className={'filter-pill'+(filter===key?' active':'')} onClick={()=>setFilter(key)}>{labels[key]}（{summary[key==='all'?'total':key]}）</button>)}</div>
  <div className="history-search-row"><input aria-label="搜索当前待办来源" type="search" placeholder="搜索文件名、路径或失败原因" value={query} onChange={e=>setQuery(e.target.value)}/>{query&&<button type="button" onClick={()=>setQuery('')}>清空</button>}</div>
  <p role="status" className="muted">{entries.length} 个来源{filter==='automatic'&&paused?' · 自动化已暂停，恢复后按计划处理':''}</p>
  {!entries.length&&<p className="empty">此分类没有待处理来源。</p>}
  {entries.slice(current*pageLimit,(current+1)*pageLimit).map(row=>{
   const h=row.representative,last=row.latest,issue=h.verificationIssues?.[0],code=issue?.code||'';
   const reason=issue?.reason||h.retryLastError||h.error||h.skipped||h.cleanupWarning||h.trashWarning||'待核验的处理记录';
   const next=row.phase==='recovery'?'先核对原件和恢复副本；不重试、不关闭这项事务。':row.phase==='automatic'?(paused?'暂停中；恢复自动化后等待重试。':'由程序按计划自动核验，无需重复操作。'):row.duplicateReview?'比较重复证据后选择处理方式。':['EBUSY','EACCES','EPERM'].includes(code)?'文件可能被占用或权限不足；恢复访问后再核验。':code==='ENOENT'?'文件可能已移走；使用仅清理失效待办进行核实。':last.retryExhausted?'自动重试已停止，可以关闭待办或核对后手动重试。':'核对失败原因后再处理。';
   return <article key={row.key} className="pending-source-card" data-pending-phase={row.phase}><div className="row"><strong title={last.source}>{String(last.source).split(/[\\/]/).pop()}</strong><span className={'system-chip '+(row.phase==='recovery'?'chip-paused':'')}>{labels[row.phase]}</span></div>
    <small title={last.source}>{last.source}</small>
    <p>{reason}</p><p>{next}</p><small>{row.recordCount} 条未处理记录{row.recoveryCount?' · '+row.recoveryCount+' 条恢复证据':''} · 最近重试 {Number(last.retryAttempts||0)} 次{last.time?' · '+new Date(last.time).toLocaleString():''}</small>
    {row.phase==='recovery'?<div className="actions"><button className="primary btn-sm" onClick={onRecovery}>进入恢复中心</button></div>:row.phase==='manual'&&<div className="actions">
     {row.retryable&&last.id&&<button className="btn-sm" disabled={unavailable} onClick={()=>perform(row.key,()=>onRetry(last.id))}>重试核验</button>}
     {row.duplicateReview&&last.id&&<button className="btn-sm" disabled={unavailable} onClick={()=>onReview(last)}>核实重复</button>}
     {row.canClose&&last.id&&<button className="btn-sm btn-ghost" disabled={unavailable} onClick={()=>perform(row.key,()=>onClose(last.id))}>关闭重试待办</button>}
    </div>}
   </article>;
  })}
  {pages>1&&<div className="preview-pager"><button disabled={current===0} onClick={()=>setPage(current-1)}>上一页</button><span>{current+1} / {pages}</span><button disabled={current+1>=pages} onClick={()=>setPage(current+1)}>下一页</button></div>}
 </section>;
}
