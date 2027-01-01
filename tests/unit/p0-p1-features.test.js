const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { plan, execute, availableTarget } = require('../../src/main/organizer');
const { FileTasks } = require('../../src/main/file-tasks');
const { undoTask } = require('../../src/main/undo-task');
const { findOnlineOnly, isOnlineOnly, syncRoots, readAttributes } = require('../../src/main/cloud-files');
const { readExifDate } = require('../../src/main/exif-date');
const { DateNormalizer, analyze } = require('../../src/main/dates');
const PinyinSearch = require('../../src/shared/pinyin-search');
const HistoryModel = require('../../src/shared/task-history');
const registry = require('../../src/main/recovery-registry');

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'shinian-p01-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

// Minimal little-endian JPEG whose Exif block holds DateTimeOriginal.
function jpegWithExif(text) {
  const value = Buffer.from(`${text}\0`, 'latin1');
  const tiff = Buffer.alloc(8 + 18 + 18 + value.length);
  tiff.write('II', 0, 'latin1'); tiff.writeUInt16LE(42, 2); tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(1, 8); tiff.writeUInt16LE(0x8769, 10); tiff.writeUInt16LE(4, 12); tiff.writeUInt32LE(1, 14); tiff.writeUInt32LE(26, 18);
  tiff.writeUInt32LE(0, 22);
  tiff.writeUInt16LE(1, 26); tiff.writeUInt16LE(0x9003, 28); tiff.writeUInt16LE(2, 30); tiff.writeUInt32LE(value.length, 32); tiff.writeUInt32LE(44, 36);
  tiff.writeUInt32LE(0, 40);
  value.copy(tiff, 44);
  const app1 = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const header = Buffer.alloc(4);
  header.writeUInt16BE(0xFFE1, 0); header.writeUInt16BE(app1.length + 2, 2);
  return Buffer.concat([Buffer.from([0xFF, 0xD8]), header, app1, Buffer.from([0xFF, 0xD9])]);
}

test('关闭移动快速通道时保留原件，显式复制仍可用；来源核验失败时不移动也不留下目标', async t => {
  const root = await fixture(t);
  const copyFile = path.join(root, 'b.txt');
  await fs.writeFile(copyFile, 'copied');
  const planned=await plan(copyFile,{destination:path.join(root,'out'),rules:[]},false);
  assert.equal(registry.isRecoveryRegistryConfigured(),false);
  await assert.rejects(execute({...planned,allowFastMove:false}),{code:'MOVE_RETIREMENT_UNSAFE'});
  assert.equal(await fs.readFile(copyFile,'utf8'),'copied');
  await assert.rejects(fs.lstat(planned.target),{code:'ENOENT'});
  const copied = await execute({...planned,action:'copy',allowFastMove:false});
  assert.equal(copied.fastMove, undefined);
  assert.equal(await fs.readFile(copied.target, 'utf8'), 'copied');
  assert.equal(await fs.readFile(copyFile,'utf8'),'copied');

  registry.configureRecoveryRegistry(path.join(root,'.user-data','recovery-registry'));
  const disabled=await plan(copyFile,{destination:path.join(root,'other'),rules:[]},false);
  await assert.rejects(execute({...disabled,allowFastMove:false,allowCustodyMove:false}),{code:'MOVE_RETIREMENT_UNSAFE'});
  assert.equal(await fs.readFile(copyFile,'utf8'),'copied');
  await assert.rejects(fs.lstat(disabled.target),{code:'ENOENT'});
  const guarded = path.join(root, 'c.txt');
  await fs.writeFile(guarded, 'keep me');
  const item = await plan(guarded, { destination: path.join(root, 'out'), rules: [] }, false);
  await assert.rejects(execute(item, async () => { throw Object.assign(new Error('changed'), { code: 'FILE_CHANGED' }); }), { code: 'FILE_CHANGED' });
  assert.equal(await fs.readFile(guarded, 'utf8'), 'keep me');
  await assert.rejects(fs.lstat(item.target), { code: 'ENOENT' });
});

test('同盘普通文件保留公开移动inode、修改时间和撤销指纹及可恢复独立副本', async t => {
  const root = await fixture(t);
  registry.configureRecoveryRegistry(path.join(root,'.user-data','recovery-registry'));
  const source = path.join(root, 'a.txt');
  await fs.writeFile(source, 'fast move');
  const before = await fs.stat(source);
  const item = await plan(source, { destination: path.join(root, 'out'), rules: [] }, false);
  const result = await execute(item);
  assert.equal(result.fastMove, true);
  assert.ok(result.undoFingerprint);
  if(process.platform==='linux'){
    assert.equal((await fs.stat(result.target)).ino,before.ino);
    assert.equal(await fs.readFile(result.copyRecovery.quarantined,'utf8'),'fast move');
    assert.notEqual((await fs.stat(result.copyRecovery.quarantined)).ino,before.ino);
  }
  assert.equal(await fs.readFile(result.target, 'utf8'), 'fast move');
  assert.equal((await fs.stat(result.target)).mtimeMs, before.mtimeMs);
  await assert.rejects(fs.lstat(source), { code: 'ENOENT' });
});

test('文件夹移动完整保留子项与独立恢复原件', async t => {
  const root = await fixture(t);
  registry.configureRecoveryRegistry(path.join(root,'.user-data','recovery-registry'));
  const folder = path.join(root, 'pack');
  await fs.mkdir(folder);
  await fs.writeFile(path.join(folder, 'in.txt'), 'inside');
  const result = await execute(await plan(folder, { destination: path.join(root, 'out'), rules: [] }, false));
  assert.equal(result.fastMove, undefined);
  assert.equal(await fs.readFile(path.join(result.target, 'in.txt'), 'utf8'), 'inside');
  await assert.rejects(fs.lstat(folder), { code: 'ENOENT' });
  if(process.platform==='linux'){
    assert.ok(result.copyRecovery?.id);
    assert.equal(await fs.readFile(path.join(result.copyRecovery.quarantined,'in.txt'),'utf8'),'inside');
    assert.notEqual((await fs.stat(result.copyRecovery.quarantined)).ino,(await fs.stat(result.target)).ino);
  }
});

test('同名冲突编号用一次目录列表计算，跳过已占用的编号', async t => {
  const root = await fixture(t);
  for (const name of ['a.txt', 'a (1).txt', 'a (2).txt', 'A (3).TXT']) await fs.writeFile(path.join(root, name), name);
  const next = await availableTarget(path.join(root, 'a.txt'));
  assert.equal(path.basename(next), process.platform === 'win32' || process.platform === 'darwin' ? 'a (4).txt' : 'a (3).txt');
  assert.equal(await availableTarget(path.join(root, 'fresh.txt')), path.join(root, 'fresh.txt'));
});

test('"优先规则，未命中按日期"：未命中规则回退年份归档，普通规则模式仍跳过', async t => {
  const root = await fixture(t);
  const source = path.join(root, 'note.txt');
  await fs.writeFile(source, 'x');
  const config = {
    destination: path.join(root, 'archive'),
    keywords: [],
    rules: [{ id: 'r', name: '其他目录', enabled: true, kind: 'any', sources: [path.join(root, 'elsewhere')] }],
  };
  const fallback = await plan(source, config, 'fallback');
  assert.equal(fallback.skipped, undefined);
  assert.ok(fallback.target.startsWith(config.destination));
  assert.equal((await plan(source, config, true)).skipped, '没有匹配规则');
});

test('取消排队任务：未开始的任务被移除且不执行，运行中的任务不可取消', async () => {
  const tasks = new FileTasks();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const first = tasks.run(() => gate, '运行中');
  await new Promise(resolve => setImmediate(resolve));
  let ran = false;
  const second = tasks.run(async () => { ran = true; }, '排队中');
  const runningId = tasks.status().tasks.find(task => task.label === '运行中').id;
  const queuedId = tasks.status().tasks.find(task => task.label === '排队中').id;
  assert.equal(tasks.cancel(runningId), false);
  assert.equal(tasks.cancel(queuedId), true);
  assert.equal(tasks.cancel(queuedId), false);
  assert.equal(tasks.status().waiting, 0);
  release();
  await first;
  await assert.rejects(second, { code: 'TASK_CANCELLED' });
  assert.equal(ran, false);
  assert.equal(tasks.status().busy, false);
});

test('撤销整个任务：只处理该任务可撤销记录，单项失败不影响其余', async () => {
  const history = [
    { id: '1', taskId: 't', source: 's1', undoFingerprint: 'x' },
    { id: '2', taskId: 't', source: 's2', undoFingerprint: 'x' },
    { id: '3', taskId: 't', undoFingerprint: 'x', undoneAt: 'done' },
    { id: '4', taskId: 'other', undoFingerprint: 'x' },
    { id: '5', taskId: 't' },
    { id: '6', taskId: 't', undoFingerprint: 'x', replacedAt: 'replaced' },
  ];
  const result = await undoTask(history, 't', async item => {
    if (item.id === '2') throw new Error('归档内容已被修改');
    return { ...item, undoneAt: 'now' };
  });
  assert.deepEqual([result.total, result.undone], [2, 1]);
  assert.deepEqual(result.failed.map(item => [item.id, item.message]), [['2', '归档内容已被修改']]);
  assert.equal(history[0].undoneAt, 'now');
  assert.equal(history[1].undoneAt, undefined);
  assert.equal(history[3].undoneAt, undefined);
});

test('云盘占位符：仅在线文件被识别，只探测 OneDrive 目录内的路径，探测失败不误跳过', async () => {
  assert.equal(isOnlineOnly(0x400000), true);
  assert.equal(isOnlineOnly(0x1000), true);
  assert.equal(isOnlineOnly(0x20), false);
  const root = path.join(os.tmpdir(), 'OneDrive');
  assert.deepEqual(syncRoots({ OneDrive: root, OneDriveCommercial: root },'win32'), [path.resolve(root)]);
  const inside = [path.join(root, 'online.docx'), path.join(root, 'local.docx')];
  const outside = path.join(os.tmpdir(), 'plain.docx');
  let probed;
  const flagged = await findOnlineOnly([...inside, outside], {
    platform: 'win32', roots: [root], read: async files => { probed = files; return [0x400000, 0x20]; },
  });
  assert.deepEqual(probed, inside);
  assert.deepEqual([...flagged], [inside[0]]);
  assert.equal((await findOnlineOnly(inside, { platform: 'win32', roots: [root], read: async () => { throw new Error('x'); } })).size, 0);
  assert.equal((await findOnlineOnly(inside, { platform: 'linux', roots: [root], read: async () => [0x400000, 0x400000] })).size, 0);

  if (process.platform === 'win32') {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'shinian-cloud-dir-'));
    try {
      const sub = path.join(tmpDir, 'nested');
      await fs.mkdir(sub);
      const localFile = path.join(sub, 'local.txt');
      await fs.writeFile(localFile, 'ok');
      const attrs = await readAttributes([tmpDir, localFile]);
      assert.equal(attrs.length, 2);
      assert.equal(isOnlineOnly(attrs[0]), false);
      assert.equal(isOnlineOnly(attrs[1]), false);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  }
});

test('EXIF 拍摄日期：读取 JPEG，名称年份优先，可关闭，并进入归档日期分析', async t => {
  const root = await fixture(t);
  const photo = path.join(root, 'IMG_0001.jpg');
  await fs.writeFile(photo, jpegWithExif('2018:04:15 10:30:00'));
  const exif = await readExifDate(photo);
  assert.deepEqual([exif.getFullYear(), exif.getMonth(), exif.getDate(), exif.getHours()], [2018, 3, 15, 10]);
  await fs.writeFile(path.join(root, 'broken.jpg'), Buffer.from([0xFF, 0xD8, 0xFF, 0xE1, 0xFF]));
  assert.equal(await readExifDate(path.join(root, 'broken.jpg')), null);

  const stat = { birthtimeMs: new Date(2026, 3, 5).getTime(), mtimeMs: new Date(2026, 3, 5).getTime(), mtime: new Date(2026, 3, 5), isDirectory: () => false };
  const info = analyze('IMG_0001.jpg', stat, {}, exif);
  assert.equal(info.dateSource, 'exif');
  assert.equal(new Date(info.date).getFullYear(), 2018);
  assert.equal(analyze('IMG_2020年.jpg', stat, {}, exif).dateSource, 'filename');
  assert.equal(analyze('IMG_2020.jpg', stat, {}, exif).dateSource, 'exif');
  assert.notEqual(analyze('IMG_0001.jpg', stat, { exif: false }, exif).dateSource, 'exif');

  const normalizer = new DateNormalizer(() => {}, async entries => entries.map(entry => ({ path: entry.path, ok: true })));
  t.after(() => normalizer.close());
  const report = (await normalizer.prepare([photo], {}, true)).get(photo);
  assert.equal(report.info.dateSource, 'exif');
  assert.equal(new Date(report.info.date).getFullYear(), 2018);
});

test('拼音首字母搜索：中文名可用首字母命中，英文路径不被误匹配，历史搜索同步生效', () => {
  assert.equal(PinyinSearch.matches('餐饮发票.pdf', 'fp'), true);
  assert.equal(PinyinSearch.matches('合同', 'ht'), true);
  assert.equal(PinyinSearch.matches('报销单', 'BX'), true);
  assert.equal(PinyinSearch.matches('发票', 'ht'), false);
  assert.equal(PinyinSearch.matches('file path.txt', 'fp'), false);
  assert.equal(PinyinSearch.matches('发票', 'f'), false);
  assert.equal(PinyinSearch.matches('anything', ''), true);
  assert.equal(HistoryModel.searchMatches({ source: 'C:\\收件箱\\发票.pdf' }, 'fp'), true);
  assert.equal(HistoryModel.searchMatches({ source: 'C:\\inbox\\notes.pdf' }, 'fp'), false);
});

test('重名时避免叠加编号，依次尝试修改日期、时间和编号', async t => {
  const root = await fixture(t);
  const file = name => path.join(root, name + '.pdf');
  const preferred = file('报告（1） (2)');
  const modified = new Date(2026, 0, 3, 9, 5, 8).getTime();
  let target = await availableTarget(preferred, modified);
  assert.equal(target, preferred);
  for (const name of ['报告 2026-01-03', '报告 2026-01-03 090508', '报告 (1)']) {
    await fs.writeFile(target, 'existing');
    target = await availableTarget(preferred, modified);
    assert.equal(target, file(name));
  }
});
