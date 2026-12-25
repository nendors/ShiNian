import React, { useEffect, useState } from 'react';

const GROUPING_LABELS = { year: '归档年份', month: '归档年月', extension: '扩展名', custom: '自定义模板' };
const ACTION_LABELS = { move: '移动', copy: '复制', trash: '移入回收站' };

export function RulesTab({
  hidden,
  state,
  previewPending,
  onNewRule,
  onEditRule,
  onDuplicateRule,
  onRunRule,
  onToggleRule,
  onMoveRuleUp,
  onMoveRuleDown,
  onDeleteRule,
  onOpenDiagnose,
  onExportRules,
  onImportRules,
  onSaveSchedule,
  onTogglePause,
  onPreview,
  onPreviewRule,
  onRunNow,
}) {
  const [scheduleMode, setScheduleMode] = useState(state.schedule?.mode || 'realtime');
  const [scheduleMinutes, setScheduleMinutes] = useState(state.schedule?.minutes || 30);
  const [scheduleTime, setScheduleTime] = useState(state.schedule?.time || '09:00');

  useEffect(() => {
    setScheduleMode(state.schedule?.mode || 'realtime');
    setScheduleMinutes(state.schedule?.minutes || 30);
    setScheduleTime(state.schedule?.time || '09:00');
  }, [state.schedule?.mode, state.schedule?.minutes, state.schedule?.time]);

  const scheduleStatus = state.lastScheduleError
    ? '上次计划失败：' + state.lastScheduleError
    : state.lastScheduleRun
      ? '上次计划执行或设置：' + new Date(state.lastScheduleRun).toLocaleString()
      : '计划尚未运行';

  return (
    <section id="rules" className={`tab${hidden ? ' hidden' : ''}`}>
      <div className="section-head">
        <div>
          <h2>为每一类文件，找到归处</h2>
          <p>每条规则配置自己的来源文件夹、匹配条件与去向；同一来源按从上到下第一条匹配规则处理。</p>
        </div>
        <div className="actions">
          <button id="newRule" className="primary" onClick={onNewRule}>＋ 新建规则</button>
        </div>
      </div>

      <article className="panel watches watches-top">
        <div className="row">
          <div>
            <h3>自动整理</h3>
            <p>{`在每条规则内添加来源文件夹；文件稳定 ${state.stableSeconds ?? 10} 秒后匹配规则。`}</p>
          </div>
          <div className="watch-actions">
            <button id="pause" className="primary" onClick={onTogglePause}>
              {state.paused ? '启用自动整理' : '暂停自动整理'}
            </button>
            <button id="preview" onClick={onPreview}>
              {previewPending ? '查看预览进度' : '预览规则'}
            </button>
            <button id="run" onClick={onRunNow}>立即运行</button>
          </div>
        </div>
      </article>

      <div id="ruleList">
        {state.rules.map((r, i) => {
          const keywordPreview = (r.keywords || []).slice(0, 8).map(k => (typeof k === 'string' ? k : k.name)).join('、')
            + (r.keywords?.length > 8 ? ' 等 ' + r.keywords.length + ' 类' : '');
          const kindLabel = r.kind === 'any' ? '所有项目' : r.kind === 'file' ? '文件' : '文件夹';
          const actionLabel = ACTION_LABELS[r.action] || '移动';
          const destSummary = r.action === 'trash' ? '系统回收站' : (r.destination || state.destination || '来源目录内');

          return (
            <article key={r.id || i} className="rule-card">
              <div className="rule-card-head">
                <span className="priority-badge">{`#${i + 1}`}</span>
                <strong>{r.name}</strong>
                <button
                  type="button"
                  className={`status-pill${r.enabled ? ' is-on' : ' is-off'}`}
                  onClick={() => onToggleRule(i)}
                >
                  {r.enabled ? '● 已启用' : '○ 已停用'}
                </button>
              </div>
              <div className="rule-source-list">
                {(r.sources || []).map(folder => {
                  const excl = state.watchExclusions?.[folder];
                  const exclCount = (excl?.names?.length || 0) + (excl?.patterns?.length || 0);
                  return (
                    <div key={folder} className="watch-item">
                      <span>{`来源：${folder}${exclCount ? ` · ${exclCount} 条排除规则` : ''}`}</span>
                    </div>
                  );
                })}
                {!r.sources?.length && <p>尚未设置来源文件夹，不会自动运行</p>}
              </div>
              <p>{'去向：' + destSummary}</p>
              {r.action !== 'trash' && <p>{'年份关键词：' + (keywordPreview || '未设置')}</p>}
              <p>
                {`${r.matchMode === 'any' ? '任一条件 · ' : ''}${kindLabel}${r.contains ? ' · 名称包含 ' + r.contains : ''}${r.notContains ? ' · 不包含 ' + r.notContains : ''}${r.nameRegex ? ' · 正则 /' + r.nameRegex + '/' : ''}${r.extension ? ' · ' + r.extension : ''}${r.contentContains ? ' · 内容包含 ' + r.contentContains : ''}${Number(r.age) ? ` · ${r.ageType === 'created' ? '创建' : '修改'}超过 ${r.age} 天` : ''}${Number(r.minSizeMB) ? ` · ≥${r.minSizeMB}MB` : ''}${Number(r.maxSizeMB) ? ` · ≤${r.maxSizeMB}MB` : ''} → ${actionLabel}${r.action === 'trash' ? '' : ' / ' + (GROUPING_LABELS[r.grouping] || '归档年份')}${r.renameTemplate ? ' · 重命名' : ''}${r.recursive ? (Number(r.maxDepth) > 0 ? ` · 递归 ${r.maxDepth} 层` : ' · 递归全部文件') : ''}${r.recursive && r.pruneEmptyDirs ? ' · 清理空目录' : ''}${r.script ? ' · 执行脚本' : ''}${state.tagsAvailable && r.tags?.length ? ' · Finder 标签 ' + r.tags.join('、') : ''}`}
              </p>
              <div className="row rule-card-footer">
                <div className="rule-btn-group">
                  <button type="button" className="btn-icon" title="上移优先级" disabled={i === 0} onClick={() => onMoveRuleUp(i)}>↑</button>
                  <button type="button" className="btn-icon" title="下移优先级" disabled={i === state.rules.length - 1} onClick={() => onMoveRuleDown(i)}>↓</button>
                  <button type="button" className="btn-sm btn-ghost" title="复制规则" onClick={() => onDuplicateRule(r)}>复制</button>
                  <button type="button" className="btn-sm btn-ghost" title="只读预览此规则" disabled={!r.enabled || !r.sources?.length || previewPending} onClick={() => onPreviewRule(r.id)}>预览</button>
                  <button type="button" className="btn-sm btn-soft" title="仅运行此规则" disabled={!r.enabled || !r.sources?.length} onClick={() => onRunRule(r.id)}>运行</button>
                </div>
                <div className="rule-btn-group">
                  <button type="button" className="btn-sm btn-ghost" onClick={() => onEditRule(r)}>编辑</button>
                  <button type="button" className="btn-sm btn-danger" onClick={() => onDeleteRule(i)}>删除</button>
                </div>
              </div>
            </article>
          );
        })}
      </div>

      <div id="automationControls">
        <article className="panel schedule-panel">
          <h3>运行计划</h3>
          <div className="form-grid">
            <label>
              触发方式
              <select id="scheduleMode" value={scheduleMode} onChange={e => setScheduleMode(e.target.value)}>
                <option value="realtime">实时监控</option>
                <option value="interval">固定间隔</option>
                <option value="daily">每天指定时间</option>
              </select>
            </label>
            <label id="intervalField" hidden={scheduleMode !== 'interval'}>
              间隔（分钟）
              <input
                id="scheduleMinutes"
                type="number"
                min="1"
                max="10080"
                value={scheduleMinutes}
                onChange={e => setScheduleMinutes(Number(e.target.value))}
              />
            </label>
            <label id="dailyField" hidden={scheduleMode !== 'daily'}>
              本机时间
              <input
                id="scheduleTime"
                type="time"
                value={scheduleTime}
                onChange={e => setScheduleTime(e.target.value)}
              />
            </label>
          </div>
          <div className="actions">
            <button
              id="saveSchedule"
              onClick={() => onSaveSchedule({ mode: scheduleMode, minutes: Number(scheduleMinutes), time: scheduleTime })}
            >
              保存运行计划
            </button>
          </div>
          <p id="scheduleStatus">{scheduleStatus}</p>
          <small>仅在自动整理已启用且应用运行时执行。电脑睡眠或退出期间不会运行，恢复后补执行一次到期计划。</small>
        </article>
      </div>
    </section>
  );
}
