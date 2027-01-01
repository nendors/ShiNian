import React,{useState,useLayoutEffect,useRef} from 'react';
import {useBackend} from '../backend.jsx';
const size=n=>n>=1048576?(n/1048576).toFixed(2)+' MB':Math.round(n/1024)+' KB';
function VersionReviewTabContent({hidden,state,shared,onRename}){
 const {query,scope,revision,reads,scanning,onScanInfo,onBusy,onChanged}=shared; const backend=useBackend(),[crossDirectory,setCrossDirectory]=useState(false),[notice,setNotice]=useState(''),[list,setList]=useState(null),[selected,setSelected]=useState(null),[ids,setIds]=useState([]),[result,setResult]=useState(null),[keepId,setKeepId]=useState(''),[groupPlan,setGroupPlan]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const seq=useRef(0),context=useRef(0),operationBusy=useRef(false);
 const enabled=state.versionReviewEnabled!==false;
 function clearSelection(){context.current++;setSelected(null);setIds([]);setResult(null);setKeepId('');setGroupPlan(null);setError('');}
 async function load(offset=0,s=scope,c=crossDirectory){
  const id=++seq.current,epoch=context.current;
  try{const current=()=>id===seq.current&&epoch===context.current;const r=await reads.submit(()=>backend.versionReviewList({query,offset,limit:20,scope:s,crossDirectory:c}),current);if(r&&current()){setList(r);onScanInfo(r.scanInfo||null);}}
  catch(e){if(id===seq.current&&epoch===context.current)setError(e.message);}
 }
 function reload(offset=0){if(hidden||operationBusy.current||!enabled)return;clearSelection();setList(null);return load(offset);}
 // Boundary changes invalidate pending read/prepare responses before the
 // next paint; a late compare/plan must never reappear in a different review.
 useLayoutEffect(()=>{
  seq.current++;clearSelection();setList(null);
  const timer=!hidden&&enabled&&!scanning?setTimeout(()=>load(0),180):null;
  return ()=>{clearTimeout(timer);seq.current++;context.current++;};
 },[hidden,query,scope,crossDirectory,enabled,backend,revision,scanning]);
 useLayoutEffect(()=>{onBusy(busy);},[busy,onBusy]);
 const pick=group=>{if(hidden||operationBusy.current||!enabled)return;context.current++;setSelected(group);setIds(group.items.slice(0,2).map(x=>x.id));setResult(null);setKeepId('');setGroupPlan(null);setError('');};
 const changeId=(n,value)=>{if(hidden||operationBusy.current||!enabled)return;context.current++;setIds(prev=>prev.map((v,i)=>i===n?value:v));setResult(null);setGroupPlan(null);};
 async function operation(task,apply,{confirmed=false}={}){
  if(hidden||operationBusy.current||!enabled)return;
  const epoch=context.current;operationBusy.current=true;setBusy(true);setError('');
  const current=()=>epoch===context.current;
  try{const response=await task();if(current()||confirmed)await apply(response,current);}
  catch(e){if(current())setError(String(e?.message||e).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,''));else if(confirmed)setNotice('已提交的版本回收操作未确认，请在历史或恢复中心核对；不自动重试。');}
  finally{operationBusy.current=false;setBusy(false);}
 }
 async function compare(){
  if(!selected||!ids[0]||!ids[1]||ids[0]===ids[1]||hidden||operationBusy.current||!enabled)return;
  const [left,right]=ids;setResult(null);setGroupPlan(null);
  await operation(()=>backend.versionReviewCompare(left,right,true),r=>setResult(r));
 }
 async function details(){
  if(!result?.detailsDeferred||!result.comparisonId||busy||scanning)return;
  const id=result.comparisonId;
  await operation(()=>backend.versionReviewDetails(id),r=>setResult(prev=>prev?.comparisonId===id?{...prev,...r}:prev));
 }
 async function keepCompared(side){
  if(!selected||!result?.comparisonId||result.sameObject||result.keepUnavailableReason||hidden||operationBusy.current||!enabled)return;
  const comparisonId=result.comparisonId;setResult(null);setGroupPlan(null);
  await operation(()=>backend.versionReviewKeepCompared(comparisonId,side),async(r,current)=>{
   setNotice('保留 '+r.keep+'。'+(r.recycled.length?'已将对侧版本移入系统回收站。':'对侧版本尚未确认回收。')+(r.pending.length?' 待恢复中心核对。':'')+(r.warning?' '+r.warning:''));
   if(current()){clearSelection();setList(null);}onChanged();
  },{confirmed:true});
 }
 async function prepareGroup(){
  if(!selected||selected.truncated||!keepId||!selected.items.some(x=>x.id===keepId)||busy||scanning||hidden||!enabled)return;
  setGroupPlan(null);setResult(null);
  await operation(()=>backend.versionReviewKeepPrepare(selected.key,keepId,scope,crossDirectory),r=>setGroupPlan(r));
 }
 async function confirmGroup(){
  if(!groupPlan||busy||scanning||hidden||!enabled)return;
  const id=groupPlan.planId;setGroupPlan(null);
  await operation(()=>backend.versionReviewKeepConfirm(id),async(r,current)=>{
   setNotice('保留 '+r.keep+'。已确认回收 '+r.recycled.length+' 项；待恢复核验 '+r.pending.length+' 项；未处理 '+r.remaining.length+' 项。'+(r.warning?' '+r.warning:''));
   if(current()){clearSelection();setList(null);}onChanged();
  },{confirmed:true});
 }
 return <section id="versions" className={`tab${hidden?' hidden':''}`}>
  <div className="section-head"><div><h2>文件版本整理</h2><p>比较两件可直接保留指定件；整组保留需查看完整回收清单后再次确认。</p></div><button disabled={busy||!enabled} onClick={()=>reload()}>刷新</button></div>

  {notice&&<p role="status">{notice}</p>}
  <div className="name-review-grid"><article className="panel version-review-list">
    <label className="check"><input type="checkbox" checked={crossDirectory} disabled={busy||scanning||!enabled} onChange={e=>setCrossDirectory(e.target.checked)}/> 跨目录同基名版本线索</label><p role="status">{list?.total??'—'} 组{crossDirectory?'跨目录':'同目录'}疑似版本</p>{Boolean(list?.missingCount||list?.unknownCount)&&<p role="status">已排除 {list.missingCount||0} 个当前不存在的文件；{list.unknownCount||0} 个暂不可核实，仍保留记录。</p>}
    {!list&&!error&&enabled&&<p role="status" className="empty">正在核验候选列表（仅文件状态）…</p>}{list&&!list.groups?.length&&<p className="empty">暂无疑似版本组；命名线索并不等于同一内容。</p>}
    {list?.groups?.map(g=><button type="button" key={g.key} disabled={busy||!enabled} className={`name-candidate ${selected?.key===g.key?'selected':''}`} onClick={()=>pick(g)}><strong>{g.baseName} · {g.candidateCount||g.items.length} 个候选</strong><small>{g.folder}</small></button>)}
    {list&&<div className="preview-pager"><button disabled={!list.offset||busy||!enabled} onClick={()=>reload(Math.max(0,list.offset-20))}>上一页</button><button disabled={list.nextOffset==null||busy||!enabled} onClick={()=>reload(list.nextOffset)}>下一页</button></div>}
   </article><article className="panel">
    <h2>版本内容比较</h2><p>请选择两个候选文件进行本地比较；点击下方按钮即保留该件，并在重新核验后回收对侧文件，不永久删除。其他同组版本不处理。</p>
    {state.versionReviewEnabled===false&&<p role="alert" className="recovery-warning">开发者设置已关闭版本比较。</p>}
    {selected&&<><div className="form-grid">{[0,1].map((n)=><label key={n}>候选 {n+1}<select aria-label={'候选 '+(n+1)} value={ids[n]||''} onChange={e=>changeId(n,e.target.value)} disabled={busy||!enabled}>{selected.items.map(i=><option value={i.id} key={i.id}>{i.name}{selected.folderCount>1?' · '+i.file:''}</option>)}</select></label>)}</div>
    {selected.truncated&&<p role="status">同组候选过多，仅显示前100个；搜索完整文件名或路径可优先定位。</p>}
    <button className="primary" disabled={busy||scanning||!ids[0]||!ids[1]||ids[0]===ids[1]||state.versionReviewEnabled===false} onClick={compare}>本地比较内容</button><p className="muted">先核验两份文件的完整内容摘要；需要时再提取文字差异。</p></>}
    {selected&&<details className="panel"><summary>整组只保留一份（需预览确认）</summary>
       <p>明确选择一份保留，只处理本次核验列出的其他文件；移入系统回收站，不永久删除。</p>
       {selected.truncated||list?.scanInfo?.truncated?<p role="status">候选或扫描结果不完整，禁止整组回收，请缩小范围后重新扫描。</p>:<>
       <label>选择保留版本<select aria-label="选择整组保留版本" value={keepId} disabled={busy||scanning||!enabled} onChange={e=>{context.current++;setKeepId(e.target.value);setGroupPlan(null);}}><option value="">请选择文件</option>{selected.items.map(i=><option key={i.id} value={i.id}>{i.name} · {i.file}</option>)}</select></label>
       <button disabled={!keepId||busy||scanning||!enabled} onClick={prepareGroup}>预览整组回收清单</button></>}
       {groupPlan&&<div role="region" aria-label="整组回收确认清单"><h3>保留：{groupPlan.keep.name}</h3><p className="path">{groupPlan.keep.file}</p><p>其余 {groupPlan.count} 项将移入系统回收站，其中 {groupPlan.byteIdenticalCount} 项内容与保留件完全一致。内容不同的文件也会回收，请逐项核对。</p>
       <ul>{groupPlan.others.map(item=><li key={item.file}><strong>{item.name} · {item.identical?'内容一致':'内容不同'}</strong><small className="path">{item.file} · {size(item.size)} · {new Date(item.modifiedAt).toLocaleString()}</small></li>)}</ul>
       <div className="actions"><button disabled={busy} onClick={()=>setGroupPlan(null)}>取消</button><button className="btn-danger" disabled={busy||scanning||!enabled} onClick={confirmGroup}>确认保留选定件并回收其余 {groupPlan.count} 项</button></div></div>}
    </details>}
    {busy&&<p role="status">正在本地核验或提取文字，不上传文件。</p>}{error&&<p role="alert" className="recovery-warning">{error}</p>}
    {result&&<><p className={`system-chip ${result.identical?'chip-active':'chip-paused'}`}>{result.sameObject?'同一文件对象':result.identical?'内容一致':'内容不同'}</p><p>{result.advice}</p>{result.recommendation&&<div className="version-advice" role="status"><strong>{result.recommendation.message}</strong>{result.recommendation.reason&&<p>{result.recommendation.reason}</p>}</div>}
    <div className="version-compare-grid">{['left','right'].map(key=><div className="panel" key={key}><strong>{result[key].name}</strong><p>{size(result[key].size)}</p><p>修改：{new Date(result[key].modifiedAt).toLocaleString()}</p><p>{result[key].labels.join('、')||'无版本标签'}</p>{result.recommendation?.side===key&&<span className="system-chip">{result.recommendation.kind==='canonical-name'?'命名保留建议':'优先查看'}</span>}{result.newer===key&&<span className="system-chip chip-active">按修改时间较新</span>}<br/><button className="primary" disabled={busy||!enabled||!selected||result.sameObject||!!result.keepUnavailableReason} onClick={()=>keepCompared(key)}>保留{key==='left'?'左':'右'}侧，回收{key==='left'?'右':'左'}侧</button><small title={result[key].file}>{result[key].file}</small><button className="btn-ghost" disabled={busy} onClick={()=>onRename(result[key].file)}>整理此文件名</button></div>)}</div>
    {result.detailsDeferred&&<div className="actions"><button disabled={busy||!enabled} onClick={details}>查看文字差异（按需）</button><small>大型 PDF 或扫描件可能需要较长时间。</small></div>}{!result.identical&&result.differences?.available&&<div><h3>文本差异线索（节选）</h3><p>按行顺序对齐，相似度 {result.differences.similarity}%（左 {result.differences.leftCount} 行 / 右 {result.differences.rightCount} 行，相同顺序 {result.differences.matched} 行）。仅比较节选非空行，不判断全文或版式一致。</p>{result.differences.sampleTruncated&&<p role="status">文档文本超出节选范围，以下不是完整差异。</p>}<div className="version-compare-grid">{[['removed','左侧未对齐'],['added','右侧未对齐']].map(([key,label])=><div key={key}><strong>{label} · {result.differences[key+'Count']} 行</strong><pre className="name-review-excerpt">{result.differences[key+'Entries'].map(x=>'第 '+x.line+' 行：'+x.text+(x.textClipped?'…':'')).join('\n')||'节选内无未对齐行'}</pre>{result.differences[key+'Count']>8&&<small>仅展示前8处</small>}</div>)}</div></div>}{!result.identical&&!result.detailsDeferred&&!result.differences?.available&&<p>无法提取可比较的非空文本行；仅依据完整文件摘要判断内容是否一致。</p>}{result.issues.map((x,i)=><small key={i}>{x}</small>)}</>}
   </article></div>
 </section>
}

// Hidden on unrelated navigation: avoid re-rendering unchanged local review state.
export const VersionReviewTab=React.memo(VersionReviewTabContent);
