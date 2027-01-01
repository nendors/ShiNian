import React, { useEffect, useMemo, useState } from 'react';
import { useBackend } from '../backend.jsx';
import { RuleEvidence } from './RuleEvidence.jsx';
import HistoryModel from '../../shared/task-history.js';
import RenameCandidates from '../../shared/rename-candidates.js';
const PendingSources=React.lazy(()=>import('./PendingSources.jsx').then(m=>({default:m.PendingSources})));

function HistoryItemCard({ h, presence, autoRetry, disposition, onUndo, onRename, onRetryVerification, onDeleteExhaustedRetry, onReview }) {
  const backend = useBackend();
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState('');
  const [renameBusy, setRenameBusy] = useState(false);
  const [workflowError,setWorkflowError]=useState('');
  const [retryClosing,setRetryClosing]=useState(false);
  const statusLabel = h.undoneAt
    ? '已撤销'
    : h.replacedAt
      ? '已被新文件替换'
      : h.resolvedAt
        ? '已处理'
        : h.verificationPending
          ? '待重试'
          : h.error
            ? '整理失败'
            : h.duplicates && h.skipped
              ? '待核实重复'
              : h.skipped
                ? '已跳过'
                : h.pendingTrash
                  ? '已隔离、待确认回收'
                : h.trashed
                  ? '已移入回收站'
                  : h.action === 'copy'
                    ? '已复制'
                    : '已归档';

  const missing=presence==='missing'&&!h.trashed&&!h.pendingTrash;
  const canOpen = !missing&&Boolean((h.replacement || h.target) && !h.error && !h.skipped);
  const canUndo = !missing&&Boolean(!h.syncProtection && h.undoFingerprint && !h.undoneAt && !h.replacedAt && !h.error && !h.skipped);
  const canRename = !missing&&Boolean(h.target && !h.error && !h.skipped && !h.undoneAt && !h.replacedAt && !h.trashed);
  const canDeleteRetry = disposition!=='recovery'&&HistoryModel.canDeleteRetry(h);
  const needsRecovery=disposition==='recovery'||HistoryModel.openRecovery(h);
  const failureCode=h.verificationIssues?.[0]?.code||'';
  const advice=needsRecovery?'先进入恢复中心核验原件与副本，不要重复运行。':['EBUSY','EACCES','EPERM'].includes(failureCode)?'关闭正在使用文件的软件，确认目录权限，再重新处理。':failureCode==='FILE_CHANGED'?'等待文件写入或同步完成，再重新处理。':failureCode==='ENOENT'?'核对文件是否已移动或删除；可清理失效待办。':Number(h.retryAttempts||0)>=3?'已多次失败，建议关闭待办或单独核验。':'核对失败原因，文件稳定后再重试。';
  const currentBaseName = h.target ? h.target.split(/[\\/]/).pop() : '';

  return (
    <div
      className={`history-item ${h.error ? 'error' : h.skipped || h.undoneAt ? '' : 'success'}`}
      onClick={canOpen ? () => backend.open(h.replacement || (h.undoneAt && h.action === 'move' ? h.source : h.target)) : undefined}
    >
      <strong>{statusLabel}</strong>{missing&&<p role="status" className="system-chip chip-paused">文件当前不存在（已移走或删除），仅保留历史记录</p>}{presence==='unknown'&&<small>文件状态暂不可核实</small>}
      <p>{h.source}</p>
      <p>{h.resolution || h.error || h.skipped || (h.pendingTrash ? '→ 私有恢复目录，尚未确认回收' : h.trashed ? '→ 系统回收站' : '→ ' + h.target)}</p>
      <p>{h.time ? new Date(h.time).toLocaleString() : ''}</p>
      {(h.verificationIssues || []).map((issue, idx) => (
        <p key={idx}>{`核验文件：${issue.file} · ${issue.reason}`}</p>
      ))}
      {(canDeleteRetry || (h.verificationPending && !h.resolvedAt)) && (
        <p>
          {h.retryExhausted
            ? `自动重试已停止，已重试 ${h.retryAttempts || 0} 次${h.retryLastError ? '：' + h.retryLastError : ''}`
            : autoRetry === false
              ? '自动重试已关闭，可手动重试'
              : `已自动重试 ${h.retryAttempts || 0} 次${h.retryAfter ? ' · 下次不早于 ' + new Date(h.retryAfter).toLocaleString() : ''}，等待应用空闲`}
        </p>
      )}
      {h.verificationPending&&!h.resolvedAt&&<p role="status">建议：{advice}{Number(h.retryAttempts||0)>=3?'（可批量关闭）':''}</p>}
      {h.retainedTarget && <p>{'保留的副本：' + h.retainedTarget}</p>}
      {h.cleanupWarning && <p>{h.cleanupWarning}</p>}
      {h.trashWarning && <p>{h.trashWarning}</p>}
      {h.syncProtection?.sourceRetained && <p className="system-chip chip-paused">同步保护：来源保留 · 远端同步未核实</p>}
      {h.suffixCleanup && <p>末尾编号：{h.suffixCleanup.status==='cleaned'?'已安全清理':'保留以避免名称冲突'}；{h.suffixCleanup.reason}</p>}
      {h.nativeCrossVolumeMove ? <p>跨卷独立副本核验后原生发布；源卷原件在历史持久保存前保留。</p> : h.nativeIndexCompatibleMove ? <p>同卷原生移动，保留原文件身份；曾创建独立恢复副本以保障历史提交。</p> : h.fastMove && <p>同一磁盘分区，已直接移动，未复制数据</p>}
      {h.date && <p>{HistoryModel.archiveDateDescription(h)}</p>}
      {(canUndo || canRename || canDeleteRetry || (h.verificationPending && !h.resolvedAt) || (h.duplicates?.length > 0 && h.skipped && !h.resolvedAt)) && !renaming && (
        <div className="history-actions">
          {canUndo && (
            <button
              className="btn-sm"
              onClick={e => {
                e.stopPropagation();
                onUndo(h);
              }}
            >
              撤销
            </button>
          )}
          {canRename && (
            <button
              className="btn-sm"
              onClick={e => {
                e.stopPropagation();
                setDraftName(currentBaseName);
                setRenaming(true);
              }}
            >
              重命名
            </button>
          )}
          {onRetryVerification && h.verificationPending && !h.resolvedAt && !needsRecovery && (
            <button className="btn-sm" onClick={e => { e.stopPropagation(); onRetryVerification(h.id); }}>重试核验</button>
          )}
          {onDeleteExhaustedRetry && canDeleteRetry && (
            <button type="button" className="btn-sm btn-danger" disabled={retryClosing} onClick={async e => {e.stopPropagation();if(retryClosing)return;setRetryClosing(true);try{await onDeleteExhaustedRetry(h.id);}finally{setRetryClosing(false);}}}>{retryClosing?'正在关闭…':'关闭重试待办'}</button>
          )}
          {onReview && h.duplicates?.length > 0 && h.skipped && !h.resolvedAt && !needsRecovery && (
            <button className="btn-sm" onClick={e => { e.stopPropagation(); onReview(h); }}>{`核实 ${h.duplicates.length} 组重复`}</button>
          )}
        </div>
      )}
      {canRename && renaming && (
        <div
          className="actions"
          onClick={e => e.stopPropagation()}
        >
          <input
            value={draftName}
            disabled={renameBusy}
            aria-label="新文件名"
            onChange={e => setDraftName(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Escape') setRenaming(false);
            }}
          />
          <button
            className="primary btn-sm"
            disabled={renameBusy || !draftName.trim()}
            onClick={async () => {
              if (draftName.trim() === currentBaseName) {
                setRenaming(false);
                return;
              }
              setRenameBusy(true);
              try {
                const ok = await onRename(h.id, draftName);
                if (ok) setRenaming(false);
              } finally {
                setRenameBusy(false);
              }
            }}
          >
            保存名称
          </button>
          <button className="btn-sm" disabled={renameBusy} onClick={() => setRenaming(false)}>取消</button>
        </div>
      )}
      {h.overwriteRetained&&<p>覆盖移动完成，独立原件及旧目标已保留。待安全清理，请检查恢复中心。</p>}
      {!h.overwriteRetained&&h.pendingRecycle?.length > 0 && <p>{`已隔离 ${h.pendingRecycle.length} 个旧件，尚未确认进入系统回收站，请检查恢复中心。`}</p>}
      {h.recycledDuplicates?.length > 0 && (
        <p>{`已回收 ${h.recycledDuplicates.length} 个旧重复副本（可从系统回收站恢复）`}</p>
      )}
      {(h.replacementWarnings || []).map((warning, idx) => (
        <p key={idx}>{`旧副本保留：${warning.file} · ${warning.reason}`}</p>
      ))}
      <div onClick={e=>e.stopPropagation()}><RuleEvidence evidence={h.ruleEvidence}/></div>
      {h.continuationIntent&&<div className="workflow-history"><p>复制后继续：{({pending:'等待首个记录确认',running:'后续规则已开始',completed:'后续规则已处理','no-match':'无后续执行动作',blocked:'已停止后续'})[h.continuationIntent.status]||h.continuationIntent.status} · {h.continuationIntent.reason||''}</p>{(h.continuationIntent.children||[]).map((c,i)=><p key={i}>{c.ruleId||'规则'} · {c.target||c.skipped||c.error||'未执行'}</p>)}</div>}
      {h.workflowStatus&&<div className="workflow-history"><p>{'动作链：'+({completed:'已完成',partial:'部分执行，停止后续',blocked:'已阻止重复运行','already-done':'相同修订已完成','history-pending':'历史已保存，状态待核对','steps-completed':'步骤完成，待记录',abandoned:'已人工终止'}[h.workflowStatus]||h.workflowStatus)}</p>{(h.workflowSteps||[]).map((s,i)=><p key={i}>{`${s.index+1}. ${({move:'移动',copy:'复制',rename:'重命名',zip:'ZIP压缩',unzip:'ZIP解压',script:'脚本',javascript:'JavaScript 自动化',appleScript:'macOS AppleScript',macShortcut:'macOS 系统快捷指令',automator:'macOS Automator工作流',mediaLibrary:'本地媒体库复制',tags:'标签',localMetadata:'拾年本地元数据',notify:'通知',openDefault:'默认应用打开',openWith:'指定本机应用打开',reveal:'文件管理器定位',shortcut:'Windows快捷方式',macAlias:'Mac Finder替身',linuxLink:'Linux文件链接',wait:'等待',webdav:'WebDAV上传',sftp:'SFTP加密上传',ftps:'FTPS唯一上传',nativeReadonly:'系统文件属性',finderMetadata:'原生Finder元数据',hiddenExtension:'Finder扩展名显示',preflight:'预检'})[s.type]||s.type} · ${({completed:'完成',failed:'失败',running:'未确认','pending-finalize':'等待归档持久化','not-run':'未执行'}[s.status]||s.status)}${s.output?' → '+s.output:''}${s.error?' · '+s.error:''}${s.resumeAttempts?.length?' · 已人工恢复 '+s.resumeAttempts.length+' 次':''}${s.remoteEvidence?.remoteVerified?' · 远端完整字节已复核：'+s.remoteEvidence.destination:''}${s.finderEvidence?.status==='committed'?' · 原生Finder元数据已修改，原值已登记，文件内容及非目标属性核验通过':s.finderEvidence?.status==='unchanged'?' · 元数据已符合要求，未修改':''}${s.hiddenEvidence?.contentVerified?' · Finder扩展名 '+(s.hiddenEvidence.before?'隐藏':'显示')+' → '+(s.hiddenEvidence.after?'隐藏':'显示')+'，文件字节核验通过':''}${s.nativeEvidence?.contentVerified?' · '+(s.nativeEvidence.attribute==='macImmutable'?'macOS用户锁定标志 ':'系统只读属性 ')+(s.nativeEvidence.before?'开':'关')+' → '+(s.nativeEvidence.after?'开':'关')+'，字节核验通过':''}${s.mediaLibraryEvidence?.localCopyVerified?' · '+s.mediaLibraryEvidence.format+' 完整本地副本已核验，外部索引未核验':''}${s.automatorEvidence?' · 工作流摘要 '+s.automatorEvidence.sha256.slice(0,12)+'…，原生退出 '+s.automatorEvidence.exitCode+(Number.isInteger(s.automatorEvidence.actionCount)?'，完成动作 '+s.automatorEvidence.actionCount+' 项':'')+'，不保存实际输出':''}${s.macShortcutEvidence?' · 系统返回退出 '+s.macShortcutEvidence.exitCode+'，内容版本不可核验':''}${s.appleScriptEvidence?' · 脚本摘要 '+s.appleScriptEvidence.sha256.slice(0,12)+'…，退出 '+s.appleScriptEvidence.exitCode+'，输出 '+(s.appleScriptEvidence.stdoutBytes+s.appleScriptEvidence.stderrBytes)+' Bytes，仅记录长度，外部效果不可撤销':''}${s.desktopRequest==='submitted'?' · 已向系统提交，外部窗口未核验':''}${s.localMetadata?' · 标签 '+(Array.isArray(s.localMetadata.after?.tags)?s.localMetadata.after.tags.join('、'):'未知')+' / 颜色 '+(s.localMetadata.after?.color||'未知')+' / 注释长度 '+(s.localMetadata.after?.commentLength??'未知'):''}`}</p>)}</div>}
      {(h.workflowSteps||[]).filter(s=>s.type==='finderMetadata'&&s.status==='completed'&&s.finderEvidence?.status==='committed').map(s=><div key={'finder-'+s.index} className="actions" onClick={e=>e.stopPropagation()}>{s.finderUndoAt?<small>原生Finder元数据已恢复</small>:s.finderUndoPending?<small>撤销未确认，请人工核实，禁止自动重试</small>:<button type="button" className="btn-sm" disabled={Boolean(h.replacedAt||h.undoneAt)} onClick={async()=>{if(!window.confirm('仅恢复此文件的原生Finder标签或注释？身份、内容或属性版本变化将拒绝。'))return;try{await backend.undoFinderMetadata(h.id,s.index,true);setWorkflowError('');}catch(error){setWorkflowError(error.message);}}}>恢复原生Finder元数据</button>}</div>)}
      {(h.workflowSteps||[]).filter(s=>s.type==='hiddenExtension' &&s.status==='completed'&&s.hiddenEvidence?.postProof&&s.hiddenEvidence.before!==s.hiddenEvidence.after).map(s=><div key={'hidden-'+s.index} className="actions" onClick={e=>e.stopPropagation()}>{s.hiddenUndoAt?<small>Finder扩展名显示已恢复</small>:<button type="button" className="btn-sm" disabled={Boolean(h.replacedAt||h.undoneAt)} onClick={async()=>{if(!window.confirm('仅恢复此文件的Finder扩展名显示属性？身份、内容或属性版本变化将拒绝，不移动或删除文件。'))return;try{await backend.undoHiddenExtension(h.id,s.index);setWorkflowError('');}catch(error){setWorkflowError(error.message);}}}>{s.hiddenUndoPending?'人工重新核对并恢复':'恢复Finder扩展名显示'}</button>}</div>)}
      {(h.workflowSteps||[]).filter(s=>s.type==='nativeReadonly'&&s.status==='completed'&&s.nativeEvidence?.postProof&&s.nativeEvidence.before!==s.nativeEvidence.after).map(s=><div key={'native-'+s.index} className="actions" onClick={e=>e.stopPropagation()}>{s.nativeUndoAt?<small>{s.nativeEvidence.attribute==='macImmutable'?'macOS用户锁定标志已恢复':'系统只读属性已恢复'}</small>:<button type="button" className="btn-sm" disabled={Boolean(h.replacedAt||h.undoneAt)} onClick={async()=>{if(!window.confirm(s.nativeEvidence.attribute==='macImmutable'?'仅恢复此步修改前的macOS用户锁定标志？不解除其他进程占用或系统锁定。身份、内容或属性版本变化将拒绝。':'仅恢复此步修改前的文件只读属性？身份、内容或属性版本变化将拒绝，不移动或删除文件。'))return;try{await backend.undoNativeReadonly(h.id,s.index,true);setWorkflowError('');}catch(error){setWorkflowError(error.message);}}}>{s.nativeUndoPending?'人工重新核对并恢复':s.nativeEvidence.attribute==='macImmutable'?'恢复macOS用户锁定标志':'恢复系统只读属性'}</button>}</div>)}
      {(h.workflowSteps||[]).filter(s=>s.localMetadata?.eventId&&s.status==='completed').slice().reverse().map(s=><div key={s.localMetadata.eventId} className="actions" onClick={e=>e.stopPropagation()}>{s.metadataUndoAt?<small>步骤 {s.index+1} 本地元数据已恢复</small>:<button type="button" className="btn-sm" disabled={Boolean(h.replacedAt||h.undoneAt)} onClick={async()=>{if(!window.confirm('仅恢复此步操作前的拾年本地标签、颜色和注释？不会移动、删除或覆盖文件；如后来有更新，将拒绝。'))return;try{await backend.undoLocalMetadata(h.id,s.localMetadata.eventId);setWorkflowError('');}catch(error){setWorkflowError(error.message);}}}>恢复步骤 {s.index+1} 本地元数据</button>}</div>)}
      {h.workflowStatus==='partial'&&!h.replacedAt&&!h.undoneAt&&!h.resolvedAt&&(h.workflowSteps||[]).some(s=>s.type==='wait'&&s.status==='failed'&&s.resumeEligible)&&<div className="actions" onClick={e=>e.stopPropagation()}><button type="button" className="btn-sm" onClick={async()=>{if(!window.confirm('继续未完成等待及后续动作？已完成动作不重放；原规则或文件证据不符即停止。'))return;try{await backend.resumeWorkflowWait(h.id,true);setWorkflowError('');}catch(error){setWorkflowError(error.message);}}}>继续已取消的等待</button></div>}
      {workflowError&&<small role="alert" onClick={e=>e.stopPropagation()}>{workflowError}</small>}
      {h.workflowRunId&&['partial','blocked','history-pending','steps-completed'].includes(h.workflowStatus)&&<div className="actions"><button type="button" className="btn-sm" onClick={async e=>{e.stopPropagation();if(!window.confirm('确认停止剩余动作并保留所有实际文件及恢复登记？相同文件修订以后也不会自动重跑，自动整理将暂停。'))return;try{await backend.acknowledgeWorkflow(h.id);setWorkflowError('');}catch(error){setWorkflowError(error.message);}}}>人工确认终止后续动作</button></div>}
      {h.undoUnavailable && <p>{'无法生成撤销核验信息：' + h.undoUnavailable}</p>}
      {h.scriptError && <p>{'归档后脚本失败：' + h.scriptError}</p>}
      {h.scriptResult && <p>{'脚本执行完成：' + (h.scriptResult.stdout || h.scriptResult.stderr || '无输出')}</p>}
      {h.tagError && <p>{'Finder 标签写入失败：' + h.tagError}</p>}
      {h.undoTagError && <p>{'文件已恢复，但 Finder 标签恢复失败：' + h.undoTagError}</p>}
      {h.tagsAfter && <p>{'Finder 标签：' + h.tagsAfter.join('、')}</p>}
    </div>
  );
}

function TaskHistoryGroup({ task, visible=true, query, expandAll, autoRetry, dispositions, onUndo, onUndoTask, onRename, onBatchRename, onRetryVerification, onDeleteExhaustedRetry, onReview }) {
  const backend=useBackend();
  const [presence,setPresence]=useState({}),[hideMissing,setHideMissing]=useState(true);
  const [expanded, setExpanded] = useState(Boolean(query || expandAll));
  const [detailPage,setDetailPage]=useState(0);
  const detailPages=Math.max(1,Math.ceil(task.visible.length/50));
  const safeDetail=Math.min(detailPage,detailPages-1);
  useEffect(()=>setDetailPage(0),[query,task.id]);
  const pageRows=useMemo(()=>task.visible.slice(safeDetail*50,(safeDetail+1)*50),[task.visible,safeDetail]);
  useEffect(()=>{
    let active=true;setPresence(prev=>Object.keys(prev).length?{}:prev);
    if(visible&&expanded&&backend.historyPresence){const ids=pageRows.map(h=>h.id).filter(Boolean);if(ids.length)backend.historyPresence(ids).then(r=>{if(active)setPresence(r);}).catch(()=>{});}
    return()=>{active=false;};
  },[visible,expanded,pageRows,backend]);
  const missingCount=pageRows.filter(h=>presence[h.id]==='missing'&&!h.trashed&&!h.pendingTrash).length;

  useEffect(() => {
    if (query) setExpanded(true);
    else if (expandAll !== null) setExpanded(expandAll);
  }, [query, expandAll]);

  const counts = task.summary;
  const undoableCount = useMemo(()=>task.id === 'legacy' ? 0 : task.items.filter(
    h => h.undoFingerprint && !h.undoneAt && !h.replacedAt && !h.error && !h.skipped,
  ).length,[task.id,task.items]);
  const total = task.savedSummary?.total ?? counts.total;
  const renamableItems = useMemo(()=>task.visible.filter(
    h => presence[h.id]!=='missing'&&h.target && !h.error && !h.skipped && !h.undoneAt && !h.replacedAt && !h.trashed,
  ),[task.visible,presence]);
  const suggestedRenameCount = useMemo(()=>renamableItems.length >= 2
    ? RenameCandidates.analyzeRenameCandidates(renamableItems).filter(entry => entry.needsRename).length
    : 0,[renamableItems]);

  return (
    <article className="panel task-history">
      <div className="row">
        <div>
          <h3>{task.label}</h3>
          <p>{new Date(task.time).toLocaleString()}</p>
        </div>
        <div className="actions" style={{ margin: 0 }}>
          {undoableCount >= 2 && (
            <button type="button" className="btn-sm btn-ghost" onClick={() => onUndoTask(task, undoableCount)}>
              {`撤销整个任务 (${undoableCount})`}
            </button>
          )}
          {renamableItems.length >= 2 && (
            <button type="button" className="btn-sm btn-soft" onClick={() => onBatchRename(task)}>
              {suggestedRenameCount > 0 ? `整理命名 (建议 ${suggestedRenameCount} 项)` : '整理命名'}
            </button>
          )}
        </div>
      </div>
      <p>{`共 ${total} 项 · 成功 ${counts.success} · 待办 ${counts.pending} · 失败 ${counts.failed} · 回收旧副本 ${counts.recycled}`}</p>
      {total > counts.total && (
        <small>{`任务原有 ${total} 项，现存 ${counts.total} 条明细。`}</small>
      )}
      <details open={expanded} onToggle={e => setExpanded(e.currentTarget.open)}>
        <summary>{`查看文件明细（${task.visible.length} 项）`}</summary>
        {expanded&&missingCount>0&&<label className="check"><input type="checkbox" checked={hideMissing} onChange={e=>setHideMissing(e.target.checked)}/>隐藏本页 {missingCount} 条已不存在文件的历史明细（记录仍保留）</label>}
        {expanded && pageRows.filter(h=>!hideMissing||presence[h.id]!=='missing'||h.trashed||h.pendingTrash).map((h, index) => (
          <HistoryItemCard
            key={h.id || `${h.source}-${index}`}
            h={h}
            presence={presence[h.id]}
            autoRetry={autoRetry}
            disposition={h.source?dispositions.get(HistoryModel.pendingKey(h.source)):null}
            onUndo={onUndo}
            onRename={onRename}
            onRetryVerification={onRetryVerification}
            onDeleteExhaustedRetry={onDeleteExhaustedRetry}
            onReview={onReview}
          />
        ))}
        {expanded && detailPages>1 && <div className="preview-pager"><button disabled={safeDetail===0} onClick={()=>setDetailPage(safeDetail-1)}>上一批</button><span>{safeDetail+1} / {detailPages}</span><button disabled={safeDetail+1>=detailPages} onClick={()=>setDetailPage(safeDetail+1)}>下一批</button></div>}
      </details>
    </article>
  );
}

export function HistoryTab({
  state,
  manualMode=false,
  visible=true,
  onOpenHistory,
  onOpenManual,
  onOpenRecovery,
  pendingStatus,
  taskState,
  recognition,
  activityDay,
  historyView,
  onClearActivityDay,
  retryPendingBusy,
  onCancelPrefetch,
  onRetryPending,
  onUndo,
  onRename,
  onBatchRename,
  onRetryVerification,
  onDeleteExhaustedRetry,
  onReview,
  onCancelTask,
  onCancelWorkflowWait,
  onUndoTask,
}) {
  const backend=useBackend();
  const [closingRepeated,setClosingRepeated]=useState(false);
  const [closingAll,setClosingAll]=useState(false);
  async function closeAll(){if(closingAll||closingRepeated||closingMissing||!window.confirm('关闭全部可安全关闭的待办，并停止其自动重试？原件、历史及未确认恢复事务均保留。'))return;setClosingAll(true);try{const r=await backend.closeAllPending();setMissingNotice('已关闭 '+r.sourceCount+' 个文件的 '+r.closedCount+' 条待办；'+r.blocked+' 个来源仍有恢复事务，保留。');}catch(e){setMissingNotice(e.message);}finally{setClosingAll(false);}}

  async function closeRepeated(){if(closingRepeated||!window.confirm('批量停止三次以上失败、且无待恢复事务的待办？仅关闭记录，不删除或移动文件。'))return;setClosingRepeated(true);try{const r=await backend.closeRepeatedPending();setMissingNotice('已关闭 '+r.sourceCount+' 个文件的 '+r.closedCount+' 条待办；'+r.blocked+' 项涉及恢复事务，保留。');}catch(e){setMissingNotice(e.message);}finally{setClosingRepeated(false);}}
  const [closingMissing,setClosingMissing]=useState(false),[missingNotice,setMissingNotice]=useState('');
  async function closeMissing(){
    if(closingMissing||!window.confirm('核验源文件当前是否存在，只关闭已不存在且无待恢复事务的待办；不删除文件、历史或恢复登记。确认？'))return;
    setClosingMissing(true);setMissingNotice('');try{const r=await backend.closeMissingPending();setMissingNotice('已关闭 '+r.closed+' 条失效待办；'+r.unknown+' 个位置暂不可确认，保留。');}catch(e){setMissingNotice(e.message);}finally{setClosingMissing(false);}
  }
  const [filter, setFilter] = useState('all');
  useEffect(()=>{if(historyView)setFilter(historyView.filter);},[historyView]);
  const [query, setQuery] = useState('');
  const [expandAll, setExpandAll] = useState(null);
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!visible||!taskState?.busy) return;
    const timer = setInterval(() => setTick(t => t + 1), 1000);
    return () => clearInterval(timer);
  }, [visible,taskState?.busy]);

  const [historyPage,setHistoryPage]=useState(0);
  const historyLimit = Math.max(50,Math.min(2000,Number(state.historyLimit)||300));
  useEffect(()=>setHistoryPage(0),[filter,query,activityDay,historyLimit]);
  const repeatedCount=useMemo(()=>pendingStatus.sources.filter(row=>row.phase!=='recovery'&&Number(row.latest.retryAttempts||0)>=3).length,[pendingStatus]);
  const pendingCount=pendingStatus.total;
  const retryActive = retryPendingBusy || Boolean(taskState?.tasks?.some(t => t.label === '重新处理待办'));
  const trimmedQuery = query.trim();
  const tasks = useMemo(()=>manualMode?[]:HistoryModel.group(state.history, filter, trimmedQuery, activityDay),[manualMode,state.history,filter,trimmedQuery,activityDay]);
  const pageSize=Math.min(100,historyLimit);
  const pageCount=Math.max(1,Math.ceil(tasks.length/pageSize));
  const safePage=Math.min(historyPage,pageCount-1);

  const filterCounts = useMemo(()=>({
    all: state.history.filter(i => !i.taskOnly).length,
    todo: pendingCount,
    review: state.history.filter(i => !i.taskOnly && HistoryModel.matches(i, 'review')).length,
    error: state.history.filter(i => !i.taskOnly && HistoryModel.matches(i, 'error')).length,
    success: state.history.filter(i => !i.taskOnly && HistoryModel.matches(i, 'success')).length,
    undone: state.history.filter(i => !i.taskOnly && HistoryModel.matches(i, 'undone')).length,
  }),[state.history,pendingCount]);

  const recognitionText = recognition.stopping
    ? `正在停止内容识别进程，等待系统释放 · 排队 ${recognition.waiting} 项`
    : recognition.active
      ? `${recognition.active.prefetch ? '正在预识别' : '正在按规则识别'}：${recognition.active.file} · 等待 ${recognition.waiting} 项`
      : `内容识别空闲${recognition.waiting ? ' · 等待 ' + recognition.waiting + ' 项' : ''}`;

  return (
    <>
      <article className="panel running-panel">
        <div className="row">
          <h3>进行中的任务</h3>
          <span id="runningSummary" role="status">
            {taskState?.busy ? `执行中 ${taskState.active ? 1 : 0} 项 · 等待 ${taskState.waiting} 项` : '当前空闲'}
          </span>
        </div>
        <div id="runningTaskList">
          {!taskState?.tasks?.length ? (
            <p className="empty">当前没有进行中的任务，完成结果见下方历史记录。</p>
          ) : (
            taskState.tasks.map(task => {
              const progress = task.progress || {};
              const parts = [];
              if (Number.isFinite(progress.processed) && Number.isFinite(progress.total)) parts.push(`本阶段 ${progress.processed}/${progress.total} 项`);
              if (Number.isFinite(progress.bytesRead) && progress.bytesTotal > 0) parts.push(`当前文件读取 ${(progress.bytesRead / 1048576).toFixed(1)}/${(progress.bytesTotal / 1048576).toFixed(1)} MB`);
              if (task.startedAt) parts.push(`已用时 ${Math.max(0, Math.floor((Date.now() - task.startedAt) / 1000))} 秒`);

              return (
                <div key={task.id} className={`live-task ${task.state}`} data-task-id={task.id}>
                  <strong>{`${task.state === 'running' ? '执行中' : '排队中'} · ${task.label}`}</strong>
                  {task.state === 'queued' && (
                    <button type="button" className="btn-sm" onClick={() => onCancelTask(task.id)}>取消排队</button>
                  )}
                  {task.state==='running'&&progress.phase==='workflow-wait'&&progress.workflowWaitId&&<button type='button' className='btn-sm' onClick={()=>onCancelWorkflowWait(progress.workflowWaitId)}>取消等待，保留已完成操作</button>}
                  {task.scope && <p>{task.scope}</p>}
                  {progress.message && <p>{progress.message}</p>}
                  {(progress.source || task.source) && <p>{progress.source || task.source}</p>}
                  {parts.length > 0 && <p>{parts.join(' · ')}</p>}
                </div>
              );
            })
          )}
        </div>
        <div className="recognition-status">
          <span id="recognitionStatus">{recognitionText}</span>
          <button id="cancelPrefetch" disabled={!recognition.active?.prefetch && !recognition.waiting} onClick={onCancelPrefetch}>
            停止预识别
          </button>
        </div>
      </article>

      <div className="section-head">
        <div>
          <h2>{manualMode?'处理当前待办':'整理历史'}</h2>
          <p>{manualMode?'按来源汇总当前未处理状态，批量操作保留文件与历史；未确认恢复事务不会被关闭。':'按任务汇总，展开查看文件明细；长期保留全部已保存历史；按任务与文件分页展示。'}</p>
        </div>
        {manualMode?<><div className="actions pending-batch-actions"><button disabled={closingAll||closingMissing||closingRepeated||retryActive||!pendingStatus.closable} onClick={closeAll}>{closingAll?'正在关闭…':'一键关闭全部待办'}</button>
        <button disabled={closingAll||closingMissing||closingRepeated||retryActive||!pendingStatus.closable} onClick={closeMissing}>{closingMissing?'核验中…':'仅清理失效待办'}</button>{<button disabled={closingAll||closingMissing||closingRepeated||retryActive||!repeatedCount} onClick={closeRepeated}>{closingRepeated?'关闭中…':'仅关闭三次失败（'+repeatedCount+'）'}</button>}</div>
        <button id="retryPending" className="primary" disabled={closingAll||closingMissing||closingRepeated||retryActive || !pendingStatus.retryable} onClick={onRetryPending}>
          {retryActive ? '正在重新处理待办…' : `一键重新处理待办（${pendingStatus.retryable}）`}
        </button></>:<button className="btn-ghost" onClick={onOpenManual}>去人工处理待办</button>}
      </div>

      <p className="muted" role="status">自动等待 {pendingStatus.automatic} · 需人工 {pendingStatus.manual} · 需恢复核验 {pendingStatus.recovery}。有文件修订证据、已明确关闭且未变化的待办不会重复进入自动整理。</p>
      {missingNotice&&<p role="status">{missingNotice}</p>}
      {manualMode?<React.Suspense fallback={<p role="status">正在打开当前待办…</p>}><PendingSources summary={pendingStatus} paused={state.paused} disabled={closingAll||closingMissing||closingRepeated||retryActive||!!taskState?.busy} onRetry={onRetryVerification} onClose={onDeleteExhaustedRetry} onReview={onReview} onRecovery={onOpenRecovery} onHistory={onOpenHistory}/></React.Suspense>:<>
      <div className="history-toolbar">
        <div className="filter-pills" role="tablist" aria-label="快捷状态筛选">
          {[
            ['all', '全部'],
            ['todo', '待办'],
            ['review', '待核实'],
            ['error', '失败'],
            ['success', '成功'],
            ['undone', '已撤销'],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              data-filter={key}
              className={`filter-pill${filter === key ? ' active' : ''}`}
              onClick={() => setFilter(key)}
            >
              {`${label}${filterCounts[key] ? ` (${filterCounts[key]})` : ''}`}
            </button>
          ))}
        </div>
        <div className="history-search-row">
          <input
            id="historySearch"
            type="search"
            placeholder="搜索文件名、路径、规则名、关键词或失败原因（支持中文拼音首字母，如 fp）"
            aria-label="搜索文件操作记录"
            value={query}
            onChange={e => setQuery(e.target.value)}
          />
          {query && (
            <button type="button" onClick={() => setQuery('')}>清空</button>
          )}
          {tasks.length > 0 && (
            <button
              type="button"
              onClick={() => setExpandAll(prev => (prev === true ? false : true))}
            >
              {expandAll === true ? '全部收起' : '全部展开'}
            </button>
          )}
        </div>
        {activityDay && (
          <div className="day-filter-banner">
            <span>{`当前仅显示 ${activityDay} 的任务记录`}</span>
            <button type="button" onClick={onClearActivityDay}>清除日期筛选</button>
          </div>
        )}
      </div>
      <p id="historySearchStatus" role="status">
        {trimmedQuery ? `找到 ${tasks.reduce((n, task) => n + task.visible.length, 0)} 条记录，分属 ${tasks.length} 个任务（全部历史）` : ''}
      </p>

      <div id="historyList">
        {!tasks.length ? (
          <div className="empty">暂无符合条件的记录</div>
        ) : (
          tasks.slice(safePage*pageSize,(safePage+1)*pageSize).map(task => (
            <TaskHistoryGroup
              key={task.id}
              task={task}
              visible={visible}
              query={trimmedQuery}
              expandAll={expandAll}
              autoRetry={state.autoRetry}
              dispositions={pendingStatus.dispositions}
              onUndo={onUndo}
              onRename={onRename}
              onBatchRename={onBatchRename}
              onRetryVerification={undefined}
              onDeleteExhaustedRetry={undefined}
              onReview={undefined}
              onUndoTask={onUndoTask}
            />
          ))
        )}
      </div>
      {pageCount>1 && <div className="preview-pager"><button disabled={safePage===0} onClick={()=>setHistoryPage(safePage-1)}>上一页</button><span>{safePage+1} / {pageCount} · {tasks.length} 个任务</span><button disabled={safePage+1>=pageCount} onClick={()=>setHistoryPage(safePage+1)}>下一页</button></div>}
      </>}
    </>
  );
}
