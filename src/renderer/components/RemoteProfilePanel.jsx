import React,{useEffect,useState} from 'react';
import {useBackend} from '../backend.jsx';
export function RemoteProfilePanel({onMessage}){
 const backend=useBackend(),[opened,setOpened]=useState(false),[model,setModel]=useState({available:false,profiles:[]}),[name,setName]=useState(''),[url,setUrl]=useState(''),[username,setUsername]=useState(''),[hostFingerprint,setHostFingerprint]=useState(''),[password,setPassword]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{if(opened)backend.webdavProfiles().then(setModel).catch(e=>setError(e.message));},[backend,opened]);
 async function perform(fn){if(busy)return;setBusy(true);setError('');try{await fn();}catch(e){setError(e.message||String(e));}finally{setBusy(false);}}
 return <article className="panel"><div className="row"><div><h3>可选的外部WebDAV / SFTP / FTPS目标</h3><p>默认完全离线；仅在规则中明确启用指定上传动作时连接已明确配置的加密服务器。</p></div><button disabled={busy} onClick={()=>{setOpened(!opened);setPassword('');}}>{opened?'收起':'配置远端目标'}</button></div>
 {opened&&<><p>{model.available?'本机系统加密凭据存储可用':'系统安全存储不可用，不允许配置外部上传'}</p>
 {model.profiles.map(p=><div key={p.id} className="row"><strong>{p.name} · {p.url}</strong><button disabled={busy} onClick={()=>{if(window.confirm('删除本机此服务器授权？不影响远端文件；关联上传规则将无法执行。'))perform(async()=>{setModel(await backend.webdavProfileDelete(p.id));onMessage?.('已移除本机服务器授权');});}}>删除授权</button></div>)}
 <div className="form-grid"><label>目标名称<input value={name} maxLength={80} onChange={e=>setName(e.target.value)}/></label><label>HTTPS、SFTP或FTPS目录<input value={url} placeholder="https://example.com/dav/ 或 sftp://host/archive/ 或 ftps://host/archive/" onChange={e=>setUrl(e.target.value)}/></label><label>用户名<input value={username} autoComplete="off" onChange={e=>setUsername(e.target.value)}/></label><label>密码<input value={password} type="password" autoComplete="off" onChange={e=>setPassword(e.target.value)}/></label>{url.startsWith('sftp:')&&<label>已核对的SSH主机 SHA256 指纹<input value={hostFingerprint} onChange={e=>setHostFingerprint(e.target.value)} placeholder="SHA256:...（从可信渠道取得）"/></label>}</div>
 <p>仅保存加密凭据，不进行网络连接。启用上传规则前确认地址与授权范围；不允许HTTP或明文FTP、不跳过证书校验或SSH主机指纹核对。</p>
 <button disabled={busy||!model.available||!name.trim()||!url||!password||(url.startsWith('sftp:')&&!hostFingerprint)} onClick={()=>perform(async()=>{const key=password;setPassword('');setModel(await backend.webdavProfileAdd({name,url,username,password:key,hostFingerprint}));setName('');setUrl('');setUsername('');setHostFingerprint('');onMessage?.('已本机加密保存目标配置，未连接服务器');})}>加密保存目标</button>
 {error&&<p role="alert" className="recovery-warning">{error}</p>}</>}
 </article>;
}
