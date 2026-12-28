import React,{useState,useLayoutEffect,useRef} from 'react';
import {useBackend} from '../backend.jsx';
const size=n=>n>=1048576?(n/1048576).toFixed(2)+' MB':Math.round(n/1024)+' KB';
function VersionReviewTabContent({hidden,state}){
 const backend=useBackend(),[query,setQuery]=useState(''),[scope,setScope]=useState('history'),[crossDirectory,setCrossDirectory]=useState(false),[recursive,setRecursive]=useState(true),[keepPlan,setKeepPlan]=useState(null),[notice,setNotice]=useState(''),[list,setList]=useState(null),[selected,setSelected]=useState(null),[ids,setIds]=useState([]),[result,setResult]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const seq=useRef(0),context=useRef(0),operationBusy=useRef(false);
 const enabled=state.versionReviewEnabled!==false;
 function clearSelection(){context.current++;setSelected(null);setIds([]);setResult(null);setKeepPlan(null);setError('');}
 async function load(offset=0,s=scope,c=crossDirectory){
  const id=++seq.current,epoch=context.current;
  try{const r=await backend.versionReviewList({query,offset,limit:20,scope:s,crossDirectory:c});if(id===seq.current&&epoch===context.current)setList(r);}
  catch(e){if(id===seq.current&&epoch===context.current)setError(e.message);}
 }
 function reload(offset=0){if(hidden||operationBusy.current||!enabled)return;clearSelection();setList(null);return load(offset);}
 // Boundary changes invalidate pending read/prepare responses before the
 // next paint; a late compare/plan must never reappear in a different review.
 useLayoutEffect(()=>{
  seq.current++;clearSelection();setList(null);
  if(!hidden&&enabled)load(0);
  return ()=>{seq.current++;context.current++;};
 },[hidden,query,scope,crossDirectory,enabled,backend]);
 const pick=group=>{if(hidden||operationBusy.current||!enabled)return;context.current++;setSelected(group);setIds(group.items.slice(0,2).map(x=>x.id));setKeepPlan(null);setResult(null);setError('');};
 const changeId=(n,value)=>{if(hidden||operationBusy.current||!enabled)return;context.current++;setIds(prev=>prev.map((v,i)=>i===n?value:v));setResult(null);setKeepPlan(null);};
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
  const [left,right]=ids;setResult(null);setKeepPlan(null);
  await operation(()=>backend.versionReviewCompare(left,right),r=>setResult(r));
 }
 async function scan(refresh=false){
  if(hidden||operationBusy.current||!enabled)return;
  clearSelection();setList(null);
  await operation(()=>refresh?backend.nameReviewRescan():backend.nameReviewChooseFolder(recursive),async r=>{
   if(r){if(scope==='selected')await load(0,'selected');else setScope('selected');}
   else await load(0);
  });
 }
 async function previewKeep(side){
  if(!selected||!result?.comparisonId||result.sameObject||selected.truncated||hidden||operationBusy.current||!enabled)return;
  const keepId=ids[side==='left'?0:1];
  if(!keepId||!selected.items.some(item=>item.id===keepId))return;
  setKeepPlan(null);
  await operation(()=>backend.versionReviewKeepPrepare(selected.key,keepId,scope,crossDirectory),p=>{if(p)setKeepPlan(p);});
 }
 async function confirmKeep(){
  if(!selected||!keepPlan?.planId||hidden||operationBusy.current||!enabled)return;
  const id=keepPlan.planId;setKeepPlan(null);
  await operation(()=>backend.versionReviewKeepConfirm(id),async(r,current)=>{
   setNotice('已确认回收 '+r.recycled.length+' 项，保留 '+r.keep+'。'+(r.pending.length?' '+r.pending.length+' 项待恢复中心核对。':'')+(r.remaining.length?' '+r.remaining.length+' 项未确认完成。':'')+(r.warning?' '+r.warning:''));
   if(current()){clearSelection();setList(null);await load();}
  },{confirmed:true});
 }
 return <section id="versions" className={`tab${hidden?' hidden':''}`}>
  <div className="section-head"><div><h2>文件版本整理</h2><p>选择保留的版本，核验后将其余移入系统回收站；不会自动删除。</p></div><button disabled={busy||!enabled} onClick={()=>reload()}>刷新</button></div>
  <div className="panel name-review-privacy"><button disabled={busy||!enabled} onClick={()=>scan(false)}>选择本地文件夹</button><label className="check"><input type="checkbox" checked={recursive} disabled={busy||!enabled} onChange={e=>setRecursive(e.target.checked)}/> 包含子目录</label>{list?.scanInfo&&<button disabled={busy||!enabled} onClick={()=>scan(true)}>重新扫描所选目录</button>}{list?.scanInfo&&<span title={list.scanInfo.root}>{list.scanInfo.root}{list.scanInfo.truncated?" · 结果不完整":""}</span>}<label className="check"><input type="checkbox" checked={crossDirectory} disabled={busy||!enabled} onChange={e=>setCrossDirectory(e.target.checked)}/> 跨目录同基名版本线索</label></div>
  {notice&&<p role="status">{notice}</p>}
  <div className="name-review-grid"><article className="panel version-review-list">
    <label>搜索疑似版本组<input aria-label="搜索版本组" value={query} onChange={e=>setQuery(e.target.value)} disabled={busy||!enabled}/></label>
    <label>候选来源<select aria-label="版本候选来源" value={scope} onChange={e=>setScope(e.target.value)} disabled={busy||!enabled}><option value="history">整理历史</option><option value="selected">所选目录</option><option value="both">历史及所选目录</option></select></label><p role="status">{list?.total??'—'} 组{crossDirectory?'跨目录':'同目录'}疑似版本</p>{Boolean(list?.missingCount||list?.unknownCount)&&<p role="status">已排除 {list.missingCount||0} 个当前不存在的文件；{list.unknownCount||0} 个暂不可核实，仍保留记录。</p>}
    {!list?.groups?.length&&<p className="empty">暂无疑似版本组；命名线索并不等于同一内容。</p>}
    {list?.groups?.map(g=><button type="button" key={g.key} disabled={busy||!enabled} className={`name-candidate ${selected?.key===g.key?'selected':''}`} onClick={()=>pick(g)}><strong>{g.baseName} · {g.candidateCount||g.items.length} 个候选</strong><small>{g.folder}</small></button>)}
    {list&&<div className="preview-pager"><button disabled={!list.offset||busy||!enabled} onClick={()=>reload(Math.max(0,list.offset-20))}>上一页</button><button disabled={list.nextOffset==null||busy||!enabled} onClick={()=>reload(list.nextOffset)}>下一页</button></div>}
   </article><article className="panel">
    <h2>版本内容比较</h2><p>请选择两个候选文件进行本地比较，再点击要留下的文件下方「保留此版本」。其余同组候选逐项核验并再次确认后移入系统回收站。</p>
    {state.versionReviewEnabled===false&&<p role="alert" className="recovery-warning">开发者设置已关闭版本比较。</p>}
    {selected&&<><div className="form-grid">{[0,1].map((n)=><label key={n}>候选 {n+1}<select aria-label={'候选 '+(n+1)} value={ids[n]||''} onChange={e=>changeId(n,e.target.value)} disabled={busy||!enabled}>{selected.items.map(i=><option value={i.id} key={i.id}>{i.name}{selected.folderCount>1?' · '+i.file:''}</option>)}</select></label>)}</div>
    {selected.truncated&&<p role="status">同组候选过多，仅显示前100个；搜索完整文件名或路径可优先定位。</p>}
    <button className="primary" disabled={busy||!ids[0]||!ids[1]||ids[0]===ids[1]||state.versionReviewEnabled===false} onClick={compare}>本地比较内容</button></>}
    {busy&&<p role="status">正在完整核验并提取本地文本，不上传文件。</p>}{error&&<p role="alert" className="recovery-warning">{error}</p>}
    {result&&<><p className={`system-chip ${result.identical?'chip-active':'chip-paused'}`}>{result.sameObject?'同一文件对象':result.identical?'内容一致':'内容不同'}</p><p>{result.advice}</p>
    <div className="version-compare-grid">{['left','right'].map(key=><div className="panel" key={key}><strong>{result[key].name}</strong><p>{size(result[key].size)}</p><p>修改：{new Date(result[key].modifiedAt).toLocaleString()}</p><p>{result[key].labels.join('、')||'无版本标签'}</p>{result.newer===key&&<span className="system-chip chip-active">按修改时间较新</span>}<br/><button className="primary" disabled={busy||!enabled||!selected||selected.truncated||result.sameObject} onClick={()=>previewKeep(key)}>保留此版本</button><small title={result[key].file}>{result[key].file}</small></div>)}</div>
    {keepPlan&&<section className="panel version-archive-plan" aria-label="确认版本回收"><h3>核对将回收的 {keepPlan.count} 个版本</h3><p>保留：<strong>{keepPlan.keep.file}</strong></p><p>与保留件完整摘要一致：{keepPlan.byteIdenticalCount} 项；其余内容可能不同，请核对后再确认。</p>{keepPlan.others.map((r,i)=><div className="rule-card" key={r.file}><strong>{i+1}. {r.name}</strong><p>{r.file}</p><p>{size(r.size)} · {r.identical?'完整摘要一致':'内容不同'} · 修改 {new Date(r.modifiedAt).toLocaleString()}</p></div>)}<p className="recovery-warning">不会永久删除；若文件有变化、目录受保护、回收失败或恢复登记不可靠，将停止并保留现存文件。</p><div className="actions"><button disabled={busy} onClick={()=>setKeepPlan(null)}>取消</button><button className="primary" disabled={busy||!enabled} onClick={confirmKeep}>确认移入回收站（{keepPlan.count} 项）</button></div></section>}
    {!result.identical&&result.differences?.available&&<div><h3>文本差异线索（节选）</h3><p>按行顺序对齐，相似度 {result.differences.similarity}%（左 {result.differences.leftCount} 行 / 右 {result.differences.rightCount} 行，相同顺序 {result.differences.matched} 行）。仅比较节选非空行，不判断全文或版式一致。</p>{result.differences.sampleTruncated&&<p role="status">文档文本超出节选范围，以下不是完整差异。</p>}<div className="version-compare-grid">{[['removed','左侧未对齐'],['added','右侧未对齐']].map(([key,label])=><div key={key}><strong>{label} · {result.differences[key+'Count']} 行</strong><pre className="name-review-excerpt">{result.differences[key+'Entries'].map(x=>'第 '+x.line+' 行：'+x.text+(x.textClipped?'…':'')).join('\n')||'节选内无未对齐行'}</pre>{result.differences[key+'Count']>8&&<small>仅展示前8处</small>}</div>)}</div></div>}{!result.identical&&!result.differences?.available&&<p>无法提取可比较的非空文本行；仅依据完整文件摘要判断内容是否一致。</p>}{result.issues.map((x,i)=><small key={i}>{x}</small>)}</>}
   </article></div>
 </section>
}

// Hidden on unrelated navigation: avoid re-rendering unchanged local review state.
export const VersionReviewTab=React.memo(VersionReviewTabContent);
