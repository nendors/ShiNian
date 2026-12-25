'use strict';
// One small local worker, fixed native .NET File.Move/Directory.Move protocol.
// Requests contain only base64 UTF-8 JSON; no user path becomes PowerShell code.
// We wait for process exit on timeout. Never repeat an uncertain request.
const path=require('node:path'),{spawn}=require('node:child_process');
const SCRIPT="$ErrorActionPreference='Stop';[Console]::WriteLine('READY');while($null -ne ($line=[Console]::ReadLine())){$id=0;try{$j=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line))|ConvertFrom-Json;$id=[long]$j.id;if([IO.File]::Exists([string]$j.target) -or [IO.Directory]::Exists([string]$j.target)){[Console]::WriteLine(\"$id ERR 183\");continue};if($j.directory){[IO.Directory]::Move([string]$j.source,[string]$j.target)}else{[IO.File]::Move([string]$j.source,[string]$j.target)};[Console]::WriteLine(\"$id OK\")}catch{[Console]::WriteLine(\"$id ERR $((($_.Exception.GetBaseException().HResult) -band 65535))\")}}";
function createWorker(){
 const command=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 return spawn(command,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(SCRIPT,'utf16le').toString('base64')],{windowsHide:true,stdio:['pipe','pipe','pipe']});
}
const failure=(code,message)=>Object.assign(Error(message),{code});
function nativeError(n){return failure(n===80||n===183?'EEXIST':n===32||n===33?'EBUSY':n===5?'EACCES':n===2||n===3?'ENOENT':'QUARANTINE_FAILED','Windows 来源隔离未确认（'+(n||'未知')+'）');}
class ExclusiveMover{
 constructor({spawnWorker=createWorker,timeoutMs=15000,startupTimeoutMs=15000,idleMs=2500,maxPending=64}={}){Object.assign(this,{spawnWorker,timeoutMs,startupTimeoutMs,idleMs,maxPending});this.child=null;this.ready=false;this.active=null;this.serial=0;this.queue=[];this.starts=0;this.stopError=null;}
 move(source,target,directory){
  if(typeof source!=='string'||typeof target!=='string'||typeof directory!=='boolean')return Promise.reject(failure('INVALID_PATH','无效隔离参数'));
  if(this.queue.length>=this.maxPending)return Promise.reject(failure('EBUSY','来源隔离队列已满'));
  return new Promise((resolve,reject)=>{this.queue.push({id:++this.serial,source,target,directory,resolve,reject});this.drain();});
 }
 start(){
  let child;try{child=this.spawnWorker();}catch(e){const r=this.queue.shift();r?.reject(e);queueMicrotask(()=>this.drain());return;}
  this.child=child;this.ready=false;this.starts++;this.stopError=null;let buffer='';
  this.startTimer=setTimeout(()=>this.stop(failure('FILE_TIMEOUT','Windows 来源隔离启动超时')),this.startupTimeoutMs);
  child.stdout.on('data',chunk=>{
   if(this.child!==child||this.stopError)return;buffer+=chunk.toString('utf8');if(buffer.length>8192){this.stop(failure('QUARANTINE_FAILED','来源隔离协议超长'));return;}
   let end;while((end=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,end).trim();buffer=buffer.slice(end+1);if(!line)continue;this.line(line);if(this.stopError)break;}
  });
  child.stderr.on('data',()=>{});child.stdin.on('error',()=>{if(this.child===child)this.stop(failure('QUARANTINE_FAILED','来源隔离进程输入失败'));});
  child.once('error',e=>{if(this.child===child)this.stop(e);});
  child.once('close',()=>{
   if(this.child!==child)return;clearTimeout(this.startTimer);clearTimeout(this.idleTimer);clearTimeout(this.closeTimer);this.child=null;this.ready=false;
   const err=this.stopError||failure('QUARANTINE_FAILED','来源隔离进程意外退出，需复核实际路径');this.stopError=null;
   if(this.active){const r=this.active;this.active=null;clearTimeout(r.timer);r.reject(err);}
   // A readiness failure belongs to the oldest unsent request; no automatic retry.
   else if(this.queue.length&&!child._hazelIdleClose)this.queue.shift().reject(err);
   this.drain();
  });
 }
 line(line){
  if(!this.ready){if(line!=='READY'){this.stop(failure('QUARANTINE_FAILED','来源隔离握手不正确'));return;}clearTimeout(this.startTimer);this.ready=true;this.drain();return;}
  const r=this.active,m=/^(\d+) (OK|ERR(?: (\d+))?)$/.exec(line);
  if(!r||!m||Number(m[1])!==r.id){this.stop(failure('QUARANTINE_FAILED','来源隔离响应不匹配，需复核实际路径'));return;}
  clearTimeout(r.timer);this.active=null;if(m[2]==='OK')r.resolve();else r.reject(nativeError(Number(m[3])));
  this.drain();
 }
 drain(){
  clearTimeout(this.idleTimer);
  if(this.stopError||this.active)return;
  if(!this.queue.length){
   if(this.child&&this.ready)this.idleTimer=setTimeout(()=>{if(this.child&&!this.active&&!this.queue.length){const closing=this.child;closing._hazelIdleClose=true;this.ready=false;closing.stdin.end();this.closeTimer=setTimeout(()=>{if(this.child===closing)this.stop(failure('FILE_TIMEOUT','来源隔离进程关闭超时'));},this.timeoutMs);}},this.idleMs);
   return;
  }
  if(!this.child){this.start();return;}if(!this.ready)return;
  const r=this.active=this.queue.shift();r.timer=setTimeout(()=>this.stop(failure('FILE_TIMEOUT','Windows 来源隔离操作超时，必须复核实际路径')),this.timeoutMs);
  const payload=Buffer.from(JSON.stringify({id:r.id,source:r.source,target:r.target,directory:r.directory}),'utf8').toString('base64')+'\n';
  try{this.child.stdin.write(payload,e=>{if(e&&this.active===r)this.stop(e);});}catch(e){this.stop(e);}
 }
 stop(err){
  if(!this.child||this.stopError)return;this.stopError=err;clearTimeout(this.startTimer);clearTimeout(this.idleTimer);clearTimeout(this.closeTimer);
  try{this.child.kill();}catch{}
 }
}
const mover=new ExclusiveMover();
module.exports={ExclusiveMover,moveWindowsExclusive:(...args)=>mover.move(...args)};
