import React,{useEffect,useState} from 'react';
import {useBackend} from '../backend.jsx';
export function PdfPasswordPanel({onMessage}){
 const backend=useBackend(),[status,setStatus]=useState(null),[selected,setSelected]=useState(null),[password,setPassword]=useState(''),[remember,setRemember]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 useEffect(()=>{backend.pdfPasswordStatus().then(setStatus).catch(e=>setError(e.message));},[backend]);
 const perform=async fn=>{if(busy)return;setBusy(true);setError('');try{await fn();}catch(e){setError(e.message||String(e));}finally{setBusy(false);}};
 return <article className="panel"><div className="row"><div><h3>受保护PDF的本地密码</h3><p>仅接受自己提供的密码，授权对应文件版本；不上传、不保存解密文字缓存，不尝试破解。</p></div><button disabled={busy} onClick={()=>perform(async()=>{setPassword('');setRemember(false);const choice=await backend.pdfPasswordPick();if(choice)setSelected(choice);})}>选择PDF</button></div>
  {status&&<small>{status.available?'系统密码加密存储可用':'系统密码加密存储不可用，仅允许本次应用会话使用'} · 已记住 {status.rememberedCount??0} 份 · 当前会话授权 {status.sessionCount} 份</small>}
  {status&&(status.rememberedCount||status.sessionCount)>0&&<button disabled={busy} onClick={()=>{if(window.confirm('删除拾年保存的全部PDF密码授权？不会改变任何PDF文件。'))perform(async()=>{setStatus(await backend.pdfPasswordClearAll());setSelected(null);setPassword('');onMessage?.('已清除本机全部PDF密码授权');});}}>清除全部PDF授权</button>}
  {selected&&<div><p className="path">{selected.file}</p><label>PDF密码<input type="password" autoComplete="off" maxLength={256} value={password} disabled={busy} onChange={e=>setPassword(e.target.value)}/></label>
   <label className="check"><input type="checkbox" checked={remember} disabled={busy||!selected.rememberAvailable} onChange={e=>setRemember(e.target.checked)}/>通过系统加密仅记住此文件版本</label>
   <div className="actions"><button disabled={busy||!password} onClick={()=>perform(async()=>{const key=password;setPassword('');try{setStatus(await backend.pdfPasswordAuthorize(selected.token,key,remember));onMessage?.('已验证PDF密码，可重新进行本地识别');}finally{setSelected(null);}})}>验证并授权</button><button disabled={busy} onClick={()=>perform(async()=>{setPassword('');setStatus(await backend.pdfPasswordForget(selected.token));setSelected(null);onMessage?.('已删除此路径的本地PDF密码授权');})}>忘记已保存密码</button><button disabled={busy} onClick={()=>{setSelected(null);setPassword('');}}>取消</button></div></div>}
  {busy&&<p role="status">本机验证中，不上传文件。</p>}{error&&<p role="alert" className="recovery-warning">{error}</p>}
 </article>;
}
