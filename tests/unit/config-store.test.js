const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { ConfigStore } = require('../../src/main/config-store');

test('损坏的配置文件会备份并附带恢复提示，更新规则时不会恢复已删来源', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shinian-config-'));
  const file = path.join(dir, 'settings.json');
  try {
    await fs.writeFile(file, '{invalid json', 'utf8');
    const store = new ConfigStore(file);
    const loaded = await store.load();
    assert.ok(loaded.configWarning, '损坏配置应产生用户提示');
    assert.equal(await fs.readFile(file + '.backup', 'utf8'), '{invalid json');

    const updated = store.applyRuleUpdate({
      destination: path.join(dir, 'dest'),
      keywords: [],
      paused: false,
      watches: [path.join(dir, 'legacy-watch')],
      rules: [{
        id: 'r1',
        name: '规则 1',
        enabled: true,
        kind: 'any',
        contains: '',
        extension: '',
        age: 0,
        action: 'move',
        grouping: 'year',
        destination: '',
        sources: [],
      }],
    });
    assert.equal(updated.configWarning, undefined);
    assert.deepEqual(updated.watches, []);
    assert.equal(store.excluded(path.join(dir, 'dest')), true);

    store.config.watchExclusions = {
      [path.join(dir, 'keep-src')]: { names: ['ignore.tmp'], patterns: [] },
      [path.join(dir, 'removed-src')]: { names: ['orphan.tmp'], patterns: [] },
      [path.join(dir, 'empty-src')]: { names: [], patterns: [] },
    };
    const pruned = store.applyRuleUpdate({
      destination: path.join(dir, 'dest'),
      keywords: [],
      paused: false,
      rules: [{
        id: 'r1',
        name: '规则 1',
        enabled: true,
        kind: 'any',
        action: 'move',
        grouping: 'year',
        sources: [path.join(dir, 'keep-src'), path.join(dir, 'empty-src')],
      }],
    });
    assert.deepEqual(Object.keys(pruned.watchExclusions), [path.join(dir, 'keep-src')]);

    // 归档目录位于监控目录内部时，无历史记录也应排除其整棵子树；原地归档不屏蔽监控根目录本身
    const watchDir = path.join(dir, 'workspace');
    const nestedDest = path.join(watchDir, 'archive');
    store.applyRuleUpdate({
      destination: nestedDest,
      keywords: [],
      paused: false,
      rules: [{ id: 'r1', name: '递归整理', enabled: true, recursive: true, sources: [watchDir], destination: '' }],
    });
    assert.equal(store.excluded(path.join(nestedDest, '2025', '发票', 'a.pdf')), true);
    assert.equal(store.excluded(path.join(watchDir, 'sub', 'a.pdf')), false);

    store.config.history = [{ target: path.join(watchDir, 'root-level.txt') }];
    store.applyRuleUpdate({
      destination: watchDir,
      keywords: [],
      paused: false,
      rules: [{ id: 'r1', name: '原地整理', enabled: true, recursive: true, sources: [watchDir], destination: '' }],
    });
    assert.equal(store.excluded(path.join(watchDir, 'inbox.txt')), false);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('规则和偏好部分更新不覆盖其他字段或历史，日期选项保留旧值', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shinian-config-patch-'));
  try {
    const store = new ConfigStore(path.join(dir, 'settings.json'));
    await store.load();
    const source = path.join(dir, 'source');
    const dest = path.join(dir, 'dest');
    store.applyRuleUpdate({destination: dest, paused: false, datePolicy:{enabled:true,includeFolders:false,fixModified:false,exif:false}, rules:[{id:'r',name:'测试',enabled:true,sources:[source],destination:dest,keywords:[]}]});
    store.config.history = [{ id:'test', target:path.join(dest,'a.txt') }];
    const savedRules = structuredClone(store.config.rules);
    store.applyRuleUpdate({paused:true});
    assert.deepEqual(store.config.rules,savedRules);
    assert.equal(store.config.destination,dest);
    assert.equal(store.config.history[0].id,'test');
    store.applyRuleUpdate({datePolicy:{fixModified:true}});
    assert.equal(store.config.datePolicy.exif,false);
    assert.equal(store.config.datePolicy.includeFolders,false);
    assert.equal(store.config.datePolicy.fixModified,true);
    store.applyRuleUpdate({destination:path.join(dir,'new')});
    assert.deepEqual(store.config.rules,savedRules);
    assert.equal(store.config.paused,true);
    await store.save();
    const stored = JSON.parse(await fs.readFile(store.configFile,'utf8'));
    assert.deepEqual(stored.rules,savedRules);
    assert.equal(stored.history[0].id,'test');
    assert.throws(()=>store.applyRuleUpdate({ destination: 333 }),/无效/);
    assert.equal(store.config.destination,path.join(dir,'new'));
  } finally {
    await fs.rm(dir,{recursive:true,force:true});
  }
});

test('点号起始目录名称不是父目录跳转，祖先规则边界按路径分隔符判断', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shinian-path-boundary-'));
  try {
    const store = new ConfigStore(path.join(dir, 'settings.json'));
    await store.load();
    const source = path.join(dir, 'archive','..draft');
    const dest = path.join(dir, 'archive');
    store.applyRuleUpdate({destination:dest,rules:[{id:'r',name:'点号路径',enabled:true,sources:[source],destination:dest}]});
    assert.equal(store.excluded(path.join(source,'new.txt')),false);
  } finally { await fs.rm(dir,{recursive:true,force:true}); }
});

test('合法JSON但结构损坏的配置也保留原始文件，不覆盖已有备份', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shinian-structure-'));
  const file = path.join(dir, 'settings.json');
  try {
    await fs.writeFile(file+'.backup','old backup');
    const broken = JSON.stringify({rules: [null], history: null});
    await fs.writeFile(file,broken);
    const store = new ConfigStore(file);
    const loaded = await store.load();
    assert.match(loaded.configWarning,/配置文件读取失败/);
    assert.equal(await fs.readFile(file,'utf8'),broken);
    assert.equal(await fs.readFile(file+'.backup','utf8'),'old backup');
    const newBackup=(await fs.readdir(dir)).find(n=>n.startsWith('settings.json.backup-'));
    assert.ok(newBackup);
    assert.equal(await fs.readFile(path.join(dir,newBackup),'utf8'),broken);
    assert.deepEqual(loaded.history,[]);
  } finally { await fs.rm(dir,{recursive:true,force:true}); }
});
