'use strict';
const {isOrganizingExcluded:organizingExcluded}=require('./temporary-files');
// Idle housekeeping is metadata-only. A missing name is not sufficient:
// every parent directory must still be the exact one observed while the
// pending source existed. Unknown/changed/offline/protected paths stay active.
const path=require('node:path');
const {fs:exactFs}=require('./exact-stat');
const {hasExactIdentity}=require('./safe-install');
const {signature}=require('../shared/file-signature');
const policy=require('./retry-policy');
const {intersectsProtected,pathPolicy}=require('./sync-protection');
const {macCloudProtected,syncRoots}=require('./cloud-files');

function chainFor(source){
 if(typeof source!=='string'||!path.isAbsolute(source)||path.resolve(source)!==source||organizingExcluded(source))return null;
 const parent=path.dirname(source),root=path.parse(parent).root;
 if(source===root||root.startsWith('\\\\'))return null; // no UNC or device namespace
 const chain=[root];let current=root;
 for(const part of path.relative(root,parent).split(path.sep).filter(Boolean)){current=path.join(current,part);chain.push(current);if(chain.length>64)return null;}
 return chain;
}
function identity(stat){return hasExactIdentity(stat)&&stat.isDirectory()&&!stat.isSymbolicLink()?{dev:stat.devExact,ino:stat.inoExact,birth:stat.birthtimeNsExact||null}:null;}
async function captureParent(source,fs=exactFs){
 const chain=chainFor(source);if(!chain)return null;
 try{
  const file=await fs.lstat(source);if(file.isSymbolicLink()||!file.isFile()&&!file.isDirectory()||!hasExactIdentity(file))return null;
  const parents=[];for(const dir of chain){const proof=identity(await fs.lstat(dir));if(!proof)return null;parents.push(proof);}
  return {version:1,parents,...(file.isFile()?{sourceRevision:signature(file)}:{})};
 }catch{return null;}
}
async function checkAbsent(source,proof,fs=exactFs){
 const chain=chainFor(source);
 if(!chain||proof?.version!==1||!Array.isArray(proof.parents)||proof.parents.length!==chain.length)return 'unknown';
 const parentMatches=async()=>{
  for(let i=0;i<chain.length;i++){const actual=identity(await fs.lstat(chain[i])),prior=proof.parents[i];if(!actual||!prior||prior.dev!==actual.dev||prior.ino!==actual.ino||prior.birth!==actual.birth)return false;}
  return true;
 };
 try{
  if(!await parentMatches())return 'unknown';
  try{const stat=await fs.lstat(source);return stat.isSymbolicLink()?'unknown':'present';}catch(e){if(e.code!=='ENOENT')return 'unknown';}
  return await parentMatches()?'missing':'unknown';
 }catch{return 'unknown';}
}
function protectedSource(source,config){
 try{const roots=[...(config.syncProtectedRoots||[]),...syncRoots()];return macCloudProtected(source)||Boolean(pathPolicy(source,roots)||intersectsProtected(source,roots));}catch{return true;}
}
function eligibleRows(history,config,paused=()=>false){
 return [...policy.pendingGroups(history)].filter(([,rows])=>!rows.some(policy.needsRecovery)&&rows[0].pendingParentProof&&!protectedSource(rows[0].source,config)&&!paused(rows[0].source)).map(([key,rows])=>({key,source:rows[0].source,proof:rows[0].pendingParentProof}));
}
class PendingMaintenance{
 constructor({limit=24}={}){this.limit=limit;this.offset=0;}
 async clean({configStore,check,paused=()=>false,allowed=()=>true,broadcast=()=>{}}){
  if(!allowed())return {closedCount:0};
  const config=configStore.config,previous=config.history,rows=eligibleRows(previous,config,paused);
  if(!rows.length){this.offset=0;return{closedCount:0};}
  const start=this.offset%rows.length,selected=Array.from({length:Math.min(this.limit,rows.length)},(_,i)=>rows[(start+i)%rows.length]);
  this.offset=(start+selected.length)%rows.length;
  const checked=new Set();
  for(const row of selected){if(!allowed())return{closedCount:0};if(await check(row.source,row.proof)==='missing'&&await check(row.source,row.proof)==='missing')checked.add(row.key);}
  if(!allowed()||configStore.config!==config||config.history!==previous)return{closedCount:0};
  // Revalidate protection/pause configuration before mutating only history.
  const current=new Set(eligibleRows(previous,config,paused).map(row=>row.key));
  const accepted=new Set([...checked].filter(key=>current.has(key)));
  const result=policy.closeMissing(previous,accepted);
  if(result.closedCount){config.history=result.history;try{await configStore.save();}catch(e){config.history=previous;throw e;}broadcast();}
  return {closedCount:result.closedCount,sourceCount:result.sourceCount};
 }
}
module.exports={captureParent,checkAbsent,protectedSource,eligibleRows,PendingMaintenance};
