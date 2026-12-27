'use strict';
// Owner-only macOS per-file user-immutable flag. This is separate from
// write permission bits and from another process's advisory locks.
const path=require('node:path'),{execFile}=require('node:child_process'),run=require('node:util').promisify(execFile),{lstatExact}=require('./exact-stat');
const {sameContentRevision,sameRevision,hasExactIdentity}=require('./safe-install'),{fingerprint}=require('./undo'),{checkedParent,recheck}=require('./verified-copy');
const fail=message=>Object.assign(Error('macOS文件锁定标志：'+message),{code:'MAC_IMMUTABLE_FAILED'});
function intentOf(st,hash,desired){return {...require('./native-readonly').intentOf(st,hash,desired),attribute:'macImmutable'};}
function ensureLocal(file){
 if(process.platform!=='darwin')throw fail('仅支持真实macOS');
 if(typeof file!=='string'||!path.isAbsolute(file)||path.resolve(file)!==file||/[\x00-\x1f]/.test(file))throw fail('仅支持本机普通文件路径');
 const protection=require('./sync-protection');
 if(protection.intersectsProtected(file,require('./cloud-files').syncRoots())||protection.hasSyncPrivatePath(file)||require('./temporary-files').hasRecoveryPath(file))throw fail('同步保护或恢复路径不可修改');
}
async function invoke(file,st,change){
 const helper=path.join(__dirname,'platform/posix/xattr-helper'),helperStat=await lstatExact(helper);
 if(!helperStat.isFile()||helperStat.isSymbolicLink())throw fail('原生程序不可核验');
 const args=[change?'immutable-cas':'immutable-owner',file,st.devExact,st.inoExact,st.sizeExact,st.mtimeNsExact,st.ctimeNsExact];
 if(change)args.push(change.before?'1':'0',change.desired?'1':'0');
 let output;try{output=(await run(helper,args,{timeout:15000,maxBuffer:256})).stdout.trim();}catch(error){const reason=String(error?.stderr||'').trim();throw fail('系统标志未确认，可能是占用、系统锁、非本机卷或权限边界'+(/^\d+$/.test(reason)?'（'+reason+'）':'')+'；保留实际文件，不自动重试');}
 if(!change){if(!/^[01]$/.test(output))throw fail('标志证据无效');return output==='1';}
 const m=/^([01])\|([01])$/.exec(output);if(!m)throw fail('标志回执无效');
 return {before:m[1]==='1',after:m[2]==='1'};
}
async function readOwnerFlag(file,expected){
 ensureLocal(file);const parents=await checkedParent(file),before=await lstatExact(file);
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.uid!==process.getuid()||!hasExactIdentity(before)||expected&&!sameRevision(expected,before))throw fail('原始身份或所有者变化，禁止读取');
 const value=await invoke(file,before);await recheck(parents);if(!sameRevision(before,await lstatExact(file)))throw fail('读取标志期间文件变化');return value;
}
async function applyMacImmutable(file,intent,{requireExactRevision=false}={}){
 ensureLocal(file);if(intent?.attribute!=='macImmutable'||typeof intent.desired!=='boolean')throw fail('缺少明确的macOS锁定意图');
 const parents=await checkedParent(file),before=await lstatExact(file);
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.uid!==process.getuid()||!hasExactIdentity(before)||!(requireExactRevision?sameRevision(intent,before):sameContentRevision(intent,before))||before.mode!==intent.mode)throw fail('文件身份、所有者、权限或额外硬链接变化，不写入');
 // Native owner/flag/local-volume/placeholder checks precede any content read.
 const prior=await invoke(file,before);
 if(requireExactRevision&&typeof intent.expectedFlag==='boolean'&&intent.expectedFlag!==prior)throw fail('历史锁定状态已变化');
 if(await fingerprint(file)!==intent.fingerprint||!sameRevision(before,await lstatExact(file)))throw fail('归档完整字节及属性摘要变化');
 await recheck(parents);
 const result=await invoke(file,before,{before:prior,desired:intent.desired}),after=await lstatExact(file);
 if(!sameContentRevision(before,after)||before.mode!==after.mode||before.uid!==after.uid||before.gid!==after.gid||before.birthtimeNsExact!==after.birthtimeNsExact||after.nlink!==1||result.before!==prior||result.after!==intent.desired||await invoke(file,after)!==result.after||await fingerprint(file)!==intent.fingerprint||!sameRevision(after,await lstatExact(file)))throw fail('写入后证据不完整，保留实际文件和历史登记，不自动回滚');
 await recheck(parents);
 return {...result,attribute:'macImmutable',platform:'darwin',contentVerified:true,postProof:{...intentOf(after,intent.fingerprint,result.after),expectedFlag:result.after}};
}
module.exports={intentOf,readOwnerFlag,applyMacImmutable};
