'use strict';
// Observed arrival and actual successful rule state are distinct. No
// fabricated creation timestamps; no writes from previews/diagnostics.
const fs=require('node:fs'),path=require('node:path'),{DatabaseSync}=require('node:sqlite'),{randomUUID}=require('node:crypto');
const {pathKey}=require('../shared/path-key'),{hasExactIdentity}=require('./safe-install'),{ruleHash}=require('./workflow-schema');
let location=null,writer=null;
const fail=message=>Object.assign(Error('拾年文件状态：'+message),{code:'RULE_STATE_UNAVAILABLE'});
function configureRuleState(file){if(writer)writer.close();writer=null;location=file;}
function closeRuleState(){if(writer)writer.close();writer=null;location=null;}
function configured(){return Boolean(location);}
function identity(stat){if(!hasExactIdentity(stat)||typeof stat.birthtimeNsExact!=='string'||BigInt(stat.birthtimeNsExact)<=0n)throw fail('文件实际身份或创建标记不可可靠核实');return JSON.stringify([stat.devExact,stat.inoExact,stat.birthtimeNsExact]);}
function exists(){try{const st=fs.lstatSync(location);if(!st.isFile()||st.isSymbolicLink())throw fail('状态库不是安全普通文件');return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}}
function openWriter(){if(!location)throw fail('未初始化');if(writer)return writer;fs.mkdirSync(path.dirname(location),{recursive:true,mode:0o700});exists();const db=new DatabaseSync(location);try{
 db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS observed(file_key TEXT NOT NULL,identity TEXT NOT NULL,first_seen INTEGER NOT NULL,last_seen INTEGER NOT NULL,present INTEGER NOT NULL,PRIMARY KEY(file_key,identity)); CREATE INDEX IF NOT EXISTS observed_present ON observed(file_key,present); CREATE TABLE IF NOT EXISTS success(identity TEXT NOT NULL,rule_id TEXT NOT NULL,rule_version TEXT NOT NULL,last_success INTEGER NOT NULL,history_id TEXT NOT NULL,rule_name TEXT,PRIMARY KEY(identity,rule_id,rule_version)); CREATE TABLE IF NOT EXISTS copy_attempt(id TEXT PRIMARY KEY,source_key TEXT NOT NULL,identity TEXT NOT NULL,content TEXT NOT NULL,rule_id TEXT NOT NULL,rule_version TEXT NOT NULL,target TEXT NOT NULL,phase TEXT NOT NULL,history_id TEXT,detail TEXT,updated_at TEXT NOT NULL, UNIQUE(source_key,identity,content,rule_id,rule_version)); CREATE INDEX IF NOT EXISTS copy_attempt_unfinished ON copy_attempt(source_key,identity,phase); CREATE TABLE IF NOT EXISTS rename_attempt(id TEXT PRIMARY KEY,identity TEXT NOT NULL,rule_id TEXT NOT NULL,rule_version TEXT NOT NULL,source TEXT NOT NULL,target TEXT NOT NULL,content TEXT NOT NULL,phase TEXT NOT NULL,history_id TEXT,detail TEXT,updated_at TEXT NOT NULL,UNIQUE(identity,rule_id,rule_version)); CREATE INDEX IF NOT EXISTS rename_attempt_identity ON rename_attempt(identity,phase);");
 if(process.platform!=='win32')fs.chmodSync(location,0o600);writer=db;return db;
}catch(e){db.close();throw e;}}
function read(fn){if(!location)throw fail('未初始化');if(writer)return fn(writer);if(!exists())return null;const db=new DatabaseSync(location,{readOnly:true});try{return fn(db);}finally{db.close();}}
async function observeBatch(updates,removed=[],now=Date.now()){
 if(!configured()||!updates.length&&!removed.length)return;
 const db=openWriter(),gone=db.prepare('UPDATE observed SET present=0 WHERE file_key=? AND present=1'),other=db.prepare('UPDATE observed SET present=0 WHERE file_key=? AND identity<>? AND present=1'),upsert=db.prepare('INSERT INTO observed(file_key,identity,first_seen,last_seen,present) VALUES(?,?,?,?,1) ON CONFLICT(file_key,identity) DO UPDATE SET first_seen=CASE WHEN observed.present=0 THEN excluded.first_seen ELSE observed.first_seen END,last_seen=excluded.last_seen,present=1');
 const chunks=[...removed.map(file=>({file,removed:true})),...updates];for(let i=0;i<chunks.length;i+=256){db.exec('BEGIN IMMEDIATE');try{for(const row of chunks.slice(i,i+256)){if(row.removed){gone.run(pathKey(row.file));continue;}let id;try{id=identity(row.stat);}catch{continue;}const key=pathKey(row.file);other.run(key,id);upsert.run(key,id,now,now);}db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}if(i+256<chunks.length)await new Promise(resolve=>setImmediate(resolve));}
}
function transferAfterDateWrite(file,previous,current){if(!configured()||!require('./safe-install').sameObjectId(previous,current))return;let oldId,newId;try{oldId=identity(previous);newId=identity(current);}catch{return;}if(oldId===newId)return;const old=read(db=>db.prepare('SELECT first_seen,last_seen,present FROM observed WHERE file_key=? AND identity=?').get(pathKey(file),oldId));const successes=read(db=>db.prepare('SELECT rule_id,rule_version,last_success,history_id,rule_name FROM success WHERE identity=?').all(oldId))||[];const db=openWriter();db.exec('BEGIN IMMEDIATE');try{if(old?.present){db.prepare('UPDATE observed SET present=0 WHERE file_key=? AND identity=?').run(pathKey(file),oldId);db.prepare('INSERT INTO observed VALUES(?,?,?,?,1) ON CONFLICT(file_key,identity) DO UPDATE SET first_seen=MIN(observed.first_seen,excluded.first_seen),last_seen=MAX(observed.last_seen,excluded.last_seen),present=1').run(pathKey(file),newId,old.first_seen,old.last_seen);}const put=db.prepare('INSERT OR IGNORE INTO success VALUES(?,?,?,?,?,?)');for(const row of successes)put.run(newId,row.rule_id,row.rule_version,row.last_success,row.history_id,row.rule_name);db.prepare('UPDATE OR IGNORE copy_attempt SET identity=? WHERE source_key=? AND identity=?').run(newId,pathKey(file),oldId);db.prepare('UPDATE OR IGNORE rename_attempt SET identity=? WHERE identity=?').run(newId,oldId);db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}}
function arrival(file,stat){const key=pathKey(file),id=identity(stat);return read(db=>db.prepare('SELECT first_seen,last_seen FROM observed WHERE file_key=? AND identity=? AND present=1').get(key,id))||null;}
function makeSuccessEvidence(rule,stat){if(!configured()||!rule?.id)return null;return{identity:identity(stat),ruleId:rule.id,ruleVersion:ruleHash(rule),ruleName:rule.name||''};}
function recordSuccess(items,now=Date.now()){
 if(!configured())return;
 const candidates=items.filter(x=>x.ruleStateEvidence&&x.id&&!x.error&&!x.skipped&&!x.pendingTrash&&!x.scriptError&&!x.tagError&&(!x.workflowPlan||x.workflowStatus==='completed')&&(x.trashed||x.target));
 if(!candidates.length)return;
 const db=openWriter(),renameDone=db.prepare("SELECT 1 FROM rename_attempt WHERE id=? AND phase='done'"),write=db.prepare('INSERT INTO success VALUES(?,?,?,?,?,?) ON CONFLICT(identity,rule_id,rule_version) DO UPDATE SET last_success=excluded.last_success,history_id=excluded.history_id,rule_name=excluded.rule_name WHERE excluded.last_success>=success.last_success');
 db.exec('BEGIN IMMEDIATE');try{for(const item of candidates){if(item.renameAttemptId&&!renameDone.get(item.renameAttemptId))continue;const e=item.ruleStateEvidence;const time=Date.parse(item.time);write.run(e.identity,String(e.ruleId),e.ruleVersion,Number.isFinite(time)?time:now,item.id,e.ruleName);}db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}
}

function lookupCopy(db,sourceKey,id,content,ruleId,version){
 return db.prepare("SELECT id,phase FROM copy_attempt WHERE source_key=? AND identity=? AND phase NOT IN ('done','abandoned') ORDER BY updated_at DESC LIMIT 1").get(sourceKey,id)||db.prepare('SELECT id,phase FROM copy_attempt WHERE source_key=? AND identity=? AND content=? AND rule_id=? AND rule_version=?').get(sourceKey,id,content,String(ruleId),version)||null;
}
function priorCopy(item,rule,stat,content){
 if(!configured()||!rule?.id)return null;
 const sourceKey=pathKey(item.source),id=identity(stat),version=ruleHash(rule);
 return read(db=>db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='copy_attempt'").get()?lookupCopy(db,sourceKey,id,content,rule.id,version):null);
}
function beginCopy(item,rule,stat,content){
 if(!configured()||!rule?.id||!item.target||!(/^[a-f0-9]{64}$/i.test(content)))throw fail('普通复制缺少可靠执行凭证');
 const sourceKey=pathKey(item.source),id=identity(stat),version=ruleHash(rule),db=openWriter();
 db.exec('BEGIN IMMEDIATE');try{
  const prior=lookupCopy(db,sourceKey,id,content,rule.id,version);
  if(prior){db.exec('COMMIT');return {...prior,blocked:true};}
  const attempt=randomUUID();db.prepare("INSERT INTO copy_attempt VALUES(?,?,?,?,?,?,?,'running',NULL,NULL,?)").run(attempt,sourceKey,id,content,String(rule.id),version,item.target,new Date().toISOString());db.exec('COMMIT');return{id:attempt,blocked:false};
 }catch(e){db.exec('ROLLBACK');throw e;}
}
function copyOutcome(id,phase,detail=null,historyId=null){
 if(!['failed','done','abandoned'].includes(phase))throw fail('普通复制登记阶段无效');
 const db=openWriter(),changed=db.prepare("UPDATE copy_attempt SET phase=?,detail=?,history_id=?,updated_at=? WHERE id=? AND phase='running'").run(phase,detail,historyId,new Date().toISOString(),id);
 if(changed.changes!==1)throw fail('普通复制登记无法可靠更新');
}
function recordCopyHistory(items){
 if(!configured())return;
 const candidates=items.filter(item=>item.copyAttemptId&&item.id&&!item.copyAttemptBlocked);
 if(!candidates.length)return;
 const db=openWriter();
 for(const item of candidates){
  const row=db.prepare('SELECT phase,content,target FROM copy_attempt WHERE id=?').get(item.copyAttemptId);
  if(row?.phase!=='running')continue;
  const success=!item.error&&!item.skipped&&!item.scriptError&&!item.tagError&&!item.undoUnavailable&&!item.pendingTrash&&!(item.pendingRecycle||[]).length&&!(item.replacementWarnings||[]).length&&item.target&&item.undoFingerprint&&pathKey(item.target)===pathKey(row.target)&&(item.script||item.tagsAfter||item.undoFingerprint===row.content);
  copyOutcome(item.copyAttemptId,success?'done':'failed',success?null:item.error||item.skipped||item.scriptError||item.tagError||'结果仍需人工核验',item.id);
 }
}
function listCopyAttempts(options={}){
 const limit=Math.max(1,Math.min(50,Math.floor(Number(options.limit)||20))),offset=Math.max(0,Math.min(1000000,Math.floor(Number(options.offset)||0)));
 if(!configured()||!exists())return{total:0,rows:[],offset,limit,nextOffset:null};
 // Open writer also migrates older rule-state databases before querying.
 const db=openWriter(),where=options.includeCompleted===true?'':"WHERE phase NOT IN ('done','abandoned')";
 const total=db.prepare('SELECT count(*) AS n FROM copy_attempt '+where).get().n,rows=db.prepare('SELECT id,source_key,rule_id,target,phase,history_id,detail,updated_at FROM copy_attempt '+where+' ORDER BY updated_at DESC,id DESC LIMIT ? OFFSET ?').all(limit,offset);
 return{total,rows,offset,limit,nextOffset:offset+limit<total?offset+limit:null};
}
function abandonCopy(id){
 const db=openWriter(),changed=db.prepare("UPDATE copy_attempt SET phase='abandoned',updated_at=? WHERE id=? AND phase IN ('running','failed')").run(new Date().toISOString(),id);
 if(changed.changes!==1)throw fail('该复制登记不存在或已确认');
}

// In-place moves keep the same inode and birth marker. Path is never the
// replay key, so a second scan after rename cannot add the prefix again.
function renameVersion(rule){return ruleHash({id:rule.id,action:'rename',renameTemplate:rule.renameTemplate||'',cleanNumberSuffix:rule.cleanNumberSuffix===true});}
function lookupRename(db,id,rule){return db.prepare("SELECT id,phase FROM rename_attempt WHERE identity=? AND phase<>'done' ORDER BY updated_at DESC LIMIT 1").get(id)||db.prepare('SELECT id,phase FROM rename_attempt WHERE identity=? AND rule_id=? AND rule_version=?').get(id,String(rule.id),renameVersion(rule))||null;}
function priorRename(rule,stat){
 if(!configured()||!rule?.id)throw fail('原地改名缺少持久规则状态');
 const id=identity(stat);return read(db=>db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='rename_attempt'").get()?lookupRename(db,id,rule):null);
}
function beginRename(item,rule,stat,content){
 if(!configured()||!rule?.id||!item.inPlaceRename||!item.target||!(/^[a-f0-9]{64}$/i.test(content)))throw fail('原地改名缺少执行凭证');
 const id=identity(stat),db=openWriter();db.exec('BEGIN IMMEDIATE');try{
 const prior=lookupRename(db,id,rule);if(prior){db.exec('COMMIT');return {...prior,blocked:true};}
 const attempt=randomUUID();db.prepare("INSERT INTO rename_attempt VALUES(?,?,?,?,?,?,?,'running',NULL,NULL,?)").run(attempt,id,String(rule.id),renameVersion(rule),item.source,item.target,content,new Date().toISOString());db.exec('COMMIT');return {id:attempt,blocked:false};
 }catch(e){db.exec('ROLLBACK');throw e;}
}
function finishRename(item,cleaned){
 if(!item.renameAttemptId||item.renameAttemptBlocked)return;
 const db=openWriter(),row=db.prepare("SELECT * FROM rename_attempt WHERE id=?").get(item.renameAttemptId);
 if(!row||row.phase!=='running')return;
 const ok=cleaned===true&&!item.error&&!item.skipped&&item.id&&item.fastMove===true&&item.undoFingerprint===row.content&&item.target===row.target;
 db.prepare("UPDATE rename_attempt SET phase=?,history_id=?,detail=?,updated_at=? WHERE id=? AND phase='running'").run(ok?'done':'failed',item.id||null,ok?(item.custodyRetention?.state==='retained'?'已确认原地改名，独立保管仍保留':null):item.error||item.skipped||'原地改名事务未完全确认',new Date().toISOString(),row.id);
}
function hasPendingRenames(){
 if(!configured())return false;return Boolean(read(db=>db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='rename_attempt'").get()&&db.prepare("SELECT 1 FROM rename_attempt WHERE phase<>'done' LIMIT 1").get()));
}
function pendingRename(stat){if(!configured()||!hasExactIdentity(stat))return null;return read(db=>db.prepare("SELECT id,phase FROM rename_attempt WHERE identity=? AND phase<>'done' LIMIT 1").get(identity(stat)))||null;}
function listRenameAttempts(options={}){
 const limit=Math.max(1,Math.min(50,Math.floor(Number(options.limit)||20))),offset=Math.max(0,Math.min(1000000,Math.floor(Number(options.offset)||0)));
 const empty={total:0,rows:[],offset,limit,nextOffset:null};if(!configured()||!exists())return empty;
 return read(db=>{if(!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='rename_attempt'").get())return empty;
 const where=options.includeCompleted===true?'':"WHERE phase<>'done'",total=db.prepare('SELECT count(*) AS n FROM rename_attempt '+where).get().n,rows=db.prepare('SELECT id,source,target,rule_id,phase,history_id,detail,updated_at FROM rename_attempt '+where+' ORDER BY updated_at DESC,id DESC LIMIT ? OFFSET ?').all(limit,offset);
 return{total,rows,offset,limit,nextOffset:offset+limit<total?offset+limit:null};})||empty;
}
async function reconcileHistory(history){if(!configured())return;for(let i=0;i<history.length;i+=256){recordSuccess(history.slice(i,i+256));recordCopyHistory(history.slice(i,i+256));if(i+256<history.length)await new Promise(resolve=>setImmediate(resolve));}}
function lastSuccess(rule,stat){if(!rule?.id)throw fail('没有稳定规则编号');const id=identity(stat);return read(db=>db.prepare('SELECT last_success,history_id FROM success WHERE identity=? AND rule_id=? AND rule_version=?').get(id,String(rule.id),ruleHash(rule)))||null;}
function recentSuccess(stat){const id=identity(stat);return read(db=>db.prepare('SELECT rule_name,rule_id,last_success FROM success WHERE identity=? ORDER BY last_success DESC LIMIT 10').all(id))||[];}
// Metadata-only, historical evidence for a verified current filesystem identity.
 // Never opens a writer or interprets a historical success as current bytes.
function inspectRecordedState(file,stat){
 if(!configured())return {available:false,observed:null,successes:[],pending:[]};
 const id=identity(stat),key=pathKey(file),empty={available:true,observed:null,successes:[],pending:[]};
 return read(db=>{
  const table=name=>Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
  const observed=table('observed')?db.prepare('SELECT first_seen,last_seen FROM observed WHERE file_key=? AND identity=? AND present=1').get(key,id)||null:null;
  const successes=table('success')?db.prepare('SELECT rule_name,rule_id,last_success FROM success WHERE identity=? ORDER BY last_success DESC,rule_id LIMIT 10').all(id):[];
  const pending=[];
  if(table('copy_attempt'))for(const row of db.prepare("SELECT id,rule_id,phase,updated_at FROM copy_attempt WHERE source_key=? AND identity=? AND phase NOT IN ('done','abandoned') ORDER BY updated_at DESC LIMIT 11").all(key,id))pending.push({kind:'copy',...row});
  if(table('rename_attempt'))for(const row of db.prepare("SELECT id,rule_id,phase,updated_at FROM rename_attempt WHERE identity=? AND phase<>'done' ORDER BY updated_at DESC LIMIT 11").all(id))pending.push({kind:'rename',...row});
  pending.sort((a,b)=>b.updated_at.localeCompare(a.updated_at)||a.id.localeCompare(b.id));
  return {available:true,observed,successes,pending:pending.slice(0,10),pendingTruncated:pending.length>10};
 })||empty;
}
function stats(){const counts=read(db=>({present:db.prepare('SELECT count(*) AS n FROM observed WHERE present=1').get().n,successes:db.prepare('SELECT count(*) AS n FROM success').get().n}));return counts||{present:0,successes:0};}
module.exports={inspectRecordedState,hasPendingRenames,pendingRename,listRenameAttempts,priorRename,beginRename,finishRename,priorCopy,beginCopy,recordCopyHistory,listCopyAttempts,abandonCopy,stats,configureRuleState,closeRuleState,configured,observeBatch,transferAfterDateWrite,arrival,makeSuccessEvidence,recordSuccess,reconcileHistory,lastSuccess,recentSuccess};
