'use strict';
// macOS LaunchServices Spotlight last-use metadata, or a deliberately
// distinct Windows Recent shortcut *path-record* observation. Neither
// provider guesses from access time; .lnk paths are parsed without invoking
// Shell, resolving targets, executing links, or opening unrelated files.
const path=require('node:path'),fs=require('node:fs/promises'),{createHash}=require('node:crypto'),{spawn}=require('node:child_process');
const {lstatExact,handleStatExact}=require('./exact-stat'),{sameRevision,hasExactIdentity}=require('./safe-install'),{checkedParent,recheck}=require('./verified-copy');
const fail=message=>Object.assign(Error('最近使用记录：'+message),{code:'RULE_METADATA_UNAVAILABLE'});
const CLSID=Buffer.from('0114020000000000c000000000000046','hex'),MAX_LINKS=500,MAX_LINK_BYTES=256*1024;
function parsePathDate(raw){
 const text=String(raw||'').trim(),m=/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2}) ([+-]\d{2})(\d{2})$/.exec(text);
 if(!m)return null;const [y,month,d,h,minute,sec]=m.slice(1,7).map(Number),date=new Date(Date.UTC(y,month-1,d,h,minute,sec));
 if(y<1900||date.getUTCFullYear()!==y||date.getUTCMonth()!==month-1||date.getUTCDate()!==d||date.getUTCHours()!==h||date.getUTCMinutes()!==minute||date.getUTCSeconds()!==sec)return null;
 const actual=Date.parse(m[1]+'-'+m[2]+'-'+m[3]+'T'+m[4]+':'+m[5]+':'+m[6]+m[7]+':'+m[8]);return Number.isFinite(actual)?actual:null;
}
function localWinPath(value){
 if(typeof value!=='string'||!(/^[A-Za-z]:\\/.test(value))||value.length>2048||/[\x00-\x1f\x7f<>:"/|?*%]/.test(value.slice(3))||value.endsWith('\\')||value.split('\\').slice(1).some(x=>!x||x==='.'||x==='..'||/[. ]$/.test(x)))return null;
 const normalized=path.win32.normalize(value);return normalized===value?normalized:null;
}
function parseLocalLink(buffer){
 if(!Buffer.isBuffer(buffer)||buffer.length<76||buffer.length>MAX_LINK_BYTES||buffer.readUInt32LE(0)!==76||!buffer.subarray(4,20).equals(CLSID))return null;
 try{
  const flags=buffer.readUInt32LE(20);if(!(flags&2)||(flags&0x20)||(flags&0x100)||(flags&0x2000000))return null;
  let start=76;if(flags&1){if(start+2>buffer.length)return null;start+=2+buffer.readUInt16LE(start);}
  if(start+28>buffer.length)return null;
  const size=buffer.readUInt32LE(start),header=buffer.readUInt32LE(start+4),end=start+size;
  if(header!==0x1c&&header<0x24||size<header||end>buffer.length||buffer.readUInt32LE(start+8)!==1)return null;
  const volumeOffset=buffer.readUInt32LE(start+12);if(volumeOffset<header||start+volumeOffset+16>end)return null;const volumeSize=buffer.readUInt32LE(start+volumeOffset),driveType=buffer.readUInt32LE(start+volumeOffset+4);if(volumeSize<16||start+volumeOffset+volumeSize>end||![2,3,6].includes(driveType))return null;
  const read=(offset,unicode)=>{
   if(offset<header||start+offset>=end||offset>=volumeOffset&&offset<volumeOffset+volumeSize)return null;let pos=start+offset;
   if(unicode){for(let i=pos;i+1<end;i+=2)if(buffer.readUInt16LE(i)===0){const answer=buffer.subarray(pos,i).toString('utf16le');return answer.includes('\uFFFD')?null:answer;}return null;}
   const endString=buffer.indexOf(0,pos);if(endString<pos||endString>=end)return null;const bytes=buffer.subarray(pos,endString);return bytes.every(b=>b<0x80)?bytes.toString('ascii'):null;
  };
  let base,suffix;const uniBase=header>=0x24?buffer.readUInt32LE(start+28):0,uniSuffix=header>=0x24?buffer.readUInt32LE(start+32):0;
  base=uniBase?read(uniBase,true):read(buffer.readUInt32LE(start+16),false);suffix=uniSuffix?read(uniSuffix,true):read(buffer.readUInt32LE(start+24),false);
  if(base===null||suffix===null||!base||suffix&&(/^[A-Za-z]:|^\\\\/.test(suffix)||suffix.split('\\').some(x=>x==='..'||x==='.')))return null;
  return localWinPath(base+suffix);
 }catch{return null;}
}
const winKey=file=>createHash('sha256').update(path.win32.normalize(file).toLowerCase()).digest('hex');
async function readLink(file){
 const expected=await lstatExact(file);if(!expected.isFile()||expected.isSymbolicLink()||!hasExactIdentity(expected)||expected.size<76||expected.size>MAX_LINK_BYTES)return null;
 const handle=await fs.open(file,'r');try{
  if(!sameRevision(expected,await handleStatExact(handle)))return null;
  const data=Buffer.alloc(expected.size);let off=0;while(off<data.length){const {bytesRead}=await handle.read(data,off,data.length-off,off);if(!bytesRead)return null;off+=bytesRead;}
  if(!sameRevision(expected,await handleStatExact(handle))||!sameRevision(expected,await lstatExact(file)))return null;
  const target=parseLocalLink(data);return target?{key:winKey(target),time:expected.mtimeMs}:null;
 }finally{await handle.close();}
}
class RecentUsage{
 constructor({platform=process.platform,recentRoot=null,now=()=>Date.now(),macProvider=macMetadata}={}){Object.assign(this,{platform,recentRoot,now,macProvider});this.cache=null;this.inflight=null;}
 async scanWindows(){
  if(!this.recentRoot||!path.isAbsolute(this.recentRoot)||process.platform==='win32'&&!/^[A-Za-z]:\\/.test(this.recentRoot))throw fail('Windows本机Recent目录不可用');
  const root=this.recentRoot,parents=await checkedParent(path.join(root,'_')),original=await lstatExact(root);
  if(!original.isDirectory()||original.isSymbolicLink()||!hasExactIdentity(original))throw fail('Recent目录不是可靠普通目录');
  const names=(await fs.readdir(root)).filter(n=>n.toLowerCase().endsWith('.lnk'));
  if(names.length>MAX_LINKS)throw fail('Recent目录超过安全扫描上限，不猜测最近记录');
  const values=new Map();
  for(const n of names){try{const r=await readLink(path.join(root,n));if(r&&Number.isFinite(r.time)&&r.time>0&&r.time<=this.now())values.set(r.key,Math.max(values.get(r.key)||0,r.time));}catch{/* unsupported private shortcut, no result */}}
  if(!sameRevision(original,await lstatExact(root)))throw fail('Recent目录检查中改变');await recheck(parents);return values;
 }
 async windowsRecords(){
  if(this.cache&&this.now()-this.cache.at<10000){
   try{await recheck(this.cache.parents);if(sameRevision(this.cache.root,await lstatExact(this.recentRoot)))return this.cache.values;}catch{/* Root or chain changed; never reuse old evidence. */}
   this.cache=null;
  }
  if(!this.inflight)this.inflight=(async()=>{
   const parents=await checkedParent(path.join(this.recentRoot,'_')),root=await lstatExact(this.recentRoot);
   const values=await this.scanWindows();
   await recheck(parents);if(!sameRevision(root,await lstatExact(this.recentRoot)))throw fail('Recent目录检查中改变');
   this.cache={at:this.now(),values,parents,root};return values;
  })().finally(()=>this.inflight=null);
  return this.inflight;
 }
 async lookup(file,kind,expected=null){
  if(typeof file!=='string'||!path.isAbsolute(file)||path.normalize(file)!==file)throw fail('仅接受明确的本机绝对路径');
  const parents=await checkedParent(file),before=await lstatExact(file);
  if(!before.isFile()||before.isSymbolicLink()||!hasExactIdentity(before)||expected&&!sameRevision(expected,before))throw fail('仅对原始且未变化的普通文件提供证据');
  let time,provenance;
  if(kind==='mac'&&this.platform==='darwin'){time=await this.macProvider(file);provenance='macOS Spotlight LaunchServices 最近使用日期';}
  else if(kind==='windows'&&this.platform==='win32'){if(!localWinPath(file))throw fail('仅支持本机盘符路径');const canonical=await fs.realpath(file),records=await this.windowsRecords();time=Math.max(records.get(winKey(file))||0,localWinPath(canonical)?records.get(winKey(canonical))||0:0);provenance='Windows Recent快捷方式本地路径记录（快捷方式修改时间，不是实际打开时刻）';}
  else throw fail('当前平台无所选证据接口，不使用访问时间替代');
  if(!Number.isFinite(time)||time<=0||time>this.now()||!Number.isFinite(before.birthtimeMs)||before.birthtimeMs<=0||time<before.birthtimeMs||!sameRevision(before,await lstatExact(file)))throw fail('不存在可核验的当前文件最近使用记录');
  await recheck(parents);return{time,provenance};
 }
}
function macMetadata(file){return new Promise((resolve,reject)=>{
 const child=spawn('/usr/bin/mdls',['-raw','-name','kMDItemLastUsedDate',file],{stdio:['ignore','pipe','ignore']});let out='',stopped=false;const timer=setTimeout(()=>{stopped=true;child.kill();},5000);child.stdout.on('data',chunk=>{out+=chunk.toString('utf8');if(out.length>1024){stopped=true;child.kill();}});child.once('error',()=>{clearTimeout(timer);reject(fail('Spotlight接口不可用'));});child.once('close',code=>{clearTimeout(timer);if(stopped||code){reject(fail('Spotlight未返回可靠日期'));return;}resolve(parsePathDate(out));});
});}
let provider=new RecentUsage();
function configureRecentUsage(options){provider=new RecentUsage(options);}
module.exports={parsePathDate,parseLocalLink,winKey,RecentUsage,configureRecentUsage,lookupRecentUsage:async(...args)=>{try{return await provider.lookup(...args);}catch(e){if(e.code==='RULE_METADATA_UNAVAILABLE')throw e;throw fail('系统最近使用证据暂不可用');}}};
