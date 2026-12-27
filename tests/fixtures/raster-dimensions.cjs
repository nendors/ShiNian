'use strict';
// Tiny, original synthetic grayscale/uncompressed raster fixtures only.
function bmp(width=2,height=2,{topDown=false,depth=24}={}){
 const stride=Math.ceil(width*depth/32)*4,size=stride*height,b=Buffer.alloc(54+size);
 b.write('BM');b.writeUInt32LE(b.length,2);b.writeUInt32LE(54,10);b.writeUInt32LE(40,14);
 b.writeInt32LE(width,18);b.writeInt32LE(topDown?-height:height,22);b.writeUInt16LE(1,26);b.writeUInt16LE(depth,28);b.writeUInt32LE(size,34);
 b.fill(72,54);return b;
}
function tiff(width=2,height=2,{little=true,multiStrip=false,ifd=8}={}){
 const short=(b,x,at)=>little?b.writeUInt16LE(x,at):b.writeUInt16BE(x,at),
 long=(b,x,at)=>little?b.writeUInt32LE(x,at):b.writeUInt32BE(x,at);
 const count=9,end=ifd+2+count*12+4,stripCount=multiStrip?height:1;
 const raw=Buffer.alloc(end+ (multiStrip?stripCount*8:0)+width*height);
 const pixels=end+(multiStrip?stripCount*8:0);
 raw.write(little?'II':'MM');short(raw,42,2);long(raw,ifd,4);short(raw,count,ifd);
 const fields=[[256,4,1,width],[257,4,1,height],[258,3,1,8],[259,3,1,1],[262,3,1,1],[273,4,stripCount,multiStrip?end:pixels],[277,3,1,1],[278,4,1,multiStrip?1:height],[279,4,stripCount,multiStrip?end+4*stripCount:width*height]];
 for(const [i,[tag,type,n,value]] of fields.entries()){const at=ifd+2+i*12;short(raw,tag,at);short(raw,type,at+2);long(raw,n,at+4);(type===3?short:long)(raw,value,at+8);}
 if(multiStrip)for(let i=0;i<stripCount;i++){long(raw,pixels+i*width,end+4*i);long(raw,width,end+4*stripCount+4*i);}
 raw.fill(72,pixels);return raw;
}
module.exports={bmp,tiff};
