'use strict';
// Runs in the filesystem service worker. All destructive operations are
// limited to a registered private directory; no recursive rm on a public tree.
const fs=require('./exact-stat').fs,path=require('node:path');
const {proofOf}=require('./recovery-format');
const {sameIdentity,sameRevision,changedError}=require('./safe-install');
const {isRecoveryName}=require('./temporary-files'),{syncPrivateName}=require('./sync-protection');
const LIMIT=100000;
function proofMatches(st,p){return !!p&&sameIdentity(st,p)&&!st.isSymbolicLink();}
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
async function cleanupPrivateTree(source,target,sourceProof,targetProof,expectedFingerprint,progress=()=>{}){
 if(path.basename(source)!=='original'||!/^\.shinian-(?:verified-move-source|overwrite-source|retire-copy)-[a-f0-9-]{36}$/i.test(path.basename(path.dirname(source))))throw Error('仅允许清理已登记的私有目录原件');
 if(path.resolve(source)!==source||path.resolve(target)!==target||source===target)throw Error('私有目录映射无效');
 async function parentsFor(file){
  const root=path.parse(file).root,parts=path.relative(root,path.dirname(file)).split(path.sep).filter(Boolean),parents=[];
  let current=root;
  for(const part of ['',...parts]){if(part)current=path.join(current,part);const s=await fs.lstat(current);if(!s.isDirectory()||s.isSymbolicLink()||!s.ino)throw changedError(current);parents.push([current,s]);}
  return parents;
 }
 const sourceParents=await parentsFor(source),targetParents=await parentsFor(target);
 async function verifyParents(){for(const [file,stat] of [...sourceParents,...targetParents])if(!sameIdentity(stat,await fs.lstat(file)))throw changedError(file);}
 const [a,b]=await Promise.all([snapshotTree(source,progress),snapshotTree(target,progress)]);
 if(!proofMatches(await fs.lstat(source),sourceProof)||!proofMatches(await fs.lstat(target),targetProof))throw changedError(source);
 const fingerprint=require('./undo').fingerprint;
 if(await fingerprint(source,null,progress)!==expectedFingerprint||await fingerprint(target,null,progress)!==expectedFingerprint)throw changedError(target);
 if(!equalSnapshot(a,await snapshotTree(source,progress))||!equalSnapshot(b,await snapshotTree(target,progress)))throw changedError(source);
 const sourceMap=new Map(a.map(e=>[e.relative,e])),destMap=new Map(b.map(e=>[e.relative,e]));
 async function checkAncestors(root,relative,map){
  let current=relative;
  while(true){
   const abs=path.join(root,current),expected=map.get(current),st=await fs.lstat(abs);
   if(!proofMatches(st,expected))throw changedError(abs);
   if(!current)break;const parent=path.dirname(current);current=parent==='.'?'':parent;
  }
 }
 for(const e of [...a].reverse()){
  const file=path.join(source,e.relative),other=path.join(target,e.relative),match=destMap.get(e.relative);
  await verifyParents();
  await checkAncestors(source,e.relative,sourceMap);await checkAncestors(target,e.relative,destMap);
  if(!match||match.kind!==e.kind)throw changedError(other);
  const current=await fs.lstat(file),confirmed=await fs.lstat(other);
  if(e.kind==='file'){
   if(!sameRevision(current,e)||!sameRevision(confirmed,match))throw changedError(file);
   await fs.unlink(file);
  }else{
   // rmdir never deletes unexpected new entries, even if an entire tree
   // was modified after the initial proof; preserve and report leftovers.
   await fs.rmdir(file);
  }
  progress('正在清理已核验的私有原件…',{phase:'cleanup',source:file});
 }
}
module.exports={snapshotTree,equalSnapshot,countSnapshotDigest,verifyCountEvidence,cleanupPrivateTree};
