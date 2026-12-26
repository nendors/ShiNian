const fs = require('./exact-stat').fs;
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { registerRecovery, markRecovery } = require('./recovery-registry');
const { proofOf } = require('./recovery-format');
const { pathKey } = require('../shared/path-key');
const {signature}=require('../shared/file-signature');
const { optionalStat, sameRevision, sameIdentity, installNoClobber } = require('./safe-install');

function validateFileName(newName) {
  const clean = String(newName || '').trim();
  if (
    !clean
    || clean.length > 255
    || /[<>:"/\\|?*\x00-\x1f]/.test(clean)
    || /[. ]$/.test(clean)
    || /^\.+$/.test(clean)
    || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(clean)
  ) {
    throw new Error(`文件名包含非法字符或格式无效：${clean || '(空)'}`);
  }
  return clean;
}

async function renameHistoryEntries(history, entries, _legacyFingerprint, { retainJournal = false } = {}) {
  const plan = [];
  const sourceKeys = new Set();
  const targetKeys = new Set();
  // APFS/HFS may fold case and Unicode; reserve folded names conservatively
  // within the batch, but verify actual ownership before treating a target
  // as an alias. Do not change global pathKey or assume all Mac volumes fold.
  const batchKey=file=>process.platform==='darwin'?path.resolve(file).normalize('NFC').toLocaleLowerCase('en-US'):pathKey(file);

  for (const entry of entries) {
    const clean = validateFileName(entry.newName);
    const index = history.findIndex(h => h.id === entry.id);
    if (index < 0) throw new Error('部分记录已失效，请刷新后重试');
    const item = history[index];
    const currentPath = item.target;
    if(require('./cloud-files').macCloudProtected(currentPath))throw Error('macOS系统云目录禁止批量改名');
    if (!currentPath || item.error || item.skipped || item.undoneAt || item.trashed || item.replacedAt) {
      throw new Error('选中的记录包含不支持重命名的项目');
    }
    const nextPath = path.join(path.dirname(currentPath), clean);
    if (path.resolve(currentPath) === path.resolve(nextPath)) continue;

    const nextKey = batchKey(nextPath);
    const sourceKey = batchKey(currentPath);
    if (sourceKeys.has(sourceKey)) throw new Error('多条记录指向同一个归档项目，已停止批量重命名');
    if (targetKeys.has(nextKey)) throw new Error(`目标文件名重复：${clean}`);
    targetKeys.add(nextKey);
    sourceKeys.add(sourceKey);
    const stat = await fs.lstat(currentPath);
    if(entry.expectedRevision && signature(stat)!==entry.expectedRevision)throw new Error('文件内容已变化，请重新预览');
    if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) throw new Error('暂不支持重命名符号链接或特殊文件');
    plan.push({
      index, item, currentPath, nextPath, nextKey, sourceKey, originalStat: stat,
      stagedPath: path.join(path.dirname(currentPath), '.shinian-rename-' + randomUUID()),
      state: 'original',
    });
  }
  if (!plan.length) return [];
  const inside = (parent, child) => {
    const rel = path.relative(parent, child);
    return !!rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
  };
  for (const step of plan) {
    if (plan.some(other => step !== other && inside(step.currentPath, other.currentPath))) {
      throw new Error('批量重命名不能同时选中父文件夹与其内部项目');
    }
    const occupied=await optionalStat(fs,step.nextPath);
    if(occupied){
      const owner=plan.find(candidate=>candidate.sourceKey===step.nextKey);
      // A distinct hardlink is not the same directory entry, even if file
      // identity matches. An existing exact target name must belong to the
      // staged source; only a filesystem-resolved case/normalization alias
      // without a separate exact spelling may be used for case-only rename.
      let sameEntry=!!owner&&sameIdentity(owner.originalStat,occupied);
      if(sameEntry&&path.resolve(owner.currentPath)!==path.resolve(step.nextPath)){
        const entries=await fs.readdir(path.dirname(step.nextPath));
        if(entries.includes(path.basename(step.nextPath))&&path.basename(owner.currentPath)!==path.basename(step.nextPath))sameEntry=false;
      }
      if(!sameEntry)throw new Error(`同目录下已存在同名文件或文件夹：${path.basename(step.nextPath)}`);
    }
  }

  // Stage every source before installing any target. This handles swaps and
  // case-only changes consistently, and makes rollback independent of order.
  const transactionId = randomUUID();
  const journal = path.join(path.dirname(plan[0].currentPath), '.shinian-rename-recovery-' + transactionId + '.json');
  const recovery = () => plan.map(step => ({
    original: step.currentPath, staging: step.stagedPath, destination: step.nextPath, state: step.state,
  }));
  const recoveryId = await registerRecovery({
    id: transactionId, operation: 'batch-rename', journal,
    entries: plan.map(step => ({
      original: step.currentPath, staging: step.stagedPath, destination: step.nextPath,
      originalProof: proofOf(step.originalStat),
    })),
  });
  const manifest = extra => ({ version: 2, transactionId, operation: 'batch-rename', entries: recovery(), ...extra });
  try {
    await fs.writeFile(journal, JSON.stringify(manifest(), null, 2), { mode: 0o600, flag: 'wx' });
  } catch (error) {
    await markRecovery(recoveryId, 'rolled-back', { note: '尚未暂存任何项目：' + error.message });
    throw error;
  }
  try {
    await markRecovery(recoveryId, 'staging-started');
    for (const step of plan) {
      await installNoClobber(fs, step.currentPath, step.stagedPath, step.originalStat);
      step.state = 'staged';
      step.stagedStat = await fs.lstat(step.stagedPath);
    }
    await markRecovery(recoveryId, 'staging-finished');
    await markRecovery(recoveryId, 'installation-started');
    for (const step of plan) {
      await installNoClobber(fs, step.stagedPath, step.nextPath, step.stagedStat);
      step.state = 'installed';
      step.targetStat = await fs.lstat(step.nextPath);
    }
    await markRecovery(recoveryId, 'installation-finished');
  } catch (error) {
    const rollbackFailures = [];
    // Clear all successfully installed target names by moving them back to
    // their own private stages, then restore original names without clobber.
    for (const step of [...plan].reverse()) {
      if (step.state !== 'installed') continue;
      try {
        if (!step.targetStat || !sameRevision(step.targetStat, await fs.lstat(step.nextPath))) throw new Error('目标已变化');
        await installNoClobber(fs, step.nextPath, step.stagedPath, step.targetStat);
        step.state = 'staged';
        step.stagedStat = await fs.lstat(step.stagedPath);
      } catch (failure) {
        rollbackFailures.push(step.nextPath + ' · ' + failure.message);
      }
    }
    for (const step of [...plan].reverse()) {
      if (step.state !== 'staged') continue;
      try {
        if (!step.stagedStat || !sameRevision(step.stagedStat, await fs.lstat(step.stagedPath))) throw new Error('暂存已变化');
        await installNoClobber(fs, step.stagedPath, step.currentPath, step.stagedStat);
        step.state = 'original';
      } catch (failure) {
        rollbackFailures.push(step.stagedPath + ' · ' + failure.message);
      }
    }
    // Unexpected residual staging files or missing originals require a journal
    // even where the failure happened before the state flag could be updated.
    for (const step of plan) {
      const original = await optionalStat(fs, step.currentPath).catch(() => null);
      const staged = await optionalStat(fs, step.stagedPath).catch(() => null);
      if (step.state !== 'original' || !sameIdentity(step.originalStat, original) || staged) {
        rollbackFailures.push(step.currentPath);
      }
    }
    if (rollbackFailures.length) {
      await fs.writeFile(journal, JSON.stringify(manifest({ error: error.message, failures: rollbackFailures }), null, 2)).catch(() => {});
      await markRecovery(recoveryId, 'recovery-required', { note: error.message });
      error.message += '；部分项目需手工恢复，未覆盖其他文件，恢复清单：' + journal;
    } else {
      try { await fs.unlink(journal); await markRecovery(recoveryId, 'rolled-back'); }
      catch (cleanup) { await markRecovery(recoveryId, 'cleanup-pending', { note: cleanup.message }); }
      error.message += '；批量重命名已恢复原文件名';
    }
    throw error;
  }

  // Only commit history once every filesystem operation succeeded. The actual
  // content fingerprint is independent of the root filename; do not recompute
  // it here, as that would authorize undo of independently edited files.
  const replacementUpdates = new Map(plan.map(step => [pathKey(step.currentPath), step.nextPath]));
  const updatedItems = [];
  for (const step of plan) {
    const updated = { ...step.item, target: step.nextPath };
    history[step.index] = updated;
    updatedItems.push(updated);
  }
  for (let i = 0; i < history.length; i++) {
    const record = history[i];
    if (record?.replacedAt && record.replacement) {
      const mapped = replacementUpdates.get(pathKey(record.replacement));
      if (mapped) history[i] = { ...record, replacement: mapped };
    }
  }
  // IPC retains the recovery mapping until its config/history save succeeds.
  // A direct legacy caller can still use the previous immediate cleanup.
  if (retainJournal) {
    Object.defineProperty(updatedItems, 'recoveryJournal', { value: journal });
    Object.defineProperty(updatedItems, 'recoveryTransactionId', { value: recoveryId });
  } else {
    try { await fs.unlink(journal); await markRecovery(recoveryId, 'completed'); }
    catch (cleanup) { await markRecovery(recoveryId, 'cleanup-pending', { note: cleanup.message }); }
  }
  return updatedItems;
}

async function finalizeRenameRecovery(updatedItems) {
  if (!updatedItems?.recoveryJournal) return;
  const id = updatedItems.recoveryTransactionId;
  await markRecovery(id, 'history-saved');
  try { await fs.unlink(updatedItems.recoveryJournal); await markRecovery(id, 'completed'); }
  catch (cleanup) { await markRecovery(id, 'cleanup-pending', { note: cleanup.message }); }
}

module.exports = { validateFileName, renameHistoryEntries, finalizeRenameRecovery };
