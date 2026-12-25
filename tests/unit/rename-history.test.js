const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { renameHistoryEntries } = require('../../src/main/rename-history');
const { analyzeRenameCandidates } = require('../../src/shared/rename-candidates');

test('仅同目录名称相近、带冲突后缀或默认无意义命名的文件才建议重命名', () => {
  const dirA = path.join('D:', 'Archive', '2026', '发票');
  const dirB = path.join('D:', 'Archive', '2026', '合同');
  const analyzed = analyzeRenameCandidates([
    { id: '1', target: path.join(dirA, 'IMG_20260101.jpg') },
    { id: '2', target: path.join(dirA, '报销单 (1).pdf') },
    { id: '3', target: path.join(dirA, '差旅_01.pdf') },
    { id: '4', target: path.join(dirA, '差旅_02.pdf') },
    { id: '5', target: path.join(dirA, '年度审计终稿.docx') },
    { id: '6', target: path.join(dirB, '租房协议.pdf') },
  ]);

  assert.equal(analyzed[0].needsRename, true);
  assert.equal(analyzed[0].reason, '默认或无意义命名');
  assert.equal(analyzed[1].needsRename, true);
  assert.equal(analyzed[1].reason, '存在重名编号后缀');
  assert.equal(analyzed[2].needsRename, true);
  assert.equal(analyzed[2].reason, '同目录名称相近');
  assert.equal(analyzed[3].needsRename, true);
  assert.equal(analyzed[4].needsRename, false);
  assert.equal(analyzed[5].needsRename, false);
});

test('批量重命名支持同批互换、防重名冲突并更新历史路径与撤销指纹', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shinian-batch-rename-'));
  const fileA = path.join(dir, 'IMG_001.txt');
  const fileB = path.join(dir, 'IMG_002.txt');
  const existing = path.join(dir, 'occupied.txt');
  await fs.writeFile(fileA, 'alpha', 'utf8');
  await fs.writeFile(fileB, 'beta', 'utf8');
  await fs.writeFile(existing, 'gamma', 'utf8');

  try {
    const history = [
      { id: '1', source: fileA, target: fileA, undoFingerprint: 'old-1' },
      { id: '2', source: fileB, target: fileB, undoFingerprint: 'old-2' },
    ];

    await assert.rejects(
      renameHistoryEntries(history, [{ id: '1', newName: 'occupied.txt' }]),
      /已存在同名/,
    );
    await assert.rejects(
      renameHistoryEntries(history, [
        { id: '1', newName: 'same.txt' },
        { id: '2', newName: 'same.txt' },
      ]),
      /目标文件名重复/,
    );

    // Swap A <-> B inside the same directory in one batch.
    const updated = await renameHistoryEntries(
      history,
      [
        { id: '1', newName: 'IMG_002.txt' },
        { id: '2', newName: 'IMG_001.txt' },
      ],
      target => `fp:${path.basename(target)}`,
    );

    assert.equal(updated.length, 2);
    assert.equal(await fs.readFile(path.join(dir, 'IMG_002.txt'), 'utf8'), 'alpha');
    assert.equal(await fs.readFile(path.join(dir, 'IMG_001.txt'), 'utf8'), 'beta');
    assert.equal(history[0].target, path.join(dir, 'IMG_002.txt'));
    assert.equal(history[0].undoFingerprint, 'old-1');
    assert.equal(history[1].target, path.join(dir, 'IMG_001.txt'));
    assert.equal(history[1].undoFingerprint, 'old-2');

    // Case-only rename on Windows / case-insensitive filesystems + replacement pointer sync + reject replacedAt.
    history.push({
      id: '3',
      source: path.join(dir, 'old.txt'),
      target: path.join(dir, 'old-target.txt'),
      replacedAt: '2026-01-01T00:00:00.000Z',
      replacement: path.join(dir, 'IMG_002.txt'),
    });
    await assert.rejects(
      renameHistoryEntries(history, [{ id: '3', newName: 'should-fail.txt' }]),
      /不支持重命名/,
    );
    const caseRenamed = await renameHistoryEntries(
      history,
      [{ id: '1', newName: 'img_002.txt' }],
      target => `fp:${path.basename(target)}`,
    );
    assert.equal(caseRenamed.length, 1);
    const entriesOnDisk = await fs.readdir(dir);
    assert.equal(entriesOnDisk.includes('img_002.txt'), true);
    assert.equal(history[0].target, path.join(dir, 'img_002.txt'));
    assert.equal(history[2].replacement, path.join(dir, 'img_002.txt'));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('actual distinct same-inode hardlink at a proposed name is never treated as the staged source alias',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-rename-hardlink-'));t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const a=path.join(dir,'original.txt'),b=path.join(dir,'other.txt');await fs.writeFile(a,'original');await fs.link(a,b);
 const history=[{id:'1',target:a,source:path.join(dir,'source.txt'),undoFingerprint:'saved'}];
 await assert.rejects(renameHistoryEntries(history,[{id:'1',newName:'other.txt'}]),/已存在同名/);
 assert.equal(await fs.readFile(a,'utf8'),'original');assert.equal(await fs.readFile(b,'utf8'),'original');assert.equal(history[0].target,a);
});
