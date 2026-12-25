import React,{useState} from 'react';
import {useBackend} from '../backend.jsx';
export function AppSweepPanel(){
 const backend=useBackend(),[busy,setBusy]=useState(false),[model,setModel]=useState(null),[message,setMessage]=useState(''),[error,setError]=useState(''),[page,setPage]=useState(0);
 async function run(capture){if(busy)return;if(capture&&!window.confirm('将当前Windows正式卸载登记中的应用名称与发布商保存在本机，供今后比较？不会执行卸载、删除、读取应用内容或上传。'))return;setBusy(true);setError('');setMessage('');setPage(0);try{if(capture){const r=await backend.appSweepCapture();setMessage(r.supported?'已记录当前 '+r.currentCount+' 项正式卸载登记，本机累计 '+r.knownCount+' 项。':'平台暂不支持。');}else setModel(await backend.appSweepReview());}catch(e){setError(e.message);}finally{setBusy(false);}}
 return <article className="panel"><h3>应用残留候选检查</h3><p>Windows 卸载登记比较：先记录本机应用基线，日后手工检查已不再登记的应用。仅匹配用户 AppData 中同名普通目录，不递归读取内容、不碰共享或系统组件，不自动卸载或删除。</p>
 <div className="actions"><button disabled={busy} onClick={()=>run(true)}>记录当前本机基线</button><button disabled={busy} onClick={()=>run(false)}>只读检查可能残留</button></div>
 {message&&<p role="status">{message}</p>}{model&&<><p>{model.reason}</p>{model.supported&&<p>当前登记 {model.currentCount} 项 · 已记录 {model.knownCount} 项 · 可能消失 {model.missingCount??'未知'} 项 · 候选 {model.candidates?.length??0} 项{model.complete?'':'（检查不完整）'}。</p>}
 {model.candidates?.slice(page*8,page*8+8).map(row=><div key={row.token} className="rule-card"><strong>{row.name}{row.publisher?' · '+row.publisher:''}</strong><p>{row.file}</p><p>上次曾登记 {new Date(row.lastSeen).toLocaleString()}，目录修改 {new Date(row.modified).toLocaleString()}</p><button onClick={async()=>{try{await backend.appSweepLocate(row.token);}catch(e){setError(e.message);}}}>定位供人工核对</button></div>)}
 <div className="actions"><button disabled={page===0} onClick={()=>setPage(page-1)}>上一页</button><button disabled={(page+1)*8>=(model.candidates?.length??0)} onClick={()=>setPage(page+1)}>下一页</button></div></>}
 {error&&<p role="alert">{error}</p>}</article>;
}
