'use strict';
// Only explicitly configured SSH host pins and standard SFTP v3 no-clobber
// rename are accepted. No shell, SSH agent, trust-on-first-use or remote delete.
const {Client}=require('ssh2'),{createHash,timingSafeEqual,randomUUID}=require('node:crypto'),path=require('node:path'),native=require('node:fs/promises');
const {lstatExact,handleStatExact}=require('./exact-stat'),{sameRevision,hasExactIdentity}=require('./safe-install');
const MAX_BYTES=32*1024*1024,CHUNK=32*1024;
const fail=(message,code='SFTP_ERROR')=>Object.assign(Error('SFTP：'+message),{code});
function baseUrl(value){
 let u;try{u=new URL(value);}catch{throw fail('地址无效');}
 if(u.protocol!=='sftp:'||u.username||u.password||u.search||u.hash||!u.hostname||u.href.length>2048||u.port==='0')throw fail('必须为明确SFTP目录，不得在URL填写凭据或查询');
 if(!u.pathname.endsWith('/'))u.pathname+='/';
 for(const component of u.pathname.split('/').filter(Boolean)){let v;try{v=decodeURIComponent(component);}catch{throw fail('目录编码错误');}if(!v||v==='.'||v==='..'||/[\\/\x00-\x1f\x7f]/.test(v))throw fail('目录含无效字符');}
 return u;
}
function fingerprintValue(value){const normalized=String(value||'').trim();if(!/^SHA256:[A-Za-z0-9+/]{43}$/.test(normalized))throw fail('须填写已独立核验的主机SHA256指纹（OpenSSH格式）');const bytes=Buffer.from(normalized.slice(7),'base64');if(bytes.length!==32||bytes.toString('base64').replace(/=+$/,'')!==normalized.slice(7))throw fail('主机指纹无效');return normalized;}
function targetUrls(base,name,token=randomUUID()){
 if(typeof name!=='string'||!name||name==='.'||name==='..'||/[\\/\x00-\x1f\x7f]/.test(name)||name.length>240||!(/^[0-9a-f-]{36}$/.test(token)))throw fail('上传文件名无效');
 const u=baseUrl(base),final=new URL(encodeURIComponent(name),u),temporary=new URL('.shinian-upload-'+token,u);
 return {final,temporary,finalPath:decodeURIComponent(final.pathname),temporaryPath:decodeURIComponent(temporary.pathname)};
}
function call(sftp,method,...args){return new Promise((resolve,reject)=>sftp[method](...args,(err,...values)=>err?reject(err):resolve(values)));}
function absent(error){return error?.code===2;}
async function assertAbsent(sftp,file){try{await call(sftp,'lstat',file);}catch(e){if(absent(e))return;throw fail('不能核实远端目标是否存在');}throw fail('远端目标已存在，不覆盖');}
async function sourceProof(file,expected){
 const handle=await native.open(file,'r');try{
  if(!sameRevision(expected,await handleStatExact(handle)))throw fail('来源文件已改变');
  const data=Buffer.alloc(expected.size),hash=createHash('sha256');let offset=0;
  while(offset<data.length){const {bytesRead}=await handle.read(data,offset,Math.min(CHUNK,data.length-offset),offset);if(!bytesRead)throw fail('来源提前结束');hash.update(data.subarray(offset,offset+bytesRead));offset+=bytesRead;}
  if(!sameRevision(expected,await handleStatExact(handle))||!sameRevision(expected,await lstatExact(file)))throw fail('来源读取中改变');
  return{data,bytes:offset,sha256:hash.digest('hex')};
 }finally{await handle.close();}
}
async function remoteProof(sftp,file,proof,progress){
 const [stat]=await call(sftp,'lstat',file);if(typeof stat.mode!=='number'||(stat.mode&0o170000)!==0o100000||stat.size!==proof.bytes)throw fail('远端文件类型或大小未核实');
 const [handle]=await call(sftp,'open',file,'r');try{
  let offset=0;const hash=createHash('sha256'),buf=Buffer.alloc(CHUNK);
  while(offset<proof.bytes){const wanted=Math.min(buf.length,proof.bytes-offset),[read]=await call(sftp,'read',handle,buf,0,wanted,offset);if(!Number.isInteger(read)||read<1||read>wanted)throw fail('远端内容读取不完整');hash.update(buf.subarray(0,read));offset+=read;progress(offset);}
  const [after]=await call(sftp,'fstat',handle);if(after.size!==proof.bytes||after.mtime!==stat.mtime||hash.digest('hex')!==proof.sha256)throw fail('远端完整内容核验失败');
 }finally{await call(sftp,'close',handle);}
 const [current]=await call(sftp,'lstat',file);if(current.size!==stat.size||current.mtime!==stat.mtime||current.mode!==stat.mode)throw fail('远端文件验证后变化');
}
function connect(client,profile,u){
 const pin=Buffer.from(fingerprintValue(profile.hostFingerprint).slice(7),'base64');
 if(typeof profile.username!=='string'||!profile.username||profile.username.length>256||typeof profile.password!=='string'||!profile.password||profile.password.length>1024||/[\x00-\x1f]/.test(profile.username+profile.password))throw fail('凭据无效');
 return new Promise((resolve,reject)=>{
  client.once('ready',()=>client.sftp((err,sftp)=>err?reject(fail('不能打开SFTP子系统')):resolve(sftp)));
  client.on('error',()=>reject(fail('SSH连接或主机指纹核验失败，未自动重试')));
  client.once('close',()=>reject(fail('SSH连接提前关闭')));
  try{client.connect({host:u.hostname.replace(/^\[|\]$/g,''),port:Number(u.port||22),username:profile.username,password:profile.password,hostVerifier:key=>{const digest=createHash('sha256').update(key).digest();return timingSafeEqual(pin,digest);},tryKeyboard:false,readyTimeout:15000,keepaliveInterval:5000,keepaliveCountMax:2});}catch{reject(fail('SFTP连接配置无效'));}
 });
}
async function uploadSftp(file,profile,{prepare=async()=>{},progress=()=>{}}={}){
 const expected=await lstatExact(file);
 if(!expected.isFile()||expected.isSymbolicLink()||!hasExactIdentity(expected)||expected.size>MAX_BYTES)throw fail('只支持32MiB以内可核验普通文件');
 const urls=targetUrls(profile.url,path.basename(file)),u=baseUrl(profile.url),proof=await sourceProof(file,expected),client=new Client();let timer,aborted=false;const check=()=>{if(aborted)throw fail('已取消超时传输，不发送下一请求','SFTP_TIMEOUT');};
 const transfer=async()=>{
  const sftp=await connect(client,profile,u);await assertAbsent(sftp,urls.finalPath);await assertAbsent(sftp,urls.temporaryPath);
  check();await prepare({destination:urls.final.href,temporary:urls.temporary.href,bytes:proof.bytes,sha256:proof.sha256});check();
  // SFTP OPEN flags wx map to WRITE|CREAT|EXCL. Never overwrite a contested
  // temporary path. In v3 regular RENAME fails when destination exists.
  const [handle]=await call(sftp,'open',urls.temporaryPath,'wx',0o600);try{
   for(let offset=0;offset<proof.bytes;offset+=CHUNK){check();const size=Math.min(CHUNK,proof.bytes-offset);await call(sftp,'write',handle,proof.data,offset,size,offset);progress(offset+size);}
  }finally{await call(sftp,'close',handle);}
  await remoteProof(sftp,urls.temporaryPath,proof,progress);
  const source=await sourceProof(file,expected);if(source.sha256!==proof.sha256)throw fail('来源已改变，保留远端临时文件');
  await assertAbsent(sftp,urls.finalPath);check();await call(sftp,'rename',urls.temporaryPath,urls.finalPath);
  await remoteProof(sftp,urls.finalPath,proof,progress);
  return{destination:urls.final.href,temporary:urls.temporary.href,bytes:proof.bytes,sha256:proof.sha256,remoteVerified:true,sourceRetained:true,protocol:'sftp'};
 };
 try{return await Promise.race([transfer(),new Promise((_,reject)=>{timer=setTimeout(()=>{aborted=true;client.destroy();reject(fail('操作超时，保留远端登记，不自动重试','SFTP_TIMEOUT'));},120000);})]);}
 catch(e){if(e?.code==='SFTP_ERROR'||e?.code==='SFTP_TIMEOUT')throw e;throw fail('传输或无覆盖安装失败，保留本机源和远端登记，不自动重试');}
 finally{clearTimeout(timer);aborted=true;client.destroy();}
}
module.exports={MAX_BYTES,baseUrl,targetUrls,fingerprintValue,uploadSftp};
