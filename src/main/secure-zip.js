'use strict';
// Bounded ZIP support. Validate original central and local headers BEFORE
// JSZip normalizes names; never trust an archive's declared decompressed size.
const {fs,handleStatExact}=require('./exact-stat'),native=require('node:fs'),path=require('node:path');
const {Transform}=require('node:stream'),{pipeline}=require('node:stream/promises'),{crc32}=require('node:zlib'),{createHash}=require('node:crypto');
const JSZip=require('jszip'),{sameRevision,sameIdentity}=require('./safe-install');
const {isRecoveryName}=require('./temporary-files'),{syncPrivateName}=require('./sync-protection');
const MAX_ENTRIES=10000,MAX_FILE=32*1024*1024,MAX_TOTAL=128*1024*1024,MAX_ARCHIVE=160*1024*1024,MAX_RATIO=200;
const invalid=message=>Object.assign(Error('ZIP 安全检查：'+message),{code:'UNSAFE_ZIP'});
function nameParts(name){
 if(typeof name!=='string'||!name||name.length>1024||name.startsWith('/')||name.includes('\\')||/[\x00-\x1f]/.test(name))throw invalid('路径不安全');
 const directory=name.endsWith('/'),parts=name.replace(/\/$/,'').split('/');
 if(parts.length>32||parts.some(p=>isRecoveryName(p)||require('./temporary-files').isGraphName(p)||syncPrivateName(p)||!p||p==='.'||p==='..'||p.length>240||/[<>:"|?*]/.test(p)||/[. ]$/.test(p)||/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(p)))throw invalid('绝对路径、穿越路径或不兼容文件名');
 return{parts,directory,key:parts.map(p=>p.normalize('NFC').toLowerCase()).join('/')};
}
function inspectZip(buffer){
 if(!Buffer.isBuffer(buffer)||buffer.length<22||buffer.length>MAX_ARCHIVE)throw invalid('压缩包大小超限或格式无效');
 let end=-1;for(let i=buffer.length-22;i>=Math.max(0,buffer.length-65557);i--)if(buffer.readUInt32LE(i)===0x06054b50&&i+22+buffer.readUInt16LE(i+20)===buffer.length){end=i;break;}
 if(end<0)throw invalid('缺少有效中央目录');
 const count=buffer.readUInt16LE(end+10),size=buffer.readUInt32LE(end+12),offset=buffer.readUInt32LE(end+16);
 if(buffer.readUInt16LE(end+4)||buffer.readUInt16LE(end+6)||buffer.readUInt16LE(end+8)!==count||count>MAX_ENTRIES||offset+size!==end)throw invalid('不支持分卷、ZIP64、超限或不完整的中央目录');
 let pos=offset,total=0;const entries=[],names=new Map(),ranges=[];
 for(let i=0;i<count;i++){
  if(pos+46>end||buffer.readUInt32LE(pos)!==0x02014b50)throw invalid('中央目录记录损坏');
  const flags=buffer.readUInt16LE(pos+8),method=buffer.readUInt16LE(pos+10),crc=buffer.readUInt32LE(pos+16),compressed=buffer.readUInt32LE(pos+20),uncompressed=buffer.readUInt32LE(pos+24);
  const n=buffer.readUInt16LE(pos+28),extra=buffer.readUInt16LE(pos+30),comment=buffer.readUInt16LE(pos+32),attrs=buffer.readUInt32LE(pos+38),local=buffer.readUInt32LE(pos+42),next=pos+46+n+extra+comment;
  if(!n||next>end||buffer.readUInt16LE(pos+34)||flags&~0x080e||![0,8].includes(method)||compressed>MAX_ARCHIVE||uncompressed>MAX_FILE||method===0&&compressed!==uncompressed)throw invalid('加密/未知方法、分卷或条目大小不支持');
  total+=uncompressed;if(total>MAX_TOTAL||uncompressed>Math.max(1,compressed)*MAX_RATIO)throw invalid('解压总量或压缩比超出限制');
  const raw=buffer.subarray(pos+46,pos+46+n);if(!(flags&0x0800)&&raw.some(b=>b>127))throw invalid('非UTF-8文件名不支持，避免错误解码');
  let name;try{name=new TextDecoder('utf-8',{fatal:true}).decode(raw);}catch{throw invalid('文件名编码无效');}
  const info=nameParts(name),mode=(attrs>>>16)&0xf000;
  if(![0,0x8000,0x4000].includes(mode)||mode===0x4000&&!info.directory||mode===0x8000&&info.directory||info.directory&&(uncompressed!==0||crc!==0))throw invalid('链接、特殊文件或目录属性无效');
  if(names.has(info.key))throw invalid('重复、大小写或Unicode冲突路径');names.set(info.key,info.directory);
  if(local+30>offset||buffer.readUInt32LE(local)!==0x04034b50)throw invalid('本地文件头损坏');
  const ln=buffer.readUInt16LE(local+26),le=buffer.readUInt16LE(local+28),start=local+30+ln+le,finish=start+compressed;
  if(ln!==n||start>offset||finish>offset||!buffer.subarray(local+30,local+30+ln).equals(raw)||buffer.readUInt16LE(local+6)!==flags||buffer.readUInt16LE(local+8)!==method)throw invalid('本地与中央目录记录不一致');
  if(!(flags&8)&&(buffer.readUInt32LE(local+14)!==crc||buffer.readUInt32LE(local+18)!==compressed||buffer.readUInt32LE(local+22)!==uncompressed))throw invalid('本地与中央目录大小/CRC不一致');
  ranges.push([local,finish]);entries.push({name,...info,crc,compressed,uncompressed});pos=next;
 }
 if(pos!==end)throw invalid('中央目录长度不一致');
 ranges.sort((a,b)=>a[0]-b[0]);for(let i=1;i<ranges.length;i++)if(ranges[i][0]<ranges[i-1][1])throw invalid('本地文件记录重叠');
 for(const entry of entries)for(let n=1;n<entry.parts.length;n++){const parent=entry.parts.slice(0,n).map(p=>p.normalize('NFC').toLowerCase()).join('/');if(names.get(parent)===false)throw invalid('文件与父目录路径冲突');}
 return {entries,total};
}
async function openZip(buffer){const meta=inspectZip(buffer),zip=await JSZip.loadAsync(buffer,{createFolders:false});const actual=Object.keys(zip.files);if(actual.length!==meta.entries.length||meta.entries.some(e=>!zip.files[e.name]||zip.files[e.name].dir!==e.directory))throw invalid('解码后条目与原始清单不一致');return{...meta,zip};}
async function streamEntry(zip,entry,output){
 let size=0,crc=0;const hash=createHash('sha256');
 const verifier=new Transform({transform(chunk,_,done){size+=chunk.length;if(size>entry.uncompressed||size>MAX_FILE)return done(invalid('实际解压大小超过已审查声明'));crc=crc32(chunk,crc);hash.update(chunk);done(null,chunk);}});
 await pipeline(zip.files[entry.name].nodeStream(),verifier,output);
 if(size!==entry.uncompressed||(crc>>>0)!==entry.crc)throw invalid('实际字节数或CRC校验失败');
 return hash.digest('hex');
}
async function readBounded(file,max){
 const before=await fs.lstat(file);if(!before.isFile()||before.isSymbolicLink()||before.size>max)throw invalid('输入不是普通文件或大小超限');
 const handle=await fs.open(file,'r');try{const current=await handleStatExact(handle);if(!sameRevision(before,current))throw invalid('输入已变更');const b=Buffer.alloc(current.size);let offset=0;while(offset<b.length){const {bytesRead}=await handle.read(b,offset,b.length-offset,offset);if(!bytesRead)throw invalid('输入提前结束');offset+=bytesRead;}if(!sameRevision(before,await handleStatExact(handle))||!sameRevision(before,await fs.lstat(file)))throw invalid('输入读取期间变更');return b;}finally{await handle.close();}
}
async function createZip(input,output,progress=()=>{}){
 const fst=await fs.lstat(input);if(fst.isSymbolicLink()||(!fst.isFile()&&!fst.isDirectory()))throw invalid('仅支持普通文件及目录');
 const zip=new JSZip(),expected=new Map(),directoryStates=[];let total=0,count=0;
 async function visit(file,name){
  if(++count>MAX_ENTRIES)throw invalid('条目超过10000上限');const st=await fs.lstat(file);
  if(st.isSymbolicLink()||st.devExact!==fst.devExact||(!st.isFile()&&!st.isDirectory()))throw invalid('目录含链接、特殊文件或跨卷入口');
  if(process.platform==='win32'&&(await require('./windows-streams').listNamedStreams(file)).length)throw invalid('ZIP格式不保留完整Windows附加数据流，保留原件，禁止生成不完整归档');
  if(['darwin','linux'].includes(process.platform)&&require('./posix-xattrs').list(file).length)throw invalid('ZIP格式不保留完整POSIX扩展属性，保留原件，禁止生成不完整归档');
  if(st.isDirectory()){
   nameParts(name+'/');zip.file(name+'/',null,{dir:true,createFolders:false});directoryStates.push([file,st]);expected.set(name+'/',null);
   for await(const e of await fs.opendir(file))await visit(path.join(file,e.name),name+'/'+e.name);
  }else{
   nameParts(name);if(st.size>MAX_FILE||total+st.size>MAX_TOTAL)throw invalid('文件或总量超限');const bytes=await readBounded(file,MAX_FILE);total+=bytes.length;expected.set(name,createHash('sha256').update(bytes).digest('hex'));zip.file(name,bytes,{createFolders:false});
  }
  if(count%32===0)progress('正在准备ZIP压缩…',{phase:'verification',processed:count,total:null});
 }
 await visit(input,path.basename(input));for(const [file,st]of directoryStates)if(!sameRevision(st,await fs.lstat(file)))throw invalid('压缩时目录发生变化');
 let buffer=await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE',platform:'UNIX'},()=>progress('正在本机压缩ZIP…',{phase:'verification'}));
 let checked;try{checked=await openZip(buffer);}catch(e){if(!/压缩比/.test(e.message))throw e;buffer=await zip.generateAsync({type:'nodebuffer',compression:'STORE',platform:'UNIX'});checked=await openZip(buffer);}
 const {Writable}=require('node:stream');
 for(const e of checked.entries)if(!e.directory){
  const actual=await streamEntry(checked.zip,e,new Writable({write(_c,_enc,done){done();}}));if(actual!==expected.get(e.name))throw invalid('生成包内容与源不一致');
 }
 if(checked.entries.length!==expected.size)throw invalid('生成包条目数量不一致');
 const handle=await fs.open(output,'wx',0o600);try{await handle.writeFile(buffer);await handle.sync();}finally{await handle.close();}
 return{entries:checked.entries.length,bytes:total,archiveBytes:buffer.length};
}
async function extractZip(input,output,progress=()=>{}){
 const buffer=await readBounded(input,MAX_ARCHIVE),checked=await openZip(buffer);
 await fs.mkdir(output,{mode:0o700});const root=await fs.lstat(output);
 const guard=async dir=>{if(!sameIdentity(root,await fs.lstat(output)))throw invalid('私有解压根发生变化');let p=output;for(const part of path.relative(output,dir).split(path.sep).filter(Boolean)){p=path.join(p,part);const st=await fs.lstat(p);if(st.isSymbolicLink()||!st.isDirectory()||st.devExact!==root.devExact)throw invalid('解压路径出现链接或跨卷');}};
 async function ensureDir(dir){let current=output;await guard(current);for(const part of path.relative(output,dir).split(path.sep).filter(Boolean)){await guard(current);current=path.join(current,part);try{await fs.mkdir(current,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}await guard(current);}}
 let count=0;
 for(const entry of checked.entries){
  const target=path.join(output,...entry.parts),parent=path.dirname(target);await ensureDir(parent);
  if(entry.directory){await ensureDir(target);}
  else{await streamEntry(checked.zip,entry,native.createWriteStream(target,{flags:'wx',mode:0o600}));await guard(parent);}
  if(++count%16===0)progress('正在安全解压并核验内容…',{phase:'verification',processed:count,total:checked.entries.length});
 }
 return{entries:checked.entries.length,bytes:checked.total,archiveBytes:buffer.length};
}
module.exports={inspectZip,createZip,extractZip,MAX_ENTRIES,MAX_FILE,MAX_TOTAL,MAX_ARCHIVE};
