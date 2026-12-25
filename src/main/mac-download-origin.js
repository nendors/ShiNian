'use strict';
// macOS stores a browser/application-supplied provenance hint in a local
// binary plist xattr. No URL is opened; only a boolean leaves this module.
const {spawnSync}=require('node:child_process');
const {lstatExact}=require('./exact-stat'),{sameRevision}=require('./safe-install');
const {checkedParent,recheck}=require('./verified-copy'),attrs=require('./posix-xattrs');
const {normalizeHost,matchesHost,validPathRule,matchesPath}=require('./download-origin');
const MAX=16384,ATTR=Buffer.from('com.apple.metadata:kMDItemWhereFroms').toString('hex');
const fail=message=>Object.assign(Error('macOS 下载来源：'+message),{code:'RULE_METADATA_UNAVAILABLE'});
function validRule(value,withPath=false){
 if(!value||!normalizeHost(value.host)||typeof value.includeSubdomains!=='boolean')return false;
 return !withPath||validPathRule({...value,field:'hosturl'});
}
function matchList(list,value,withPath=false){
 if(!validRule(value,withPath)||!Array.isArray(list)||!list.length||list.length>32)throw fail('本机来源记录缺失或格式未知');
 let matched=false;
 for(const entry of list){
  if(typeof entry!=='string'||entry.length>4096||/[\x00-\x20\x7f]/.test(entry))throw fail('本机来源记录无法可靠判定');
  let u;try{u=new URL(entry);}catch{throw fail('本机来源记录无法可靠判定');}
  const host=normalizeHost(u.hostname);
  if(!['http:','https:'].includes(u.protocol)||u.username||u.password||!host)throw fail('本机来源记录无法可靠判定');
  const match=withPath?matchesPath({host,scheme:u.protocol.slice(0,-1),pathname:u.pathname},{...value,field:'hosturl'}):matchesHost(host,value);
  matched ||= match;
 }
 return matched;
}
function decodeBinary(bytes){
 if(!Buffer.isBuffer(bytes)||bytes.length<8||bytes.length>MAX||bytes.subarray(0,8).toString('ascii')!=='bplist00')throw fail('仅支持有界二进制来源清单');
 const r=spawnSync('/usr/bin/plutil',['-convert','json','-o','-','-'],{input:bytes,timeout:3000,maxBuffer:65536,encoding:'utf8'});
 if(r.error||r.status!==0)throw fail('本机属性清单无法解码');
 try{return JSON.parse(r.stdout);}catch{throw fail('本机属性清单无法解码');}
}
async function matchMacOrigin(file,value,withPath=false){
 if(process.platform!=='darwin')throw fail('当前平台不支持该本机属性');
 if(!validRule(value,withPath))throw fail('来源条件无效');
 const parents=await checkedParent(file),before=await lstatExact(file);
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1)throw fail('仅普通、无多重链接的本机文件');
 let raw;try{raw=attrs.get(file,ATTR);}catch{throw fail('无可读取的来源属性');}
 const matched=matchList(decodeBinary(raw),value,withPath);
 await recheck(parents);
 let again;try{again=attrs.get(file,ATTR);}catch{throw fail('来源属性在核验时变化');}
 if(!sameRevision(before,await lstatExact(file))||!raw.equals(again))throw fail('来源或文件在核验时变化');
 await recheck(parents);if(!sameRevision(before,await lstatExact(file)))throw fail('来源文件变化');
 return {matched};
}
module.exports={validRule,matchList,decodeBinary,matchMacOrigin,ATTR};
