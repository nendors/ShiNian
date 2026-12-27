'use strict';
// Local container metadata only. The WAV samples are never read; native
// FLAC STREAMINFO provides declared totals, not decoded/verified duration.
// References: Microsoft RIFF/WAVEFORMATEX; RFC 9639 section 8.
const fs=require('node:fs/promises'),{constants}=require('node:fs');
const {lstatExact,handleStatExact}=require('./exact-stat'),{hasExactIdentity,sameRevision,changedError}=require('./safe-install'),{checkedParent,recheck}=require('./verified-copy');
const MAX={durationMs:1e12,sampleRate:1048575,channels:32,bitDepth:32},MAX_HEADERS=128;
const unavailable=()=>Object.assign(Error('音频容器属性缺失、格式不支持或结构异常，保留源项目'),{code:'RULE_METADATA_UNAVAILABLE'});
function properties(format,rate,channels,depth,frames){
 const durationMs=Math.floor(frames*1000/rate);
 const result={format,sampleRate:rate,channels,bitDepth:depth,durationMs,decoded:false};
 if(!Number.isSafeInteger(frames)||frames<1||Object.entries(MAX).some(([key,max])=>!Number.isSafeInteger(result[key])||result[key]<(key==='durationMs'?0:1)||result[key]>max))throw unavailable();
 return result;
}
async function parseWave(read,size){
 if(size<44||size>0xffffffff+8)throw unavailable();
 const head=await read(0,12);if(head.toString('latin1',0,4)!=='RIFF'||head.toString('latin1',8,12)!=='WAVE'||head.readUInt32LE(4)+8!==size)throw unavailable();
 let fmt=null,data=null,at=12,count=0;
 while(at<size){
  if(++count>MAX_HEADERS||at+8>size)throw unavailable();
  const h=await read(at,8),kind=h.toString('latin1',0,4),n=h.readUInt32LE(4),start=at+8,end=start+n+(n&1);
  if(end>size)throw unavailable();
  if(kind==='fmt '){
   if(fmt||data!==null||![16,18].includes(n))throw unavailable();
   const f=await read(start,n),tag=f.readUInt16LE(0),channels=f.readUInt16LE(2),rate=f.readUInt32LE(4),byteRate=f.readUInt32LE(8),align=f.readUInt16LE(12),depth=f.readUInt16LE(14);
   if(![1,3].includes(tag)||tag===3&&depth!==32||tag===1&&![8,16,24,32].includes(depth)||n===18&&f.readUInt16LE(16)!==0||!channels||channels>32||!rate||rate>MAX.sampleRate||align!==channels*depth/8||byteRate!==rate*align)throw unavailable();
   fmt={channels,rate,align,depth};
  }else if(kind==='data'){
   if(!fmt||data!==null||!n||n%fmt.align)throw unavailable();
   data=n;
  }else if(kind==='RIFF'||kind==='LIST'){
   // Reject nested wavl audio; normal LIST metadata can be skipped only
   // when the bounded list type identifies it as INFO or adtl.
   if(kind==='RIFF'||n<4||!['INFO','adtl'].includes((await read(start,4)).toString('latin1')))throw unavailable();
  }
  at=end;
 }
 if(at!==size||!fmt||data===null)throw unavailable();
 return properties('wav',fmt.rate,fmt.channels,fmt.depth,data/fmt.align);
}
async function parseFlac(read,size){
 if(size<48||(await read(0,4)).toString('latin1')!=='fLaC')throw unavailable();
 let at=4,meta=null,count=0,last=false;
 while(!last){
  if(++count>MAX_HEADERS||at+4>size)throw unavailable();
  const h=await read(at,4),type=h[0]&127,n=h.readUIntBE(1,3),start=at+4;
  last=!!(h[0]&128);if(type>6||start+n>size)throw unavailable();
  if(count===1){
   if(type!==0||n!==34)throw unavailable();const f=await read(start,34),minBlock=f.readUInt16BE(0),maxBlock=f.readUInt16BE(2),minFrame=f.readUIntBE(4,3),maxFrame=f.readUIntBE(7,3);
   const packed=f.readBigUInt64BE(10),rate=Number(packed>>44n),channels=Number((packed>>41n)&7n)+1,depth=Number((packed>>36n)&31n)+1,frames=Number(packed&0xfffffffffn);
   if(minBlock<16||maxBlock<minBlock||minFrame&&maxFrame&&maxFrame<minFrame||depth<4)throw unavailable();
   meta=properties('flac',rate,channels,depth,frames);
  }else if(type===0)throw unavailable();
  at=start+n;
 }
 if(!meta||at+6>size)throw unavailable();
 const sync=await read(at,2);if(sync[0]!==0xff||(sync[1]&0xfe)!==0xf8)throw unavailable();
 return meta;
}
async function readProperties(file,expected){
 const parents=await checkedParent(file),before=await lstatExact(file);
 if(!before.isFile()||before.isSymbolicLink()||!Number.isSafeInteger(before.size)||before.size<44||!hasExactIdentity(expected)||!hasExactIdentity(before)||!['sizeExact','mtimeNsExact','ctimeNsExact'].every(k=>typeof expected[k]==='string')||!sameRevision(expected,before))throw unavailable();
 const handle=await fs.open(file,constants.O_RDONLY|(process.platform==='win32'?0:constants.O_NOFOLLOW));
 try{
  if(!sameRevision(before,await handleStatExact(handle)))throw changedError(file);
  let budget=4096;
  const read=async(offset,length)=>{if(!Number.isSafeInteger(offset)||offset<0||length<1||length>budget||offset+length>before.size)throw unavailable();budget-=length;const b=Buffer.alloc(length);let done=0;while(done<length){const {bytesRead}=await handle.read(b,done,length-done,offset+done);if(!bytesRead)throw unavailable();done+=bytesRead;}return b;};
  const magic=(await read(0,4)).toString('latin1'),result=magic==='RIFF'?await parseWave(read,before.size):magic==='fLaC'?await parseFlac(read,before.size):null;
  if(!result)throw unavailable();if(!sameRevision(before,await handleStatExact(handle))||!sameRevision(before,await lstatExact(file)))throw changedError(file);await recheck(parents);
  return result;
 }finally{await handle.close();}
}
module.exports={readProperties,parseWave,parseFlac,MAX,MAX_HEADERS};
