'use strict';
// Explicitly selected metadata-only scan. No indexing or content extraction.
const fs=require('./exact-stat').fs,path=require('node:path');
const {signature}=require('../shared/file-signature'),{sameIdentity}=require('./safe-install');
const {contains,pathPolicy}=require('./sync-protection'),{isTemporaryName,hasRecoveryPath}=require('./temporary-files');
async function ancestors(dir){const base=path.parse(dir).root;let current=base;const result=[];for(const part of ['',...path.relative(base,dir).split(path.sep).filter(Boolean)]){if(part)current=path.join(current,part);const st=await fs.lstat(current);if(!st.isDirectory()||st.isSymbolicLink()||!st.ino)throw Error('目录路径含链接或不可验证节点');result.push([current,st]);}return result;}
async function verify(chain){for(const [file,expected]of chain)if(!sameIdentity(expected,await fs.lstat(file)))throw Error('目录扫描期间路径发生变化，请重新选择');}
async function scanNameReview(folder,recursive,protectedRoots=[],privateRoots=[],progress=()=>{},expectedRoot=null){
 if(typeof folder!=='string'||!path.isAbsolute(folder))throw Error('请选择有效的本地文件夹');
 const root=path.resolve(folder),limit=10000,maxDepth=20;
 const excluded=file=>Boolean(hasRecoveryPath(file)||pathPolicy(file,protectedRoots)||privateRoots.some(p=>contains(p,file)));
 if(root===path.parse(root).root||excluded(root))throw Error('不扫描磁盘根、同步保护或应用私有目录');
 const chain=await ancestors(root),rootStat=chain.at(-1)[1];if(expectedRoot&&(!sameIdentity(rootStat,expectedRoot)||rootStat.birthtimeNsExact!==expectedRoot.birthtimeNsExact))throw Error('查询目录身份变化，请重新选择');const stack=[{dir:root,depth:0}],rows=[];
 let visited=0,skipped=0,truncated=false;const deadline=expectedRoot?Date.now()+20000:Infinity;
 while(stack.length&&!truncated){
  if(Date.now()>=deadline){truncated=true;break;}
  const {dir,depth}=stack.pop();let current;
  try{current=await ancestors(dir);if(current.at(-1)[1].devExact!==rootStat.devExact){skipped++;continue;}await verify(chain);}
  catch(e){if(dir===root)throw e;skipped++;continue;}
  const localRows=[],localDirs=[];
  try{
   for await(const entry of await fs.opendir(dir)){
    if(Date.now()>=deadline||++visited>limit){truncated=true;break;}
    if(visited%100===0)progress('正在扫描待命名文件…',{phase:'listing',source:root,processed:visited,total:null});
    if(entry.name.startsWith('.')||isTemporaryName(entry.name)||entry.isSymbolicLink())continue;
    const file=path.join(dir,entry.name);if(excluded(file))continue;
    let st;try{st=await fs.lstat(file);}catch{skipped++;continue;}
    if(st.isSymbolicLink()||st.devExact!==rootStat.devExact){skipped++;continue;}
    if(st.isDirectory()&&recursive){if(depth<maxDepth)localDirs.push({dir:file,depth:depth+1});else truncated=true;}
    else if(st.isFile()&&st.ino)localRows.push({file,revision:signature(st),...(expectedRoot?{size:st.size,modified:st.mtimeMs}:{})});
    if(truncated)break;
   }
   await verify(current);rows.push(...localRows);stack.push(...localDirs);
  }catch(e){if(dir===root)throw e;skipped++;}
 }
 await verify(chain);
 return {root,recursive:!!recursive,visited:Math.min(visited,limit),skipped,truncated,rows};
}
module.exports={scanNameReview};
