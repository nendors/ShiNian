'use strict';
// One small local worker, fixed native .NET File.Move/Directory.Move protocol.
// Requests contain only base64 UTF-8 JSON; no user path becomes PowerShell code.
// We wait for process exit on timeout. Never repeat an uncertain request.
const path=require('node:path'),{spawn}=require('node:child_process');
const SCRIPT='$ErrorActionPreference=\'Stop\'\n[Console]::WriteLine(\'READY\')\nwhile($null -ne ($line=[Console]::ReadLine())){\n $id=0\n try{\n  $j=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line))|ConvertFrom-Json\n  $id=[long]$j.id\n  if(-not $j.probe -and ([IO.File]::Exists([string]$j.target) -or [IO.Directory]::Exists([string]$j.target))){[Console]::WriteLine("$id ERR 183");continue}\n  if($j.strict){\n   if($j.directory){[Console]::WriteLine("$id ERR 87");continue}\n   if(-not (\'ShiNianStrictMove\' -as [type])){\n    Add-Type -TypeDefinition \'using System; using System.Runtime.InteropServices; public static class ShiNianStrictMove { [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true, ExactSpelling=true)] [return: MarshalAs(UnmanagedType.Bool)] private static extern bool MoveFileExW(string source, string target, uint flags); [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)] private static extern uint GetDriveTypeW(string root); private static bool Local(string p){if(p.Length<3||!Char.IsLetter(p[0])||p[1]!=(char)58||p[2]!=(char)92)return false; uint t=GetDriveTypeW(p.Substring(0,3));return (t==2||t==3)&&new System.IO.DriveInfo(p.Substring(0,3)).DriveFormat.Equals("NTFS",StringComparison.OrdinalIgnoreCase);} public static bool Eligible(string source,string target){return Local(source)&&Local(target);} public static int Move(string source,string target){if(!Eligible(source,target))return 50; string prefix=new string((char)92,2)+"?"+(char)92;return MoveFileExW(prefix+source,prefix+target,0)?0:Marshal.GetLastWin32Error();} }\'\n   }\n   # No MOVEFILE_REPLACE_EXISTING, COPY_ALLOWED, or delayed operation.\n   if($j.probe){if([ShiNianStrictMove]::Eligible([string]$j.source,[string]$j.target)){[Console]::WriteLine("$id OK")}else{[Console]::WriteLine("$id ERR 50")};continue}\n   $code=[ShiNianStrictMove]::Move([string]$j.source,[string]$j.target)\n   if($code -ne 0){\n    [Console]::WriteLine("$id ERR $code");continue\n   }\n  }elseif($j.directory){[IO.Directory]::Move([string]$j.source,[string]$j.target)}\n  else{[IO.File]::Move([string]$j.source,[string]$j.target)}\n  [Console]::WriteLine("$id OK")\n }catch{[Console]::WriteLine("$id ERR $((($_.Exception.GetBaseException().HResult) -band 65535))")}\n}';
function createWorker(){
 const command=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 return spawn(command,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(SCRIPT,'utf16le').toString('base64')],{windowsHide:true,stdio:['pipe','pipe','pipe']});
}
const failure=(code,message)=>Object.assign(Error(message),{code});
function nativeError(n){return failure(n===80||n===183?'EEXIST':n===17?'EXDEV':n===50?'ENOTSUP':n===32||n===33?'EBUSY':n===5?'EACCES':n===2||n===3?'ENOENT':'QUARANTINE_FAILED','Windows 来源隔离未确认（'+(n||'未知')+'）');}
class ExclusiveMover{
 constructor({spawnWorker=createWorker,timeoutMs=15000,startupTimeoutMs=15000,idleMs=2500,maxPending=64}={}){Object.assign(this,{spawnWorker,timeoutMs,startupTimeoutMs,idleMs,maxPending});this.child=null;this.ready=false;this.active=null;this.serial=0;this.queue=[];this.starts=0;this.stopError=null;}
 move(source,target,directory,strict=false,probe=false){
  if(typeof source!=='string'||typeof target!=='string'||typeof directory!=='boolean'||typeof strict!=='boolean'||typeof probe!=='boolean'||(strict&&directory)||(probe&&!strict))return Promise.reject(failure('INVALID_PATH','无效隔离参数'));
  if(this.queue.length>=this.maxPending)return Promise.reject(failure('EBUSY','来源隔离队列已满'));
  return new Promise((resolve,reject)=>{this.queue.push({id:++this.serial,source,target,directory,strict,probe,resolve,reject});this.drain();});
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
  const payload=Buffer.from(JSON.stringify({id:r.id,source:r.source,target:r.target,directory:r.directory,...(r.strict?{strict:true}:{}),...(r.probe?{probe:true}:{})}),'utf8').toString('base64')+'\n';
  try{this.child.stdin.write(payload,e=>{if(e&&this.active===r)this.stop(e);});}catch(e){this.stop(e);}
 }
 stop(err){
  if(!this.child||this.stopError)return;this.stopError=err;clearTimeout(this.startTimer);clearTimeout(this.idleTimer);clearTimeout(this.closeTimer);
  try{this.child.kill();}catch{}
 }
}
const mover=new ExclusiveMover();
module.exports={ExclusiveMover,moveWindowsExclusive:(...args)=>mover.move(...args),moveWindowsSameVolumeExclusive:(source,target)=>mover.move(source,target,false,true),probeWindowsSameVolumeExclusive:(source,target)=>mover.move(source,target,false,true,true)};
