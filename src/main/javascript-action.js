'use strict';
// An explicitly authorized local JavaScript action. Run the exact verified
// bytes from stdin, not a path that a competing process can replace later.
// This is a bounded child process, NOT an OS sandbox.
const path=require('node:path'),{spawn}=require('node:child_process'),{createHash}=require('node:crypto');
const native=require('node:fs/promises'),{constants}=require('node:fs'),{lstatExact,handleStatExact}=require('./exact-stat');
const {sameRevision,changedError}=require('./safe-install'),{proofOf}=require('./recovery-format');
const {checkedParent,recheck}=require('./verified-copy');
const MAX_SCRIPT=1024*1024,MAX_OUTPUT=256*1024,MAX_TIME=30000;
const supported=file=>['.js','.cjs','.mjs'].includes(path.extname(file).toLowerCase());
async function snapshotScript(file){
 if(typeof file!=='string'||!path.isAbsolute(file)||path.resolve(file)!==file||!supported(file))throw Error('JavaScript必须是明确选定的.js、.cjs或.mjs本地脚本');
 const parents=await checkedParent(file),before=await lstatExact(file);
 if(!before.isFile()||before.isSymbolicLink()||before.size<1||before.size>MAX_SCRIPT)throw Error('JavaScript脚本必须是普通文件且不大于1MiB');
 const handle=await native.open(file,constants.O_RDONLY|(process.platform==='win32'?0:constants.O_NOFOLLOW));
 try{
  if(!sameRevision(before,await handleStatExact(handle)))throw changedError(file);
  const buffer=Buffer.alloc(before.size+1);let size=0;
  while(size<buffer.length){const {bytesRead}=await handle.read(buffer,size,buffer.length-size,size);if(!bytesRead)break;size+=bytesRead;}
  if(size!==before.size||!sameRevision(before,await handleStatExact(handle))||!sameRevision(before,await lstatExact(file)))throw changedError(file);
  await recheck(parents);
  const code=buffer.subarray(0,size);new TextDecoder('utf-8',{fatal:true}).decode(code);
  if(code.includes(0))throw Error('JavaScript脚本包含无效空字节');
  return {code,proof:{stat:proofOf(before),sha256:createHash('sha256').update(code).digest('hex'),bytes:size,mode:path.extname(file).toLowerCase()==='.mjs'?'module':'commonjs'}};
 }finally{await handle.close();}
}
function sameScript(a,b){return Boolean(a&&b&&sameRevision(a.stat,b.stat)&&a.sha256===b.sha256&&a.bytes===b.bytes&&a.mode===b.mode);}
function minimalEnvironment(){
 const allowed=new Set(['systemroot','windir','temp','tmp','tmpdir','home','userprofile','appdata','localappdata','path','lang','lc_all','tz','comspec']),env={};
 for(const [key,value] of Object.entries(process.env))if(allowed.has(key.toLowerCase())&&typeof value==='string')env[key]=value;
 if(process.versions.electron)env.ELECTRON_RUN_AS_NODE='1';
 return env;
}
async function runJavaScript(file,expected,source,target,{timeout=MAX_TIME,maxOutput=MAX_OUTPUT}={}){
 if(!Number.isFinite(timeout)||timeout<1||timeout>MAX_TIME||!Number.isInteger(maxOutput)||maxOutput<1||maxOutput>MAX_OUTPUT)throw Error('JavaScript资源限制无效');
 const snapshot=await snapshotScript(file);
 if(!sameScript(expected,snapshot.proof))throw Error('JavaScript脚本在预检后被修改，未执行');
 return new Promise((resolve,reject)=>{
  const started=Date.now(),child=spawn(process.execPath,['--max-old-space-size=256','--input-type='+snapshot.proof.mode,'-',source,target],{cwd:path.dirname(file),env:minimalEnvironment(),windowsHide:true,stdio:['pipe','pipe','pipe']});
  let stdoutBytes=0,stderrBytes=0,failure=null,done=false;
  const stop=error=>{if(failure)return;failure=error;child.stdin.destroy();child.stdout.destroy();child.stderr.destroy();try{child.kill('SIGKILL');}catch{}};
  const finish=(error,code,signal)=>{if(done)return;done=true;clearTimeout(timer);if(error||failure||code!==0)return reject(error||failure||Object.assign(Error('JavaScript执行失败，退出状态 '+String(code??signal??'未知')+'；外部效果不自动重试'),{code:'JAVASCRIPT_FAILED'}));resolve({sha256:snapshot.proof.sha256,stdoutBytes,stderrBytes,durationMs:Date.now()-started,exitCode:0,heapLimitMiB:256});};
  const timer=setTimeout(()=>stop(Object.assign(Error('JavaScript超时，已请求终止直接子进程；外部效果未确认、不自动重试'),{code:'JAVASCRIPT_TIMEOUT'})),timeout);
  child.stdout.on('data',data=>{stdoutBytes+=data.length;if(stdoutBytes+stderrBytes>maxOutput)stop(Object.assign(Error('JavaScript输出超过限制，停止后续动作'),{code:'JAVASCRIPT_OUTPUT_LIMIT'}));});
  child.stderr.on('data',data=>{stderrBytes+=data.length;if(stdoutBytes+stderrBytes>maxOutput)stop(Object.assign(Error('JavaScript输出超过限制，停止后续动作'),{code:'JAVASCRIPT_OUTPUT_LIMIT'}));});
  child.stdin.on('error',error=>stop(error));child.on('error',error=>finish(error));child.on('close',(code,signal)=>finish(null,code,signal));child.stdin.end(snapshot.code);
 });
}
module.exports={snapshotScript,sameScript,runJavaScript,MAX_SCRIPT,MAX_OUTPUT,MAX_TIME};
