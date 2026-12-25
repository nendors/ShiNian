'use strict';
// Windows provenance is a local filesystem hint, not verified network evidence.
// Never fetch a URL, expose tokens, or confuse absent ADS with a negative match.
const {fs,lstatExact,handleStatExact}=require('./exact-stat'),{sameRevision}=require('./safe-install');
const fail=message=>Object.assign(Error(message),{code:'RULE_METADATA_UNAVAILABLE'});
function normalizeHost(value){
 if(typeof value!=='string'||value.length>253||!/^[a-z0-9]+(?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9]+(?:[a-z0-9-]*[a-z0-9])?)+$/i.test(value))return null;
 const host=value.toLowerCase();return host.split('.').every(v=>v.length<=63)?host:null;
}
function parseZone(text,pathMode=false){
 if(typeof text!=='string'||text.length>16384||text.includes('\0'))throw fail('下载来源元数据格式未知');
 const result={},seen=new Set();let zone=false;
 for(const raw of text.replace(/^\uFEFF/,'').split(/\r?\n/)){
  const line=raw.trim();if(!line)continue;if(line.startsWith('[')){zone=line.toLowerCase()==='[zonetransfer]';continue;}
  if(!zone)continue;const match=/^(HostUrl|ReferrerUrl)=(.*)$/i.exec(line);if(!match)continue;
  const key=match[1].toLowerCase();if(seen.has(key))throw fail('下载来源元数据有重复字段，不能可靠判定');seen.add(key);
  try{const u=new URL(match[2]);if(!['https:','http:'].includes(u.protocol)||u.username||u.password)continue;const host=normalizeHost(u.hostname);if(host)result[key]=pathMode?{host,scheme:u.protocol.slice(0,-1),pathname:u.pathname}:host;}catch{}
 }
 return result;
}
function matchesHost(actual,value){const expected=normalizeHost(value?.host);return !!expected&&(actual===expected||(value.includeSubdomains===true&&actual.endsWith('.'+expected)));}
function validPathRule(value){
 if(!value||!['hosturl','referrerurl'].includes(value.field)||!normalizeHost(value.host)||typeof value.includeSubdomains!=='boolean'||!['any','http','https'].includes(value.scheme)||!['exact','segmentPrefix'].includes(value.match))return false;
 const p=value.pathname;if(typeof p!=='string'||p.length>512||!p.startsWith('/')||p.startsWith('//')||/[\\?#\x00-\x20\x7f]/.test(p)||/%(?![0-9a-f]{2})/i.test(p))return false;
 try{return new URL('https://path.invalid'+p).pathname===p;}catch{return false;}
}
function matchesPath(actual,value){
 if(!validPathRule(value)||!actual||!matchesHost(actual.host,value)||value.scheme!=='any'&&actual.scheme!==value.scheme)return false;
 const prefix=value.pathname,path=actual.pathname;
 return value.match==='exact'?path===prefix:path===prefix||path.startsWith(prefix.endsWith('/')?prefix:prefix+'/');
}
function matchZonePath(text,value){
 if(!validPathRule(value))throw fail('下载来源路径条件格式无效');
 const actual=parseZone(text,true)[value.field];if(!actual)throw fail('指定下载来源路径未被可靠记录');
 return matchesPath(actual,value);
}
async function downloadOrigin(file,pathRule=null){
 if(process.platform!=='win32')throw fail('当前系统无已验证的下载来源适配；不将文件名或访问时间冒充来源');
 const before=await lstatExact(file);if(before.isSymbolicLink()||!before.isFile())throw fail('只读取实际普通文件的来源元数据');
 let handle;try{handle=await fs.open(file+':Zone.Identifier','r');}catch{throw fail('无可读取的Windows下载来源标记');}
 try{
  const st=await handleStatExact(handle);if(st.size>16384||st.size<1)throw fail('下载来源标记大小异常');
  const buffer=Buffer.alloc(16385),{bytesRead}=await handle.read(buffer,0,buffer.length,0);if(bytesRead!==st.size||!sameRevision(st,await handleStatExact(handle))||!sameRevision(before,await lstatExact(file)))throw fail('读取时文件或下载来源标记变化');
  let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,bytesRead));}catch{throw fail('下载来源标记编码未知');}
  return pathRule===null?parseZone(text):{matched:matchZonePath(text,pathRule)};
 }finally{await handle.close();}
}
module.exports={normalizeHost,parseZone,matchesHost,validPathRule,matchesPath,matchZonePath,downloadOrigin};
