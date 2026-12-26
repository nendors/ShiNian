'use strict';
// User-configured local additive schedules. No default jobs, no remote
// deletion/overwrite, no execution on replaced roots, no blind crash replay.
const path=require('node:path'),native=require('node:fs'),{DatabaseSync}=require('node:sqlite'),{randomUUID}=require('node:crypto');
const {IncrementalSync,eligibleRoots,rootProof,checkedRoots,rootEvidence,localResidency,requireResidency}=require('./incremental-sync'),{hasExactIdentity,sameIdentity}=require('./safe-install'),{isPaused}=require('./watch-pause'),{samePath}=require('../shared/path-key');
const intervals=new Set([15,30,60,120,360,1440]);
const fail=(message,code='AUTO_SYNC_INVALID')=>Object.assign(Error('自动增量同步：'+message),{code});
const paused=()=>fail('全局/目录/任务已暂停或正在退出','AUTO_SYNC_PAUSED');
class AutoSyncJobs{
 constructor({file,settings,history,save,broadcast=()=>{},trash,cloudCheck,progress=()=>{},fileTasks,isQuitting=()=>false,isRecoveryBlocked=()=>false,now=()=>Date.now(),onError=()=>{},residency=localResidency,privateRoots=()=>[]}){
  Object.assign(this,{file,settings,history,save,broadcast,trash,cloudCheck,progress,fileTasks,isQuitting,isRecoveryBlocked,now,onError,residency,privateRoots});this.db=null;this.active=null;this.timer=null;this.closed=false;
 }
 open(create=false){
  if(this.closed)throw fail('任务库已关闭');if(this.db)return this.db;
  try{const st=native.lstatSync(this.file);if(!st.isFile()||st.isSymbolicLink())throw fail('本机任务库路径不安全');}catch(e){if(e.code==='ENOENT'&&!create)return null;if(e.code!=='ENOENT')throw e;}
  native.mkdirSync(path.dirname(this.file),{recursive:true,mode:0o700});const db=new DatabaseSync(this.file);
  try{db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,source TEXT NOT NULL,target TEXT NOT NULL,source_proof TEXT NOT NULL,target_proof TEXT NOT NULL,interval_minutes INTEGER NOT NULL,enabled INTEGER NOT NULL,next_run INTEGER NOT NULL,last_run INTEGER,status TEXT NOT NULL,last_result TEXT,created_at INTEGER NOT NULL,empty_folders INTEGER NOT NULL DEFAULT 0)");if(!db.prepare('PRAGMA table_info(jobs)').all().some(c=>c.name==='empty_folders'))db.exec('ALTER TABLE jobs ADD COLUMN empty_folders INTEGER NOT NULL DEFAULT 0');if(process.platform!=='win32')native.chmodSync(this.file,0o600);
   // A previous running record is uncertain. The next process never repeats
   // it without the user explicitly reviewing/re-enabling the job.
   db.prepare("UPDATE jobs SET enabled=0,status='interrupted',last_result=? WHERE status='running'").run(JSON.stringify({reason:'上次执行未完整确认；核对恢复登记后人工重新启用。'}));this.db=db;return db;
  }catch(e){db.close();throw e;}
 }
 publicRow(row){return{id:row.id,source:row.source,target:row.target,interval:row.interval_minutes,includeEmptyFolders:Boolean(row.empty_folders),enabled:Boolean(row.enabled),nextRun:row.next_run,lastRun:row.last_run,status:row.status,lastResult:row.last_result?JSON.parse(row.last_result):null};}
 list(){return(this.open()?.prepare('SELECT * FROM jobs ORDER BY created_at,id').all()||[]).map(r=>this.publicRow(r));}
 row(id){return this.open()?.prepare('SELECT * FROM jobs WHERE id=?').get(id);}
 async add(source,target,interval,confirmed,includeEmptyFolders=false){
  if(confirmed!==true||!intervals.has(interval)||typeof includeEmptyFolders!=='boolean')throw fail('需要明确确认仅新增任务及有效检查间隔');
  if(typeof source!=='string'||typeof target!=='string'||!path.isAbsolute(source)||!path.isAbsolute(target)||/[\x00-\x1f]/.test(source+target)||process.platform==='win32'&&(/^\\\\/.test(source)||/^\\\\/.test(target)))throw fail('仅支持明确选择的本机绝对目录');
  source=path.resolve(source);target=path.resolve(target);const cfg=this.settings();
  eligibleRoots(source,target,cfg.syncProtectedRoots||[],cfg.watches||[],this.privateRoots());
  const [a,b]=await Promise.all([rootProof(source),rootProof(target)]);if(!hasExactIdentity(a)||!hasExactIdentity(b)||sameIdentity(a,b))throw fail('目录身份不可核验或实际相同');
  if(this.cloudCheck&&(await this.cloudCheck([source,target],{strictRoots:cfg.syncProtectedRoots||[]})).size)throw fail('目录含仅在线或未知状态，不能授权后台同步');
  await requireResidency(this.residency,[source,target],true);await checkedRoots(source,target,{source:a,target:b});
  const db=this.open(true);const all=db.prepare('SELECT source,target FROM jobs').all();if(all.length>=32)throw fail('最多32项本机任务');
  const {protectionContains}=require('./sync-protection');if(all.some(r=>[r.source,r.target].some(root=>[source,target].some(p=>protectionContains(root,p)||protectionContains(p,root)))))throw fail('任务与已有自动同步目录重叠，避免循环或重复');
  const id=randomUUID(),now=this.now();db.prepare('INSERT INTO jobs(id,source,target,source_proof,target_proof,interval_minutes,enabled,next_run,last_run,status,last_result,created_at,empty_folders) VALUES(?,?,?,?,?,?,1,?,NULL,?,NULL,?,?)').run(id,source,target,JSON.stringify(rootEvidence(a)),JSON.stringify(rootEvidence(b)),interval,now+interval*60000,'scheduled',now,includeEmptyFolders?1:0);return this.list();
 }
 async toggle(id,enabled){
  if(typeof enabled!=='boolean')throw fail('无效的启停设置');const row=this.row(id);if(!row)throw fail('任务不存在');
  if(enabled){const cfg=this.settings();eligibleRoots(row.source,row.target,cfg.syncProtectedRoots||[],cfg.watches||[],this.privateRoots());await checkedRoots(row.source,row.target,{source:JSON.parse(row.source_proof),target:JSON.parse(row.target_proof)});
   if(this.active===id)throw fail('等待本次任务结束再启用');if(this.open().prepare("UPDATE jobs SET enabled=1,status='scheduled',next_run=? WHERE id=?").run(this.now()+row.interval_minutes*60000,id).changes!==1)throw fail('任务已变化');
  }else this.open().prepare("UPDATE jobs SET enabled=0,status=CASE WHEN status='running' THEN status ELSE 'paused' END WHERE id=?").run(id);
  return this.list();
 }
 remove(id){if(this.active===id)throw fail('任务正在执行，请先暂停并等待当前文件完成');const db=this.open();if(db)db.prepare('DELETE FROM jobs WHERE id=?').run(id);return this.list();}
 runSoon(id){if(this.active===id)throw fail('任务已在执行');const row=this.row(id);if(!row?.enabled)throw fail('任务未启用');this.open().prepare('UPDATE jobs SET next_run=? WHERE id=?').run(this.now(),id);return this.list();}
 checkAllowed(row){
  const cfg=this.settings();if(this.closed||this.isQuitting()||this.isRecoveryBlocked()||cfg.paused||!this.row(row.id)?.enabled||isPaused(row.source,cfg.pausedWatchRoots||[])||isPaused(row.target,cfg.pausedWatchRoots||[]))throw paused();
  eligibleRoots(row.source,row.target,cfg.syncProtectedRoots||[],cfg.watches||[],this.privateRoots());
 }
 start(){if(this.timer||this.closed)return;this.timer=setInterval(()=>this.tick().catch(this.onError),30000);this.timer.unref?.();}
 close(){clearInterval(this.timer);this.timer=null;this.closed=true;if(this.db){this.db.close();this.db=null;}}
 async tick(){
  if(this.closed||this.active||this.isQuitting()||this.isRecoveryBlocked()||this.settings().paused||this.fileTasks.status().busy)return null;
  const db=this.open();if(!db)return null;const row=db.prepare('SELECT * FROM jobs WHERE enabled=1 AND next_run<=? ORDER BY next_run,id LIMIT 1').get(this.now());if(!row)return null;
  try{this.checkAllowed(row);}catch(e){if(e.code==='AUTO_SYNC_PAUSED'){db.prepare("UPDATE jobs SET next_run=?,status='paused-scope' WHERE id=?").run(this.now()+row.interval_minutes*60000,row.id);return null;}db.prepare("UPDATE jobs SET enabled=0,status='blocked',last_result=? WHERE id=?").run(JSON.stringify({reason:e.message}),row.id);return null;}
  this.active=row.id;
  try{return await this.fileTasks.run(async()=>{
   const current=this.row(row.id);if(!current?.enabled)return null;
   const now=this.now();
   db.prepare("UPDATE jobs SET status='running',last_run=?,next_run=? WHERE id=?").run(now,now+row.interval_minutes*60000,row.id);
   const roots={source:JSON.parse(row.source_proof),target:JSON.parse(row.target_proof)};
   const guard=async()=>{this.checkAllowed(row);await checkedRoots(row.source,row.target,roots);};
   try{
    await guard();const instance=new IncrementalSync({settings:this.settings,history:this.history,save:this.save,broadcast:this.broadcast,trash:this.trash,cloudCheck:this.cloudCheck,progress:this.progress,guard,residency:this.residency,privateRoots:this.privateRoots});
    const plan=await instance.preview(row.source,row.target,false,Boolean(row.empty_folders));await guard();
    const result=plan.counts.add?await instance.confirm(plan.token,this.fileTasks.current):{counts:plan.counts,copied:0,updated:0,blocked:0};
    const enabled=this.row(row.id)?.enabled;const status=result.blocked?'blocked':result.paused||!enabled?'paused':plan.counts.conflict?'conflicts':'completed';
    db.prepare('UPDATE jobs SET status=?,enabled=?,last_result=? WHERE id=?').run(status,result.blocked?0:enabled?1:0,JSON.stringify({counts:result.counts,copied:result.copied,copiedFolders:result.copiedFolders||0,blocked:result.blocked,paused:Boolean(result.paused),...(result.blocked?{reason:result.failures?.[0]?.reason||'有未确认的归档或恢复登记，请核对历史'}:{})}),row.id);
    return result;
   }catch(e){
    if(e.code==='AUTO_SYNC_PAUSED'){db.prepare("UPDATE jobs SET status='paused',last_result=? WHERE id=?").run(JSON.stringify({reason:e.message}),row.id);return null;}
    db.prepare("UPDATE jobs SET enabled=0,status='blocked',last_result=? WHERE id=?").run(JSON.stringify({reason:e.message}),row.id);return null;
   }finally{this.broadcast();}
  },'自动仅新增同步',{scope:'保留源及目标已有内容'});}finally{this.active=null;}
 }
}
module.exports={AutoSyncJobs};
