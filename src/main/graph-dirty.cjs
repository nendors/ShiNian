'use strict';
// Existing organizer watch events are advisory only. No new recursive
// filesystem watcher, traversal, or file write is authorized by a hint.
// Unknown/overflow/lost coverage cannot prove absence or deletion.
const path=require('node:path');
const {protectionContains,intersectsProtected}=require('./sync-protection');
const {isTemporaryName,hasRecoveryPath}=require('./temporary-files');
const {macCloudProtected}=require('./cloud-files');
const {validRelative}=require('./graph-model.cjs');
const intersects=(a,b)=>protectionContains(a,b)||protectionContains(b,a);
class GraphDirtyTracker{
 constructor({policy=()=>({}),onChange=()=>{},delay=400,clock=Date.now}={}){
  Object.assign(this,{policy,onChange,delay,clock});this.roots=new Map();this.timer=null;this.closed=false;this.sequence=0;this.pending=new Map();this.globalUncertain=false;this.overflowRoots=new Set();this.watchScopes=new Map();this.lastPublished='';
 }
 protected(root){
  try{const p=this.policy();return !!intersectsProtected(root,p.protectedRoots||[])||macCloudProtected(root)||(p.privateRoots||[]).some(x=>intersects(root,x));}
  catch{return true;}
 }
 sync(rows){
  if(this.closed)return;this.drain();
  const next=new Set();let topologyChanged=false;
  for(const r of rows.slice(0,32)){
   if(!r||typeof r.id!=='string'||r.id.length>64||typeof r.root!=='string'||!path.isAbsolute(r.root))continue;
   next.add(r.id);const prior=this.roots.get(r.id);
   if(!prior||prior.root!==r.root){topologyChanged=true;this.roots.set(r.id,{root:r.root,revision:r.revision||1,seq:++this.sequence,status:'unknown',at:null});}
   else if(prior.revision!==(r.revision||1)){prior.revision=r.revision||1;if(prior.status!=='dirty'&&prior.status!=='uncertain'){prior.status='unknown';prior.at=null;}prior.seq=++this.sequence;}
  }
  for(const id of this.roots.keys())if(!next.has(id)){this.roots.delete(id);topologyChanged=true;}
  if(topologyChanged)this.watchScopes.clear();
 }
 changed(){
  if(this.closed||this.timer)return;
  this.timer=setTimeout(()=>{this.timer=null;if(!this.closed){try{const data=this.statuses(),key=JSON.stringify(data);if(key!==this.lastPublished){this.lastPublished=key;this.onChange(data);}}catch{}}},this.delay);
  this.timer.unref?.();
 }
 scopeIds(folder){
  if(this.watchScopes.has(folder))return this.watchScopes.get(folder);
  const ids=[...this.roots.entries()].filter(([,r])=>intersects(folder,r.root)).map(([id])=>id);
  while(this.watchScopes.size>=64)this.watchScopes.delete(this.watchScopes.keys().next().value);
  this.watchScopes.set(folder,ids);return ids;
 }
 hint({folder,name,kind='event'}={}){
  if(this.closed||typeof folder!=='string'||!path.isAbsolute(folder)||this.roots.size===0)return;
  const scope=this.scopeIds(folder);if(!scope.length)return;
  // A path supplied by a watcher is never used for filesystem I/O. Refuse
  // absolute paths/traversal; mark coverage uncertain, not a specific change.
  let target=null,uncertain=kind!=='event'||typeof name!=='string'||!name;
  if(!uncertain){
   const relative=name.split(path.sep).join('/');
   const segments=relative.split('/');
   if(path.isAbsolute(name)||segments.some(x=>!x||x==='.'||x==='..')||relative.length>2048||/[\x00-\x1f]/.test(relative))uncertain=true;
   else if(segments.some(x=>x.startsWith('.')||isTemporaryName(x))||hasRecoveryPath(path.join(folder,name)))return;
   else if(!validRelative(relative))uncertain=true;
   else target=path.join(folder,name);
  }
  // Fixed-size coalescing map, no unbounded per-file queue. Burst overflow
  // loses detail deliberately and degrades to uncertainty for all roots.
  if(!this.globalUncertain){
   const key=JSON.stringify([folder,target,uncertain]);this.pending.set(key,{folder,target,uncertain});
   if(this.pending.size>256){
    for(const value of this.pending.values())for(const id of this.scopeIds(value.folder))this.overflowRoots.add(id);
    this.pending.clear();this.globalUncertain=true;
   }
  }else for(const id of scope)this.overflowRoots.add(id);
  this.changed();
 }
 drain(){
  if(!this.pending.size&&!this.globalUncertain)return;
  const events=[...this.pending.values()],overflow=new Set(this.overflowRoots);
  this.pending.clear();this.globalUncertain=false;this.overflowRoots.clear();
  for(const [id,row] of this.roots){
   if(this.protected(row.root))continue;
   let relevant=overflow.has(id),uncertain=relevant;
   for(const e of events){
    if(!intersects(e.folder,row.root)||e.target&&!intersects(e.target,row.root))continue;
    relevant=true;if(e.uncertain||e.target&&protectionContains(e.target,row.root))uncertain=true;
   }
   if(!relevant)continue;
   row.seq=++this.sequence;row.at=this.clock();
   row.status=uncertain||row.status==='uncertain'?'uncertain':'dirty';
  }
 }
 token(id){this.drain();const r=this.roots.get(id);return r?{id,seq:r.seq,revision:r.revision}:null;}
 checked(token,revision){
  if(!token||this.closed)return false;this.drain();const r=this.roots.get(token.id);
  if(!r||r.seq!==token.seq||r.revision!==token.revision||this.protected(r.root))return false;
  r.revision=revision||r.revision;r.status='checked';r.at=this.clock();this.changed();return true;
 }
 status(id){this.drain();const r=this.roots.get(id);return r?{id,status:this.protected(r.root)?'protected':r.status,at:r.at}: {id,status:'unknown',at:null};}
 statuses(){return [...this.roots.keys()].map(id=>this.status(id));}
 close(){this.closed=true;clearTimeout(this.timer);this.timer=null;this.roots.clear();this.pending.clear();this.globalUncertain=false;this.overflowRoots.clear();this.watchScopes.clear();}
}
module.exports={GraphDirtyTracker};
