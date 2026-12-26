'use strict';
// Read only a bounded exported .eml header. No mail client, mailbox access,
// network, attachment extraction, HTML execution, or sender authenticity claim.
const path=require('node:path'),{constants}=require('node:fs'),{fs,lstatExact,handleStatExact}=require('./exact-stat'),{sameRevision}=require('./safe-install'),{checkedParent,recheck}=require('./verified-copy');
const MAX=32768,fail=()=>Object.assign(Error('本地邮件来源头部缺失、歧义或无法可靠核验'),{code:'RULE_METADATA_UNAVAILABLE'});
function normalizeAddress(value){
 if(typeof value!=='string'||value.length>254||/[\x00-\x20\x7f]/.test(value))return null;
 const parts=value.split('@');if(parts.length!==2)return null;
 const [local,host]=parts,domain=require('./download-origin').normalizeHost(host);
 if(!domain||local.length>64||!/^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/i.test(local))return null;
 return local+'@'+domain;
}
function fromHeader(buffer,expected){
 const want=normalizeAddress(expected);if(!want||!Buffer.isBuffer(buffer)||buffer.length>MAX)throw fail();
 const crlf=buffer.indexOf(Buffer.from('\r\n\r\n')),lf=buffer.indexOf(Buffer.from('\n\n'));let end=crlf<0?lf:lf<0?crlf:Math.min(crlf,lf);
 if(end<1||end>MAX)throw fail();
 let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,end));}catch{throw fail();}
 if(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)||/\r(?!\n)/.test(text))throw fail();
 const fields=[];for(const line of text.split(/\r?\n/)){
  if(line.length>998)throw fail();
  if(/^[ \t]/.test(line)){if(!fields.length)throw fail();fields.at(-1).value+=' '+line.trim();continue;}
  const m=/^([!-9;-~]+):[ \t]*(.*)$/.exec(line);if(!m)throw fail();fields.push({key:m[1].toLowerCase(),value:m[2]});
 }
 const from=fields.filter(x=>x.key==='from');if(from.length!==1||from[0].value.length>1024)throw fail();
 const v=from[0].value.trim();
 // Accept one simple addr-spec, or one conservative display name plus angle
 // address. Complex groups, comments, multiple authors and malformed headers
 // are unknown, not a negative match. Never return or log the actual address.
 let addr=normalizeAddress(v);
 if(!addr){const m=/^([^<>,;()@:"\\]*|"[^"\\<>]*")\s*<([^<>]+)>$/.exec(v);if(!m)throw fail();addr=normalizeAddress(m[2]);}
 if(!addr)throw fail();return addr===want;
}
async function matchMailHeader(file,expected){
 if(path.extname(file).toLowerCase()!=='.eml'||!normalizeAddress(expected))throw fail();
 const parents=await checkedParent(file),before=await lstatExact(file);
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1)throw fail();
 let h;try{h=await fs.open(file,constants.O_RDONLY|(constants.O_NOFOLLOW||0)|(constants.O_NONBLOCK||0));}catch{throw fail();}
 try{
  if(!sameRevision(before,await handleStatExact(h)))throw fail();
  const buffer=Buffer.alloc(MAX),{bytesRead}=await h.read(buffer,0,MAX,0);
  const matched=fromHeader(buffer.subarray(0,bytesRead),expected);
  if(!sameRevision(before,await handleStatExact(h))||!sameRevision(before,await lstatExact(file)))throw fail();
  await recheck(parents);if(!sameRevision(before,await lstatExact(file)))throw fail();
  return {matched};
 }finally{await h.close();}
}
module.exports={normalizeAddress,fromHeader,matchMailHeader};
