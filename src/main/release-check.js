'use strict';
// Only explicit user action reads the fixed public release metadata endpoint.
// No user paths, installed version, identifiers, credentials or file contents
// are sent. Never download, execute, install, or open a response-supplied URL.
const API='https://api.github.com/repos/nendors/ShiNian/releases/latest';
const RELEASES='https://github.com/nendors/ShiNian/releases';
const MAX_BYTES=1024*1024,TIMEOUT_MS=8000;
const fail=message=>Object.assign(Error('版本检查：'+message),{code:'RELEASE_CHECK'});
function parseVersion(value,{stable=false}={}){
 if(typeof value!=='string'||value.length>96)return null;
 const m=/^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/.exec(value);
 if(!m||(stable&&m[4]))return null;
 return{numbers:m.slice(1,4).map(Number),prerelease:Boolean(m[4])};
}
function classify(current,latest){
 const a=parseVersion(current),b=parseVersion(latest,{stable:true});
 if(!a||!b)throw fail('版本号无法核验');
 for(let i=0;i<3;i++){if(a.numbers[i]!==b.numbers[i])return b.numbers[i]>a.numbers[i]?'update-available':'ahead-of-stable';}
 return a.prerelease?'update-available':'up-to-date';
}
function interpret(raw,current){
 if(!raw||raw.draft!==false||raw.prerelease!==false||typeof raw.tag_name!=='string'||!raw.tag_name.startsWith('v'))throw fail('没有可核验的正式发行版本');
 const latest=raw.tag_name.slice(1);
 if(!parseVersion(latest,{stable:true})||raw.html_url!==RELEASES+'/tag/v'+latest)throw fail('发行版本或公开地址无效');
 return{current,latest,status:classify(current,latest),releasePage:RELEASES};
}
// The official latest-release page may redirect to a canonical stable tag.
// Never follow arbitrary redirects or accept a numeric version from page text.
async function officialLatest(current,fetcher){
 const response=await fetcher(RELEASES+'/latest',{method:'HEAD',redirect:'manual',cache:'no-store',credentials:'omit',headers:{'user-agent':'ShiNian-public-release-check'},signal:AbortSignal.timeout(TIMEOUT_MS)});
 if(![301,302,303,307,308].includes(response?.status))return null;
 const raw=response.headers?.get('location');if(typeof raw!=='string'||raw.length>512)return null;
 let url;try{url=new URL(raw,RELEASES+'/latest');}catch{return null;}
 const prefix=RELEASES+'/tag/v';if(!url.href.startsWith(prefix)||url.search||url.hash||url.username||url.password)return null;
 const latest=url.href.slice(prefix.length);if(!parseVersion(latest,{stable:true}))return null;
 return {current,latest,status:classify(current,latest),releasePage:RELEASES,source:'official-redirect'};
}
async function checkRelease(current,{fetcher=globalThis.fetch}={}){
 if(!parseVersion(current))throw fail('无法核验当前安装版本');
 let response;
 try{response=await fetcher(API,{method:'GET',redirect:'error',cache:'no-store',credentials:'omit',headers:{accept:'application/vnd.github+json','user-agent':'ShiNian-public-release-check'},signal:AbortSignal.timeout(TIMEOUT_MS)});}
 catch{throw fail('无法连接公开发行页，离线使用不受影响');}
 if(response?.status===404)return{current,latest:null,status:'no-stable-release',releasePage:RELEASES};
 if(response?.status===403||response?.status===429){
  try{const fallback=await officialLatest(current,fetcher);if(fallback)return fallback;}catch{}
  throw fail('GitHub 请求受限，请稍后手工查看发行页');
 }
 const declared=response?.headers?.get('content-length');
 if(!response?.ok||!/^application\/(?:json|vnd\.github\+json)(?:\s*;|$)/i.test(response.headers?.get('content-type')||'')||(declared!==null&&declared!==undefined&&(!/^\d+$/.test(declared)||Number(declared)>MAX_BYTES))||!response.body)throw fail('公开发行数据不可用');
 const reader=response.body.getReader(),chunks=[];let length=0;
 try{
  for(;;){const {value,done}=await reader.read();if(done)break;if(!value||((length+=value.byteLength)>MAX_BYTES)){await reader.cancel();throw fail('响应过大');}chunks.push(Buffer.from(value));}
  return interpret(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))),current);
 }catch(e){if(e?.code==='RELEASE_CHECK')throw e;throw fail('公开发行数据读取或解析失败');}
 finally{reader.releaseLock();}
}
module.exports={API,RELEASES,officialLatest,parseVersion,classify,interpret,checkRelease};
