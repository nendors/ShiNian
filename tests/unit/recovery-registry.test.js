const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('../../src/main/exact-stat').fs;
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const {
  configureRecoveryRegistry, listRecoveryTransactions, inspectRecoveryTransaction, resolveRecoveryFolder,
} = require('../../src/main/recovery-registry');
const { proofOf } = require('../../src/main/recovery-format');
const { execute } = require('../../src/main/organizer');
const filesystem = require('../../src/main/filesystem');
const { renameHistoryEntries, finalizeRenameRecovery } = require('../../src/main/rename-history');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'shinian-recovery-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const registryDir = path.join(root, 'registry');
  const registry = configureRecoveryRegistry(registryDir);
  return { root, registryDir, registry };
}
async function overwriteFixture(t) {
  const f = await fixture(t);
  const source = path.join(f.root, 'source.txt'), target = path.join(f.root, 'target.txt');
  await fs.writeFile(source, 'new content');
  await fs.writeFile(target, 'previous content');
  return { ...f, source, target, item: { source, target, action: 'copy', conflictPolicy: 'overwrite' } };
}

test('overwrite recovery survives failure and is discovered from central registry without disk scan', async t => {
  const { root, registryDir, source, target, item } = await overwriteFixture(t);
  const link = filesystem.link;
  t.mock.method(filesystem, 'link', async (from, to) => {
    if (to === target) await fs.writeFile(target, 'competing file', { flag: 'wx' });
    return link(from, to);
  });
  await assert.rejects(execute(item), { code: 'SOURCE_CLEANUP_FAILED' });
  const listing = await listRecoveryTransactions();
  assert.equal(listing.transactions.length, 1);
  assert.equal(listing.readOnly, true);
  const transaction = listing.transactions[0];
  assert.equal(transaction.operation, 'overwrite');
  assert.equal(transaction.journal.status, 'mapping-matches');
  assert.equal(transaction.status, 'both-preserved');
  assert.equal(transaction.phase, 'recovery-required');
  assert.equal(transaction.contentVerified, false);
  assert.equal(transaction.locations.previous.comparison, 'identity-and-metadata-same');
  assert.equal(transaction.locations.target.comparison, 'identity-different');
  assert.ok(transaction.expectedStagedFingerprint);
  assert.equal(transaction.locations.source.status, 'present');
  const recoveryRoot = await resolveRecoveryFolder(transaction.id);
  assert.equal(recoveryRoot, transaction.locations.recoveryRoot.file);
  assert.equal(await fs.readFile(source, 'utf8'), 'new content');
  assert.equal(await fs.readFile(target, 'utf8'), 'competing file');
  assert.equal(await fs.readFile(transaction.locations.previous.file, 'utf8'), 'previous content');
  // An unrelated directory that happens to use the naming pattern is never scanned.
  await fs.mkdir(path.join(root, '.shinian-overwrite-' + randomUUID()));
  assert.equal((await fs.readdir(registryDir)).filter(n => n.endsWith('.json')).length, 1);
  assert.equal((await listRecoveryTransactions()).transactions.length, 1);
  // Local manifests cannot redirect inspection to arbitrary paths.
  const manifest = JSON.parse(await fs.readFile(transaction.journal.path, 'utf8'));
  manifest.previous = path.join(root, 'private-other.txt');
  await fs.writeFile(transaction.journal.path, JSON.stringify(manifest));
  const tampered = await inspectRecoveryTransaction(transaction.id);
  assert.equal(tampered.journal.status, 'mismatch');
  assert.equal(tampered.locations.previous.file, transaction.locations.previous.file);
  assert.equal(await fs.readFile(tampered.locations.previous.file, 'utf8'), 'previous content');
});

test('successful overwrite recorded as completed and hidden from default recovery view', async t => {
  const { root,source, target, item } = await overwriteFixture(t);
  const result = await execute(item);
  assert.equal(result.overwroteTarget, true);
  assert.equal((await listRecoveryTransactions()).transactions.length,1);
  assert.equal((await require('../../src/main/verified-overwrite').finalizeOverwrite(result,async file=>fs.rename(file,path.join(root,'recycled')))).complete,true);
  assert.equal((await listRecoveryTransactions()).transactions.length, 0);
  const [completed] = (await listRecoveryTransactions({ includeCompleted: true })).transactions;
  assert.equal(completed.phase, 'completed');
  assert.equal(completed.status, 'completed-recorded');
  assert.equal(completed.openAvailable, false);
  await assert.rejects(resolveRecoveryFolder(completed.id), /不再存在/);
  assert.equal(await fs.readFile(source, 'utf8'), 'new content');
  assert.equal(await fs.readFile(target, 'utf8'), 'new content');
});

test('batch rollback blocked: registered recovery maps real identity candidate, conflict and staging', async t => {
  const { root } = await fixture(t), original = path.join(root, 'a.txt'), destination = path.join(root, 'b.txt');
  await fs.writeFile(original, 'original');
  const link = fs.link;
  t.mock.method(fs, 'link', async (from, to) => {
    if (to === destination) {
      await fs.writeFile(original, 'competing source', { flag: 'wx' });
      await fs.writeFile(destination, 'competing destination', { flag: 'wx' });
    }
    return link(from, to);
  });
  const history = [{ id: 'a', target: original }];
  await assert.rejects(renameHistoryEntries(history, [{ id: 'a', newName: 'b.txt' }]), /恢复清单/);
  const [recovery] = (await listRecoveryTransactions()).transactions;
  assert.equal(recovery.operation, 'batch-rename');
  assert.equal(recovery.journal.status, 'mapping-matches');
  assert.equal(recovery.status, 'rename-conflicts');
  assert.equal(recovery.phase, 'recovery-required');
  assert.equal(recovery.entries[0].locations.staging.comparison, 'identity-and-metadata-same');
  assert.equal(recovery.entries[0].matchingPaths.length, 1);
  assert.equal(await fs.readFile(recovery.entries[0].matchingPaths[0], 'utf8'), 'original');
  assert.equal(await fs.readFile(original, 'utf8'), 'competing source');
  assert.equal(await fs.readFile(destination, 'utf8'), 'competing destination');
  assert.equal(history[0].target, original);
});

test('batch success stays active until confirmation that history has saved', async t => {
  const { root } = await fixture(t), a = path.join(root, 'a.txt');
  await fs.writeFile(a, 'archive');
  const history = [{ id: 'a', target: a }];
  const updated = await renameHistoryEntries(history, [{ id: 'a', newName: 'b.txt' }], undefined, { retainJournal: true });
  const [active] = (await listRecoveryTransactions()).transactions;
  assert.equal(active.phase, 'installation-finished');
  assert.equal(active.journal.status, 'mapping-matches');
  assert.equal(active.entries[0].locations.destination.comparison, 'identity-and-metadata-same');
  assert.equal(await resolveRecoveryFolder(active.id), root);
  await finalizeRenameRecovery(updated);
  assert.equal((await listRecoveryTransactions()).transactions.length, 0);
  const [completed] = (await listRecoveryTransactions({ includeCompleted: true })).transactions;
  assert.equal(completed.phase, 'completed');
  assert.equal(completed.status, 'completed-recorded');
  assert.ok(completed.events.some(e => e.phase === 'history-saved'));
});

test('registration failure prevents overwrite or rename from moving any source or existing target', async t => {
  const { root, registryDir, source, target, item } = await overwriteFixture(t);
  await fs.writeFile(registryDir, 'not a directory');
  await assert.rejects(execute(item));
  assert.equal(await fs.readFile(source, 'utf8'), 'new content');
  assert.equal(await fs.readFile(target, 'utf8'), 'previous content');
  assert.equal((await fs.readdir(root)).some(name => name.startsWith('.shinian-overwrite-')), false);
  const history = [{ id: 'a', target }];
  await assert.rejects(renameHistoryEntries(history, [{ id: 'a', newName: 'renamed.txt' }]));
  assert.equal(await fs.readFile(target, 'utf8'), 'previous content');
  assert.equal(history[0].target, target);
});

async function simulatedOverwrite(t) {
  const f = await overwriteFixture(t);
  const id = randomUUID(), root = path.join(f.root, '.shinian-overwrite-' + id);
  const staged = path.join(root, 'incoming'), previous = path.join(root, 'previous', path.basename(f.target)), journal = path.join(root, 'RECOVERY.json');
  const data = {
    id, operation: 'overwrite', action: 'copy', root, journal, source: f.source, target: f.target, staged, previous,
    sourceProof: proofOf(await fs.lstat(f.source)), previousProof: proofOf(await fs.lstat(f.target)),
  };
  await f.registry.register(data);
  await fs.mkdir(path.dirname(previous), { recursive: true });
  await fs.writeFile(staged, 'possibly partial');
  await fs.writeFile(journal, JSON.stringify({ version: 2, transactionId: id, operation: 'overwrite', source: f.source, target: f.target, staged, previous }));
  return { ...f, data };
}

test('crash before stage verification shows unverified staging without claiming restored content', async t => {
  const { data } = await simulatedOverwrite(t);
  const item = await inspectRecoveryTransaction(data.id);
  assert.equal(item.phase, 'registered');
  assert.equal(item.status, 'staging-preserved');
  assert.equal(item.expectedStagedFingerprint, null);
  assert.equal(item.locations.staged.contentVerified, false);
  assert.equal(await fs.readFile(data.staged, 'utf8'), 'possibly partial');
});

test('symlink or Windows junction replacement of registered recovery folder is blocked', async t => {
  const { root, data } = await simulatedOverwrite(t);
  const real = path.join(root, 'saved-recovery');
  await fs.rename(data.root, real);
  await fs.symlink(real, data.root, process.platform === 'win32' ? 'junction' : 'dir');
  const inspected = await inspectRecoveryTransaction(data.id);
  assert.equal(inspected.journal.status, 'blocked');
  assert.equal(inspected.locations.staged.status, 'blocked');
  assert.equal(inspected.openAvailable, false);
  await assert.rejects(resolveRecoveryFolder(data.id), /不安全/);
  assert.equal(await fs.readFile(path.join(real, 'incoming'), 'utf8'), 'possibly partial');
});

test('malformed registration and malformed event cannot be treated as a completed transaction', async t => {
  const { registryDir, data } = await simulatedOverwrite(t);
  await fs.writeFile(path.join(registryDir, data.id + '.jsonl'), '{"phase":"completed"\n', 'utf8');
  const inspected = await inspectRecoveryTransaction(data.id);
  assert.equal(inspected.eventsValid, false);
  assert.equal(inspected.phase, 'unknown');
  assert.equal(inspected.status, 'staging-preserved');
  const registration = JSON.parse(await fs.readFile(path.join(registryDir, data.id + '.json'), 'utf8'));
  registration.staged = path.join(data.root, '..', 'unrelated.txt');
  await fs.writeFile(path.join(registryDir, data.id + '.json'), JSON.stringify(registration));
  const listing = await listRecoveryTransactions();
  assert.equal(listing.transactions.length, 0);
  assert.equal(listing.invalid[0].id, data.id);
  await assert.rejects(resolveRecoveryFolder(data.id), /暂存映射无效/);
  assert.equal(await fs.readFile(data.staged, 'utf8'), 'possibly partial');
});

test('recovery list uses bounded UUID cursor through an empty filtered page to older active transaction', async t => {
  const { root, registryDir } = await fixture(t);
  await fs.mkdir(registryDir);
  const source = path.join(root, 'source.txt'), target = path.join(root, 'target.txt');
  await fs.writeFile(source, 's'); await fs.writeFile(target, 't');
  const sourceProof = proofOf(await fs.lstat(source)), previousProof = proofOf(await fs.lstat(target));
  const ids = Array.from({ length: 12 }, randomUUID).sort().reverse();
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i], recoveryRoot = path.join(root, '.shinian-overwrite-' + id);
    await fs.writeFile(path.join(registryDir, id + '.json'), JSON.stringify({
      version: 1, createdAt: new Date().toISOString(), id, operation: 'overwrite', action: 'copy',
      root: recoveryRoot, source, target, staged: path.join(recoveryRoot, 'incoming'),
      previous: path.join(recoveryRoot, 'previous', path.basename(target)), journal: path.join(recoveryRoot, 'RECOVERY.json'),
      sourceProof, previousProof,
    }));
    if (i !== ids.length - 1) await fs.writeFile(path.join(registryDir, id + '.jsonl'), JSON.stringify({ at: new Date().toISOString(), phase: 'completed' }) + '\n');
  }
  const page1 = await listRecoveryTransactions({ limit: 1 });
  assert.equal(page1.totalRegistrations, 12);
  assert.equal(page1.transactions.length, 0);
  assert.ok(page1.truncated);
  assert.equal(page1.scanned, 8);
  assert.equal(page1.nextCursor, ids[7]);
  const page2 = await listRecoveryTransactions({ limit: 1, cursor: page1.nextCursor });
  assert.equal(page2.transactions[0].id, ids.at(-1));
  assert.equal(page2.nextCursor, null);
  assert.equal(page2.truncated, false);
  const audit1 = await listRecoveryTransactions({ limit: 4, includeCompleted: true });
  const audit2 = await listRecoveryTransactions({ limit: 4, cursor: audit1.nextCursor, includeCompleted: true });
  assert.deepEqual([...audit1.transactions, ...audit2.transactions].map(r => r.id), ids.slice(0, 8));
});

test('empty registry gives explicit total and missing cursor', async t => {
  await fixture(t);
  const result = await listRecoveryTransactions();
  assert.equal(result.totalRegistrations, 0);
  assert.equal(result.nextCursor, null);
  assert.equal(result.truncated, false);
});

test('inspect rename entry pagination reports a genuine bounded window', async t => {
  const { root, registry } = await fixture(t);
  const id = randomUUID(), journal = path.join(root, '.shinian-rename-recovery-' + id + '.json');
  const entries = [];
  for (let i = 0; i < 7; i++) {
    const original = path.join(root, 'original-' + i + '.txt');
    await fs.writeFile(original, 'file ' + i);
    entries.push({
      original, staging: path.join(root, '.shinian-rename-' + randomUUID()), destination: path.join(root, 'dest-' + i + '.txt'),
      originalProof: proofOf(await fs.lstat(original)),
    });
  }
  await registry.register({ id, operation: 'batch-rename', journal, entries });
  await fs.writeFile(journal, JSON.stringify({ version: 2, transactionId: id, operation: 'batch-rename', entries }));
  const p1 = await inspectRecoveryTransaction(id, { offset: 0, limit: 3 });
  const p2 = await inspectRecoveryTransaction(id, { offset: p1.nextOffset, limit: 3 });
  const p3 = await inspectRecoveryTransaction(id, { offset: p2.nextOffset, limit: 3 });
  assert.equal(p1.totalEntries, 7);
  assert.deepEqual([...p1.entries, ...p2.entries, ...p3.entries].map(e => e.locations.original.file), entries.map(e => e.original));
  assert.equal(p3.truncated, false);
  assert.equal(p3.nextOffset, null);
  assert.ok(p3.partialInspection);
  assert.equal(p3.status, 'inspection-partial');
});

const { prepareRecoveryCopy, confirmRecoveryCopy } = require('../../src/main/recovery-registry');
const { prepareCopy, wrappedFingerprint } = require('../../src/main/recovery-copy-actions');
const { Worker } = require('node:worker_threads');
const { createHash } = require('node:crypto');

async function verifiedStaging(t, size = null) {
  const f = await simulatedOverwrite(t);
  if (size) await fs.writeFile(f.data.staged, Buffer.alloc(size, 71));
  const raw = createHash('sha256').update(await fs.readFile(f.data.staged)).digest('hex');
  await f.registry.mark(f.data.id, 'stage-verified', { fingerprint: wrappedFingerprint(raw) });
  f.destination = path.join(f.root, 'independent-export');
  await fs.mkdir(f.destination);
  return { ...f, raw };
}

test('recovery copy verifies known historical fingerprint, installs independent exact copy and consumes token', async t => {
  const { data, destination, raw } = await verifiedStaging(t);
  const preview = await prepareRecoveryCopy(data.id, 'staged', destination);
  assert.equal(preview.historicalStatus, 'historical-content-matches');
  assert.equal(preview.sha256, raw);
  assert.equal(preview.noOverwrite, true);
  await assert.rejects(fs.lstat(preview.targetPath), { code: 'ENOENT' });
  const result = await confirmRecoveryCopy(preview.token);
  assert.equal(result.copyVerified, true);
  assert.equal(result.file, preview.targetPath);
  assert.equal(result.sha256, raw);
  assert.deepEqual(await fs.readFile(result.file), await fs.readFile(data.staged));
  assert.equal(await fs.readFile(data.source, 'utf8'), 'new content');
  assert.equal(await fs.readFile(data.target, 'utf8'), 'previous content');
  assert.ok(await fs.readFile(data.journal, 'utf8'));
  await assert.rejects(confirmRecoveryCopy(preview.token), /已使用|失效/);
  const completed = (await listRecoveryTransactions({ includeCompleted: true })).transactions.find(row => row.id === result.transactionId);
  assert.equal(completed.operation, 'recovery-copy');
  assert.equal(completed.status, 'completed-recorded');
  assert.equal(completed.historicalStatus, 'historical-content-matches');
});

test('old overwrite backup is only current-byte preservation, never claimed historical proof', async t => {
  const { data, destination } = await verifiedStaging(t);
  await fs.rename(data.target, data.previous);
  const preview = await prepareRecoveryCopy(data.id, 'previous', destination);
  assert.equal(preview.historicalStatus, 'current-bytes-only');
  const result = await confirmRecoveryCopy(preview.token);
  assert.equal(result.historicalStatus, 'current-bytes-only');
  assert.equal(await fs.readFile(result.file, 'utf8'), 'previous content');
  assert.equal(await fs.readFile(data.previous, 'utf8'), 'previous content');
  await assert.rejects(fs.lstat(data.target), { code: 'ENOENT' });
  assert.ok(await fs.readFile(data.journal, 'utf8'));
});

test('recovery copy rejects a source edited after preview, failure consumes token and no target is created', async t => {
  const { data, destination } = await verifiedStaging(t);
  const preview = await prepareRecoveryCopy(data.id, 'staged', destination);
  await fs.writeFile(data.staged, 'changed after user saw hash');
  await assert.rejects(confirmRecoveryCopy(preview.token), /变化|改变/);
  await assert.rejects(confirmRecoveryCopy(preview.token), /已使用|失效/);
  await assert.rejects(fs.lstat(preview.targetPath), { code: 'ENOENT' });
  assert.equal(await fs.readFile(data.staged, 'utf8'), 'changed after user saw hash');
});

test('recovery copy rejects competing target after preview without deleting or overwriting it', async t => {
  const { data, destination } = await verifiedStaging(t);
  const preview = await prepareRecoveryCopy(data.id, 'staged', destination);
  await fs.writeFile(preview.targetPath, 'competitor');
  await assert.rejects(confirmRecoveryCopy(preview.token), /已存在|核验/);
  await assert.rejects(confirmRecoveryCopy(preview.token), /已使用|失效/);
  assert.equal(await fs.readFile(preview.targetPath, 'utf8'), 'competitor');
  assert.equal(await fs.readFile(data.staged, 'utf8'), 'possibly partial');
});

test('recovery copy rejects arbitrary source key, unverified history, original paths, recovery directories and symlinks', async t => {
  const { root, data } = await simulatedOverwrite(t);
  const destination = path.join(root, 'destination');
  await fs.mkdir(destination);
  await assert.rejects(prepareRecoveryCopy(data.id, path.join(root, 'private-file'), destination), /无效/);
  await assert.rejects(prepareRecoveryCopy(data.id, 'staged', destination), /历史指纹/);
  const raw = createHash('sha256').update(await fs.readFile(data.staged)).digest('hex');
  await configureRecoveryRegistry(path.join(root, 'registry')).mark(data.id, 'stage-verified', { fingerprint: wrappedFingerprint(raw) });
  await assert.rejects(prepareRecoveryCopy(data.id, 'staged', path.dirname(data.target)), /原事务路径/);
  await assert.rejects(prepareRecoveryCopy(data.id, 'staged', data.root), /恢复藏目录/);
  if (process.platform !== 'win32') {
    const link = path.join(root, 'destination-link');
    await fs.symlink(destination, link, 'dir');
    await assert.rejects(prepareRecoveryCopy(data.id, 'staged', link), /无链接/);
    await fs.rename(data.staged, data.staged + '.saved');
    await fs.symlink(data.staged + '.saved', data.staged);
    await assert.rejects(prepareRecoveryCopy(data.id, 'staged', destination), /链接/);
  }
});

async function startCopyWorker(registryDir, plan, onStage) {
  const worker = new Worker(path.resolve(__dirname, '../../src/main/recovery-worker.js'), {
    workerData: { root: registryDir, request: { type: 'copy-confirm', plan } },
  });
  return new Promise((resolve, reject) => {
    let done = false;
    worker.on('message', async message => {
      if (message.progress === 'stage-created' && !done && onStage) {
        try { await onStage(worker); } catch (error) { reject(error); }
      } else if (message.result || message.error) {
        done = true; resolve(message);
      }
    });
    worker.once('error', reject);
    worker.once('exit', code => { if (!done) resolve({ interrupted: true, code }); });
  });
}

test('target race during actual recovery copy preserves contender and recorded verified stage', async t => {
  const { data, registryDir, destination } = await verifiedStaging(t, 12 * 1024 * 1024);
  const plan = await prepareCopy(registryDir, { id: data.id, candidateKey: 'staged', directory: destination });
  const result = await startCopyWorker(registryDir, plan, async () => {
    await fs.writeFile(plan.target, 'concurrent arrival', { flag: 'wx' });
  });
  assert.ok(result.error, 'another process created the target; link must refuse replacement');
  assert.equal(await fs.readFile(plan.target, 'utf8'), 'concurrent arrival');
  const copyRecord = (await listRecoveryTransactions()).transactions.find(row => row.operation === 'recovery-copy');
  assert.equal(copyRecord.status, 'export-target-present');
  assert.equal(copyRecord.phase, 'recovery-required');
  assert.equal(await fs.stat(copyRecord.locations.staged.file).then(s => s.size), plan.size);
  assert.equal(await fs.stat(data.staged).then(s => s.size), plan.size);
});

test('worker interruption after durable registration keeps source and inspectable copy stage, never retries', async t => {
  const { data, registryDir, destination } = await verifiedStaging(t, 32 * 1024 * 1024);
  const plan = await prepareCopy(registryDir, { id: data.id, candidateKey: 'staged', directory: destination });
  const result = await startCopyWorker(registryDir, plan, async worker => {
    await worker.terminate();
  });
  assert.ok(result.interrupted);
  await assert.rejects(fs.lstat(plan.target), { code: 'ENOENT' });
  assert.equal(await fs.stat(data.staged).then(s => s.size), plan.size);
  const copyRecord = (await listRecoveryTransactions()).transactions.find(row => row.operation === 'recovery-copy');
  assert.ok(copyRecord);
  assert.equal(copyRecord.locations.recoveryRoot.status, 'present');
  assert.equal(copyRecord.journal.status, 'mapping-matches');
  assert.notEqual(copyRecord.phase, 'completed');
  assert.equal(copyRecord.contentVerified, false);
});

test('batch rename candidate key is resolved from global entry index and preserves current bytes only', async t => {
  const { root } = await fixture(t), a = path.join(root, 'a.txt'), b = path.join(root, 'b.txt');
  await fs.writeFile(a, 'first'); await fs.writeFile(b, 'second');
  const history = [{ id: 'a', target: a }, { id: 'b', target: b }];
  const renamed = await renameHistoryEntries(history, [
    { id: 'a', newName: 'a-new.txt' }, { id: 'b', newName: 'b-new.txt' },
  ], undefined, { retainJournal: true });
  const [active] = (await listRecoveryTransactions()).transactions;
  const destination = path.join(root, 'safe-export');
  await fs.mkdir(destination);
  const preview = await prepareRecoveryCopy(active.id, '1:destination', destination);
  assert.equal(path.basename(preview.sourcePath), 'b-new.txt');
  assert.equal(path.basename(preview.targetPath), 'b.txt');
  assert.equal(preview.historicalStatus, 'current-bytes-only');
  const result = await confirmRecoveryCopy(preview.token);
  assert.equal(await fs.readFile(result.file, 'utf8'), 'second');
  assert.equal(await fs.readFile(history[1].target, 'utf8'), 'second');
  assert.ok(await fs.readFile(active.journal.path, 'utf8'));
  await assert.rejects(prepareRecoveryCopy(result.transactionId, 'target', destination), /递归恢复|已结束|清单/);
  await finalizeRenameRecovery(renamed);
});
