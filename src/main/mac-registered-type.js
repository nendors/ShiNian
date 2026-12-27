'use strict';
// This condition is a macOS *declared extension type* lookup, not a
// content sniff or a Spotlight/metadata importer. No filename or path is
// supplied to the native process, only a bounded extension and identifier.
const path=require('node:path'),{execFile}=require('node:child_process'),run=require('node:util').promisify(execFile);
const {lstatExact}=require('./exact-stat'),{sameRevision}=require('./safe-install'),source=require('./registered-type-source');
const fail=msg=>source.error('macOS系统登记类型',msg);
const IDENT=/^[A-Za-z0-9][A-Za-z0-9.-]{0,159}$/;
function validIdentifier(v){return typeof v==='string'&&IDENT.test(v)&&!v.includes('..')&&!v.endsWith('.')&&!v.startsWith('dyn.');}
function validRule(v){return v&&typeof v==='object'&&!Array.isArray(v)&&validIdentifier(v.identifier)&&['exact','conforms'].includes(v.match);}
const extension=file=>source.extension(file,fail);
function parseReceipt(text){const m=/^([A-Za-z0-9][A-Za-z0-9.-]{0,159})\|([01])$/.exec(String(text).trim());if(!m||!validIdentifier(m[1]))throw fail('系统登记回执无效');return{identifier:m[1],matches:m[2]==='1'};}
async function read(file,value,expected){
 if(process.platform!=='darwin')throw fail('此登记来源仅适用于真实macOS');
 if(!validRule(value))throw fail('无效登记类型条件');
 return source.registeredSource(file,expected,async ext=>{
  const helper=path.join(__dirname,'platform/macos/registered-type'),hs=await lstatExact(helper);
  if(!hs.isFile()||hs.isSymbolicLink())throw fail('本机类型辅助程序不可核验');
  let result;try{result=parseReceipt((await run(helper,[ext,value.identifier,value.match],{timeout:5000,maxBuffer:512})).stdout);}catch(e){if(e.code==='RULE_METADATA_UNAVAILABLE')throw e;throw fail('类型未登记、动态类型或系统响应不可用');}
  if(!sameRevision(hs,await lstatExact(helper)))throw fail('查找期间辅助程序变化');
  return result;
 },fail);
}
module.exports={validRule,validIdentifier,extension,parseReceipt,read};
