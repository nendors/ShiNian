'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),{pathToFileURL}=require('node:url'),{execFile}=require('node:child_process'),run=require('node:util').promisify(execFile);
const fail=message=>Object.assign(Error('本机文件链接：'+message),{code:'PLATFORM_LINK_ERROR'});
function desktopLink(source){
 if(typeof source!=='string'||!path.isAbsolute(source)||path.resolve(source)!==source||/[\x00-\x1f]/.test(source))throw fail('目标须为本机明确的普通绝对路径');
 const url=pathToFileURL(source);if(url.host)throw fail('不创建网络目标链接');
 return '[Desktop Entry]\nType=Link\nName=打开拾年归档文件\nURL='+url.href+'\nIcon=folder\n';
}
async function verify(type,source,artifact){
 if(type==='macAlias'){
  if(process.platform!=='darwin')throw fail('当前平台不支持Finder替身');
  const helper=path.join(__dirname,'platform/macos/finder-alias'),st=await fs.lstat(helper);if(!st.isFile()||st.isSymbolicLink())throw fail('Finder原生辅助程序不安全');
  await run(helper,['verify',source,artifact],{timeout:15000});return {platform:'darwin',format:'finder-alias',nativeVerified:true};
 }
 if(type!=='linuxLink'||process.platform!=='linux')throw fail('当前平台不支持本地桌面链接');
 const st=await fs.lstat(artifact);if(!st.isFile()||st.isSymbolicLink()||st.size>65536)throw fail('链接类型或大小不符');
 if(await fs.readFile(artifact,'utf8')!==desktopLink(source))throw fail('桌面链接URL与实际目标不一致');
 const target=await fs.lstat(source);if(!target.isFile()&&!target.isDirectory()||target.isSymbolicLink())throw fail('实际目标已变化或不可读取');
 return {platform:'linux',format:'xdg-file-link',targetVerified:true,applicationOpened:'unverified'};
}
async function create(type,source,artifact){
 const target=await fs.lstat(source);if(target.isSymbolicLink()||(!target.isFile()&&!target.isDirectory()))throw fail('目标不是普通文件或目录');
 if(type==='macAlias'){
  if(process.platform!=='darwin')throw fail('当前平台不支持Finder替身');
  const helper=path.join(__dirname,'platform/macos/finder-alias'),st=await fs.lstat(helper);if(!st.isFile()||st.isSymbolicLink())throw fail('Finder原生辅助程序不安全');
  await run(helper,['create',source,artifact],{timeout:15000});return verify(type,source,artifact);
 }
 if(type!=='linuxLink'||process.platform!=='linux')throw fail('当前平台不支持本地桌面链接');
 const handle=await fs.open(artifact,'wx',0o600);try{await handle.writeFile(desktopLink(source),'utf8');await handle.sync();}finally{await handle.close();}
 return verify(type,source,artifact);
}
module.exports={create,verify,desktopLink};
