import React,{useState} from 'react';
import {useBackend} from '../backend.jsx';
function bytes(n){if(!Number.isFinite(n))return '未知';return n>=1024**3?(n/1024**3).toFixed(2)+' GB':n>=1024**2?(n/1024**2).toFixed(1)+' MB':Math.round(n/1024)+' KB';}
export function RecycleReviewPanel(){
 const backend=useBackend(),[days,setDays]=useState(30),[limitGB,setLimit]=useState(5),[result,setResult]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[page,setPage]=useState(0),[volume,setVolume]=useState(null);
 async function check(){if(busy)return;setBusy(true);setError('');setPage(0);setVolume(null);try{setResult(await backend.reviewRecycle({days:Number(days),limitGB:Number(limitGB)}));}catch(e){setError(e.message);setResult(null);}finally{setBusy(false);}}
 async function checkVolume(){if(busy)return;setBusy(true);setError('');setPage(0);try{const v=await backend.reviewRecycleVolume({days:Number(days),limitGB:Number(limitGB)});if(v){setVolume(v);setResult(v.reports[0]||null);}}catch(e){setError(e.message);setResult(null);setVolume(null);}finally{setBusy(false);}}
 return <article className="panel"><h3>系统回收站保留检查</h3><p>仅在主动点击后读取本机回收站元数据，不自动删除或清空。按实际删除日期筛选，容量仅作预警；未知日期不列入超龄候选。</p>
 <div className="form-grid"><label>保留天数<input type="number" min={1} max={3650} value={days} onChange={e=>setDays(e.target.value)}/></label><label>容量预警（GB）<input type="number" min={0.1} max={10000} step={0.1} value={limitGB} onChange={e=>setLimit(e.target.value)}/></label></div>
 <button disabled={busy} onClick={check}>{busy?'检查系统元数据…':'只读检查'}</button>
 {typeof backend.reviewRecycleVolume==='function'&&<button disabled={busy} onClick={checkVolume}>Linux：选择本机卷回收站</button>}
 {volume&&<><p>{volume.scope}。{volume.reason}</p><div className="actions">{volume.reports.map((row,i)=><button key={i} disabled={row===result} onClick={()=>{setResult(row);setPage(0)}}>{row.scope}</button>)}</div></>}
 {result?.supported===false&&<p>{result.reason}</p>}
 {result?.supported&&<>{result.reason&&<p>{result.reason}</p>}<p>{result.scope||'系统回收站'}：{result.totalCount??'未知'} 项 · {bytes(result.totalBytes)}；{result.overLimit===null?'总容量未知':result.overLimit?'超过预警阈值':'未超过预警阈值'}。</p>{result.totalBytes===null&&<p>已核查普通文件大小 {bytes(result.knownTotalBytes)}；{result.unknownTotalSize} 项大小未知（不递归读取文件夹）。</p>}{result.cachedDirectoryCount>0&&<p>系统目录大小缓存：{result.cachedDirectoryCount} 个目录 · {bytes(result.cachedDirectoryBytes)}（历史磁盘占用估算；未遍历目录，不计入已核验总量或容量预警）。超龄目录缓存 {bytes(result.cachedOldDirectoryBytes)}。</p>}<p>检查时保留 {result.days} 天 · 已读取 {result.scanned} 项 · {result.complete?'完整枚举':'部分/不稳定枚举，不据此推定全部'} · 未知日期/不可读 {result.unknownCount} 项{result.orphanCount?'；文件与元数据不一致 ' + result.orphanCount + ' 项':''}。</p><p>超龄候选：{result.candidates.length} 项 · 已知大小 {bytes(result.knownOldBytes)} · {result.unknownOldSize} 项大小未知，不保证删除能释放该空间。</p>
 {result.candidates.slice(page*12,page*12+12).map((item,index)=><div key={page*12+index} className="rule-card"><strong>{item.name}</strong><p>{item.from||'原位置未知'} · {item.directory?'文件夹':'文件'} · {bytes(item.bytes)}{Number.isFinite(item.directoryCachedBytes)?'（系统缓存约 '+bytes(item.directoryCachedBytes)+'）':''} · 删除日期 {new Date(item.deleted).toLocaleString()}</p></div>)}
 <div className="actions"><button disabled={page===0} onClick={()=>setPage(page-1)}>上一页</button><button disabled={(page+1)*12>=result.candidates.length} onClick={()=>setPage(page+1)}>下一页</button>{result.canOpen!==false?<button onClick={async()=>{try{await backend.openRecycle();}catch(e){setError(e.message);}}}>打开系统回收站，人工核对处理</button>:<span>请用系统文件管理器人工核对。</span>}</div>
 <small>检查结果仅显示在本机界面，不上传。系统回收站中的永久删除由用户自行确认。</small></>}
 {error&&<p role="alert">{error}</p>}</article>;
}
