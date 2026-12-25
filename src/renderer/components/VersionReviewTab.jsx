import React,{useState,useEffect,useRef} from 'react';
import {useBackend} from '../backend.jsx';
const size=n=>n>=1048576?(n/1048576).toFixed(2)+' MB':Math.round(n/1024)+' KB';
export function VersionReviewTab({hidden,state}){
 const backend=useBackend(),[query,setQuery]=useState(''),[scope,setScope]=useState('history'),[crossDirectory,setCrossDirectory]=useState(false),[recursive,setRecursive]=useState(true),[archivePlan,setArchivePlan]=useState(null),[notice,setNotice]=useState(''),[list,setList]=useState(null),[selected,setSelected]=useState(null),[ids,setIds]=useState([]),[result,setResult]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const seq=useRef(0);
 async function load(offset=0,s=scope,c=crossDirectory){const id=++seq.current;try{const r=await backend.versionReviewList({query,offset,limit:20,scope:s,crossDirectory:c});if(id===seq.current)setList(r)}catch(e){if(id===seq.current)setError(e.message)}}
 useEffect(()=>{if(hidden)return;setSelected(null);setIds([]);setResult(null);setArchivePlan(null);setError('');load(0)},[hidden,query,scope,crossDirectory]);
 const pick=group=>{setSelected(group);setIds(group.items.slice(0,2).map(x=>x.id));setResult(null);setArchivePlan(null);setError('')};
 async function compare(){setBusy(true);setError('');setResult(null);setArchivePlan(null);try{setResult(await backend.versionReviewCompare(ids[0],ids[1]));}catch(e){setError(e.message)}finally{setBusy(false)}}
 async function scan(refresh=false){setBusy(true);setError('');setResult(null);setArchivePlan(null);setSelected(null);try{const r=refresh?await backend.nameReviewRescan():await backend.nameReviewChooseFolder(recursive);if(r){setScope('selected');await load(0,'selected');}}catch(e){setError(e.message)}finally{setBusy(false)}}
 async function prepare(side){setBusy(true);setError('');setArchivePlan(null);try{const p=await backend.versionReviewArchivePrepare(result.comparisonId,side);if(p)setArchivePlan(p);}catch(e){setError(e.message)}finally{setBusy(false)}}
 async function confirm(){setBusy(true);setError('');try{const r=await backend.versionReviewArchiveConfirm(archivePlan.planId);setNotice('已安全归档旧版本，可从历史撤销。'+(r.warning?' '+r.warning:''));setArchivePlan(null);setResult(null);setSelected(null);await load();}catch(e){setError(e.message);setArchivePlan(null);}finally{setBusy(false)}}
 return <section id="versions" className={`tab${hidden?' hidden':''}`}>
  <div className="section-head"><div><h2>文件版本整理</h2><p>按历史或明确选择的目录发现疑似版本组，本地核验内容。旧版仅在明确确认后移动到独立归档目录，绝不自动删除。</p></div><button disabled={busy} onClick={()=>load()}>刷新</button></div>
  <div className="panel name-review-privacy"><button disabled={busy} onClick={()=>scan(false)}>选择本地文件夹</button><label className="check"><input type="checkbox" checked={recursive} disabled={busy} onChange={e=>setRecursive(e.target.checked)}/> 包含子目录</label>{list?.scanInfo&&<button disabled={busy} onClick={()=>scan(true)}>重新扫描所选目录</button>}{list?.scanInfo&&<span title={list.scanInfo.root}>{list.scanInfo.root}{list.scanInfo.truncated?" · 结果不完整":""}</span>}<label className="check"><input type="checkbox" checked={crossDirectory} disabled={busy} onChange={e=>setCrossDirectory(e.target.checked)}/> 跨目录同基名版本线索</label></div>
  {notice&&<p role="status">{notice}</p>}
  <div className="name-review-grid"><article className="panel">
    <label>搜索疑似版本组<input aria-label="搜索版本组" value={query} onChange={e=>setQuery(e.target.value)} disabled={busy}/></label>
    <label>候选来源<select aria-label="版本候选来源" value={scope} onChange={e=>setScope(e.target.value)} disabled={busy}><option value="history">整理历史</option><option value="selected">所选目录</option><option value="both">历史及所选目录</option></select></label><p role="status">{list?.total??'—'} 组{crossDirectory?'跨目录':'同目录'}疑似版本</p>
    {!list?.groups?.length&&<p className="empty">暂无疑似版本组；命名线索并不等于同一内容。</p>}
    {list?.groups?.map(g=><button type="button" key={g.key} disabled={busy} className={`name-candidate ${selected?.key===g.key?'selected':''}`} onClick={()=>pick(g)}><strong>{g.baseName} · {g.candidateCount||g.items.length} 个候选</strong><small>{g.folder}</small></button>)}
    {list&&<div className="preview-pager"><button disabled={!list.offset||busy} onClick={()=>load(Math.max(0,list.offset-20))}>上一页</button><button disabled={list.nextOffset==null||busy} onClick={()=>load(list.nextOffset)}>下一页</button></div>}
   </article><article className="panel">
    <h2>版本内容比较</h2><p>请选择两个候选文件，再比较完整内容摘要及本地可提取文本。</p>
    {state.versionReviewEnabled===false&&<p role="alert" className="recovery-warning">开发者设置已关闭版本比较。</p>}
    {selected&&<><div className="form-grid">{[0,1].map((n)=><label key={n}>候选 {n+1}<select aria-label={'候选 '+(n+1)} value={ids[n]||''} onChange={e=>{setIds(prev=>prev.map((v,i)=>i===n?e.target.value:v));setResult(null);setArchivePlan(null);}} disabled={busy}>{selected.items.map(i=><option value={i.id} key={i.id}>{i.name}{selected.folderCount>1?' · '+i.file:''}</option>)}</select></label>)}</div>
    {selected.truncated&&<p role="status">同组候选过多，仅显示前100个；搜索完整文件名或路径可优先定位。</p>}<button className="primary" disabled={busy||!ids[0]||!ids[1]||ids[0]===ids[1]||state.versionReviewEnabled===false} onClick={compare}>本地比较内容</button></>}
    {busy&&<p role="status">正在完整核验并提取本地文本，不上传文件。</p>}{error&&<p role="alert" className="recovery-warning">{error}</p>}
    {result&&<><p className={`system-chip ${result.identical?'chip-active':'chip-paused'}`}>{result.sameObject?'同一文件对象':result.identical?'内容一致':'内容不同'}</p><p>{result.advice}</p>
    <div className="version-compare-grid">{['left','right'].map(key=><div className="panel" key={key}><strong>{result[key].name}</strong><p>{size(result[key].size)}</p><p>修改：{new Date(result[key].modifiedAt).toLocaleString()}</p><p>{result[key].labels.join('、')||'无版本标签'}</p>{result.newer===key&&<span className="system-chip chip-active">按修改时间较新</span>}<br/><button onClick={()=>backend.open(result[key].file)}>定位此文件</button>{!result.sameObject&&<button disabled={busy} onClick={()=>prepare(key)}>将此版本移入归档</button>}<small title={result[key].file}>{result[key].file}</small></div>)}</div>
    {!result.identical&&result.differences?.available&&<div><h3>文本差异线索（节选）</h3><p>局部行相似度 {result.differences.similarity}% ，不是完整文档差异。</p><div className="version-compare-grid"><div><strong>左侧特有</strong><pre className="name-review-excerpt">{result.differences.removed.join('\n')||'无明显不同'}</pre></div><div><strong>右侧特有</strong><pre className="name-review-excerpt">{result.differences.added.join('\n')||'无明显不同'}</pre></div></div></div>}{result.issues.map((x,i)=><small key={i}>{x}</small>)}</>}
   {archivePlan&&<div className="panel version-archive-plan"><h3>确认所选版本归档</h3><p>移动：{archivePlan.source}</p><p>保留：{archivePlan.keep}</p><p>目标：{archivePlan.target}{archivePlan.collisionRenamed?'（目标重名，已预览新的名称）':''}</p><p>不会删除另一个版本；可通过历史撤销。</p><div className="actions"><button disabled={busy} onClick={()=>setArchivePlan(null)}>取消</button><button className="primary" disabled={busy} onClick={confirm}>确认移动旧版本</button></div></div>}
   </article></div>
 </section>
}
