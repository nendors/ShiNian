'use strict';
// Explicit opt-in HTTPS transfer. Never forwards credentials to redirects;
// remote temporary resource is preserved on ambiguous failures.
const https=require('node:https'),native=require('node:fs'),path=require('node:path'),{randomUUID,createHash}=require('node:crypto');
const {lstatExact,handleStatExact}=require('./exact-stat'),{sameRevision,sameIdentity,hasExactIdentity}=require('./safe-install');
const MAX_BYTES=128*1024*1024;
const fail=(message,code='WEBDAV_ERROR')=>Object.assign(Error('WebDAV：'+message),{code});
function baseUrl(value){
 let u;try{u=new URL(value);}catch{throw fail('地址无效');}
 if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||!u.hostname||u.href.length>2048)throw fail('必须使用明确HTTPS目录，不能在URL中填写密码、查询参数或片段');
 if(!u.pathname.endsWith('/'))u.pathname+='/';return u;
}
function targetUrls(base,name,token=randomUUID()){
 if(typeof name!=='string'||!name||name==='.'||name==='..'||/[\\/\x00-\x1f]/.test(name)||name.length>240)throw fail('上传名称无效');
 const url=baseUrl(base),final=new URL(encodeURIComponent(name),url),temporary=new URL('.shinian-upload-'+token,url);
 if(final.origin!==url.origin||temporary.origin!==url.origin)throw fail('目标越界');
 return{final,temporary};
}
function authHeader(profile){
 if(typeof profile.username!=='string'||typeof profile.password!=='string'||profile.username.includes(':')||/[\r\n\0]/.test(profile.username+profile.password)||profile.username.length>256||profile.password.length>1024)throw fail('凭据格式无效');
 return'Basic '+Buffer.from(profile.username+':'+profile.password).toString('base64');
}
async function rawProof(file,expected){
 const handle=await require('node:fs/promises').open(file,'r');try{
  if(!sameRevision(expected,await handleStatExact(handle)))throw fail('来源身份变化');
  const hash=createHash('sha256');let bytes=0;
  for await(const chunk of handle.createReadStream({autoClose:false})){bytes+=chunk.length;if(bytes>expected.size)throw fail('来源大小变化');hash.update(chunk);}
  if(bytes!==expected.size||!sameRevision(expected,await handleStatExact(handle))||!sameRevision(expected,await lstatExact(file)))throw fail('来源读取期间变化');
  return{sha256:hash.digest('hex'),bytes};
 }finally{await handle.close();}
}
function request(url,method,authorization,{headers={},input,expectedBytes,agent,timeout=30000,progress=()=>{}}={}){
 return new Promise((resolve,reject)=>{
  let req,response,timer,settled=false;
  const finish=(err,result)=>{if(settled)return;settled=true;clearTimeout(timer);if(err){input?.destroy();response?.destroy();req?.destroy();reject(err);}else resolve(result);};
  try{
   req=https.request(url,{method,agent,headers:{...headers,Authorization:authorization,'User-Agent':'Shinian-Local-WebDAV/2','Accept-Encoding':'identity'},rejectUnauthorized:true},res=>{
    response=res;const status=res.statusCode||0;
    if(status>=300&&status<400){finish(fail('服务返回重定向，已拒绝转发凭据或文件'));return;}
    if(method==='GET'&&status===200){
     const hash=createHash('sha256');let bytes=0;
     res.on('data',chunk=>{bytes+=chunk.length;if(bytes>expectedBytes){finish(fail('远端文件超过预期大小'));return;}hash.update(chunk);progress(bytes);});
     res.once('end',()=>finish(null,{status,bytes,sha256:hash.digest('hex')}));
    }else{
     // Do not retain a potentially sensitive server error response body.
     res.resume();res.once('end',()=>{if(input&&!input.readableEnded)input.destroy();finish(null,{status});});
    }
    res.once('error',()=>finish(fail('响应中断，远端状态不确定')));
   });
   req.setTimeout(timeout,()=>finish(fail('连接长时间无进展，远端状态不确定','WEBDAV_TIMEOUT')));
   req.once('error',()=>finish(fail('HTTPS连接失败或证书不可信，未自动重试')));
   timer=setTimeout(()=>finish(fail('操作超时，远端状态不确定','WEBDAV_TIMEOUT')),Math.max(timeout,120000));
   if(input){input.once('error',()=>finish(fail('本地来源读取失败，远端状态不确定')));input.pipe(req);}else req.end();
  }catch{finish(fail('HTTPS请求创建失败'));}
 });
}
async function uploadWebDav(file,profile,{agent,stageDirectory,prepare=async()=>{},progress=()=>{}}={}){
 const expected=await lstatExact(file);
 if(!expected.isFile()||expected.isSymbolicLink()||!hasExactIdentity(expected)||expected.size>MAX_BYTES)throw fail('仅支持128MiB以内可核验的普通文件');
 const urls=targetUrls(profile.url,path.basename(file)),authorization=authHeader(profile),proof=await rawProof(file,expected);
 if(typeof stageDirectory!=='string'||!path.isAbsolute(stageDirectory))throw fail('缺少安全本机暂存目录');
 const disk=require('node:fs/promises');await disk.mkdir(stageDirectory,{recursive:true,mode:0o700});
 const stageParent=await lstatExact(stageDirectory);if(stageParent.isSymbolicLink()||!stageParent.isDirectory())throw fail('本地暂存目录不安全');
 const stage=await disk.mkdtemp(path.join(stageDirectory,'upload-'));if(process.platform!=='win32')await disk.chmod(stage,0o700);
 const stageRoot=await lstatExact(stage),staged=path.join(stage,'payload');let stagedStat=null;
 try{
 await disk.copyFile(file,staged,native.constants.COPYFILE_EXCL);stagedStat=await lstatExact(staged);
 const stagedProof=await rawProof(staged,stagedStat);if(stagedProof.sha256!==proof.sha256||stagedProof.bytes!==proof.bytes||!sameRevision(expected,await lstatExact(file)))throw fail('本地上传快照与授权来源不一致，未传出文件');
 const head=async url=>request(url,'HEAD',authorization,{agent});
 if((await head(urls.final)).status!==404)throw fail('远端目标已存在或服务器状态未能核实，未上传');
 await prepare({destination:urls.final.href,temporary:urls.temporary.href,bytes:proof.bytes,sha256:proof.sha256});
 const handle=await disk.open(staged,'r');let uploaded;
 try{
  if(!sameRevision(stagedStat,await handleStatExact(handle)))throw fail('上传前本地快照变化');
  const stream=handle.createReadStream({autoClose:false});
  uploaded=await request(urls.temporary,'PUT',authorization,{agent,headers:{'Content-Length':String(proof.bytes),'Content-Type':'application/octet-stream','If-None-Match':'*'},input:stream,progress});
  if(!sameRevision(stagedStat,await handleStatExact(handle)))throw fail('上传期间本地快照变化，保留远端临时资源');
 }finally{await handle.close();}
 if(![200,201,204].includes(uploaded.status))throw fail('上传被服务拒绝（HTTP '+uploaded.status+'），不重试');
 const verify=async url=>{const r=await request(url,'GET',authorization,{agent,expectedBytes:proof.bytes,progress});if(r.status!==200||r.bytes!==proof.bytes||r.sha256!==proof.sha256)throw fail('远端完整内容不匹配，保留文件和临时资源');};
 await verify(urls.temporary);
 if(!sameRevision(expected,await lstatExact(file))||(await rawProof(file,expected)).sha256!==proof.sha256)throw fail('来源发生变化，保留临时资源');
 if((await head(urls.final)).status!==404)throw fail('目标在上传期间出现，保留临时资源，不覆盖');
 const moved=await request(urls.temporary,'MOVE',authorization,{agent,headers:{Destination:urls.final.href,Overwrite:'F'}});
 if(![201,204].includes(moved.status))throw fail('远端无覆盖安装失败（HTTP '+moved.status+'），保留临时资源');
 await verify(urls.final);
 return{destination:urls.final.href,temporary:urls.temporary.href,bytes:proof.bytes,sha256:proof.sha256,sourceRetained:true,remoteVerified:true};
 }finally{
  // Never recursively remove a temp directory or an unknown replacement.
  try{if(stagedStat&&sameIdentity(stageParent,await lstatExact(stageDirectory))&&sameIdentity(stageRoot,await lstatExact(stage))&&sameIdentity(stagedStat,await lstatExact(staged))){await disk.unlink(staged);await disk.rmdir(stage);}}catch{}
 }
}
module.exports={baseUrl,targetUrls,uploadWebDav,MAX_BYTES};
