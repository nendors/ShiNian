// User-approved safety export: copy a regular registered candidate to a new,
// independently selected filename, without moving/deleting recovery artifacts.
const {fs,handleStatExact}=require('./exact-stat');
const {sameIdentity:preciseIdentity,sameRevision:preciseRevision}=require('./safe-install');
const { constants } = require('node:fs');
const { createHash, randomUUID } = require('node:crypto');
const path = require('node:path');
const { statNoLinks, readRecord, readEvents, inspectJournal } = require('./recovery-worker');
const { proofOf, compareProof, validFingerprint, absolute, same } = require('./recovery-format');
const { RecoveryRegistry } = require('./recovery-registry');
const { syncRoots, isUnderRoot, readAttributes, isOnlineOnly, isStrictUnknown,macCloudProtected } = require('./cloud-files');

function assert(condition, message) { if (!condition) throw new Error(message); }
function overlapRoot(root, file) {
  const r = path.relative(root, file);
  return !r || (r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r));
}
function recoveryPath(file) {
  return file.split(/[\\/]+/).some(segment => /^\.shinian-(?:overwrite|rename|recovery-copy|sync-archive|verified-copy|verified-move|retire-copy|rule-trash|workflow)-/i.test(segment));
}
function sameIdentity(a, b) {
  return preciseIdentity(a,b);
}
function exactRevision(a, b) {
  return preciseRevision(a,b);
}
function wrappedFingerprint(raw) {
  // Matches the regular-file root fingerprint of undo.js/copy-worker.cjs.
  return createHash('sha256').update(JSON.stringify(['', 'file'])).update(Buffer.from(raw, 'hex')).digest('hex');
}
async function currentProof(file) {
  const result = await statNoLinks(file);
  assert(result.state === 'present' && result.stat.isFile(), '候选不是可读取的普通文件或经过链接');
  const proof = proofOf(result.stat);
  assert(proof.ino && proof.dev !== null, '当前文件系统不能提供可核验身份');
  return proof;
}
async function plainFolder(folder) {
  const result = await statNoLinks(folder);
  assert(result.state === 'present' && result.stat.isDirectory(), '目标必须是存在且无链接的独立目录');
  const proof = proofOf(result.stat);
  assert(proof.ino && proof.dev !== null, '当前目录不能提供可核验身份');
  return proof;
}
async function verifyLocalCandidate(file) {
  // Windows placeholders must be explicitly confirmed on disk; if the known
  // sync-root probe fails or returns an invalid status, fail closed.
  if (process.platform === 'win32') {
    assert(!file.startsWith('\\\\'), '不支持 UNC 网络位置的恢复另存');
    if (isUnderRoot(file, syncRoots())) {
      let attrs;
      try { [attrs] = await readAttributes([file]); } catch { throw new Error('无法核实云盘本地状态，不执行另存'); }
      assert(!isStrictUnknown(attrs) && !isOnlineOnly(attrs), '云盘候选不是已核实的本地文件');
    }
  } else if (process.platform === 'darwin') {
    assert(!file.endsWith('.icloud')&&!macCloudProtected(file), 'macOS云目录或iCloud占位文件不支持恢复另存');
  }
}

async function resolveCandidate(registryRoot, id, key) {
  const record = await readRecord(registryRoot, id);
  const events = await readEvents(registryRoot, id);
  const journal = await inspectJournal(record);
  assert(journal.status === 'mapping-matches' && events.valid, '恢复清单或事件无效，不能另存此登记项');
  assert(!['completed', 'rolled-back'].includes(events.phase), '该登记已结束，不提供恢复另存');
  let file, filename, expectedProof = null, expectedFingerprint = null, allOriginalPaths;
  if (record.operation === 'overwrite') {
    allOriginalPaths = [record.source, record.target, record.staged, record.previous,...(record.rollbackNew?[record.rollbackNew]:[]),...(record.sourceRoot?[record.quarantined]:[])];
    assert(['previous', 'staged', 'target',...(record.rollbackNew?['rollbackNew']:[]),...(record.sourceRoot?['quarantined']:[])].includes(key), '无效覆盖恢复候选');
    file = record[key];
    filename = path.basename(record.target);
    if (key === 'previous') {expectedProof = record.previousProof;expectedFingerprint=events.events.find(event=>event.phase==='old-target-staged')?.fingerprint||null;}
    else {
      expectedFingerprint = events.events.find(event => event.phase === 'stage-verified')?.fingerprint;
      assert(validFingerprint(expectedFingerprint), '未找到新副本已完成核验的历史指纹，禁止另存该候选');
    }
  }else if(record.operation==='rule-trash'){
    allOriginalPaths=[record.source,record.quarantined];assert(key==='quarantined','无效规则回收恢复候选');
    file=record.quarantined;filename=path.basename(record.source);
    expectedFingerprint=events.events.find(event=>event.phase==='stage-verified')?.fingerprint;
    assert(validFingerprint(expectedFingerprint),'未找到已核验规则回收指纹');
  }else if(record.operation==='retire-copy'){
    allOriginalPaths=[record.source,record.target,record.quarantined];
    assert(key==='quarantined','无效副本隔离恢复候选');
    file=record.quarantined;filename=path.basename(record.target);
    expectedFingerprint=events.events.find(event=>event.phase==='stage-verified')?.fingerprint;
    assert(validFingerprint(expectedFingerprint),'未找到待撤销副本的核验历史指纹');
  } else if(record.operation==='native-move'){
    allOriginalPaths=[record.source,record.quarantined,record.target];assert(['source','quarantined','target'].includes(key),'无效原生移动候选');
    file=record[key];filename=path.basename(record.source);expectedProof=key==='quarantined'?null:record.sourceProof;
    expectedFingerprint=events.events.find(event=>event.phase==='stage-verified')?.fingerprint;
    assert(validFingerprint(expectedFingerprint),'未找到原生移动核验历史指纹');
  } else if (['verified-copy','verified-move'].includes(record.operation)) {
    const moving=record.operation==='verified-move';allOriginalPaths=[record.source,record.target,record.staged,...(moving?[record.quarantined]:[])];
    assert((moving?['staged','target','quarantined']:['staged','target']).includes(key),'无效普通事务恢复候选');
    file=record[key];filename=path.basename(record.target);
    expectedFingerprint=events.events.find(event=>event.phase==='stage-verified')?.fingerprint;
    assert(validFingerprint(expectedFingerprint),'未找到核验历史指纹，禁止另存');
  } else if (record.operation === 'batch-rename') {
    allOriginalPaths = record.entries.flatMap(e => [e.original, e.staging, e.destination]);
    const parsed = /^(\d+):(original|staging|destination)$/.exec(key);
    assert(parsed, '无效重命名恢复候选');
    const entry = record.entries[Number(parsed[1])];
    assert(entry, '无效重命名恢复候选编号');
    file = entry[parsed[2]];
    filename = path.basename(entry.original);
    expectedProof = entry.originalProof;
  } else throw new Error('另存登记自身不提供递归恢复动作，请从原事务重新选择');
  const current = await currentProof(file);
  if (expectedProof) assert(compareProof(expectedProof, current) === 'identity-and-metadata-same', '候选文件身份或元数据已改变，禁止另存');
  await verifyLocalCandidate(file);
  return { file, filename, expectedProof, expectedFingerprint, current, allOriginalPaths };
}
async function selectedTarget(registryRoot, candidate, folder) {
  assert(absolute(folder), '目标目录必须为明确选择的绝对路径');
  assert(!recoveryPath(folder) && !overlapRoot(registryRoot, folder), '不能把另存副本写入恢复藏目录或登记目录');
  if (process.platform === 'win32') {
    assert(!folder.startsWith('\\\\') && !isUnderRoot(folder, syncRoots())&&!macCloudProtected(folder), '请选择非网络、非已知云盘同步根的独立目标目录');
  }
  const folderProof = await plainFolder(folder);
  const target = path.join(folder, candidate.filename);
  // Even a currently vacant original name is not an independent recovery
  // copy. A deliberate move back to the original name is a different action.
  assert(!candidate.allOriginalPaths.some(file => same(file, target)), '目标是原事务路径，请选择另一个独立目录');
  assert((await statNoLinks(target)).state === 'missing', '目标已存在或无法安全核验；不会覆盖');
  return { target, folderProof };
}
async function hashRegular(file, expected, onProgress, output) {
  const before = await currentProof(file);
  assert(exactRevision(expected, before), '文件在预检后发生变化');
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  const hash = createHash('sha256');
  const buffer = Buffer.alloc(1024 * 1024);
  let offset = 0, lastProgress = Date.now();
  try {
    assert(exactRevision(expected, proofOf(await handleStatExact(handle))), '文件在打开时发生变化');
    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
      if (!bytesRead) break;
      assert(offset + bytesRead <= expected.size, '文件在读取时增长');
      const chunk = buffer.subarray(0, bytesRead);
      hash.update(chunk);
      if (output) {
        let written = 0;
        while (written < bytesRead) {
          const result = await output.write(chunk, written, bytesRead - written, offset + written);
          assert(result.bytesWritten > 0, '暂存写入未前进');
          written += result.bytesWritten;
        }
      }
      offset += bytesRead;
      if (Date.now() - lastProgress >= 250) { lastProgress = Date.now(); onProgress?.('copy-progress'); }
    }
    assert(offset === expected.size, '文件读取长度不一致');
    assert(exactRevision(expected, proofOf(await handleStatExact(handle))), '文件在读取时变化');
  } finally { await handle.close(); }
  assert(exactRevision(expected, await currentProof(file)), '读取后文件身份或元数据发生变化');
  return hash.digest('hex');
}

async function prepareCopy(registryRoot, request, onProgress) {
  const { id, candidateKey, directory } = request;
  const candidate = await resolveCandidate(registryRoot, id, candidateKey);
  const { target, folderProof } = await selectedTarget(registryRoot, candidate, directory);
  onProgress?.('hashing-source');
  const sha256 = await hashRegular(candidate.file, candidate.current, onProgress);
  if (candidate.expectedFingerprint) assert(wrappedFingerprint(sha256) === candidate.expectedFingerprint, '候选内容与已核验历史指纹不一致');
  const historicalStatus = candidate.expectedFingerprint ? 'historical-content-matches' : 'current-bytes-only';
  return {
    id, candidateKey, source: candidate.file, directory, target, sourceProof: candidate.current,
    folderProof, currentSha256: sha256, historicalStatus,
    expectedFingerprint: candidate.expectedFingerprint || null, size: candidate.current.size,
  };
}

async function durableManifest(file, value) {
  const handle = await fs.open(file, 'wx', 0o600);
  try { await handle.writeFile(JSON.stringify(value, null, 2)); await handle.sync(); }
  finally { await handle.close(); }
}
async function safeMark(registry, id, phase, detail = {}) {
  await registry.mark(id, phase, detail).catch(() => {});
}
async function removeOwned(file, stat) {
  const actual = await statNoLinks(file);
  assert(actual.state === 'present' && sameIdentity(stat, proofOf(actual.stat)), '暂存路径已变化，保留供检查');
  await fs.unlink(file);
}

async function confirmCopy(registryRoot, plan, onProgress) {
  // The main process issues a one-time immutable plan; nevertheless resolve
  // source from the registry again and verify both identities before copying.
  assert(plan && validFingerprint(plan.currentSha256), '另存确认凭据无效');
  const candidate = await resolveCandidate(registryRoot, plan.id, plan.candidateKey);
  assert(same(candidate.file, plan.source) && exactRevision(candidate.current, plan.sourceProof), '预检后候选文件已变化');
  assert((candidate.expectedFingerprint || null) === plan.expectedFingerprint, '历史核验凭据已变化');
  const { target, folderProof } = await selectedTarget(registryRoot, candidate, plan.directory);
  assert(same(target, plan.target) && sameIdentity(folderProof, plan.folderProof), '预检后目标目录已变化');
  assert(plan.historicalStatus === (candidate.expectedFingerprint ? 'historical-content-matches' : 'current-bytes-only'), '另存凭据类型已变化');

  const registry = new RecoveryRegistry(registryRoot);
  const id = randomUUID(), root = path.join(plan.directory, '.shinian-recovery-copy-' + id);
  const staged = path.join(root, 'incoming'), journal = path.join(root, 'RECOVERY.json');
  await registry.register({
    id, operation: 'recovery-copy', root, journal, source: candidate.file, target, staged,
    sourceTransactionId: plan.id, sourceProof: plan.sourceProof,
    expectedCurrentSha256: plan.currentSha256, historicalStatus: plan.historicalStatus,
  });
  let stageCreated = false, installed = false;
  try {
    await fs.mkdir(root, { mode: 0o700 });
    stageCreated = true;
    const rootProof = await plainFolder(root);
    await durableManifest(journal, { version: 2, transactionId: id, operation: 'recovery-copy', source: candidate.file, target, staged, sourceTransactionId: plan.id });
    const journalProof = await currentProof(journal);
    onProgress?.('stage-created');
    const output = await fs.open(staged, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0), 0o600);
    let copiedHash;
    try { copiedHash = await hashRegular(candidate.file, plan.sourceProof, onProgress, output); await output.sync(); }
    finally { await output.close(); }
    assert(copiedHash === plan.currentSha256, '源文件当前内容已变化，保留暂存，不安装');
    const stagedProof = await currentProof(staged);
    const verified = await hashRegular(staged, stagedProof, onProgress);
    assert(verified === plan.currentSha256, '暂存副本完整摘要不一致，不安装');
    await safeMark(registry, id, 'stage-verified', { fingerprint: verified });
    assert(exactRevision(plan.sourceProof, await currentProof(candidate.file)), '源文件在安装前已变化，不安装');
    assert(sameIdentity(plan.folderProof, await plainFolder(plan.directory)), '目标目录在安装前已变化');
    assert(sameIdentity(rootProof, await plainFolder(root)), '暂存目录在安装前已变化');
    assert(exactRevision(stagedProof, await currentProof(staged)), '暂存副本在安装前已变化');
    // Exclusive same-volume hard link never replaces a concurrent target.
    // Unsupported filesystems fail safely, with the verified stage preserved.
    await fs.link(staged, target);
    installed = true;
    const targetProof = await currentProof(target);
    assert(sameIdentity(stagedProof, targetProof), '安装后目标身份不一致');
    assert(await hashRegular(target, targetProof, onProgress) === plan.currentSha256, '安装后目标摘要不同，保留所有副本');
    await safeMark(registry, id, 'target-installed', { fingerprint: plan.currentSha256 });
    // Only remove our verified private stage link and own journal on success;
    // never remove the old recovery artifact, user source or installed target.
    try {
      await removeOwned(staged, targetProof);
      await removeOwned(journal, journalProof);
      assert(sameIdentity(rootProof, await plainFolder(root)), '暂存目录已变化');
      await fs.rmdir(root);
      await safeMark(registry, id, 'completed');
    } catch (cleanup) { await safeMark(registry, id, 'cleanup-pending', { note: cleanup.message }); }
    return { transactionId: id, sourceTransactionId: plan.id, file: target, sha256: plan.currentSha256,
      historicalStatus: plan.historicalStatus, copyVerified: true, sourcePreserved: true };
  } catch (error) {
    await safeMark(registry, id, stageCreated || installed ? 'recovery-required' : 'rolled-back', { note: error.message });
    // Errors including worker interruption deliberately retain any partial or
    // completed stage/target; no automatic retry or rollback deletion.
    error.message += '；未覆盖原数据，查看另存登记 ' + id + ' 核验实际位置';
    throw error;
  }
}
module.exports = { prepareCopy, confirmCopy, wrappedFingerprint };
