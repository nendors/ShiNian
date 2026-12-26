'use strict';
// Run the same strict parent/identity/fingerprint checks in the filesystem
// worker to avoid serial IPC for every ancestor on every file. No writes.
const path=require('node:path'),fs=require('./exact-stat').fs;
const {hasExactIdentity,sameIdentity,sameRevision,changedError}=require('./safe-install');
const {checkedParent,recheck}=require('./verified-copy');
function validRoot(s){return hasExactIdentity(s)&&typeof s.birthtimeNsExact==='string'&&/^\d{1,24}$/.test(s.birthtimeNsExact)&&BigInt(s.birthtimeNsExact)>0n;}
function sameRoot(a,b){return validRoot(a)&&validRoot(b)&&sameIdentity(a,b)&&a.birthtimeNsExact===b.birthtimeNsExact;}
function exactPath(file){if(typeof file!=='string'||!path.isAbsolute(file)||path.resolve(file)!==file||/[\x00-\x1f]/.test(file))throw Error('同步核验路径无效');}
async function inspectSyncRoot(root){
 exactPath(root);const parents=await checkedParent(path.join(root,'_')),st=await fs.lstat(root);
 if(!st.isDirectory()||st.isSymbolicLink()||!validRoot(st))throw Error('选择目录不是身份可核验的普通目录');
 await recheck(parents);if(!sameRoot(st,await fs.lstat(root)))throw Error('目录身份已经变化');return st;
}
async function inspectSyncEntry(file,expected,directory=false,progress=()=>{}){
 exactPath(file);if(typeof directory!=='boolean')throw Error('同步核验类型无效');
 const parents=await checkedParent(directory?path.join(file,'_'):file),st=await fs.lstat(file);
 if(st.isSymbolicLink()||!hasExactIdentity(st)||(directory?!st.isDirectory()||!validRoot(st):!st.isFile())||expected&&!sameRevision(st,expected))throw changedError(file);
 if(directory&&(await fs.readdir(file)).length)throw changedError(file);
 await recheck(parents);const fingerprint=await require('./undo').fingerprint(file,null,progress);
 await recheck(parents);const after=await fs.lstat(file);
 if(!sameRevision(st,after)||st.birthtimeNsExact!==after.birthtimeNsExact||directory&&(await fs.readdir(file)).length)throw changedError(file);
 return {stat:st,fingerprint};
}
module.exports={validRoot,sameRoot,inspectSyncRoot,inspectSyncEntry};
