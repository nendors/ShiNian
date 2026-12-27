'use strict';
// This condition is a macOS *declared extension type* lookup, not a
// content sniff or a Spotlight/metadata importer. No filename or path is
// supplied to the native process, only a bounded extension and identifier.
const path=require('node:path'),{execFile}=require('node:child_process'),run=require('node:util').promisify(execFile);
const {lstatExact}=require('./exact-stat'),{hasExactIdentity,sameRevision}=require('./safe-install'),{checkedParent,recheck}=require('./verified-copy');
const fail=msg=>Object.assign(Error('macOS系统登记类型：'+msg+'，保留原项目'),{code:'RULE_METADATA_UNAVAILABLE'});
const IDENT=/^[A-Za-z0-9][A-Za-z0-9.-]{0,159}$/;
function validIdentifier(v){return typeof v==='string'&&IDENT.test(v)&&!v.includes('..')&&!v.endsWith('.')&&!v.startsWith('dyn.');}
function validRule(v){return v&&typeof v==='object'&&!Array.isArray(v)&&validIdentifier(v.identifier)&&['exact','conforms'].includes(v.match);}
function extension(file){const v=path.extname(file).slice(1);if(!/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/.test(v))throw fail('文件没有可判定的登记扩展名');return v.toLowerCase();}
function parseReceipt(text){const m=/^([A-Za-z0-9][A-Za-z0-9.-]{0,159})\|([01])$/.exec(String(text).trim());if(!m||!validIdentifier(m[1]))throw fail('系统登记回执无效');return{identifier:m[1],matches:m[2]==='1'};}
async function read(file,value,expected){
 if(process.platform!=='darwin')throw fail('此登记来源仅适用于真实macOS');
 if(!validRule(value)||typeof file!=='string'||!path.isAbsolute(file)||path.resolve(file)!==file)throw fail('无效条件或非本机文件路径');
 const cloud=require('./cloud-files'),roots=cloud.syncRoots(),protectedPath=require('./sync-protection');
 if(protectedPath.intersectsProtected(file,roots)||protectedPath.hasSyncPrivatePath(file)||require('./temporary-files').hasRecoveryPath(file))throw fail('同步保护或私有路径不读取');
 const parents=await checkedParent(file),before=await lstatExact(file);
 if(!before.isFile()||before.isSymbolicLink()||!hasExactIdentity(expected)||!hasExactIdentity(before)||!['sizeExact','mtimeNsExact','ctimeNsExact'].every(k=>typeof expected[k]==='string'&&typeof before[k]==='string')||!sameRevision(expected,before))throw fail('不是已核验普通文件或原修订已变化');
 if((await cloud.findOnlineOnly([file],{strictRoots:roots})).has(file))throw fail('仅在线文件不参与');
 const ext=extension(file),helper=path.join(__dirname,'platform/macos/registered-type'),hs=await lstatExact(helper);
 if(!hs.isFile()||hs.isSymbolicLink())throw fail('本机类型辅助程序不可核验');
 let result;try{result=parseReceipt((await run(helper,[ext,value.identifier,value.match],{timeout:5000,maxBuffer:512})).stdout);}catch(e){if(e.code==='RULE_METADATA_UNAVAILABLE')throw e;throw fail('类型未登记、动态类型或系统响应不可用');}
 await recheck(parents);
 if(!sameRevision(before,await lstatExact(file))||!sameRevision(hs,await lstatExact(helper)))throw fail('查找期间文件或辅助程序变化');
 return result;
}
module.exports={validRule,validIdentifier,extension,parseReceipt,read};
