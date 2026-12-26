import React,{useState} from 'react';
import {useBackend} from '../backend.jsx';
export function AppSweepPanel(){
 const backend=useBackend(),[busy,setBusy]=useState(false),[model,setModel]=useState(null),[message,setMessage]=useState(''),[error,setError]=useState(''),[page,setPage]=useState(0);
 async function run(capture){if(busy)return;if(capture&&!window.confirm('将当前系统应用登记或直接App包标识保存在本机供今后比较？仅核查应用元数据，不卸载、删除、读取用户资料或上传。'))return;setBusy(true);setError('');setMessage('');setPage(0);try{if(capture){setModel(null);const r=await backend.appSweepCapture();setMessage(r.supported?'已记录当前 '+r.currentCount+' 项应用登记，本机累计 '+r.knownCount+' 项。':'平台暂不支持。');}else setModel(await backend.appSweepReview());}catch(e){setError(e.message);}finally{setBusy(false);}}
 async function archive(row){if(busy||!window.confirm('只有你能确认该目录是否仍需使用。请先关闭对应应用，核对重要资料已备份；同意只读检查此目录并选择独立归档位置？'))return;setBusy(true);setError('');setMessage('');try{
  const p=await backend.appSweepArchivePrepare(row.token,true);if(!p)return;
  if(!window.confirm('应用：'+p.name+'\n原目录：'+p.source+'\n归档目录：'+p.target+'\n'+p.entries+'项，'+(p.bytes/1048576).toFixed(2)+' MB。\n核验后移出原位置，可能影响应用设置；不会永久清除，历史中可撤销。确认执行？'))return;
  const r=await backend.appSweepArchiveConfirm(p.planId,true);setModel(null);setPage(0);setMessage('已归档。可在整理历史中撤销。'+(r.warning||''));
 }catch(e){setError(e.message);}finally{setBusy(false);}}
 return <article className="panel"><h3>应用残留候选检查</h3><p>先记录本机应用基线，日后手工检查未再发现的应用。Windows匹配用户AppData同名目录；macOS仅比较两个直接Applications目录，并按Bundle ID匹配用户Library目录。不递归读取用户资料，不碰共享或系统组件，不自动卸载或删除，也不证明应用已卸载。可对已核对候选手动归档，需关闭应用并二次确认；保留历史和撤销。</p>
 <div className="actions"><button disabled={busy} onClick={()=>run(true)}>记录当前本机基线</button><button disabled={busy} onClick={()=>run(false)}>只读检查可能残留</button></div>
 {message&&<p role="status">{message}</p>}{model&&<><p>{model.reason}</p>{model.supported&&<p>当前登记 {model.currentCount} 项 · 已记录 {model.knownCount} 项 · 可能消失 {model.missingCount??'未知'} 项 · 候选 {model.candidates?.length??0} 项{model.complete?'':'（检查不完整）'}。</p>}
 {model.diagnostics&&<p>检查统计：{Object.entries({rootsUnavailable:'根目录不可用',unsafeRoot:'根目录无法安全核验',localAliases:'已核验同目录重复替身',unknownAliases:'未知替身',aliasChanged:'替身或目标已变化',aliasOutsideRoot:'外部路径替身',aliasNested:'嵌套或无效路径替身',aliasUnverifiedTarget:'未独立核验目标',nonDirectoryBundles:'非目录App',unreadableBundles:'应用标识无法核验',changedRoots:'目录扫描时变化',budgetExceeded:'超出扫描预算'}).filter(([key])=>model.diagnostics[key]>0).map(([key,label])=>label+' '+model.diagnostics[key]).join(' · ')||'无异常分类'}。不会记录应用名称或私人路径到诊断日志。</p>}
 {model.candidates?.slice(page*8,page*8+8).map(row=><div key={row.token} className="rule-card"><strong>{row.name}{row.publisher?' · '+row.publisher:''}</strong><p>{row.file}</p><p>上次曾登记 {new Date(row.lastSeen).toLocaleString()}，目录修改 {new Date(row.modified).toLocaleString()}</p><button onClick={async()=>{try{await backend.appSweepLocate(row.token);}catch(e){setError(e.message);}}}>定位供人工核对</button><button disabled={busy||!model.complete} onClick={()=>archive(row)}>手动移出并归档</button></div>)}
 <div className="actions"><button disabled={page===0} onClick={()=>setPage(page-1)}>上一页</button><button disabled={(page+1)*8>=(model.candidates?.length??0)} onClick={()=>setPage(page+1)}>下一页</button></div></>}
 {error&&<p role="alert">{error}</p>}</article>;
}
