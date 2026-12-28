import React,{useState,useEffect} from 'react';
import {useBackend} from '../backend.jsx';
export function ReleaseCheckPanel(){
 const backend=useBackend(),[current,setCurrent]=useState(null),[busy,setBusy]=useState(false),[result,setResult]=useState(null),[error,setError]=useState(''),[download,setDownload]=useState({state:'idle'}),[opening,setOpening]=useState(false);
 const canDownload=typeof backend.publicUpdateStatus==='function'&&typeof backend.publicUpdateDownload==='function';
 useEffect(()=>{let active=true;backend.publicReleaseInfo().then(r=>{if(active)setCurrent(r.current);}).catch(()=>{});if(canDownload)backend.publicUpdateStatus().then(r=>{if(active)setDownload(r);}).catch(()=>{});return()=>{active=false;};},[backend,canDownload]);
 const downloading=['checking','downloading','verifying'].includes(download.state);
 useEffect(()=>{if(!canDownload||!downloading)return;let active=true;
   const timer=setInterval(()=>backend.publicUpdateStatus().then(r=>{if(active)setDownload(r);}).catch(()=>{}),400);
   return()=>{active=false;clearInterval(timer);};
 },[backend,canDownload,downloading]);
 async function check(){if(busy)return;setBusy(true);setError('');setResult(null);try{setResult(await backend.publicReleaseCheck());}catch(e){setError('暂时无法检查更新，不影响离线使用。可打开官方发行页查看。');}finally{setBusy(false);}}
 async function start(){if(!canDownload||!result?.latest||downloading)return;setError('');setDownload({state:'checking',version:result.latest,bytes:0,total:null});
  try{setDownload(await backend.publicUpdateDownload(result.latest));}catch(e){setDownload({state:'failed'});setError(String(e?.message||e).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,''));}}
 async function open(){if(download.state!=='ready'||opening)return;setOpening(true);setError('');try{await backend.publicUpdateOpen(download.token);}catch(e){setError(String(e?.message||e).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,''));}finally{setOpening(false);}}
 const labels={'update-available':'有新版正式发行','up-to-date':'已是最新正式版','ahead-of-stable':'当前开发版本较公开正式版更新','no-stable-release':'公开端点未返回正式发行','unavailable':'暂时无法获取正式版本'};
 const mib=n=>(n/1024/1024).toFixed(1)+' MB';
 return <article className="panel" id="releaseCheckPanel">
  <h3>版本与更新</h3><p>当前安装版本：{current||'未知'}。主动检查时连接 GitHub 公开发行页，不上传文件、路径、配置或安装版本，不后台自动更新。</p>
  <div className="actions"><button disabled={busy||downloading} onClick={check}>{busy?'正在连接公开发行页…':'检查正式版本（刷新）'}</button><button onClick={async()=>{try{await backend.publicReleasePage();}catch(e){setError(e.message);}}}>打开官方发行页</button></div>
  {result&&<><p role="status">{labels[result.status]}{result.latest?' · 最新正式版 '+result.latest:''}。{result.detail?' '+result.detail+'。':''}{result.checkedAt?' 核对时间：'+new Date(result.checkedAt).toLocaleTimeString()+'。':''}{result.source==='official-redirect'?' 由 GitHub 官方 Latest 页面核对。':''}</p>
  {canDownload&&result.status==='update-available'&&!downloading&&download.state!=='ready'&&<button className="primary" onClick={start}>下载 {result.latest} 安装包</button>}</>}
  {downloading&&<div className="panel" role="status"><p>{download.state==='checking'?'正在确认官方发行及校验清单…':download.state==='verifying'?'正在重新核验已下载文件…':'正在下载 '+(download.name||'安装包')+' · '+mib(download.bytes||0)+(download.total?' / '+mib(download.total):'')}</p>
   {download.total>0&&<progress value={download.bytes||0} max={download.total} style={{width:'100%'}}/>}
   <button onClick={()=>backend.publicUpdateCancel().catch(e=>setError(e.message))}>取消下载</button></div>}
  {download.state==='ready'&&<div className="panel"><p>已下载并核验：{download.name}（{mib(download.bytes)}）。</p><p className="muted">SHA-256 与官方发行清单一致；不代表数字签名或公证。</p><button className="primary" disabled={opening} onClick={open}>{opening?'正在确认…':'确认安装 / 打开安装包'}</button></div>}
  {download.error&&<p role="alert" className="recovery-warning">{download.error}。可通过官方发行页手工更新。</p>}
  {error&&<p role="alert">{error}</p>}
 </article>;
}
