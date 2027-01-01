'use strict';
// Runs in the filesystem service worker. All destructive operations are
// limited to a registered private directory; no recursive rm on a public tree.
const fs=require('./exact-stat').fs,path=require('node:path');
const {proofOf}=require('./recovery-format');
const {sameRevision,changedError,independentRetirementBlocked}=require('./safe-install');
const {isRecoveryName}=require('./temporary-files'),{syncPrivateName}=require('./sync-protection');
const LIMIT=100000;
async function snapshotTree(root,progress=()=>{},{graphMetadataOnly=false}={}){
 const initial=await fs.lstat(root);if(!initial.isDirectory()||initial.isSymbolicLink()||!initial.ino)throw changedError(root);
 const entries=[];
 async function visit(file,relative,known){
  if(entries.length>=LIMIT)throw Object.assign(Error('目录超过单次安全事务10万项上限，请拆分整理'),{code:'TREE_LIMIT',path:root});
  const st=known||await fs.lstat(file);
  if((require('./temporary-files').isGraphPath(file)&&(!graphMetadataOnly||!st.isFile()))||st.isSymbolicLink()||(!st.isDirectory()&&!st.isFile())||st.devExact!==initial.devExact||!st.ino)throw Object.assign(Error('目录含链接、特殊文件、挂载点或不可靠身份，已保留原件：'+file),{code:'UNSUPPORTED_FILE',path:file});
  entries.push({relative,...proofOf(st)});
  if(entries.length%100===0)progress('正在核验目录清单…',{phase:'verification',source:file,processed:entries.length,total:null});
  if(st.isDirectory())for(const name of (await fs.readdir(file)).sort()){
   if(name==='.'||name==='..'||path.basename(name)!==name||isRecoveryName(name)||(!graphMetadataOnly&&require('./temporary-files').isGraphName(name))||syncPrivateName(name))throw Object.assign(Error('目录含图谱、同步或恢复专用名称，保留原件：'+name),{code:'UNSUPPORTED_FILE',path:file});
   await visit(path.join(file,name),path.join(relative,name));
  }
  if(!sameRevision(st,await fs.lstat(file)))throw changedError(file);
 }
 await visit(root,'',initial);return entries;
}
function equalSnapshot(a,b){return JSON.stringify(a)===JSON.stringify(b);}
// Only a checksum leaves the filesystem worker. The direct digest preserves
// legacy link-as-entry semantics; a real directory transaction will reject
// links in its deeper snapshot rather than ever following them.
function countSnapshotDigest(snapshot,scope){
 const root=snapshot.find(e=>e.relative==='');
 if(!root||!['direct','recursive'].includes(scope))throw Error('缺少目录计数快照根');
 const entries=scope==='recursive'?snapshot:[root,...snapshot.filter(e=>e.relative&&path.dirname(e.relative)==='.').map(e=>({relative:e.relative,kind:e.kind})).sort((a,b)=>a.relative<b.relative?-1:a.relative>b.relative?1:0)];
 return require('node:crypto').createHash('sha256').update(JSON.stringify(entries)).digest('hex');
}
function verifyCountEvidence(item,snapshot){
 const checks=(item.ruleEvidence?.rules||[]).flatMap(r=>r.checks||[]).filter(c=>c.key==='childCount'&&['passed','failed'].includes(c.status)&&(snapshot||c.countSnapshot));
 const digests=new Map();
 for(const {countSnapshot:e} of checks){
  if(!snapshot||!e||!['direct','recursive'].includes(e.scope)||!/^[a-f0-9]{64}$/.test(e.digest))throw changedError(item.source);
  if(!digests.has(e.scope))digests.set(e.scope,countSnapshotDigest(snapshot,e.scope));
  if(digests.get(e.scope)!==e.digest)throw changedError(item.source);
 }
}
async function cleanupPrivateTree(){throw independentRetirementBlocked();}
module.exports={snapshotTree,equalSnapshot,countSnapshotDigest,verifyCountEvidence,cleanupPrivateTree};
