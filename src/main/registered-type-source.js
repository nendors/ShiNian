'use strict';
// Shared source guard for OS-registered extension lookups. The native
// process sees an extension token, never the source path or file bytes.
const path=require('node:path'),{lstatExact}=require('./exact-stat'),{hasExactIdentity,sameRevision}=require('./safe-install'),{checkedParent,recheck}=require('./verified-copy');
function error(label,message){return Object.assign(Error(label+'：'+message+'，保留原项目'),{code:'RULE_METADATA_UNAVAILABLE'});}
function extension(file,fail){const v=path.extname(file).slice(1);if(!/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/.test(v))throw fail('文件没有可判定的登记扩展名');return v.toLowerCase();}
async function registeredSource(file,expected,query,fail){
 if(typeof file!=='string'||!path.isAbsolute(file)||path.resolve(file)!==file||/[\x00-\x1f]/.test(file))throw fail('非本机普通路径');
 const cloud=require('./cloud-files'),roots=cloud.syncRoots(),protectedPath=require('./sync-protection');
 if(protectedPath.intersectsProtected(file,roots)||protectedPath.hasSyncPrivatePath(file)||require('./temporary-files').hasRecoveryPath(file))throw fail('同步保护或私有路径不读取');
 const parents=await checkedParent(file),before=await lstatExact(file);
 if(!before.isFile()||before.isSymbolicLink()||!hasExactIdentity(expected)||!hasExactIdentity(before)||!['sizeExact','mtimeNsExact','ctimeNsExact'].every(k=>typeof expected[k]==='string'&&typeof before[k]==='string')||!sameRevision(expected,before))throw fail('不是已核验普通文件或原修订已变化');
 if((await cloud.findOnlineOnly([file],{strictRoots:roots})).has(file))throw fail('仅在线文件不参与');
 const lower=extension(file,fail),raw=path.extname(file).slice(1);const result=await query(lower,raw);
 await recheck(parents);if(!sameRevision(before,await lstatExact(file)))throw fail('查找期间文件变化');
 return result;
}
module.exports={error,extension,registeredSource};
