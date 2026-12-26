'use strict';
// Durable local attempt history. A crash after a step starts is ambiguous:
// never rerun an unfinished workflow automatically, especially scripts.
const {DatabaseSync}=require('node:sqlite'),{randomUUID,createHash}=require('node:crypto');
const {pathKey}=require('../shared/path-key'),{signature,legacySignature}=require('../shared/file-signature');
const {hasExactIdentity,reliableIdentity}=require('./safe-install');
const native=require('node:fs');
class WorkflowJournal{
 constructor(file){
  if(native.existsSync(file)){const st=native.lstatSync(file);if(!st.isFile()||st.isSymbolicLink())throw Error('动作链状态库不是安全普通文件');}
  this.db=new DatabaseSync(file);
  if(process.platform!=='win32')native.chmodSync(file,0o600);
  this.db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,run_key TEXT UNIQUE NOT NULL,source_key TEXT NOT NULL,identity TEXT NOT NULL,revision TEXT NOT NULL,rule_id TEXT,rule_version TEXT NOT NULL,phase TEXT NOT NULL,step INTEGER NOT NULL,plan TEXT NOT NULL,evidence TEXT NOT NULL,updated_at TEXT NOT NULL); CREATE INDEX IF NOT EXISTS workflow_unfinished ON runs(source_key,identity,phase); CREATE INDEX IF NOT EXISTS workflow_updated ON runs(updated_at DESC); CREATE TABLE IF NOT EXISTS sftp_retries(run_id TEXT NOT NULL,step_index INTEGER NOT NULL,state TEXT NOT NULL,intent TEXT,evidence TEXT,updated_at TEXT NOT NULL,PRIMARY KEY(run_id,step_index));");
 }
 keys(item,stat){
  if(!reliableIdentity(stat))throw Error('文件没有可靠身份，禁止自动执行动作链');
  if(!/^[a-f0-9]{64}$/i.test(stat.workflowFingerprint||''))throw Error('动作链来源缺少完整内容指纹');
  const sourceKey=pathKey(item.source),legacyIdentity=stat.dev+':'+stat.ino,identity=hasExactIdentity(stat)?'v2:'+stat.devExact+':'+stat.inoExact:legacyIdentity,revision=signature(stat)+':'+stat.workflowFingerprint,ruleVersion=item.workflowPlan.ruleVersion,ruleId=item.ruleId||null;
  const hash=(i,r)=>createHash('sha256').update(JSON.stringify([sourceKey,i,r,ruleId,ruleVersion])).digest('hex');
  return {sourceKey,identity,revision,ruleVersion,ruleId,key:hash(identity,revision),legacyIdentity,legacyKey:hash(legacyIdentity,legacySignature(stat)+':'+stat.workflowFingerprint)};
 }
 lookup(item,stat){
  const {sourceKey,identity,key,legacyIdentity,legacyKey}=this.keys(item,stat);
  return this.db.prepare("SELECT id,phase FROM runs WHERE source_key=? AND identity IN (?,?) AND phase NOT IN ('done','abandoned') ORDER BY updated_at DESC LIMIT 1").get(sourceKey,identity,legacyIdentity)||this.db.prepare('SELECT id,phase FROM runs WHERE run_key IN (?,?) LIMIT 1').get(key,legacyKey)||null;
 }
 begin(item,stat){
  const {sourceKey,identity,revision,ruleVersion,ruleId,key}=this.keys(item,stat);
  this.db.exec('BEGIN IMMEDIATE');
  try{
   const existing=this.lookup(item,stat);
   if(existing){this.db.exec('COMMIT');return {id:existing.id,blocked:true,phase:existing.phase};}
   const id=randomUUID();this.db.prepare("INSERT INTO runs VALUES (?,?,?,?,?,?,?,'running',-1,?,'[]',?)").run(id,key,sourceKey,identity,revision,ruleId,ruleVersion,JSON.stringify(item.workflowPlan),new Date().toISOString());this.db.exec('COMMIT');return{id,blocked:false};
  }catch(error){this.db.exec('ROLLBACK');throw error;}
 }
 update(id,phase,step,evidence){
  if(!['running','steps-completed','failed','done'].includes(phase)||!Number.isInteger(step)||step<0||step>12)throw Error('动作链登记阶段无效');
  const row=this.db.prepare('SELECT phase,step FROM runs WHERE id=?').get(id);
  if(!row||row.phase==='done'||row.phase==='failed'||step<row.step||step>row.step+1||(phase==='done'&&row.phase!=='steps-completed'))throw Error('动作链登记顺序不一致');
  const changed=this.db.prepare('UPDATE runs SET phase=?,step=?,evidence=?,updated_at=? WHERE id=?').run(phase,step,JSON.stringify(evidence),new Date().toISOString(),id);
  if(changed.changes!==1)throw Error('动作链登记未持久化');
 }
 resumeWait(id,step,evidence){
  const row=this.db.prepare('SELECT phase,step,evidence FROM runs WHERE id=?').get(id);
  if(!row||row.phase!=='failed'||row.step!==step||row.evidence!==JSON.stringify(evidence)||step<1||evidence[step]?.type!=='wait'||evidence[step]?.status!=='failed'||evidence[step]?.resumeEligible!==true||!evidence.slice(0,step).every(e=>e.status==='completed')||!evidence.slice(step+1).every(e=>e.status==='not-run'))throw Error('仅允许恢复已明确取消且证据一致的等待');
  const changed=this.db.prepare("UPDATE runs SET phase='running',updated_at=? WHERE id=? AND phase='failed' AND step=? AND evidence=?").run(new Date().toISOString(),id,step,JSON.stringify(evidence));
  if(changed.changes!==1)throw Error('等待恢复登记未持久化');
  return {id};
 }
 abandon(id){
  const row=this.db.prepare('SELECT phase FROM runs WHERE id=?').get(id);if(!row||!['running','failed','steps-completed'].includes(row.phase))throw Error('该动作链已完成、终止或不存在');
  const result=this.db.prepare("UPDATE runs SET phase='abandoned',updated_at=? WHERE id=? AND phase IN ('running','failed','steps-completed')").run(new Date().toISOString(),id);
  if(result.changes!==1)throw Error('未能保存人工终止状态');
 }
 beginSftpRetry(id,index){
  this.db.exec('BEGIN IMMEDIATE');
  try{
   const run=this.get(id);const {row}=require('./sftp-recovery').recoveryContext(run,index);
   if(run.phase!=='failed'||run.step!==index||row.status!=='failed'||!run.evidence.slice(0,index).every(e=>e.status==='completed')||!run.evidence.slice(index+1).every(e=>e.status==='not-run'))throw Error('仅允许单独重发明确失败的SFTP步骤，原动作链不重放');
   if(this.db.prepare('SELECT 1 FROM sftp_retries WHERE run_id=? AND step_index=?').get(id,index))throw Error('已有人工重发登记，不自动再次尝试');
   this.db.prepare("INSERT INTO sftp_retries VALUES(?,?,'running',NULL,NULL,?)").run(id,index,new Date().toISOString());this.db.exec('COMMIT');
  }catch(e){this.db.exec('ROLLBACK');throw e;}
 }
 prepareSftpRetry(id,index,intent){
  const run=this.get(id),{row}=require('./sftp-recovery').recoveryContext(run,index);
  if(!intent||intent.destination!==row.remoteIntent.destination||intent.temporary===row.remoteIntent.temporary||intent.bytes!==row.remoteIntent.bytes||intent.sha256!==row.remoteIntent.sha256||intent.hostBinding!==row.remoteIntent.hostBinding)throw Error('重发意图与原登记不一致');
  const changed=this.db.prepare("UPDATE sftp_retries SET intent=?,updated_at=? WHERE run_id=? AND step_index=? AND state='running' AND intent IS NULL").run(JSON.stringify(intent),new Date().toISOString(),id,index);
  if(changed.changes!==1)throw Error('重发意图未持久登记');
 }
 finishSftpRetry(id,index,evidence=null){
  const current=this.sftpRetry(id,index);
  if(!current||current.state!=='running')throw Error('重发登记不存在或已结束');
  if(evidence&&(!current.intent||evidence.remoteVerified!==true||evidence.sourceRetained!==true||evidence.destination!==current.intent.destination||evidence.temporary!==current.intent.temporary||evidence.bytes!==current.intent.bytes||evidence.sha256!==current.intent.sha256))throw Error('重发核验结果与登记不一致');
  const changed=this.db.prepare("UPDATE sftp_retries SET state=?,evidence=?,updated_at=? WHERE run_id=? AND step_index=? AND state='running'").run(evidence?'verified':'failed',evidence?JSON.stringify(evidence):null,new Date().toISOString(),id,index);
  if(changed.changes!==1)throw Error('重发结果未持久登记');
  return this.sftpRetry(id,index);
 }
 sftpRetry(id,index){const row=this.db.prepare('SELECT * FROM sftp_retries WHERE run_id=? AND step_index=?').get(id,index);return row?{index:row.step_index,state:row.state,intent:row.intent?JSON.parse(row.intent):null,evidence:row.evidence?JSON.parse(row.evidence):null,updatedAt:row.updated_at}:null;}
 sftpRetries(id){return this.db.prepare('SELECT step_index FROM sftp_retries WHERE run_id=? ORDER BY step_index').all(id).map(x=>this.sftpRetry(id,x.step_index));}
 get(id){const row=this.db.prepare('SELECT * FROM runs WHERE id=?').get(id);return row?{...row,plan:JSON.parse(row.plan),evidence:JSON.parse(row.evidence)}:null;}
 list(options={}){
  const limit=Math.max(1,Math.min(50,Math.floor(Number(options.limit)||20))),offset=Math.max(0,Math.min(1000000,Math.floor(Number(options.offset)||0))),includeCompleted=options.includeCompleted===true;
  const where=includeCompleted?'':"WHERE phase NOT IN ('done','abandoned')";
  const total=this.db.prepare('SELECT count(*) AS n FROM runs '+where).get().n;
  const rows=this.db.prepare('SELECT id,source_key,rule_id,phase,step,evidence,plan,updated_at FROM runs '+where+' ORDER BY updated_at DESC,id DESC LIMIT ? OFFSET ?').all(limit,offset);
  return {total,offset,limit,rows:rows.map(({plan,...row})=>({...row,evidence:JSON.parse(row.evidence),preview:JSON.parse(plan).preview||[],sftpRetries:this.sftpRetries(row.id)})),nextOffset:offset+limit<total?offset+limit:null};
 }
 close(){this.db.close();}
}
let file=null,instance=null;
function configureWorkflowJournal(p){if(instance)instance.close();instance=null;file=p;}
function getWorkflowJournal(){if(!file)throw Error('动作链持久登记尚未初始化，禁止自动执行');return instance??=new WorkflowJournal(file);}
function listWorkflowRuns(options={}){if(!file||!native.existsSync(file))return {rows:[],total:0,offset:0,limit:20,nextOffset:null};return getWorkflowJournal().list(options);}
function closeWorkflowJournal(){if(instance)instance.close();instance=null;file=null;}
module.exports={WorkflowJournal,configureWorkflowJournal,getWorkflowJournal,listWorkflowRuns,closeWorkflowJournal};
