'use strict';
// Read-only Finder tag and comment xattrs. Return only a boolean, not raw
// metadata. Missing/unsupported/malformed evidence fails closed.
const {spawnSync}=require('node:child_process');
const {lstatExact}=require('./exact-stat'),{sameRevision,hasExactIdentity}=require('./safe-install');
const {checkedParent,recheck}=require('./verified-copy'),attrs=require('./posix-xattrs');
const ATTRS={macFinderTag:Buffer.from('com.apple.metadata:_kMDItemUserTags').toString('hex'),macFinderColor:Buffer.from('com.apple.metadata:_kMDItemUserTags').toString('hex'),macFinderCommentContains:Buffer.from('com.apple.metadata:kMDItemFinderComment').toString('hex')};
const COLORS={gray:1,green:2,purple:3,blue:4,yellow:5,red:6,orange:7};
const MAX=65536,fail=message=>Object.assign(Error('Finder本地属性：'+message),{code:'RULE_METADATA_UNAVAILABLE'});
function validRule(key,value){
 if(key==='macFinderColor')return typeof value==='string'&&Object.hasOwn(COLORS,value);
 if(key==='macFinderTag'||key==='macFinderCommentContains')return typeof value==='string'&&value.trim().length>0&&value.length<=(key==='macFinderTag'?128:512)&&!/[\x00-\x1f\x7f]/.test(value);
 return false;
}
function matches(key,value,raw){
 if(!validRule(key,value))throw fail('条件值无效');
 if(key==='macFinderCommentContains'){
  if(typeof raw!=='string'||raw.length>16384||raw.includes('\u0000'))throw fail('本机注释记录无法可靠解析');
  return raw.normalize('NFC').toLowerCase().includes(value.normalize('NFC').toLowerCase());
 }
 if(!Array.isArray(raw)||raw.length>128)throw fail('本机标签记录无法可靠解析');
 const tags=raw.map(item=>{
  if(typeof item!=='string'||item.length>130)throw fail('本机标签记录无法可靠解析');
  const m=/^([^\x00-\x1f\x7f]+)(?:\n([0-7]))?$/.exec(item);
  if(!m||m[0]!==item||m[1].length>128)throw fail('本机标签记录无法可靠解析');
  return{name:m[1].normalize('NFC'),color:m[2]===undefined?null:Number(m[2])};
 });
 return key==='macFinderTag'?tags.some(t=>t.name===value.normalize('NFC')):tags.some(t=>t.color===COLORS[value]);
}
function decodeBinary(bytes){
 if(!Buffer.isBuffer(bytes)||bytes.length<8||bytes.length>MAX||bytes.subarray(0,8).toString('ascii')!=='bplist00')throw fail('仅支持有界二进制清单');
 const r=spawnSync('/usr/bin/plutil',['-convert','json','-o','-','-'],{input:bytes,timeout:3000,maxBuffer:MAX*3,encoding:'utf8'});
 if(r.error||r.status!==0)throw fail('本机属性清单无法解码');
 try{return JSON.parse(r.stdout);}catch{throw fail('本机属性清单无法解码');}
}
async function matchFinder(file,key,value){
 if(process.platform!=='darwin')throw fail('当前平台不支持原生Finder属性');
 if(!validRule(key,value))throw fail('条件无效');
 const parents=await checkedParent(file),before=await lstatExact(file);
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||!hasExactIdentity(before))throw fail('仅普通、无多重链接的本机文件');
 const attr=ATTRS[key];let raw;
 try{raw=attrs.get(file,attr);}catch{throw fail('属性缺失或无法读取，不作为未匹配证据');}
 const matched=matches(key,value,decodeBinary(raw));
 await recheck(parents);let again;try{again=attrs.get(file,attr);}catch{throw fail('属性在核验期间变化');}
 if(!raw.equals(again)||!sameRevision(before,await lstatExact(file)))throw fail('属性或文件在核验期间变化');
 await recheck(parents);if(!sameRevision(before,await lstatExact(file)))throw fail('核验期间文件变化');
 return{matched};
}
module.exports={ATTRS,COLORS,validRule,matches,decodeBinary,matchFinder};
