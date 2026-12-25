'use strict';
// Read-only native Windows Recycle Bin review. No EmptyRecycleBin,
// InvokeVerb(delete), recursive filesystem access, or scheduled deletion.
const path=require('node:path'),{spawn}=require('node:child_process');
const LIMIT=2000,MAX_OUTPUT=4*1024*1024;
const fail=message=>Object.assign(Error('回收站检查：'+message),{code:'RECYCLE_REVIEW_UNAVAILABLE'});
const SCRIPT=String.raw`
$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.Encoding]::UTF8
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class HazelRecycleQuery {
 [StructLayout(LayoutKind.Sequential,Pack=8)] struct Info { public uint cbSize; public long size,count; }
 [DllImport("shell32.dll",CharSet=CharSet.Unicode)] static extern int SHQueryRecycleBin(string root,ref Info info);
 public static string[] Read(){Info i=new Info();i.cbSize=(uint)Marshal.SizeOf(typeof(Info));int r=SHQueryRecycleBin(null,ref i);if(r!=0||i.size<0||i.count<0)throw new InvalidOperationException("query");return new string[]{i.size.ToString(System.Globalization.CultureInfo.InvariantCulture),i.count.ToString(System.Globalization.CultureInfo.InvariantCulture)};}
}
'@
try {
 $total=[HazelRecycleQuery]::Read()
 $shell=New-Object -ComObject Shell.Application
 $folder=$shell.NameSpace(10)
 if($null -eq $folder){throw 'namespace'}
 $items=$folder.Items();$count=[int]$items.Count
 $rows=New-Object System.Collections.ArrayList
 for($i=0;$i -lt [Math]::Min($count,2000);$i++){
  try{
   $item=$items.Item($i)
   $name=[string]$item.Name
   if($name.Length -gt 512){$name=$name.Substring(0,512)}
   $from='';$when=$null;$size=$null
   try{$v=$item.ExtendedProperty('System.Recycle.DeletedFrom');if($v -is [string]){$from=$v;if($from.Length -gt 1024){$from=$from.Substring(0,1024)}}}catch{}
   try{$v=$item.ExtendedProperty('System.Recycle.DateDeleted');if($v -is [DateTime]){$when=$v.ToUniversalTime().ToString('o')}}catch{}
   try{$v=$item.ExtendedProperty('System.Size');if($v -is [uint64] -or $v -is [int64] -or $v -is [int32] -or $v -is [uint32]){if($v -ge 0){$size=$v.ToString([Globalization.CultureInfo]::InvariantCulture)}}}catch{}
   [void]$rows.Add(@{name=$name;from=$from;deleted=$when;size=$size;directory=[bool]$item.IsFolder})
  }catch{[void]$rows.Add(@{name='';from='';deleted=$null;size=$null;directory=$false;unavailable=$true})}
 }
 $after=[HazelRecycleQuery]::Read()
 @{totalBytes=$after[0];totalCount=$after[1];beforeBytes=$total[0];beforeCount=$total[1];shellCount=$count;rows=@($rows)}|ConvertTo-Json -Depth 5 -Compress
} catch { exit 1 }
`;
function number(value){if(typeof value!=='string'||!/^\d{1,19}$/.test(value))return null;const n=Number(value);return Number.isSafeInteger(n)?n:null;}
function text(value,max){return typeof value==='string'?value.replace(/[\x00-\x1f\x7f]/g,'').slice(0,max):'';}
function parseOptions(options={}){
 const days=options.days,limitGB=options.limitGB;if(!Number.isInteger(days)||days<1||days>3650||typeof limitGB!=='number'||!Number.isFinite(limitGB)||limitGB<0.1||limitGB>10000)throw fail('保留天数与容量预警阈值无效');
 return{days,limitBytes:Math.round(limitGB*1024**3)};
}
function normalize(raw,options,now=Date.now()){
 const {days,limitBytes}=parseOptions(options),totalBytes=number(raw?.totalBytes),totalCount=number(raw?.totalCount);
 if(totalBytes===null||totalCount===null||!Array.isArray(raw.rows)||raw.rows.length>LIMIT||!Number.isSafeInteger(raw.shellCount)||raw.shellCount<0)throw fail('系统返回无效的回收站证据');
 const changed=raw.beforeBytes!==raw.totalBytes||raw.beforeCount!==raw.totalCount,complete=!changed&&raw.shellCount===totalCount&&raw.rows.length===totalCount&&totalCount<=LIMIT;
 const cutoff=now-days*86400000,rows=raw.rows.map(item=>{
  const deleted=typeof item?.deleted==='string'&&/^\d{4}-\d{2}-\d{2}T/.test(item.deleted)?Date.parse(item.deleted):NaN,known=Number.isFinite(deleted)&&deleted<=now&&deleted>=0;
  const size=number(item?.size);
  return{name:text(item?.name,512),from:text(item?.from,1024),deleted:known?new Date(deleted).toISOString():null,bytes:size,directory:item?.directory===true,older:known&&deleted<=cutoff,unavailable:item?.unavailable===true};
 });
 const candidates=rows.filter(x=>x.older&&!x.unavailable&&x.name).sort((a,b)=>String(a.deleted).localeCompare(String(b.deleted))||a.name.localeCompare(b.name));
 const unknownCount=rows.filter(x=>!x.deleted||x.unavailable).length,sumOldBytes=candidates.reduce((sum,x)=>sum+(x.bytes??0),0),knownOldBytes=Number.isSafeInteger(sumOldBytes)&&sumOldBytes<=totalBytes?sumOldBytes:null,unknownOldSize=candidates.filter(x=>x.bytes===null).length;
 return{supported:true,observedAt:new Date(now).toISOString(),totalBytes,totalCount,limitBytes,overLimit:totalBytes>limitBytes,scanned:rows.length,complete,changed,unknownCount,knownOldBytes,unknownOldSize,candidates,days};
}
function queryWindows(){
 const binary=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 return new Promise((resolve,reject)=>{
  const child=spawn(binary,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(SCRIPT,'utf16le').toString('base64')],{windowsHide:true,stdio:['ignore','pipe','ignore']});
  let bytes=0,parts=[],stopped=false;const timer=setTimeout(()=>{stopped=true;child.kill();},20000);
  child.stdout.on('data',chunk=>{bytes+=chunk.length;if(bytes>MAX_OUTPUT){stopped=true;child.kill();return;}parts.push(chunk);});
  child.once('error',()=>{clearTimeout(timer);reject(fail('不能启动本机回收站接口'));});child.once('close',code=>{clearTimeout(timer);if(stopped||code){reject(fail('系统回收站无法读取或超时'));return;}try{resolve(JSON.parse(Buffer.concat(parts).toString('utf8').replace(/^\uFEFF/,'')));}catch{reject(fail('系统证据返回无效'));}});
 });
}
async function reviewRecycle(options){parseOptions(options);if(process.platform==='linux')return require('./linux-trash-review').reviewLinuxTrash(options);if(process.platform==='darwin')return require('./mac-trash-review').reviewMacTrash(options);if(process.platform!=='win32')return{supported:false,reason:'当前系统没有已验收的回收站检查接口；请使用系统原生工具。'};return normalize(await queryWindows(),options);}
function openRecycle(){if(process.platform!=='win32')throw fail('当前平台不支持此入口');return new Promise((resolve,reject)=>{const binary=path.join(process.env.SystemRoot||'C:\\Windows','explorer.exe'),child=spawn(binary,['shell:RecycleBinFolder'],{windowsHide:true,stdio:'ignore',detached:true});child.once('error',()=>reject(fail('无法打开系统回收站')));child.once('spawn',()=>{child.unref();resolve(true);});});}
module.exports={normalize,parseOptions,reviewRecycle,openRecycle};
