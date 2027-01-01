import React,{useState} from 'react';
import {useBackend} from '../backend.jsx';

export function HistoryArchivePanel(){
 const backend=useBackend(),[status,setStatus]=useState(null),[selected,setSelected]=useState(''),[page,setPage]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[query,setQuery]=useState(''),[filter,setFilter]=useState('all');
 const options=status?Array.from(new Map([status.committed,status.largest,...(status.recent||[])].filter(Boolean).map(x=>[x.id,x])).values()):[];
 const run=async f=>{setBusy(true);setError('');setNotice('');try{await f();}catch(e){setError(e.message);}finally{setBusy(false);}};
 const load=()=>run(async()=>{const next=await backend.historyArchiveStatus();setStatus(next);setSelected(next.committed?String(next.committed.id):'');setPage(null);});
 const browse=(offset=0)=>run(async()=>setPage(await backend.historyArchivePage(Number(selected),offset,{query:query.trim(),filter})));
 const save=()=>run(async()=>{const result=await backend.historyArchiveExport(Number(selected));if(result)setNotice('已独立导出 '+result.count+' 条记录，并核验完整字节：'+result.file);});
 return <article className="panel">
  <div className="row"><div><h3>独立历史备份</h3><p>原历史继续保存。独立SQLite逐版本留存，设置完成持久化后才确认，未确认批次不作为可恢复历史导出。</p></div><button disabled={busy} onClick={load}>核验历史备份</button></div>
  {error&&<p role="alert" className="recovery-warning">{error}</p>}
  {notice&&<p role="status" className="path">{notice}</p>}
  {status&&(!status.committed?<p>暂没有已确认的历史批次；{status.prepared||0} 个未确认批次仍保留。</p>:<>
    <p>最新 {status.committed.count} 条 · {status.generations} 个历史批次 · {status.rowVersions} 个独立记录版本 · {status.prepared} 个未确认批次</p>
    <label>历史批次<select value={selected} disabled={busy} onChange={e=>{setSelected(e.target.value);setPage(null);setNotice('');}}>{options.map(o=><option key={o.id} value={o.id}>#{o.id} · {o.count} 条 · {new Date(o.committed_at).toLocaleString()}{o.id===status.largest?.id?' · 历史最多':''}</option>)}</select></label>
    {status.largest?.count>status.committed.count&&<p className="recovery-warning">发现较早批次包含更多历史，可单独核对和导出，不会静默覆盖当前设置。</p>}
    <div className="form-grid"><label>搜索该历史批次<input type="search" value={query} maxLength={256} disabled={busy} onChange={e=>{setQuery(e.target.value);setPage(null);}} placeholder="文件名、路径或失败原因"/></label><label>历史状态<select value={filter} disabled={busy} onChange={e=>{setFilter(e.target.value);setPage(null);}}><option value="all">全部</option><option value="todo">待办与恢复</option><option value="review">重复核验</option><option value="error">失败</option><option value="undone">已撤销</option><option value="success">成功</option></select></label></div>
    <div className="actions"><button disabled={busy||!selected} onClick={()=>browse()}>查看此批次</button><button disabled={busy||!selected} onClick={save}>导出完整历史 JSON</button></div>
    <small>只查看和导出，不自动还原或执行旧文件操作。文件包含历史路径和原始记录，请选择私密本地目录。</small>
    {page&&<><p>已验证批次 #{page.generation} · 共 {page.count} 条 · 匹配 {page.matched??page.count} 条</p>{page.rows.map(r=><div className="rule-card" key={r.index}><strong>{r.action||'历史'} · {r.time||'无时间'}</strong><p className="path">{r.source||'来源未知'}{r.target?' → '+r.target:''}</p>{(r.error||r.skipped)&&<small>{r.error||r.skipped}</small>}{r.undoneAt&&<small>已撤销 {r.undoneAt}</small>}</div>)}<div className="preview-pager"><button disabled={busy||page.offset===0} onClick={()=>browse(Math.max(0,page.offset-20))}>上一页</button><span>第 {Math.floor(page.offset/20)+1} 页</span><button disabled={busy||page.nextOffset==null} onClick={()=>browse(page.nextOffset)}>下一页</button></div></>}
  </>)}
 </article>;
}
