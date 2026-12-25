const {test}=require('node:test');
const assert=require('node:assert/strict');
const policy=require('../../src/main/retry-policy');
test('删除已停止的重试会清理更早的同源待办，避免重新排队', () => {
  const latest = { id: 'latest', source: 'a', verificationPending: true, retryExhausted: true };
  const older = { id: 'older', source: 'a', verificationPending: true, retryAfter: 1 };
  const other = { id: 'other', source: 'b', verificationPending: true, retryAfter: 1 };
  const resolved = { id: 'resolved', source: 'a', verificationPending: true, resolvedAt: 1 };
  const history = [latest, other, older, resolved];
  assert.throws(() => policy.deleteExhausted(history, 'older'));
  const remaining = policy.deleteExhausted(history, 'latest');
  assert.deepEqual(remaining, [other, resolved]);
  assert.deepEqual(policy.due(remaining, 2).map(item => item.source), ['b']);
  assert.deepEqual(policy.deleteExhausted([older, latest], 'latest'), [older]);
});
test('自动重试按退避时间执行、去重、到达上限停止；手动操作重新计数',()=>{
 const history=[],now=100000;let result={source:'a',verificationPending:true,rules:false};policy.schedule(history,[result],false,now);history.unshift(result);
 assert.equal(policy.due(history,now+29999).length,0);assert.equal(policy.due(history,now+30000).length,1);
 for(let attempt=1;attempt<=5;attempt++){result={source:'a',verificationPending:true,rules:false};policy.schedule(history,[result],true,now);history.unshift(result);assert.equal(result.retryAttempts,attempt);}
 assert.equal(policy.due(history,now+999999).length,0);assert.equal(result.retryExhausted,true);
 result={source:'a',verificationPending:true};policy.schedule(history,[result],false,now);assert.equal(result.retryAttempts,0);assert.equal(result.retryExhausted,false);
 policy.schedule(history,[{source:'a',error:'永久错误'}],true,now);assert.equal(policy.due(history,now+999999).length,0);
 assert.equal(policy.retryable({code:'EBUSY'}),true);assert.equal(policy.retryable({code:'FILE_TIMEOUT'}),true);assert.equal(policy.retryable({code:'SOURCE_CLEANUP_FAILED'}),false);
});

const { recordResults } = require('../../src/main/pipeline');
test('源文件已不存在时自动清理对应的未完成待办记录', async () => {
  const missingSource = 'C:\\non-existent\\missing-file.txt';
  let saved = false;
  let broadcasted = false;
  const configStore = {
    config: {
      history: [
        { id: 'p1', source: missingSource, verificationPending: true, retryAttempts: 2 },
        { id: 'k1', source: 'C:\\exists\\ok.txt', target: 'C:\\archive\\ok.txt' },
      ],
    },
    async save() { saved = true; },
  };
  await recordResults({
    configStore,
    results: [{ source: missingSource, missingSource: true }],
    rulesFor: () => true,
    automaticRetry: true,
    currentTask: { id: 't1', label: '自动重试待办', startedAt: Date.now() },
    broadcast: () => { broadcasted = true; },
  });
  assert.equal(saved, true);
  assert.equal(broadcasted, true);
  assert.deepEqual(configStore.config.history.map(h => h.id), ['k1']);
});

test('初始化仅排队核验待办而不触发待核实重复，且兼容路径大小写差异', () => {
  const now = 500000;
  const dupPending = { id: 'd1', source: 'C:\\Inbox\\dup.pdf', duplicates: [{ hash: 'abc', size: 10, files: [] }], skipped: '重复' };
  const verifyPending = { id: 'v1', source: 'C:\\Inbox\\busy.pdf', verificationPending: true };
  const history = [dupPending, verifyPending];
  policy.initialize(history, now);
  assert.equal(dupPending.retryAfter, undefined);
  assert.equal(verifyPending.retryAfter, now + 30000);
  assert.deepEqual(policy.due(history, now + 30000).map(i => i.source), ['C:\\Inbox\\busy.pdf']);

  if (process.platform === 'win32') {
    const nextAttempt = { source: 'c:\\inbox\\BUSY.pdf', verificationPending: true };
    policy.schedule(history, [nextAttempt], true, now + 30000);
    assert.equal(nextAttempt.retryAttempts, 1);
  }
});
