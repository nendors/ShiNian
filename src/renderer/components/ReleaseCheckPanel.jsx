import React,{useState,useEffect} from 'react';
import {useBackend} from '../backend.jsx';
export function ReleaseCheckPanel(){
 const backend=useBackend(),[current,setCurrent]=useState(null),[busy,setBusy]=useState(false),[result,setResult]=useState(null),[error,setError]=useState('');
 useEffect(()=>{let active=true;backend.publicReleaseInfo().then(r=>{if(active)setCurrent(r.current);}).catch(()=>{});return()=>{active=false;};},[backend]);
 async function check(){if(busy)return;setBusy(true);setError('');setResult(null);try{setResult(await backend.publicReleaseCheck());}catch{setError('暂时无法检查更新，不影响离线使用。可打开官方发行页查看。');}finally{setBusy(false);}}
 const labels={'update-available':'有新版正式发行','up-to-date':'已是最新正式版','ahead-of-stable':'当前开发版本较公开正式版更新','no-stable-release':'公开端点未返回正式发行','unavailable':'暂时无法获取正式版本'};
 return <article className="panel" id="releaseCheckPanel">
  <h3>版本与更新</h3><p>当前安装版本：{current||'未知'}。仅主动点击时连接 GitHub 公开发行页，不上传文件、路径、配置或安装版本，不后台检查、不自动下载安装。</p>
  <div className="actions"><button disabled={busy} onClick={check}>{busy?'正在连接公开发行页…':'检查正式版本'}</button><button onClick={async()=>{try{await backend.publicReleasePage();}catch(e){setError(e.message);}}}>打开官方发行页</button></div>
  {result&&<p role="status">{labels[result.status]}{result.latest?' · 最新正式版 '+result.latest:''}。{result.detail?' '+result.detail+'。':''}{result.cached?' 使用近期缓存，稍后可刷新。':''}{result.source==='official-redirect'?' 已从 GitHub 官方 Latest 页面核对。':''}请在官方发行页选择对应平台，核对 SHA256 后手工安装；升级保留原整理记录。</p>}
  {error&&<p role="alert">{error}</p>}
 </article>;
}
