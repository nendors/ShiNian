const {test}=require('node:test');
const assert=require('node:assert/strict');
const policy=require('../../src/main/retry-policy');
test('关闭已停止的重试会保留记录并停止更早同源待办', () => {
  const latest = { id: 'latest', source: 'a', verificationPending: true, retryExhausted: true };
  const older = { id: 'older', source: 'a', verificationPending: true, retryAfter: 1 };
  const other = { id: 'other', source: 'b', verificationPending: true, retryAfter: 1 };
  const resolved = { id: 'resolved', source: 'a', verificationPending: true, resolvedAt: 1 };
  const history = [latest, other, older, resolved];
  assert.deepEqual(policy.deleteExhausted(history, 'older'),{history,status:'state-changed',closedCount:0});
  const closed = policy.deleteExhausted(history, 'latest','2026-12-28T06:00:00.000Z');
  assert.equal(closed.status,'closed');assert.equal(closed.closedCount,2);
  const remaining=closed.history;
  assert.deepEqual(remaining.map(i=>i.id), [latest.id,other.id,older.id,resolved.id]);
  assert.equal(remaining[0].resolvedAt,'2026-12-28T06:00:00.000Z');assert.equal(remaining[2].resolvedAt,remaining[0].resolvedAt);
  assert.equal(remaining[0].retryAfter,null);assert.equal(remaining[2].retryAfter,null);
  assert.equal(remaining[1],other);assert.equal(remaining[3],resolved);
  assert.deepEqual(policy.due(remaining, 2).map(item => item.source), ['b']);
  const later=policy.deleteExhausted([older, latest], 'latest');
  assert.equal(later.closedCount,1);assert.equal(later.history[0],older);
  assert.equal(history[0].resolvedAt,undefined);assert.equal(history[2].resolvedAt,undefined);
  assert.deepEqual(policy.deleteExhausted(remaining,'latest'),{history:remaining,status:'already-handled',closedCount:0});
});
test('stale history closure is harmless after queued retry, missing id or active state change',()=>{
  const active={id:'new',source:'a',verificationPending:true,retryAfter:12};
  const previouslyVisible={id:'stale',source:'a',verificationPending:true,retryExhausted:true,resolvedAt:'done',resolution:'actual retry completed'};
  const successful={id:'success',source:'a',target:'target',undoFingerprint:{sha256:'original'}};
  const history=[active,previouslyVisible,successful];const before=structuredClone(history);
  for(const [id,status] of [['stale','already-handled'],['missing','not-found'],['new','state-changed'],['success','already-handled']]){
    const result=policy.deleteExhausted(history,id);
    assert.equal(result.history,history);assert.equal(result.status,status);assert.equal(result.closedCount,0);
  }
  assert.deepEqual(history,before);assert.deepEqual(policy.due(history,12),[{source:'a',rules:false}]);
  const ambiguous=[active,{...active,retryExhausted:true}];
  assert.deepEqual(policy.deleteExhausted(ambiguous,'new'),{history:ambiguous,status:'state-changed',closedCount:0});
  assert.throws(()=>policy.deleteExhausted(history,{}),/无效/);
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
test('源文件已不存在时停止待办但保留历史记录', async () => {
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
  assert.deepEqual(configStore.config.history.map(h => h.id), ['p1','k1']);
  assert.ok(configStore.config.history[0].resolvedAt);
  assert.equal(policy.due(configStore.config.history, Date.now()+60000).length,0);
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

test('a failed later continuation is retained for manual review, never automatically retried',()=>{
 const retry=require('../../src/main/retry-policy'),item={id:'later',source:'continuation-pending.txt',verificationPending:true,continuationFrom:'first-history'};
 retry.schedule([], [item],false,Date.now());assert.equal(item.retryExhausted,true);assert.equal(item.retryAfter,null);assert.deepEqual(retry.due([item],Date.now()+60000),[]);
});

test('one-click closes every safe pending source and preserves historical and recovery records',()=>{
 const rows=[
  {id:'a-new',source:'a',verificationPending:true,retryAfter:1},
  {id:'b-new',source:'b',verificationPending:true,retryAfter:1},
  {id:'c-old',source:'c',verificationPending:true,retryExhausted:true,retryAttempts:5},
  {id:'a-old',source:'a',verificationPending:true,retryAttempts:1},
  {id:'b-old',source:'b',verificationPending:true,continuationFrom:'first'},
  {id:'d-dupe',source:'d',duplicates:[{hash:'test'}],skipped:'待核实'},
  {id:'done',source:'done',target:'archive',undoFingerprint:{sha256:'unchanged'}},
  {id:'retained',source:'e',verificationPending:true,retainedTarget:'archive-e'}
 ];
 const before=structuredClone(rows);
 const result=policy.closeAllPending(rows,'closed-time');
 assert.equal(result.sourceCount,3);
 assert.equal(result.closedCount,4);
 assert.equal(result.blocked,2);
 assert.deepEqual(result.history.filter(r=>r.resolvedAt==='closed-time').map(r=>r.id),['a-new','c-old','a-old','d-dupe']);
 assert.deepEqual(result.history.map(r=>r.id),rows.map(r=>r.id));
 assert.deepEqual(result.history.filter(r=>['b-new','b-old','done','retained'].includes(r.id)),rows.filter(r=>['b-new','b-old','done','retained'].includes(r.id)));
 assert.deepEqual(policy.due(result.history,10),[]);
 assert.deepEqual(policy.manualPending(result.history),[]);
 assert.deepEqual(rows,before);
 assert.equal(policy.closeAllPending(result.history).closedCount,0);
});

test('a pending recovery on any same-source row prevents auto or manual retry and all closure paths',()=>{
 const {pathKey}=require('../../src/shared/path-key');
 const latest={id:'latest',source:'a',verificationPending:true,retryAfter:1,retryAttempts:1};
 const old={id:'older',source:'a',verificationPending:true,retryExhausted:true,continuationFrom:'partial'};
 const history=[latest,old];
 assert.deepEqual(policy.due(history,10),[]);
 assert.deepEqual(policy.manualPending(history),[]);
 assert.equal(policy.closeMissing(history,new Set([pathKey('a')])).blocked,1);
 assert.equal(policy.closeMissing(history,new Set([pathKey('a')])).closedCount,0);
 assert.equal(policy.deleteExhausted(history,'older').closedCount,0);
 assert.equal(policy.closeRepeated([{...latest,retryAttempts:4},old]).closedCount,0);
});

test('pipeline missing or ignored source cannot close pending same-source recovery rows',async()=>{
 const rows=[{id:'latest',source:'a',verificationPending:true,retryAfter:1},{id:'partial',source:'a',verificationPending:true,pendingRecycle:['retained']},{id:'safe',source:'b',verificationPending:true}];
 const configStore={config:{history:rows},save:async()=>{}};
 await recordResults({configStore,results:[{source:'a',missingSource:true},{source:'b',missingSource:true}],rulesFor:()=>true,currentTask:{id:'t'},broadcast:()=>{}});
 assert.equal(rows[0].resolvedAt,undefined);assert.equal(rows[1].resolvedAt,undefined);assert.ok(rows[2].resolvedAt);
 await recordResults({configStore,results:[{source:'a',ignoredByRule:true}],rulesFor:()=>true,currentTask:{id:'t'},broadcast:()=>{}});
 assert.equal(rows[0].resolvedAt,undefined);assert.equal(rows[1].resolvedAt,undefined);
});

test('a recovery-only row blocks a normal pending row with the same source even without verificationPending',()=>{
 const rows=[{id:'p',source:'a',verificationPending:true,retryAfter:1,retryAttempts:0},{id:'recovery',source:'a',pendingTrash:true}];
 assert.equal(policy.closeAllPending(rows).blocked,1);assert.equal(policy.closeAllPending(rows).closedCount,0);
 assert.deepEqual(policy.due(rows,5),[]);assert.deepEqual(policy.manualPending(rows),[]);
});

test('manual closure takes precedence over an earlier permanent failure but not a later explicit run',()=>{
 const pending={source:'a',verificationPending:true,pendingParentProof:{sourceRevision:'v2:1:2:3:4:5'}};
 const before={source:'a',error:'prior failure',time:'2026-12-28T09:00:00Z'};
 const closed=policy.closeAllPending([before,pending],'2026-12-28T09:01:00Z').history;
 assert.equal(policy.manualStops(closed).size,1);
 assert.equal(policy.manualStops([{source:'a',time:'2026-12-28T09:02:00Z',target:'new'},...closed]).size,0);
});
