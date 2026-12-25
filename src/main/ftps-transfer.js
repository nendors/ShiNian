'use strict';
// RFC1123 STOU, not a SIZE + STOR check-then-overwrite race. The server
// chooses a new filename; no RNTO, deletion, plaintext, or retry is allowed.
const {Client}=require('basic-ftp'),tls=require('node:tls'),net=require('node:net'),path=require('node:path'),native=require('node:fs/promises'),{createHash}=require('node:crypto'),{Readable,Writable}=require('node:stream'),{pipeline}=require('node:stream/promises');
const {lstatExact,handleStatExact}=require('./exact-stat'),{sameRevision,hasExactIdentity}=require('./safe-install');
const MAX_BYTES=32*1024*1024,CHUNK=32*1024;
const fail=(message,code='FTPS_ERROR')=>Object.assign(Error('FTPS：'+message),{code});
function baseUrl(value){
 let u;try{u=new URL(value);}catch{throw fail('地址无效');}
 if(u.protocol!=='ftps:'||!u.hostname||u.username||u.password||u.search||u.hash||u.href.length>2048||u.port==='0')throw fail('只支持明确FTPS目录，不得填入URL凭据');
 if(!u.pathname.endsWith('/'))u.pathname+='/';
 for(const component of u.pathname.split('/').filter(Boolean)){let v;try{v=decodeURIComponent(component);}catch{throw fail('目录编码错误');}if(!v||v==='.'||v==='..'||/[\\/\x00-\x1f\x7f]/.test(v))throw fail('目录含无效字符');}
 return u;
}
function basename(value){if(typeof value!=='string'||!value||value==='.'||value==='..'||value.length>240||/[\\/\x00-\x1f\x7f]/.test(value)||value!==value.trim()||/^[.]*$/.test(value))throw fail('服务器唯一文件名无效');return value;}
function uniqueName(response){
 const m=/^(125|150) FILE: ([^\r\n]+)$/.exec(response?.message||'');
 if(!m||Number(m[1])!==response.code)throw fail('服务器未返回RFC1123唯一文件名，不发送数据');
 return basename(m[2]);
}
function targetUrls(base,name){const u=baseUrl(base);basename(name);return{final:u,filenamePending:true};}
async function sourceProof(file,expected){
 const handle=await native.open(file,'r');try{
  if(!sameRevision(expected,await handleStatExact(handle)))throw fail('来源文件已改变');
  const data=Buffer.alloc(expected.size),hash=createHash('sha256');let offset=0;
  while(offset<data.length){const {bytesRead}=await handle.read(data,offset,Math.min(CHUNK,data.length-offset),offset);if(!bytesRead)throw fail('来源提前结束');hash.update(data.subarray(offset,offset+bytesRead));offset+=bytesRead;}
  if(!sameRevision(expected,await handleStatExact(handle))||!sameRevision(expected,await lstatExact(file)))throw fail('来源读取中改变');
  return{data,bytes:offset,sha256:hash.digest('hex')};
 }finally{await handle.close();}
}
function secureData(socket){return new Promise((resolve,reject)=>{
 if(!(socket instanceof tls.TLSSocket)){reject(fail('数据通道未加密'));return;}
 const done=()=>{cleanup();if(socket.authorized&&socket.getCipher())resolve();else reject(fail('数据通道证书未核验'));};
 const bad=()=>{cleanup();reject(fail('加密数据通道提前关闭'));};
 const cleanup=()=>{socket.off('secureConnect',done);socket.off('error',bad);socket.off('close',bad);};
 if(socket.authorized&&socket.getCipher()){resolve();return;}if(socket.destroyed){bad();return;}
 socket.once('secureConnect',done);socket.once('error',bad);socket.once('close',bad);
});}
async function storeUnique(client,proof,base,prepare,progress,check,validateSource){
 await client.prepareTransfer(client.ftp);
 const socket=client.ftp.dataSocket;
 if(!(socket instanceof tls.TLSSocket))throw fail('拒绝非TLS数据通道');
 let started=false,done=false,control=false,settled=false,actual=null;
 return client.ftp.handle('STOU',(response,task)=>{
  const reject=error=>{if(settled)return;settled=true;client.ftp.closeWithError(error);task.reject(error);};
  const finish=()=>{if(!settled&&done&&control){settled=true;client.ftp.dataSocket=undefined;task.resolve(actual);}};
  if(settled)return;
  if(response instanceof Error){reject(fail('唯一上传被拒绝或连接中断'));return;}
  if(response.code===125||response.code===150){
   if(started){reject(fail('服务器重复发送唯一文件名'));return;}started=true;
   (async()=>{
    check();const name=uniqueName(response);actual=new URL(encodeURIComponent(name),base);
    await prepare({destination:actual.href,temporary:actual.href,filenamePending:false,sourceName:proof.name,bytes:proof.bytes,sha256:proof.sha256});
    check();await validateSource();await secureData(socket);check();
    const source=Readable.from((function*(){for(let off=0;off<proof.bytes;off+=CHUNK){check();const b=proof.data.subarray(off,Math.min(off+CHUNK,proof.bytes));yield b;progress(off+b.length);}})());
    await pipeline(source,socket);done=true;finish();
   })().catch(reject);
  }else if(response.code===226||response.code===250){if(!started){reject(fail('服务器未确认唯一文件名'));return;}control=true;finish();}
  else reject(fail('服务器不支持安全唯一上传'));
 });
}
async function verifyRemote(client,name,proof,progress){
 let bytes=0;const hash=createHash('sha256');
 const sink=new Writable({write(chunk,enc,next){bytes+=chunk.length;if(bytes>proof.bytes){next(fail('远端文件大于原始快照'));return;}hash.update(chunk);progress(bytes);next();}});
 await client.downloadTo(sink,basename(name));
 if(bytes!==proof.bytes||hash.digest('hex')!==proof.sha256)throw fail('远端完整字节核验失败');
}
async function uploadFtps(file,profile,{prepare=async()=>{},progress=()=>{},testCA}={}){
 const expected=await lstatExact(file);if(!expected.isFile()||expected.isSymbolicLink()||!hasExactIdentity(expected)||expected.size>MAX_BYTES)throw fail('只支持32MiB以内可核验普通文件');
 const u=baseUrl(profile.url),host=u.hostname.replace(/^\[|\]$/g,''),username=profile.username,password=profile.password;
 if(typeof username!=='string'||!username||username.length>256||typeof password!=='string'||!password||password.length>1024||/[\x00-\x1f\x7f\xff]/.test(username+password))throw fail('凭据无效');
 const proof=await sourceProof(file,expected);proof.name=basename(path.basename(file));
 const client=new Client(15000,{allowSeparateTransferHost:false,maxListingBytes:1024*1024});let timer,aborted=false;
 const check=()=>{if(aborted)throw fail('传输超时，禁止发送后续请求','FTPS_TIMEOUT');};
 const transfer=async()=>{
  const secureOptions={rejectUnauthorized:true,minVersion:'TLSv1.2',host,...(!net.isIP(host)?{servername:host}:{}),checkServerIdentity:(_,cert)=>tls.checkServerIdentity(host,cert),...(testCA?{ca:testCA}:{})};
  await client.access({host,port:Number(u.port||21),user:username,password,secure:true,secureOptions});
  if(!(client.ftp.socket instanceof tls.TLSSocket)||!client.ftp.socket.authorized)throw fail('控制通道证书未核验');
  for(const command of ['PBSZ 0','PROT P','TYPE I']){const reply=await client.send(command);if(reply.code!==200)throw fail('服务器未严格确认加密数据通道和二进制传输');}
  await client.cd(decodeURIComponent(u.pathname));
  // For each data socket, the library restricts passive host to the control
  // peer by default. No fallback to a plaintext or alternate host channel.
  const underlying=client.prepareTransfer.bind(client);client.prepareTransfer=async ftp=>{const r=await underlying(ftp);if(!(ftp.dataSocket instanceof tls.TLSSocket))throw fail('拒绝未加密的被动数据通道');return r;};
  check();await prepare({destination:u.href,filenamePending:true,sourceName:proof.name,bytes:proof.bytes,sha256:proof.sha256});check();
  const actual=await storeUnique(client,proof,u,prepare,progress,check,async()=>{const current=await sourceProof(file,expected);if(current.sha256!==proof.sha256)throw fail('来源已改变，禁止发送数据');});
  check();await verifyRemote(client,decodeURIComponent(actual.pathname.split('/').at(-1)),proof,progress);
  const source=await sourceProof(file,expected);if(source.sha256!==proof.sha256)throw fail('来源已改变，保留远端唯一文件');
  return{destination:actual.href,temporary:actual.href,bytes:proof.bytes,sha256:proof.sha256,remoteVerified:true,sourceRetained:true,protocol:'ftps',sourceName:proof.name};
 };
 try{return await Promise.race([transfer(),new Promise((_,reject)=>{timer=setTimeout(()=>{aborted=true;client.close();reject(fail('操作超时，保留登记，不自动重试','FTPS_TIMEOUT'));},120000);})]);}
 catch(e){if(e?.code==='FTPS_ERROR'||e?.code==='FTPS_TIMEOUT')throw e;throw fail('加密连接、唯一上传或核验失败，保留本机源与远端登记，不自动重试');}
 finally{clearTimeout(timer);aborted=true;client.close();}
}
module.exports={MAX_BYTES,baseUrl,targetUrls,uniqueName,uploadFtps};
