'use strict';
// Explicit, foreground-only updater. The renderer cannot choose URLs or paths.
// Artifacts are not silently executed: the app returns a verified, session-
// bound token and the main process asks the user before opening the installer.
const fs=require('node:fs/promises'),path=require('node:path'),{createHash,randomUUID}=require('node:crypto');
const {constants}=require('node:fs'),{lstatExact,handleStatExact}=require('./exact-stat');
const {sameIdentity,sameRevision}=require('./safe-install');
const {RELEASES,parseVersion,checkRelease,classify}=require('./release-check');
const MAX_INSTALLER=512*1024*1024,MAX_MANIFEST=65536,DOWNLOAD_TIMEOUT=15*60*1000;
const releaseHosts=new Set(['release-assets.githubusercontent.com','objects.githubusercontent.com','github-releases.githubusercontent.com']);
const safeName=/^[A-Za-z0-9._-]{1,180}$/;
function installerName(version,platform=process.platform,arch=process.arch){
 if(!parseVersion(version,{stable:true}))throw Error('正式版本号无效');
 const prefix='ShiNian-'+version;
 if(platform==='win32'&&arch==='x64')return prefix+'-Setup.exe';
 if(platform==='darwin'&&['x64','arm64'].includes(arch))return prefix+'-mac-'+arch+'.dmg';
 if(platform==='linux'&&arch==='x64')return prefix+'-linux-x86_64.AppImage';
 throw Error('没有适合当前系统和架构的安装包，请查看官方发行页');
}
function assetURL(version,name){
 if(!parseVersion(version,{stable:true})||!safeName.test(name)||!['SHA256SUMS.txt',installerNameForAny(version,name)].includes(name))throw Error('不支持的正式发行附件');
 return RELEASES+'/download/v'+version+'/'+name;
}
function installerNameForAny(version,name){
 for(const [platform,arch] of [['win32','x64'],['darwin','x64'],['darwin','arm64'],['linux','x64']])if(name===installerName(version,platform,arch))return name;
 return null;
}
function manifestHashes(text){
 const lines=String(text).trim().split(/\r?\n/),result=new Map();
 if(!lines.length||lines.length>100)throw Error('校验清单无效');
 for(const line of lines){const m=/^([0-9a-fA-F]{64})\s+\*?([A-Za-z0-9._-]{1,180})$/.exec(line);if(!m||result.has(m[2]))throw Error('校验清单格式错误或存在重复附件');result.set(m[2],m[1].toLowerCase());}
 return result;
}
function advertisedAsset(assets,version,name,limit){
 if(!assets)return null;
 const found=assets.filter(a=>a.name===name);
 if(found.length!==1)throw Error('官方发行元数据未列出唯一附件：'+name);
 const a=found[0];if(a.state!=='uploaded'||a.browser_download_url!==assetURL(version,name)||!/^sha256:[a-f0-9]{64}$/.test(String(a.digest||''))||!Number.isSafeInteger(a.size)||a.size<1||a.size>limit)throw Error('官方附件身份、大小或摘要无法核验');
 return {size:a.size,hash:a.digest.replace(/^sha256:/,'')};
}
function checkedRedirect(location,prior){
 let next;try{next=new URL(location,prior);}catch{throw Error('发行附件转向地址无效');}
 if(next.protocol!=='https:'||next.username||next.password||next.port||!releaseHosts.has(next.hostname)||next.hash)throw Error('拒绝非 GitHub 官方发布附件地址');
 return next.href;
}
async function openAsset(url,fetcher,signal,limit){
 for(let i=0;i<5;i++){
  const response=await fetcher(url,{method:'GET',redirect:'manual',credentials:'omit',cache:'no-store',headers:{'user-agent':'ShiNian-public-update','cache-control':'no-cache','accept-encoding':'identity'},signal});
  if([301,302,303,307,308].includes(response?.status)){
   const location=response.headers?.get('location');await response.body?.cancel().catch(()=>{});
   if(!location)throw Error('发行附件缺少转向地址');url=checkedRedirect(location,url);continue;
  }
  const declared=response?.headers?.get('content-length');
  if(!response?.ok||response.status!==200||!response.body||declared!=null&&(!/^\d+$/.test(declared)||Number(declared)>limit||Number(declared)<1)){await response?.body?.cancel().catch(()=>{});throw Error('发行附件不可下载或超过大小限制');}
  return {response,declared:declared==null?null:Number(declared)};
 }
 throw Error('发行附件转向次数超出限制');
}
async function streamAsset(url,{fetcher,signal,limit,expected,onChunk,onProgress}){
 const {response,declared}=await openAsset(url,fetcher,signal,limit);
 const reader=response.body.getReader(),hash=createHash('sha256');let count=0;
 try{
  if(expected&&declared!==null&&declared!==expected.size)throw Error('发行附件声明大小与官方记录不符');
  for(;;){const {value,done}=await reader.read();if(done)break;if(!value)throw Error('读取发行附件失败');
   count+=value.byteLength;if(count>limit||expected&&count>expected.size)throw Error('发行附件超过核验大小限制');
   const chunk=Buffer.from(value);hash.update(chunk);await onChunk(chunk);
   onProgress?.(count,expected?.size??declared);
  }
  if(count<1||declared!==null&&declared!==count||expected&&count!==expected.size)throw Error('发行附件未完整下载');
  const digest=hash.digest('hex');if(expected&&digest!==expected.hash)throw Error('发行附件 SHA-256 与官方记录不符');return{count,digest};
 }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
async function regular(file){
 const st=await lstatExact(file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)throw Error('安装包不是独立普通文件');return st;
}
async function directory(file){
 const st=await lstatExact(file);if(!st.isDirectory()||st.isSymbolicLink())throw Error('更新暂存目录不安全');return st;
}
async function sameDir(file,proof){if(!sameIdentity(proof,await directory(file)))throw Error('更新目录身份已变化');}
async function verifyLocal(record){
 await sameDir(record.workspace,record.workspaceProof);await sameDir(record.folder,record.folderProof);
 const before=await regular(record.file);
 if(!sameRevision(before,record.proof)||before.size!==record.bytes)throw Error('已下载安装包发生变化，请重新下载');
 const handle=await fs.open(record.file,constants.O_RDONLY|(constants.O_NOFOLLOW||0));
 try{
  if(!sameRevision(before,await handleStatExact(handle)))throw Error('安装包身份已变化');
  const h=createHash('sha256');let count=0;const buf=Buffer.alloc(1024*1024);
  for(;;){const {bytesRead}=await handle.read(buf,0,buf.length,null);if(!bytesRead)break;count+=bytesRead;if(count>record.bytes)throw Error('安装包大小已变化');h.update(buf.subarray(0,bytesRead));}
  if(count!==record.bytes||h.digest('hex')!==record.sha256||!sameRevision(before,await handleStatExact(handle))||!sameRevision(before,await regular(record.file)))throw Error('重新核验安装包失败');
  await sameDir(record.workspace,record.workspaceProof);await sameDir(record.folder,record.folderProof);
 }finally{await handle.close();}
 return record.file;
}
class ReleaseUpdater{
 constructor({workspace,platform=process.platform,arch=process.arch,fetcher=globalThis.fetch,releaseChecker=checkRelease}){
  this.workspace=workspace;this.platform=platform;this.arch=arch;this.fetcher=fetcher;this.releaseChecker=releaseChecker;this.running=null;this.ready=null;this.result={state:'idle'};
 }
 status(){return {...this.result};}
 cancel(){if(this.running){this.running.abort();return true;}return false;}
 async download(current,version){
  if(this.running)throw Error('已有更新包正在下载');
  if(!parseVersion(version,{stable:true})||classify(current,version)!=='update-available')throw Error('请先检查正式新版');
  const ctrl=new AbortController();this.running=ctrl;
  // Acquire before any await: concurrent explicit downloads cannot race.
  if(this.ready?.version===version){try{await verifyLocal(this.ready);if(!ctrl.signal.aborted)return this.status();}catch{}finally{this.running=null;}if(ctrl.signal.aborted)return {state:'cancelled',version};this.running=ctrl;}
  this.ready=null;this.result={state:'checking',version,bytes:0,total:null};
  const timer=setTimeout(()=>ctrl.abort(),DOWNLOAD_TIMEOUT);timer.unref?.();
  let folder,folderProof,file,fileProof,handle,workspaceProof;
  try{
   const latest=await this.releaseChecker(current,{fetcher:this.fetcher,fresh:true,includeAssets:true});
   if(latest.status!=='update-available'||latest.latest!==version)throw Error('公开最新版本发生变化，请重新检查');
   const name=installerName(version,this.platform,this.arch),expected=advertisedAsset(latest.assets,version,name,MAX_INSTALLER),manifestExpected=advertisedAsset(latest.assets,version,'SHA256SUMS.txt',MAX_MANIFEST);
   const pieces=[];await streamAsset(assetURL(version,'SHA256SUMS.txt'),{fetcher:this.fetcher,signal:ctrl.signal,limit:MAX_MANIFEST,expected:manifestExpected,onChunk:b=>pieces.push(b)});
   const sha256=manifestHashes(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(pieces))).get(name);
   if(!sha256||expected&&sha256!==expected.hash)throw Error('官方 SHA-256 清单与安装包元数据不一致');
   workspaceProof=await directory(this.workspace);
   folder=await fs.mkdtemp(path.join(this.workspace,'.shinian-update-'));folderProof=await directory(folder);file=path.join(folder,name);
   await sameDir(this.workspace,workspaceProof);await sameDir(folder,folderProof);
   handle=await fs.open(file,'wx',0o600);fileProof=await handleStatExact(handle);
   if(!fileProof.isFile()||fileProof.nlink!==1)throw Error('安装包暂存文件身份异常');
   this.result={state:'downloading',version,name,bytes:0,total:expected?.size??null};
   const copied=await streamAsset(assetURL(version,name),{
    fetcher:this.fetcher,signal:ctrl.signal,limit:MAX_INSTALLER,expected,
    onChunk:async b=>{let n=0;while(n<b.length){const w=await handle.write(b,n,b.length-n,null);if(!w.bytesWritten)throw Error('写入安装包中断');n+=w.bytesWritten;}},
    onProgress:(bytes,total)=>{this.result={state:'downloading',version,name,bytes,total};}
   });
   if(copied.digest!==sha256)throw Error('安装包 SHA-256 与正式发行清单不符');
   await handle.sync();const proof=await handleStatExact(handle);await handle.close();handle=null;
   if(!sameIdentity(fileProof,proof))throw Error('安装包写入身份发生变化');
   const token=randomUUID(),record={token,version,name,workspace:this.workspace,workspaceProof,folder,folderProof,file,proof,bytes:copied.count,sha256};
   this.result={state:'verifying',version,name,bytes:copied.count,total:copied.count};
   await verifyLocal(record);if(ctrl.signal.aborted)throw Error('已取消更新下载');
   this.ready=record;this.result={state:'ready',token,version,name,bytes:copied.count,total:copied.count,sha256,verification:expected&&manifestExpected?'api-and-manifest':'official-manifest'};
   return this.status();
  }catch(e){
   await handle?.close().catch(()=>{});handle=null;
   // Only clean our own verified staging inode and empty random folder. No recursive deletion.
   if(folderProof&&workspaceProof){try{await sameDir(this.workspace,workspaceProof);await sameDir(folder,folderProof);if(fileProof&&sameIdentity(fileProof,await regular(file)))await fs.unlink(file);await fs.rmdir(folder);}catch{}}
   this.ready=null;this.result={state:ctrl.signal.aborted?'cancelled':'failed',version,error:ctrl.signal.aborted?'更新下载已取消或超时':String(e?.message||e).slice(0,300)};
   return this.status();
  }finally{clearTimeout(timer);this.running=null;}
 }
 async verifiedFile(token){
  if(!this.ready||this.ready.token!==token||this.running)throw Error('更新下载记录已失效，请重新下载');
  return verifyLocal(this.ready);
 }
}
module.exports={ReleaseUpdater,installerName,assetURL,manifestHashes,checkedRedirect,streamAsset,verifyLocal};
