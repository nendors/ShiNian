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
// A timestamp is only a cache buster; it contains no installed version or identifier.
const freshURL=(url,fresh)=>fresh?url+'?_shinian_refresh='+Date.now():url;
const requestHeaders={'user-agent':'ShiNian-public-release-check','cache-control':'no-cache','pragma':'no-cache'};
async function officialLatest(current,fetcher,{fresh=false}={}){
 const response=await fetcher(freshURL(RELEASES+'/latest',fresh),{method:'HEAD',redirect:'manual',cache:'no-store',credentials:'omit',headers:requestHeaders,signal:AbortSignal.timeout(TIMEOUT_MS)});
 if(![301,302,303,307,308].includes(response?.status))return null;
 const raw=response.headers?.get('location');if(typeof raw!=='string'||raw.length>512)return null;
 let url;try{url=new URL(raw,RELEASES+'/latest');}catch{return null;}
 const prefix=RELEASES+'/tag/v';if(!url.href.startsWith(prefix)||url.search||url.hash||url.username||url.password)return null;
 const latest=url.href.slice(prefix.length);if(!parseVersion(latest,{stable:true}))return null;
 return {current,latest,status:classify(current,latest),releasePage:RELEASES,source:'official-redirect'};
}
async function checkRelease(current,{fetcher=globalThis.fetch,fresh=false,includeAssets=false}={}){
 if(!parseVersion(current))throw fail('无法核验当前安装版本');
 const fallback=async()=>{try{return await officialLatest(current,fetcher,{fresh});}catch{return null;}};
 let response;
 try{response=await fetcher(freshURL(API,fresh),{method:'GET',redirect:'error',cache:'no-store',credentials:'omit',headers:{accept:'application/vnd.github+json',...requestHeaders},signal:AbortSignal.timeout(TIMEOUT_MS)});}
 catch{const value=await fallback();if(value)return value;throw fail('无法连接公开发行页，离线使用不受影响');}
 if(response?.status===404){const value=await fallback();return value||{current,latest:null,status:'no-stable-release',releasePage:RELEASES};}
 if(response?.status===403||response?.status===429||response?.status>=500){
  const value=await fallback();if(value)return value;
  throw fail(response?.status===403||response?.status===429?'GitHub 请求受限，请稍后手工查看发行页':'公开发行服务暂不可用');
 }
 const declared=response?.headers?.get('content-length');
 if(!response?.ok||!/^application\/(?:json|vnd\.github\+json)(?:\s*;|$)/i.test(response.headers?.get('content-type')||'')||(declared!==null&&declared!==undefined&&(!/^\d+$/.test(declared)||Number(declared)>MAX_BYTES))||!response.body)throw fail('公开发行数据不可用');
 const reader=response.body.getReader(),chunks=[];let length=0,raw;
 try{
  for(;;){const {value,done}=await reader.read();if(done)break;if(!value||((length+=value.byteLength)>MAX_BYTES)){await reader.cancel();throw fail('响应过大');}chunks.push(Buffer.from(value));}
  raw=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
 }catch(e){if(e?.code==='RELEASE_CHECK')throw e;throw fail('公开发行数据读取或解析失败');}
 finally{reader.releaseLock();}
 const result=interpret(raw,current);
 // Do not declare that the user is up-to-date/ahead based on a potentially
 // stale cached API response just after a release. Ask the official Latest
 // redirect independently when the API did not discover a newer version.
 if(fresh&&result.status!=='update-available'){
   const alternate=await fallback();
   if(alternate?.status==='update-available')return alternate;
   if(alternate&&alternate.latest!==result.latest)throw fail('官方接口与发行页结果暂不一致，请重新检查或访问官方发行页');
 }
 if(includeAssets&&Array.isArray(raw.assets))result.assets=raw.assets.slice(0,100).map(a=>({name:a?.name,size:a?.size,digest:a?.digest,state:a?.state,browser_download_url:a?.browser_download_url}));
 return result;
}
module.exports={API,RELEASES,officialLatest,parseVersion,classify,interpret,checkRelease};
