import React,{useState} from 'react';
import {useBackend} from '../backend.jsx';
const bytes=n=>n>=1048576?(n/1048576).toFixed(1)+' MB':(n/1024).toFixed(1)+' KB';
export function TemporaryReviewPanel(){
 const backend=useBackend(),[days,setDays]=useState(30),[result,setResult]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[plan,setPlan]=useState(null),[archiveNotice,setArchiveNotice]=useState('');
 async function run(fn,update=true){if(busy)return;setBusy(true);setError('');try{const next=await fn();if(update)setResult(next);}catch(e){setError(e.message);if(update)setResult(null);}finally{setBusy(false);}}
 async function prepare(row){if(busy||!window.confirm('确认已关闭相关下载程序，此下载碎片确实不再需要继续下载？仅预览手动归档，不删除。'))return;setBusy(true);setError('');setArchiveNotice('');setPlan(null);try{setPlan(await backend.temporaryArchivePrepare(result.token,row.token,true));}catch(e){setError(e.message);}finally{setBusy(false);}}
 async function confirm(){if(busy||!plan||!window.confirm('确认将这一个碎片手动移动到已选独立同卷目录？完整读回核验，保留历史并可撤销。绝不送入回收站。'))return;setBusy(true);setError('');const id=plan.planId;setPlan(null);try{const done=await backend.temporaryArchiveConfirm(id,true);setArchiveNotice('已核验归档：'+done.record.target+(done.warning?'；'+done.warning:'，可从整理记录撤销'));setResult(null);}catch(e){setError(e.message);setResult(null);}finally{setBusy(false);}}
 return <article className="panel"><h3>未完成下载检查</h3><p>仅检查你选中的单层本机目录，筛选超过保留天数的常见下载碎片。日期与后缀不代表文件已废弃，检查不会打开内容、移动、删除或自动回收。确认已关闭相关下载程序后，可对单一候选进行二次确认式独立本机归档（最多512MiB），保留历史和撤销入口。</p>
 <label>保留天数（至少7天）<input type="number" min={7} max={3650} value={days} onChange={e=>setDays(e.target.value)}/></label>
 <button disabled={busy||!Number.isInteger(Number(days))||Number(days)<7||Number(days)>3650} onClick={()=>{setPlan(null);setArchiveNotice('');run(()=>backend.temporaryReviewScan(Number(days)));}}>{busy?'正在核验…':'选择目录并只读检查'}</button>
 {result&&<><p className="path">{result.root}</p><p>超龄候选 {result.count} 项 · 已检查 {result.visited} 项 · 状态未知/路径变化等跳过 {result.skipped} 项 · {result.truncated?'达到扫描上限，结果不完整':'本次枚举结束'}。保留 {result.days} 天；以最后修改和状态变更中较新日期判断。</p>
 {result.rows.map(row=><div className="rule-card" key={row.token}><strong>{row.name}</strong><p>{bytes(row.size)} · 修改 {new Date(row.modified).toLocaleString()} · 状态变更 {new Date(row.changed).toLocaleString()}</p><button disabled={busy} onClick={()=>run(()=>backend.temporaryReviewLocate(result.token,row.token),false)}>在系统文件管理器中定位</button><button disabled={busy||row.size>512*1024*1024} onClick={()=>prepare(row)}>手动归档预览</button></div>)}
 <div className="actions"><button disabled={busy||!result.offset} onClick={()=>run(()=>backend.temporaryReviewPage(result.token,Math.max(0,result.offset-30)))}>上一页</button><button disabled={busy||result.nextOffset===null} onClick={()=>run(()=>backend.temporaryReviewPage(result.token,result.nextOffset))}>下一页</button></div>
 <small>快照有效5分钟；定位前重新检查目录、文件身份与本机状态。仅人工定位或明确确认式归档，绝不自动清理。</small></>}
 {plan&&<div className="rule-card"><strong>手动归档预览（未移动）</strong><p className="path">{plan.source} → {plan.target}</p><p>{bytes(plan.bytes)}；同卷、无覆盖、完整验证；确认后移动并记录历史。</p><button disabled={busy} onClick={confirm}>确认归档这一项</button><button disabled={busy} onClick={()=>setPlan(null)}>取消</button></div>}
 {archiveNotice&&<p role="status">{archiveNotice}</p>}
 {error&&<p role="alert">{error}</p>}</article>;
}
