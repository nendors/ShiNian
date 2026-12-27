'use strict';
// Only bounded, declared single-video-track local ISO/QuickTime metadata.
// The container is not decoded; tracks with fragmented/ambiguous metadata
// are not interpreted. Apple QuickTime file format mvhd/tkhd/hdlr definitions.
const fs=require('node:fs/promises'),{constants}=require('node:fs');
const {lstatExact,handleStatExact}=require('./exact-stat'),{hasExactIdentity,sameRevision,changedError}=require('./safe-install'),{checkedParent,recheck}=require('./verified-copy');
const MAX={durationMs:1e12,width:65535,height:65535},MAX_BOXES=256;
const unknown=()=>Object.assign(Error('视频容器属性缺失、格式不支持或结构不明确，保留源项目'),{code:'RULE_METADATA_UNAVAILABLE'});
async function parseVideo(read,size){
 let boxes=0,ftyp=false,mdat=false,movie=null,tracks=null;
 async function children(start,end,visit){
  for(let off=start;off<end;){
   if(++boxes>MAX_BOXES||end-off<8)throw unknown();
   const h=await read(off,8);let length=h.readUInt32BE(0),head=8;const type=h.toString('latin1',4,8);
   if(length===1){if(end-off<16)throw unknown();let n=(await read(off+8,8)).readBigUInt64BE();if(n>BigInt(Number.MAX_SAFE_INTEGER))throw unknown();length=Number(n);head=16;}
   // A zero length top-level mdat is valid, but arbitrary nested open-ended
   // atoms cannot unambiguously prove the declared metadata structure.
   if(length===0){if(start!==0||type!=='mdat')throw unknown();length=end-off;}
   if(length<head||length>end-off)throw unknown();
   await visit(type,off+head,off+length);off+=length;
  }
 }
 async function movieHeader(start,end){
  if(end-start<4)throw unknown();const v=(await read(start,4));if(v[0]>1||v[1]||v[2]||v[3])throw unknown();
  const want=v[0]===0?100:112;if(end-start!==want)throw unknown();
  const f=await read(start,want),rate=f.readUInt32BE(v[0]===0?12:20),duration=v[0]===0?BigInt(f.readUInt32BE(16)):f.readBigUInt64BE(24);
  if(!rate||duration===0n||duration===(v[0]===0?0xffffffffn:0xffffffffffffffffn))throw unknown();
  const ms=duration*1000n/BigInt(rate);if(ms>BigInt(MAX.durationMs))throw unknown();
  return {rate,duration,ms:Number(ms)};
 }
 async function trackHeader(start,end){
  if(end-start<4)throw unknown();const v=await read(start,4);if(v[0]>1)throw unknown();
  const want=v[0]===0?84:96;if(end-start!==want)throw unknown();
  const f=await read(start,want),id=f.readUInt32BE(v[0]===0?12:20),duration=v[0]===0?BigInt(f.readUInt32BE(20)):f.readBigUInt64BE(28);
  if(!id||duration===(v[0]===0?0xffffffffn:0xffffffffffffffffn))throw unknown();
  return {id,duration,enabled:!!(v[3]&1),width:f.readUInt32BE(want-8),height:f.readUInt32BE(want-4)};
 }
 async function track(start,end){
  let head=null,handler=null,media=false;
  await children(start,end,async(type,a,b)=>{
   if(type==='tkhd'){if(head)throw unknown();head=await trackHeader(a,b);}
   else if(type==='mdia'){
    if(media)throw unknown();media=true;
    await children(a,b,async(t,c,d)=>{if(t==='hdlr'){
     if(handler!==null||d-c<24)throw unknown();
     const h=await read(c,12);if(h[0]||h[1]||h[2]||h[3])throw unknown();handler=h.toString('latin1',8,12);
    }});
   }
  });
  if(!head||!handler||!media)throw unknown();return {...head,handler};
 }
 await children(0,size,async(type,a,b)=>{
  if(type==='ftyp'){if(ftyp||b-a<8||(b-a-8)%4)throw unknown();ftyp=true;}
  else if(type==='mdat'){if(b>a)mdat=true;}
  else if(type==='moof'||type==='mfra'||type==='sidx')throw unknown();
  else if(type==='moov'){
   if(tracks)throw unknown();tracks=[];
   await children(a,b,async(t,c,d)=>{
    if(t==='mvhd'){if(movie)throw unknown();movie=await movieHeader(c,d);}
    else if(t==='trak'){if(tracks.length>=32)throw unknown();tracks.push(await track(c,d));}
    else if(['mvex','cmov','rmra'].includes(t))throw unknown();
   });
  }
 });
 if(!ftyp||!mdat||!movie||!tracks||new Set(tracks.map(t=>t.id)).size!==tracks.length)throw unknown();
 const video=tracks.filter(t=>t.handler==='vide');if(video.length!==1||!video[0].enabled||!video[0].duration||video[0].duration>movie.duration)throw unknown();
 const {width,height}=video[0];if(!width||!height||width%65536||height%65536)throw unknown();
 return {format:'iso-video',durationMs:movie.ms,width:width/65536,height:height/65536,decoded:false};
}
async function readProperties(file,expected){
 const parents=await checkedParent(file),before=await lstatExact(file);
 if(!before.isFile()||before.isSymbolicLink()||!Number.isSafeInteger(before.size)||before.size<100||!hasExactIdentity(expected)||!hasExactIdentity(before)||!['sizeExact','mtimeNsExact','ctimeNsExact'].every(k=>typeof expected[k]==='string')||!sameRevision(expected,before))throw unknown();
 const handle=await fs.open(file,constants.O_RDONLY|(process.platform==='win32'?0:constants.O_NOFOLLOW));
 try{
  if(!sameRevision(before,await handleStatExact(handle)))throw changedError(file);
  let budget=16*1024;
  const read=async(offset,length)=>{if(!Number.isSafeInteger(offset)||offset<0||!Number.isInteger(length)||length<1||length>budget||offset+length>before.size)throw unknown();budget-=length;const b=Buffer.alloc(length);let done=0;while(done<length){const {bytesRead}=await handle.read(b,done,length-done,offset+done);if(!bytesRead)throw unknown();done+=bytesRead;}return b;};
  const result=await parseVideo(read,before.size);
  if(!sameRevision(before,await handleStatExact(handle))||!sameRevision(before,await lstatExact(file)))throw changedError(file);await recheck(parents);return result;
 }finally{await handle.close();}
}
module.exports={parseVideo,readProperties,MAX,MAX_BOXES};
