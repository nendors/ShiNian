'use strict';
// Explicit read-only probes, not a universal "file is unused" test.
// No application inventory, file content, permission changes or unlock.
const path=require('node:path'),{spawn}=require('node:child_process');
const {lstatExact}=require('./exact-stat'),{hasExactIdentity,sameRevision}=require('./safe-install'),{checkedParent,recheck}=require('./verified-copy');
const fail=message=>Object.assign(Error('文件锁证据：'+message+'，不推测状态'),{code:'RULE_METADATA_UNAVAILABLE'});
const platforms={windowsShare:['win32'],posixFlock:['linux','darwin'],macImmutable:['darwin']};
function validRule(value){return !!value&&Object.hasOwn(platforms,value.provider)&&typeof value.blocked==='boolean';}
const WINDOWS=String.raw`
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Globalization;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class ShiNianShareProbe {
 [StructLayout(LayoutKind.Sequential)] struct NativeTime {public uint lo,hi;}
 [StructLayout(LayoutKind.Sequential)] struct Info {public uint attrs;public NativeTime created,accessed,written;public uint volume,sizeHi,sizeLo,links,indexHi,indexLo;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFile(string file,uint access,uint share,IntPtr sa,uint disposition,uint flags,IntPtr template);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint GetFileAttributes(string p);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern uint GetDriveType(string p);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle h,out Info i);
 static ulong Combine(uint hi,uint lo){return ((ulong)hi<<32)|lo;}
 static string S(ulong n){return n.ToString(CultureInfo.InvariantCulture);}
 static bool Normal(uint attrs){return attrs!=0xffffffffu&&(attrs&(0x10|0x400|0x1000|0x40000|0x400000))==0;}
 public static string Probe(string file,string dev,string ino,string size,string mtime){
  uint drive=GetDriveType(Path.GetPathRoot(file));if((drive!=2&&drive!=3)||!Normal(GetFileAttributes(file)))return "UNKNOWN";
  // OPEN_EXISTING, GENERIC_READ, no sharing, OPEN_REPARSE_POINT.
  // Never call ReadFile; only briefly holds a handle and owns no write access.
  using(var h=CreateFile(file,0x80000000,0,IntPtr.Zero,3,0x00200000,IntPtr.Zero)){
   if(h.IsInvalid){int error=Marshal.GetLastWin32Error();return error==32?"1":"UNKNOWN";}
   Info i;if(!GetFileInformationByHandle(h,out i)||!Normal(i.attrs))return "UNKNOWN";
   decimal ns=((decimal)Combine(i.written.hi,i.written.lo)-116444736000000000m)*100m;
   if(S(i.volume)!=dev||S(Combine(i.indexHi,i.indexLo))!=ino||S(Combine(i.sizeHi,i.sizeLo))!=size||ns.ToString(CultureInfo.InvariantCulture)!=mtime)return "UNKNOWN";
   return "0";
  }
 }
}
'@
try {
 $j=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine()))|ConvertFrom-Json
 [Console]::WriteLine([ShiNianShareProbe]::Probe([string]$j.file,[string]$j.dev,[string]$j.ino,[string]$j.size,[string]$j.mtime))
} catch { [Console]::WriteLine('UNKNOWN');exit 1 }
`;
function execute(command,args,input){
 return new Promise((resolve,reject)=>{
  let child;try{child=spawn(command,args,{windowsHide:true,stdio:['pipe','pipe','ignore']});}catch(e){reject(fail('本机探测进程无法启动'));return;}
  let output='',timed=false,settled=false;
  const done=(err,value)=>{if(settled)return;settled=true;clearTimeout(timer);err?reject(err):resolve(value);};
  const timer=setTimeout(()=>{timed=true;try{child.kill();}catch{}},12000);
  child.stdout.on('data',chunk=>{if(output.length+chunk.length>64){timed=true;child.kill();return;}output+=chunk.toString('ascii');});
  child.once('error',()=>done(fail('本机探测无法运行')));
  child.stdin.on('error',()=>{timed=true;try{child.kill();}catch{}});
  child.once('close',code=>{const answer=output.trim();if(timed||code!==0||!['0','1'].includes(answer))done(fail('系统未提供明确结果（权限、占位、非本机卷或异常）'));else done(null,answer==='1');});
  child.stdin.end(input);
 });
}
async function probe(file,provider,expected){
 if(!Object.hasOwn(platforms,provider)||!platforms[provider].includes(process.platform))throw fail('此探测不适用于本设备');
 if(typeof file!=='string'||!path.isAbsolute(file)||path.resolve(file)!==file||/[\x00-\x1f]/.test(file)||process.platform==='win32'&&(!/^[A-Za-z]:\\/.test(file)||/[<>:"/|?*]/.test(file.slice(3))))throw fail('只支持明确的本机普通文件路径');
 const roots=require('./cloud-files').syncRoots(),protection=require('./sync-protection');
 if(protection.intersectsProtected(file,roots)||protection.hasSyncPrivatePath(file)||require('./temporary-files').hasRecoveryPath(file))throw fail('同步保护或内部目录');
 const parents=await checkedParent(file),before=await lstatExact(file);
 if(!before.isFile()||before.isSymbolicLink()||!hasExactIdentity(expected)||!['sizeExact','mtimeNsExact','ctimeNsExact'].every(k=>typeof expected[k]==='string')||!sameRevision(expected,before))throw fail('原始身份或修订改变');
 await recheck(parents);
 let blocked;
 if(provider==='windowsShare'){
  const binary=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe'),args=['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(WINDOWS,'utf16le').toString('base64')];
  blocked=await execute(binary,args,Buffer.from(JSON.stringify({file,dev:before.devExact,ino:before.inoExact,size:before.sizeExact,mtime:before.mtimeNsExact}),'utf8').toString('base64')+'\n');
 }else{
  const binary=path.join(__dirname,'platform','posix','xattr-helper');
  blocked=await execute(binary,[provider==='macImmutable'?'immutable':'lock-probe',file,before.devExact,before.inoExact,before.sizeExact,before.mtimeNsExact,before.ctimeNsExact]);
 }
 await recheck(parents);if(!sameRevision(before,await lstatExact(file)))throw fail('探测期间实际文件改变');
 return {blocked,provider};
}
module.exports={validRule,probe};
