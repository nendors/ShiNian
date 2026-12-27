'use strict';
// Bounded local header evidence. No decompression, thumbnailing, EXIF
// orientation or network access. Dimensions are encoded raster/canvas size.
const native=require('node:fs/promises'),{constants}=require('node:fs'),{crc32}=require('node:zlib');
const {lstatExact,handleStatExact}=require('./exact-stat'),{hasExactIdentity,sameRevision,changedError}=require('./safe-install'),{checkedParent,recheck}=require('./verified-copy'),{identify}=require('./file-kind');
const MAX_PREFIX=256*1024,MAX_DIM=1000000;
// Only this dimension rule recognizes these additional raster formats. Do
// not change the separate file-kind or executable-open allowlists.
function imageKind(b){
 if(b.length>=4&&(b.subarray(0,4).equals(Buffer.from([0x49,0x49,0x2a,0]))||b.subarray(0,4).equals(Buffer.from([0x4d,0x4d,0,0x2a]))))return 'tiff';
 if(b.length>=2&&b[0]===0x42&&b[1]===0x4d)return 'bmp';
 return identify(b);
}
const unavailable=()=>Object.assign(Error('图片像素尺寸缺失、格式不支持或头部异常，保留源项目'),{code:'RULE_METADATA_UNAVAILABLE'});
function dimensions(format,width,height){
 if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width>MAX_DIM||height>MAX_DIM)throw unavailable();
 return {format,width,height,decoded:false};
}
function bmpDimensions(b,size){
 // Windows 40/108/124-byte INFO/V4/V5 DIB, uncompressed 24/32 bit RGB.
 // Signed height describes storage order, not negative pixel height.
 if(b.length<54||b.readUInt32LE(2)!==size||b.readUInt32LE(6)!==0)throw unavailable();
 const header=b.readUInt32LE(14),offset=b.readUInt32LE(10);
 if(![40,108,124].includes(header)||14+header>b.length||offset<14+header||offset>=size)throw unavailable();
 const width=b.readInt32LE(18),height=Math.abs(b.readInt32LE(22)),depth=b.readUInt16LE(28);
 const result=dimensions('bmp',width,height);
 if(b.readUInt16LE(26)!==1||![24,32].includes(depth)||b.readUInt32LE(30)!==0)throw unavailable();
 const length=Math.ceil(width*depth/32)*4*height,declared=b.readUInt32LE(34),colors=b.readUInt32LE(46);
 if(colors!==0||!Number.isSafeInteger(length)||offset+length>size||(declared!==0&&declared!==length))throw unavailable();
 return result;
}
function tiffDimensions(b,size){
 // Classic, single-page TIFF only. No pixel decoding, IFD traversal,
 // BigTIFF, thumbnail/sub-IFD selection or arbitrary offset reads.
 if(b.length<14)throw unavailable();
 const le=b[0]===0x49,u16=at=>le?b.readUInt16LE(at):b.readUInt16BE(at),u32=at=>le?b.readUInt32LE(at):b.readUInt32BE(at);
 const offset=u32(4);
 if(offset<8||offset%2||offset+2>b.length)throw unavailable();
 const count=u16(offset),end=offset+2+count*12+4;
 if(!count||count>512||end>b.length||end>size||u32(end-4)!==0)throw unavailable();
 const tags=new Map(),metadata=[];let prior=-1;
 for(let i=0;i<count;i++){
  const at=offset+2+i*12,tag=u16(at),type=u16(at+2),n=u32(at+4);
  if(tag<=prior||!n)throw unavailable();prior=tag;
  if([256,257,254,255,273,279,324,325,330].includes(tag)){
   if(tag===330||![3,4].includes(type)||n>1024||([256,257,254,255].includes(tag)&&n!==1))throw unavailable();
   const step=type===3?2:4,bytes=step*n,start=bytes<=4?at+8:u32(at+8);
   if(start+bytes>b.length||start+bytes>size||(bytes>4&&(start<8||start%2||start<end&&start+bytes>offset)))throw unavailable();
   if(bytes>4){if(metadata.some(r=>start<r.end&&start+bytes>r.start))throw unavailable();metadata.push({start,end:start+bytes});}
   const values=Array.from({length:n},(_,j)=>type===3?u16(start+j*step):u32(start+j*step));tags.set(tag,values);
  }
 }
 if((tags.has(254)&&tags.get(254)[0]!==0)||(tags.has(255)&&tags.get(255)[0]!==1))throw unavailable();
 const result=dimensions('tiff',tags.get(256)?.[0],tags.get(257)?.[0]);
 const strip=tags.has(273)||tags.has(279),tile=tags.has(324)||tags.has(325);
 if(strip===tile)throw unavailable();
 const starts=tags.get(strip?273:324),lengths=tags.get(strip?279:325);
 if(!starts||!lengths||starts.length!==lengths.length)throw unavailable();
 const ranges=starts.map((start,i)=>({start,end:start+lengths[i]})).sort((a,b)=>a.start-b.start);
 let prev=0;
 for(const r of ranges){if(r.start<8||r.end<=r.start||r.end>size||r.start<prev||r.start<end&&r.end>offset||metadata.some(m=>r.start<m.end&&r.end>m.start))throw unavailable();prev=r.end;}
 return result;
}
function parseDimensions(b,size,tail){
 const kind=imageKind(b);
 if(kind==='bmp')return bmpDimensions(b,size);
 if(kind==='tiff')return tiffDimensions(b,size);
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
  if(['jpeg','tiff'].includes(imageKind(prefix))&&prefix.length<limit)prefix=Buffer.concat([prefix,await read(prefix.length,limit-prefix.length)]);
  const tail=await read(before.size-12,12);
  const result=parseDimensions(prefix,before.size,tail);
  if(!sameRevision(before,await handleStatExact(fd))||!sameRevision(before,await lstatExact(file)))throw changedError(file);
  await recheck(parents);
  return result;
 }finally{await fd.close();}
}
module.exports={parseDimensions,readDimensions,MAX_DIM,MAX_PREFIX};
