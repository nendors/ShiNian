'use strict';
// Source-name isolation only into a fresh private sibling directory.
// Windows File.Move rejects an existing destination; the source is checked
// again after the name move. On POSIX, Node's rename lacks RENAME_NOREPLACE;
// use GNU mv -nT on Linux, with strict post-checks. Other platforms currently
// refuse the source-removal path unless a native exclusive primitive is added.
// macOS uses a native, packaged renamex_np(RENAME_EXCL) helper.
const {spawn}=require('node:child_process');
const fs=require('./filesystem'),{optionalStat,sameIdentity,sameRevision,sameContentRevision,changedError,existsError}=require('./safe-install');
function run(command,args,input,timeoutMs=15000){
 return new Promise((resolve,reject)=>{
  const child=spawn(command,args,{windowsHide:true,stdio:[input===undefined?'ignore':'pipe','pipe','pipe']});
  let out='',err='',failure=null,closed=false;
  const timer=setTimeout(()=>{failure=Object.assign(new Error('来源隔离操作超时，必须复核实际路径'),{code:'FILE_TIMEOUT'});child.kill();},timeoutMs);
  child.stdout.on('data',b=>out=(out+b).slice(-4096));child.stderr.on('data',b=>err=(err+b).slice(-4096));
  child.once('error',e=>{failure=e;});child.stdin?.on('error',()=>{});
  child.once('close',code=>{if(closed)return;closed=true;clearTimeout(timer);if(failure)reject(failure);else resolve({code,out,err});});
  if(input!==undefined)child.stdin.end(input);
 });
}
async function moveExclusive(source,target){
 // Recheck at the platform boundary, including pre-existing same-inode
 // hardlinks (Windows File.Move may treat that case as a successful rename).
 if(await optionalStat(fs,target))throw existsError(target);
 if(process.platform==='win32'){
  // Fixed command; paths supplied through stdin in base64 UTF-8 JSON, never
  // interpolated into PowerShell. System File.Move does not overwrite.
  const sourceStat=await fs.lstat(source);
  if(sourceStat.isSymbolicLink()||(!sourceStat.isFile()&&!sourceStat.isDirectory()))throw changedError(source);
  await require('./windows-exclusive-mover').moveWindowsExclusive(source,target,sourceStat.isDirectory());
  return;
 }
 if(process.platform==='darwin'){
  const helper=require('node:path').join(__dirname,'platform','macos','rename-exclusive');
  const helperStat=await optionalStat(fs,helper);
  if(!helperStat?.isFile()||helperStat.isSymbolicLink())throw Object.assign(Error('macOS独占重命名辅助程序缺失或不安全，保留原件'),{code:'ENOTSUP'});
  const result=await run(helper,[source,target]);if(result.code!==0){const errno=Number(result.out.trim());if(errno===17)throw existsError(target);throw Object.assign(Error('macOS独占重命名未完成（'+(errno||'未知')+'），保留原件'),{code:errno===45||errno===95?'ENOTSUP':'QUARANTINE_FAILED'});}
  return;
 }
 if(process.platform==='linux'){
  // --no-clobber and --no-target-directory prevent overwrite and accidental
  // move into an existing directory. It must be within the same verified
  // source volume; never request cross-device fallback via this helper.
  const result=await run('/usr/bin/mv',['-nT','--',source,target]);
  if(result.code!==0)throw Object.assign(new Error('来源隔离未完成：'+result.err),{code:'QUARANTINE_FAILED'});
  return;
 }
 throw Object.assign(new Error('当前平台尚无已验证的独占来源隔离能力，保留所有文件'),{code:'ENOTSUP'});
}
async function isolate(source,target,sourceStat,checkParents,move=module.exports.moveExclusive){
 const original=await optionalStat(fs,source);if(!sameRevision(sourceStat,original))throw changedError(source);
 if(await optionalStat(fs,target))throw existsError(target);
 await checkParents();
 let warning=null,operationError=null;
 try{await move(source,target,sourceStat);}catch(e){operationError=e;}
 const [saved,current]=await Promise.all([optionalStat(fs,target),optionalStat(fs,source)]);
 if(!sameContentRevision(sourceStat,saved)){
  // A replacement moved by a concurrent writer is never deleted or silently
  // adopted. Both the published copy and all private data remain recoverable.
  if(saved&&!current&&saved.isFile()&&!saved.isSymbolicLink()){
   try{await fs.link(target,source);}catch{} // no clobber, preserve stash too
  }
  throw operationError||changedError(saved?target:source);
 }
 if(current&&sameIdentity(sourceStat,current))throw operationError||existsError(target);
 if(operationError)warning='来源隔离响应异常，已复核原文件在私有暂存';
 // A new arrival at source is a separate file; leave it alone, flag it.
 if(current)warning=[warning,'来源名称已有新文件，已原样保留'].filter(Boolean).join('；');
 return {stat:saved,warning};
}
module.exports={isolate,moveExclusive};
