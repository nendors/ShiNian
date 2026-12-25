'use strict';
// Conservative signature-based file kinds; never infer a subtype from a
// filename. Reads at most 16 bytes, with exact source/handle evidence.
const {fs,handleStatExact}=require('./exact-stat'),{sameRevision}=require('./safe-install');
const KINDS=['pdf','png','jpeg','gif','zip','webp','mp4','ole','unknown'];
function identify(buffer){
 const starts=(bytes)=>buffer.length>=bytes.length&&buffer.subarray(0,bytes.length).equals(Buffer.from(bytes));
 if(starts([0x25,0x50,0x44,0x46,0x2d]))return 'pdf';
 if(starts([137,80,78,71,13,10,26,10]))return 'png';
 if(starts([255,216,255]))return 'jpeg';
 if(buffer.length>=6&&['GIF87a','GIF89a'].includes(buffer.toString('ascii',0,6)))return 'gif';
 if(starts([80,75,3,4])||starts([80,75,5,6])||starts([80,75,7,8]))return 'zip';
 if(buffer.length>=12&&buffer.toString('ascii',0,4)==='RIFF'&&buffer.toString('ascii',8,12)==='WEBP')return 'webp';
 if(buffer.length>=12&&buffer.readUInt32BE(0)>=8&&buffer.toString('ascii',4,8)==='ftyp')return 'mp4';
 if(starts([0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1]))return 'ole';
 return 'unknown';
}
async function sniffKind(file){
 const before=await fs.lstat(file);if(!before.isFile()||before.isSymbolicLink())throw Error('真实类型检测仅支持普通文件');
 const handle=await fs.open(file,'r');try{if(!sameRevision(before,await handleStatExact(handle)))throw Error('类型检测前文件变化');const b=Buffer.alloc(16),{bytesRead}=await handle.read(b,0,16,0);if(!sameRevision(before,await handleStatExact(handle))||!sameRevision(before,await fs.lstat(file)))throw Error('类型检测期间文件变化');return identify(b.subarray(0,bytesRead));}finally{await handle.close();}
}
module.exports={KINDS,identify,sniffKind};
