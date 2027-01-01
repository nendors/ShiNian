import React, { useEffect, useRef, useState } from 'react';
import { useBackend } from '../backend.jsx';
import {HistoryArchivePanel} from './HistoryArchivePanel.jsx';
import {ModalDialog} from './ModalDialog.jsx';

const STATUS = {
  'completed-recorded': '已记录完成',
  'rolled-back-recorded': '已记录回滚',
  'both-preserved': '目标和旧备份均存在',
  'backup-preserved': '旧备份存在',
  'custody-retained': '移动完成，独立保管保留',
  'custody-handed-off': '保管移交已登记',
  'retained-tree-handed-off':'完整保留移交已登记',
  'staging-preserved': '新副本暂存仍存在',
  'manual-review': '需人工核验',
  'rename-candidates': '发现身份候选',
  'rename-conflicts': '重命名位置存在冲突',
  'inspection-partial': '部分核验',
  'invalid-registration': '登记无效',
};
const LOCATION = { recoveryRoot: '恢复暂存目录', sourceRecoveryRoot:'来源隔离目录', quarantined:'隔离保留的原件',custody:'独立原始字节保管',independentBackup:'已保留的独立恢复副本', source: '来源', target: '目标', staged: '新副本暂存', previous: '旧目标备份', original: '原路径', staging: '暂存路径', destination: '计划新路径',rollbackNew:'回滚时隔离的新档' };
const PHASE = { registered: '已登记', completed: '完成', 'rolled-back': '已回滚', unknown: '未知', 'stage-verified': '新副本已核验', 'old-preserved': '旧文件已保留', 'target-installed': '目标已安装', 'source-removed': '来源已清理', 'history-persisted': '历史已持久保存','history-saved':'历史已持久保存','old-target-staged':'旧目标已隔离','source-cleanup-started':'来源隔离开始','source-cleanup-finished':'来源已隔离','recovery-required':'需人工恢复','cleanup-pending':'待安全清理','custody-verified':'独立保管已核验','custody-retained':'移动完成，保管继续保留' };
function labelStatus(value) { return STATUS[value] || value || '未知状态'; }
const cleanupOperations=new Set(['verified-copy','verified-move','retire-copy','rule-trash','native-move']);
function cleanupHint(transaction){
  if(transaction.retainedTreeHandoff)return {eligible:false,reason:'完整保管移交继续保留负载和登记，不按空残留清理。'};
  if(transaction.stageRelocation)return {eligible:false,reason:'存在生成暂存移交记录，保留负载，不按空残留清理。'};
  if(!cleanupOperations.has(transaction.operation)||!transaction.openAvailable)return null;
  const released=transaction.handoff?.capacityStatus==='released'||transaction.multipartHandoff?.capacityStatus==='released';
  if((transaction.custody||transaction.operation==='native-move')&&!released)return {eligible:false,reason:'独立保管必须先完成明确移交与全部回执核验，再清理空残留。'};
  const roles=transaction.operation==='verified-move'?['staged','quarantined',...(transaction.locations?.custody?['custody']:[])]:transaction.operation==='verified-copy'?['staged']:['quarantined',...(transaction.locations?.custody?['custody']:[])];
  const blockers=roles.filter(role=>transaction.locations?.[role]?.status!=='missing');
  if(blockers.length)return {eligible:false,reason:blockers.map(role=>{
    const observed=transaction.locations?.[role];
    return (LOCATION[role]||role)+(observed?.status==='present'?'仍存在，请核验文件内容':'状态暂不可核实')+(observed?.reason?'（'+observed.reason+'）':'');
  }).join('；')+'。不按空残留清理。'};
  if(!transaction.eventsValid||!released&&!(['completed','rolled-back'].includes(transaction.phase)||transaction.phase==='cleanup-pending'&&transaction.events?.some(e=>e.phase==='history-saved')))return {eligible:false,reason:'事务尚未达到可清理阶段；保留登记及所有文件。'};
  return {eligible:true};
}
function retainedPayloadNotice(value){if(value?.sharedLink===true)return '共享硬链接保留：这是同一文件对象，不是独立备份；其他名称写入也可能改变此负载。';if(value?.payloadKind==='directory')return '保留目录原件，不额外创建独立备份。';if(value?.payloadKind==='file')return '保留文件原件，不额外创建独立备份。';return ''; }
function cleanupError(e){return String(e?.message||e).replace(/^Error invoking remote method '[^']+': (?:Error: )?/,'');}


function Location({ name, value }) {
  if (!value) return null;
  const state = { present: '存在', missing: '不存在', blocked: '不安全，未读取', unavailable: '暂不可读' }[value.status] || value.status || '未知';
  const comparison = { 'identity-and-metadata-same': '身份与元数据吻合', 'identity-changed': '身份变化','identity-different':'身份不同', 'metadata-changed': '元数据变化','identity-same-metadata-changed':'身份相同、元数据变化', unverified: '没有原身份可比较' }[value.comparison];
  return <div className="recovery-location">
    <strong>{LOCATION[name] || name} · {state}</strong>
    <p className="path">{value.file}</p>
    {comparison && <small>{comparison}；不代表内容已验证</small>}
    {value.reason && <p role="status">{value.reason}</p>}
  </div>;
}

export function RecoveryTab({ hidden }) {
  const backend = useBackend();
  const [result, setResult] = useState(null);
  const [selected, setSelected] = useState(null);
  const [detailOpen,setDetailOpen]=useState(false);
  const detailTrigger=useRef(null);
  const [copyPlan,setCopyPlan] = useState(null);
  const [stagePlan,setStagePlan]=useState(null);
  const [custodyPlan,setCustodyPlan]=useState(null),[custodyNotice,setCustodyNotice]=useState('');
  const [copyResult,setCopyResult] = useState(null);
  const [includeCompleted, setIncludeCompleted] = useState(false),[includeDismissed,setIncludeDismissed]=useState(false);
  const [query, setQuery] = useState('');
  const [cursorStack, setCursorStack] = useState([null]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(''),[cleanupNotice,setCleanupNotice]=useState('');
  const [workflows,setWorkflows]=useState(null),[workflowDone,setWorkflowDone]=useState(false),[workflowError,setWorkflowError]=useState(''),[workflowBusy,setWorkflowBusy]=useState(false);
  const [remoteChecks,setRemoteChecks]=useState({});
  const [attempts,setAttempts]=useState(null),[attemptDone,setAttemptDone]=useState(false),[attemptBusy,setAttemptBusy]=useState(false),[attemptError,setAttemptError]=useState('');
  const [renames,setRenames]=useState(null),[renameDone,setRenameDone]=useState(false),[renameBusy,setRenameBusy]=useState(false),[renameError,setRenameError]=useState('');
  const requestId = useRef(0);
  async function request(fn, setter) {
    const id = ++requestId.current;
    setBusy(true); setError('');
    try { const value = await fn(); if (id === requestId.current) setter(value); }
    catch (e) { if (id === requestId.current) setError(e.message || String(e)); }
    finally { if (id === requestId.current) setBusy(false); }
  }
  function load(show = includeCompleted, stack = [null],showDismissed=includeDismissed) {
    setDetailOpen(false);setSelected(null);setCopyPlan(null);setStagePlan(null);setCustodyPlan(null);setCustodyNotice('');setCopyResult(null);setCursorStack(stack);
    return request(() => backend.recoveryList({ limit: 25, includeCompleted: show, includeDismissed:showDismissed, cursor: stack.at(-1) || undefined }), setResult);
  }
  useEffect(() => {
    if (!hidden) load();
    else { requestId.current++; setBusy(false);setDetailOpen(false);setSelected(null);setCopyPlan(null);setStagePlan(null);setCustodyPlan(null);setCustodyNotice('');setCopyResult(null); }
  }, [hidden, backend]);
  const entries = (result?.transactions || []).filter(x => JSON.stringify([x.id, x.operation, x.status, x.journal, x.locations, x.stageRelocation,x.retainedTreeHandoff]).toLowerCase().includes(query.trim().toLowerCase()));
  const inspect = (id, offset = 0) => {
    setDetailOpen(true);setSelected(prev=>prev?.id===id?prev:null);setCopyPlan(null);setStagePlan(null);setCustodyPlan(null);setCustodyNotice('');setCopyResult(null);
    return request(() => backend.recoveryInspect(id, { offset, limit: 20 }), setSelected);
  };
  function closeDetail(){
    if(busy)return;
    setDetailOpen(false);setSelected(null);setCopyPlan(null);setStagePlan(null);setCustodyPlan(null);setCustodyNotice('');setCopyResult(null);setError('');
    requestAnimationFrame(()=>detailTrigger.current?.focus({preventScroll:true}));
  }
  function prepareCopy(id,key) {setStagePlan(null);setCustodyPlan(null);setCustodyNotice('');setCopyPlan(null);setCopyResult(null);return request(() => backend.recoveryPrepare(id,key),setCopyPlan);}
  function confirmCopy() {if(!copyPlan || busy)return;const token=copyPlan.token;setCopyPlan(null);return request(() => backend.recoveryConfirm(token),setCopyResult);}
  async function cleanupEmpty(id){
    setCleanupNotice('');let preview=null;
    await request(async()=>{try{return await backend.recoveryCleanupPreview(id);}catch(e){return {eligible:false,reason:cleanupError(e)};}},r=>{preview=r;});
    if(!preview)return;
    if(!preview.eligible){setCleanupNotice('未清理：'+preview.reason);return;}
    if(!window.confirm('已只读核验 '+preview.folders.length+' 个登记暂存目录及清单：\n'+preview.folders.join('\n')+'\n仅清理空目录和已核验清单，原件、目标文件及恢复历史保留。确认？'))return;
    let cleaned=false;
    await request(async()=>{try{return await backend.recoveryCleanupEmpty(id);}catch(e){return {blocked:true,reason:cleanupError(e)};}},r=>{
      if(r.blocked){setCleanupNotice('未完成清理，保留现存文件：'+r.reason);return;}
      cleaned=true;setCleanupNotice('已清理 '+r.removed.length+' 个空暂存目录。'+(r.unresolved?'原事务结果仍未确认，恢复登记继续保留。':''));
    });
    if(cleaned)await load(includeCompleted,cursorStack);
  }
  async function dismissAbsent(id){
    if(!window.confirm('核验文件及全部恢复暂存均不存在后，移除该失效恢复记录？不删除任何文件，原始事务登记和历史保留。'))return;
    let removed=false;await request(()=>backend.recoveryDismissAbsent(id),r=>{removed=r.dismissed;setCleanupNotice('已移除失效记录，原始历史保留。');});if(removed)await load(includeCompleted,cursorStack);
  }
  const openFolder = id => request(() => backend.recoveryOpen(id), () => {});
  function prepareStageRelocation(id){setStagePlan(null);setCustodyPlan(null);setCustodyNotice('');setCopyPlan(null);setCopyResult(null);return request(()=>backend.recoveryStageRelocationPrepare(id),setStagePlan);}
  async function confirmStageRelocation(){if(!stagePlan||busy)return;const {id,token}=stagePlan;setStagePlan(null);let done=false;await request(()=>backend.recoveryStageRelocationConfirm(token,true),r=>{done=r?.noDelete===true;});if(done)await inspect(id);}
  function prepareCustody(id,action){setStagePlan(null);setCopyPlan(null);setCopyResult(null);setCustodyPlan(null);setCustodyNotice('');return request(()=>backend.recoveryCustodyPrepare(id,action),setCustodyPlan);}
  async function confirmCustody(){
    if(!custodyPlan||busy)return;const plan=custodyPlan;setCustodyPlan(null);let outcome=null;
    const evidence=plan.parts?Object.fromEntries(plan.parts.map(p=>[p.role,p.historicalStatus])):plan.historicalStatus;
    await request(()=>backend.recoveryCustodyConfirm(plan.token,plan.action,true,evidence),r=>{outcome=r;});
    if(outcome){await inspect(plan.id);setCustodyNotice(plan.retainedTree?(outcome.allRootsRetained?'两处完整保留目录与回执均已核验；原件、旧目标及登记仍保留，未释放实际磁盘空间。':'本处完整保留目录已核验，仍需处理另一处；未删除文件或释放磁盘空间。'):outcome.capacityReleased?'已核验保留位置并解除保管额度预约；文件与事务登记仍保留，实际磁盘占用未减少。':'本件已保留，仍需后续单独核验；未释放额度或删除文件。');}
  }
  async function confirmStageReceipt(id){if(!window.confirm('仅再次核验已移交的目录和原始登记，补记回执；不移动、不删除文件，也不释放容量。确认？'))return;let done=false;await request(()=>backend.recoveryStageReceiptConfirm(id,true),r=>{done=r?.noDelete===true;});if(done)await inspect(id);}
  async function confirmExportReceipt(id){if(!window.confirm('仅核验已另存独立目标并补记回执，不再复制、不移动或删除文件，也不释放容量。确认？'))return;let done=false;await request(()=>backend.recoveryExportReceiptConfirm(id,true),r=>{done=r?.receiptRecovered===true;});if(done)await inspect(id);}
  async function loadWorkflows(done=workflowDone,offset=0){
    setWorkflowBusy(true);setWorkflowError('');try{setWorkflows(await backend.workflowRuns({includeCompleted:done,limit:20,offset}));}catch(e){setWorkflowError(e.message);}finally{setWorkflowBusy(false);}
  }
  async function inspectRemote(run,e){
    if(!window.confirm('只读连接此登记原SFTP服务器，核对远端最终文件及暂存文件：'+e.remoteIntent.destination+'。可能读取完整远端副本，最多32MiB；不上传、不删除、不重传、不改变动作链状态。确认？'))return;
    setWorkflowBusy(true);setWorkflowError('');try{const result=await backend.sftpRecoveryInspect(run.id,e.index,true);setRemoteChecks(prev=>({...prev,[run.id+':'+e.index]:result}));}catch(err){setWorkflowError(err.message);}finally{setWorkflowBusy(false);}
  }
  async function retryRemote(run,e){
    if(!window.confirm('确认只重新发送一次这个已核验原文件到原SFTP服务器？\n本机：'+e.input+'\n远端：'+e.remoteIntent.destination+'\n仅在当前最终路径不存在时新建另一个独占暂存，不触碰旧暂存、不覆盖、不删除本机、不重放后续动作。可能产生额外远端暂存，请确认。'))return;
    setWorkflowBusy(true);setWorkflowError('');try{await backend.sftpRecoveryRetry(run.id,e.index,true);await loadWorkflows(workflowDone,workflows?.offset||0);}catch(err){await loadWorkflows(workflowDone,workflows?.offset||0);setWorkflowError(err.message);}finally{setWorkflowBusy(false);}
  }
  async function inspectRetry(run,e){
    if(!window.confirm('只读核验本次独立重发的最终和新暂存路径？不会再次发送。'))return;
    setWorkflowBusy(true);setWorkflowError('');try{const value=await backend.sftpRecoveryRetryInspect(run.id,e.index,true);setRemoteChecks(prev=>({...prev,[run.id+':retry:'+e.index]:value}));}catch(err){setWorkflowError(err.message);}finally{setWorkflowBusy(false);}
  }
  const remoteLabel=v=>({absent:'不存在',verified:'完整字节SHA256一致',partial:'短于预期，未验证内容', 'different-size':'大小不一致','same-size-unverified':'大小相同但内容未核验',unverified:'状态未知'})[v?.status]||'未知';
  async function abandonWorkflow(id){
    if(!window.confirm('停止未执行的后续动作并保留文件、恢复证据？相同文件修订不会重新执行，自动整理将暂停。'))return;
    setWorkflowBusy(true);setWorkflowError('');try{await backend.acknowledgeWorkflowRun(id);await loadWorkflows(workflowDone,workflows?.offset||0);}catch(e){setWorkflowError(e.message);}finally{setWorkflowBusy(false);}
  }
  async function loadRenames(done=renameDone,offset=0){setRenameBusy(true);setRenameError('');try{setRenames(await backend.renameAttempts({includeCompleted:done,limit:20,offset}));}catch(e){setRenameError(e.message);}finally{setRenameBusy(false);}}
  async function loadAttempts(done=attemptDone,offset=0){
    setAttemptBusy(true);setAttemptError('');
    try{setAttempts(await backend.copyAttempts({includeCompleted:done,limit:20,offset}));}catch(e){setAttemptError(e.message);}finally{setAttemptBusy(false);}
  }
  async function abandonAttempt(id){
    if(!window.confirm('确认已检查源件、目标和恢复登记？仅停止此修订自动重试，保留全部文件，自动整理将暂停。'))return;
    setAttemptBusy(true);setAttemptError('');try{await backend.abandonCopyAttempt(id);await loadAttempts(attemptDone,attempts?.offset||0);}catch(e){setAttemptError(e.message);}finally{setAttemptBusy(false);}
  }
  return <section id="recovery"  className={`tab${hidden ? ' hidden' : ''}`}>
    <div className="section-head"><div><h2>事务恢复中心</h2><p>只读取恢复登记和身份；可手动核验清理已登记的空暂存目录，不自动删除或移动文件。</p></div></div>
    <details className="panel recovery-advanced"><summary>高级诊断与历史备份（仅需要时展开）</summary><HistoryArchivePanel/>
    <article className="panel"><div className="row"><div><h3>独立原地改名登记</h3><p>改名尚未核实完成时禁止自动重放或其他规则处理相同文件。原件、目标及暂存由事务恢复中心核查。</p></div><button disabled={renameBusy} onClick={()=>loadRenames()}>查看改名登记</button></div>{renameError&&<p role="alert">{renameError}</p>}{renames&&<><label className="check"><input type="checkbox" checked={renameDone} onChange={e=>{setRenameDone(e.target.checked);loadRenames(e.target.checked,0);}}/>显示已完成</label><p>共 {renames.total} 条</p>{renames.rows.map(r=><article className="rule-card" key={r.id}><strong>{({running:'执行结果未确认',failed:'需人工核验',done:'已完成'})[r.phase]||r.phase}</strong><p className="path">{r.source} → {r.target}</p>{r.detail&&<p>{r.detail}</p>}<small>{r.id} · {new Date(r.updated_at).toLocaleString()}</small></article>)}<div className="preview-pager"><button disabled={renameBusy||!renames.offset} onClick={()=>loadRenames(renameDone,Math.max(0,renames.offset-20))}>上一页</button><span>第 {Math.floor(renames.offset/20)+1} 页</span><button disabled={renameBusy||renames.nextOffset==null} onClick={()=>loadRenames(renameDone,renames.nextOffset)}>下一页</button></div></>}</article>
    <article className="panel">
      <div className="row"><div><h3>普通规则复制登记</h3><p>同一来源身份、内容与规则修订只允许一次自动复制；中断后保留全部文件，不会自动重跑。</p></div><button disabled={attemptBusy} onClick={()=>loadAttempts()}>查看复制登记</button></div>
      {attemptError&&<p role="alert" className="recovery-warning">{attemptError}</p>}
      {attempts&&<><label className="check"><input type="checkbox" checked={attemptDone} disabled={attemptBusy} onChange={e=>{setAttemptDone(e.target.checked);loadAttempts(e.target.checked,0);}}/>同时显示已完成及人工终止</label>
      <p>共 {attempts.total} 条</p>{attempts.rows.map(r=><article className="rule-card" key={r.id}><strong>{({running:'执行结果未确认',failed:'需人工核验',done:'已完成',abandoned:'已人工终止'})[r.phase]||r.phase}</strong><p className="path">{r.source_key} → {r.target}</p><small>{r.id} · {new Date(r.updated_at).toLocaleString()}</small>{r.detail&&<p role="status">{r.detail}</p>}{!['done','abandoned'].includes(r.phase)&&<button disabled={attemptBusy} onClick={()=>abandonAttempt(r.id)}>人工确认停止自动重试</button>}</article>)}
      <div className="preview-pager"><button disabled={attemptBusy||!attempts.offset} onClick={()=>loadAttempts(attemptDone,Math.max(0,attempts.offset-20))}>上一页</button><span>第 {Math.floor(attempts.offset/20)+1} 页</span><button disabled={attemptBusy||attempts.nextOffset==null} onClick={()=>loadAttempts(attemptDone,attempts.nextOffset)}>下一页</button></div></>}
    </article>
    <article className="panel">
      <div className="row"><div><h3>动作链中断与持久状态</h3><p>即使崩溃时普通历史还未保存，也可从本机登记查看已开始的步骤；不会自动重放。</p></div><button type="button" disabled={workflowBusy} onClick={()=>loadWorkflows()}>查看动作链登记</button></div>
      {workflowError&&<p className="recovery-warning" role="alert">{workflowError}</p>}
      {workflows&&<><label className="check"><input type="checkbox" checked={workflowDone} disabled={workflowBusy} onChange={e=>{setWorkflowDone(e.target.checked);loadWorkflows(e.target.checked,0);}}/>同时显示已完成及人工终止</label>
      <p>登记 {workflows.total} 条</p>{workflows.rows.map(r=><article className="rule-card" key={r.id}>
        <strong>{({running:'执行结果未确认',failed:'执行失败','steps-completed':'等待历史确认',done:'已完成',abandoned:'已人工终止'})[r.phase]||r.phase}</strong><p className="path">{r.source_key}</p><small>{r.id} · {new Date(r.updated_at).toLocaleString()}</small>
        {r.evidence.map((e,i)=>{const retry=r.sftpRetries?.find(x=>x.index===e.index),check=remoteChecks[r.id+':'+e.index];return <div key={i}><p className="path">{e.index+1} · {e.type} · {e.status}{e.output?' → '+e.output:e.input?' · '+e.input:''}{e.error?' · '+e.error:''}</p>{e.remoteIntent&&<><p className='path'>远端计划：{e.remoteIntent.destination} · 暂存：{e.remoteIntent.temporary}（未确认不自动重传）</p>{e.type==='sftp'&&!e.remoteEvidence?.remoteVerified&&r.phase!=='done'&&(typeof e.remoteIntent.hostBinding==='string'&&/^[a-f0-9]{64}$/.test(e.remoteIntent.hostBinding)?<button disabled={workflowBusy} onClick={()=>inspectRemote(r,e)}>只读核验远端状态</button>:<small>旧登记缺少原主机身份绑定，请人工核对，不连接远端。</small>)}{remoteChecks[r.id+':'+e.index]&&<p role='status'>最终：{remoteLabel(remoteChecks[r.id+':'+e.index].final)} · 暂存：{remoteLabel(remoteChecks[r.id+':'+e.index].temporary)}。本次只读快照，未改变远端或中断登记。</p>}{e.type==='sftp'&&r.phase==='failed'&&e.status==='failed'&&!retry&&check?.final?.status==='absent'&&<button disabled={workflowBusy} onClick={()=>retryRemote(r,e)}>确认单次重新发送原文件</button>}{retry&&<div className="rule-card"><b>独立人工重发：{({running:'结果未确认，禁止重复',failed:'失败或远端未确认',verified:'新远端完整字节已核验'})[retry.state]}</b><small>原动作链状态不变，不自动执行后续动作。旧暂存保留。</small>{retry.intent&&<><p className="path">本次新暂存：{retry.intent.temporary}</p><button disabled={workflowBusy} onClick={()=>inspectRetry(r,e)}>只读核验本次重发</button></>}{remoteChecks[r.id+':retry:'+e.index]&&<p role="status">最终：{remoteLabel(remoteChecks[r.id+':retry:'+e.index].final)} · 新暂存：{remoteLabel(remoteChecks[r.id+':retry:'+e.index].temporary)}</p>}</div>}</>}{e.waitingUntil&&<small>持久等待期限：{new Date(e.waitingUntil).toLocaleString()}{e.waitCompleted?'（已完成）':''}</small>}{e.stagingPath&&<p className="path">私有暂存登记（可能已清理）：{e.stagingPath}</p>}{e.zipEvidence&&<small>{e.zipEvidence.entries} 项 · 原始 {e.zipEvidence.bytes} 字节 · ZIP {e.zipEvidence.archiveBytes} 字节</small>}</div>})}
        {r.preview?.length>0&&<details><summary>原计划的后续动作</summary>{r.preview.map((s,i)=><p key={i} className="path">{i+2} · {s.type} · {s.input} → {s.target}</p>)}</details>}
        {!['done','abandoned'].includes(r.phase)&&<button type="button" disabled={workflowBusy} onClick={()=>abandonWorkflow(r.id)}>人工确认终止后续动作</button>}
      </article>)}<div className="preview-pager"><button disabled={workflowBusy||!workflows.offset} onClick={()=>loadWorkflows(workflowDone,Math.max(0,workflows.offset-20))}>上一页</button><span>第 {Math.floor(workflows.offset/20)+1} 页</span><button disabled={workflowBusy||workflows.nextOffset==null} onClick={()=>loadWorkflows(workflowDone,workflows.nextOffset)}>下一页</button></div></>}
    </article>
    </details>
    <article className="panel">
      <div className="row recovery-toolbar">
        <label className="check"><input type="checkbox" checked={includeCompleted} onChange={e => { setIncludeCompleted(e.target.checked); load(e.target.checked); }} disabled={busy} /> 显示已完成与回滚记录</label>
        <label className="check"><input type="checkbox" checked={includeDismissed} disabled={busy} onChange={e=>{setIncludeDismissed(e.target.checked);load(includeCompleted,[null],e.target.checked);}}/>显示已移除的记录</label>
        <button type="button" className="primary" disabled={busy} onClick={() => load()}>重新核验</button>
      </div>
      <input aria-label="搜索本页恢复事务" placeholder="本页搜索事务编号、路径或状态" value={query} onChange={e => setQuery(e.target.value)} />
      {busy&&!detailOpen && <p role="status">正在处理恢复中心请求，请稍候。</p>}{cleanupNotice&&<p role="status">{cleanupNotice}</p>}
      {error&&!detailOpen && <p role="alert" className="recovery-warning">{error}</p>}
      {result && <p role="status">登记总数 {result.totalRegistrations ?? result.scanned ?? 0} · 当前显示 {entries.length} 项{result.truncated ? ' · 本页未覆盖全部登记，请继续核验' : ''}。</p>}
      {result && !entries.length && !result.invalid?.length && <p className="empty">当前查询没有恢复事务。旧版本未登记的事务不在本页显示。</p>}
      {result?.invalid?.map(item => <p role="alert" key={item.id} className="recovery-warning">无效登记 {item.id}：{item.reason}。保持文件原状。</p>)}
      {entries.map(t => <article className="rule-card" key={t.id}>
        <div className="row"><strong>{t.operation === 'overwrite' ? '覆盖归档' : t.operation === 'recovery-copy' ? '恢复副本另存' : t.operation === 'sync-archive' ? '同步安全归档' : t.operation === 'rule-trash' ? '规则回收安全隔离' : t.operation === 'retire-copy' ? (t.recycle ? '旧副本待安全回收' : '撤销副本安全隔离') : t.operation === 'verified-copy' ? (t.directory ? '目录安全复制' : '普通安全复制') : t.operation === 'verified-move' ? (t.directory ? '目录安全移动' : t.nativePublication?'跨卷独占原生发布':'普通安全移动') : t.operation === 'native-move' ? '独占原生移动' : '批量重命名'}</strong><span>{t.dismissed?'已移除 · 历史保留':labelStatus(t.status)}</span></div>
        <p>{new Date(t.createdAt).toLocaleString()} · {t.id}</p>
        <p>{t.advice}</p>
        <div className="actions">
          <button disabled={busy} onClick={event=>{detailTrigger.current=event.currentTarget;inspect(t.id);}}>查看核验详情</button>
          {t.openAvailable && <button disabled={busy} onClick={() => openFolder(t.id)}>打开已登记文件夹</button>}{cleanupHint(t)?.eligible&&<button disabled={busy} onClick={()=>cleanupEmpty(t.id)}>核验清理空残留</button>}{t.dismissAvailable&&!t.dismissed&&<button disabled={busy} onClick={()=>dismissAbsent(t.id)}>移除失效记录</button>}
        </div>
        {cleanupHint(t)&&!cleanupHint(t).eligible&&<p role="status">{cleanupHint(t).reason}</p>}
      </article>)}
      {result && <div className="preview-pager"><button disabled={busy || cursorStack.length <= 1} onClick={() => load(includeCompleted,cursorStack.slice(0,-1))}>上一页</button><span>第 {cursorStack.length} 页</span><button disabled={busy || !result.nextCursor} onClick={() => load(includeCompleted,[...cursorStack,result.nextCursor])}>下一页</button></div>}
      <ModalDialog id="recoveryDetailDialog" open={detailOpen&&!hidden} onClose={closeDetail} preventEscape={busy} ariaLabelledBy="recoveryDetailTitle">
        <div className="recovery-dialog-heading"><h2 id="recoveryDetailTitle">核验详情{selected?' · '+labelStatus(selected.status):''}</h2><button type="button" disabled={busy} onClick={closeDetail}>关闭</button></div>
        <div className="recovery-detail-body">
        {busy&&<p role="status">正在核验，请稍候。</p>}
        {error&&<p role="alert" className="recovery-warning">{cleanupError(error)}</p>}
        {selected&&<article className="recovery-detail">
        <p>本次仅核验登记、路径和身份元数据；<strong>未验证内容完整性，不自动恢复或删除。</strong></p>
        <p>{selected.advice}</p>
        <p>最近记录阶段：{PHASE[selected.phase] || selected.phase} · {selected.eventsValid ? '事件记录格式有效' : '事件记录异常'}</p>
        {selected.eventsError && <p role="alert">{selected.eventsError}</p>}
        <p>清单状态：{selected.journal?.status || '未知'}{selected.journal?.reason ? ' · ' + selected.journal.reason : ''}</p>
        {selected.journal?.path && <p className="path">{selected.journal.path}</p>}
        {selected.custodyHandoffActions?.length>0&&!custodyPlan&&<section className="panel"><h4>核验并移交独立保管</h4><p>将独立原件完整移到所选同源卷保留位置，不覆盖、不删除。仅在全部必需回执核验后解除内部保管额度，不代表释放实际磁盘空间。</p>{selected.custodyHandoffActions.map(action=><button key={action.kind+':'+(action.role||'')} disabled={busy} onClick={()=>prepareCustody(selected.id,action)}>{action.kind==='total'?'核验两件并确认解除保管额度':action.kind.endsWith('resume')?'核验原保留目录并补记回执':action.role==='custody'?'选择目录并核验独立历史件':action.role==='quarantined'?'选择原保留目录并核验隔离原件':'选择保留目录并核验'}</button>)}</section>}
        {selected.retainedTreeHandoff&&<section className="panel"><h4>完整目录与覆盖保管移交</h4><p>独立保留来源原件与事务目录；覆盖移动的旧目标及新件暂存全部保留。每处请选择同一来源卷的独立目录，不删除、不覆盖，不解除容量或磁盘空间。</p>{selected.retainedTreeHandoff.parts?.map(part=><div key={part.role} className="recovery-location"><strong>{part.role==='source-root'?'来源隔离原件':'目标事务目录（含清单及可能的旧目标）'} · {({'available':'待移交','source-retained':'原位置仍保留，需人工核对意图','moved-awaiting-receipt':'已移动，回执待核验','relocated':'保留位置及回执已核验'})[part.state]||'待核验'}</strong><p className="path">{part.source}</p>{part.target&&<p className="path">保留位置：{part.target}</p>}</div>)}{selected.retainedTreeHandoff.sharedStage&&<p role="status">覆盖新件暂存是公共目标的共享硬链接，不是独立备份；保留原链接，不删除。</p>}{selected.retainedTreeHandoff.reason&&<p role="status">{selected.retainedTreeHandoff.reason}</p>}{!custodyPlan&&selected.retainedTreeActions?.map(action=><button key={action.kind+':'+action.role} disabled={busy} onClick={()=>prepareCustody(selected.id,action)}>{action.kind==='retained-root-resume'?'选择原保留目录，仅补记回执':action.role==='source-root'?'选择同卷目录并核验来源原件':'选择同卷目录并核验目标事务目录'}</button>)}</section>}
        {custodyPlan&&<section className="panel"><h4>{custodyPlan.noMove?'确认仅核验回执或额度':'确认保留移交'}</h4><p>{custodyPlan.noMove?'本次不移动、不删除文件。':'本次完整移动已核验的私有保管件，不覆盖、不删除，不改变公开来源或目标。'}</p>{custodyPlan.retainedTree&&<p>完整保留目录和回执，不解除额度、不清理文件，实际磁盘占用未减少。{custodyPlan.sharedStage?' 新件暂存仍是公共目标的共享硬链接，并非独立备份。':''}</p>}{custodyPlan.source&&<p className="path">原位置：{custodyPlan.source}</p>}{custodyPlan.target&&<p className="path">保留位置：{custodyPlan.target}</p>}{custodyPlan.historicalStatus&&<p role="status">{custodyPlan.historicalStatus==='historical-content-matches'?'历史内容一致':'仅保留当前字节，与历史内容不同；不会覆盖或删除。'}</p>}{custodyPlan.parts?.map(part=><p key={part.role} className="path">{LOCATION[part.role]}：{part.file} · {part.historicalStatus==='historical-content-matches'?'历史内容一致':'仅当前字节'}</p>)}<p>凭据有效至 {new Date(custodyPlan.expiresAt).toLocaleTimeString()}。确认时再次核验；异常不自动重试。</p><div className="actions"><button disabled={busy} onClick={()=>setCustodyPlan(null)}>取消</button><button className="primary" disabled={busy} onClick={confirmCustody}>{custodyPlan.noMove?'明确确认仅核验':'明确确认保留移交'}</button></div></section>}
        {selected.handoff&&<p role="status">单件保管：{selected.handoff.destination||'保留位置待核验'} · {selected.handoff.capacityStatus==='released'?'额度预约已解除，文件仍保留':'额度仍待核验'}</p>}
        {selected.multipartHandoff&&<section className="panel"><h4>多件保管回执</h4>{selected.multipartHandoff.parts.map(part=><p key={part.role} className="path">{LOCATION[part.role]}：{part.destination||'待核验'} · {part.status==='acknowledged'?'回执已确认':'回执待核验'}</p>)}<p>{selected.multipartHandoff.capacityStatus==='released'?'额度预约已解除，全部保留文件仍存在':'额度预约仍保留'}</p></section>}
        {custodyNotice&&<p role="status">{custodyNotice}</p>}
        {selected.stageRelocationAvailable&&!stagePlan&&<section className="panel"><h4>保留移交生成暂存</h4><p>完整移动已登记的生成暂存目录到你选定的同卷保留位置；现有负载不删除，仍保留恢复记录及容量。</p><button disabled={busy} onClick={()=>prepareStageRelocation(selected.id)}>选择保留目录并核验</button></section>}
        {stagePlan&&<section className="panel"><h4>确认保留移交</h4><p>不会覆盖目标、删除负载或释放容量。原记录仍可核验；如果位置或身份变化，拒绝执行。</p><p role="status">{retainedPayloadNotice(stagePlan)}</p><p className="path">原暂存：{stagePlan.source}</p><p className="path">保留位置：{stagePlan.target}</p><p>凭据有效至 {new Date(stagePlan.expiresAt).toLocaleTimeString()}。</p><div className="actions"><button disabled={busy} onClick={()=>setStagePlan(null)}>取消</button><button className="primary" disabled={busy} onClick={confirmStageRelocation}>确认完整保留移交</button></div></section>}
        {selected.stageRelocation&&<section className="panel"><h4>生成暂存移交</h4><p>{({'requires-inspection':'待核验','source-retained':'原暂存仍保留','moved-awaiting-receipt':'目录已移动，回执待确认','relocated':'目录和回执已核验','ambiguous':'位置存在冲突','blocked':'核验未通过'})[selected.stageRelocation.state]||'状态未知'}。不删除负载、不释放容量。</p>{retainedPayloadNotice(selected.stageRelocation)&&<p role="status">{retainedPayloadNotice(selected.stageRelocation)}</p>}{selected.stageRelocation.source&&<p className="path">原位置：{selected.stageRelocation.source}</p>}{selected.stageRelocation.target&&<p className="path">保留位置：{selected.stageRelocation.target}</p>}{selected.stageRelocation.payload&&<p className="path">已核验负载：{selected.stageRelocation.payload}</p>}{selected.stageRelocation.reason&&<p role="status">{selected.stageRelocation.reason}</p>}{selected.stageRelocation.state==='moved-awaiting-receipt'&&<button disabled={busy} onClick={()=>confirmStageReceipt(selected.id)}>仅核验并补记回执</button>}</section>}

        {Object.entries(selected.locations || {}).map(([name,value]) => <Location key={name} name={selected.operation==='native-move'&&name==='quarantined'?'independentBackup':name} value={value} />)}
        {selected.entries?.map((entry,i) => <details key={i}><summary>第 {(selected.offset || 0)+i+1} 项 · {entry.status === 'candidate' ? '发现候选' : '存在冲突'}</summary>{Object.entries(entry.locations || {}).map(([name,value]) => <Location key={name} name={name} value={value}/>)}</details>)}
        {(selected.offset > 0 || selected.nextOffset != null) && <div className="preview-pager"><button disabled={busy || !selected.offset} onClick={() => inspect(selected.id, Math.max(0,(selected.offset || 0)-20))}>上一批</button><span>{(selected.offset || 0)+1}–{(selected.offset || 0)+(selected.checkedEntries || 0)} / {selected.totalEntries}</span><button disabled={busy || selected.nextOffset == null} onClick={() => inspect(selected.id, selected.nextOffset)}>下一批</button></div>}
        {selected.partialInspection && <p role="status">只显示 {selected.checkedEntries} / {selected.totalEntries} 项，不代表已核查全部文件。</p>}
        {selected.independentExport&&<section className="panel"><h4>独立另存核验</h4><p>{({'stage-verified':'独立暂存已核验，未发布','target-awaiting-receipt':'独立目标已核验，发布回执未确认','target-receipt-verified':'独立目标与历史内容、回执均已核验','target-receipt-recovered':'独立目标回执已补记核验','blocked':'暂不能核验','requires-inspection':'待核验'})[selected.independentExport.state]||'未知状态'}。本检查不删除任何文件，不释放容量。</p>{selected.independentExport.targetAncestorBinding==='legacy-not-recorded'&&<p role="status">较早登记未保存原完整目标目录链，只核验可证明的独立对象与历史凭据。</p>}{selected.independentExport.file&&<p className="path">{selected.independentExport.file}</p>}{selected.independentExport.reason&&<p role="status">{selected.independentExport.reason}</p>}{selected.independentExport.state==='target-awaiting-receipt'&&<button disabled={busy} onClick={()=>confirmExportReceipt(selected.id)}>仅核验并补记独立另存回执</button>}</section>}
        {selected.copyCandidates?.length > 0 && <section className="panel"><h4>安全另存候选（不改动源文件）</h4>{selected.copyCandidates.map(c=><div key={c.key} className="recovery-location"><p className="path">{c.file}</p><p>{c.verification === 'historical-fingerprint-required' ? '预检需核对历史内容指纹' : '仅保全当前字节，不能验证历史完整性'}</p><button disabled={busy} onClick={()=>prepareCopy(selected.id,c.key)}>{c.independentExport?'选择目录并核验独立另存':'选择目录并预检'}</button></div>)}</section>}
        {copyPlan && <section className="panel"><h4>确认另存新副本</h4>{copyPlan.candidateKey==='relocated-payload'&&<p>按历史内容指纹另存独立文件对象；共享原件和恢复登记继续保留，这不是清理或释放容量。</p>}<p>不会覆盖任何已有文件，不会移动、删除或修改源文件。</p><p>来源：</p><p className="path">{copyPlan.sourcePath}</p><p>新副本：</p><p className="path">{copyPlan.targetPath}</p>{copyPlan.spacePreview&&<p>已检查目标卷的可用容量及文件节点，确认时再次核查；这不是空间预约。</p>}<p>{copyPlan.size} 字节 · SHA-256</p><p className="path">{copyPlan.sha256}</p><p>{copyPlan.historicalStatus === 'historical-content-matches' ? '历史内容指纹一致' : '仅保全当前字节，不验证历史完整性'}</p><p>凭据有效至 {new Date(copyPlan.expiresAt).toLocaleTimeString()}。确认前将重新核验，目标冲突时拒绝。</p><div className="actions"><button disabled={busy} onClick={()=>setCopyPlan(null)}>取消</button><button className="primary" disabled={busy} onClick={confirmCopy}>确认仅另存副本</button></div></section>}
        {copyResult && <p role="status">新副本已核验并保存，源文件保留：{copyResult.file}。{copyResult.historicalStatus==='current-bytes-only'?'仅保全当前字节。':''}</p>}
        {selected.events?.length > 0 && <details><summary>事务事件（{selected.events.length}条）</summary>{selected.events.map((e,i)=><p key={i}>{new Date(e.at).toLocaleString()} · {PHASE[e.phase] || e.phase}{e.note ? ' · '+e.note : ''}</p>)}</details>}
        {selected.openAvailable && <button disabled={busy} onClick={() => openFolder(selected.id)}>打开已登记文件夹</button>}
        {cleanupHint(selected)?.eligible&&<button disabled={busy} onClick={()=>cleanupEmpty(selected.id)}>核验清理空残留</button>}
      </article>}
        </div>
      </ModalDialog>
    </article>
  </section>;
}
