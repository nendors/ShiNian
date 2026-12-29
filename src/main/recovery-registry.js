// Only application-owned recovery registrations are enumerated. The renderer
// can request an opaque UUID, never arbitrary filesystem paths.
const fs = require('node:fs/promises');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { randomUUID } = require('node:crypto');
const { constants } = require('node:fs');
const { UUID, PHASES, MAX_RECORD_BYTES, absolute, validateRecord, validFingerprint } = require('./recovery-format');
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

class RecoveryRegistry {
  constructor(folder) {
    if (!absolute(folder)) throw new Error('恢复登记目录必须为绝对路径');
    this.folder = folder;
    this.pendingCopies = new Map();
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
    // Await durable registration before any destructive file operation. A
    // failed or truncated registration aborts before staging source data.
    await durableWrite(path.join(this.folder, record.id + '.json'), body);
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
    if (detail?.note) event.note = String(detail.note).slice(0, 1000);
    await durableWrite(eventFile, JSON.stringify(event) + '\n',
      constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | (constants.O_NOFOLLOW || 0));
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
    return runReader(this.folder, { type: 'inspect', id, offset, entryLimit });
  }
  folderFor(id) {
    if (!UUID.test(id)) throw new Error('无效恢复编号');
    return runReader(this.folder, { type: 'folder', id });
  }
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
  async prepareCopy(id, candidateKey, directory) {
    if (!UUID.test(id) || typeof candidateKey !== 'string' || candidateKey.length > 40 || !absolute(directory)) {
      throw new Error('无效的已登记恢复候选或用户选定目录');
    }
    const plan = await runReader(this.folder, { type: 'copy-prepare', id, candidateKey, directory }, { inactivityMs: 30000, totalMs: 10 * 60 * 1000 });
    const now = Date.now();
    for (const [token, item] of this.pendingCopies) if (item.expiresAt <= now) this.pendingCopies.delete(token);
    if (this.pendingCopies.size >= 16) this.pendingCopies.delete(this.pendingCopies.keys().next().value);
    const token = randomUUID(), expiresAt = now + 5 * 60 * 1000;
    this.pendingCopies.set(token, { plan, expiresAt });
    return {
      token, expiresAt: new Date(expiresAt).toISOString(), id, candidateKey,
      sourcePath: plan.source, targetPath: plan.target, size: plan.size, sha256: plan.currentSha256,
      historicalStatus: plan.historicalStatus, noOverwrite: true, sourcePreserved: true, operation: 'copy-only',
    };
  }
  async confirmCopy(token) {
    if (!UUID.test(token)) throw new Error('无效另存确认令牌');
    const pending = this.pendingCopies.get(token);
    this.pendingCopies.delete(token); // consume before any operation, including failure
    if (!pending || pending.expiresAt <= Date.now()) throw new Error('另存预检令牌已使用、失效或超时，请重新预检');
    return runReader(this.folder, { type: 'copy-confirm', plan: pending.plan }, { inactivityMs: 30000, totalMs: 10 * 60 * 1000 });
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
function resolveRecoveryFolder(id) {
  if (!configured) throw new Error('恢复登记尚未初始化');
  return configured.folderFor(id);
}
function prepareRecoveryCopy(id, candidateKey, directory) {
  if (!configured) throw new Error('恢复登记尚未初始化');
  return configured.prepareCopy(id, candidateKey, directory);
}
function confirmRecoveryCopy(token) {
  if (!configured) throw new Error('恢复登记尚未初始化');
  return configured.confirmCopy(token);
}
function dismissAbsentRecovery(id,protectedRoots){if(!configured)throw Error('恢复登记尚未初始化');return configured.dismissAbsent(id,protectedRoots);}
function previewEmptyRecovery(id,protectedRoots){if(!configured)throw Error('恢复登记尚未初始化');return configured.previewEmpty(id,protectedRoots);}
function cleanupEmptyRecovery(id,protectedRoots){if(!configured)throw Error('恢复登记尚未初始化');return configured.cleanupEmpty(id,protectedRoots);}
module.exports = { isRecoveryRegistryConfigured:()=>configured!==null,dismissAbsentRecovery,previewEmptyRecovery, cleanupEmptyRecovery, RecoveryRegistry, configureRecoveryRegistry, registerRecovery, markRecovery, listRecoveryTransactions, inspectRecoveryTransaction, resolveRecoveryFolder, prepareRecoveryCopy, confirmRecoveryCopy };
