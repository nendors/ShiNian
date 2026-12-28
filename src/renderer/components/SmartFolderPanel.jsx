import React,{useEffect,useState} from 'react';
import {useBackend} from '../backend.jsx';
const initial={name:'',contains:'',extension:'',minMB:'',maxMB:'',days:'',recursive:false};
export function SmartFolderPanel(){
 const backend=useBackend(),[open,setOpen]=useState(false),[busy,setBusy]=useState(false),[list,setList]=useState([]),[query,setQuery]=useState(initial),[result,setResult]=useState(null),[active,setActive]=useState(''),[error,setError]=useState('');
 async function work(fn){if(busy)return;setBusy(true);setError('');try{await fn();}catch(e){setError(e.message);}finally{setBusy(false);}}
 useEffect(()=>{if(open)work(async()=>setList(await backend.smartFolderList()));},[open]);
 const change=(key,value)=>setQuery(prev=>({...prev,[key]:value}));
 return <article className="panel"><div className="row"><div><h3>智能文件夹</h3><p>本机保存筛选条件，按需刷新真实文件清单。不会创建监控规则、移动文件或读取内容。</p></div><button onClick={()=>setOpen(v=>!v)}>{open?'收起':'管理查询'}</button></div>
 {open&&<><div className="smart-query-grid">
 <input aria-label="查询名称" placeholder="查询名称" maxLength={80} value={query.name} onChange={e=>change('name',e.target.value)}/>
 <input aria-label="文件名包含" placeholder="文件名包含" maxLength={200} value={query.contains} onChange={e=>change('contains',e.target.value)}/>
 <input aria-label="文件扩展名" placeholder="扩展名（如 pdf）" maxLength={20} value={query.extension} onChange={e=>change('extension',e.target.value)}/>
 <input aria-label="最小大小MB" placeholder="最小 MB" type="number" min="0" value={query.minMB} onChange={e=>change('minMB',e.target.value)}/>
 <input aria-label="最大大小MB" placeholder="最大 MB" type="number" min="0" value={query.maxMB} onChange={e=>change('maxMB',e.target.value)}/>
 <input aria-label="最近修改天数" placeholder="最近修改天数" type="number" min="1" value={query.days} onChange={e=>change('days',e.target.value)}/>
 <label className="check"><input type="checkbox" checked={query.recursive} onChange={e=>change('recursive',e.target.checked)}/>包含子目录</label>
 <button disabled={busy||!query.name.trim()} onClick={()=>work(async()=>{const r=await backend.smartFolderAdd({...query,...Object.fromEntries(['minMB','maxMB','days'].map(k=>[k,query[k]===''?null:Number(query[k])]))});if(r){setList(r);setQuery(initial);}})}>选择目录并保存</button>
 </div>
 {list.map(row=><div className="rule-card" key={row.id}><strong>{row.query.name}</strong><p>{row.root} · {row.query.recursive?'含子目录':'仅直接文件'} · {row.query.contains||''} {row.query.extension?'.'+row.query.extension:''} {row.query.minMB!==null?'≥'+row.query.minMB+'MB':''} {row.query.maxMB!==null?'≤'+row.query.maxMB+'MB':''} {row.query.days?'最近'+row.query.days+'天':''}</p><div className="actions"><button disabled={busy} onClick={()=>work(async()=>{setResult(null);setActive(row.id);setResult(await backend.smartFolderRun(row.id));})}>刷新查询</button><button disabled={busy} onClick={()=>work(async()=>{setList(await backend.smartFolderRemove(row.id));setResult(null);setActive('');})}>移除查询（不删文件）</button></div></div>)}
 {result&&list.some(x=>x.id===active)&&<><p role="status">匹配 {result.total} 项 · 已检查 {result.visited} 项 · 无法核验 {result.skipped} 项{result.truncated?' · 达到扫描上限，结果不完整':''}。结果是本次快照。</p>{result.items.map(item=><div className="rule-card" key={item.file}><strong>{item.file}</strong><p>{(item.size/1048576).toFixed(2)} MB · {new Date(item.modified).toLocaleString()}</p></div>)}<div className="actions"><button disabled={busy||result.offset===0} onClick={()=>work(async()=>setResult(await backend.smartFolderPage(result.token,result.offset-30)))}>上一页</button><button disabled={busy||result.nextOffset===null} onClick={()=>work(async()=>setResult(await backend.smartFolderPage(result.token,result.nextOffset)))}>下一页</button></div></>}
 {error&&<p role="alert">{error}</p>}</>}
 </article>;
}
