import React,{useRef,useState} from 'react';
import {useBackend} from '../backend.jsx';
import {VersionReviewTab} from './VersionReviewTab.jsx';
import {NameReviewTab} from './NameReviewTab.jsx';
import {createLatestReviewReadQueue} from '../../shared/latest-review-read.mjs';

// Keep both existing transactions intact; only their browsing context is shared.
// Changing mode, scope, filter or scan revision invalidates the child preview.
function ReviewWorkbenchContent({tab,state,onNavigate,onSavePreferences,onMessage}){
 const backend=useBackend(),[mode,setMode]=useState('suggested'),[query,setQuery]=useState(''),[scope,setScope]=useState('history'),[recursive,setRecursive]=useState(true),[scanInfo,setScanInfo]=useState(null),[scanning,setScanning]=useState(false),[revision,setRevision]=useState(0),[nameBusy,setNameBusy]=useState(false),[versionBusy,setVersionBusy]=useState(false),[error,setError]=useState('');
 const reads=useRef(null);if(!reads.current)reads.current=createLatestReviewReadQueue();
 const active=tab==='names'||tab==='versions',enabled=tab==='versions'?state.versionReviewEnabled!==false:state.nameReviewEnabled!==false,busy=scanning||nameBusy||versionBusy;
 async function scan(refresh){
  if(busy||!enabled||!active)return;
  setScanning(true);setError('');
  try{const r=await (refresh?backend.nameReviewRescan(recursive):backend.nameReviewChooseFolder(recursive));if(r){setScanInfo(r);setRecursive(r.recursive===true);setScope('selected');setRevision(n=>n+1);}}
  catch(e){setError(String(e?.message||e).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,''));}
  finally{setScanning(false);}
 }
 function related(file,targetMode){if(targetMode==='names')setMode('all');setQuery(file);onNavigate(targetMode);}
 const shared={query,scope,revision,reads:reads.current,scanning,mode,setMode,onScanInfo:setScanInfo,onChanged:()=>setRevision(n=>n+1)};
 return <>
  {active&&<div className="panel review-workbench-controls">
   <div className="review-workbench-modes" aria-label="文件整理方式">
    <button data-review-mode="names" className={tab==='names'?'primary':'btn-ghost'} aria-pressed={tab==='names'} disabled={scanning} onClick={()=>onNavigate('names')}>整理名称</button>
    <button data-tab="versions" data-review-mode="versions" className={tab==='versions'?'primary':'btn-ghost'} aria-pressed={tab==='versions'} disabled={scanning} onClick={()=>onNavigate('versions')}>比较版本</button>
   </div>
   <div className="review-workbench-filters">
    <input aria-label={tab==='versions'?'搜索版本组':'搜索待命名文件'} type="search" placeholder="搜索文件名或路径" value={query} disabled={busy||!enabled} onChange={e=>setQuery(e.target.value)}/>
    <select aria-label={tab==='versions'?'版本候选来源':'候选来源'} value={scope} disabled={busy||!enabled} onChange={e=>setScope(e.target.value)}><option value="history">整理历史</option><option value="selected">所选目录</option><option value="both">历史及所选目录</option></select>
    <button disabled={busy||!enabled} onClick={()=>scan(false)}>选择本地文件夹</button>
    {!!scanInfo&&<button disabled={busy||!enabled} onClick={()=>scan(true)}>重新扫描所选目录</button>}
    <label className="check"><input type="checkbox" checked={recursive} disabled={busy||!enabled} onChange={e=>{setRecursive(e.target.checked);setRevision(n=>n+1);}}/> 包含子目录</label>
   </div>
   {scanInfo&&<small title={scanInfo.root}>{scanInfo.root} · {scanInfo.recursive?'实际扫描包含子目录':'实际扫描仅当前目录'}{recursive!==!!scanInfo.recursive?'（范围已更改，重新扫描后生效）':''}{scanInfo.truncated?' · 扫描达到上限，结果不完整':''}</small>}
   {scanning&&<p role="status">正在扫描文件夹（仅元数据）…</p>}{error&&<p role="alert" className="recovery-warning">{error}</p>}
  </div>}
  <NameReviewTab hidden={tab!=='names'} state={state} shared={{...shared,onBusy:setNameBusy}} onRelated={file=>related(file,'versions')} onSavePreferences={onSavePreferences} onMessage={onMessage}/>
  <VersionReviewTab hidden={tab!=='versions'} state={state} shared={{...shared,onBusy:setVersionBusy}} onRename={file=>related(file,'names')}/>
 </>;
}

// Normalize inactive tabs in App; preserve browsing state without re-rendering on unrelated navigation.
export const ReviewWorkbench=React.memo(ReviewWorkbenchContent);
