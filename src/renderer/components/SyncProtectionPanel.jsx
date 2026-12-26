import React,{useState} from 'react';
import {useBackend} from '../backend.jsx';
export function SyncProtectionPanel({state,onSavePreferences}){
 const backend=useBackend(),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const roots=state.syncProtectedRoots||[];
 async function save(next){setBusy(true);setError('');try{await onSavePreferences({syncProtectedRoots:next});}catch(e){setError(e.message);}finally{setBusy(false)}}
 return <article className="panel">
  <h3>同步目录保护（Synology Drive 等）</h3>
  <p>标记同步根目录后，不自动整理目录中的已有文件；普通文件在根目录外完成校验再发布，保留源文件。远端同步完成由客户端确认。</p>
  {roots.map(root=><div className="watch-item" key={root}><span className="path">{root}</span><button type="button" disabled={busy} onClick={()=>{if(window.confirm('取消该目录保护？后续自动整理可能修改同步文件并传播到其他设备。'))save(roots.filter(v=>v!==root))}}>取消保护</button></div>)}
  <div className="actions"><button type="button" disabled={busy} onClick={async()=>{try{const root=await backend.choose();if(root)await save([...roots,root]);}catch(e){setError(e.message);}}}>添加同步根目录</button><button type="button" disabled={busy||!state.destination} onClick={()=>save([...roots,state.destination])}>保护当前默认归档目录</button></div>
  <small>不读取同步软件内部数据库。macOS 系统 CloudStorage 按需目录默认拒绝自动读取和归档，无须手动添加；普通本机同步根仍需明确标记。未知状态不强制下载，原件不自动删除。</small>
  {error&&<p role="alert" className="recovery-warning">{error}</p>}
 </article>;
}
