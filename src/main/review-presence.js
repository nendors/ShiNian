'use strict';
const {isOrganizingExcluded:organizingExcluded}=require('./temporary-files');
// Read only path metadata. An offline volume/access error is unknown, never
// proof that a user deleted a file. No history rows are deleted or rewritten.
const path=require('node:path');
const {pathKey}=require('../shared/path-key');
const {pathPolicy}=require('./sync-protection');
async function probePaths(files,fs=require('node:fs/promises')){
 if(!Array.isArray(files)||files.length>512)throw Error('文件状态核验批次无效');
 const results=new Array(files.length);
 for(let i=0;i<files.length;i+=16)await Promise.all(files.slice(i,i+16).map(async(file,j)=>{
  let status='unknown';
  if(typeof file==='string'&&path.isAbsolute(file)&&path.resolve(file)===file&&!organizingExcluded(file)){
   try{const st=await fs.lstat(file);status=st.isSymbolicLink()?'unknown':st.isFile()||st.isDirectory()?'present':'unknown';}
   catch(e){if(['ENOENT','ENOTDIR'].includes(e.code)){try{const root=await fs.lstat(path.parse(file).root);if(root.isDirectory()&&!root.isSymbolicLink())status='missing';}catch{}}}
  }
  results[i+j]=status;
 }));
 return results;
}
async function reviewPresence(entries,{fileSystem=require('./filesystem'),roots=[]}={}){
 const paths=new Map();
 for(const row of entries){const file=row?.target;if(typeof file==='string'&&!paths.has(pathKey(file)))paths.set(pathKey(file),file);}
 const checks=[...paths.entries()].filter(([,file])=>!pathPolicy(file,roots)&&!organizingExcluded(file));
 const byPath=new Map([...paths.keys()].map(k=>[k,'unknown']));
 for(let i=0;i<checks.length;i+=512){
  const batch=checks.slice(i,i+512);
  let result;try{result=fileSystem.probeReviewPresence?await fileSystem.probeReviewPresence(batch.map(x=>x[1])):await probePaths(batch.map(x=>x[1]),fileSystem);}catch{continue;}
  if(!Array.isArray(result)||result.length!==batch.length)continue;
  result.forEach((status,j)=>{if(['present','missing','unknown'].includes(status))byPath.set(batch[j][0],status);});
 }
 return {entries:entries.filter(r=>byPath.get(pathKey(r.target))!=='missing'),byPath,
  missingCount:[...byPath.values()].filter(x=>x==='missing').length,unknownCount:[...byPath.values()].filter(x=>x==='unknown').length};
}
module.exports={probePaths,reviewPresence};
