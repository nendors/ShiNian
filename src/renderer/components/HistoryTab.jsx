import React, { useEffect, useState } from 'react';
import { useBackend } from '../backend.jsx';
import HistoryModel from '../../shared/task-history.js';
import RenameCandidates from '../../shared/rename-candidates.js';

function HistoryItemCard({ h, autoRetry, onUndo, onRename, onRetryVerification, onDeleteExhaustedRetry, onReview }) {
  const backend = useBackend();
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState('');
  const [renameBusy, setRenameBusy] = useState(false);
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
                : h.trashed
                  ? '已移入回收站'
                  : h.action === 'copy'
                    ? '已复制'
                    : '已归档';

  const dateLabel = h.dateSource === 'filename'
    ? '名称年份优先'
    : h.dateSource === 'exif'
      ? '使用照片拍摄日期'
      : h.dateSource === 'modified'
        ? '使用较早的修改日期'
        : h.dateSource === 'created'
          ? '使用创建日期'
          : '历史日期记录';

  const canOpen = Boolean((h.replacement || h.target) && !h.error && !h.skipped);
  const canUndo = Boolean(h.undoFingerprint && !h.undoneAt && !h.replacedAt && !h.error && !h.skipped);
  const canRename = Boolean(h.target && !h.error && !h.skipped && !h.undoneAt && !h.replacedAt && !h.trashed);
  const canDeleteRetry = HistoryModel.canDeleteRetry(h);
  const currentBaseName = h.target ? h.target.split(/[\\/]/).pop() : '';

  return (
    <div
      className={`history-item ${h.error ? 'error' : h.skipped || h.undoneAt ? '' : 'success'}`}
      onClick={canOpen ? () => backend.open(h.replacement || (h.undoneAt && h.action === 'move' ? h.source : h.target)) : undefined}
    >
      <strong>{statusLabel}</strong>
      <p>{h.source}</p>
      <p>{h.resolution || h.error || h.skipped || (h.trashed ? '→ 系统回收站' : '→ ' + h.target)}</p>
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
      {h.retainedTarget && <p>{'保留的副本：' + h.retainedTarget}</p>}
      {h.cleanupWarning && <p>{h.cleanupWarning}</p>}
      {h.fastMove && <p>同一磁盘分区，已直接移动，未复制数据</p>}
      {h.date && <p>{`归档日期：${new Date(h.date).toLocaleDateString()} · ${dateLabel}`}</p>}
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
          {h.verificationPending && !h.resolvedAt && (
            <button className="btn-sm" onClick={e => { e.stopPropagation(); onRetryVerification(h.id); }}>重试核验</button>
          )}
          {canDeleteRetry && (
            <button type="button" className="btn-sm btn-danger" onClick={e => { e.stopPropagation(); onDeleteExhaustedRetry(h.id); }}>删除重试记录</button>
          )}
          {h.duplicates?.length > 0 && h.skipped && !h.resolvedAt && (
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
      {h.recycledDuplicates?.length > 0 && (
        <p>{`已回收 ${h.recycledDuplicates.length} 个旧重复副本（可从系统回收站恢复）`}</p>
      )}
      {(h.replacementWarnings || []).map((warning, idx) => (
        <p key={idx}>{`旧副本保留：${warning.file} · ${warning.reason}`}</p>
      ))}
      {h.undoUnavailable && <p>{'无法生成撤销核验信息：' + h.undoUnavailable}</p>}
      {h.scriptError && <p>{'归档后脚本失败：' + h.scriptError}</p>}
      {h.scriptResult && <p>{'脚本执行完成：' + (h.scriptResult.stdout || h.scriptResult.stderr || '无输出')}</p>}
      {h.tagError && <p>{'Finder 标签写入失败：' + h.tagError}</p>}
      {h.undoTagError && <p>{'文件已恢复，但 Finder 标签恢复失败：' + h.undoTagError}</p>}
      {h.tagsAfter && <p>{'Finder 标签：' + h.tagsAfter.join('、')}</p>}
    </div>
  );
}

function TaskHistoryGroup({ task, query, expandAll, autoRetry, onUndo, onUndoTask, onRename, onBatchRename, onRetryVerification, onDeleteExhaustedRetry, onReview }) {
  const [expanded, setExpanded] = useState(Boolean(query || expandAll));

  useEffect(() => {
    if (query) setExpanded(true);
    else if (expandAll !== null) setExpanded(expandAll);
  }, [query, expandAll]);

  const counts = task.summary;
  const undoableCount = task.id === 'legacy' ? 0 : task.items.filter(
    h => h.undoFingerprint && !h.undoneAt && !h.replacedAt && !h.error && !h.skipped,
  ).length;
  const total = task.savedSummary?.total ?? counts.total;
  const renamableItems = task.visible.filter(
    h => h.target && !h.error && !h.skipped && !h.undoneAt && !h.replacedAt && !h.trashed,
  );
  const suggestedRenameCount = renamableItems.length >= 2
    ? RenameCandidates.analyzeRenameCandidates(renamableItems).filter(entry => entry.needsRename).length
    : 0;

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
        {expanded && task.visible.map((h, index) => (
          <HistoryItemCard
            key={h.id || `${h.source}-${index}`}
            h={h}
            autoRetry={autoRetry}
            onUndo={onUndo}
            onRename={onRename}
            onRetryVerification={onRetryVerification}
            onDeleteExhaustedRetry={onDeleteExhaustedRetry}
            onReview={onReview}
          />
        ))}
      </details>
    </article>
  );
}

export function HistoryTab({
  hidden,
  state,
  taskState,
  recognition,
  activityDay,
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
  onUndoTask,
}) {
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [expandAll, setExpandAll] = useState(null);
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!taskState?.busy) return;
    const timer = setInterval(() => setTick(t => t + 1), 1000);
    return () => clearInterval(timer);
  }, [taskState?.busy]);

  const historyLimit = state.historyLimit ?? 300;
  const pendingCount = HistoryModel.pending(state.history).length;
  const retryActive = retryPendingBusy || Boolean(taskState?.tasks?.some(t => t.label === '重新处理待办'));
  const trimmedQuery = query.trim();
  const tasks = HistoryModel.group(state.history, filter, trimmedQuery, activityDay);

  const filterCounts = {
    all: state.history.filter(i => !i.taskOnly).length,
    todo: pendingCount,
    review: state.history.filter(i => !i.taskOnly && HistoryModel.matches(i, 'review')).length,
    error: state.history.filter(i => !i.taskOnly && HistoryModel.matches(i, 'error')).length,
    success: state.history.filter(i => !i.taskOnly && HistoryModel.matches(i, 'success')).length,
    undone: state.history.filter(i => !i.taskOnly && HistoryModel.matches(i, 'undone')).length,
  };

  const recognitionText = recognition.stopping
    ? `正在停止内容识别进程，等待系统释放 · 排队 ${recognition.waiting} 项`
    : recognition.active
      ? `${recognition.active.prefetch ? '正在预识别' : '正在按规则识别'}：${recognition.active.file} · 等待 ${recognition.waiting} 项`
      : `内容识别空闲${recognition.waiting ? ' · 等待 ' + recognition.waiting + ' 项' : ''}`;

  return (
    <section id="history" className={`tab${hidden ? ' hidden' : ''}`}>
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
          <h2>整理结果与待办</h2>
          <p>{`按任务汇总，展开查看文件明细；保留最近 ${historyLimit} 项明细。`}</p>
        </div>
        <button id="retryPending" className="primary" disabled={retryActive || !pendingCount} onClick={onRetryPending}>
          {retryActive ? '正在重新处理待办…' : `一键重新处理待办（${pendingCount}）`}
        </button>
      </div>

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
        {trimmedQuery ? `找到 ${tasks.reduce((n, task) => n + task.visible.length, 0)} 条记录，分属 ${tasks.length} 个任务（最近 ${historyLimit} 项明细内）` : ''}
      </p>

      <div id="historyList">
        {!tasks.length ? (
          <div className="empty">暂无符合条件的记录</div>
        ) : (
          tasks.map(task => (
            <TaskHistoryGroup
              key={task.id}
              task={task}
              query={trimmedQuery}
              expandAll={expandAll}
              autoRetry={state.autoRetry}
              onUndo={onUndo}
              onRename={onRename}
              onBatchRename={onBatchRename}
              onRetryVerification={onRetryVerification}
              onDeleteExhaustedRetry={onDeleteExhaustedRetry}
              onReview={onReview}
              onUndoTask={onUndoTask}
            />
          ))
        )}
      </div>
    </section>
  );
}
