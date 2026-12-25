const fs=require('node:fs/promises');
const path=require('node:path');
const {loadImage,createCanvas}=require('@napi-rs/canvas');
async function build(){
  const root=path.resolve(__dirname,'..'),source=await loadImage(path.join(root,'assets/icon.png')),sizes=[16,24,32,48,64,128,256],frames=[];
  for(const size of sizes){const canvas=createCanvas(size,size);canvas.getContext('2d').drawImage(source,0,0,size,size);frames.push(canvas.toBuffer('image/png'));}
  const header=Buffer.alloc(6+16*frames.length);header.writeUInt16LE(1,2);header.writeUInt16LE(frames.length,4);let offset=header.length;
  frames.forEach((frame,index)=>{const start=6+index*16;header[start]=sizes[index]===256?0:sizes[index];header[start+1]=header[start];header.writeUInt16LE(1,start+4);header.writeUInt16LE(32,start+6);header.writeUInt32LE(frame.length,start+8);header.writeUInt32LE(offset,start+12);offset+=frame.length;});
  await fs.writeFile(path.join(root,'assets/icon.ico'),Buffer.concat([header,...frames]));console.log('Built assets/icon.ico (16–256 px)');
}
build().catch(error=>{console.error(error);process.exitCode=1;});
