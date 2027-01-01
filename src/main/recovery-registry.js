// Only application-owned recovery registrations are enumerated. The renderer
// can request an opaque UUID, never arbitrary filesystem paths.
const fs = require('node:fs/promises');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { randomUUID } = require('node:crypto');
const { constants } = require('node:fs');
const { UUID, PHASES, MAX_RECORD_BYTES, absolute, validateRecord, validFingerprint, validProof,isCustodyRecord } = require('./recovery-format');
let configured = null;

async function checkedDirectory(folder) {
  const stat = await fs.lstat(folder);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('恢复登记目录不可用或为符号链接');
}
async function durableWrite(file, value, flag = 'wx') {
  const handle = await fs.open(file, flag, 0o600);
  try { await handle.writeFile(value); await handle.sync(); }
  finally { await handle.close(); }
}
function runReader(root, request, { inactivityMs = 15000, totalMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(path.join(__dirname, 'recovery-worker.js'), { workerData: { root, request } });
    let settled = false, timer, deadline;
    const finish = async (error, result) => {
      if (settled) return;
      settled = true; clearTimeout(timer); clearTimeout(deadline);
      // Wait for the worker to stop. Any interrupted copy has a durable
      // registration, writes only in an exclusive stage and never retries.
      await worker.terminate().catch(() => {});
      error ? reject(error) : resolve(result);
    };
    const failure = () => finish(new Error('恢复后台操作超时已停止；原文件不删除，若已开始另存请检查恢复登记'));
    const reset = () => { clearTimeout(timer); timer = setTimeout(failure, inactivityMs); };
    deadline = setTimeout(failure, totalMs);
    reset();
    worker.once('error', finish);
    worker.on('message', value => {
      if (value.progress) { reset(); return; }
      value.error ? finish(new Error(value.error)) : finish(null, value.result);
    });
    worker.once('exit', () => { if (!settled) finish(new Error('恢复后台进程未返回结果；请检查恢复登记')); });
  });
}

function generatedStageHistory(id,history){
 if(!UUID.test(id)||!Array.isArray(history))throw Error('无效生成暂存移交历史请求');
 const matches=history.filter(item=>item?.workflowStatus==='completed'&&Array.isArray(item.workflowRecoveries)&&item.workflowRecoveries.some(r=>r.copyRecovery?.id===id));
 if(matches.length!==1)throw Error('缺少唯一已完成原工作流历史，禁止移交');
 const item=matches[0],records=item.workflowRecoveries.filter(r=>r.copyRecovery?.id===id),row=records.length===1&&item.workflowSteps?.find(r=>r.index===records[0].stepIndex&&r.recovery?.id===id&&r.status==='completed'),stages=row&&item.workflowStages?.filter(s=>s.root===row.stagingPath);
 if(!row||!Array.isArray(stages)||stages.length!==1)throw Error('原生成暂存步骤映射无效，禁止移交');
 return {item,stage:stages[0]};
}
class RecoveryRegistry {
  constructor(folder) {
    if (!absolute(folder)) throw new Error('恢复登记目录必须为绝对路径');
    this.folder = folder;
    this.pendingCopies = new Map();
    this.pendingHandoffs=new Map();
    this.pendingStageRelocations=new Map();
  }
  async ensure() {
    await fs.mkdir(this.folder, { recursive: true, mode: 0o700 });
    await checkedDirectory(this.folder);
  }
  async register(data) {
    const record = validateRecord({ version: 1, createdAt: new Date().toISOString(), ...data });
    const body = JSON.stringify(record, null, 2);
    if (Buffer.byteLength(body) > MAX_RECORD_BYTES) throw new Error('恢复登记超过大小上限，请拆分任务');
    await this.ensure();
    if(isCustodyRecord(record)){require('./move-custody-capacity').reserveCustody(this.folder,record.id,record.custodyBytes,body);return record.id;}
    // Await durable registration before any destructive file operation. A
    // failed or truncated registration aborts before staging source data.
    await durableWrite(path.join(this.folder, record.id + '.json'), body);
    if(record.copyPublication){const handle=await fs.open(this.folder,'r');try{await handle.sync();}finally{await handle.close();}}
    return record.id;
  }
  async mark(id, phase, detail = {}) {
    if (!UUID.test(id) || !PHASES.has(phase)) throw new Error('恢复事件编号或阶段无效');
    await checkedDirectory(this.folder);
    const registration = await fs.lstat(path.join(this.folder, id + '.json'));
    if (!registration.isFile() || registration.isSymbolicLink()) throw new Error('恢复登记不存在或不可用');
    const eventFile = path.join(this.folder, id + '.jsonl');
    const before = await fs.lstat(eventFile).catch(error => error.code === 'ENOENT' ? null : Promise.reject(error));
    if (before && (!before.isFile() || before.isSymbolicLink())) throw new Error('恢复事件路径不安全');
    const event = { at: new Date().toISOString(), phase };
    if (validFingerprint(detail?.fingerprint)) event.fingerprint = detail.fingerprint;
    if(phase==='custody-verified'||phase==='custody-retained'){
      if(!validFingerprint(detail?.fingerprint)||!validProof(detail?.custodyProof)||detail.custodyProof.kind!=='file'||!require('./safe-install').hasExactIdentity(detail.custodyProof))throw Error('独立保管凭据无效');
      event.custodyProof=detail.custodyProof;
    }
    if(detail?.copyObjectProof!==undefined){if(!['stage-verified','target-installed'].includes(phase)||!validFingerprint(detail.fingerprint)||!require('./recovery-format').validCopyObjectProof(detail.copyObjectProof))throw Error('独立复制对象凭据无效');event.copyObjectProof=detail.copyObjectProof;}
    if (detail?.note) event.note = String(detail.note).slice(0, 1000);
    await durableWrite(eventFile, JSON.stringify(event) + '\n',
      constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | (constants.O_NOFOLLOW || 0));
    if(event.copyObjectProof){const handle=await fs.open(this.folder,'r');try{await handle.sync();}finally{await handle.close();}}
  }
  list(options = {}) {
    const limit = Math.min(100, Math.max(1, Math.floor(Number(options?.limit) || 25)));
    const cursor = options?.cursor ?? null;
    if (cursor !== null && !UUID.test(cursor)) throw new Error('无效恢复列表游标');
    return runReader(this.folder, { type: 'list', limit, cursor, includeCompleted: options?.includeCompleted === true, includeDismissed: options?.includeDismissed===true,protectedRoots:options?.protectedRoots||[] });
  }
  inspect(id, options = {}) {
    if (!UUID.test(id)) throw new Error('无效恢复编号');
    const offset = Math.max(0, Math.floor(Number(options?.offset) || 0));
    const entryLimit = Math.min(100, Math.max(1, Math.floor(Number(options?.limit) || 100)));
    return runReader(this.folder, { type: 'inspect', id, offset, entryLimit, protectedRoots:options?.protectedRoots||[] },{inactivityMs:60000,totalMs:3*60*1000});
  }
  folderFor(id,protectedRoots=[]) {
    if (!UUID.test(id)) throw new Error('无效恢复编号');
    return runReader(this.folder, { type: 'folder', id,protectedRoots });
  }
  confirmStageRelocationReceipt(id,confirmed,protectedRoots=[]){if(!UUID.test(id)||confirmed!==true)throw Error('必须明确确认仅补记移交回执');return runReader(this.folder,{type:'stage-relocation-receipt-confirm',id,confirmed,protectedRoots},{inactivityMs:30000,totalMs:10*60*1000});}
  dismissAbsent(id,protectedRoots){
    if(!UUID.test(id))throw Error('无效恢复编号');
    return runReader(this.folder,{type:'dismiss-absent',id,protectedRoots},{inactivityMs:30000,totalMs:60000});
  }
  previewEmpty(id,protectedRoots){
    if(!UUID.test(id))throw Error('无效恢复编号');
    return runReader(this.folder,{type:'cleanup-preview',id,protectedRoots},{inactivityMs:30000,totalMs:60000});
  }
  cleanupEmpty(id,protectedRoots){
    if(!UUID.test(id))throw Error('无效恢复编号');
    return runReader(this.folder,{type:'cleanup-empty',id,protectedRoots},{inactivityMs:30000,totalMs:60000});
  }
  async prepareGeneratedStageRelocation(id,directory,history,protectedRoots=[]){
    const {item,stage}=generatedStageHistory(id,history),plan=await require('./workflow-stage-relocation').prepareStageRelocation(this.folder,item,stage,directory,protectedRoots),token=randomUUID(),now=Date.now();
    for(const [k,v]of this.pendingStageRelocations)if(v.expires<=now)this.pendingStageRelocations.delete(k);
    if(this.pendingStageRelocations.size>=16)this.pendingStageRelocations.delete(this.pendingStageRelocations.keys().next().value);
    this.pendingStageRelocations.set(token,{id,plan,protectedRoots:[...protectedRoots],expires:now+5*60*1000});
    return {token,id,source:plan.source,target:plan.target,expiresAt:now+5*60*1000,payloadKind:plan.payloadProof.kind,sharedLink:plan.payloadProof.kind==='file'&&plan.payloadProof.nlink>1,independentBackupCreated:false,noDelete:true,capacityReleased:false,completeCleanup:false,explicitConfirmationRequired:true};
  }
  async confirmGeneratedStageRelocation(token,confirmed,history,protectedRoots=[]){
    if(!UUID.test(token))throw Error('无效生成暂存移交凭据');
    const pending=this.pendingStageRelocations.get(token);this.pendingStageRelocations.delete(token);
    if(confirmed!==true||!pending||pending.expires<=Date.now())throw Error('生成暂存移交确认已失效，禁止重复执行');
    const {item,stage}=generatedStageHistory(pending.id,history);
    if(item.workflowRunId!==pending.plan.workflowRunId)throw Error('原工作流历史变化，禁止移交');
    return require('./workflow-stage-relocation').confirmStageRelocation(this.folder,item,stage,pending.plan,true,[...pending.protectedRoots,...protectedRoots]);
  }
  async prepareCustodyHandoff(id,directory,protectedRoots=[]){
    if(!UUID.test(id)||!absolute(directory))throw Error('无效保管移交请求');
    const plan=await runReader(this.folder,{type:'handoff-prepare',id,directory,protectedRoots},{inactivityMs:process.platform==='win32'?120000:30000,totalMs:10*60*1000}),token=randomUUID(),now=Date.now();
    for(const [k,v] of this.pendingHandoffs)if(v.expires<=now)this.pendingHandoffs.delete(k);
    if(this.pendingHandoffs.size>=16)this.pendingHandoffs.delete(this.pendingHandoffs.keys().next().value);
    this.pendingHandoffs.set(token,{kind:'initial',plan,expires:now+5*60*1000});
    return {token,source:plan.source,target:plan.target,operation:'retain-move-only',explicitConfirmationRequired:true,noDelete:true,completeCleanup:false};
  }
  async confirmCustodyHandoff(token,confirmed,protectedRoots=[]){
    if(!UUID.test(token)||confirmed!==true)throw Error('必须明确确认独立保管移交，不删除文件');
    const pending=this.pendingHandoffs.get(token);this.pendingHandoffs.delete(token);
    if(!pending||pending.kind!=='initial'||pending.expires<=Date.now())throw Error('保管移交预检已失效，禁止重复执行');
    return runReader(this.folder,{type:'handoff-confirm',plan:pending.plan,protectedRoots:[...pending.plan.protectedRoots,...protectedRoots]},{inactivityMs:process.platform==='win32'?120000:30000,totalMs:10*60*1000});
  }
  async prepareCustodyHandoffResume(id,directory,protectedRoots=[]){
    if(!UUID.test(id)||!absolute(directory))throw Error('无效保管续办请求');
    const plan=await runReader(this.folder,{type:'handoff-resume-prepare',id,directory,protectedRoots},{inactivityMs:process.platform==='win32'?120000:30000,totalMs:10*60*1000}),token=randomUUID(),now=Date.now();
    for(const [k,v] of this.pendingHandoffs)if(v.expires<=now)this.pendingHandoffs.delete(k);
    if(this.pendingHandoffs.size>=16)this.pendingHandoffs.delete(this.pendingHandoffs.keys().next().value);
    this.pendingHandoffs.set(token,{kind:'resume',plan,expires:now+5*60*1000});
    return {token,source:plan.source,target:plan.target,operation:'receipt-only-resume',explicitConfirmationRequired:true,noDelete:true,noMove:true,completeCleanup:false};
  }
  async confirmCustodyHandoffResume(token,confirmed,protectedRoots=[]){
    if(!UUID.test(token)||confirmed!==true)throw Error('必须明确确认仅续办保管回执，不移动或删除文件');
    const pending=this.pendingHandoffs.get(token);this.pendingHandoffs.delete(token);
    if(!pending||pending.kind!=='resume'||pending.expires<=Date.now())throw Error('保管续办预检已失效，禁止重复执行');
    return runReader(this.folder,{type:'handoff-resume-confirm',plan:pending.plan,protectedRoots:[...pending.plan.protectedRoots,...protectedRoots]},{inactivityMs:process.platform==='win32'?120000:30000,totalMs:10*60*1000});
  }
  async prepareCustodyPart(id,directory,role,resume=false,protectedRoots=[],custodyVersion){
    if(!UUID.test(id)||!absolute(directory)||!['custody','quarantined'].includes(role)||typeof resume!=='boolean'||custodyVersion!==undefined&&custodyVersion!==4)throw Error('无效多件保管请求');
    const plan=await runReader(this.folder,{type:resume?'part-resume-prepare':'part-prepare',id,directory,role,protectedRoots,custodyVersion},{inactivityMs:process.platform==='win32'?120000:30000,totalMs:10*60*1000}),token=randomUUID(),now=Date.now();
    for(const [k,v] of this.pendingHandoffs)if(v.expires<=now)this.pendingHandoffs.delete(k);
    if(this.pendingHandoffs.size>=16)this.pendingHandoffs.delete(this.pendingHandoffs.keys().next().value);
    this.pendingHandoffs.set(token,{kind:resume?'part-resume':'part',plan,expires:now+5*60*1000});
    return {token,role,...(custodyVersion===4?{custodyVersion}:{}),source:plan.source,target:plan.target,historicalStatus:plan.historicalStatus,explicitConfirmationRequired:true,noDelete:true,noMove:resume,capacityReleased:false,completeCleanup:false};
  }
  async confirmCustodyPart(token,confirmed,historicalStatus,protectedRoots=[]){
    if(!UUID.test(token)||confirmed!==true)throw Error('必须明确确认该件保管及内容状态');
    const pending=this.pendingHandoffs.get(token);this.pendingHandoffs.delete(token);
    if(!pending||!['part','part-resume'].includes(pending.kind)||pending.expires<=Date.now()||historicalStatus!==pending.plan.historicalStatus)throw Error('多件确认已失效或内容类别未确认');
    return runReader(this.folder,{type:pending.kind==='part'?'part-confirm':'part-resume-confirm',plan:pending.plan,protectedRoots:[...pending.plan.protectedRoots,...protectedRoots]},{inactivityMs:process.platform==='win32'?120000:30000,totalMs:10*60*1000});
  }
  async prepareCustodyTotal(id,directory,protectedRoots=[],custodyVersion){
    if(!UUID.test(id)||!absolute(directory)||custodyVersion!==undefined&&custodyVersion!==4)throw Error('无效多件总额度请求');
    const plan=await runReader(this.folder,{type:'part-total-prepare',id,directory,protectedRoots,custodyVersion},{inactivityMs:process.platform==='win32'?120000:30000,totalMs:10*60*1000}),token=randomUUID(),now=Date.now();
    for(const [k,v] of this.pendingHandoffs)if(v.expires<=now)this.pendingHandoffs.delete(k);
    if(this.pendingHandoffs.size>=16)this.pendingHandoffs.delete(this.pendingHandoffs.keys().next().value);
    this.pendingHandoffs.set(token,{kind:'part-total',plan,expires:now+5*60*1000});
    return {token,...(custodyVersion===4?{custodyVersion}:{}),parts:plan.summary.parts.map(p=>({role:p.role,file:p.target,historicalStatus:p.historicalStatus})),explicitConfirmationRequired:true,noDelete:true,noMove:true,completeCleanup:false};
  }
  async confirmCustodyTotal(token,confirmed,statuses,protectedRoots=[]){
    if(!UUID.test(token)||confirmed!==true)throw Error('必须明确确认多件总额度，不移动或删除文件');
    const pending=this.pendingHandoffs.get(token);this.pendingHandoffs.delete(token);
    if(!pending||pending.kind!=='part-total'||pending.expires<=Date.now()||!statuses||pending.plan.summary.parts.some(p=>statuses[p.role]!==p.historicalStatus))throw Error('总额度确认已失效或内容类别未确认');
    return runReader(this.folder,{type:'part-total-confirm',plan:pending.plan,protectedRoots:[...pending.plan.protectedRoots,...protectedRoots]},{inactivityMs:process.platform==='win32'?120000:30000,totalMs:10*60*1000});
  }
  async prepareCustodyAction(id,directory,action,protectedRoots=[]){
    if(!UUID.test(id)||!absolute(directory)||!action||typeof action!=='object')throw Error('无效独立保管移交预检');
    const report=await this.inspect(id,{protectedRoots}),chosen=[...(report.custodyHandoffActions||[]),...(report.retainedTreeActions||[])].find(x=>x.kind===action.kind&&x.role===action.role&&x.custodyVersion===action.custodyVersion);
    if(!chosen)throw Error('当前登记没有可核验的该项保管操作');
    let plan;
    if(chosen.kind==='single')plan=await this.prepareCustodyHandoff(id,directory,protectedRoots);
    else if(chosen.kind==='single-resume')plan=await this.prepareCustodyHandoffResume(id,directory,protectedRoots);
    else if(chosen.kind==='part'||chosen.kind==='part-resume')plan=await this.prepareCustodyPart(id,directory,chosen.role,chosen.kind==='part-resume',protectedRoots,chosen.custodyVersion);
    else if(chosen.kind==='total')plan=await this.prepareCustodyTotal(id,directory,protectedRoots,chosen.custodyVersion);
    else if(['retained-root','retained-root-resume'].includes(chosen.kind)){
      const prepared=await runReader(this.folder,{type:chosen.kind==='retained-root'?'retained-tree-prepare':'retained-tree-resume-prepare',id,directory,role:chosen.role,protectedRoots},{inactivityMs:120000,totalMs:10*60*1000});
      const token=randomUUID(),now=Date.now();
      for(const [k,v] of this.pendingHandoffs)if(v.expires<=now)this.pendingHandoffs.delete(k);
      if(this.pendingHandoffs.size>=16)this.pendingHandoffs.delete(this.pendingHandoffs.keys().next().value);
      this.pendingHandoffs.set(token,{kind:chosen.kind,plan:prepared,expires:now+5*60*1000});
      plan={token,role:chosen.role,source:prepared.source,target:prepared.target,historicalStatus:'historical-content-matches',noDelete:true,noMove:chosen.kind==='retained-root-resume',completeCleanup:false,capacityReleased:false,retainedTree:true,sharedStage:prepared.sharedStage===true};
    }
    else throw Error('无效独立保管操作');
    return {...plan,id,action:chosen,expiresAt:new Date(Date.now()+5*60*1000).toISOString()};
  }
  async confirmCustodyAction(token,action,confirmed,evidence,protectedRoots=[]){
    if(confirmed!==true||!action||typeof action!=='object')throw Error('必须明确确认保管操作');
    const pending=this.pendingHandoffs.get(token),kind=({single:'initial','single-resume':'resume',part:'part','part-resume':'part-resume',total:'part-total','retained-root':'retained-root','retained-root-resume':'retained-root-resume'})[action.kind];
    if(!pending||pending.kind!==kind||pending.plan.role!==action.role||(pending.plan.custodyVersion??pending.plan.summary?.custodyVersion)!==action.custodyVersion){this.pendingHandoffs.delete(token);throw Error('保管确认操作与预检不一致');}
    if(action.kind==='single')return this.confirmCustodyHandoff(token,true,protectedRoots);
    if(action.kind==='single-resume')return this.confirmCustodyHandoffResume(token,true,protectedRoots);
    if(action.kind==='part'||action.kind==='part-resume')return this.confirmCustodyPart(token,true,evidence,protectedRoots);
    if(action.kind==='total')return this.confirmCustodyTotal(token,true,evidence,protectedRoots);
    if(['retained-root','retained-root-resume'].includes(action.kind)){
      this.pendingHandoffs.delete(token);
      if(pending.expires<=Date.now()||evidence!=='historical-content-matches')throw Error('完整保管移交凭据过期或内容类别未确认');
      return runReader(this.folder,{type:action.kind==='retained-root'?'retained-tree-confirm':'retained-tree-resume-confirm',plan:pending.plan,protectedRoots:[...pending.plan.protectedRoots,...protectedRoots]},{inactivityMs:120000,totalMs:10*60*1000});
    }
    throw Error('无效独立保管操作');
  }
  async prepareCopy(id, candidateKey, directory,protectedRoots=[]) {
    if (!UUID.test(id) || typeof candidateKey !== 'string' || candidateKey.length > 40 || !absolute(directory)) {
      throw new Error('无效的已登记恢复候选或用户选定目录');
    }
    const plan = await runReader(this.folder, { type: 'copy-prepare', id, candidateKey, directory,protectedRoots }, { inactivityMs: 30000, totalMs: 10 * 60 * 1000 });
    const now = Date.now();
    for (const [token, item] of this.pendingCopies) if (item.expiresAt <= now) this.pendingCopies.delete(token);
    if (this.pendingCopies.size >= 16) this.pendingCopies.delete(this.pendingCopies.keys().next().value);
    const token = randomUUID(), expiresAt = now + 5 * 60 * 1000;
    this.pendingCopies.set(token, { plan, expiresAt });
    return {
      token, expiresAt: new Date(expiresAt).toISOString(), id, candidateKey,
      sourcePath: plan.source, targetPath: plan.target, size: plan.size, sha256: plan.currentSha256,
      historicalStatus: plan.historicalStatus, noOverwrite: true, sourcePreserved: true, operation: 'copy-only',
      ...(plan.spacePreview?{spacePreview:plan.spacePreview}:{}),
    };
  }
  async confirmCopy(token,protectedRoots=[]) {
    if (!UUID.test(token)) throw new Error('无效另存确认令牌');
    const pending = this.pendingCopies.get(token);
    this.pendingCopies.delete(token); // consume before any operation, including failure
    if (!pending || pending.expiresAt <= Date.now()) throw new Error('另存预检令牌已使用、失效或超时，请重新预检');
    return runReader(this.folder, { type: 'copy-confirm', plan: pending.plan,protectedRoots }, { inactivityMs: 30000, totalMs: 10 * 60 * 1000 });
  }
}
function configureRecoveryRegistry(folder) { configured = new RecoveryRegistry(folder); return configured; }
async function registerRecovery(data) { return configured ? configured.register(data) : null; }
async function markRecovery(id, phase, detail) {
  if (!id || !configured) return false;
  // The initial registration is durable; a later event-write failure cannot
  // safely decide whether to roll back a physical operation. Read-only
  // inspection reports actual locations instead of guessing from the log.
  try { await configured.mark(id, phase, detail); return true; }
  catch (error) { console.warn('恢复事件记录失败：', phase, error.message); return false; }
}
function listRecoveryTransactions(options) {
  if (!configured) throw new Error('恢复登记尚未初始化');
  return configured.list(options);
}
function inspectRecoveryTransaction(id, options) {
  if (!configured) throw new Error('恢复登记尚未初始化');
  return configured.inspect(id, options);
}
async function assertNativeChainCapacity(count,bytes) {
  if(!configured)throw Error('动作链独立保管容量登记未初始化');
  const seen=await require('./recovery-worker').statNoLinks(configured.folder);
  if(seen.state!=='missing'&&(seen.state!=='present'||!seen.stat.isDirectory()))throw Error('动作链独立保管容量目录状态未知');
  require('./move-custody-capacity').assertCapacityAvailable(configured.folder,count,bytes);
}
async function nativeCopyRegistration(id) {
  if (!configured) throw Error('恢复登记尚未初始化');
  const {readRecord,readEvents,inspectJournal}=require('./recovery-worker'),record=await readRecord(configured.folder,id);
  if(record.operation!=='verified-copy'||record.copyPublication!=='linux-rename-v1'||(await inspectJournal(record)).status!=='mapping-matches')throw Error('原生复制登记未核验');
  const events=await readEvents(configured.folder,id);
  if(!events.valid)throw Error('原生复制事件未核验');
  return {record,events:events.events,phase:events.phase};
}
async function nativeChainRegistration(id) {
  if (!configured) throw Error('恢复登记尚未初始化');
  const root=configured.folder,{readRecord,readEvents,inspectJournal}=require('./recovery-worker'),record=await readRecord(root,id);
  if(record.operation!=='native-move'||record.custodyVersion!==2||(await inspectJournal(record)).status!=='mapping-matches')throw Error('动作链原生恢复登记未确认');
  require('./move-custody-capacity').checkHandoffAdmission(root,id,record);
  const events=await readEvents(root,id);
  if(!events.valid)throw Error('动作链原生恢复事件未确认');
  return {record,events:events.events,phase:events.phase};
}
async function temporaryArchiveRegistration(id){
  if(!configured)throw Error('恢复登记尚未初始化');
  const {readRecord,readEvents,inspectJournal}=require('./recovery-worker'),record=await readRecord(configured.folder,id);
  if(record.operation!=='verified-move'||record.custodyVersion!==1||!record.multipartBinding||(await inspectJournal(record)).status!=='mapping-matches')throw Error('下载碎片原恢复登记未核验');
  const events=await readEvents(configured.folder,id),steps=['custody-verified','stage-verified','target-installed','source-cleanup-started','source-cleanup-finished'];
  const phases=events.events.map(e=>e.phase).join(','),initial=steps.join(',');
  if(!events.valid||![initial,initial+',history-saved,custody-retained'].includes(phases))throw Error('下载碎片原恢复阶段未核验');
  const fingerprint=events.events[0].fingerprint;
  if(!validFingerprint(fingerprint)||[1,2,4,...(events.phase==='custody-retained'?[6]:[])].some(i=>events.events[i].fingerprint!==fingerprint))throw Error('下载碎片历史指纹不一致');
  return {record,events:events.events,phase:events.phase};
}
function prepareCustodyAction(id,directory,action,protectedRoots=[]){if(!configured)throw Error('恢复登记尚未初始化');return configured.prepareCustodyAction(id,directory,action,protectedRoots);}
function confirmCustodyAction(token,action,confirmed,evidence,protectedRoots=[]){if(!configured)throw Error('恢复登记尚未初始化');return configured.confirmCustodyAction(token,action,confirmed,evidence,protectedRoots);}
function resolveRecoveryFolder(id,protectedRoots=[]) {
  if (!configured) throw new Error('恢复登记尚未初始化');
  return configured.folderFor(id,protectedRoots);
}
function prepareRecoveryCopy(id, candidateKey, directory,protectedRoots=[]) {
  if (!configured) throw new Error('恢复登记尚未初始化');
  return configured.prepareCopy(id, candidateKey, directory,protectedRoots);
}
function confirmRecoveryCopy(token,protectedRoots=[]) {
  if (!configured) throw new Error('恢复登记尚未初始化');
  return configured.confirmCopy(token,protectedRoots);
}
function dismissAbsentRecovery(id,protectedRoots){if(!configured)throw Error('恢复登记尚未初始化');return configured.dismissAbsent(id,protectedRoots);}
function previewEmptyRecovery(id,protectedRoots){if(!configured)throw Error('恢复登记尚未初始化');return configured.previewEmpty(id,protectedRoots);}
function cleanupEmptyRecovery(id,protectedRoots){if(!configured)throw Error('恢复登记尚未初始化');return configured.cleanupEmpty(id,protectedRoots);}
function confirmRelocatedExportReceipt(id,confirmed,protectedRoots=[]){if(!configured)throw Error('恢复登记尚未初始化');if(!UUID.test(id)||confirmed!==true)throw Error('必须明确确认补记独立另存回执');return runReader(configured.folder,{type:'export-receipt-confirm',id,confirmed,protectedRoots},{inactivityMs:30000,totalMs:10*60*1000});}
function confirmStageRelocationReceipt(id,confirmed,protectedRoots=[]){if(!configured)throw Error('恢复登记尚未初始化');return configured.confirmStageRelocationReceipt(id,confirmed,protectedRoots);}
function prepareGeneratedStageRelocation(id,directory,history,protectedRoots=[]){if(!configured)throw Error('恢复登记尚未初始化');return configured.prepareGeneratedStageRelocation(id,directory,history,protectedRoots);}
function confirmGeneratedStageRelocation(token,confirmed,history,protectedRoots=[]){if(!configured)throw Error('恢复登记尚未初始化');return configured.confirmGeneratedStageRelocation(token,confirmed,history,protectedRoots);}
async function persistRetainedWitness(item,data){if(!configured)throw Error('恢复登记尚未初始化');return require('./retained-tree-handoff').persistRetainedWitness(configured.folder,item,data);}
module.exports = { persistRetainedWitness, prepareCustodyAction,confirmCustodyAction,temporaryArchiveRegistration,confirmRelocatedExportReceipt,prepareGeneratedStageRelocation,confirmGeneratedStageRelocation,confirmStageRelocationReceipt,nativeCopyRegistration,assertNativeChainCapacity,nativeChainRegistration,isRecoveryRegistryConfigured:()=>configured!==null,dismissAbsentRecovery,previewEmptyRecovery, cleanupEmptyRecovery, RecoveryRegistry, configureRecoveryRegistry, registerRecovery, markRecovery, listRecoveryTransactions, inspectRecoveryTransaction, resolveRecoveryFolder, prepareRecoveryCopy, confirmRecoveryCopy };
