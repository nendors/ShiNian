const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execute, inside } = require('../../src/main/organizer');
const filesystem = require('../../src/main/filesystem');
const { renameHistoryEntries } = require('../../src/main/rename-history');
const { fingerprint, undo } = require('../../src/main/undo');
const { processPathsNow } = require('../../src/main/pipeline');
const { DateNormalizer } = require('../../src/main/dates-service');
const { DuplicateIndex } = require('../../src/main/duplicate-index-service');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'shinian-safety-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

async function overwriteFixture(t, action = 'copy') {
  const root = await fixture(t);
  const source = path.join(root, 'source.txt');
  const target = path.join(root, 'archived.txt');
  const recycled = path.join(root, 'recycled.txt');
  await fs.writeFile(source, 'new');
  await fs.writeFile(target, 'old');
  return { root, source, target, recycled, item: { source, target, action, conflictPolicy: 'overwrite' } };
}

async function assertNoStages(root) {
  assert.equal((await fs.readdir(root)).some(name => name.startsWith('.shinian-')), false);
}

test('overwrite: failed source validation leaves source and original target unchanged', async t => {
  const { root, source, target, item } = await overwriteFixture(t, 'move');
  let trashCalls = 0;
  await assert.rejects(execute(item, async () => { throw new Error('source changed'); }, null, undefined, null, async () => { trashCalls++; }), /source changed/);
  assert.equal(await fs.readFile(source, 'utf8'), 'new');
  assert.equal(await fs.readFile(target, 'utf8'), 'old');
  assert.equal(trashCalls, 0);
  await assertNoStages(root);
});

test('overwrite: failed final fingerprint restores original target and keeps source', async t => {
  const { root, source, target, item } = await overwriteFixture(t, 'move');
  let trashCalls = 0;
  await assert.rejects(execute(item, null, null, undefined, async () => { throw new Error('verify failed'); }, async () => { trashCalls++; }), /verify failed/);
  assert.equal(await fs.readFile(source, 'utf8'), 'new');
  assert.equal(await fs.readFile(target, 'utf8'), 'old');
  assert.equal(trashCalls, 0);
  await assertNoStages(root);
});

test('overwrite: replacing a changed target is blocked before touching original', async t => {
  const { root, source, target, item } = await overwriteFixture(t);
  await assert.rejects(execute(item, async () => { await fs.writeFile(target, 'independently edited'); }), { code: 'FILE_CHANGED' });
  assert.equal(await fs.readFile(source, 'utf8'), 'new');
  assert.equal(await fs.readFile(target, 'utf8'), 'independently edited');
  await assertNoStages(root);
});

test('overwrite: success retires old target only after the new one is verified', async t => {
  const { root, source, target, recycled, item } = await overwriteFixture(t, 'move');
  const result = await execute(item, null, null, undefined, null, async old => {
    assert.equal(await fs.readFile(target, 'utf8'), 'new');
    assert.equal(path.basename(old), path.basename(target));
    await assert.rejects(fs.lstat(source), { code: 'ENOENT' });
    await fs.rename(old, recycled);
  });
  assert.equal(result.overwroteTarget, true);
  assert.equal(await fs.readFile(recycled, 'utf8'), 'old');
  assert.equal(await fs.readFile(target, 'utf8'), 'new');
  await assertNoStages(root);
});

test('overwrite: source isolation blocked returns to old target and leaves original source', async t => {
  const { root, source, target, item } = await overwriteFixture(t, 'move');
  const quarantine=require('../../src/main/private-quarantine'),move=quarantine.moveExclusive;
  t.mock.method(quarantine,'moveExclusive',async(from,to)=>{if(from===source)throw Object.assign(new Error('locked'),{code:'EBUSY'});return move(from,to);});
  await assert.rejects(execute(item), { code: 'EBUSY' });
  assert.equal(await fs.readFile(source, 'utf8'), 'new');
  assert.equal(await fs.readFile(target, 'utf8'), 'old');
  await assertNoStages(root);
});

test('overwrite: a competing target is never overwritten, prior target is recoverable', async t => {
  const { root, source, target, item } = await overwriteFixture(t, 'move');
  const link = filesystem.link;
  t.mock.method(filesystem, 'link', async (from, to) => {
    if (to === target) await fs.writeFile(to, 'another process', { flag: 'wx' });
    return link(from, to);
  });
  let recovery;
  await assert.rejects(execute(item), error => {
    recovery = error.retainedTarget;
    return error.code === 'SOURCE_CLEANUP_FAILED' && !!recovery;
  });
  assert.equal(await fs.readFile(source, 'utf8'), 'new');
  assert.equal(await fs.readFile(target, 'utf8'), 'another process');
  assert.equal(path.dirname(recovery), root);
  assert.equal(await fs.readFile(path.join(recovery, 'previous', path.basename(target)), 'utf8'), 'old');
});

test('overlapping source/target cannot overwrite a source ancestor', async t => {
  const root = await fixture(t), dir = path.join(root, 'source'), file = path.join(dir, 'child.txt');
  await fs.mkdir(dir); await fs.writeFile(file, 'safe');
  await assert.rejects(execute({ source: file, target: dir, action: 'move', conflictPolicy: 'overwrite' }), /互相包含/);
  assert.equal(await fs.readFile(file, 'utf8'), 'safe');
  assert.equal(inside(root, path.join(root, '..draft')), true);
});

async function trashFixture(t, changeAfterPrepare) {
  const root = await fixture(t), source = path.join(root, 'source.txt');
  await fs.writeFile(source, 'before');
  const dateNormalizer = new DateNormalizer();
  const duplicateIndex = new DuplicateIndex(path.join(root, 'index.sqlite'));
  t.after(async () => { await dateNormalizer.close(); await duplicateIndex.close(); });
  const prepare = dateNormalizer.prepare.bind(dateNormalizer);
  if (changeAfterPrepare) dateNormalizer.prepare = async (...args) => {
    const reports = await prepare(...args);
    await fs.writeFile(source, 'edited after date plan');
    return reports;
  };
  const config = {
    rules: [{ id: 'trash', enabled: true, name: 'trash', action: 'trash', kind: 'file', sources: [root] }],
    datePolicy: { enabled: false }, history: [], watches: [root],
  };
  const recycled = path.join(root, 'recycled.txt');
  let trashCalls = 0;
  const [result] = await processPathsNow({
    paths: [source], rules: true, configStore: { config, save: async () => {} },
    dateNormalizer, duplicateIndex, reportProgress: () => {},
    trash: async file => { trashCalls++; await fs.rename(file, recycled); },
    currentTask: { id: 'test', label: 'trash' }, broadcast: () => {},
  });
  return { result, source, recycled, trashCalls };
}
test('trash-only rule: source changed after snapshot is deferred without trashing', async t => {
  const { result, source, trashCalls } = await trashFixture(t, true);
  assert.equal(trashCalls, 0);
  assert.equal(result.verificationPending, true);
  assert.equal(await fs.readFile(source, 'utf8'), 'edited after date plan');
});
test('trash-only rule: unchanged source is verified and recycled normally', async t => {
  const { result, source, recycled, trashCalls } = await trashFixture(t, false);
  assert.equal(trashCalls, 1);
  assert.equal(result.trashed, true);
  assert.equal(await fs.readFile(recycled, 'utf8'), 'before');
  await assert.rejects(fs.lstat(source), { code: 'ENOENT' });
});

test('batch rename: install failure rolls back previous rename, protects competing file, leaves history unchanged', async t => {
  const dir = await fixture(t), a = path.join(dir, 'a.txt'), b = path.join(dir, 'b.txt'), a2 = path.join(dir, 'a2.txt'), b2 = path.join(dir, 'b2.txt');
  await fs.writeFile(a, 'alpha'); await fs.writeFile(b, 'beta');
  const history = [{ id: 'a', target: a }, { id: 'b', target: b }];
  const link = fs.link;
  t.mock.method(fs, 'link', async (from, to) => {
    if (to === b2) await fs.writeFile(to, 'competing file', { flag: 'wx' });
    return link(from, to);
  });
  await assert.rejects(renameHistoryEntries(history, [{ id: 'a', newName: 'a2.txt' }, { id: 'b', newName: 'b2.txt' }]), /已恢复原文件名/);
  assert.equal(await fs.readFile(a, 'utf8'), 'alpha');
  assert.equal(await fs.readFile(b, 'utf8'), 'beta');
  assert.equal(await fs.readFile(b2, 'utf8'), 'competing file');
  await assert.rejects(fs.lstat(a2), { code: 'ENOENT' });
  assert.deepEqual(history, [{ id: 'a', target: a }, { id: 'b', target: b }]);
  await assertNoStages(dir);
});

test('batch rename: when rollback is blocked, recovery journal identifies preserved original data', async t => {
  const dir = await fixture(t), a = path.join(dir, 'a.txt'), a2 = path.join(dir, 'a2.txt');
  await fs.writeFile(a, 'original');
  const history = [{ id: 'a', target: a }];
  const link = fs.link;
  t.mock.method(fs, 'link', async (from, to) => {
    if (to === a2) {
      await fs.writeFile(a, 'competing source', { flag: 'wx' });
      await fs.writeFile(a2, 'competing destination', { flag: 'wx' });
    }
    return link(from, to);
  });
  await assert.rejects(renameHistoryEntries(history, [{ id: 'a', newName: 'a2.txt' }]), /恢复清单/);
  const name = (await fs.readdir(dir)).find(name => name.startsWith('.shinian-rename-recovery-'));
  assert.ok(name);
  const journal = JSON.parse(await fs.readFile(path.join(dir, name), 'utf8'));
  assert.equal(await fs.readFile(journal.entries[0].staging, 'utf8'), 'original');
  assert.equal(await fs.readFile(a, 'utf8'), 'competing source');
  assert.equal(await fs.readFile(a2, 'utf8'), 'competing destination');
  assert.deepEqual(history, [{ id: 'a', target: a }]);
});

test('renaming independently edited archive never refreshes undo proof to authorize deletion', async t => {
  const dir = await fixture(t), a = path.join(dir, 'a.txt');
  await fs.writeFile(a, 'original');
  const proof = await fingerprint(a);
  await fs.writeFile(a, 'user edited');
  const history = [{ id: 'a', target: a, source: path.join(dir, 'source.txt'), action: 'copy', undoFingerprint: proof }];
  await renameHistoryEntries(history, [{ id: 'a', newName: 'a2.txt' }], fingerprint);
  assert.equal(history[0].undoFingerprint, proof);
  await assert.rejects(undo(history[0]), /归档内容已被修改/);
  assert.equal(await fs.readFile(path.join(dir, 'a2.txt'), 'utf8'), 'user edited');
});

test('fast move: response times out after actual source isolation; sole resulting file is never deleted', async t => {
  const root = await fixture(t), source = path.join(root, 'source.txt'), target = path.join(root, 'target.txt');
  await fs.writeFile(source, 'sole copy');
  const quarantine=require('../../src/main/private-quarantine'),move=quarantine.moveExclusive;
  t.mock.method(quarantine,'moveExclusive',async(from,to)=>{
    await move(from,to);
    throw Object.assign(new Error('late response'),{code:'FILE_TIMEOUT'});
  });
  const result = await execute({ source, target, action: 'move' });
  assert.equal(result.fastMove, true);
  assert.ok(result.cleanupWarning);
  assert.ok(result.undoFingerprint);
  assert.equal(await fs.readFile(target, 'utf8'), 'sole copy');
  await assert.rejects(fs.lstat(source), { code: 'ENOENT' });
});

test('manual scans ignore year directories, links and special items, not a regular file named by year', async t => {
  const root = await fixture(t), yearFile = path.join(root, '2024'), yearDir = path.join(root, '2025'), normal = path.join(root, 'normal.txt');
  await fs.writeFile(yearFile, 'a regular file');
  await fs.mkdir(yearDir); await fs.writeFile(path.join(yearDir, 'archived.txt'), 'do not repeat');
  await fs.writeFile(normal, 'ordinary');
  if (process.platform !== 'win32') await fs.symlink(normal, path.join(root, 'link.txt'));
  const { monitoredPaths } = require('../../src/main/pipeline');
  const config = { history: [], rules: [{ enabled: true, sources: [root], recursive: false }] };
  const paths = await monitoredPaths(config);
  assert.deepEqual(new Set(paths), new Set([yearFile, normal]));
});

test('rename recovery journal remains until the caller confirms history has saved', async t => {
  const dir = await fixture(t), a = path.join(dir, 'a.txt');
  await fs.writeFile(a, 'archive');
  const history = [{ id: 'a', target: a }];
  const { finalizeRenameRecovery } = require('../../src/main/rename-history');
  const updated = await renameHistoryEntries(history, [{ id: 'a', newName: 'b.txt' }], undefined, { retainJournal: true });
  assert.ok(updated.recoveryJournal);
  const journal = JSON.parse(await fs.readFile(updated.recoveryJournal, 'utf8'));
  assert.equal(journal.entries[0].destination, path.join(dir, 'b.txt'));
  assert.equal(await fs.readFile(history[0].target, 'utf8'), 'archive');
  await finalizeRenameRecovery(updated);
  await assert.rejects(fs.lstat(updated.recoveryJournal), { code: 'ENOENT' });
});

test('no-clobber: existing same-inode hardlink appearing during link is conflict, not success',async t=>{
  const root=await fixture(t),source=path.join(root,'source.txt'),target=path.join(root,'target.txt');
  await fs.writeFile(source,'original');const link=fs.link;
  const {lstatExact}=require('../../src/main/exact-stat');
  const raced={...fs,lstat:lstatExact,link:async(from,to)=>{await link(from,to);return link(from,to);}};
  const {installNoClobber}=require('../../src/main/safe-install');
  await assert.rejects(installNoClobber(raced,source,target,await lstatExact(source)),{code:'EEXIST'});
  assert.equal(await fs.readFile(source,'utf8'),'original');assert.equal(await fs.readFile(target,'utf8'),'original');
});
test('no-clobber: source path replaced immediately before link, never delete replacement',async t=>{
  const root=await fixture(t),source=path.join(root,'source.txt'),target=path.join(root,'target.txt'),old=path.join(root,'preserved.txt');
  await fs.writeFile(source,'original');const link=fs.link;
  const {lstatExact}=require('../../src/main/exact-stat');
  const raced={...fs,lstat:lstatExact,link:async(from,to)=>{await fs.rename(source,old);await fs.writeFile(source,'new replacement');return link(from,to);}};
  const {installNoClobber}=require('../../src/main/safe-install');
  await assert.rejects(installNoClobber(raced,source,target,await lstatExact(source)),{code:'FILE_CHANGED'});
  assert.equal(await fs.readFile(old,'utf8'),'original');assert.equal(await fs.readFile(source,'utf8'),'new replacement');assert.equal(await fs.readFile(target,'utf8'),'new replacement');
});

test('ordinary fast move: target created immediately before exclusive link, preserve both originals',async t=>{
 const root=await fixture(t),source=path.join(root,'source.txt'),target=path.join(root,'target.txt');
 await fs.writeFile(source,'incoming');const link=filesystem.link;
 t.mock.method(filesystem,'link',async(from,to)=>{if(to===target)await fs.writeFile(to,'competitor',{flag:'wx'});return link(from,to);});
 await assert.rejects(execute({source,target,action:'move'}),{code:'EEXIST'});
 assert.equal(await fs.readFile(source,'utf8'),'incoming');assert.equal(await fs.readFile(target,'utf8'),'competitor');
});
