'use strict';
const path=require('node:path'),{spawn}=require('node:child_process'),fs=require('node:fs');
const win=path.win32;
const assert=(ok,message)=>{if(!ok)throw Error('Windows 完整保管：'+message);};
const bits=s=>typeof s==='string'&&/^-?\d{1,24}$/.test(s);
function fullPath(file){
 assert(typeof file==='string'&&/^[A-Za-z]:\\/.test(file)&&win.normalize(file)===file&&file.length<=32760&&!/[\x00-\x1f<>:"|?*]/.test(file.slice(2)),'仅支持规范本地驱动器路径');
 const root=win.parse(file).root,parts=file.slice(root.length).split('\\').filter(Boolean);
 assert(parts.every(s=>s!=='.'&&s!=='..'&&!/[. ]$/.test(s)&&!/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(s)),'路径包含不可绑定名称');
 return file;
}
function proof(stat,kind='directory'){
 assert(stat?.kind===kind&&bits(stat.devExact)&&bits(stat.inoExact)&&!['0','-0'].includes(stat.inoExact)&&typeof stat.birthtimeNsExact==='string'&&/^-?\d{1,32}$/.test(stat.birthtimeNsExact)&&stat.birthtimeNsExact!=='0','对象缺精确原身份及出生时间');
 const birth=BigInt(stat.birthtimeNsExact);assert(birth%100n===0n,'出生时间精度不可确认');
 const result={dev:stat.devExact,ino:stat.inoExact,birth:String(birth/100n+116444736000000000n)};
 if(kind==='file'){assert(bits(stat.sizeExact)&&BigInt(stat.sizeExact)>=0n&&typeof stat.mtimeNsExact==='string'&&/^-?\d{1,32}$/.test(stat.mtimeNsExact)&&BigInt(stat.mtimeNsExact)%100n===0n,'文件修订精度不可确认');return {...result,kind,size:stat.sizeExact,modified:String(BigInt(stat.mtimeNsExact)/100n+116444736000000000n)};}
 return result;
}
function chainFor(file,chain){
 file=fullPath(file);const dir=win.dirname(file),root=win.parse(dir).root;
 let cur=root;const names=[root];
 for(const part of win.relative(root,dir).split('\\').filter(Boolean)){cur=win.join(cur,part);names.push(cur);}
 assert(Array.isArray(chain)&&chain.length===names.length,'完整父链缺失');
 return chain.map(({dir,st},i)=>{assert(fullPath(dir).toUpperCase()===names[i].toUpperCase(),'父链不匹配');return {dir,...proof(st)};});
}
function within(a,b){const r=win.relative(a,b);return !r||(!win.isAbsolute(r)&&r!=='..'&&!r.startsWith('..\\'));}
function movePayload(plan,preview=false,kind='directory'){
 const source=fullPath(plan.source),target=fullPath(plan.target);
 assert(!within(source,target)&&!within(target,source)&&win.basename(source)&&win.basename(target)&&win.parse(source).root.toUpperCase()===win.parse(target).root.toUpperCase()&&win.dirname(target).toUpperCase()===fullPath(plan.directory).toUpperCase(),'必须同一来源卷独占移动');
 const sourceChain=chainFor(source,plan.sourceAncestorChain),targetChain=chainFor(target,plan.targetAncestorChain),object=proof(plan.sourceProof||plan.rootProof,kind);
 assert(sourceChain.at(-1).dev===object.dev&&targetChain.at(-1).dev===object.dev,'卷身份不一致');
 return {type:preview?'preview':'move',source,target,sourceChain,targetChain,object};
}
function markerPayload(file,body,chain){
 assert(typeof body==='string'&&Buffer.byteLength(body)>0&&Buffer.byteLength(body)<=2*1024*1024,'凭据大小无效');
 return {type:'marker',file:fullPath(file),chain:chainFor(file,chain),body:Buffer.from(body,'utf8').toString('base64')};
}
function verifyPayload(file,stat,chain){return {type:'verify',file:fullPath(file),chain:chainFor(file,chain),object:proof(stat)};}
function nativeRequest(payload){
 if(process.platform!=='win32')return Promise.reject(Error('Windows 原生保管仅在实际Windows运行'));
 const command=win.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe'),script=path.join(__dirname,'platform','windows','retained-io.ps1');
 return new Promise((resolve,reject)=>{
  const encoded=Buffer.from(fs.readFileSync(script,'utf8'),'utf16le').toString('base64');
  if(encoded.length>31000)return reject(Error('Windows 原生保管程序过长'));
  const child=spawn(command,['-NoProfile','-NonInteractive','-EncodedCommand',encoded],{windowsHide:true,stdio:['pipe','pipe','pipe']});
  let out='',failure=null;const timer=setTimeout(()=>{failure=Error('Windows 原生保管超时；检查登记，不重复执行');child.kill();},60000);
  child.stdout.on('data',b=>{out=(out+b.toString('utf8')).slice(-2048);});
  child.stderr.on('data',()=>{});
  child.once('error',e=>{failure=e;});child.stdin.once('error',e=>{failure=e;});
  child.once('close',code=>{clearTimeout(timer);if(failure)return reject(failure);if(code===0&&out.trim()==='OK')return resolve();const result=/^ERR (\d+)(?: (request|chain|source|rename|verify))?$/.exec(out.trim());reject(Error('Windows 原生保管未确认（'+(result?.[1]||'未知')+(result?.[2]?' / '+result[2]:'')+'）；保留登记及现存文件'));});
  child.stdin.end(Buffer.from(JSON.stringify(payload),'utf8').toString('base64')+'\n');
 });
}
module.exports={movePayload,markerPayload,verifyPayload,moveDirectory:plan=>nativeRequest(movePayload(plan)),moveFile:plan=>nativeRequest(movePayload(plan,false,'file')),previewDirectory:plan=>nativeRequest(movePayload(plan,true)),writeMarker:(file,body,chain)=>nativeRequest(markerPayload(file,body,chain)),verifyDirectory:(file,stat,chain)=>nativeRequest(verifyPayload(file,stat,chain))};
