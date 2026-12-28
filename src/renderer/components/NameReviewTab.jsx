import React,{useLayoutEffect,useRef,useState} from 'react';
import {useBackend} from '../backend.jsx';
import {PdfPasswordPanel} from './PdfPasswordPanel.jsx';

export function NameReviewTab({hidden,state,onSavePreferences,onMessage}){
 const backend=useBackend(),[query,setQuery]=useState(''),[mode,setMode]=useState('suggested'),[scope,setScope]=useState('history'),[recursive,setRecursive]=useState(true),[offset,setOffset]=useState(0),[list,setList]=useState(null),[selected,setSelected]=useState(null),[preview,setPreview]=useState(null),[draft,setDraft]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[learn,setLearn]=useState(true),[recorded,setRecorded]=useState(null),[statusBusy,setStatusBusy]=useState(false),[collision,setCollision]=useState(null);
 const listSeq=useRef(0),context=useRef(0),opBusy=useRef(false),statusSeq=useRef(0);
 const enabled=state.nameReviewEnabled!==false;
 function invalidate(){context.current++;statusSeq.current++;setSelected(null);setPreview(null);setCollision(null);setDraft('');setRecorded(null);setStatusBusy(false);setError('');}
 const load=async(off=offset,q=query,m=mode,s=scope)=>{
   const seq=++listSeq.current,epoch=context.current;statusSeq.current++;setRecorded(null);setStatusBusy(false);
   try{const r=await backend.nameReviewList({query:q,mode:m,scope:s,offset:off,limit:30});if(seq===listSeq.current&&epoch===context.current){setList(r);setOffset(r.offset??off);}}
   catch(e){if(seq===listSeq.current&&epoch===context.current)setError(e.message);}
 };
 // Do not let a stale candidate or token survive a new list context, a
 // disabled feature or leaving the review. Keep the actual confirmed
 // transaction running; never retry it implicitly.
 useLayoutEffect(()=>{listSeq.current++;invalidate();setList(null);setOffset(0);if(!hidden)load(0,query,mode,scope);return()=>{listSeq.current++;context.current++;statusSeq.current++;};},[hidden,query,mode,scope,enabled,backend]);
 const reload=(off=offset)=>{if(hidden||opBusy.current)return;invalidate();setList(null);setOffset(off);return load(off);};
 async function operation(task,apply,{confirmed=false}={}){
   if(hidden||opBusy.current||!enabled)return;
   const epoch=context.current;opBusy.current=true;setBusy(true);setError('');const current=()=>epoch===context.current;
   try{const response=await task();if(current()||confirmed)await apply(response,current);}
   catch(e){if(current())setError(e.message||String(e));else if(confirmed)onMessage?.('已提交的改名操作未确认，请在历史或恢复中心核对；不自动重试。');}
   finally{opBusy.current=false;setBusy(false);}
 }
 const checkStatus=async()=>{
   const ids=list?.items?.map(x=>x.id)||[];if(hidden||opBusy.current||!ids.length||statusBusy)return;
   const seq=++statusSeq.current,epoch=context.current;setStatusBusy(true);setRecorded(null);setError('');
   const current=()=>seq===statusSeq.current&&epoch===context.current;
   try{const result=await backend.nameReviewStatusPage(ids);if(current())setRecorded(result);}
   catch(e){if(current())setError(e.message||String(e));}
   finally{if(current())setStatusBusy(false);}
 };
 const scan=async(rescan=false)=>{
   if(hidden||opBusy.current||!enabled)return;invalidate();setList(null);setOffset(0);
   await operation(()=>rescan?backend.nameReviewRescan():backend.nameReviewChooseFolder(recursive),async result=>{if(result&&scope!=='selected')setScope('selected');else await load(0,query,mode,scope);});
 };
 const select=async item=>{
   if(hidden||opBusy.current||!enabled||item.directory)return;
   context.current++;statusSeq.current++;setStatusBusy(false);setRecorded(null);setSelected(item);setPreview(null);setCollision(null);setDraft(item.name);setError('');
   await operation(()=>backend.nameReviewPrepare(item.id),p=>{setPreview(p);if(p.options?.length)setDraft(p.options[0].name);});
 };
 async function applyRename(r,current){
   onMessage?.(r.updated?'已改名'+(r.learned?'，本地命名习惯已学习':'')+(r.learningWarning?'；'+r.learningWarning:'')+(r.cleanupWarning?'；'+r.cleanupWarning:''):'名称未改变');
   if(current()){invalidate();setList(null);await load();}
 }
 const confirm=async()=>{
   if(hidden||opBusy.current||!enabled||!selected||!preview?.token||draft.trim()===preview.originalName||!draft.trim())return;
   const token=preview.token,name=draft,learnThis=!!state.nameLearning&&learn;setCollision(null);
   await operation(async()=>{
     if(typeof backend.nameReviewCheckTarget==='function'){
       const c=await backend.nameReviewCheckTarget(token,name);
       if(c.status==='collision')return {collision:c};
     }
     return {rename:await backend.nameReviewConfirm(token,name,learnThis)};
   },async(r,current)=>{
     if(r.collision){if(current())setCollision(r.collision);return;}
     await applyRename(r.rename,current);
   },{confirmed:true});
 };
 const resolveCollision=async choice=>{
   if(hidden||opBusy.current||!enabled||!collision?.planId)return;
   const plan=collision.planId,learnThis=!!state.nameLearning&&learn;setCollision(null);
   await operation(()=>backend.nameReviewResolveConflict(plan,choice,learnThis),async(r,current)=>{
     if(r.renamed){await applyRename(r.rename,current);return;}
     onMessage?.(r.keptExisting?'已保留同名文件并回收当前版本':r.warning||'未确认完成，保留恢复记录');
     if(current()){invalidate();setList(null);await load();}
   },{confirmed:true});
 };
 return <section id="names" className={`tab${hidden?' hidden':''}`}>
   <div className="section-head"><div><h2>命名整理待办</h2><p>从历史或主动选择的本地目录查找疑似无意义名称、重名编号；未整理过的文件也支持。全部本机识别，不上传。</p></div><button className="btn-ghost" disabled={busy} onClick={()=>reload()}>刷新列表</button></div>
   {state.developerMode&&<div className="name-review-privacy panel"><strong>本地识别</strong><span>PDF、图片OCR、文本和Office文字预览；只有确认才改名。</span><label className="check"><input type="checkbox" checked={state.nameLearning===true} onChange={e=>onSavePreferences({nameLearning:e.target.checked})}/> 本地学习命名习惯</label></div>}
   {state.nameReviewEnabled===false&&<p role="status" className="recovery-warning">开发者配置已关闭内容预览；请启用后再识别。</p>}
   <div className="panel name-review-privacy"><button disabled={busy||!enabled} onClick={()=>scan(false)}>选择本地文件夹</button><label className="check"><input type="checkbox" checked={recursive} disabled={busy||!enabled} onChange={e=>setRecursive(e.target.checked)}/> 包含子目录</label>{list?.scanInfo&&<><button disabled={busy||!enabled} onClick={()=>scan(true)}>重新扫描所选目录</button><span title={list.scanInfo.root}>{list.scanInfo.root} · {list.scanInfo.visited} 项{list.scanInfo.truncated?" · 达到扫描上限，结果不完整":""}{list.scanInfo.skipped?" · 跳过 "+list.scanInfo.skipped+" 项":""}</span></>}</div>
   {!hidden&&<details className="name-password-panel"><summary>受密码保护的 PDF（需要时展开）</summary><PdfPasswordPanel onMessage={onMessage}/></details>}
   <div className="name-review-grid">
    <article className="panel name-review-list">
      <div className="rule-search-bar"><input aria-label="搜索待命名文件" type="search" placeholder="搜索文件名、路径或原因" disabled={busy} value={query} onChange={e=>setQuery(e.target.value)}/><select aria-label="命名候选范围" disabled={busy} value={mode} onChange={e=>setMode(e.target.value)}><option value="suggested">仅建议改名</option><option value="all">全部候选</option></select></div><label>候选来源<select aria-label="候选来源" disabled={busy} value={scope} onChange={e=>setScope(e.target.value)}><option value="history">整理历史</option><option value="selected">所选目录</option><option value="both">历史及所选目录</option></select></label>
      <p role="status">{list?.total??'—'} 个符合条件的文件</p>{Boolean(list?.missingCount||list?.unknownCount)&&<p role="status">已隐藏 {list.missingCount||0} 个当前不存在的文件；{list.unknownCount||0} 个暂不可核实，仍保留记录。</p>}
      <div className="actions" hidden={!state.developerMode}><button aria-label="只读检查本页文件状态" disabled={busy||statusBusy||!list?.items?.length} onClick={checkStatus}>{statusBusy?'正在检查…':'查看本页规则状态'}</button></div>
      {recorded&&<p role="status">快照：{new Date(recorded.checkedAt).toLocaleTimeString()}。仅读取已记录的文件身份与规则历史；不读取正文，历史成功不代表当前内容已验收。</p>}
      {!list?.items?.length&&<p className="empty">暂无符合条件的文件；可选择本地目录进行扫描。</p>}
      {list?.items?.map(item=>{const r=recorded?.rows?.find(x=>x.id===item.id),last=r?.successes?.[0],label={unknown:'状态未知',blocked:'有未完成事务',observed:'已观察，尚无成功记录','no-record':'无该身份记录','historical-success':'历史成功记录'}[r?.status];return <div key={item.id}><button type="button" className={`name-candidate ${selected?.id===item.id?'selected':''}`} disabled={busy||statusBusy||state.nameReviewEnabled===false||item.directory} onClick={()=>select(item)}><strong>{item.name}</strong><span>{item.reason}{item.scan?' · 未归档文件':''}{item.directory?' · 文件夹请使用批量改名':''}</span><small title={item.file}>{item.file}</small>{r&&<small>{label}{r.reason?' · '+r.reason:''}{last?' · '+(last.rule_name||last.rule_id)+' '+new Date(last.last_success).toLocaleString():''}{r.observed?' · 首次观察 '+new Date(r.observed.first_seen).toLocaleString():''}</small>}</button>{r?.status==='blocked'&&<div className="recovery-warning" role="status">{r.pending.map(x=><div key={x.id}>{x.kind==='copy'?'复制':'改名'} · {x.phase==='failed'?'失败待核验':'登记未完成'} · {new Date(x.updated_at).toLocaleString()}</div>)}{r.pendingTruncated&&<small>另有登记，请查看恢复中心。</small>}</div>}</div>})}
      {list&&<div className="preview-pager"><button disabled={busy||offset<=0} onClick={()=>reload(Math.max(0,offset-30))}>上一页</button><span>{Math.floor(offset/30)+1} / {Math.max(1,Math.ceil(list.total/30))}</span><button disabled={busy||list.nextOffset==null} onClick={()=>reload(list.nextOffset)}>下一页</button></div>}
    </article>
    <article className="panel name-review-detail">
      <div className="section-label"><div><h2>文件预览与改名</h2><p>识别不确定时手动输入文件名。</p></div>{selected&&<button disabled={busy} onClick={()=>backend.open(selected.file)}>定位文件</button>}</div>
      {!selected&&!busy&&<div className="empty workspace-empty">选择左侧一个文件开始本地预览</div>}
      {selected&&<strong className="name-review-current">{selected.name}</strong>}
      {busy&&<p role="status">本地识别或安全改名进行中；不上传文件。</p>}
      {error&&<p role="alert" className="recovery-warning">{error}</p>}
      {selected&&!preview&&!busy&&enabled&&<button onClick={()=>select(selected)}>重新预览</button>}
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
       {preview.options?.map(o=><button key={o.style} className={`name-option ${draft===o.name?'selected':''}`} disabled={busy} onClick={()=>{setDraft(o.name);setCollision(null);}}>{o.name}</button>)}
       <label>新文件名（保留扩展名）<input aria-label="新文件名" value={draft} onChange={e=>{setDraft(e.target.value);setCollision(null);}} disabled={busy}/></label>
       {state.nameLearning===true&&<label className="check"><input type="checkbox" checked={learn} onChange={e=>setLearn(e.target.checked)}/> 从本次确认的命名模板学习（不会上传或保存提取正文）</label>}
       {collision&&<section className="panel recovery-warning" aria-label="同名冲突">
        <h3>同目录已有同名文件</h3><p>当前：{collision.original}；同名：{collision.desired}。</p>
        <p>{collision.comparison?(collision.comparison.sameObject?'两个名称指向同一文件，不回收':collision.comparison.identical?'文件完整内容摘要一致，可选择留一份。':'两份内容不同，请核对后决定。'):(collision.reason||'无法核验内容，不覆盖。')}</p>
        {collision.comparison?.differences?.available&&<details><summary>查看差异节选</summary><div className="version-compare-grid">{['removed','added'].map(side=><pre key={side} className="name-review-excerpt">{collision.comparison.differences[side+'Entries'].map(x=>x.text).join('\n')}</pre>)}</div></details>}
        <div className="actions">{collision.alternate&&<button disabled={busy} onClick={()=>{setDraft(collision.alternate);setCollision(null);}}>保留两份 · 使用 {collision.alternate}</button>}{collision.planId&&<><button disabled={busy} onClick={()=>resolveCollision('existing')}>保留同名件，回收当前件</button><button disabled={busy} onClick={()=>resolveCollision('current')}>保留当前件，回收同名件后改名</button></>}</div>
        <p>回收使用系统回收站；文件变化或核验失败即停止，不直接覆盖。</p>
       </section>}
       <div className="actions"><button disabled={busy} onClick={()=>invalidate()}>暂不处理</button><button className="primary" disabled={busy||!enabled||!draft.trim()||draft.trim()===preview.originalName} onClick={confirm}>确认安全改名</button></div>
      </>}
    </article>
   </div>
 </section>;
}
