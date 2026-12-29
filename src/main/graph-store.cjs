'use strict';
const path=require('node:path'),native=require('node:fs'),{DatabaseSync}=require('node:sqlite');
const {checkedParent,recheck}=require('./verified-copy');
const {validRelative,MAX_NODES,buildGraph}=require('./graph-model.cjs');
const {hasExactIdentity,sameIdentity}=require('./safe-install');
const {fs}=require('./exact-stat');
const {assertGraphRoot}=require('./graph-index.cjs');
const {applyManualRelationChange,isId}=require('./graph-relations.cjs');
const {OUTPUT,verifiedGeneratedDigest}=require('./graph-export.cjs');
const fail=m=>Error('图谱记录：'+m);
const exactRoot=(a,b)=>hasExactIdentity(a)&&hasExactIdentity(b)&&sameIdentity(a,b)&&a.birthtimeNsExact===b.birthtimeNsExact;
class GraphStore{
 constructor(file,{policy=()=>({})}={}){if(!path.isAbsolute(file))throw fail('本机路径无效');this.file=file;this.policy=policy;}
 async db(write=false){
  const parents=await checkedParent(this.file);
  const check=async f=>{try{const s=await fs.lstat(f);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||!hasExactIdentity(s))throw fail('本机记录路径不安全');return s;}catch(e){if(e.code==='ENOENT')return null;throw e;}};
  const before=await check(this.file);
  // Never open an unknown journal/sidecar (including stale crash state) by
  // default. Recovery of a validated journal is separately scoped.
  for(const suffix of ['-journal','-wal','-shm'])if(await check(this.file+suffix))throw fail('检测到未核验的数据库事务，请保留本机记录');
  if(!before&&!write)return null;
  if(!before){const fd=native.openSync(this.file,'wx',0o600);native.closeSync(fd);}
  const expected=await check(this.file);if(before&&!sameIdentity(before,expected))throw fail('本机记录已变化');
  await recheck(parents);
  const db=new DatabaseSync(this.file,{readOnly:!write});
  try{
   if(!sameIdentity(expected,await check(this.file)))throw fail('本机记录已变化');
   await recheck(parents);
   if(write)db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; CREATE TABLE IF NOT EXISTS graphs(id TEXT PRIMARY KEY, root TEXT NOT NULL UNIQUE, record TEXT NOT NULL); CREATE TABLE IF NOT EXISTS graph_entries(graph_id TEXT NOT NULL REFERENCES graphs(id), id TEXT NOT NULL, entry TEXT NOT NULL, PRIMARY KEY(graph_id,id));');
   return db;
  }catch(e){db.close();throw e;}
 }
 async save(record,snapshot,expected=null,relationChange=null){
  if(!snapshot?.complete||snapshot.root!==record.root||!exactRoot(record.rootProof,snapshot.rootProof)||record.target!==path.join(record.root,OUTPUT)||!Array.isArray(snapshot.entries)||snapshot.entries.length!==record.fileCount||snapshot.entries.length>MAX_NODES||!record.outputProof||!Number.isSafeInteger(record.bytes)||record.bytes<1||record.bytes>32*1024*1024||!/^([a-f0-9]{64})$/.test(record.digest))throw fail('导出快照不完整');
  // Explicit relation records are local and bounded. On refresh retain the
  // previous explicit evidence even if endpoints vanish from the live graph;
  // rendering excludes missing endpoints until they reappear.
  const explicitRelations=record.explicitRelations||[];
  if(!Array.isArray(explicitRelations)||explicitRelations.length>10000)throw fail('明确关联范围无效');
  if(expected){
   if(!relationChange&&JSON.stringify(explicitRelations)!==JSON.stringify(expected.explicitRelations||[]))throw fail('刷新不能改变已记录明确关联');
  }else if(relationChange||JSON.stringify(buildGraph({files:snapshot.entries,relations:explicitRelations}).edges)!==JSON.stringify(explicitRelations))throw fail('明确关联证据无效');
  // Persist only the metadata snapshot and exact generated output evidence.
  const data={id:record.id,root:record.root,rootProof:record.rootProof,target:record.target,digest:record.digest,bytes:record.bytes,outputProof:record.outputProof,createdAt:record.createdAt,fileCount:record.fileCount,schema:1,revision:expected?(expected.revision||1)+1:1,updatedAt:record.updatedAt||record.createdAt,explicitRelations};
  const db=await this.db(true);
  try{
   db.exec('BEGIN IMMEDIATE');
   try {
    let priorEntries=null;
    if(expected){
     const prior=db.prepare('SELECT record FROM graphs WHERE id=?').get(data.id);
     if(!prior||prior.record!==JSON.stringify(expected)||expected.id!==data.id||expected.root!==data.root||!exactRoot(expected.rootProof,data.rootProof)||expected.target!==data.target||expected.createdAt!==data.createdAt)throw fail('图谱修订冲突，保留独立恢复副本');
     const changed=db.prepare('UPDATE graphs SET record=? WHERE id=? AND record=?').run(JSON.stringify(data),data.id,prior.record);
     if(Number(changed.changes)!==1)throw fail('修订比较交换失败');
     const rows=db.prepare('SELECT id,entry FROM graph_entries WHERE graph_id=? LIMIT 50001').all(data.id);
     if(rows.length!==expected.fileCount)throw fail('旧索引不完整，拒绝差量更新');
     priorEntries=new Map(rows.map(r=>[r.id,r.entry]));
     if(relationChange){
      const allowed=applyManualRelationChange(expected.explicitRelations||[],snapshot.entries,relationChange,new Set(priorEntries.keys()));
      if(JSON.stringify(allowed)!==JSON.stringify(explicitRelations))throw fail('手动关联变更与预览不一致');
     }
    }else{
     if(db.prepare('SELECT count(*) AS n FROM graphs').get().n>=32)throw fail('最多登记32个目录');
     db.prepare('INSERT INTO graphs VALUES (?,?,?)').run(data.id,data.root,JSON.stringify(data));
    }
    const insert=db.prepare('INSERT INTO graph_entries VALUES(?,?,?)'),update=db.prepare('UPDATE graph_entries SET entry=? WHERE graph_id=? AND id=?'),remove=db.prepare('DELETE FROM graph_entries WHERE graph_id=? AND id=?');
    const seen=new Set();
    for(const e of snapshot.entries){
     if(!validRelative(e.relative)||!e.local||!e.regular||!/^([a-f0-9]{64})$/.test(e.id)||seen.has(e.id))throw fail('无效或重复图谱条目');
     seen.add(e.id);const encoded=JSON.stringify(e);
     if(!priorEntries?.has(e.id))insert.run(data.id,e.id,encoded);
     else {if(priorEntries.get(e.id)!==encoded)update.run(encoded,data.id,e.id);priorEntries.delete(e.id);}
    }
    // Only a complete trusted scan can reach this branch. No source file is
    // deleted; stale entries disappear from the private metadata index.
    if(priorEntries)for(const id of priorEntries.keys())remove.run(data.id,id);
    if(db.prepare('SELECT count(*) n FROM graph_entries WHERE graph_id=?').get(data.id).n!==data.fileCount)throw fail('索引条目核验失败');
    db.exec('COMMIT');
   }catch(e){db.exec('ROLLBACK');throw e;}
  }finally{db.close();}
  const read=await this.get(data.id);if(JSON.stringify(read)!==JSON.stringify(data))throw fail('持久记录复验失败');
 }
 async list(){const db=await this.db();if(!db)return[];try{return db.prepare('SELECT record FROM graphs ORDER BY rowid DESC LIMIT 32').all().map(x=>JSON.parse(x.record)).map(({id,root,fileCount,createdAt,updatedAt,revision})=>({id,root,fileCount,createdAt,updatedAt:updatedAt||createdAt,revision:revision||1}));}finally{db.close();}}
 async get(id){if(typeof id!=='string'||id.length>64)throw fail('记录无效');const db=await this.db();if(!db)return null;try{const row=db.prepare('SELECT record FROM graphs WHERE id=?').get(id);return row?JSON.parse(row.record):null;}finally{db.close();}}
 async registeredSnapshot(id){
  if(typeof id!=='string'||id.length>64)throw fail('记录无效');const db=await this.db();if(!db)throw fail('记录不存在');
  try{db.exec('BEGIN');const row=db.prepare('SELECT record FROM graphs WHERE id=?').get(id);if(!row)throw fail('记录不存在');const r=JSON.parse(row.record);
   const entries=db.prepare('SELECT entry FROM graph_entries WHERE graph_id=? LIMIT 50001').all(id).map(x=>JSON.parse(x.entry));
   if(entries.length!==r.fileCount)throw fail('索引不完整');
   db.exec('COMMIT');return {record:r,snapshot:{schema:1,root:r.root,rootProof:r.rootProof,entries,complete:true}};
  }finally{db.close();}
 }
 async relationPage(id,query={}){
  if(typeof id!=='string'||id.length>64||!query||typeof query!=='object'||Array.isArray(query)||Object.keys(query).some(k=>!['revision','search','offset','anchor'].includes(k)))throw fail('关联查询无效');
  const {revision,search='',offset=0,anchor=null}=query;
  if(!Number.isSafeInteger(revision)||revision<1||typeof search!=='string'||search.length>256||/[\u0000-\u001f\u007f]/u.test(search)||!Number.isSafeInteger(offset)||offset<0||offset>MAX_NODES||(anchor!==null&&!isId(anchor)))throw fail('关联查询范围无效');
  const db=await this.db();if(!db)throw fail('记录不存在');
  try{
   db.exec('BEGIN');
   const found=db.prepare('SELECT record FROM graphs WHERE id=?').get(id);if(!found)throw fail('记录不存在');
   const record=JSON.parse(found.record);if((record.revision||1)!==revision)throw fail('图谱修订变化，请重新选择');
   if(anchor&&!db.prepare('SELECT id FROM graph_entries WHERE graph_id=? AND id=?').get(id,anchor))throw fail('关联文件不在已登记索引中');
   const links=new Map();
   for(const e of record.explicitRelations||[]){if(e.type==='manual'&&e.evidence==='user-confirmed'&&(e.from===anchor||e.to===anchor))links.set(e.from===anchor?e.to:e.from,{from:e.from,to:e.to});}
   const rows=db.prepare("SELECT id,entry FROM graph_entries WHERE graph_id=? AND instr(lower(json_extract(entry,'$.relative')),lower(?))>0 ORDER BY json_extract(entry,'$.relative'),id LIMIT 31 OFFSET ?").all(id,search,offset);
   const items=rows.slice(0,30).map(row=>{const e=JSON.parse(row.entry);if(e.id!==row.id||!isId(e.id)||!validRelative(e.relative)||e.local!==true||e.regular!==true)throw fail('索引条目无效');return {id:e.id,relative:e.relative,relation:links.get(e.id)||null};});
   db.exec('COMMIT');
   return {revision,items,nextOffset:rows.length>30?offset+30:null,offset};
  }finally{db.close();}
 }
 async snapshot(id){return (await this.registeredSnapshot(id)).snapshot;}
 async verifiedFile(id){const r=await this.get(id);if(!r||r.target!==path.join(r.root,OUTPUT))throw fail('记录不存在');await assertGraphRoot(r.root,{...this.policy(),expectedRoot:r.rootProof});if(await verifiedGeneratedDigest(r.target,r.outputProof,r.bytes)!==r.digest)throw fail('图谱内容已改变，拒绝打开');return r.target;}
}
module.exports={GraphStore};
