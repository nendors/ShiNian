const {test}=require('node:test');
const assert=require('node:assert/strict');
const {stamp,group,pending}=require('../../src/shared/task-history');
test('热力图按本地日期及任务去重，日期筛选与搜索共同生效',()=>{
 const {activity,dayKey}=require('../../src/shared/task-history'),time=new Date(2026,10,17,12).getTime();
 const history=stamp([{source:'a.txt',time:new Date(time).toISOString()},{source:'b.txt',time:new Date(time).toISOString()}],{id:'one',label:'整理',startedAt:time});
 const empty=stamp([],{id:'two',label:'整理',startedAt:time});history.push(...empty);
 assert.equal(activity(history).get('2026-11-17'),2);assert.equal(dayKey(time),'2026-11-17');assert.equal(group(history,'all','a.txt','2026-11-17')[0].visible.length,1);assert.equal(group(history,'all','','2026-11-18').length,0);assert.equal(group(history,'all','','2026-11-17').length,2);
});
test('搜索原路径、归档路径和替换路径，与筛选相交并保留撤销标识',()=>{
 const history=stamp([{id:'a',source:'C:/来源/合同.docx',target:'D:/Archive/2020/合同.docx',undoFingerprint:'proof'},{id:'b',source:'b.txt',target:'D:/Archive/2021/b.txt',undoneAt:'done'},{id:'c',source:'old.txt',replacement:'D:/new/发票.pdf',replacedAt:'done'}],{id:'task',label:'整理',startedAt:Date.now()});
 assert.equal(group(history,'all','archive/2020')[0].visible[0].id,'a');assert.equal(group(history,'all','合同')[0].visible[0].undoFingerprint,'proof');assert.equal(group(history,'undone','合同').length,0);assert.equal(group(history,'all','发票')[0].visible[0].id,'c');assert.equal(group(history,'all','missing').length,0);assert.equal(group(history,'all','   ')[0].visible.length,3);
});
test('批量待办只取未解决来源，去重并保留最近一次的规则模式',()=>{
 const history=[{source:'A',verificationPending:true,rules:false},{source:'a',verificationPending:true,rules:true},{source:'b',duplicates:[{}],skipped:'duplicate'},{source:'c',verificationPending:true,resolvedAt:'done'},{source:'d',error:'failed'},{source:'e',verificationPending:true}];
 assert.deepEqual(pending(history,source=>source.toLowerCase()),[{source:'A',rules:false},{source:'b',rules:true},{source:'e',rules:false}]);
 assert.deepEqual(pending([]),[]);
});
test('历史按任务汇总，已核实项目退出待办，截断仍保留任务原始数量',()=>{
 const items=stamp([{source:'a',target:'b'},{source:'c',verificationPending:true,skipped:'retry'}],{id:'task1',label:'整理文件',startedAt:Date.now()});
 assert.equal(group(items).length,1);assert.equal(group(items,'todo')[0].visible.length,1);
 items[1].resolvedAt=new Date().toISOString();assert.equal(group(items,'todo').length,0);
 assert.equal(group(items.slice(0,1))[0].savedSummary.total,2);
 assert.equal(group([{source:'old1'},{source:'old2'}]).length,1);
 assert.equal(group(stamp([],{id:'empty',label:'整理文件',startedAt:Date.now()}))[0].summary.total,0);
});

test('archive date renders correct label and conditional native capability without literal expressions',()=>{
 const {archiveDateDescription}=require('../../src/shared/task-history');
 const date='2026-12-14T00:00:00.000Z',fmt=()=> '2026/12/14';
 const cases={filename:'名称年份优先',exif:'使用照片拍摄日期',modified:'使用较早的修改日期',created:'使用创建日期',unknown:'历史日期记录'};
 for(const [dateSource,label] of Object.entries(cases))assert.equal(archiveDateDescription({date,dateSource},fmt),`归档日期：2026/12/14 · ${label}`);
 assert.equal(archiveDateDescription({date,dateSource:'created',dateNormalization:{creationUnsupported:0}},fmt),'归档日期：2026/12/14 · 使用创建日期');
 assert.equal(archiveDateDescription({date,dateSource:'filename',dateNormalization:{creationUnsupported:2}},fmt),'归档日期：2026/12/14 · 名称年份优先 · 系统不支持写创建日期，已按文件名年份归档');
});

test('pending overview separates waiting automatic jobs from genuinely manual and recovery-only jobs',()=>{
 const h=require('../../src/shared/task-history');
 const rows=[
  {source:'C:/Inbox/A.txt',verificationPending:true,retryAfter:5},
  {source:'C:/Inbox/B.txt',verificationPending:true,retryAfter:5},
  {source:'c:\\inbox\\b.txt',pendingTrash:true},
  {source:'C:/Inbox/C.txt',verificationPending:true,retryExhausted:true,retryAttempts:5},
  {source:'C:/Inbox/D.txt',pendingRecycle:['retained']},
  {source:'C:/Inbox/E.txt',target:'archive',copyRecovery:{id:'complete'}}
 ];
 const status=h.pendingOverview(rows);
 assert.deepEqual([status.total,status.automatic,status.manual,status.recovery,status.closable,status.retryable],[4,1,1,2,2,1]);
 assert.equal(h.pendingOverview(rows,{autoRetry:false}).automatic,0);
 assert.equal(h.pendingOverview(rows,{paused:true}).automatic,1);
 assert.equal(h.matches(rows[3],'todo'),true);assert.equal(h.matches(rows[4],'todo'),true);
 assert.equal(h.matches(rows[5],'todo'),false);
});

test('one current source card preserves latest evidence and prioritizes older unresolved recovery over ordinary retry',()=>{
 const h=require('../../src/shared/task-history');
 const rows=[
  {id:'new',source:'C:/Inbox/A.txt',verificationPending:true,retryAfter:1,retryAttempts:1},
  {id:'older',source:'c:\\inbox\\a.txt',verificationPending:true,retryExhausted:true,retryAttempts:5},
  {id:'recovery',source:'C:/Inbox/A.txt',pendingRecycle:['original']},
  {id:'manual',source:'C:/Inbox/B.txt',verificationPending:true,retryExhausted:true,retryAttempts:5},
  {id:'dup',source:'C:/Inbox/C.txt',duplicates:[{}],skipped:'重复'},
  {id:'waiting',source:'C:/Inbox/D.txt',verificationPending:true,retryAfter:1},
  {id:'resolved',source:'C:/Inbox/E.txt',verificationPending:true,resolvedAt:'closed'}
 ];
 const before=structuredClone(rows),s=h.pendingOverview(rows);
 assert.equal(s.sources.length,4);
 const [r,m,d,w]=s.sources;
 assert.equal(r.phase,'recovery');assert.equal(r.latest.id,'new');assert.equal(r.representative.id,'recovery');assert.equal(r.recordCount,3);assert.equal(r.recoveryCount,1);
 assert.equal(r.retryable,false);assert.equal(r.batchRetryable,false);assert.equal(r.canClose,false);assert.equal(r.duplicateReview,false);
 assert.equal(m.phase,'manual');assert.equal(m.canClose,true);assert.equal(m.retryable,true);assert.equal(m.batchRetryable,false);
 assert.equal(d.duplicateReview,true);assert.equal(d.retryable,false);
 assert.equal(w.phase,'automatic');assert.equal(w.batchRetryable,true);
 assert.equal(h.pendingOverview(rows,{autoRetry:false}).sources[3].phase,'manual');
 assert.deepEqual(rows,before);assert.equal(h.group(rows,'all')[0].visible.length,7);
});
