import React,{useEffect,useRef,useState} from 'react';
import {useBackend} from '../backend.jsx';
import {PdfPasswordPanel} from './PdfPasswordPanel.jsx';

export function NameReviewTab({hidden,state,onSavePreferences,onMessage}){
 const backend=useBackend(),[query,setQuery]=useState(''),[mode,setMode]=useState('suggested'),[scope,setScope]=useState('history'),[recursive,setRecursive]=useState(true),[offset,setOffset]=useState(0),[list,setList]=useState(null),[selected,setSelected]=useState(null),[preview,setPreview]=useState(null),[draft,setDraft]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[learn,setLearn]=useState(true),[recorded,setRecorded]=useState(null),[statusBusy,setStatusBusy]=useState(false);
 const listSeq=useRef(0),previewSeq=useRef(0),statusSeq=useRef(0);
 const load=async(off=offset,q=query,m=mode,s=scope)=>{
   const seq=++listSeq.current;statusSeq.current++;setRecorded(null);setStatusBusy(false);
   try{const r=await backend.nameReviewList({query:q,mode:m,scope:s,offset:off,limit:30});if(seq===listSeq.current)setList(r);}
   catch(e){if(seq===listSeq.current)setError(e.message);}
 };
 useEffect(()=>{previewSeq.current++;statusSeq.current++;setRecorded(null);setStatusBusy(false);if(hidden){setBusy(false);return;}setBusy(false);setOffset(0);setSelected(null);setPreview(null);load(0,query,mode,scope);},[hidden,query,mode,scope]);
 const checkStatus=async()=>{
   const ids=list?.items?.map(x=>x.id)||[];if(!ids.length||statusBusy)return;
   const seq=++statusSeq.current;setStatusBusy(true);setRecorded(null);setError('');
   try{const result=await backend.nameReviewStatusPage(ids);if(seq===statusSeq.current)setRecorded(result);}
   catch(e){if(seq===statusSeq.current)setError(e.message||String(e));}
   finally{if(seq===statusSeq.current)setStatusBusy(false);}
 };
 const scan=async(rescan=false)=>{
   setBusy(true);setError('');setSelected(null);setPreview(null);previewSeq.current++;statusSeq.current++;setRecorded(null);setStatusBusy(false);
   try{const result=rescan?await backend.nameReviewRescan():await backend.nameReviewChooseFolder(recursive);if(result){setScope('selected');setOffset(0);await load(0,query,mode,'selected');}}catch(e){setError(e.message||String(e));}finally{setBusy(false);}
 };
 const select=async item=>{
   const seq=++previewSeq.current;setSelected(item);setPreview(null);setDraft(item.name);setError('');setBusy(true);
   try{const p=await backend.nameReviewPrepare(item.id);if(seq!==previewSeq.current)return;setPreview(p);if(p.options?.length)setDraft(p.options[0].name);}
   catch(e){if(seq===previewSeq.current)setError(e.message||String(e));}
   finally{if(seq===previewSeq.current)setBusy(false);}
 };
 const confirm=async()=>{
   if(!preview?.token||busy||draft.trim()===preview.originalName||!draft.trim())return;
   setBusy(true);setError('');
   try{
     const r=await backend.nameReviewConfirm(preview.token,draft,!!state.nameLearning&&learn);
     onMessage(r.updated?'已改名'+(r.learned?'，本地命名习惯已学习':'')+(r.learningWarning?'；'+r.learningWarning:'')+(r.cleanupWarning?'；'+r.cleanupWarning:''):'名称未改变');
     setPreview(null);setSelected(null);load();
   }catch(e){setError(e.message||String(e));setPreview(null);}
   finally{setBusy(false);}
 };
 return <section id="names" className={`tab${hidden?' hidden':''}`}>
   <div className="section-head"><div><h2>命名整理待办</h2><p>从历史或主动选择的本地目录查找疑似无意义名称、重名编号；未整理过的文件也支持。全部本机识别，不上传。</p></div><button className="btn-ghost" disabled={busy} onClick={()=>load()}>刷新列表</button></div>
   <div className="name-review-privacy panel"><strong>本地识别</strong><span>PDF、图片OCR、文本和Office文字预览；低置信度不生成建议，只有确认才改名。</span><label className="check"><input type="checkbox" checked={state.nameLearning===true} onChange={e=>onSavePreferences({nameLearning:e.target.checked})}/> 本地学习命名习惯</label></div>
   {state.nameReviewEnabled===false&&<p role="status" className="recovery-warning">开发者配置已关闭内容预览；请启用后再识别。</p>}
   {!hidden&&<PdfPasswordPanel onMessage={onMessage}/>}
   <div className="panel name-review-privacy"><button disabled={busy} onClick={()=>scan(false)}>选择本地文件夹</button><label className="check"><input type="checkbox" checked={recursive} disabled={busy} onChange={e=>setRecursive(e.target.checked)}/> 包含子目录</label>{list?.scanInfo&&<><button disabled={busy} onClick={()=>scan(true)}>重新扫描所选目录</button><span title={list.scanInfo.root}>{list.scanInfo.root} · {list.scanInfo.visited} 项{list.scanInfo.truncated?" · 达到扫描上限，结果不完整":""}{list.scanInfo.skipped?" · 跳过 "+list.scanInfo.skipped+" 项":""}</span></>}</div>
   <div className="name-review-grid">
    <article className="panel name-review-list">
      <div className="rule-search-bar"><input aria-label="搜索待命名文件" type="search" placeholder="搜索文件名、路径或原因" disabled={busy} value={query} onChange={e=>setQuery(e.target.value)}/><select aria-label="命名候选范围" disabled={busy} value={mode} onChange={e=>setMode(e.target.value)}><option value="suggested">仅建议改名</option><option value="all">全部候选</option></select></div><label>候选来源<select aria-label="候选来源" disabled={busy} value={scope} onChange={e=>setScope(e.target.value)}><option value="history">整理历史</option><option value="selected">所选目录</option><option value="both">历史及所选目录</option></select></label>
      <p role="status">{list?.total??'—'} 个符合条件的文件</p>
      <div className="actions"><button aria-label="只读检查本页文件状态" disabled={busy||statusBusy||!list?.items?.length} onClick={checkStatus}>{statusBusy?'正在检查…':'查看本页规则状态'}</button></div>
      {recorded&&<p role="status">快照：{new Date(recorded.checkedAt).toLocaleTimeString()}。仅读取已记录的文件身份与规则历史；不读取正文，历史成功不代表当前内容已验收。</p>}
      {!list?.items?.length&&<p className="empty">暂无符合条件的文件；可选择本地目录进行扫描。</p>}
      {list?.items?.map(item=>{const r=recorded?.rows?.find(x=>x.id===item.id),last=r?.successes?.[0],label={unknown:'状态未知',blocked:'有未完成事务',observed:'已观察，尚无成功记录','no-record':'无该身份记录','historical-success':'历史成功记录'}[r?.status];return <div key={item.id}><button type="button" className={`name-candidate ${selected?.id===item.id?'selected':''}`} disabled={busy||statusBusy||state.nameReviewEnabled===false||item.directory} onClick={()=>select(item)}><strong>{item.name}</strong><span>{item.reason}{item.scan?' · 未归档文件':''}{item.directory?' · 文件夹请使用批量改名':''}</span><small title={item.file}>{item.file}</small>{r&&<small>{label}{r.reason?' · '+r.reason:''}{last?' · '+(last.rule_name||last.rule_id)+' '+new Date(last.last_success).toLocaleString():''}{r.observed?' · 首次观察 '+new Date(r.observed.first_seen).toLocaleString():''}</small>}</button>{r?.status==='blocked'&&<div className="recovery-warning" role="status">{r.pending.map(x=><div key={x.id}>{x.kind==='copy'?'复制':'改名'} · {x.phase==='failed'?'失败待核验':'登记未完成'} · {new Date(x.updated_at).toLocaleString()}</div>)}{r.pendingTruncated&&<small>另有登记，请查看恢复中心。</small>}</div>}</div>})}
      {list&&<div className="preview-pager"><button disabled={busy||offset<=0} onClick={()=>{let next=Math.max(0,offset-30);setOffset(next);load(next)}}>上一页</button><span>{Math.floor(offset/30)+1} / {Math.max(1,Math.ceil(list.total/30))}</span><button disabled={busy||list.nextOffset==null} onClick={()=>{setOffset(list.nextOffset);load(list.nextOffset)}}>下一页</button></div>}
    </article>
    <article className="panel name-review-detail">
      <div className="section-label"><div><h2>文件预览与改名</h2><p>识别不确定时手动输入文件名。</p></div>{selected&&<button disabled={busy} onClick={()=>backend.open(selected.file)}>定位文件</button>}</div>
      {!selected&&!busy&&<div className="empty workspace-empty">选择左侧一个文件开始本地预览</div>}
      {selected&&<strong className="name-review-current">{selected.name}</strong>}
      {busy&&<p role="status">本地识别或安全改名进行中；不上传文件。</p>}
      {error&&<p role="alert" className="recovery-warning">{error}</p>}
      {selected&&!preview&&!busy&&<button onClick={()=>select(selected)}>重新预览</button>}
      {preview&&<>
       {preview.image&&<div className="file-preview-image"><img src={preview.image} alt="本地生成的文件第一页或图片缩略预览"/></div>}
       <h3>本地提取文本（节选）</h3>
       {preview.excerpt?<pre className="name-review-excerpt">{preview.excerpt}</pre>:<p className="muted">{preview.contentError||'未提取到可用文本，可定位文件手动查看。'}</p>}
       {preview.imageError&&<small>{preview.imageError}</small>}
       <div className="panel"><h3>文件规则状态</h3><p>当前目录首次实际监控：{preview.observed?new Date(preview.observed.first_seen).toLocaleString():'未记录'}</p>{preview.recentRuleSuccess?.map((r,i)=><p key={i}>{r.rule_name||r.rule_id} · 成功于 {new Date(r.last_success).toLocaleString()}</p>)}</div>
       {preview.localMetadata&&<div className="panel"><h3>拾年本地属性</h3><p>标签：{preview.localMetadata.tags.join('、')||'无'} · 颜色：{preview.localMetadata.color}</p>{preview.localMetadata.comment&&<pre className="name-review-excerpt">{preview.localMetadata.comment}</pre>}</div>}{preview.localMetadataError&&<small>{preview.localMetadataError}</small>}
       <h3>命名建议</h3><p>{preview.reason}</p>
       {preview.learned&&<p className="system-chip">参考 {preview.learned.examples} 个相似确认样本，偏好占 {preview.learned.share}%</p>}
       {preview.modelWarning&&<p role="status">{preview.modelWarning}</p>}
       {preview.options?.map(o=><button key={o.style} className={`name-option ${draft===o.name?'selected':''}`} disabled={busy} onClick={()=>setDraft(o.name)}>{o.name}</button>)}
       <label>新文件名（保留扩展名）<input aria-label="新文件名" value={draft} onChange={e=>setDraft(e.target.value)} disabled={busy}/></label>
       {state.nameLearning===true&&<label className="check"><input type="checkbox" checked={learn} onChange={e=>setLearn(e.target.checked)}/> 从本次确认的命名模板学习（不会上传或保存提取正文）</label>}
       <div className="actions"><button disabled={busy} onClick={()=>{setSelected(null);setPreview(null);setError('')}}>暂不处理</button><button className="primary" disabled={busy||!draft.trim()||draft.trim()===preview.originalName} onClick={confirm}>确认安全改名</button></div>
      </>}
    </article>
   </div>
 </section>;
}
