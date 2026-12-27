'use strict';
// Read only the system-wide shared-mime-info globs2 database. This is the
// simple last-extension declaration subset, not XDG magic or user overrides.
// No filename, source path or source bytes are passed to any external tool.
const {constants}=require('node:fs'),{fs,lstatExact,handleStatExact}=require('./exact-stat'),{sameRevision,hasExactIdentity}=require('./safe-install'),{checkedParent,recheck}=require('./verified-copy'),source=require('./registered-type-source'),{isMime,validRule,matches}=require('./registered-mime-value');
const SYSTEM='/usr/share/mime/globs2',LIMIT=2*1024*1024,MAX_ROWS=30000;
const fail=message=>source.error('Linux系统登记MIME',message);
const EXT=/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;
let cache=null;
function parseGlobs(bytes){
 if(!Buffer.isBuffer(bytes)||bytes.length>LIMIT)throw fail('系统登记表超过限制或格式异常');
 let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw fail('系统登记表编码错误');}
 if(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text))throw fail('系统登记表包含非法控制字符');
 const lines=text.split(/\r?\n/);if(lines.length>MAX_ROWS)throw fail('系统登记表行数超限');
 const sensitive=new Map(),insensitive=new Map(),invalid=new Set();
 for(const line of lines){
  if(!line||line.startsWith('#'))continue;
  const [weight,mime,pattern,flags,...rest]=line.split(':'),m=/^\*\.([A-Za-z0-9][A-Za-z0-9-]{0,63})$/.exec(pattern||'');if(!m)continue;
  const ext=m[1],key=ext.toLowerCase();
  // A malformed or unsupported row for this extension is not silently
  // discarded in favour of another possibly lower-priority registration.
  if(rest.length||!/^\d{1,3}$/.test(weight)||Number(weight)>100||!isMime(mime)||(flags!==undefined&&flags!==''&&flags!=='cs')){invalid.add(key);continue;}
  const table=flags==='cs'?sensitive:insensitive,id=flags==='cs'?ext:key,rows=table.get(id)||[];
  rows.push({weight:Number(weight),mime:mime.toLowerCase()});table.set(id,rows);
 }
 return {sensitive,insensitive,invalid};
}
function select(db,raw){
 if(typeof raw!=='string'||!EXT.test(raw))throw fail('扩展名格式异常');
 const key=raw.toLowerCase();
 if(db.invalid.has(key))throw fail('该扩展名存在无法核验的登记行');
 const rows=[...(db.insensitive.get(key)||[]),...(db.sensitive.get(raw)||[])];
 if(!rows.length)throw fail('系统表缺少简单扩展名登记');
 const highest=Math.max(...rows.map(row=>row.weight)),ties=new Set(rows.filter(row=>row.weight===highest).map(row=>row.mime));
 if(ties.size!==1)throw fail('登记权重并列且类型冲突');
 return {mime:[...ties][0],weight:highest};
}
function exact(st){return st&&st.isFile()&&!st.isSymbolicLink()&&hasExactIdentity(st)&&['sizeExact','mtimeNsExact','ctimeNsExact'].every(k=>typeof st[k]==='string')&&Number.isSafeInteger(st.size)&&st.size>0&&st.size<=LIMIT;}
async function systemDb(){
 const parents=await checkedParent(SYSTEM),before=await lstatExact(SYSTEM);
 if(!exact(before))throw fail('系统登记表不是可核验的普通文件');
 if(cache&&sameRevision(cache.stat,before)){
  await recheck(parents);if(!sameRevision(before,await lstatExact(SYSTEM)))throw fail('登记表查询期间变化');
  return cache.db;
 }
 cache=null;const handle=await fs.open(SYSTEM,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);let db;
 try{
  if(!sameRevision(before,await handleStatExact(handle)))throw fail('登记表读取前变化');await recheck(parents);
  const data=Buffer.alloc(before.size+1);let offset=0;
  while(offset<data.length){const {bytesRead}=await handle.read(data,offset,data.length-offset,offset);if(!bytesRead)break;offset+=bytesRead;}
  if(offset!==before.size||!sameRevision(before,await handleStatExact(handle))||!sameRevision(before,await lstatExact(SYSTEM)))throw fail('登记表读取期间变化');
  await recheck(parents);db=parseGlobs(data.subarray(0,offset));
 }finally{await handle.close();}
 await recheck(parents);if(!sameRevision(before,await lstatExact(SYSTEM)))throw fail('登记表解析期间变化');
 cache={stat:before,db};return db;
}
async function read(file,value,expected){
 if(process.platform!=='linux')throw fail('此登记来源仅适用于真实Linux');
 if(!validRule(value))throw fail('无效登记MIME');
 return source.registeredSource(file,expected,async(_lower,raw)=>{
  let db;try{db=await systemDb();}catch(e){if(e.code==='RULE_METADATA_UNAVAILABLE')throw e;throw fail('系统登记表不可用');}
  const result=select(db,raw);
  return {...result,matches:matches(result.mime,value)};
 },fail);
}
module.exports={parseGlobs,select,validRule,read};
