const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { plan, execute, diagnose } = require('../../src/main/organizer');
const { monitoredPaths, pruneEmptyParentDirs } = require('../../src/main/pipeline');
const { inspectDirectory } = require('../../src/main/filesystem-worker');
const { SourceMonitor } = require('../../src/main/source-monitor');
const { matchesSource } = require('../../src/main/rule-sources');
const taskHistory = require('../../src/shared/task-history');

test('支持 Any 条件逻辑、不包含、正则、大小范围及单文件诊断', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shinian-hazel-'));
  const sourceDir = path.join(dir, 'inbox');
  const destDir = path.join(dir, 'archive');
  await fs.mkdir(sourceDir, { recursive: true });
  const file = path.join(sourceDir, 'IMG_20250101_report.png');
  await fs.writeFile(file, Buffer.alloc(1024 * 600, 1)); // ~0.58 MB

  try {
    const config = {
      destination: destDir,
      keywords: [],
      datePolicy: { enabled: false },
      rules: [
        {
          id: 'r1',
          name: '截图或正则',
          enabled: true,
          sources: [sourceDir],
          matchMode: 'any',
          kind: 'file',
          contains: '不存在的词',
          nameRegex: '^IMG_\\d{8}',
          action: 'move',
          grouping: 'year',
        },
      ],
    };

    const diag = await diagnose(file, config);
    assert.equal(diag.rules[0].matched, true);
    assert.equal(diag.rules[0].checks.find(c => c.label === '文件名正则').status, 'not-evaluated');
    assert.equal(diag.rules[0].checks.find(c => c.label === '文件名正则').passed, null);
    config.rules[0].kind='any';
    const regexOnly=await diagnose(file,config);
    assert.equal(regexOnly.rules[0].checks.find(c=>c.label==='文件名正则').passed,true);
    config.rules[0].kind='file';
    assert.equal(diag.rules[0].checks.some(c => c.label === '文件名包含' && !c.passed), true);

    config.rules[0].matchMode = 'all';
    config.rules[0].contains = '';
    config.rules[0].notContains = 'report';
    const excludedDiag = await diagnose(file, config);
    assert.equal(excludedDiag.rules[0].matched, false);
    assert.equal(excludedDiag.rules[0].checks.find(c => c.label === '文件名不包含').passed, false);

    config.rules[0].notContains = 'draft';
    config.rules[0].minSizeMB = 0.5;
    config.rules[0].maxSizeMB = 1;
    const sized = await plan(file, config, true);
    assert.ok(sized.target);
    assert.equal(sized.skipped, undefined);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('支持自定义路径模板、重命名模板、冲突策略、移入回收站及递归深度', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shinian-hazel-act-'));
  const sourceDir = path.join(dir, 'inbox');
  const subDir = path.join(sourceDir, 'sub1', 'sub2');
  const destDir = path.join(dir, 'archive');
  await fs.mkdir(subDir, { recursive: true });
  const file = path.join(sourceDir, '2024年_发票.txt');
  await fs.writeFile(file, 'new content', 'utf8');

  try {
    assert.equal(matchesSource({ sources: [sourceDir], recursive: true, maxDepth: 1 }, path.join(sourceDir, 'sub1', 'a.txt')), true);
    assert.equal(matchesSource({ sources: [sourceDir], recursive: true, maxDepth: 1 }, path.join(subDir, 'b.txt')), false);

    const config = {
      destination: destDir,
      keywords: ['发票'],
      datePolicy: { enabled: true },
      rules: [
        {
          id: 'custom',
          name: '自定义归档',
          enabled: true,
          sources: [sourceDir],
          kind: 'file',
          action: 'copy',
          conflictPolicy: 'skip',
          grouping: 'custom',
          subfolderTemplate: '{year}/{keyword}',
          renameTemplate: '{year}_{name}{ext}',
        },
      ],
    };

    const first = await plan(file, config, true);
    assert.equal(first.target, path.join(destDir, '2024', '发票', '2024_2024年_发票.txt'));
    await execute(first);

    const secondSkip = await plan(file, config, true);
    assert.equal(secondSkip.skipped, '目标已存在，按规则跳过');

    config.rules[0].conflictPolicy = 'overwrite';
    await fs.writeFile(file, 'updated content', 'utf8');
    const secondOverwrite = await plan(file, config, true);
    assert.equal(secondOverwrite.target, first.target);
    await execute(secondOverwrite);
    assert.equal(await fs.readFile(first.target, 'utf8'), 'updated content');

    config.rules[0].action = 'trash';
    const trashPlan = await plan(file, config, true);
    assert.equal(trashPlan.action, 'trash');
    assert.equal(trashPlan.target, null);
    const stats = taskHistory.summary([{ source: file, trashed: true, action: 'trash' }]);
    assert.equal(stats.success, 1);

    // Same source folder with both a non-recursive folder rule and a recursive file rule.
    const packDir = path.join(sourceDir, '项目包_2025');
    await fs.mkdir(packDir, { recursive: true });
    await fs.writeFile(path.join(packDir, 'inner.txt'), 'inside folder pack', 'utf8');
    const nestedFile = path.join(sourceDir, 'sub1', 'loose.txt');
    await fs.writeFile(nestedFile, 'loose nested file', 'utf8');

    const scanned = await monitoredPaths({
      history: [],
      watchExclusions: {},
      rules: [
        { id: 'folder-rule', name: '整包目录', enabled: true, sources: [sourceDir], kind: 'folder', contains: '项目包', recursive: false, action: 'move', grouping: 'year' },
        { id: 'file-rule', name: '递归文件', enabled: true, sources: [sourceDir], kind: 'file', recursive: true, maxDepth: 3, action: 'move', grouping: 'year' },
      ],
    }, () => false);
    assert.equal(scanned.includes(packDir), true, '非递归文件夹规则命中的目录应整体保留');
    assert.equal(scanned.includes(path.join(packDir, 'inner.txt')), false, '整体归档目录不应拆散内部文件');
    assert.equal(scanned.includes(nestedFile), true, '未命中文件夹规则的子目录应继续递归扫描文件');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('规则支持无深度限制递归所有最底层文件、实时递归监控与自动清理空子文件夹', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shinian-deep-rec-'));
  const sourceDir = path.join(dir, 'inbox');
  const deepDir = path.join(sourceDir, 'project', '2023', 'a', 'b', 'c', 'd');
  const keepSiblingDir = path.join(sourceDir, 'keep-sibling');
  await fs.mkdir(deepDir, { recursive: true });
  await fs.mkdir(keepSiblingDir, { recursive: true });
  const deepFile = path.join(deepDir, 'deep-invoice.pdf');
  const siblingFile = path.join(keepSiblingDir, 'stay.txt');
  await fs.writeFile(deepFile, 'deep');
  await fs.writeFile(siblingFile, 'stay');

  try {
    // 1. Unlimited depth (maxDepth: 0) reaches deep leaf files even inside nested "2023" subfolder
    const config = {
      history: [],
      watchExclusions: {},
      rules: [{ id: 'rec-all', name: '递归全部', enabled: true, sources: [sourceDir], kind: 'file', recursive: true, maxDepth: 0, pruneEmptyDirs: true }],
    };
    const found = await monitoredPaths(config, () => false);
    assert.equal(found.includes(deepFile), true);
    assert.equal(found.includes(siblingFile), true);

    // 2. Recursive realtime SourceMonitor inspects nested files
    const monitor = new SourceMonitor({
      inspect: (folder, names, rule, rec) => inspectDirectory(folder, names, rule, rec),
      watchDirectory: () => ({ on() {}, close() {}, unref() {} }),
    });
    const polled = await monitor.poll([sourceDir], {}, [], { [sourceDir]: { recursive: true, maxDepth: 0 } });
    monitor.close();
    assert.equal(polled.updates.some(u => u.file === deepFile), true);

    // 3. Removing deepFile and pruning empty parents cleans d/c/b/a/2023/project while keeping sourceDir and keepSiblingDir
    await fs.unlink(deepFile);
    const removedCount = await pruneEmptyParentDirs(deepFile, [sourceDir]);
    assert.equal(removedCount, 6);
    await assert.rejects(fs.lstat(path.join(sourceDir, 'project')), { code: 'ENOENT' });
    assert.ok(await fs.lstat(sourceDir), '来源根目录绝不能被删除');
    assert.ok(await fs.lstat(siblingFile), '非空兄弟目录必须保留');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
