import React,{useState} from 'react';
import {useBackend} from '../backend.jsx';
const labels={same:'一致', 'incoming-only':'新增规则（停用）','remote-change':'对方更新（停用）','local-change':'本机更新，保留','local-only':'仅本机，保留','conflict':'双方冲突，需选择'};
export function RuleSyncPanel({onState,onMessage}){
 const backend=useBackend(),[plan,setPlan]=useState(null),[choices,setChoices]=useState({}),[busy,setBusy]=useState(false),[error,setError]=useState(''),[page,setPage]=useState(0),[showAll,setShowAll]=useState(false);
 const rows=plan?.rows.filter(r=>showAll||r.status!=='same')||[],pages=Math.max(1,Math.ceil(rows.length/12)),current=Math.min(page,pages-1);
 const ready=plan?.rows.every(row=>row.status!=='conflict'||['local','incoming'].includes(choices[row.id]));
 async function perform(fn){if(busy)return;setBusy(true);setError('');try{await fn();}catch(e){setError(e.message||String(e));}finally{setBusy(false);}}
 return <article className="panel">
  <div className="row"><div><h3>规则同步</h3><p>显式交换本地版本快照，规则路径与条件一起保存；不含历史、凭据、原生修改、外部应用或本机远端上传授权。不自动上传或传播删除。</p></div><div className="actions"><button disabled={busy} onClick={()=>perform(async()=>{const r=await backend.ruleSyncExport();if(r){onState?.(r.state);onMessage?.('已保存新的同步快照：'+r.file);}})}>导出新快照</button><button disabled={busy} onClick={()=>perform(async()=>{const r=await backend.ruleSyncPreview();if(r){setPlan(r);setPage(0);setChoices({});}})}>预览同步</button></div></div>
  {error&&<p role="alert" className="recovery-warning">{error}</p>}
  {plan&&<div>
   <p>同步组 {plan.channel.slice(0,8)} · {plan.newChannel?'新同步组（会保留本机规则）':'已有同步组'} · {plan.rows.length}条</p>
   {plan.diverged&&<p className="recovery-warning">快照不是当前版本的直接后继，变化的同编号规则需人工解决冲突。</p>}
   <p>新增和选择采用的规则先停用，核对本机目录与动作后自行启用。保留本机顺序；新增按快照顺序追加。</p>
   <label className="check"><input type="checkbox" checked={showAll} onChange={e=>{setShowAll(e.target.checked);setPage(0);}}/>显示内容一致的规则</label>
   {rows.slice(current*12,(current+1)*12).map(row=><div className="rule-card" key={row.id}><strong>{labels[row.status]||row.status} · {row.incoming?.name||row.local?.name||row.id}</strong>
    {[[row.local,'本机'],[row.incoming,'快照']].map(([r,label])=><p key={label} className="path">{label}：{r?r.name+' · '+(r.sources.join('、')||'无来源')+' → '+(r.destination||'未指定')+' · '+r.hash:'无'}</p>)}
    {row.local?.localScript&&<p className="recovery-warning">本机此规则另有本机操作或外部授权；采用快照版本会移除该授权，保留本机版本则不变。</p>}
    {row.status==='conflict'&&<label>解决冲突<select value={choices[row.id]||''} onChange={e=>setChoices(prev=>({...prev,[row.id]:e.target.value}))}><option value="">请选择</option><option value="local">保留本机版本（包括本机未保留此规则）</option><option value="incoming">采用快照版本，先停用</option></select></label>}
   </div>)}
   {!rows.length&&<p>规则内容没有变化。</p>}
   <div className="preview-pager"><button disabled={current===0} onClick={()=>setPage(current-1)}>上一页</button><span>{current+1} / {pages}</span><button disabled={current+1>=pages} onClick={()=>setPage(current+1)}>下一页</button></div>
   <div className="actions"><button disabled={busy} onClick={()=>setPlan(null)}>取消</button><button className="primary" disabled={busy||!ready} onClick={()=>perform(async()=>{const state=await backend.ruleSyncConfirm(plan.token,choices);onState?.(state);onMessage?.('同步完成；请核对新增或修改的停用规则');setPlan(null);})}>确认合并</button></div>
  </div>}
 </article>;
}
