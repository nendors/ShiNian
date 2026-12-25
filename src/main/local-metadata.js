'use strict';
// Application-local metadata, not Finder/Explorer tags. Stable per actual
// file identity and creation stamp, not a filename guess. Never networked.
const fs=require('node:fs'),path=require('node:path'),{DatabaseSync}=require('node:sqlite'),{randomUUID}=require('node:crypto');
const filesystem=require('./filesystem'),{sameRevision}=require('./safe-install');
const COLORS=['none','red','orange','yellow','green','blue','purple','gray'];
const MODES=['addTags','removeTags','clearTags','setColor','setComment','appendComment','clearComment'];
let location=null,writer=null;
const empty=()=>({tags:[],color:'none',comment:''});
const fail=message=>Object.assign(Error('拾年本地元数据：'+message),{code:'LOCAL_METADATA_UNAVAILABLE'});
function configureLocalMetadata(file){if(writer)writer.close();writer=null;location=file;}
function closeLocalMetadata(){if(writer)writer.close();writer=null;location=null;}
function legacyIdentity(st){return Number.isSafeInteger(st.dev)&&Number.isSafeInteger(st.ino)&&st.ino!==0&&Number.isFinite(st.birthtimeMs)&&st.birthtimeMs>0?JSON.stringify([st.dev,st.ino,st.birthtimeMs]):null;}
async function snapshot(file,expected){const result=await filesystem.identityStat(file);if(expected&&!sameRevision(expected,result.stat))throw fail('文件已变化');if(typeof result.identity!=='string'||typeof result.revision!=='string')throw fail('精确文件身份不可用');return result;}
function verifyData(d){if(!d||!Array.isArray(d.tags)||d.tags.length>100||d.tags.some(x=>typeof x!=='string'||!x.trim()||x.length>80||/[\x00-\x1f]/.test(x))||!COLORS.includes(d.color)||typeof d.comment!=='string'||d.comment.length>1024)throw fail('存储记录无效');return d;}
function readRow(db,key,legacy=null){const stmt=db.prepare('SELECT value FROM file_metadata WHERE identity=?');const row=stmt.get(key)||(legacy?stmt.get(legacy):null);return row?verifyData(JSON.parse(row.value)):empty();}
function dbExists(){try{const st=fs.lstatSync(location);if(!st.isFile()||st.isSymbolicLink())throw fail('数据库不是普通文件');return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}}
function readSnapshot(snap){
 if(!location)throw fail('尚未初始化，不能判断有无标签');
 const key=snap.identity,legacy=legacyIdentity(snap.stat);if(writer)return readRow(writer,key,legacy);if(!dbExists())return empty();
 const db=new DatabaseSync(location,{readOnly:true});try{return readRow(db,key,legacy);}finally{db.close();}
}
async function readLocalMetadata(file,expected=null){if(!location)throw fail('尚未初始化，不能判断有无标签');return readSnapshot(await snapshot(file,expected));}
function openWriter(){
 if(!location)throw fail('尚未初始化');if(writer)return writer;
 fs.mkdirSync(path.dirname(location),{recursive:true,mode:0o700});dbExists();const db=new DatabaseSync(location);
 try{db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS file_metadata(identity TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL); CREATE TABLE IF NOT EXISTS metadata_events(id TEXT PRIMARY KEY,identity TEXT NOT NULL,prior_value TEXT,prior_token TEXT,next_value TEXT NOT NULL,next_token TEXT NOT NULL,created_at TEXT NOT NULL,reverted_at TEXT)');if(process.platform!=='win32')fs.chmodSync(location,0o600);writer=db;return db;}catch(e){db.close();throw e;}
}
const captureToken=/\{capture\.[A-Za-z][A-Za-z0-9_]{0,31}(?::[A-Za-z0-9-]+)?\}/g,builtInToken=/\{(year|month|day|name|ext|keyword|rule)\}/g;
function validateTemplateSyntax(value){if(/[{}]/.test(value.replace(captureToken,'').replace(builtInToken,'')))throw fail('未知动态变量或模板格式无效');}
function validateMetadataAction(step){
 const mode=step.mode,template=step.template===true;if(!MODES.includes(mode))throw fail('未知元数据操作');
 if(['addTags','removeTags'].includes(mode)){if(!Array.isArray(step.tags)||!step.tags.length||step.tags.length>20||step.tags.some(x=>typeof x!=='string'||!x.trim()||x.length>80||/[\x00-\x1f]/.test(x)))throw fail('标签需为1–20个合法字符串');if(template)step.tags.forEach(validateTemplateSyntax);return {mode,tags:[...new Set(step.tags.map(x=>x.trim()))],...(template?{template:true}:{})};}
 if(mode==='setColor'){if(!COLORS.includes(step.color))throw fail('颜色标记无效');return {mode,color:step.color};}
 if(['setComment','appendComment'].includes(mode)){if(typeof step.comment!=='string'||!step.comment.trim()||step.comment.length>1024||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(step.comment))throw fail('注释需为1–1024字');if(template)validateTemplateSyntax(step.comment);return{mode,comment:step.comment,...(template?{template:true}:{})};}
 return {mode};
}
function expandMetadataAction(step,context){
 const command=validateMetadataAction(step);if(!command.template)return command;if(!context)throw fail('动态元数据必须由当前规则预检解析');
 const expand=value=>{validateTemplateSyntax(value);if(value.includes('{capture.')&&!context.captures)throw fail('动态捕获变量必须显式启用命名捕获');const captured=require('./capture-variables').expandCaptures(value,context.captures);return captured.replace(builtInToken,(_,key)=>{const v=context[key];if(typeof v!=='string'||!v)throw fail('动态变量无值：'+key);return v;});};
 const resolved={...command};delete resolved.template;if(resolved.tags)resolved.tags=resolved.tags.map(expand);if(resolved.comment)resolved.comment=expand(resolved.comment);return validateMetadataAction(resolved);
}
async function applyLocalMetadata(file,expected,step){
 const command=validateMetadataAction(step);if(command.template)throw fail('动态命令没有经过预检解析');const beforeStat=await snapshot(file,expected),key=beforeStat.identity;
 const before=readSnapshot(beforeStat),after={...before,tags:[...before.tags]};
 if(command.mode==='addTags')after.tags=[...new Set([...after.tags,...command.tags])];
 if(command.mode==='removeTags')after.tags=after.tags.filter(x=>!command.tags.includes(x));
 if(command.mode==='clearTags')after.tags=[];
 if(command.mode==='setColor')after.color=command.color;
 if(command.mode==='setComment')after.comment=command.comment;
 if(command.mode==='appendComment')after.comment=[after.comment,command.comment].filter(Boolean).join('\n');
 if(command.mode==='clearComment')after.comment='';
 verifyData(after);
 if((await snapshot(file)).revision!==beforeStat.revision)throw fail('写入前文件已变化');
 const db=openWriter(),id=randomUUID(),now=new Date().toISOString(),token=now+'#'+id,encoded=JSON.stringify(after);
 db.exec('BEGIN IMMEDIATE');try{
  const prior=db.prepare('SELECT value,updated_at FROM file_metadata WHERE identity=?').get(key);
  if(JSON.stringify(readRow(db,key,legacyIdentity(beforeStat.stat)))!==JSON.stringify(before))throw fail('同时出现元数据修改');
  db.prepare('INSERT INTO metadata_events(id,identity,prior_value,prior_token,next_value,next_token,created_at) VALUES(?,?,?,?,?,?,?)').run(id,key,prior?.value??null,prior?.updated_at??null,encoded,token,now);
  db.prepare('INSERT INTO file_metadata(identity,value,updated_at) VALUES(?,?,?) ON CONFLICT(identity) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at').run(key,encoded,token);
  db.exec('COMMIT');
 }catch(e){db.exec('ROLLBACK');throw e;}
 const actual=readRow(db,key);if(JSON.stringify(actual)!==JSON.stringify(after)||(await snapshot(file)).revision!==beforeStat.revision)throw fail('元数据写入后身份或内容变化，需核验');
 return {eventId:id,before:{tags:before.tags,color:before.color,commentLength:before.comment.length},after:{tags:after.tags,color:after.color,commentLength:after.comment.length}};
}
// Undo is an independent explicit metadata-only operation. Prior comments are
// retained in this local DB, not in workflow history or exported rule files.
async function revertLocalMetadata(file,eventId){
 if(typeof eventId!=='string'||!(/^[0-9a-f-]{36}$/i.test(eventId)))throw fail('恢复编号无效');
 const before=await snapshot(file);if(!location||!dbExists())throw fail('没有本机元数据登记');
 if((await snapshot(file)).revision!==before.revision)throw fail('文件已变化');
 const db=openWriter();let revertedAt;
 db.exec('BEGIN IMMEDIATE');try{
  const event=db.prepare('SELECT * FROM metadata_events WHERE id=?').get(eventId);
  if(!event||event.identity!==before.identity)throw fail('文件已替换或此操作不属于当前文件');
  if(event.reverted_at){revertedAt=event.reverted_at;}
  else {
   const row=db.prepare('SELECT value,updated_at FROM file_metadata WHERE identity=?').get(before.identity);
   if(!row||row.updated_at!==event.next_token||row.value!==event.next_value)throw fail('已有更新的元数据，请先恢复最近操作，禁止覆盖');
   if(event.prior_value!==null){verifyData(JSON.parse(event.prior_value));db.prepare('UPDATE file_metadata SET value=?,updated_at=? WHERE identity=?').run(event.prior_value,event.prior_token,before.identity);}
   else db.prepare('DELETE FROM file_metadata WHERE identity=?').run(before.identity);
   revertedAt=new Date().toISOString();db.prepare('UPDATE metadata_events SET reverted_at=? WHERE id=?').run(revertedAt,eventId);
  }
  db.exec('COMMIT');
 }catch(e){db.exec('ROLLBACK');throw e;}
 if((await snapshot(file)).revision!==before.revision)throw fail('恢复已登记，但文件随后发生变化，请人工核验');
 return {eventId,revertedAt};
}
function transferAfterDateWrite(previous,current){if(!location||!require('./safe-install').sameObjectId(previous,current)||typeof previous.birthtimeNsExact!=='string'||typeof current.birthtimeNsExact!=='string')return;const oldId=JSON.stringify([previous.devExact,previous.inoExact,previous.birthtimeNsExact]),newId=JSON.stringify([current.devExact,current.inoExact,current.birthtimeNsExact]);if(oldId===newId||!writer&&!dbExists())return;let value;const get=db=>db.prepare('SELECT value FROM file_metadata WHERE identity=?').get(oldId);if(writer)value=get(writer);else{const db=new DatabaseSync(location,{readOnly:true});try{value=get(db);}finally{db.close();}}if(!value)return;verifyData(JSON.parse(value.value));openWriter().prepare('INSERT OR IGNORE INTO file_metadata(identity,value,updated_at) VALUES(?,?,?)').run(newId,value.value,new Date().toISOString());}
module.exports={COLORS,MODES,transferAfterDateWrite,configureLocalMetadata,closeLocalMetadata,readLocalMetadata,applyLocalMetadata,validateMetadataAction,expandMetadataAction,revertLocalMetadata};
