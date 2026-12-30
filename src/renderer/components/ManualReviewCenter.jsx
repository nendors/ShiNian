import React,{useLayoutEffect,useRef,useState} from 'react';
import {useBackend} from '../backend.jsx';
import {createManualReviewSummaryReader,manualReviewSummaryCalls} from '../../shared/manual-review-summary.mjs';
export const MANUAL_TABS=['manual','manual-pending','names','versions','recovery'];
export function ManualReviewNav({tab,onNavigate}){
 return <nav className="manual-review-nav" aria-label="人工处理分类">
  {[['manual','待处理概览'],['manual-pending','失败与待办'],['names','文件整理'],['recovery','文件安全与恢复']].map(([id,label])=><button key={id} data-tab={id==='manual'?'manual-overview':id} type="button" className={tab===id||id==='names'&&tab==='versions'?'primary':'btn-ghost'} aria-current={tab===id||id==='names'&&tab==='versions'?'page':undefined} onClick={()=>onNavigate(id)}>{label}</button>)}
 </nav>;
}
const EMPTY_METRICS=Object.freeze({});
function ManualReviewCenterContent({hidden,state,pendingStatus,onNavigate}){
 const backend=useBackend(),[metrics,setMetrics]=useState(EMPTY_METRICS),[checking,setChecking]=useState(false),[checkedAt,setCheckedAt]=useState(null);
 const reader=useRef(null);if(!reader.current)reader.current=createManualReviewSummaryReader();
 const epoch=useRef(0),lifetimeBusy=useRef(false);
 // Counts are deliberately optional and momentary. Do not start expensive
 // history-wide status reads when visiting the landing page, on each state
 // broadcast, or when navigating between the actual review workspaces.
 useLayoutEffect(()=>{epoch.current++;setMetrics(EMPTY_METRICS);setCheckedAt(null);return()=>{epoch.current++;};},[hidden,backend,state.history,state.nameReviewEnabled,state.versionReviewEnabled]);
 async function check(){
  if(hidden||lifetimeBusy.current)return;
  lifetimeBusy.current=true;setChecking(true);setMetrics(EMPTY_METRICS);setCheckedAt(null);
  const id=++epoch.current,current=()=>id===epoch.current;
  try{
   const done=await reader.current.read(manualReviewSummaryCalls(backend,{names:state.nameReviewEnabled!==false,versions:state.versionReviewEnabled!==false}),{current,publish:(key,value)=>setMetrics(m=>({...m,[key]:value}))});
   if(done&&current())setCheckedAt(new Date());
  }finally{lifetimeBusy.current=false;setChecking(false);}
 }
 const label=(k,enabled=true)=>{
  if(!enabled)return '已关闭';
  const v=metrics[k];return v===undefined?(checking?'核验中…':'待核验'):v.count===null?'暂不可核实':String(v.count)+(v.more?'+':'');
 };
 const rows=[
  ['manual-pending','需要人工决定',pendingStatus.manual+' 个来源','自动重试用尽、已关闭自动重试或重复证据需人工处理。','核验原因，必要时重试或一键关闭可安全关闭的待办。','查看待办'],
  ['names','文件整理','名称：'+label('names',state.nameReviewEnabled!==false)+' · 版本：'+label('versions',state.versionReviewEnabled!==false),'需要改名、清理编号后缀或比较疑似版本。','在同一工作台预览名称、比较两份内容并安全保留。','进入文件整理'],
  ['recovery','中断与残留目录','事务：'+label('recovery')+' · '+pendingStatus.recovery+' 个关联来源','存在未确认事务或安全临时目录。','查看安全建议，只有已核验空残留可清理；保留原件。','检查与恢复'],
 ];
 return <section id="manual" className={'tab'+(hidden?' hidden':'')}>
  <div className="section-head"><div><h2>有哪些事情需要你决定？</h2><p>这一页集中列出需要人工处理的项目。历史记录不等于当前待办。</p></div><button className="btn-ghost" disabled={checking} onClick={check}>{checking?'正在核验数量…':'按需核验数量'}</button></div>
  <div className="panel manual-automatic-summary"><strong>自动处理中：{pendingStatus.automatic} 个待办来源</strong><p>{state.paused?'自动化当前暂停，恢复后按计划处理；':'文件占用或正在写入时自动退避重试；'}有原目录身份记录、双重核验确已不存在且无恢复数据的待办会在空闲时关闭；旧记录或未知位置保留核验。</p></div>
  <div className="manual-review-grid">{rows.map(([id,title,count,reason,action,button])=><article className="panel manual-review-card" key={id}><div className="row"><h3>{title}</h3><strong className="system-chip">{count}</strong></div><p><b>为什么：</b>{reason}</p><p><b>下一步：</b>{action}</p><button type="button" className="primary" onClick={()=>onNavigate(id)}>{button}</button></article>)}</div>
  <p className="muted" role="status">{checkedAt?'数量为 '+checkedAt.toLocaleTimeString()+' 的核验快照，文件可能已变化；':'进入具体工作台即按当前文件状态核验，无需先核验数量；'}只显示本地整理历史的候选；选择指定文件夹后可补充未归档文件。缺失文件不再冒充可处理的候选；系统回收站和恢复记录保留。</p>
 </section>;
}

export const ManualReviewCenter=React.memo(ManualReviewCenterContent);
