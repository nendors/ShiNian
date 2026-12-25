import React, { useState } from 'react';
import { ActivityHeatmap } from './ActivityHeatmap.jsx';
import { BookCarrier } from './BookCarrier.jsx';

export function OverviewTab({
  hidden,
  state,
  taskState,
  message,
  activityDay,
  onSelectActivityDay,
  onDropFiles,
  onPickDestination,
  onResetDestination,
}) {
  const [dragging, setDragging] = useState(false);

  const count = state.history.filter(h => (h.target || h.trashed) && !h.error && !h.skipped && !h.undoneAt).length;
  const busy = Boolean(taskState?.busy);
  const activePhase = taskState?.tasks?.find(t => t.state === 'running')?.progress?.phase;
  const isVerifying = activePhase === 'verification' || /检查重复|核验/.test(message || '');

  const dropTitle = dragging
    ? '松开即可开始整理'
    : busy
      ? `${taskState.active || '正在整理'}…`
      : '拖进来，整理好。';

  const dropDetail = dragging
    ? '将按文件年份自动归档，文件夹保持完整'
    : busy
      ? (message || '正在处理中，可继续拖入文件加入队列')
      : null;

  const dropPill = dragging
    ? '松手加入处理队列'
    : busy
      ? (taskState.waiting ? `整理中 · 排队 ${taskState.waiting} 项` : '整理中 · 可继续拖入排队')
      : (message && message !== '准备就绪' ? message : '准备就绪 · 昨日 / 今日 / 明日');

  return (
    <section id="overview" className={`tab${hidden ? ' hidden' : ''}`}>
      <div
        id="drop"
        className={`drop${dragging ? ' drag' : ''}${busy && !dragging ? ' processing' : ''}`}
        onDragOver={e => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={e => {
          e.preventDefault();
          setDragging(false);
          onDropFiles(Array.from(e.dataTransfer.files));
        }}
      >
        {busy && !dragging ? (
          <BookCarrier width={144} height={52} mode={isVerifying ? 'verify' : 'carry'} />
        ) : (
          <span className="drop-icon">↧</span>
        )}
        <h2>{dropTitle}</h2>
        <p>
          {dropDetail ?? (
            <>
              将文件或文件夹拖放至此<br />按归档年份自动归档，文件夹保持完整
            </>
          )}
        </p>
        <span className="pill" role="status">{dropPill}</span>
        {busy && !dragging && (
          <div className="drop-progress" aria-hidden="true">
            <i />
          </div>
        )}
      </div>

      <div className="stats">
        <article><small>已完成整理</small><strong id="count">{count}</strong><span>{`最近 ${state.historyLimit ?? 300} 条活动内`}</span></article>
        <article><small>监控文件夹</small><strong id="watchCount">{state.watches.length}</strong><span>持续关注文件变化</span></article>
        <article><small>自动化状态</small><strong id="status">{state.paused ? '已暂停' : '运行中'}</strong><span>随时掌控整理节奏</span></article>
      </div>

      <ActivityHeatmap history={state.history} selected={activityDay} onSelect={onSelectActivityDay} />

      <article className="panel">
        <h3>归档位置 <span>DESTINATION</span></h3>
        <p id="destination" className="path">{state.destination || '原文件所在目录（默认）'}</p>
        <div className="actions">
          <button id="destinationPick" onClick={onPickDestination}>选择目录</button>
          <button id="destinationReset" onClick={onResetDestination}>恢复默认</button>
        </div>
        <small>拖放始终按文件日期归档；监控目录按规则处理。</small>
      </article>
    </section>
  );
}
