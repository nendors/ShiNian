'use strict';
// A MIGRATION SHADOW, never the live history authority. Only a verified
// settings/committed-backup snapshot may update it. No call here writes
// settings.json or an independent backup, and no history consumer uses it.
const fs=require('node:fs'),path=require('node:path'),{DatabaseSync}=require('node:sqlite'),{createHash}=require('node:crypto');
const digest=text=>createHash('sha256').update(text).digest('hex');
const fail=message=>Object.assign(Error('实时历史影子索引：'+message),{code:'HISTORY_SHADOW_ERROR'});
const validHash=x=>typeof x==='string'&&/^[0-9a-f]{64}$/.test(x);
const validArchiveId=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x);
function pathProof(file){
 const dir=path.dirname(file),root=path.parse(dir).root;let p=root;
 for(const part of ['',...path.relative(root,dir).split(path.sep).filter(Boolean)]){if(part)p=path.join(p,part);const stat=fs.lstatSync(p);if(!stat.isDirectory()||stat.isSymbolicLink())throw fail('路径经过链接或非普通目录');}
 let proof=null;
 for(const f of [file,file+'-wal',file+'-shm',file+'-journal'])try{
  const stat=fs.lstatSync(f,{bigint:true});if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1n)throw fail('数据库及伴随文件必须是独立普通文件');
  if(f===file)proof=stat;
 }catch(error){if(error.code!=='ENOENT')throw error;}
 return proof;
}
function validAnchor(anchor){return validArchiveId(anchor?.archiveId)&&Number.isSafeInteger(anchor.generation)&&anchor.generation>=1&&validHash(anchor.digest)&&Number.isSafeInteger(anchor.count)&&anchor.count>=0;}
function snapshot(text,anchor){
 if(typeof text!=='string'||!validAnchor(anchor)||digest(text)!==anchor.digest)throw fail('设置摘要与已确认备份不一致');
 let history;try{history=JSON.parse(text);}catch{throw fail('设置历史无法解析');}
 if(!Array.isArray(history)||history.length!==anchor.count||JSON.stringify(history)!==text||history.some(row=>!row||typeof row!=='object'||Array.isArray(row)))throw fail('设置历史结构、数量或序列化不一致');
 return history.map(row=>{const json=JSON.stringify(row);return {json,hash:digest(json),entryId:typeof row.id==='string'?row.id:null};});
}
function checkedIndex(db){
 const meta=db.prepare('SELECT * FROM shadow_meta WHERE singleton=1').get();
 const n=db.prepare('SELECT count(*) AS n FROM shadow_rows').get().n;
 if(!meta){if(n)throw fail('缺少索引版本登记');return null;}
 const anchor={archiveId:meta.archive_id,generation:meta.generation,digest:meta.digest,count:meta.row_count};
 if(meta.format!==1||!validAnchor(anchor)||!Number.isSafeInteger(meta.base)||!Number.isSafeInteger(meta.base+anchor.count)||n!==anchor.count)throw fail('索引版本、条目范围或数量损坏');
 const sums=[],hash=createHash('sha256');hash.update('[');
 for(const row of db.prepare('SELECT slot,entry_id,hash,json FROM shadow_rows ORDER BY slot').iterate()){
  if(row.slot!==meta.base+sums.length||!validHash(row.hash)||digest(row.json)!==row.hash)throw fail('索引顺序或条目摘要损坏');
  let item;try{item=JSON.parse(row.json);}catch{throw fail('索引条目无法解析');}
  if(!item||typeof item!=='object'||Array.isArray(item)||row.entry_id!==(typeof item.id==='string'?item.id:null))throw fail('索引条目身份损坏');
  if(sums.length)hash.update(',');hash.update(row.json);sums.push(row.hash);
 }
 hash.update(']');if(hash.digest('hex')!==meta.digest)throw fail('索引整批摘要不一致');
 return {anchor,base:meta.base,sums};
}
class HistoryShadowIndex{
 constructor(file){if(typeof file!=='string'||!path.isAbsolute(file))throw fail('索引路径无效');this.file=file;}
 reconcile(text,anchor){
  const rows=snapshot(text,anchor),file=this.file;let proof=pathProof(file),created=false;
  if(!proof){const fd=fs.openSync(file,'wx',0o600);try{proof=fs.fstatSync(fd,{bigint:true});created=true;}finally{fs.closeSync(fd);}}
  const stable=()=>{const current=pathProof(file);if(!current||current.dev!==proof.dev||current.ino!==proof.ino)throw fail('影子索引路径身份变化');};
  stable();
  const db=new DatabaseSync(file);
  try{
   stable();
   db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;');
   db.exec('BEGIN IMMEDIATE');
   try{
    if(created){db.exec('CREATE TABLE shadow_meta(singleton INTEGER PRIMARY KEY CHECK(singleton=1),format INTEGER NOT NULL,archive_id TEXT NOT NULL,generation INTEGER NOT NULL,digest TEXT NOT NULL,row_count INTEGER NOT NULL,base INTEGER NOT NULL); CREATE TABLE shadow_rows(slot INTEGER PRIMARY KEY,entry_id TEXT,hash TEXT NOT NULL,json TEXT NOT NULL); CREATE INDEX shadow_entry_idx ON shadow_rows(entry_id);');}
    else if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='shadow_meta'").get())throw fail('不是已登记的影子索引，保留现有文件');
    const before=checkedIndex(db);
    if(!created&&!before)throw fail('已有影子索引缺少版本登记，保留未知文件');
    if(before&&before.anchor.archiveId!==anchor.archiveId)throw fail('旧影子索引绑定另一备份身份，禁止覆盖');
    if(before&&before.anchor.generation>anchor.generation)throw fail('拒绝回滚至较旧备份版本');
    if(before&&before.anchor.generation===anchor.generation&&(before.anchor.digest!==anchor.digest||before.anchor.count!==anchor.count))throw fail('同一版本的摘要或数量冲突');
    let base=before?.base??0;
    // Usual history writes prepend records. Preserve the old slots exactly
    // if the complete old vector is the new vector's suffix.
    const added=rows.length-(before?.sums.length??0);
    if(before&&added>0&&before.sums.every((sum,i)=>sum===rows[added+i].hash))base-=added;
    if(!Number.isSafeInteger(base)||!Number.isSafeInteger(base+rows.length))throw fail('索引位置溢出');
    const put=db.prepare('INSERT INTO shadow_rows(slot,entry_id,hash,json) VALUES(?,?,?,?) ON CONFLICT(slot) DO UPDATE SET entry_id=excluded.entry_id,hash=excluded.hash,json=excluded.json');
    let written=0,reused=0;
    for(const [i,row] of rows.entries()){
     const slot=base+i;if(before&&before.sums[slot-before.base]===row.hash){reused++;continue;}
     put.run(slot,row.entryId,row.hash,row.json);written++;
    }
    const removed=Number(db.prepare('DELETE FROM shadow_rows WHERE slot<? OR slot>=?').run(base,base+rows.length).changes);
    db.prepare('INSERT INTO shadow_meta VALUES(1,1,?,?,?,?,?) ON CONFLICT(singleton) DO UPDATE SET archive_id=excluded.archive_id,generation=excluded.generation,digest=excluded.digest,row_count=excluded.row_count,base=excluded.base').run(anchor.archiveId,anchor.generation,anchor.digest,anchor.count,base);
    const after=checkedIndex(db);
    if(!after||after.anchor.digest!==anchor.digest||after.anchor.generation!==anchor.generation||after.sums.length!==rows.length||!after.sums.every((sum,i)=>sum===rows[i].hash))throw fail('对账结果不一致，回滚影子更新');
    stable();db.exec('COMMIT');
    return {...anchor,format:1,authority:false,verified:true,written,reused,removed};
   }catch(error){db.exec('ROLLBACK');throw error;}
  }finally{db.close();}
 }
}
module.exports={HistoryShadowIndex};
