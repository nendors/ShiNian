'use strict';
// Native, local-only filesystem extended attributes. Values stay inside the
// file transaction; we hash for integrity and never log raw names or values.
const path=require('node:path'),{spawnSync}=require('node:child_process'),{createHash}=require('node:crypto');
const {fs}=require('./exact-stat'),{sameIdentity,sameRevision,changedError}=require('./safe-install');
const supported=()=>['darwin','linux'].includes(process.platform),helper=path.join(__dirname,'platform','posix','xattr-helper');
const MAX_VALUE=32*1024*1024,MAX_TOTAL=128*1024*1024,MAX_NAMES=128;
const fail=message=>Object.assign(Error('扩展属性：'+message),{code:'POSIX_XATTR_UNAVAILABLE'});
function invoke(mode,file,name,input){
 if(!supported())return Buffer.alloc(0);
 if(typeof file!=='string'||!path.isAbsolute(file)||/[\x00-\x1f]/.test(file))throw fail('路径无效');
 const args=[mode,file];if(name!==undefined)args.push(name);if(mode==='set')args.push(String(input.length));
 const r=spawnSync(helper,args,{input,encoding:null,timeout:15000,maxBuffer:MAX_VALUE+65536,windowsHide:true});
 if(r.error||r.status!==0){const reason=String(r.stderr||'').trim();throw fail('原生属性接口未确认'+( /^\d+$/.test(reason)?'（'+reason+'）':'')+'，保留原件');}
 return r.stdout||Buffer.alloc(0);
}
function list(file){
 if(!supported())return [];const buffer=invoke('list',file);if(!buffer.length)return [];
 if(buffer.length>65536||buffer[buffer.length-1]!==0)throw fail('属性枚举清单无效');
 const names=[];let start=0;for(let i=0;i<buffer.length;i++)if(buffer[i]===0){const n=buffer.subarray(start,i);if(!n.length||n.length>255||names.length>=MAX_NAMES)throw fail('名称或数量超过上限');names.push(n.toString('hex'));start=i+1;}
 if(new Set(names).size!==names.length)throw fail('属性清单重复');
 return names.sort();
}
function get(file,name){const value=invoke('get',file,name);if(value.length>MAX_VALUE)throw fail('属性超过单项限额');return value;}
function set(file,name,value){if(value.length>MAX_VALUE)throw fail('属性超过单项限额');invoke('set',file,name,value);}
const hash=value=>createHash('sha256').update(value).digest('hex');
function matches(a,b){return JSON.stringify(a)===JSON.stringify(b);}
function allowCreate(name){
 if(process.platform==='linux')return Buffer.from(name,'hex').subarray(0,5).equals(Buffer.from('user.'));
 return process.platform==='darwin';
}
function addProof(hash,rows){if(rows.length)hash.update(JSON.stringify(['posix-extended-attributes-v1',rows]));}
async function attributeProof(file,base,onBytes=()=>{}){
 if(!supported())return [];
 const names=list(file),rows=[];let total=0;if(!names.length){if(!sameRevision(base,await fs.lstat(file)))throw changedError(file);return rows;}
 for(const name of names){const value=get(file,name);total+=value.length;if(total>MAX_TOTAL)throw fail('完整属性验证超过总限额');rows.push({name,bytes:value.length,digest:hash(value)});onBytes(value.length,value.length);}
 if(!matches(names,list(file))||!sameRevision(base,await fs.lstat(file)))throw changedError(file);
 return rows;
}
async function copyAttributes(source,target,sourceStat,targetStat,onBytes=()=>{}){
 if(!supported())return [];
 if(!sameRevision(sourceStat,await fs.lstat(source))||!sameIdentity(targetStat,await fs.lstat(target)))throw changedError(source);
 const names=list(source),existing=list(target),known=new Set(existing),proof=[];let total=0;
 if(existing.some(n=>!names.includes(n)))throw fail('目标带有区别于来源的系统属性，拒绝静默丢弃');
 if(!names.length){if(!sameRevision(sourceStat,await fs.lstat(source))||!sameIdentity(targetStat,await fs.lstat(target)))throw changedError(source);return proof;}
 for(const name of names){
  const value=get(source,name),digest=hash(value);total+=value.length;if(total>MAX_TOTAL)throw fail('复制属性超过总限额');
  if(!sameRevision(sourceStat,await fs.lstat(source))||!sameIdentity(targetStat,await fs.lstat(target)))throw changedError(source);
  if(known.has(name)){if(!get(target,name).equals(value))throw fail('目标已有不同扩展属性，拒绝覆盖');}
  else{if(!allowCreate(name))throw fail('Linux非用户命名空间的安全/系统属性不可自动重写');set(target,name,value);}
  if(!sameIdentity(targetStat,await fs.lstat(target))||!get(target,name).equals(value))throw changedError(target);
  proof.push({name,bytes:value.length,digest});onBytes(value.length,value.length);
 }
 if(!matches(names,list(source))||!matches(names,list(target))||!sameRevision(sourceStat,await fs.lstat(source))||!sameIdentity(targetStat,await fs.lstat(target)))throw changedError(source);
 return proof;
}
module.exports={list,get,set,attributeProof,copyAttributes,addProof};
