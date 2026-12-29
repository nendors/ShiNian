import React,{useEffect,useState} from 'react';
import {useBackend} from '../backend.jsx';

const hintText=hint=>({dirty:'检测到整理目录变化，建议更新',uncertain:'监控事件不完整，建议重新核验',checked:'已完成最近一次复核（非实时）',protected:'同步或私有路径保护，暂停变化提示',unknown:'尚无实时核验，按需更新'}[hint?.status]||'按需更新');
export function GraphTab(){
 const backend=useBackend(),[rows,setRows]=useState([]),[preview,setPreview]=useState(null),[busy,setBusy]=useState(false),[status,setStatus]=useState(''),[editor,setEditor]=useState(null),[query,setQuery]=useState('');
 const reload=async()=>setRows(await backend.graphList());
 useEffect(()=>{let active=true;const stop=backend.onGraphHints?.(hints=>{if(active&&Array.isArray(hints)){const byId=new Map(hints.map(h=>[h.id,h]));setRows(rows=>rows.map(r=>byId.has(r.id)?{...r,hint:byId.get(r.id)}:r));}});
  backend.graphList?.().then(r=>{if(active)setRows(r);}).catch(e=>{if(active)setStatus(e.message);});return()=>{active=false;stop?.();};},[backend]);
 const acceptPreview=p=>{if(!p)return;if(p.unchanged)setStatus(p.warning);else {setEditor(null);setPreview(p);}};
 const page=async(row,anchor=null,search='',offset=0)=>{
  const result=await backend.graphRelationPage(row.id,{revision:row.revision||1,anchor:anchor?.id||null,search,offset});
  setEditor({row,anchor,search,...result});
 };
 const editItem=async item=>{
  if(!editor.anchor){setQuery('');await page(editor.row,item);return;}
  const edit=item.relation?{op:'remove',from:item.relation.from,to:item.relation.to}:{op:'add',from:editor.anchor.id,to:item.id};
  acceptPreview(await backend.graphRelationPreview(editor.row.id,editor.revision,edit));
 };
 const run=async fn=>{if(busy)return;setBusy(true);setStatus('');try{await fn();}catch(e){setStatus(e.message||String(e));}finally{setBusy(false);}};
 return <div className="graph-workbench">
  <div className="card graph-card">
   <h2>让文件目录自己成为导航</h2>
   <p>选择一个本机目录，预览后生成「文件关系图.html」。把整个目录交给其他人，无需安装拾年也能搜索、浏览、跳转文件。</p>
   <p className="muted">只读取文件名、相对路径与必要元数据。不上传、不读正文；名称相似仅为线索。仅能刷新已登记且未被修改的生成图谱，不覆盖其他同名文件。</p>
   <div className="row"><button className="primary" disabled={busy||!!preview} onClick={()=>run(async()=>{acceptPreview(await backend.graphChoose());})}>选择目录并预览</button><button disabled={busy} onClick={()=>run(reload)}>刷新列表</button></div>
   {preview&&<div className="graph-preview" role="region" aria-label={preview.relationPreview?'关联变更预览':preview.refresh?'刷新预览':'生成预览'}>
    <h3>{preview.relationPreview?'确认手动关联变更':('确认'+(preview.refresh?'刷新':'生成')+' '+preview.targetName)}</h3>
    <p>{preview.root}</p><p>{preview.fileCount} 个文件 · 跳过 {preview.skipped} 项 · {Math.ceil(preview.bytes/1024)} KB</p>
    {preview.relationPreview&&<div className="graph-relation-summary"><strong>{preview.relationPreview.op==='add'?'新增关联':'仅移除手动关联'}</strong><p>{preview.relationPreview.from}</p><p>↕ {preview.relationPreview.to}</p><p>原文件不变；名称相似提示可能仍显示。</p></div>}
    {preview.delta&&<p>新增 {preview.delta.added} · 修改 {preview.delta.changed} · 移动 {preview.delta.moved} · 移出索引 {preview.delta.removed} · 未变 {preview.delta.unchanged}</p>}<p>{preview.warning}</p><ul>{preview.relativeExamples.map(p=><li key={p}>{p}</li>)}</ul>
    <div className="row"><button disabled={busy} onClick={()=>setPreview(null)}>取消</button><button className="primary" disabled={busy} onClick={()=>run(async()=>{const token=preview.token;setPreview(null);const r=await backend.graphConfirm(token);await reload();setStatus(r.warning||(r.refreshed?'已安全刷新，可以打开新版图谱。':'图谱已生成，可以在下方打开。'));})}>{preview.relationPreview?"确认关联变更":preview.refresh?"确认刷新":"确认生成"}</button></div>
   </div>}
   {editor&&<div className="graph-preview graph-relation-editor" role="region" aria-label="手动关联文件">
    <div className="row"><h3>{editor.anchor?'选择第二个文件':'选择第一个文件'}</h3><button disabled={busy} onClick={()=>setEditor(null)}>关闭</button></div>
    <p>{editor.row.root}</p><p className="muted">仅从上次登记的文件索引选择，不读取正文。预览时会重新核验当前目录。</p>
    {editor.anchor&&<div className="row"><p className="graph-selected">第一个文件：{editor.anchor.relative}</p><button disabled={busy} onClick={()=>run(async()=>{setQuery('');await page(editor.row);})}>重新选择</button></div>}
    <form className="row graph-search" onSubmit={e=>{e.preventDefault();run(()=>page(editor.row,editor.anchor,query.trim()));}}><input aria-label="搜索相对路径" maxLength={256} value={query} onChange={e=>setQuery(e.target.value)} placeholder="搜索文件名或相对路径"/><button disabled={busy} type="submit">搜索</button></form>
    <ul className="graph-candidates">{editor.items.filter(item=>item.id!==editor.anchor?.id).map(item=><li key={item.id}><span>{item.relative}</span><button disabled={busy} onClick={()=>run(()=>editItem(item))}>{!editor.anchor?'选择':item.relation?'移除关联':'建立关联'}</button></li>)}</ul>
    {!editor.items.length&&<p>没有匹配的文件。</p>}
    <div className="row"><button disabled={busy||editor.offset===0} onClick={()=>run(()=>page(editor.row,editor.anchor,editor.search,Math.max(0,editor.offset-30)))}>上一页</button><span>第 {Math.floor(editor.offset/30)+1} 页</span><button disabled={busy||editor.nextOffset===null} onClick={()=>run(()=>page(editor.row,editor.anchor,editor.search,editor.nextOffset))}>下一页</button></div>
   </div>}
   {status&&<p role="status" className="graph-status">{status}</p>}
  </div>
  <div className="card graph-card"><h2>本机已生成的图谱</h2>{rows.length===0?<p className="muted">还没有图谱。</p>:<ul className="graph-records">{rows.map(row=><li key={row.id}><div><strong>{row.root}</strong><p>{row.fileCount} 个文件 · {new Date(row.updatedAt||row.createdAt).toLocaleString()}</p><p className={row.hint?.status==='dirty'||row.hint?.status==='uncertain'?'graph-hint':'muted'}>{hintText(row.hint)}</p></div><div className="row"><button disabled={busy||!!preview} onClick={()=>run(async()=>acceptPreview(await backend.graphRefresh(row.id)))}>更新图谱</button><button disabled={busy||!!preview} onClick={()=>run(async()=>{setQuery('');await page(row);})}>手动关联</button><button disabled={busy} onClick={()=>run(async()=>{await backend.graphOpen(row.id);setStatus('已请求系统打开当前图谱。');})}>打开图谱</button></div></li>)}</ul>}
   <p className="muted">已有整理监控可提示目录变化，不新增后台扫描、不自动写图谱。事件提示不是实时完整性证明，可随时预览安全刷新。手动关联只改变登记及离线图谱，不改变原文件。</p>
  </div>
 </div>;
}
