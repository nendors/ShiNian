const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { plan, execute } = require('../../src/main/organizer');
test('大量拖入路径按祖先集合去重，保留同前缀的独立项目',()=>{
 const {rootSources}=require('../../src/main/organizer'),base=path.resolve('fixture');assert.deepEqual(rootSources([path.join(base,'a'),path.join(base,'a','child'),path.join(base,'ab'),path.join(base,'a')]),[path.join(base,'a'),path.join(base,'ab')]);
});
test('私有来源隔离响应超时但实际已完成时，复核后记为完成并保留可撤销副本',async t=>{
 const root=await fixture(t),source=path.join(root,'source.txt');await fs.writeFile(source,'safe');const item=await plan(source,{destination:path.join(root,'out'),rules:[]},false),quarantine=require('../../src/main/private-quarantine'),move=quarantine.moveExclusive;
 let calls=0;
 if(['linux','darwin'].includes(process.platform)){
  const handoff=require('../../src/main/custody-handoff'),bound=handoff.moveBound;
  t.mock.method(handoff,'moveBound',async args=>{calls++;await bound(args);if(args.source===source)throw Object.assign(new Error('late response'),{code:'FILE_TIMEOUT'});});
 }else t.mock.method(quarantine,'moveExclusive',async(from,to)=>{calls++;await move(from,to);if(from===source)throw Object.assign(new Error('late response'),{code:'FILE_TIMEOUT'});});
 item.allowFastMove=true;const result=await execute(item);assert.ok(result.cleanupWarning);assert.ok(result.undoFingerprint);assert.equal(await fs.readFile(result.target,'utf8'),'safe');await assert.rejects(fs.lstat(source),{code:'ENOENT'});assert.equal(calls,1);
 if(['linux','darwin'].includes(process.platform)){
  const retained=result.copyRecovery.quarantined;assert.equal(await fs.readFile(retained,'utf8'),'safe');assert.notEqual((await fs.stat(retained)).ino,(await fs.stat(result.target)).ino);
 }
});

test('移动打开的文件时，来源隔离被拒绝则保留已核实副本与原文件，不盲目回滚或重试',async t=>{
  const root=await fixture(t),source=path.join(root,'open.txt');await fs.writeFile(source,'original');
  const config={destination:path.join(root,'archive'),rules:[]},item=await plan(source,config,false);
  const quarantine=require('../../src/main/private-quarantine');
  let calls=0,recoveryRoot;
  const locked=async()=>{calls++;throw Object.assign(new Error('locked'),{code:'EBUSY'});};
  if(['linux','darwin'].includes(process.platform))t.mock.method(require('../../src/main/custody-handoff'),'moveBound',locked);
  else t.mock.method(quarantine,'moveExclusive',locked);
  await assert.rejects(execute({...item,allowFastMove:true}),error=>{recoveryRoot=error.retainedTarget;return error.code==='SOURCE_CLEANUP_FAILED'&&!!recoveryRoot;});
  assert.equal(calls,1);
  assert.equal(await fs.readFile(source,'utf8'),'original');
  if(['linux','darwin'].includes(process.platform)){
   await assert.rejects(fs.lstat(item.target),{code:'ENOENT'});
   const retained=path.join(recoveryRoot,'original');assert.equal(await fs.readFile(retained,'utf8'),'original');assert.notEqual((await fs.stat(retained)).ino,(await fs.stat(source)).ino);
   const records=(await require('../../src/main/recovery-registry').listRecoveryTransactions()).transactions;assert.ok(records.some(r=>r.phase==='recovery-required'&&r.locations.quarantined.status==='present'));
  }else assert.equal(await fs.readFile(item.target,'utf8'),'original');
});

test('同一来源修改后再次整理会更新原归档路径，并回收上一份', async t => {
  const { processPathsNow } = require('../../src/main/pipeline');
  const { DateNormalizer } = require('../../src/main/dates-service');
  const { DuplicateIndex } = require('../../src/main/duplicate-index-service');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'shinian-revision-'));
  require('../../src/main/recovery-registry').configureRecoveryRegistry(path.join(root,'.user-data','recovery-registry'));
  const source = path.join(root, '2026年A.txt');
  const config = { destination: path.join(root, 'archive'), rules: [], watches: [], history: [] };
  const dateNormalizer = new DateNormalizer(() => {});
  const duplicateIndex = new DuplicateIndex(path.join(root, 'index.sqlite'));
  t.after(async () => {
    await dateNormalizer.close();
    await duplicateIndex.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const recycled = path.join(root, 'recycled.txt');
  const organize = () => processPathsNow({
    paths: [source], rules: false, configStore: { config, save: async () => {} },
    dateNormalizer, duplicateIndex, reportProgress: () => {},
    trash: file => fs.rename(file, recycled),
    currentTask: { id: 'revision', label: '整理' }, broadcast: () => {},
  });
  await fs.writeFile(source, 'first revision');
  const [first] = await organize();
  await fs.writeFile(source, 'second revision');
  const [second] = await organize();
  assert.equal(second.target, first.target,JSON.stringify({firstError:first.error,secondError:second.error,warning:second.replacementWarnings}));
  const reverseRecovery=second.postMoveRecoveries?.[0]?.copyRecovery;
  if(['linux','darwin','win32'].includes(process.platform)){
    assert.ok(reverseRecovery?.id);assert.equal(reverseRecovery.custodyVersion,2);
    assert.deepEqual((await fs.readdir(path.dirname(first.target))).sort(),[path.basename(first.target),path.basename(reverseRecovery.root)].sort());
    assert.equal(await fs.readFile(reverseRecovery.quarantined,'utf8'),'second revision');
    assert.notEqual((await fs.stat(reverseRecovery.quarantined)).ino,(await fs.stat(second.target)).ino);
    const registry=require('../../src/main/recovery-registry');assert.equal((await registry.inspectRecoveryTransaction(reverseRecovery.id)).phase,'custody-retained');
  }else assert.deepEqual(await fs.readdir(path.dirname(first.target)), [path.basename(first.target)]);
  assert.equal(await fs.readFile(first.target, 'utf8'), 'second revision');
  assert.equal(await fs.readFile(recycled, 'utf8'), 'first revision');
  assert.ok(first.replacedAt);

  await fs.writeFile(first.target, 'independently edited archive');
  await fs.writeFile(source, 'third revision');
  const [third] = await organize();
  assert.notEqual(third.target, first.target);
  assert.equal(await fs.readFile(third.target, 'utf8'), 'third revision');
  assert.equal(await fs.readFile(first.target, 'utf8'), 'independently edited archive');
  assert.equal(third.replacementWarnings.length, 1);
});
test('创建日期晚于修改日期时按修改日期归档，年和年月及文件夹一致',async t=>{
  const root=await fixture(t),source=path.join(root,'copied.txt');await fs.writeFile(source,'old content');await fs.utimes(source,new Date(),new Date('2018-04-15T12:00:00Z'));
  if(process.platform==='darwin'){require('node:child_process').execFileSync('/usr/bin/xcrun',['SetFile','-d','12/25/2025 12:00:00',source]);const real=await fs.stat(source);assert.ok(real.birthtimeMs>real.mtimeMs,'actual macOS birthtime fixture must differ');}
  const config={destination:path.join(root,'archive'),rules:[]};const year=await plan(source,config,false);assert.equal(path.basename(path.dirname(year.target)),'2018');assert.equal(year.dateSource,'modified');
  config.rules=[{enabled:true,kind:'any',grouping:'month'}];assert.equal(path.basename(path.dirname((await plan(source,config)).target)),'2018-04');
  const folder=path.join(root,'folder');await fs.mkdir(folder);await fs.utimes(folder,new Date(),new Date('2019-06-15T12:00:00Z'));assert.equal(path.basename(path.dirname((await plan(folder,config,false)).target)),'2019');
  const earlier=await plan(source,config,false,null,Date.parse('2016-03-15T12:00:00Z'));assert.equal(earlier.dateSource,'created');assert.equal(path.basename(path.dirname(earlier.target)),'2016');
});
test('复制完成后来源变化时撤回新目标，保留源文件而不删除',async t=>{
  const root=await fixture(t),source=path.join(root,'source.txt');await fs.writeFile(source,'before');const item=await plan(source,{destination:path.join(root,'out'),rules:[]},false);
  await assert.rejects(execute(item,async()=>{await fs.writeFile(source,'latest');const error=new Error('changed');error.code='FILE_CHANGED';throw error;}),{code:'FILE_CHANGED'});
  assert.equal(await fs.readFile(source,'utf8'),'latest');await assert.rejects(fs.lstat(item.target),{code:'ENOENT'});
});
test('同义词统一进入分类目录，兼容旧关键词并保留优先顺序',async t=>{
  const root=await fixture(t),source=path.join(root,'INVOICE-协议.txt');await fs.writeFile(source,'data');
  const config={destination:path.join(root,'archive'),keywords:['发票=票据|invoice','合同=协议|contract'],rules:[]};
  assert.equal((await plan(source,config,false)).keyword,'发票');
  config.keywords.reverse();assert.equal((await plan(source,config,false)).keyword,'合同');
  config.keywords=[{name:'财务',aliases:['invoice','票据']}];const item=await plan(source,config,false);assert.equal(path.basename(path.dirname(item.target)),'财务');
  const {validateKeywords}=require('../../src/main/organizer');assert.deepEqual(validateKeywords(['合同','合同=协议|CONTRACT','合同=协议']),[{name:'合同',aliases:['协议','CONTRACT']}]);assert.throws(()=>validateKeywords(['../目录=invoice']));assert.throws(()=>validateKeywords(['=invoice']));
});
test('关键词在年份内分类：按顺序优先、不区分大小写，未命中回退年份', async t=>{
  const root=await fixture(t),source=path.join(root,'合同-Invoice.txt');await fs.writeFile(source,'data');
  const config={destination:path.join(root,'archive'),keywords:['invoice','合同'],rules:[]};
  const first=await plan(source,config,false);assert.equal(first.keyword,'invoice');assert.equal(path.basename(path.dirname(first.target)),'invoice');assert.equal(path.dirname(path.dirname(path.dirname(first.target))),config.destination);
  config.keywords=['合同','invoice'];assert.equal((await plan(source,config,false)).keyword,'合同');
  config.keywords=['照片'];const unmatched=await plan(source,config,false);assert.equal(unmatched.keyword,null);assert.match(path.basename(path.dirname(unmatched.target)),/^\d{4}$/);
});
test('关键词文件夹整体归档，非法路径被拒绝，非年份规则不套用关键词',async t=>{
  const root=await fixture(t),source=path.join(root,'合同资料');await fs.mkdir(source);await fs.writeFile(path.join(source,'合同.txt'),'contract');
  const config={destination:path.join(root,'archive'),keywords:['合同'],rules:[]};const item=await plan(source,config,false);await execute(item);assert.equal(await fs.readFile(path.join(item.target,'合同.txt'),'utf8'),'contract');
  const {validateKeywords}=require('../../src/main/organizer');for(const key of ['../逃逸','CON','a/b','a\\b','a.'])assert.throws(()=>validateKeywords([key]));assert.deepEqual(validateKeywords([' 合同 ','合同','']),['合同']);
  const file=path.join(root,'合同.pdf');await fs.writeFile(file,'pdf');config.rules=[{enabled:true,kind:'any',grouping:'extension'}];assert.equal((await plan(file,config)).keyword,null);
});
async function fixture(t) { const root = await fs.mkdtemp(path.join(os.tmpdir(), 'shinian-')); t.after(()=>fs.rm(root,{recursive:true,force:true})); require('../../src/main/recovery-registry').configureRecoveryRegistry(path.join(root,'.user-data','recovery-registry')); return root; }
test('按创建年份移动、预览无副作用，同名保留', async t=>{
  const root=await fixture(t), source=path.join(root,'note.txt'); await fs.writeFile(source,'original');
  const config={destination:path.join(root,'archive'),rules:[]};
  const item=await plan(source,config,false); const year=(await fs.stat(source)).birthtime.getFullYear();
  assert.equal(path.dirname(item.target),path.join(config.destination,String(year))); assert.equal(await fs.readFile(source,'utf8'),'original');
  await fs.mkdir(path.dirname(item.target),{recursive:true}); await fs.writeFile(item.target,'existing');
  const next=await plan(source,config,false); assert.match(next.target,/note \d{4}-\d{2}-\d{2}\.txt$/); await execute(next);
  assert.equal(await fs.readFile(item.target,'utf8'),'existing'); assert.equal(await fs.readFile(next.target,'utf8'),'original'); await assert.rejects(fs.stat(source));
});
test('文件夹整体复制保留源与内部结构，阻止自嵌套', async t=>{
  const root=await fixture(t), source=path.join(root,'project'); await fs.mkdir(path.join(source,'nested'),{recursive:true}); await fs.writeFile(path.join(source,'nested','a.txt'),'hello');
  await assert.rejects(plan(source,{destination:source,rules:[]},false),/内部/);
  const config={destination:path.join(root,'archive'),rules:[{enabled:true,name:'copy',kind:'folder',action:'copy',grouping:'year'}]};
  const item=await plan(source,config); await execute(item); assert.equal(await fs.readFile(path.join(item.target,'nested','a.txt'),'utf8'),'hello'); assert.equal(await fs.readFile(path.join(source,'nested','a.txt'),'utf8'),'hello');
});
test('规则第一条匹配、扩展名不区分大小写、跳过下载文件', async t=>{
  const root=await fixture(t), source=path.join(root,'Invoice.PDF'); await fs.writeFile(source,'pdf');
  const config={rules:[{enabled:true,name:'wrong',kind:'folder'}, {enabled:true,name:'pdf',kind:'file',extension:'pdf,docx',contains:'invoice',grouping:'extension',action:'copy'}]};
  const item=await plan(source,config); assert.equal(item.rule,'pdf'); assert.equal(path.basename(path.dirname(item.target)),'pdf');
  await fs.writeFile(path.join(root,'a.part'),'partial'); assert.equal((await plan(path.join(root,'a.part'),config)).skipped,'临时文件');
});
test('扫描和直接整理在读取日期前跳过临时文件', async t => {
  const { monitoredPaths, processPathsNow } = require('../../src/main/pipeline');
  const { inspectDirectory } = require('../../src/main/filesystem-worker');
  const root = await fixture(t);
  const temporary = ['~$report.docx', 'save.TEMP', 'download.crdownload', 'transfer.filepart', 'editor.swp'];
  const regular = path.join(root, 'report.docx');
  const paths = temporary.map(name => path.join(root, name));
  await Promise.all([...paths, regular].map(file => fs.writeFile(file, 'data')));
  const config = { watches: [root], rules: [{ enabled: true, sources: [root] }], history: [] };
  assert.deepEqual(await monitoredPaths(config), [regular]);
  assert.deepEqual((await inspectDirectory(root, null)).items.map(item => item.file), [regular]);
  assert.deepEqual((await inspectDirectory(root, temporary)).items, []);
  const results = await processPathsNow({ paths, preview: true, configStore: { config } });
  assert.deepEqual(results.map(({ source, skipped }) => [source, skipped]), paths.map(source => [source, '临时文件']));
});
test('执行时目标已存在则拒绝覆盖', async t=>{
  const root=await fixture(t),source=path.join(root,'a.txt'); await fs.writeFile(source,'source'); const item=await plan(source,{rules:[]},false);
  await fs.mkdir(path.dirname(item.target),{recursive:true}); await fs.writeFile(item.target,'keep'); await assert.rejects(execute(item),{code:'EEXIST'}); assert.equal(await fs.readFile(item.target,'utf8'),'keep'); assert.equal(await fs.readFile(source,'utf8'),'source');
});
test('递归规则原地归档落到监控根目录；实时递归扫描跳过归档子树与年份目录；排除规则覆盖深层子文件', async t => {
  const { processPathsNow } = require('../../src/main/pipeline');
  const { inspectDirectory } = require('../../src/main/filesystem-worker');
  const root = await fixture(t);
  const nestedDir = path.join(root, 'sub', 'deep');
  await fs.mkdir(nestedDir, { recursive: true });
  const nestedFile = path.join(nestedDir, '2025年合同.pdf');
  await fs.writeFile(nestedFile, 'contract');

  const config = {
    destination: '',
    keywords: ['合同'],
    watches: [root],
    watchExclusions: { [root]: { names: ['Private'], patterns: [] } },
    rules: [{ id: 'rec', name: '递归原地', enabled: true, recursive: true, kind: 'file', grouping: 'year', sources: [root], destination: '' }],
    history: [],
  };
  const planned = await plan(nestedFile, config, true);
  assert.equal(planned.archiveRoot, root);
  assert.equal(planned.target, path.join(root, '2025', '合同', '2025年合同.pdf'));

  const archiveSubtree = path.join(root, 'Archive');
  const yearSubtree = path.join(root, '2025');
  const privateSub = path.join(root, 'Private', 'nested');
  await fs.mkdir(path.join(archiveSubtree, '2024'), { recursive: true });
  await fs.mkdir(path.join(yearSubtree, '合同'), { recursive: true });
  await fs.mkdir(privateSub, { recursive: true });
  const archivedFile = path.join(archiveSubtree, '2024', 'old.pdf');
  const yearFile = path.join(yearSubtree, '合同', 'done.pdf');
  const privateFile = path.join(privateSub, 'secret.pdf');
  await Promise.all([
    fs.writeFile(archivedFile, 'old'),
    fs.writeFile(yearFile, 'done'),
    fs.writeFile(privateFile, 'secret'),
  ]);

  const fullScan = await inspectDirectory(root, null, config.watchExclusions[root], { recursive: true, maxDepth: 0, excludedDirs: [archiveSubtree] });
  assert.deepEqual(fullScan.items.map(i => i.file), [nestedFile]);

  const incScan = await inspectDirectory(root, [
    path.join('Archive', '2024', 'old.pdf'),
    path.join('2025', '合同', 'done.pdf'),
    path.join('sub', 'deep', '2025年合同.pdf'),
  ], config.watchExclusions[root], { recursive: true, maxDepth: 0, excludedDirs: [archiveSubtree] });
  assert.deepEqual(incScan.items.map(i => i.file), [nestedFile]);

  const results = await processPathsNow({ paths: [privateFile], preview: true, rules: true, configStore: { config } });
  assert.equal(results.length, 1);
  assert.equal(results[0].skipped, '已匹配监控排除规则');
});
test('归档目录自动纠偏：仅筛选位置错误的文件，移动至正确目录、清理空目录且不重复套用重命名模板', async t => {
  const { processPathsNow, filterMisplacedArchiveFiles } = require('../../src/main/pipeline');
  const { inspectDirectory } = require('../../src/main/filesystem-worker');
  const { DateNormalizer } = require('../../src/main/dates');
  const { DuplicateIndex } = require('../../src/main/duplicate-index');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'shinian-archive-'));
  require('../../src/main/recovery-registry').configureRecoveryRegistry(path.join(root,'.user-data','recovery-registry'));
  const archive = path.join(root, 'archive');
  const correctDir = path.join(archive, '2025', '发票');
  const wrongDir = path.join(archive, '2024', '旧分类');
  await fs.mkdir(correctDir, { recursive: true });
  await fs.mkdir(wrongDir, { recursive: true });

  const correctFile = path.join(correctDir, '2025年发票.pdf');
  const misplacedFile = path.join(wrongDir, '2025年合同.pdf');
  await fs.writeFile(correctFile, 'ok');
  await fs.writeFile(misplacedFile, 'contract');

  const scanned = await inspectDirectory(archive, null, {}, { recursive: true, maxDepth: 0, includeYearDirs: true });
  assert.equal(scanned.items.length, 2);

  const config = {
    destination: archive,
    keywords: ['发票', '合同'],
    datePolicy: { enabled: true },
    watches: [],
    rules: [{
      id: 'r1',
      name: '按日期归档',
      enabled: true,
      kind: 'file',
      action: 'copy',
      grouping: 'year',
      renameTemplate: '{year}_{name}{ext}',
      destination: archive,
      sources: [path.join(root, 'inbox')],
    }],
    history: [],
  };

  const misplaced = await filterMisplacedArchiveFiles([correctFile, misplacedFile], config);
  assert.deepEqual(misplaced, [misplacedFile]);

  const dateNormalizer = new DateNormalizer(() => {}, async entries => entries.map(e => ({ path: e.path, ok: true })));
  const duplicateIndex = new DuplicateIndex(path.join(root, 'dup.sqlite'));
  t.after(async () => {
    dateNormalizer.close();
    duplicateIndex.close();
    await fs.rm(root, { recursive: true, force: true });
  });

  const results = await processPathsNow({
    paths: misplaced,
    preview: false,
    rules: 'archive',
    configStore: { config, save: async () => {} },
    dateNormalizer,
    duplicateIndex,
    reportProgress: () => {},
    trash: async file => fs.rm(file, { force: true }),
    currentTask: { id: 'test-task', label: '归档目录纠偏' },
    broadcast: () => {},
  });
  assert.equal(results.length, 1);
  assert.equal(results[0].action, 'move');
  assert.equal(results[0].target, path.join(archive, '2025', '合同', '2025年合同.pdf'));
  assert.equal(await fs.readFile(results[0].target, 'utf8'), 'contract');
  await assert.rejects(fs.lstat(misplacedFile), { code: 'ENOENT' });
  if(['linux','darwin','win32'].includes(process.platform)){
    const retained=results[0].copyRecovery;assert.ok(retained?.id);assert.equal(retained.custodyVersion,2);
    assert.equal(path.dirname(retained.root),wrongDir);
    assert.deepEqual(await fs.readdir(wrongDir),[path.basename(retained.root)]);
    assert.equal(await fs.readFile(retained.quarantined,'utf8'),'contract');
    assert.notEqual((await fs.stat(retained.quarantined)).ino,(await fs.stat(results[0].target)).ino);
    const registry=require('../../src/main/recovery-registry');assert.equal((await registry.inspectRecoveryTransaction(retained.id)).phase,'custody-retained');
  }else await assert.rejects(fs.lstat(wrongDir), { code: 'ENOENT' });
  assert.deepEqual(await filterMisplacedArchiveFiles([correctFile, results[0].target], config), []);
});
