'use strict';
// Explicitly selected local application; pins executable bytes and (Mac)
// signed bundle information. Never executes the archived document itself,
// never interpolates a shell, and does not claim the application opened it.
const path=require('node:path'),{execFile,spawn}=require('node:child_process'),{promisify}=require('node:util'),{createHash}=require('node:crypto'),disk=require('node:fs/promises');
const {lstatExact,handleStatExact}=require('./exact-stat'),{sameRevision,sameIdentity,changedError,hasExactIdentity}=require('./safe-install'),{proofOf}=require('./recovery-format'),{checkedParent,recheck}=require('./verified-copy');
const run=promisify(execFile),MAX_BINARY=512*1024*1024,MAX_INFO=2*1024*1024;
const fail=message=>Object.assign(Error('指定应用：'+message),{code:'APPLICATION_NOT_VERIFIED'});
const OPEN_TYPES={'.pdf':'pdf','.png':'png','.jpg':'jpeg','.jpeg':'jpeg','.gif':'gif','.webp':'webp','.mp4':'mp4','.m4v':'mp4','.mov':'mp4'};
const hashValid=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function validApplication(value){
 return !!value&&['win32','darwin','linux'].includes(value.platform)&&typeof value.path==='string'&&path.isAbsolute(value.path)&&value.path.length<=4096&&path.resolve(value.path)===value.path&&!/[\x00-\x1f]/.test(value.path)&&hashValid(value.sha256)&&(value.platform==='darwin'?hashValid(value.infoSha256):value.infoSha256===undefined);
}
async function digest(file,limit,type=null){
 const parents=await checkedParent(file),before=await lstatExact(file);
 if(!before.isFile()||before.isSymbolicLink()||before.size<1||before.size>limit)throw fail('本机程序文件类型或大小不可核验');
 if(type==='linux'&&!(before.mode&0o111))throw fail('Linux程序没有本机执行权限');
 const handle=await disk.open(file,'r');
 try{
  if(!sameRevision(before,await handleStatExact(handle)))throw changedError(file);const hash=createHash('sha256');let length=0,header=Buffer.alloc(Math.min(64,before.size));
  if(header.length){const h=await handle.read(header,0,header.length,0);if(h.bytesRead!==header.length)throw changedError(file);}
  if(type==='win32'){if(header.length<64||header.toString('ascii',0,2)!=='MZ')throw fail('Windows仅接受实际PE可执行应用');const offset=header.readUInt32LE(60);if(offset>before.size-4)throw fail('Windows PE标识无效');const sig=Buffer.alloc(4),read=await handle.read(sig,0,4,offset);if(read.bytesRead!==4||!sig.equals(Buffer.from([80,69,0,0])))throw fail('Windows PE签名无效');}
  if(type==='linux'&&(header.length<4||!header.subarray(0,4).equals(Buffer.from([127,69,76,70]))))throw fail('Linux仅接受实际ELF应用，不执行Shell脚本');
  const bytes=Buffer.allocUnsafe(1024*1024);
  for(;;){const {bytesRead}=await handle.read(bytes,0,bytes.length,length);if(!bytesRead)break;length+=bytesRead;if(length>limit)throw fail('程序读取超限');hash.update(bytes.subarray(0,bytesRead));}
  if(length!==before.size||!sameRevision(before,await handleStatExact(handle))||!sameRevision(before,await lstatExact(file)))throw changedError(file);
  await recheck(parents);return{file,stat:proofOf(before),sha256:hash.digest('hex')};
 }finally{await handle.close();}
}
async function snapshotApplication(file){
 const platform=process.platform;if(!['win32','darwin','linux'].includes(platform)||typeof file!=='string'||!path.isAbsolute(file)||path.resolve(file)!==file||/[\x00-\x1f]/.test(file))throw fail('应用路径无效');
 // The chooser records a canonical path. No later rule can redirect this
 // approval through a symlink, relative path or changing bundle executable.
 if(await disk.realpath(file)!==file)throw fail('应用路径不是当前规范真实路径');
 if(platform==='darwin'){
  if(path.extname(file).toLowerCase()!=='.app')throw fail('macOS须选择实际.app应用');
  const parents=await checkedParent(file),bundle=await lstatExact(file);if(!bundle.isDirectory()||bundle.isSymbolicLink())throw fail('应用bundle不安全');
  const infoPath=path.join(file,'Contents','Info.plist'),info=await digest(infoPath,MAX_INFO);
  let main;try{main=(await run('/usr/bin/plutil',['-extract','CFBundleExecutable','raw','-o','-',infoPath],{timeout:10000,maxBuffer:4096})).stdout.trim();}catch{throw fail('无法验证macOS应用主程序声明');}
  if(!main||path.basename(main)!==main||main==='.'||main==='..'||/[\x00-\x1f]/.test(main))throw fail('应用主程序声明不安全');
  const binary=await digest(path.join(file,'Contents','MacOS',main),MAX_BINARY);
  try{await run('/usr/bin/codesign',['--verify','--deep','--strict',file],{timeout:20000,maxBuffer:65536});}catch{throw fail('macOS应用签名整体核验未通过，仅支持可核验签名的本机应用');}
  if(!sameIdentity(bundle,await lstatExact(file))||!sameRevision(info.stat,await lstatExact(infoPath))||!sameRevision(binary.stat,await lstatExact(binary.file)))throw changedError(file);
  await recheck(parents);return {application:{path:file,platform,sha256:binary.sha256,infoSha256:info.sha256},binary,info,bundle:proofOf(bundle)};
 }
 if(platform==='win32'&&path.extname(file).toLowerCase()!=='.exe')throw fail('Windows须选择实际.exe应用');
 const binary=await digest(file,MAX_BINARY,platform);return {application:{path:file,platform,sha256:binary.sha256},binary};
}
function matchesAuthorization(a,b){return !!a&&!!b&&a.platform===b.platform&&a.path===b.path&&a.sha256===b.sha256&&a.infoSha256===b.infoSha256;}
function samePlan(a,b){return !!a&&!!b&&matchesAuthorization(a.application,b.application)&&sameRevision(a.binary?.stat,b.binary?.stat)&&(!a.bundle||sameIdentity(a.bundle,b.bundle)&&sameRevision(a.info?.stat,b.info?.stat));}
async function preflightApplication(application){
 if(!validApplication(application)||application.platform!==process.platform)throw fail('本机应用授权无效或属于其他系统');
 const proof=await snapshotApplication(application.path);if(!matchesAuthorization(application,proof.application))throw fail('应用版本/签名已变化，请重新选择并授权');
 return proof;
}
function applicationEnvironment(){const allow=new Set(['path','home','user','logname','userprofile','appdata','localappdata','systemroot','windir','temp','tmp','tmpdir','display','wayland_display','xdg_runtime_dir','xdg_config_home','xdg_data_home','xdg_cache_home','xdg_current_desktop','dbus_session_bus_address','lang','lc_all','tz']);return Object.fromEntries(Object.entries(process.env).filter(([key,value])=>allow.has(key.toLowerCase())&&typeof value==='string'));}
async function snapshotDocument(file){
 if(typeof file!=='string'||!path.isAbsolute(file)||path.resolve(file)!==file||/[\x00-\x1f]/.test(file))throw fail('归档文档路径无效');
 const kind=OPEN_TYPES[path.extname(file).toLowerCase()],parents=await checkedParent(file),before=await lstatExact(file);
 if(!before.isFile()||before.isSymbolicLink()||!hasExactIdentity(before)||!kind||await require('./file-kind').sniffKind(file,before)!==kind)throw fail('仅向指定应用提交已核验PDF、图片及ISO媒体文件');
 await recheck(parents);return {file,before,parents};
}
async function verifyDocument(snapshot){
 // An app digest/codesign can take time. A parent may have been replaced
 // with an alias to the *same* inode while it runs; inode-only checks at
 // the leaf are insufficient. Recheck both immediately before submission.
 await recheck(snapshot.parents);
 if(!sameRevision(snapshot.before,await lstatExact(snapshot.file)))throw changedError(snapshot.file);
}
async function runApplication(application,expected,file){
 const document=await snapshotDocument(file);
 const proof=await preflightApplication(application);if(!samePlan(expected,proof))throw fail('应用在预检与执行间变化，未启动');
 await verifyDocument(document);
 if(process.platform==='darwin'){
  try{await run('/usr/bin/open',['-a',application.path,'--',file],{timeout:15000,maxBuffer:65536,env:applicationEnvironment()});}catch{throw fail('macOS拒绝提交给指定应用，不自动重试');}
 }else await new Promise((resolve,reject)=>{
  let child;try{child=spawn(proof.binary.file,[file],{shell:false,detached:true,stdio:'ignore',windowsHide:false,env:applicationEnvironment()});}catch{reject(fail('指定应用未启动'));return;}
  child.once('error',()=>reject(fail('指定应用未启动或系统拒绝调用')));child.once('spawn',()=>{child.unref();resolve();});
 });
 return{desktopRequest:'submitted',applicationOpened:'unverified',applicationSha256:application.sha256,externalEffects:true};
}
module.exports={validApplication,snapshotApplication,preflightApplication,samePlan,snapshotDocument,verifyDocument,runApplication};
