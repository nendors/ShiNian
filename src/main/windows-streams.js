'use strict';
// Native Windows named $DATA streams are part of a file's data, including
// Mark-of-the-Web. No stream contents, names or URLs are logged or uploaded.
const path=require('node:path'),{spawn}=require('node:child_process'),{createHash}=require('node:crypto'),{createInterface}=require('node:readline');
const {fs,handleStatExact}=require('./exact-stat'),{sameIdentity,sameRevision,changedError}=require('./safe-install');
const MAX_STREAMS=64,MAX_STREAM=128*1024*1024,MAX_TOTAL=256*1024*1024;
const fail=message=>Object.assign(Error('Windows附加数据流：'+message),{code:'WINDOWS_STREAM_UNAVAILABLE'});
const SCRIPT=String.raw`
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
public static class HazelNativeStreams {
 [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
 private struct StreamData { public long size; [MarshalAs(UnmanagedType.ByValTStr,SizeConst=296)] public string name; }
 public class Row { public string name {get;set;} public string length {get;set;} }
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true,ExactSpelling=true)]
 private static extern IntPtr FindFirstStreamW(string file,int level,out StreamData data,uint flags);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true,ExactSpelling=true)]
 [return:MarshalAs(UnmanagedType.Bool)] private static extern bool FindNextStreamW(IntPtr handle,out StreamData data);
 [DllImport("kernel32.dll",SetLastError=true)] [return:MarshalAs(UnmanagedType.Bool)] private static extern bool FindClose(IntPtr handle);
 public static Row[] List(string file) {
  var result=new List<Row>(); StreamData row; IntPtr h=FindFirstStreamW(file,0,out row,0);
  if(h==new IntPtr(-1)){int e=Marshal.GetLastWin32Error();if(e==38||e==87)return result.ToArray();throw new Win32Exception(e);}
  try { do { if(result.Count>=65)throw new InvalidOperationException("stream count"); result.Add(new Row{name=row.name,length=row.size.ToString(System.Globalization.CultureInfo.InvariantCulture)}); }
   while(FindNextStreamW(h,out row));int e=Marshal.GetLastWin32Error();if(e!=38)throw new Win32Exception(e);return result.ToArray(); }
  finally{FindClose(h);}
 }
}
'@
[Console]::WriteLine('READY')
while($null -ne ($line=[Console]::ReadLine())){
 $id=0
 try{
  $j=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line))|ConvertFrom-Json
  $id=[long]$j.id
  $rows=@([HazelNativeStreams]::List([string]$j.file))
  $json=ConvertTo-Json -InputObject $rows -Compress
  $encoded=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json))
  [Console]::WriteLine("$id OK $encoded")
 }catch{[Console]::WriteLine("$id ERR")}
}
`;
function validateRows(rows){
 if(!Array.isArray(rows)||rows.length>MAX_STREAMS+1)throw fail('原生清单超限或格式错误');
 const result=[],seen=new Set();let total=0;
 for(const row of rows){
  if(!row||typeof row.name!=='string'||typeof row.length!=='string'||!/^\d{1,18}$/.test(row.length))throw fail('原生流信息无效');
  if(row.name==='::$DATA')continue;
  const match=/^:([^<>:"/\\|?*\x00-\x1f]{1,240}):\$DATA$/u.exec(row.name),size=Number(row.length);
  if(!match||/[. ]$/.test(match[1])||!Number.isSafeInteger(size)||size<0||size>MAX_STREAM||seen.has(match[1].toLocaleLowerCase('en-US')))throw fail('不支持或不可靠的流名称/大小');
  const name=match[1];seen.add(name.toLocaleLowerCase('en-US'));total+=size;if(total>MAX_TOTAL||result.length>=MAX_STREAMS)throw fail('附加数据流超出安全核验限额');result.push({name,size});
 }
 return result.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);
}
class StreamLister{
 constructor(){this.child=null;this.active=null;this.ready=false;this.serial=0;this.tail=Promise.resolve();}
 refs(value){const child=this.child;if(!child)return;child[value?'ref':'unref']();for(const s of [child.stdin,child.stdout,child.stderr])s[value?'ref':'unref']?.();}
 start(){
  if(this.child)return;const command=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const child=this.child=spawn(command,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(SCRIPT,'utf16le').toString('base64')],{windowsHide:true,stdio:['pipe','pipe','pipe']});this.ready=false;
  child.stderr.on('data',()=>{});child.stdin.on('error',()=>{if(this.child===child)this.abort();});child.on('error',()=>{if(this.child===child)this.abort();});
  createInterface({input:child.stdout}).on('line',line=>{
   if(this.child!==child)return;const current=this.active;
   if(!this.ready){if(line.trim()!=='READY'){this.abort();return;}this.ready=true;if(current)this.send(current);return;}
   const match=/^(\d+) (OK ([A-Za-z0-9+/=]+)|ERR)$/.exec(line.trim());
   if(!current||!match||Number(match[1])!==current.id||line.length>131072){this.abort();return;}
   try{if(match[2]==='ERR')throw fail('原生枚举拒绝');this.finish(null,validateRows(JSON.parse(Buffer.from(match[3],'base64').toString('utf8'))));}catch(e){this.finish(e);}
  });
  child.once('close',()=>{if(this.child!==child)return;this.child=null;this.ready=false;this.finish(fail('原生枚举服务退出'));});
 }
 send(r){this.child.stdin.write(Buffer.from(JSON.stringify({id:r.id,file:r.file}),'utf8').toString('base64')+'\n',e=>{if(e&&this.active===r)this.abort();});}
 finish(error,result){const r=this.active;if(!r)return;this.active=null;clearTimeout(r.timer);this.refs(false);error?r.reject(error):r.resolve(result);}
 abort(){if(this.child){try{this.child.kill();}catch{}}else this.finish(fail('原生枚举进程不可用'));}
 list(file){
  if(process.platform!=='win32')return Promise.resolve([]);
  if(typeof file!=='string'||!path.isAbsolute(file)||path.basename(file).includes(':')||/[\x00-\x1f]/.test(file))return Promise.reject(fail('无效普通路径'));
  const call=this.tail.then(()=>new Promise((resolve,reject)=>{try{this.start();this.refs(true);const r=this.active={id:++this.serial,file,resolve,reject};r.timer=setTimeout(()=>this.abort(),20000);if(this.ready)this.send(r);}catch(e){reject(e);}}));
  this.tail=call.catch(()=>{});return call;
 }
}
const service=new StreamLister();
const listNamedStreams=file=>service.list(file);
function sameStreams(a,b){return JSON.stringify(a)===JSON.stringify(b);}
function streamPath(file,name){return file+':'+name+':$DATA';}
async function streamHash(file,row,output=null,onBytes=()=>{}){
 const handle=await fs.open(streamPath(file,row.name),'r');let stream,bytes=0;const hash=createHash('sha256');
 try{
  const before=await handleStatExact(handle);if(before.size!==row.size||!before.isFile())throw fail('读取流大小或类型不一致');
  stream=handle.createReadStream({autoClose:false});for await(const chunk of stream){bytes+=chunk.length;if(bytes>row.size)throw fail('读取时流长度变化');hash.update(chunk);if(output){let n=0;while(n<chunk.length){const {bytesWritten}=await output.write(chunk,n,chunk.length-n);if(!bytesWritten)throw fail('附加流未完成写入');n+=bytesWritten;}}onBytes(bytes,row.size);}
  if(bytes!==row.size||!sameRevision(before,await handleStatExact(handle)))throw fail('读取中附加流发生变化');
  return hash.digest('hex');
 }finally{stream?.destroy();await handle.close();}
}
function addProof(hash,rows){if(rows.length)hash.update(JSON.stringify(['windows-named-data-streams-v1',rows]));}
async function namedStreamProof(file,base,onBytes){
 if(process.platform!=='win32')return [];
 const rows=await listNamedStreams(file),proof=[];
 if(rows.length&&base.isDirectory())throw fail('存在目录附加流，当前保守拒绝整理而不是丢弃');
 for(const row of rows)proof.push({name:row.name,size:row.size,digest:await streamHash(file,row,null,onBytes)});
 if(!sameStreams(rows,await listNamedStreams(file))||!sameRevision(base,await fs.lstat(file)))throw changedError(file);
 return proof;
}
async function copyNamedStreams(source,target,sourceStat,targetStat,onBytes){
 if(process.platform!=='win32')return [];
 const rows=await listNamedStreams(source);if(rows.length&&sourceStat.isDirectory())throw fail('存在目录附加流，当前保守拒绝复制而不是丢弃');
 if((await listNamedStreams(target)).length)throw fail('目标已存在附加流，拒绝覆盖');
 const proof=[];
 for(const row of rows){
  if(!sameRevision(sourceStat,await fs.lstat(source))||!sameIdentity(targetStat,await fs.lstat(target)))throw changedError(source);
  const output=await fs.open(streamPath(target,row.name),'wx',0o600);
  let digest;try{digest=await streamHash(source,row,output,onBytes);await output.sync();const st=await handleStatExact(output);if(st.size!==row.size||!st.isFile())throw fail('实际附加流写入尺寸不一致');}finally{await output.close();}
  if(!sameIdentity(targetStat,await fs.lstat(target))||digest!==await streamHash(target,row,null,onBytes))throw changedError(target);
  proof.push({name:row.name,size:row.size,digest});
 }
 if(!sameStreams(rows,await listNamedStreams(source))||!sameStreams(rows,await listNamedStreams(target))||!sameRevision(sourceStat,await fs.lstat(source))||!sameIdentity(targetStat,await fs.lstat(target)))throw changedError(source);
 return proof;
}
module.exports={validateRows,addProof,namedStreamProof,copyNamedStreams,listNamedStreams};
