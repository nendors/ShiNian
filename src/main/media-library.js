'use strict';
// Content-checked local library intake. This is not an API call to Photos,
// Music, TV or another media catalogue; the verified copy is the only effect.
const path=require('node:path'),native=require('node:fs/promises'),{constants}=require('node:fs');
const {lstatExact,handleStatExact}=require('./exact-stat'),{sameRevision,changedError}=require('./safe-install'),{checkedParent,recheck}=require('./verified-copy'),{identify}=require('./file-kind');
const EXT={photo:{'.png':'png','.jpg':'jpeg','.jpeg':'jpeg','.gif':'gif','.webp':'webp'},music:{'.wav':'wav','.flac':'flac','.mp3':'mp3','.ogg':'ogg','.opus':'ogg','.m4a':'iso-audio','.m4b':'iso-audio'},video:{'.mp4':'iso-video','.m4v':'iso-video','.mov':'iso-video'}};
function invalid(){throw Object.assign(Error('媒体扩展名与可核验文件头或媒体轨道不符，不导入'),{code:'MEDIA_KIND_MISMATCH'});}
async function inspectIso(read,size){
 let boxes=0,hasMedia=false,hasFtyp=false,video=false,audio=false;
 async function walk(start,end,stack){
  for(let offset=start;offset<end;){
   if(++boxes>4096||end-offset<8)invalid();
   const head=await read(offset,Math.min(16,end-offset));let length=head.readUInt32BE(0),header=8;const type=head.toString('ascii',4,8);
   if(length===1){if(head.length<16)invalid();const big=head.readBigUInt64BE(8);if(big>BigInt(Number.MAX_SAFE_INTEGER))invalid();length=Number(big);header=16;}
   else if(length===0)length=end-offset;
   if(length<header||length>end-offset)invalid();
   const data=offset+header,limit=offset+length,where=stack.join('/');
   if(!where&&type==='ftyp'&&length>=header+8)hasFtyp=true;
   if(!where&&type==='mdat'&&length>header)hasMedia=true;
   if((!where&&type==='moov')||(where==='moov'&&type==='trak')||(where==='moov/trak'&&type==='mdia'))await walk(data,limit,[...stack,type]);
   if(where==='moov/trak/mdia'&&type==='hdlr'&&limit-data>=12){const h=await read(data,12),kind=h.toString('ascii',8,12);if(kind==='vide')video=true;if(kind==='soun')audio=true;}
   offset=limit;
  }
 }
 await walk(0,size,[]);if(!hasMedia||(!video&&!audio))invalid();return {video,audio,hasFtyp};
}
function frame(header){
 if(header.length<4||header[0]!==255||(header[1]&0xe0)!==0xe0)return null;
 const version=(header[1]>>3)&3,layer=(header[1]>>1)&3,rateIndex=(header[2]>>2)&3,bitIndex=header[2]>>4;
 if(version===1||layer!==1||rateIndex===3||bitIndex===0||bitIndex===15)return null;
 const base=[44100,48000,32000][rateIndex],rate=version===3?base:version===2?base/2:base/4,bitrate=(version===3?[0,32,40,48,56,64,80,96,112,128,160,192,224,256,320]:[0,8,16,24,32,40,48,56,64,80,96,112,128,144,160])[bitIndex];
 return {version,rate,length:Math.floor((version===3?144:72)*bitrate*1000/rate)+((header[2]>>1)&1)};
}
async function verifyAudio(format,head,read,size){
 if(format==='wav'){
  if(head.length<12||head.toString('ascii',0,4)!=='RIFF'||head.toString('ascii',8,12)!=='WAVE')invalid();
  const end=head.readUInt32LE(4)+8;if(end>size||end<20)invalid();let fmt=false,data=false,count=0;
  for(let pos=12;pos<end;){if(++count>1024||end-pos<8)invalid();const h=await read(pos,8),n=h.readUInt32LE(4),next=pos+8+n+(n%2);if(next>end)invalid();
   if(h.toString('ascii',0,4)==='fmt '){if(n<16)invalid();const f=await read(pos+8,16);fmt=f.readUInt16LE(0)>0&&f.readUInt16LE(2)>0&&f.readUInt32LE(4)>0&&f.readUInt16LE(12)>0;}
   if(h.toString('ascii',0,4)==='data'&&n>0)data=true;pos=next;
  }if(!fmt||!data)invalid();return;
 }
 if(format==='flac'){if(head.length<42||head.toString('ascii',0,4)!=='fLaC'||(head[4]&0x7f)!==0||head.readUIntBE(5,3)!==34||((head[18]<<12)|(head[19]<<4)|(head[20]>>4))===0||size<=42)invalid();return;}
 if(format==='mp3'){
  let start=0;if(head.length>=10&&head.toString('ascii',0,3)==='ID3'){if([head[6],head[7],head[8],head[9]].some(v=>v>127))invalid();start=10+((head[6]<<21)|(head[7]<<14)|(head[8]<<7)|head[9])+((head[3]===4&&head[5]&16)?10:0);if(start>16*1024*1024)invalid();}
  const first=frame(await read(start,4));if(!first)invalid();const second=frame(await read(start+first.length,4));if(!second||first.version!==second.version||first.rate!==second.rate||start+first.length+second.length>size)invalid();return;
 }
 if(format==='ogg'){
  if(head.length<27||head.toString('ascii',0,4)!=='OggS'||head[4]!==0||!(head[5]&2)||!head[26])invalid();const table=await read(27,head[26]),payload=27+head[26],length=table.reduce((a,b)=>a+b,0);if(length<8||payload+length>size)invalid();const marker=await read(payload,8);if(marker.toString('ascii',0,8)!=='OpusHead'&&marker.subarray(0,7).compare(Buffer.from([1,118,111,114,98,105,115]))!==0)invalid();return;
 }
 invalid();
}
async function verifyPhoto(format,head,read,size){
 if(identify(head)!==format)invalid();
 if(format==='png'){if(head.length<33||head.readUInt32BE(8)!==13||head.toString('ascii',12,16)!=='IHDR'||!head.readUInt32BE(16)||!head.readUInt32BE(20)||size<45)invalid();const last=await read(size-12,12);if(last.readUInt32BE(0)!==0||last.toString('ascii',4,8)!=='IEND')invalid();}
 else if(format==='jpeg'){if(size<4||!(await read(size-2,2)).equals(Buffer.from([255,217])))invalid();}
 else if(format==='gif'){if(head.length<13||!head.readUInt16LE(6)||!head.readUInt16LE(8)||(await read(size-1,1))[0]!==59)invalid();}
 else if(format==='webp'){if(head.length<20||head.readUInt32LE(4)+8!==size||!['VP8 ','VP8L','VP8X'].includes(head.toString('ascii',12,16)))invalid();}
}
async function verifyMedia(file,kind){
 const ext=path.extname(file).toLowerCase(),format=EXT[kind]?.[ext];if(!format)invalid();
 const parents=await checkedParent(file),before=await lstatExact(file);if(!before.isFile()||before.isSymbolicLink()||!Number.isSafeInteger(before.size)||before.size<4)invalid();
 const handle=await native.open(file,constants.O_RDONLY|(process.platform==='win32'?0:constants.O_NOFOLLOW));
 try{
  if(!sameRevision(before,await handleStatExact(handle)))throw changedError(file);
  let totalRead=0;
  const read=async(offset,length)=>{if(!Number.isSafeInteger(offset)||!Number.isInteger(length)||offset<0||length<0||offset+length>before.size||(totalRead+=length)>2*1024*1024)invalid();const b=Buffer.alloc(length);let got=0;while(got<length){const {bytesRead}=await handle.read(b,got,length-got,offset+got);if(!bytesRead)invalid();got+=bytesRead;}return b;};
  const head=await read(0,Math.min(before.size,64));let detail='file-header';
  if(kind==='photo'){await verifyPhoto(format,head,read,before.size);detail='image-structure';}
  else if(format.startsWith('iso-')){const info=await inspectIso(read,before.size);if((ext!=='.mov'&&!info.hasFtyp)||(kind==='music'&&(!info.audio||info.video))||(kind==='video'&&!info.video))invalid();detail=info.audio&&info.video?'audio+video-track':info.video?'video-track':'audio-track';}
  else await verifyAudio(format,head,read,before.size);
  if(!sameRevision(before,await handleStatExact(handle))||!sameRevision(before,await lstatExact(file)))throw changedError(file);await recheck(parents);
  return {kind,format,evidence:detail,decoded:false};
 }finally{await handle.close();}
}
module.exports={verifyMedia,EXT};
