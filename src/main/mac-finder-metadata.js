'use strict';
// Read-only Finder tag and comment xattrs. Return only a boolean, not raw
// metadata. Missing/unsupported/malformed evidence fails closed.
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
// Finder emits a root string or a flat array of strings. plutil JSON
// conversion rejects scalar roots on macOS; decode only this small subset.
// No recursive objects, arbitrary types, external references or subprocess.
function decodeBinary(bytes){
 const invalid=()=>fail('本机属性清单无法解码');
 if(!Buffer.isBuffer(bytes)||bytes.length<41||bytes.length>MAX||bytes.subarray(0,8).toString('ascii')!=='bplist00')throw invalid();
 const trailer=bytes.length-32;
 function uint(pos,width,end){
  if(!Number.isSafeInteger(pos)||!Number.isInteger(width)||width<1||width>8||pos<0||pos+width>end)throw invalid();
  let n=0;for(let i=0;i<width;i++){n=n*256+bytes[pos+i];if(!Number.isSafeInteger(n))throw invalid();}return n;
 }
 const offsetWidth=bytes[trailer+6],refWidth=bytes[trailer+7];
 const count=uint(trailer+8,8,bytes.length),root=uint(trailer+16,8,bytes.length),table=uint(trailer+24,8,bytes.length);
 if(offsetWidth<1||offsetWidth>8||refWidth<1||refWidth>8||count<1||count>129||root>=count||table<8||table+count*offsetWidth!==trailer)throw invalid();
 const offsets=Array.from({length:count},(_,i)=>uint(table+i*offsetWidth,offsetWidth,trailer));
 const sorted=[...offsets].sort((a,b)=>a-b);
 if(sorted[0]!==8||sorted.some((v,i)=>v>=table||(i>0&&v===sorted[i-1])))throw invalid();
 const ends=new Map(sorted.map((v,i)=>[v,sorted[i+1]??table]));
 const visited=new Set();
 function object(index,allowArray){
  if(index>=count)throw invalid();
  visited.add(index);
  let pos=offsets[index];const end=ends.get(pos),marker=bytes[pos++],kind=marker>>4;
  let size=marker&15;
  if(size===15){
   if(pos>=end)throw invalid();
   const lengthMarker=bytes[pos++];
   if(lengthMarker<0x10||lengthMarker>0x13)throw invalid();
   const width=2**(lengthMarker&15);size=uint(pos,width,end);pos+=width;
  }
  if(kind===0xa&&allowArray){
   if(size>128||pos+size*refWidth!==end)throw invalid();
   return Array.from({length:size},(_,i)=>object(uint(pos+i*refWidth,refWidth,end),false));
  }
  if(kind!==5&&kind!==6)throw invalid();
  const width=kind===5?1:2;
  if(size>16384||pos+size*width!==end)throw invalid();
  const v=bytes.subarray(pos,end);
  if(kind===5){if(v.some(x=>x>127))throw invalid();return v.toString('ascii');}
  try{return new TextDecoder('utf-16be',{fatal:true,ignoreBOM:true}).decode(v);}catch{throw invalid();}
 }
 const result=object(root,true);
 if(visited.size!==count)throw invalid();
 return result;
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
