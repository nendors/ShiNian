'use strict';
// Actual OS write-bit action, never releases another process's lock, changes
// ACLs, traverses symlinks, edits directory properties, or elevates rights.
const path=require('node:path'),native=require('node:fs/promises'),{constants}=require('node:fs'),{spawn}=require('node:child_process');
const {lstatExact,handleStatExact}=require('./exact-stat'),{sameContentRevision,sameRevision,hasExactIdentity}=require('./safe-install');
const {fingerprint}=require('./undo'),{checkedParent,recheck}=require('./verified-copy');
const fail=(message,code='NATIVE_ATTRIBUTE_FAILED')=>Object.assign(Error('只读属性：'+message),{code});
const readonly=st=>(st.mode&0o222)===0;
function intentOf(st,hash,desired){if(!st.isFile()||st.isSymbolicLink()||!hasExactIdentity(st)||typeof desired!=='boolean'||!/^[a-f0-9]{64}$/i.test(hash))throw fail('输入不是可核验普通文件');return{kind:'file',devExact:st.devExact,inoExact:st.inoExact,sizeExact:st.sizeExact,mtimeNsExact:st.mtimeNsExact,ctimeNsExact:st.ctimeNsExact,mode:st.mode,fingerprint:hash,desired};}
const WIN_SCRIPT=String.raw`
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System;
using System.Globalization;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class HazelReadOnlyNative {
 [StructLayout(LayoutKind.Sequential)] struct NativeTime {public uint lo,hi;}
 [StructLayout(LayoutKind.Sequential)] struct Info {
  public uint attrs; public NativeTime created,accessed,written;
  public uint volume,sizeHi,sizeLo,links,indexHi,indexLo;
 }
 [StructLayout(LayoutKind.Sequential)] struct Basic {public long created,accessed,written,changed;public uint attrs;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFile(string file,uint desired,uint share,IntPtr sa,uint disposition,uint flags,IntPtr template);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetFileInformationByHandle(SafeFileHandle h,out Info info);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetFileInformationByHandle(SafeFileHandle h,int kind,ref Basic b,uint size);
 static ulong Combine(uint hi,uint lo){return ((ulong)hi<<32)|lo;}
 static Info Read(SafeFileHandle h){Info i;if(!GetFileInformationByHandle(h,out i))throw new InvalidOperationException("stat");return i;}
 static string S(ulong number){return number.ToString(CultureInfo.InvariantCulture);}
 public static string Set(string file,string dev,string ino,string size,string mtime,bool before,bool desired){
  // Open the exact file itself; share read only so concurrent writers and
  // delete/rename handles cannot race the native update while we own it.
  using(var h=CreateFile(file,0x80|0x100,1,IntPtr.Zero,3,0x00200000,IntPtr.Zero)){
   if(h.IsInvalid)throw new InvalidOperationException("open");
   Info i=Read(h);
   decimal ns=((decimal)Combine(i.written.hi,i.written.lo)-116444736000000000m)*100m;
   if(S(i.volume)!=dev||S(Combine(i.indexHi,i.indexLo))!=ino||S(Combine(i.sizeHi,i.sizeLo))!=size||ns.ToString(CultureInfo.InvariantCulture)!=mtime||i.links!=1||(i.attrs&(0x10|0x400|0x1000|0x40000|0x400000))!=0||((i.attrs&1)!=0)!=before)throw new InvalidOperationException("identity");
   uint requested=desired?(i.attrs&~0x80u)|1u:i.attrs&~1u;
   if(requested==0)requested=0x80;
   if(requested!=i.attrs){Basic b=new Basic();b.attrs=requested;if(!SetFileInformationByHandle(h,0,ref b,(uint)Marshal.SizeOf(typeof(Basic))))throw new InvalidOperationException("write");}
   Info after=Read(h);
   if(after.attrs!=requested||after.volume!=i.volume||after.indexHi!=i.indexHi||after.indexLo!=i.indexLo||after.links!=1||after.sizeHi!=i.sizeHi||after.sizeLo!=i.sizeLo||after.written.hi!=i.written.hi||after.written.lo!=i.written.lo)throw new InvalidOperationException("verify");
   return S(i.attrs)+"|"+S(after.attrs);
  }
 }
}
'@
try {
 $raw=[Console]::ReadLine()
 $j=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($raw))|ConvertFrom-Json
 [Console]::WriteLine([HazelReadOnlyNative]::Set([string]$j.file,[string]$j.dev,[string]$j.ino,[string]$j.size,[string]$j.mtime,[bool]$j.before,[bool]$j.desired))
} catch { [Console]::WriteLine('ERR');exit 1 }
`;
function windowsSet(file,st,desired){
 const binary=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 return new Promise((resolve,reject)=>{
  let child;try{child=spawn(binary,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(WIN_SCRIPT,'utf16le').toString('base64')],{windowsHide:true,stdio:['pipe','pipe','ignore']});}catch{reject(fail('无法启动系统属性接口'));return;}
  let out='',timed=false;const timer=setTimeout(()=>{timed=true;child.kill();},20000);
  child.stdout.on('data',x=>{out+=x.toString('utf8');if(out.length>1024){timed=true;child.kill();}});
  child.once('error',()=>{clearTimeout(timer);reject(fail('无法启动系统属性接口'));});child.stdin.on('error',()=>{});
  child.once('close',code=>{clearTimeout(timer);const m=/^(\d+)\|(\d+)$/.exec(out.trim());if(timed||code||!m){reject(fail('系统属性变化未核实，可能被占用、身份改变或权限不足；不重试'));return;}resolve({attributesBefore:Number(m[1]),attributesAfter:Number(m[2])});});
  child.stdin.end(Buffer.from(JSON.stringify({file,dev:st.devExact,ino:st.inoExact,size:st.sizeExact,mtime:st.mtimeNsExact,before:readonly(st),desired}),'utf8').toString('base64')+'\n');
 });
}
async function applyNativeReadonly(file,intent,{restoreMode=null,requireExactRevision=false}={}){
 const parents=await checkedParent(file),expected=await lstatExact(file);
 if(!expected.isFile()||expected.isSymbolicLink()||expected.nlink!==1||!hasExactIdentity(expected)||!(requireExactRevision?sameRevision(intent,expected):sameContentRevision(intent,expected))||expected.mode!==intent.mode||typeof intent.desired!=='boolean'||await fingerprint(file)!==intent.fingerprint||!sameRevision(expected,await lstatExact(file)))throw fail('来源已改变、存在额外硬链接或属性不匹配，不写入');
 await recheck(parents);if(expected.mode&0o7000)throw fail('不处理带特殊权限位的文件');
 let nativeEvidence;
 if(process.platform==='win32'){if(readonly(expected)!==intent.desired)nativeEvidence=await windowsSet(file,expected,intent.desired);else nativeEvidence={unchanged:true};}
 else{
  if(typeof process.getuid!=='function'||expected.uid!==process.getuid())throw fail('只允许本机当前所有者修改普通文件写入位');
  const handle=await native.open(file,constants.O_RDONLY|(constants.O_NOFOLLOW||0));try{
   const before=await handleStatExact(handle);if(!sameRevision(expected,before)||before.nlink!==1||!sameRevision(before,await lstatExact(file)))throw fail('打开文件后身份改变');
   const normal=intent.desired?(before.mode&0o777)&~0o222:(before.mode&0o777)|0o200;
   if(restoreMode!==null&&(!Number.isInteger(restoreMode)||restoreMode<0||restoreMode>0o777||((restoreMode&~0o222)!==((before.mode&0o777)&~0o222))||((restoreMode&0o222)===0)!==intent.desired))throw fail('旧写入位无法安全恢复');
   const wanted=restoreMode===null?normal:restoreMode;
   if((before.mode&0o777)!==wanted)await handle.chmod(wanted);
   const actual=await handleStatExact(handle);if(!sameContentRevision(before,actual)||actual.nlink!==1||(actual.mode&0o777)!==wanted)throw fail('文件句柄属性变化未核实');
   nativeEvidence={modeBefore:before.mode&0o777,modeAfter:actual.mode&0o777};
  }finally{await handle.close();}
 }
 const after=await lstatExact(file);
 if(!sameContentRevision(expected,after)||after.nlink!==1||readonly(after)!==intent.desired||await fingerprint(file)!==intent.fingerprint||!sameRevision(after,await lstatExact(file)))throw fail('属性写入后内容或身份发生变化，保留实际文件与登记，不自动回滚');
 await recheck(parents);return{before:readonly(expected),after:readonly(after),platform:process.platform,...nativeEvidence,contentVerified:true,postProof:intentOf(after,intent.fingerprint,readonly(after))};
}
module.exports={intentOf,applyNativeReadonly};
