'use strict';
// User-selected, pinned plain AppleScript text. Native osascript receives
// the exact verified bytes on stdin and two absolute path arguments.
// This is intentionally not an OS sandbox; TCC and user privileges apply.
const path=require('node:path'),{spawn}=require('node:child_process'),{createHash}=require('node:crypto'),disk=require('node:fs/promises'),{constants}=require('node:fs');
const {lstatExact,handleStatExact}=require('./exact-stat'),{sameRevision,changedError}=require('./safe-install'),{proofOf}=require('./recovery-format'),{checkedParent,recheck}=require('./verified-copy');
const MAX_SCRIPT=1024*1024,MAX_OUTPUT=256*1024,MAX_TIME=30000;
const fail=message=>Object.assign(Error('AppleScript：'+message),{code:'APPLESCRIPT_ACTION'});
function validBinding(binding){return !!binding&&typeof binding.path==='string'&&path.isAbsolute(binding.path)&&path.resolve(binding.path)===binding.path&&path.extname(binding.path).toLowerCase()==='.applescript'&&binding.path.length<=4096&&!/[\x00-\x1f]/.test(binding.path)&&typeof binding.sha256==='string'&&/^[a-f0-9]{64}$/.test(binding.sha256);}
async function snapshotScript(file){
 if(typeof file!=='string'||!path.isAbsolute(file)||path.resolve(file)!==file||path.extname(file).toLowerCase()!=='.applescript'||/[\x00-\x1f]/.test(file))throw fail('只接受明确选择的UTF-8 .applescript文本');
 const parents=await checkedParent(file),before=await lstatExact(file);
 if(!before.isFile()||before.isSymbolicLink()||before.size<1||before.size>MAX_SCRIPT)throw fail('脚本必须是普通文件且不大于1MiB');
 const handle=await disk.open(file,constants.O_RDONLY|(process.platform==='win32'?0:constants.O_NOFOLLOW));
 try{
  if(!sameRevision(before,await handleStatExact(handle)))throw changedError(file);
  const buffer=Buffer.alloc(before.size+1);let size=0;
  while(size<buffer.length){const {bytesRead}=await handle.read(buffer,size,buffer.length-size,size);if(!bytesRead)break;size+=bytesRead;}
  if(size!==before.size||!sameRevision(before,await handleStatExact(handle))||!sameRevision(before,await lstatExact(file)))throw changedError(file);
  await recheck(parents);const code=buffer.subarray(0,size);
  try{new TextDecoder('utf-8',{fatal:true}).decode(code);}catch{throw fail('脚本不是有效UTF-8文本');}
  if(code.includes(0))throw fail('脚本包含无效空字节');
  return {code,proof:{stat:proofOf(before),sha256:createHash('sha256').update(code).digest('hex'),bytes:size,mode:'applescript'}};
 }finally{await handle.close();}
}
function sameScript(a,b){return Boolean(a&&b&&sameRevision(a.stat,b.stat)&&a.sha256===b.sha256&&a.bytes===b.bytes&&a.mode===b.mode);}
async function preflight(binding){
 if(process.platform!=='darwin')throw fail('仅支持真实macOS原生AppleScript，其他平台不运行');
 if(!validBinding(binding))throw fail('本机脚本绑定无效');
 const snap=await snapshotScript(binding.path);if(snap.proof.sha256!==binding.sha256)throw fail('脚本内容已变化，请重新选择并授权');
 return snap;
}
function minimalEnvironment(){const allow=new Set(['home','user','logname','path','tmpdir','temp','tmp','lang','lc_all','tz']);return Object.fromEntries(Object.entries(process.env).filter(([k,v])=>allow.has(k.toLowerCase())&&typeof v==='string'));}
async function runAppleScript(binding,expected,source,target,{timeout=MAX_TIME,maxOutput=MAX_OUTPUT}={}){
 if(!Number.isInteger(timeout)||timeout<1||timeout>MAX_TIME||!Number.isInteger(maxOutput)||maxOutput<1||maxOutput>MAX_OUTPUT)throw fail('资源限制无效');
 if(![source,target].every(v=>typeof v==='string'&&path.isAbsolute(v)&&!v.includes('\0')))throw fail('文件输入不是明确的绝对路径');
 const snap=await preflight(binding);if(!sameScript(snap.proof,expected))throw fail('脚本在预检后变化，未执行');
 return new Promise((resolve,reject)=>{
  const started=Date.now(),child=spawn('/usr/bin/osascript',['-l','AppleScript','-',source,target],{cwd:path.dirname(binding.path),env:minimalEnvironment(),shell:false,stdio:['pipe','pipe','pipe']});
  let stdoutBytes=0,stderrBytes=0,failure=null,done=false;
  const stop=error=>{if(failure)return;failure=error;child.stdin.destroy();child.stdout.destroy();child.stderr.destroy();try{child.kill('SIGKILL');}catch{}};
  const finish=(error,code,signal)=>{if(done)return;done=true;clearTimeout(timer);if(error||failure||code!==0)return reject(failure||fail('原生脚本执行失败，退出状态 '+String(code??signal??'未知')+'；外部效果未确认，不自动重试'));resolve({sha256:snap.proof.sha256,stdoutBytes,stderrBytes,durationMs:Date.now()-started,exitCode:0});};
  const timer=setTimeout(()=>stop(fail('超时，已请求终止直接子进程；外部效果未确认')),timeout);
  child.stdout.on('data',data=>{stdoutBytes+=data.length;if(stdoutBytes+stderrBytes>maxOutput)stop(fail('输出超过限制，停止后续动作'));});
  child.stderr.on('data',data=>{stderrBytes+=data.length;if(stdoutBytes+stderrBytes>maxOutput)stop(fail('输出超过限制，停止后续动作'));});
  child.stdin.on('error',()=>stop(fail('向本机脚本传输失败')));child.on('error',error=>finish(error));child.on('close',(code,signal)=>finish(null,code,signal));child.stdin.end(snap.code);
 });
}
module.exports={validBinding,snapshotScript,sameScript,preflight,runAppleScript,MAX_SCRIPT,MAX_OUTPUT,MAX_TIME};
