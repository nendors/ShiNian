'use strict';
// Read only the local HKCR extension's explicit Content Type registration.
// This is a declaration, not sniffed data; no source path, file contents,
// remote registry, Shell association launch or registry modification.
const path=require('node:path'),{execFile}=require('node:child_process'),run=require('node:util').promisify(execFile);
const {lstatExact}=require('./exact-stat'),{sameRevision,hasExactIdentity}=require('./safe-install'),source=require('./registered-type-source');
const fail=msg=>source.error('Windows系统登记MIME',msg),TOKEN='[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,62}',EXACT=new RegExp('^'+TOKEN+'/'+TOKEN+'$'),FAMILY=new RegExp('^'+TOKEN+'/\\*$');
function validRule(v){return v&&typeof v==='object'&&!Array.isArray(v)&&typeof v.mime==='string'&&v.mime.length<=127&&(EXACT.test(v.mime)||FAMILY.test(v.mime));}
function parseReceipt(text,ext){
 if(typeof text!=='string'||text.length>4096||!/^[a-z0-9][a-z0-9-]{0,63}$/.test(ext))throw fail('登记回执无效');
 const rows=text.replace(/^\uFEFF/,'').split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
 if(rows.length!==2||rows[0].toLowerCase()!=='hkey_classes_root\\.'+ext)throw fail('登记回执与所查扩展名不一致');
 const m=/^Content Type\s+REG_SZ\s+(\S+)$/i.exec(rows[1]);
 if(!m||!EXACT.test(m[1]))throw fail('登记MIME缺失或不是单一明确字符串');
 return m[1].toLowerCase();
}
function matches(actual,value){if(!EXACT.test(actual)||!validRule(value))throw fail('无效登记类型');const wanted=value.mime.toLowerCase(),type=actual.toLowerCase();return wanted.endsWith('/*')?type.split('/')[0]===wanted.split('/')[0]:type===wanted;}
async function read(file,value,expected){
 if(process.platform!=='win32')throw fail('此登记来源仅适用于真实Windows');
 if(!validRule(value))throw fail('无效的MIME类型条件');
 return source.registeredSource(file,expected,async ext=>{
  const root=process.env.SystemRoot||process.env.SYSTEMROOT;
  if(typeof root!=='string'||!path.isAbsolute(root)||path.resolve(root)!==root)throw fail('系统目录不可核验');
  const exe=path.join(root,'System32','reg.exe'),st=await lstatExact(exe);
  if(!st.isFile()||st.isSymbolicLink()||!hasExactIdentity(st))throw fail('本机注册表只读工具不可核验');
  let mime;try{mime=parseReceipt((await run(exe,['query','HKCR\\.'+ext,'/v','Content Type','/reg:64'],{windowsHide:true,timeout:5000,maxBuffer:4096})).stdout,ext);}catch(e){if(e.code==='RULE_METADATA_UNAVAILABLE')throw e;throw fail('该扩展名没有明确的本地登记MIME或注册表不可读取');}
  if(!sameRevision(st,await lstatExact(exe)))throw fail('系统查询工具已变化');
  return{mime,matches:matches(mime,value)};
 },fail);
}
module.exports={validRule,parseReceipt,matches,read};
