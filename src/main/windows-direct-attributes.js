'use strict';
// Local, read-only, one-process direct attribute requests. No content streams,
// directory traversal, command arguments from paths, or caching of results.
const path=require('node:path'),{spawn}=require('node:child_process');
const MAX_FILES=4096,MAX_INPUT=16*1024*1024;
const SCRIPT=[
 "$ErrorActionPreference='Stop'",
 "[Console]::WriteLine('READY')",
 "while($null -ne ($line=[Console]::ReadLine())){",
 " $id=0;try{",
 "  $req=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line))|ConvertFrom-Json",
 "  $id=[long]$req.id;$values=New-Object 'System.Collections.Generic.List[int]'",
 "  foreach($p in @($req.files)){try{$values.Add([int][IO.File]::GetAttributes([string]$p))}catch{$values.Add(0)}}",
 "  [Console]::WriteLine(('{0} OK {1}' -f $id,($values -join ',')))",
 " }catch{[Console]::WriteLine(('{0} ERR' -f $id))}",
 "}"
].join('\n');
function createWorker(){const exe=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 return spawn(exe,['-NoProfile','-NonInteractive','-InputFormat','Text','-EncodedCommand',Buffer.from(SCRIPT,'utf16le').toString('base64')],{windowsHide:true,stdio:['pipe','pipe','ignore']});
}
const error=(code,message)=>Object.assign(Error(message),{code});
const failed=message=>error('ATTRIBUTE_UNAVAILABLE','本机文件属性：'+message);
function validateFiles(files){
 if(!Array.isArray(files)||files.length>MAX_FILES||files.some(f=>typeof f!=='string'||!path.isAbsolute(f)||f.length>32767||/[\x00-\x1f]/.test(f)))throw failed('路径无效或超过限制');
}
function parseValues(value,count){const parts=value.split(',');if(parts.length!==count||parts.some(p=>!/^\d{1,10}$/.test(p)||Number(p)>0x7fffffff))throw failed('响应无效');return parts.map(Number);}
class DirectAttributeReader{
 constructor({spawnWorker=createWorker,idleMs=2500,startupTimeoutMs=10000,maxPending=64}={}){
  Object.assign(this,{spawnWorker,idleMs,startupTimeoutMs,maxPending});this.child=null;this.ready=false;this.closing=false;this.active=null;this.queue=[];this.queuedBytes=0;this.serial=0;this.starts=0;this.stopError=null;this.buffer='';
 }
 read(files,{timeoutMs=5000}={}){
  try{validateFiles(files);if(!Number.isFinite(timeoutMs)||timeoutMs<=0||timeoutMs>60000)throw failed('超时配置无效');if(!files.length)return Promise.resolve([]);
   const id=++this.serial,input=Buffer.from(JSON.stringify({id,files}),'utf8').toString('base64')+'\n';if(input.length>MAX_INPUT||this.queue.length>=this.maxPending||this.queuedBytes+input.length>MAX_INPUT)throw failed('输入或等待队列超过限制');
   return new Promise((resolve,reject)=>{const row={id,input,count:files.length,resolve,reject,settled:false};row.timer=setTimeout(()=>this.expire(row),timeoutMs);this.queue.push(row);this.queuedBytes+=input.length;this.drain();});
  }catch(e){return Promise.reject(e);}
 }
 settle(row,err,values){if(!row||row.settled)return;row.settled=true;clearTimeout(row.timer);if(err)row.reject(err);else row.resolve(values);}
 shift(){const row=this.queue.shift();if(row)this.queuedBytes-=row.input.length;return row;}
 expire(row){
  const err=error('ATTRIBUTE_TIMEOUT','本机文件属性查询超时，状态未知');
  if(this.active===row){this.settle(row,err);this.stop(err);return;}
  const i=this.queue.indexOf(row);if(i>=0){this.queue.splice(i,1);this.queuedBytes-=row.input.length;this.settle(row,err);if(!this.queue.length&&!this.ready&&this.child)this.stop(err);else this.drain();}
 }
 start(){
  let child;try{child=this.spawnWorker();}catch(e){this.settle(this.shift(),failed('无法启动读取进程'));queueMicrotask(()=>this.drain());return;}
  this.child=child;this.ready=false;this.closing=false;this.stopError=null;this.buffer='';this.startRequestId=this.queue[0]?.id;this.starts++;
  this.startTimer=setTimeout(()=>this.stop(error('ATTRIBUTE_TIMEOUT','本机文件属性读取进程启动超时')),this.startupTimeoutMs);
  child.stdout.on('data',chunk=>{
   if(this.child!==child||this.stopError||this.closing)return;this.buffer+=chunk.toString('utf8');
   const limit=(this.active?.count||0)*12+128;if(this.buffer.length>limit){this.stop(failed('响应过长'));return;}
   let idx;while((idx=this.buffer.indexOf('\n'))>=0){const line=this.buffer.slice(0,idx).replace(/\r$/,'');this.buffer=this.buffer.slice(idx+1);this.line(line);if(this.stopError)break;}
  });
  child.stdin.on('error',()=>{if(this.child===child&&!this.closing)this.stop(failed('读取进程输入失败'));});
  child.once('error',()=>{if(this.child===child)this.stop(failed('读取进程异常'));});
  child.once('close',()=>{
   if(this.child!==child)return;const wasClosing=this.closing,wasReady=this.ready,owner=this.startRequestId,err=this.stopError||failed('读取进程意外退出');
   clearTimeout(this.startTimer);clearTimeout(this.idleTimer);clearTimeout(this.closeTimer);this.child=null;this.ready=false;this.closing=false;this.stopError=null;this.buffer='';this.startRequestId=null;
   if(this.active){this.settle(this.active,err);this.active=null;}else if(!wasClosing&&!wasReady&&this.queue[0]?.id===owner)this.settle(this.shift(),err);
   this.drain();
  });
 }
 line(line){
  if(!this.ready){if(line!=='READY'){this.stop(failed('握手无效'));return;}clearTimeout(this.startTimer);this.ready=true;this.drain();return;}
  const r=this.active,m=/^(\d+) (OK ([\d,]+)|ERR)$/.exec(line);
  if(!r||!m||Number(m[1])!==r.id){this.stop(failed('响应编号或格式无效'));return;}
  if(m[2]==='ERR'){this.active=null;this.settle(r,failed('读取失败'));this.drain();return;}
  let values;try{values=parseValues(m[3],r.count);}catch(e){this.stop(e);return;}
  this.active=null;this.settle(r,null,values);this.drain();
 }
 drain(){
  clearTimeout(this.idleTimer);if(this.stopError||this.active||this.closing)return;
  if(!this.queue.length){if(this.child&&this.ready)this.idleTimer=setTimeout(()=>{
   if(!this.child||this.active||this.queue.length)return;this.closing=true;this.child.stdin.end();this.closeTimer=setTimeout(()=>this.stop(failed('读取进程关闭超时')),5000);
  },this.idleMs);return;}
  if(!this.child){this.start();return;}if(!this.ready)return;
  const row=this.active=this.shift();try{this.child.stdin.write(row.input,e=>{if(e&&this.active===row)this.stop(failed('读取进程输入失败'));});}catch{this.stop(failed('读取进程输入失败'));}
 }
 stop(err){if(!this.child||this.stopError)return;this.stopError=err;clearTimeout(this.startTimer);clearTimeout(this.idleTimer);clearTimeout(this.closeTimer);if(this.active)this.settle(this.active,err);try{this.child.kill();}catch{}}
}
const reader=new DirectAttributeReader();
module.exports={DirectAttributeReader,readDirectAttributes:(files,options)=>reader.read(files,options),parseValues};
