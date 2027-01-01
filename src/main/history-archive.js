'use strict';
// Independent, append-only history protection. settings.json remains the
// live/backwards-compatible source; archive generations never silently
// replace it. SQLite stores only distinct row versions plus ordered lists.
const native=require('node:fs'),path=require('node:path'),{DatabaseSync}=require('node:sqlite'),{createHash,randomUUID}=require('node:crypto');
const hash=s=>createHash('sha256').update(s).digest('hex');
const MAX_MANIFEST_DEPTH=16,validHash=key=>typeof key==='string'&&/^[a-f0-9]{64}$/.test(key),validId=id=>typeof id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
const fail=message=>Object.assign(Error('独立历史备份：'+message),{code:'HISTORY_ARCHIVE_ERROR'});
function safeParent(file){const parent=path.dirname(file),root=path.parse(parent).root;let current=root;for(const part of ['',...path.relative(root,parent).split(path.sep).filter(Boolean)]){if(part)current=path.join(current,part);const st=native.lstatSync(current);if(!st.isDirectory()||st.isSymbolicLink())throw fail('历史备份路径经过链接或非普通目录');}}
function safeExisting(file){try{const st=native.lstatSync(file);if(!st.isFile()||st.isSymbolicLink())throw fail('历史数据库或其伴随文件不是普通文件');return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}}
function encode(history){
 if(!Array.isArray(history))throw fail('历史不是数组');
 const rows=history.map(record=>{if(!record||typeof record!=='object'||Array.isArray(record))throw fail('历史条目无效');const json=JSON.stringify(record);return {hash:hash(json),id:typeof record.id==='string'?record.id:null,json};});
 return {rows,digest:hash('['+rows.map(r=>r.json).join(',')+']'),manifest:JSON.stringify(rows.map(r=>r.hash))};
}
// Preserve old JSON-array manifests. New generations use a bounded, exact
// prefix/suffix delta when it is smaller; periodic full checkpoints bound
// reconstruction and keep single-entry updates from copying 10k hashes.
function manifestOf(db,generation,depth=0){
 if(!generation||!Number.isSafeInteger(generation.id)||!Number.isSafeInteger(generation.count)||generation.count<0||depth>MAX_MANIFEST_DEPTH)throw fail('历史备份顺序损坏');
 let encoded;try{encoded=JSON.parse(generation.manifest);}catch{throw fail('历史备份顺序损坏');}
 if(Array.isArray(encoded)){
  if(encoded.length!==generation.count||!encoded.every(validHash))throw fail('历史备份顺序损坏');
  return {members:encoded,depth:0};
 }
 if(!encoded||encoded.v!==1||!Number.isSafeInteger(encoded.base)||encoded.base<1||encoded.base>=generation.id||!Number.isSafeInteger(encoded.prefix)||encoded.prefix<0||!Number.isSafeInteger(encoded.suffix)||encoded.suffix<0||!Array.isArray(encoded.insert)||!encoded.insert.every(validHash))throw fail('历史备份增量顺序损坏');
 const previous=db.prepare('SELECT id,count,manifest FROM generations WHERE id=?').get(encoded.base);
 const base=manifestOf(db,previous,depth+1),{members}=base;
 if(encoded.prefix+encoded.suffix>members.length||encoded.prefix+encoded.suffix+encoded.insert.length!==generation.count)throw fail('历史备份增量范围损坏');
 return {members:[...members.slice(0,encoded.prefix),...encoded.insert,...(encoded.suffix?members.slice(-encoded.suffix):[])],depth:base.depth+1};
}
function compactManifest(snapshot,previous,last){
 if(!previous||previous.depth>=MAX_MANIFEST_DEPTH)return snapshot.manifest;
 const before=previous.members,after=snapshot.rows.map(r=>r.hash),max=Math.min(before.length,after.length);
 let prefix=0,suffix=0;
 while(prefix<max&&before[prefix]===after[prefix])prefix++;
 while(suffix<max-prefix&&before[before.length-1-suffix]===after[after.length-1-suffix])suffix++;
 const delta=JSON.stringify({v:1,base:last.id,prefix,suffix,insert:after.slice(prefix,after.length-suffix)});
 return delta.length<snapshot.manifest.length?delta:snapshot.manifest;
}
class HistoryArchive{
 constructor(file){this.file=file;}
 paths(){safeParent(this.file);const exists=safeExisting(this.file);safeExisting(this.file+'-wal');safeExisting(this.file+'-shm');return exists;}
 open(readOnly=false){
  const exists=this.paths();if(readOnly&&!exists)return null;
  if(!readOnly)native.mkdirSync(path.dirname(this.file),{recursive:true,mode:0o700});
  const db=new DatabaseSync(this.file,readOnly?{readOnly:true}:{});
  try{if(!readOnly){db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS history_rows(hash TEXT PRIMARY KEY, entry_id TEXT, json TEXT NOT NULL); CREATE TABLE IF NOT EXISTS archive_identity(singleton INTEGER PRIMARY KEY CHECK(singleton=1), id TEXT NOT NULL UNIQUE); CREATE INDEX IF NOT EXISTS history_entry_idx ON history_rows(entry_id); CREATE TABLE IF NOT EXISTS generations(id INTEGER PRIMARY KEY AUTOINCREMENT,digest TEXT NOT NULL,manifest TEXT NOT NULL,count INTEGER NOT NULL,phase TEXT NOT NULL,created_at TEXT NOT NULL,committed_at TEXT); CREATE INDEX IF NOT EXISTS history_generation_phase ON generations(phase,id);");if(process.platform!=='win32')native.chmodSync(this.file,0o600);}return db;}
  catch(error){db.close();throw error;}
 }
 identity(db,expectedId=null,create=false){
  let row;try{row=db.prepare('SELECT id FROM archive_identity WHERE singleton=1').get();}catch(error){throw fail('独立历史库身份缺失');}
  if(expectedId!==null&&(!validId(expectedId)||row?.id!==expectedId))throw fail('独立历史库身份不匹配，禁止覆盖或另建备份');
  if(!row&&create){row={id:randomUUID()};db.prepare('INSERT INTO archive_identity(singleton,id) VALUES(1,?)').run(row.id);}
  if(!validId(row?.id))throw fail('独立历史库身份缺失或无效');
  return row.id;
 }
 assertAnchor(expectedId,expectedDigest=null){
  const db=this.open(true);if(!db)throw fail('已登记的独立历史库缺失');
  try{const id=this.identity(db,expectedId);if(expectedDigest!==null){const last=db.prepare("SELECT digest FROM generations WHERE phase='committed' ORDER BY id DESC LIMIT 1").get();if(last?.digest!==expectedDigest)throw fail('独立历史库已回退或提交摘要不匹配');}return id;}finally{db.close();}
 }
 prepare(history,{verifyExisting=false,expectedId=null,expectedDigest=null,requireCurrent=false}={}){
  if(expectedId!==null)this.assertAnchor(expectedId,expectedDigest);
  const snapshot=encode(history),db=this.open();
  try{
   db.exec('BEGIN IMMEDIATE');
   try{
    const archiveId=this.identity(db,expectedId,true),last=db.prepare('SELECT id,digest,manifest,count,phase FROM generations ORDER BY id DESC LIMIT 1').get(),get=db.prepare('SELECT json FROM history_rows WHERE hash=?');
    const committed=db.prepare("SELECT digest FROM generations WHERE phase='committed' ORDER BY id DESC LIMIT 1").get();
    if(expectedDigest!==null&&committed?.digest!==expectedDigest)throw fail('独立历史库已回退或提交摘要不匹配');
    if(requireCurrent&&last?.digest!==snapshot.digest&&committed?.digest!==snapshot.digest)throw fail('当前设置与独立历史库最新已确认/待确认批次不匹配，禁止静默重建');
    const prior=last?manifestOf(db,last):null;
    if(last?.digest===snapshot.digest){if(last.count!==snapshot.rows.length||JSON.stringify(prior.members)!==snapshot.manifest)throw fail('快照摘要与顺序不一致');if(verifyExisting)for(const row of snapshot.rows)if(get.get(row.hash)?.json!==row.json)throw fail('现有备份条目缺失或内容不一致，原设置保留');db.exec('COMMIT');return {id:last.id,archiveId,digest:snapshot.digest,count:last.count,phase:last.phase,newRows:0};}
    const previous=new Set(prior?.members||[]),put=db.prepare('INSERT OR IGNORE INTO history_rows(hash,entry_id,json) VALUES(?,?,?)');let newRows=0;
    for(const row of snapshot.rows)if(!previous.has(row.hash)){const inserted=put.run(row.hash,row.id,row.json);if(inserted.changes)newRows++;else if(get.get(row.hash)?.json!==row.json)throw fail('历史记录摘要冲突');previous.add(row.hash);}else if(verifyExisting&&get.get(row.hash)?.json!==row.json)throw fail('现有备份条目缺失或内容不一致，原设置保留');
    const result=db.prepare("INSERT INTO generations(digest,manifest,count,phase,created_at) VALUES(?,?,?,'prepared',?)").run(snapshot.digest,compactManifest(snapshot,prior,last),snapshot.rows.length,new Date().toISOString());
    db.exec('COMMIT');return {id:Number(result.lastInsertRowid),archiveId,digest:snapshot.digest,count:snapshot.rows.length,phase:'prepared',newRows};
   }catch(error){db.exec('ROLLBACK');throw error;}
  }finally{db.close();}
 }
 commit(token){
  if(!Number.isSafeInteger(token?.id)||!validId(token.archiveId)||!/^[a-f0-9]{64}$/.test(token.digest||''))throw fail('备份确认令牌无效');
  this.assertAnchor(token.archiveId);const db=this.open();try{this.identity(db,token.archiveId);const row=db.prepare('SELECT digest,phase FROM generations WHERE id=?').get(token.id);if(!row||row.digest!==token.digest)throw fail('备份确认摘要不一致');if(row.phase==='committed')return true;if(row.phase!=='prepared')throw fail('备份阶段不明');
   const out=db.prepare("UPDATE generations SET phase='committed',committed_at=? WHERE id=? AND digest=? AND phase='prepared'").run(new Date().toISOString(),token.id,token.digest);if(out.changes!==1)throw fail('确认未持久化');return true;
  }finally{db.close();}
 }
 observeDurable(history,expectedId=null){const token=this.prepare(history,{verifyExisting:true,expectedId,requireCurrent:expectedId!==null});this.commit(token);return token;}
 status(){
  const db=this.open(true);if(!db)return {available:false,committed:null,prepared:0,generations:0,rowVersions:0};
  try{return {available:true,committed:db.prepare("SELECT id,digest,count,created_at,committed_at FROM generations WHERE phase='committed' ORDER BY id DESC LIMIT 1").get()||null,largest:db.prepare("SELECT id,digest,count,created_at,committed_at FROM generations WHERE phase='committed' ORDER BY count DESC,id DESC LIMIT 1").get()||null,recent:db.prepare("SELECT id,digest,count,created_at,committed_at FROM generations WHERE phase='committed' ORDER BY id DESC LIMIT 20").all(),prepared:db.prepare("SELECT count(*) n FROM generations WHERE phase='prepared'").get().n,generations:db.prepare('SELECT count(*) n FROM generations').get().n,rowVersions:db.prepare('SELECT count(*) n FROM history_rows').get().n};}finally{db.close();}
 }
 // Stream the exact committed generation and verify all bytes without
 // joining JSON strings or parsing every object merely to display 20 rows.
 // A read transaction holds one snapshot; no unchecked partial pages escape
 // when an off-page row or generation digest is corrupted.
 pageCommitted(id,offset=0,expectedId=null,options={}){
  if(!Number.isSafeInteger(id)||id<1||!Number.isSafeInteger(offset)||offset<0||!options||typeof options!=='object'||Array.isArray(options)||Object.keys(options).some(k=>!['query','filter'].includes(k)))throw fail('历史分页参数无效');
  const query=options.query??'',filter=options.filter??'all';
  if(typeof query!=='string'||query.length>256||/[\u0000-\u001f\u007f]/u.test(query)||!['all','todo','review','error','undone','success'].includes(filter))throw fail('历史筛选参数无效');
  const db=this.open(true);if(!db)throw fail('尚无独立历史备份');
  try{
   db.exec('BEGIN');this.identity(db,expectedId);
   const generation=db.prepare("SELECT id,digest,manifest,count,created_at,committed_at FROM generations WHERE phase='committed' AND id=?").get(id);if(!generation)throw fail('没有已确认的历史备份');
   const {members}=manifestOf(db,generation),get=db.prepare('SELECT json FROM history_rows WHERE hash=?'),digest=createHash('sha256');digest.update('[');
   const rows=[],limit=20,model=require('../shared/task-history'),filtered=filter!=='all'||query.trim().length>0;
   let matched=0;
   for(let i=0;i<members.length;i++){
    const key=members[i],row=get.get(key);if(!row||hash(row.json)!==key)throw fail('历史条目缺失或损坏');
    if(i)digest.update(',');digest.update(row.json);
    let h=null;
    if(filtered){h=JSON.parse(row.json);if(!model.matches(h,filter)||!model.searchMatches(h,query))continue;}
    if(matched>=offset&&rows.length<limit){h??=JSON.parse(row.json);rows.push({index:i,id:h.id||null,source:h.source||null,target:h.target||null,time:h.time||null,action:h.action||null,undoneAt:h.undoneAt||null,replacedAt:h.replacedAt||null,error:h.error||null,skipped:h.skipped||null});}
    matched++;
   }
   digest.update(']');if(digest.digest('hex')!==generation.digest)throw fail('整批历史摘要校验失败');
   db.exec('COMMIT');const start=Math.min(offset,matched);
   return {generation:generation.id,digest:generation.digest,count:generation.count,matched,offset:start,nextOffset:start+limit<matched?start+limit:null,rows};
  }finally{db.close();}
 }
 latestCommitted(id=null){
  if(id!==null&&(!Number.isSafeInteger(id)||id<1))throw fail('历史批次编号无效');
  const db=this.open(true);if(!db)throw fail('尚无独立历史备份');
  try{
   const generation=id===null?db.prepare("SELECT id,digest,manifest,count,created_at,committed_at FROM generations WHERE phase='committed' ORDER BY id DESC LIMIT 1").get():db.prepare("SELECT id,digest,manifest,count,created_at,committed_at FROM generations WHERE phase='committed' AND id=?").get(id);if(!generation)throw fail('没有已确认的历史备份');
   const {members}=manifestOf(db,generation);
   const get=db.prepare('SELECT json FROM history_rows WHERE hash=?'),records=[];
   for(const key of members){if(typeof key!=='string'||!/^[a-f0-9]{64}$/.test(key))throw fail('历史条目摘要损坏');const row=get.get(key);if(!row||hash(row.json)!==key)throw fail('历史条目缺失或损坏');records.push(row.json);}
   const text='['+records.join(',')+']';if(hash(text)!==generation.digest)throw fail('整批历史摘要校验失败');
   return {id:generation.id,digest:generation.digest,count:generation.count,committedAt:generation.committed_at,history:JSON.parse(text)};
  }finally{db.close();}
 }
}
module.exports={HistoryArchive,encode};
