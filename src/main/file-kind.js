'use strict';
// Conservative signature-based file kinds; never infer a subtype from a
// filename. Reads at most 16 bytes, with exact source/handle evidence.
const {fs,handleStatExact}=require('./exact-stat'),{sameRevision,hasExactIdentity,changedError}=require('./safe-install');
const {constants}=require('node:fs'),native=require('node:fs/promises');
const KINDS=['pdf','png','jpeg','gif','zip','webp','mp4','ole','wav','flac','7z','rar','gzip','xz','unknown'];
function identify(buffer){
 const starts=(bytes)=>buffer.length>=bytes.length&&buffer.subarray(0,bytes.length).equals(Buffer.from(bytes));
 if(starts([0x25,0x50,0x44,0x46,0x2d]))return 'pdf';
 if(starts([137,80,78,71,13,10,26,10]))return 'png';
 if(starts([255,216,255]))return 'jpeg';
 if(buffer.length>=6&&['GIF87a','GIF89a'].includes(buffer.toString('ascii',0,6)))return 'gif';
 if(starts([80,75,3,4])||starts([80,75,5,6])||starts([80,75,7,8]))return 'zip';
 if(buffer.length>=12&&buffer.toString('ascii',0,4)==='RIFF'&&buffer.toString('ascii',8,12)==='WEBP')return 'webp';
 if(buffer.length>=12&&buffer.readUInt32BE(0)>=8&&buffer.toString('ascii',4,8)==='ftyp')return 'mp4';
 if(buffer.length>=12&&buffer.toString('ascii',0,4)==='RIFF'&&buffer.toString('ascii',8,12)==='WAVE')return 'wav';
 if(starts([0x66,0x4c,0x61,0x43]))return 'flac';
 if(starts([0x37,0x7a,0xbc,0xaf,0x27,0x1c]))return '7z';
 if(starts([0x52,0x61,0x72,0x21,0x1a,0x07,0x00])||starts([0x52,0x61,0x72,0x21,0x1a,0x07,0x01,0x00]))return 'rar';
 if(starts([0x1f,0x8b,0x08]))return 'gzip';
 if(starts([0xfd,0x37,0x7a,0x58,0x5a,0x00]))return 'xz';
 if(starts([0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1]))return 'ole';
 return 'unknown';
}
async function sniffKind(file,expected=null){
 // Rule-selected file reads require the original exact revision and a checked
 // parent chain; legacy callers already verify their independent workflow input.
 const guard=expected!==null?require('./verified-copy'):null,parents=guard?await guard.checkedParent(file):null;
 const before=await fs.lstat(file);if(!before.isFile()||before.isSymbolicLink()||!Number.isSafeInteger(before.size))throw Error('真实类型检测仅支持普通文件');
 if(expected!==null&&(!hasExactIdentity(expected)||!hasExactIdentity(before)||!['sizeExact','mtimeNsExact','ctimeNsExact'].every(k=>typeof expected[k]==='string')||!sameRevision(expected,before)))throw changedError(file);
 const handle=await native.open(file,constants.O_RDONLY|(process.platform==='win32'?0:constants.O_NOFOLLOW));
 try{
  if(!sameRevision(before,await handleStatExact(handle)))throw changedError(file);
  const b=Buffer.alloc(Math.min(16,before.size));let got=0;while(got<b.length){const {bytesRead}=await handle.read(b,got,b.length-got,got);if(!bytesRead)throw changedError(file);got+=bytesRead;}
  if(!sameRevision(before,await handleStatExact(handle))||!sameRevision(before,await fs.lstat(file)))throw changedError(file);if(guard)await guard.recheck(parents);return identify(b);
 }finally{await handle.close();}
}

module.exports={KINDS,identify,sniffKind};
