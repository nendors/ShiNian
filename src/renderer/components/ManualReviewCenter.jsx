import React,{useEffect,useState} from 'react';
import {useBackend} from '../backend.jsx';
export const MANUAL_TABS=['manual','manual-pending','names','versions','recovery'];
export function ManualReviewNav({tab,onNavigate}){
 return <nav className="manual-review-nav" aria-label="人工处理分类">
  {[['manual','待处理概览'],['manual-pending','失败与待办'],['names','命名整理'],['versions','版本整理'],['recovery','文件安全与恢复']].map(([id,label])=><button key={id} data-tab={id==='manual'?'manual-overview':id} type="button" className={tab===id?'primary':'btn-ghost'} aria-current={tab===id?'page':undefined} onClick={()=>onNavigate(id)}>{label}</button>)}
 </nav>;
}
export function ManualReviewCenter({hidden,state,pendingCount,onNavigate}){
 const backend=useBackend(),[metrics,setMetrics]=useState({}),[refresh,setRefresh]=useState(0);
 useEffect(()=>{
  if(hidden)return;let alive=true;setMetrics({});
  const calls=[['names',()=>backend.nameReviewList({scope:'history',mode:'suggested',limit:1}),r=>r.total],['versions',()=>backend.versionReviewList({scope:'history',limit:1}),r=>r.total],['recovery',()=>backend.recoveryList({limit:25,includeCompleted:false}),r=>r.transactions.length+r.invalid.length]];
  for(const [key,call,read] of calls)Promise.resolve().then(call).then(r=>{if(alive)setMetrics(m=>({...m,[key]:read(r),[key+'More']:!!r.nextCursor}));}).catch(()=>{if(alive)setMetrics(m=>({...m,[key]:null}));});
  return()=>{alive=false;};
 },[hidden,backend,state.history,refresh]);
 const label=k=>metrics[k]===null?'暂不可核实':metrics[k]===undefined?'核验中…':String(metrics[k])+(metrics[k+'More']?'+':'');
 const rows=[
  ['manual-pending','失败、占用或待核实',pendingCount+' 个来源','文件占用、变化、重复或规则无法处理。','查看原因、重试，或关闭三次失败的待办。','查看失败待办'],
  ['names','文件名需要整理',label('names')+' 项','文件名称不明确或含编号后缀。','查看内容预览，选择建议名称或手动命名。','整理名称'],
  ['versions','文件有多个版本',label('versions')+' 组','同目录或历史中发现疑似版本。','选择保留的一个版本，确认后其余移入回收站。','整理版本'],
  ['recovery','中断与残留目录',label('recovery')+' 项','存在未确认事务或安全临时目录。','查看安全建议，只有已核验空残留可清理；保留原件。','检查与恢复'],
 ];
 return <section id="manual" className={'tab'+(hidden?' hidden':'')}>
  <div className="section-head"><div><h2>有哪些事情需要你决定？</h2><p>这一页集中列出需要人工处理的项目。历史记录不等于当前待办。</p></div><button className="btn-ghost" onClick={()=>setRefresh(x=>x+1)}>重新核验</button></div>
  <div className="manual-review-grid">{rows.map(([id,title,count,reason,action,button])=><article className="panel manual-review-card" key={id}><div className="row"><h3>{title}</h3><strong className="system-chip">{count}</strong></div><p><b>为什么：</b>{reason}</p><p><b>下一步：</b>{action}</p><button type="button" className="primary" onClick={()=>onNavigate(id)}>{button}</button></article>)}</div>
  <p className="muted">只显示本地整理历史的候选；选择指定文件夹后可补充未归档文件。缺失文件不再冒充可处理的候选；系统回收站和恢复记录保留。</p>
 </section>;
}
