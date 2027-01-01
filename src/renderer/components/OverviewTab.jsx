import React,{useMemo,useState} from 'react';
import {ActivityHeatmap} from './ActivityHeatmap.jsx';
import HistoryModel from '../../shared/task-history.js';

const EMPTY_HISTORY=[];
export function OverviewTab({state,taskState,message,activityDay,pendingStatus,onSelectActivityDay,onDropFiles,onPickDestination,onResetDestination,onOpenRules,onOpenHistory,onOpenManual,onOpenRecovery,onPreview,previewPending,onTogglePause}){
  const [dragging,setDragging]=useState(false);
  const history=state.history||EMPTY_HISTORY;
  const {count,recent}=useMemo(()=>({count:history.filter(h=>(h.target||h.trashed)&&!h.error&&!h.skipped&&!h.undoneAt).length,recent:history.filter(h=>!h.taskOnly).slice(0,4)}),[history]);
  const pending=pendingStatus.manual+pendingStatus.recovery;
  const running=taskState?.tasks?.find(t=>t.state==='running'),busy=!!taskState?.busy;
  const progress=running?.progress;
  const ratio=Number.isFinite(progress?.processed)&&progress.total>0?Math.max(0,Math.min(1,progress.processed/progress.total)):null;
  const onDrop=e=>{e.preventDefault();setDragging(false);onDropFiles(Array.from(e.dataTransfer.files));};
  return <>
    <div className="workspace-metrics">
      <article className="metric"><span>已完成整理</span><strong id="count">{count}</strong><small>全部已保存记录</small><button className="metric-link" onClick={onOpenHistory}>查看活动 →</button></article>
      <article className="metric"><span>监控目录</span><strong id="watchCount">{state.watches?.length||0}</strong><small>{state.rules?.filter(r=>r.enabled).length||0} 条规则启用</small><button className="metric-link" onClick={onOpenRules}>管理规则 →</button></article>
      <article className={`metric ${pending?'metric-attention':''}`}><span>需要你处理</span><strong>{pending}</strong><small>自动等待 {pendingStatus.automatic} · 人工 {pendingStatus.manual} · 恢复 {pendingStatus.recovery}</small><button className="metric-link" onClick={onOpenManual}>进入人工处理 →</button></article>
      <article className="metric"><span>自动化状态</span><strong id="status" className="metric-status">{state.paused?'已暂停':'运行中'}</strong><small>{busy?'有任务正在执行':'后台任务空闲'}</small><button className="metric-link" onClick={onTogglePause}>{state.paused?'启用自动化':'暂停自动化'} →</button></article>
    </div>
    <div className="workspace-grid">
      <article className="panel workspace-drop-panel">
        <div className="section-label"><div><h2>手动整理</h2><p>按归档日期处理，文件夹整体保留。</p></div><span className="system-chip">本地处理</span></div>
        <div id="drop" className={`drop workspace-drop${dragging?' drag':''}`} onDragOver={e=>{e.preventDefault();setDragging(true)}} onDragLeave={()=>setDragging(false)} onDrop={onDrop}>
          <svg viewBox="0 0 32 32" width="32" height="32" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 10a2 2 0 0 1 2-2h7l3 3h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><path d="M16 3v13m-5-5 5 5 5-5"/></svg>
          <strong>{dragging?'松开加入任务':'拖放文件或文件夹'}</strong><small>{dragging?'按当前归档设置执行（不是预览）':'拖放即按已保存设置加入整理队列'}</small>
        </div>
        <div className="workspace-destination"><div><label htmlFor="destination">归档位置</label><p id="destination" className="path" title={state.destination||''}>{state.destination||'原文件所在目录（默认）'}</p></div><div className="actions"><button id="destinationPick" onClick={onPickDestination}>选择目录</button><button id="destinationReset" onClick={onResetDestination}>恢复默认</button></div></div>
      </article>
      <article className="panel workspace-command">
        <div className="section-label"><div><h2>任务控制</h2><p>先预览，再确认实际整理。</p></div><span className={`system-chip ${busy?'chip-active':''}`}>{busy?'执行中':'空闲'}</span></div>
        <div className="task-current" role="status"><strong>{busy?(running?.label||taskState.active||'正在准备任务'):'当前没有运行任务'}</strong><p>{busy?(progress?.message||message):'需要检查规则效果时，可先运行只读预览。'}</p>{busy&&ratio!==null&&<progress max="1" value={ratio}/>}<small>{taskState?.waiting?taskState.waiting+' 项排队':''}</small></div>
        <button className="primary workspace-primary" onClick={onPreview}>{previewPending?'查看预览进度':'只读预览规则'}</button>
        <div className="workspace-quick"><button onClick={onOpenRules}>编辑自动化规则</button><button onClick={onOpenHistory}>查看执行记录</button><button onClick={onOpenRecovery}>事务恢复中心</button></div>
      </article>
    </div>
    <div className="workspace-grid workspace-lower">
      <article className="panel workspace-recent">
        <div className="section-label"><div><h2>最近活动</h2><p>按最新记录显示真实结果。</p></div><button className="btn-ghost" onClick={onOpenHistory}>全部 →</button></div>
        {!recent.length?<div className="empty workspace-empty">暂无整理记录</div>:recent.map((h,i)=><div key={h.id||i} className="workspace-record"><span className={`record-chip ${h.error?'record-error':h.verificationPending&&!h.resolvedAt?'record-warning':h.skipped?'record-muted':'record-ok'}`}>{h.error?'失败':h.verificationPending&&!h.resolvedAt?'待办':h.undoneAt?'撤销':h.skipped?'跳过':'成功'}</span><div><strong title={h.source}>{String(h.source||'整理任务').split(/[\\/]/).pop()}</strong><small>{h.target||h.error||h.skipped||'操作记录'}</small></div></div>)}
      </article>
      <ActivityHeatmap history={history} today={HistoryModel.dayKey(new Date())} selected={activityDay} onSelect={onSelectActivityDay}/>
    </div>
  </>;
}
