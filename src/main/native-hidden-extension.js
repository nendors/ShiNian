'use strict';
// Native per-file Finder extension visibility; neither renames the file
// nor adjusts Finder-wide preferences. No raw xattr bytes enter history.
const path=require('node:path'),{execFile}=require('node:child_process'),run=require('node:util').promisify(execFile),{lstatExact}=require('./exact-stat');
const {sameContentRevision,sameRevision,hasExactIdentity}=require('./safe-install'),{fingerprint}=require('./undo'),{checkedParent,recheck}=require('./verified-copy'),xattrs=require('./posix-xattrs');
const fail=message=>Object.assign(Error('Finder扩展名属性：'+message),{code:'HIDDEN_EXTENSION_FAILED'}),finder=Buffer.from('com.apple.FinderInfo').toString('hex');
function intentOf(st,hash,desired){if(!st.isFile()||st.isSymbolicLink()||!hasExactIdentity(st)||typeof desired!=='boolean'||!/^[a-f0-9]{64}$/i.test(hash))throw fail('输入不是可核验普通文件');return {kind:'file',devExact:st.devExact,inoExact:st.inoExact,sizeExact:st.sizeExact,mtimeNsExact:st.mtimeNsExact,ctimeNsExact:st.ctimeNsExact,mode:st.mode,fingerprint:hash,desired};}
async function invoke(file,st,opts){
 if(process.platform!=='darwin')throw fail('只支持真实macOS，其他系统不修改全局显示设置');
 const helper=path.join(__dirname,'platform/macos/hidden-extension'),helperStat=await lstatExact(helper);if(!helperStat.isFile()||helperStat.isSymbolicLink())throw fail('原生辅助程序不可核验');
 const args=[opts?'set':'get',file,st.devExact,st.inoExact,st.sizeExact,st.mtimeNsExact,st.ctimeNsExact,String(st.mode)];if(opts)args.push(opts.before?'1':'0',opts.desired?'1':'0',opts.restoreAbsent?'1':'0');
 let output;try{output=(await run(helper,args,{timeout:15000,maxBuffer:4096})).stdout.trim();}catch(error){const reason=String(error?.stderr||'').trim();throw fail('原生操作未确认'+(/^\d+$/.test(reason)?'（'+reason+'）':'')+'，保留实际文件，不自动重试');}
 const m=/^([01])\|([01])\|([01])\|([01])$/.exec(output);if(!m)throw fail('原生读取证据无效');return {before:m[1]==='1',after:m[2]==='1',beforePresent:m[3]==='1',afterPresent:m[4]==='1'};
}
async function evidence(file,st){let bytes;const hash=await fingerprint(file,(_name,digest)=>{bytes=digest;});const attrs=(await xattrs.attributeProof(file,st)).filter(x=>x.name!==finder);if(!bytes||!sameRevision(st,await lstatExact(file)))throw fail('核验期间文件变化');return {hash,bytes,attrs};}
async function applyHiddenExtension(file,intent,{requireExactRevision=false,restoreAbsent=false,expectedFingerprint=null}={}){
 if(process.platform!=='darwin')throw fail('当前系统不支持原生Finder扩展名属性');
 if(!path.extname(file)||path.extname(file)==='.'||path.basename(file).startsWith('.'))throw fail('普通有扩展名且非隐藏文件才可操作');
 const parents=await checkedParent(file),before=await lstatExact(file);
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.uid!==process.getuid()||!hasExactIdentity(before)||!(requireExactRevision?sameRevision(intent,before):sameContentRevision(intent,before))||before.mode!==intent.mode||typeof intent.desired!=='boolean')throw fail('文件身份/权限变化或仍有额外硬链接，不写入');
 const initial=await evidence(file,before);if(initial.hash!==intent.fingerprint)throw fail('归档完整指纹已变化，不写入');
 const nativeBefore=await invoke(file,before);await recheck(parents);if(!sameRevision(before,await lstatExact(file)))throw fail('原生写入前文件变化');
 const result=await invoke(file,before,{before:nativeBefore.after,desired:intent.desired,restoreAbsent});
 const after=await lstatExact(file);if(!sameContentRevision(before,after)||after.mode!==before.mode||after.nlink!==1||result.before!==nativeBefore.after||result.beforePresent!==nativeBefore.afterPresent||result.after!==intent.desired)throw fail('写入后身份或属性未核实');
 const final=await evidence(file,after);if(final.bytes!==initial.bytes||JSON.stringify(final.attrs)!==JSON.stringify(initial.attrs)||(expectedFingerprint!==null&&final.hash!==expectedFingerprint))throw fail('字节或非Finder属性发生变化，保留实际文件，不自动回滚');
 await recheck(parents);return {...result,platform:'darwin',contentVerified:true,preFingerprint:initial.hash,postProof:intentOf(after,final.hash,result.after)};
}
module.exports={intentOf,applyHiddenExtension};
