'use strict';
// Bounded local header evidence. No decompression, thumbnailing, EXIF
// orientation or network access. Dimensions are encoded raster/canvas size.
const native=require('node:fs/promises'),{constants}=require('node:fs'),{crc32}=require('node:zlib');
const {lstatExact,handleStatExact}=require('./exact-stat'),{hasExactIdentity,sameRevision,changedError}=require('./safe-install'),{checkedParent,recheck}=require('./verified-copy'),{identify}=require('./file-kind');
const MAX_PREFIX=256*1024,MAX_DIM=1000000;
const unavailable=()=>Object.assign(Error('图片像素尺寸缺失、格式不支持或头部异常，保留源项目'),{code:'RULE_METADATA_UNAVAILABLE'});
function dimensions(format,width,height){
 if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width>MAX_DIM||height>MAX_DIM)throw unavailable();
 return {format,width,height,decoded:false};
}
function parseDimensions(b,size,tail){
 const kind=identify(b);
 if(kind==='png'){
  if(b.length<33||size<45||b.readUInt32BE(8)!==13||b.toString('ascii',12,16)!=='IHDR'||crc32(b.subarray(12,29))!==b.readUInt32BE(29))throw unavailable();
  const depths={0:[1,2,4,8,16],2:[8,16],3:[1,2,4,8],4:[8,16],6:[8,16]};
  if(!depths[b[25]]?.includes(b[24])||b[26]!==0||b[27]!==0||b[28]>1||tail.length!==12||!tail.equals(Buffer.from('0000000049454e44ae426082','hex')))throw unavailable();
  return dimensions(kind,b.readUInt32BE(16),b.readUInt32BE(20));
 }
 if(kind==='jpeg'){
  if(size<16||tail.length<2||tail.readUInt16BE(tail.length-2)!==0xffd9)throw unavailable();
  let at=2,count=0,result=null;
  while(at<b.length&&++count<=512){
   if(b[at++]!==0xff)throw unavailable();
   while(at<b.length&&b[at]===0xff)at++;
   if(at>=b.length)throw unavailable();
   const marker=b[at++];
   if(marker===0||marker===0xd8||marker===0xd9||marker===1||marker>=0xd0&&marker<=0xd7||at+2>b.length)throw unavailable();
   const length=b.readUInt16BE(at);
   if(length<2||at+length>b.length||at+length>size)throw unavailable();
   if(marker===0xc0||marker===0xc2){
    if(result||length<11||b[at+2]!==8||![1,3,4].includes(b[at+7])||length!==8+3*b[at+7])throw unavailable();
    result=dimensions(kind,b.readUInt16BE(at+5),b.readUInt16BE(at+3));
   }else if(marker>=0xc0&&marker<=0xcf&&![0xc4,0xc8,0xcc].includes(marker))throw unavailable();
   if(marker===0xda){
    if(!result||length<8||at+length>=size-2)throw unavailable();
    return result;
   }
   at+=length;
  }
  throw unavailable();
 }
 if(kind==='gif'){
  if(b.length<14||tail.at(-1)!==0x3b)throw unavailable();
  const first=13+((b[10]&0x80)?3*2**((b[10]&7)+1):0);
  if(first>=b.length||![0x2c,0x21].includes(b[first]))throw unavailable();
  return dimensions(kind,b.readUInt16LE(6),b.readUInt16LE(8));
 }
 if(kind==='webp'){
  if(b.length<25||b.readUInt32LE(4)+8!==size)throw unavailable();
  const type=b.toString('ascii',12,16),n=b.readUInt32LE(16);
  if(n<5||20+n+(n&1)>size)throw unavailable();
  if(type==='VP8X'){
   if(n!==10||b.length<30||(b[20]&0xc1)!==0||b[21]||b[22]||b[23]||size<=30)throw unavailable();
   const w=b.readUIntLE(24,3)+1,h=b.readUIntLE(27,3)+1;if(w*h>0xffffffff)throw unavailable();
   return dimensions(kind,w,h);
  }
  if(type==='VP8L'){
   if(b[20]!==0x2f||n<6||b.length<25)throw unavailable();
   const bits=b.readUInt32LE(21);if(bits>>>29)throw unavailable();
   return dimensions(kind,(bits&0x3fff)+1,((bits>>>14)&0x3fff)+1);
  }
  if(type==='VP8 '){
   if(n<11||b.length<30||(b[20]&1)||!b.subarray(23,26).equals(Buffer.from([0x9d,0x01,0x2a])))throw unavailable();
   return dimensions(kind,b.readUInt16LE(26)&0x3fff,b.readUInt16LE(28)&0x3fff);
  }
 }
 throw unavailable();
}
async function readDimensions(file,expected){
 const parents=await checkedParent(file),before=await lstatExact(file);
 if(!before.isFile()||before.isSymbolicLink()||!Number.isSafeInteger(before.size)||before.size<12||!hasExactIdentity(expected)||!hasExactIdentity(before)||!['sizeExact','mtimeNsExact','ctimeNsExact'].every(k=>typeof expected[k]==='string')||!sameRevision(expected,before))throw unavailable();
 const fd=await native.open(file,constants.O_RDONLY|(process.platform==='win32'?0:constants.O_NOFOLLOW));
 try{
  if(!sameRevision(before,await handleStatExact(fd)))throw changedError(file);
  const read=async(offset,length)=>{const out=Buffer.alloc(length);let got=0;while(got<length){const {bytesRead}=await fd.read(out,got,length-got,offset+got);if(!bytesRead)throw unavailable();got+=bytesRead;}return out;};
  let prefix=await read(0,Math.min(before.size,1024));
  const limit=Math.min(before.size,MAX_PREFIX);
  if(identify(prefix)==='jpeg'&&prefix.length<limit)prefix=Buffer.concat([prefix,await read(prefix.length,limit-prefix.length)]);
  const tail=await read(before.size-12,12);
  const result=parseDimensions(prefix,before.size,tail);
  if(!sameRevision(before,await handleStatExact(fd))||!sameRevision(before,await lstatExact(file)))throw changedError(file);
  await recheck(parents);
  return result;
 }finally{await fd.close();}
}
module.exports={parseDimensions,readDimensions,MAX_DIM,MAX_PREFIX};
