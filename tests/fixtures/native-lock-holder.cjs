'use strict';
// Test only: independently opens a selected synthetic fixture and waits for
// stdin EOF. Never ships a file-locking utility in the product.
const fs=require('node:fs/promises'),path=require('node:path'),{spawn,execFileSync}=require('node:child_process');
const c="#include <sys/file.h>\n#include <fcntl.h>\n#include <unistd.h>\n#include <stdio.h>\nint main(int argc,char **argv){if(argc!=2)return 1;int f=open(argv[1],O_RDONLY);if(f<0||flock(f,LOCK_EX|LOCK_NB)!=0)return 2;puts(\"READY\");fflush(stdout);(void)getchar();close(f);return 0;}\n";
const ps="$ErrorActionPreference='Stop';$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine()));$f=[IO.File]::Open($p,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read);try{[Console]::WriteLine('READY');[void][Console]::ReadLine()}finally{$f.Dispose()}";
async function hold(file,buildRoot){
 let child;
 if(process.platform==='win32'){
  const cmd=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  child=spawn(cmd,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(ps,'utf16le').toString('base64')],{windowsHide:true,stdio:['pipe','pipe','ignore']});
 }else{
  await fs.mkdir(buildRoot,{recursive:true});const input=path.join(buildRoot,'holder.c'),binary=path.join(buildRoot,'holder');await fs.writeFile(input,c,{flag:'wx'});
  if(process.platform==='darwin')execFileSync('/usr/bin/xcrun',['clang','-Wall','-Wextra','-Werror',input,'-o',binary]);else execFileSync('/usr/bin/cc',['-Wall','-Wextra','-Werror',input,'-o',binary]);
  child=spawn(binary,[file],{stdio:['pipe','pipe','ignore']});
 }
 let output='';const closed=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',code=>resolve(code));});closed.catch(()=>{});
 try{
  await new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>{child.kill();reject(Error('independent native holder readiness timeout'));},10000);
   child.once('error',e=>{clearTimeout(timer);reject(e);});
   child.once('close',()=>{clearTimeout(timer);reject(Error('native holder closed before readiness'));});
   child.stdout.on('data',b=>{output+=b.toString();if(output.includes('READY')){clearTimeout(timer);resolve();}});
   if(process.platform==='win32')child.stdin.write(Buffer.from(file,'utf8').toString('base64')+'\n');
  });
 }catch(e){child.kill();await closed.catch(()=>{});throw e;}
 let released=false;return async()=>{if(released)return;released=true;child.stdin.end('\n');const code=await closed;if(code!==0)throw Error('native holder exit '+code);};
}
module.exports={hold};
