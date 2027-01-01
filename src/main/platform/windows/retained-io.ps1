$ErrorActionPreference = 'Stop'
$source = @'
using System;
using System.IO;
using System.Text;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Collections.Generic;
using Microsoft.Win32.SafeHandles;
public static class ShiNianRetainedIO {
const uint AttrDirectory=0x10, AttrReparse=0x400, AttrOffline=0x1000, AttrRecallOpen=0x40000, AttrRecallData=0x400000;
const uint ReadAttributes=0x80, WriteAttributes=0x100, Traverse=0x20, DeleteAccess=0x10000, Write=0x40000000, ShareRead=1, ShareWrite=2, ShareDelete=4;
const uint OpenExisting=3, CreateNew=1, BackupSemantics=0x02000000, OpenReparse=0x00200000, WriteThrough=0x80000000;
[StructLayout(LayoutKind.Sequential)] struct FileTime { public uint Low, High; }
[StructLayout(LayoutKind.Sequential)] struct Info { public uint Attributes; public FileTime Creation, Access, Write; public uint Volume, SizeHigh, SizeLow, Links, IdHigh, IdLow; }
[StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct RenameInfo { public uint Flags; public IntPtr RootDirectory; public uint FileNameLength; public char FirstChar; }
[DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true,ExactSpelling=true)]
static extern SafeFileHandle CreateFileW(string path,uint access,uint share,IntPtr security,uint disposition,uint flags,IntPtr template);
[DllImport("kernel32.dll",SetLastError=true)] [return:MarshalAs(UnmanagedType.Bool)]
static extern bool GetFileInformationByHandle(SafeFileHandle handle,out Info info);
[StructLayout(LayoutKind.Sequential)] struct IoStatusBlock { public IntPtr Status; public UIntPtr Information; }
[DllImport("ntdll.dll")] static extern int NtSetInformationFile(SafeFileHandle handle,out IoStatusBlock status,IntPtr buffer,uint bytes,int infoClass);
[DllImport("ntdll.dll")] static extern uint RtlNtStatusToDosError(int status);
[DllImport("kernel32.dll",SetLastError=true)] [return:MarshalAs(UnmanagedType.Bool)]
static extern bool SetFileTime(SafeFileHandle h,ref FileTime creation,IntPtr access,IntPtr write);
[DllImport("kernel32.dll",SetLastError=true)] [return:MarshalAs(UnmanagedType.Bool)]
static extern bool WriteFile(SafeFileHandle handle,byte[] bytes,uint count,out uint written,IntPtr overlapped);
[DllImport("kernel32.dll",SetLastError=true)] [return:MarshalAs(UnmanagedType.Bool)]
static extern bool FlushFileBuffers(SafeFileHandle handle);
[DllImport("kernel32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]
static extern uint GetDriveTypeW(string root);
static ulong Pair(uint high,uint low){return ((ulong)high<<32)|low;}
static ulong Time(FileTime time){return Pair(time.High,time.Low);}
static bool ParseBits(string value,out ulong bits){
long signed;
if(long.TryParse(value,NumberStyles.Integer,CultureInfo.InvariantCulture,out signed)){bits=unchecked((ulong)signed);return true;}
return ulong.TryParse(value,NumberStyles.Integer,CultureInfo.InvariantCulture,out bits);
}
static bool Eq(string a,string b){return String.Equals(a,b,StringComparison.OrdinalIgnoreCase);}
static string Prefix(string p){return @"\\?\"+p;}
static bool Local(string p){
if(String.IsNullOrEmpty(p)||p.Length<3||!Char.IsLetter(p[0])||p[1]!=':'||p[2]!='\\'||p.IndexOf(':',2)>=0)return false;
string root=p.Substring(0,3);
uint drive=GetDriveTypeW(root);
return (drive==2||drive==3)&&new DriveInfo(root).DriveFormat.Equals("NTFS",StringComparison.OrdinalIgnoreCase);
}
static bool Leaf(string value){
return !String.IsNullOrEmpty(value)&&value!="."&&value!=".."&&!value.EndsWith(".")&&!value.EndsWith(" ")&&value.IndexOfAny(new char[]{'\\','/','\0',':','<','>','"','|','?','*'})<0;
}
static bool Safe(Info i,bool directory){
return (i.Attributes&(AttrReparse|AttrOffline|AttrRecallOpen|AttrRecallData))==0&&((i.Attributes&AttrDirectory)!=0)==directory;
}
static bool Match(Info i,string dev,string ino,string birth){
ulong d,n,b;
return ParseBits(dev,out d)&&ParseBits(ino,out n)&&ParseBits(birth,out b)&&n!=0&&i.Volume==(uint)d&&Pair(i.IdHigh,i.IdLow)==n&&Time(i.Creation)==b;
}
static SafeFileHandle BoundDirectory(string p,string dev,string ino,string birth,uint access,uint share,bool directory=true){
if(!Local(p))throw new IOException("unsupported local volume");
SafeFileHandle h=CreateFileW(Prefix(p),access,share,IntPtr.Zero,OpenExisting,BackupSemantics|OpenReparse|WriteThrough,IntPtr.Zero);
if(h.IsInvalid){int error=Marshal.GetLastWin32Error();h.Dispose();throw new System.ComponentModel.Win32Exception(error);}
Info info;
if(!GetFileInformationByHandle(h,out info)||!Safe(info,directory)||(!directory&&info.Links!=1)||!Match(info,dev,ino,birth)){h.Dispose();throw new IOException("identity changed");}
return h;
}
static SafeFileHandle Chain(string file,string[] entries,List<SafeFileHandle> held){
if(!Local(file)||entries==null||entries.Length<4||entries.Length%4!=0)throw new IOException("invalid chain");
string parent=Path.GetDirectoryName(file),basePath=Path.GetPathRoot(file),current=basePath;
if(!Leaf(Path.GetFileName(file))||!Eq(entries[0],current))throw new IOException("invalid root");
SafeFileHandle last=null;
for(int n=0;n<entries.Length;n+=4){
if(n>0){string leaf=Path.GetFileName(entries[n]);if(!Leaf(leaf))throw new IOException("invalid component");current=Path.Combine(current,leaf);}
if(!Eq(entries[n],current))throw new IOException("chain mismatch");
last=BoundDirectory(current,entries[n+1],entries[n+2],entries[n+3],ReadAttributes|Traverse,ShareRead|ShareWrite);
held.Add(last);
}
if(!Eq(parent,current))throw new IOException("parent mismatch");
return last;
}
static void CloseAll(List<SafeFileHandle> handles){for(int i=handles.Count-1;i>=0;i--)handles[i].Dispose();}
public static string Stage="request";
static int Err(Exception error){
System.ComponentModel.Win32Exception native=error as System.ComponentModel.Win32Exception;
return native!=null?native.NativeErrorCode:13;
}
static int Rename(SafeFileHandle original,SafeFileHandle parent,string leaf){
if(!Leaf(leaf))return 87;
byte[] bytes=Encoding.Unicode.GetBytes(leaf);
int rootOffset=(int)Marshal.OffsetOf(typeof(RenameInfo),"RootDirectory");
int lengthOffset=(int)Marshal.OffsetOf(typeof(RenameInfo),"FileNameLength");
int nameOffset=(int)Marshal.OffsetOf(typeof(RenameInfo),"FirstChar");
int count=Math.Max(Marshal.SizeOf(typeof(RenameInfo))+bytes.Length,nameOffset+bytes.Length+2);
IntPtr buf=Marshal.AllocHGlobal(count);
try{
for(int i=0;i<count;i++)Marshal.WriteByte(buf,i,0);
Marshal.WriteIntPtr(buf,rootOffset,parent.DangerousGetHandle());
Marshal.WriteInt32(buf,lengthOffset,bytes.Length);
Marshal.Copy(bytes,0,IntPtr.Add(buf,nameOffset),bytes.Length);
IoStatusBlock io;int status=NtSetInformationFile(original,out io,buf,(uint)count,10);return status==0?0:(int)RtlNtStatusToDosError(status);
}finally{Marshal.FreeHGlobal(buf);}
}
public static int Move(string source,string target,string[] fromChain,string[] toChain,string dev,string ino,string birth,bool preview,bool directory,string size,string modified){
List<SafeFileHandle> held=new List<SafeFileHandle>();
try{
if(!Local(source)||!Local(target)||Eq(source,target)||!Eq(Path.GetPathRoot(source),Path.GetPathRoot(target)))return 17;
Stage="chain";SafeFileHandle from=Chain(source,fromChain,held),to=Chain(target,toChain,held);
Info a,b; if(!GetFileInformationByHandle(from,out a)||!GetFileInformationByHandle(to,out b)||a.Volume!=b.Volume)return 17;
Stage="source";using(SafeFileHandle original=BoundDirectory(source,dev,ino,birth,ReadAttributes|DeleteAccess|(directory?0:WriteAttributes),ShareRead,directory)){
Info initial;if(!GetFileInformationByHandle(original,out initial)||initial.Volume!=a.Volume)return 13;
ulong bytes=0,mtime=0;if(!directory&&(!ParseBits(size,out bytes)||!ParseBits(modified,out mtime)||Pair(initial.SizeHigh,initial.SizeLow)!=bytes||Time(initial.Write)!=mtime))return 13;
if(preview)return 0;
Stage="rename";int code=Rename(original,to,Path.GetFileName(target));if(code!=0)return code;
Stage="verify";Info heldInfo;if(!GetFileInformationByHandle(original,out heldInfo))return Marshal.GetLastWin32Error();
if(!directory&&Time(heldInfo.Creation)!=Time(initial.Creation)){if(!SetFileTime(original,ref initial.Creation,IntPtr.Zero,IntPtr.Zero))return Marshal.GetLastWin32Error();}
using(SafeFileHandle published=BoundDirectory(target,dev,ino,birth,ReadAttributes,ShareRead|ShareWrite|ShareDelete,directory)){
Info current,retained;
if(!GetFileInformationByHandle(original,out retained)||!GetFileInformationByHandle(published,out current)||!Match(retained,dev,ino,birth)||!Match(current,dev,ino,birth)||!Safe(retained,directory)||(!directory&&(retained.Links!=1||Pair(retained.SizeHigh,retained.SizeLow)!=bytes||Time(retained.Write)!=mtime||Pair(current.SizeHigh,current.SizeLow)!=bytes||Time(current.Write)!=mtime)))return 13;
}
}
return 0;
}catch(Exception e){return Err(e);}finally{CloseAll(held);}
}
public static int Verify(string file,string[] chain,string dev,string ino,string birth){
List<SafeFileHandle> held=new List<SafeFileHandle>();
try{Chain(file,chain,held);using(SafeFileHandle h=BoundDirectory(file,dev,ino,birth,ReadAttributes,ShareRead|ShareWrite)){}return 0;}
catch(Exception e){return Err(e);}finally{CloseAll(held);}
}
public static int Marker(string file,string[] chain,byte[] bytes){
List<SafeFileHandle> held=new List<SafeFileHandle>();
try{
if(bytes==null||bytes.Length==0||bytes.Length>2097152)return 87;
Chain(file,chain,held);
using(SafeFileHandle h=CreateFileW(Prefix(file),Write|ReadAttributes,ShareRead,IntPtr.Zero,CreateNew,OpenReparse|WriteThrough,IntPtr.Zero)){
if(h.IsInvalid)return Marshal.GetLastWin32Error();
uint written;
if(!WriteFile(h,bytes,(uint)bytes.Length,out written,IntPtr.Zero)||written!=bytes.Length)return 29;
if(!FlushFileBuffers(h))return Marshal.GetLastWin32Error();
Info info;
if(!GetFileInformationByHandle(h,out info)||!Safe(info,false)||info.Links!=1||Pair(info.SizeHigh,info.SizeLow)!=(ulong)bytes.Length)return 13;
}
return 0;
}catch(Exception e){return Err(e);}finally{CloseAll(held);}
}
}
'@
function Flat($chain) {
$values = [System.Collections.Generic.List[string]]::new()
foreach ($e in $chain) {
$values.Add([string]$e.dir); $values.Add([string]$e.dev); $values.Add([string]$e.ino); $values.Add([string]$e.birth)
}
return ,$values.ToArray()
}
try {
$line = [Console]::ReadLine()
if ([string]::IsNullOrEmpty($line)) { throw 'empty request' }
$j = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line)) | ConvertFrom-Json
Add-Type -TypeDefinition $source
if ($j.type -eq 'move' -or $j.type -eq 'preview') {
$code = [ShiNianRetainedIO]::Move([string]$j.source,[string]$j.target,(Flat $j.sourceChain),(Flat $j.targetChain),[string]$j.object.dev,[string]$j.object.ino,[string]$j.object.birth,($j.type -eq 'preview'),($j.object.kind -ne 'file'),[string]$j.object.size,[string]$j.object.modified)
} elseif ($j.type -eq 'marker') {
$code = [ShiNianRetainedIO]::Marker([string]$j.file,(Flat $j.chain),[Convert]::FromBase64String([string]$j.body))
} elseif ($j.type -eq 'verify') {
$code = [ShiNianRetainedIO]::Verify([string]$j.file,(Flat $j.chain),[string]$j.object.dev,[string]$j.object.ino,[string]$j.object.birth)
} else { $code = 87 }
if ($code -eq 0) { [Console]::WriteLine('OK'); exit 0 }
[Console]::WriteLine("ERR $code $([ShiNianRetainedIO]::Stage)"); exit 1
} catch { [Console]::WriteLine('ERR 13'); exit 1 }
