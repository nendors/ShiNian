import React, { lazy, Suspense, useEffect, useMemo, useState } from 'react';
const SmartFolderPanel=lazy(()=>import('./SmartFolderPanel.jsx').then(m=>({default:m.SmartFolderPanel})));
const RuleSyncPanel=lazy(()=>import('./RuleSyncPanel.jsx').then(m=>({default:m.RuleSyncPanel})));
const IncrementalSyncPanel=lazy(()=>import('./IncrementalSyncPanel.jsx').then(m=>({default:m.IncrementalSyncPanel})));
const RemoteProfilePanel=lazy(()=>import('./RemoteProfilePanel.jsx').then(m=>({default:m.RemoteProfilePanel})));

const GROUPING_LABELS = { year: '归档年份', month: '归档年月', extension: '扩展名', custom: '自定义模板' };
const ACTION_LABELS = { move: '移动', copy: '复制', trash: '移入回收站',ignore:'忽略',continue:'继续匹配',rename:'原地重命名' };

export function RulesTab({
  state,
  visible=true,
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
  onPauseWatchRoot,
  onRuleSyncState,
  onRuleSyncMessage,
  onPreview,
  onPreviewRule,
  onRunNow,
}) {
  const [toolsOpen,setToolsOpen]=useState(false),[toolsVisited,setToolsVisited]=useState(false);
  const [query,setQuery]=useState('');
  const [filter,setFilter]=useState('all');
  const [page,setPage]=useState(0);
  const pageSize=12;
  const visibleRules=useMemo(()=>{const needle=query.trim().toLowerCase();return state.rules.map((rule,index)=>({rule,index})).filter(({rule})=>(filter==='all'||(filter==='enabled'&&rule.enabled)||(filter==='disabled'&&!rule.enabled)||(filter==='missing'&&!rule.sources?.length))&&(!needle||[rule.name,rule.destination,...(rule.sources||[])].join(' ').toLowerCase().includes(needle)));},[state.rules,filter,query]);
  const pages=Math.max(1,Math.ceil(visibleRules.length/pageSize));
  const safePage=Math.min(page,pages-1);
  // Commit the filter and its page reset in one user event, not a second render.
  const changeQuery=value=>{setQuery(value);setPage(0);};
  const changeFilter=value=>{setFilter(value);setPage(0);};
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
    <div className="rules-workspace">
      <div className="section-head">
        <div>
          <h2>规则列表</h2>
          <p>每条规则配置自己的来源文件夹、匹配条件与去向；同一来源默认按从上到下第一条匹配规则处理，可明确允许复制成功后继续匹配。可单独暂停来源，涵盖子目录、计划与重试，正在完成的事务不强行中断。</p>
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
            <button id="diagnoseRules" onClick={onOpenDiagnose}>规则状态诊断</button>
          </div>
        </div>
      </article>

      <div className="rule-search-bar">
        <input type="search" aria-label="搜索规则" placeholder="搜索规则名称、来源或去向" value={query} onChange={e=>changeQuery(e.target.value)}/>
        <select aria-label="筛选规则状态" value={filter} onChange={e=>changeFilter(e.target.value)}><option value="all">全部状态</option><option value="enabled">启用</option><option value="disabled">停用</option><option value="missing">未设置来源</option></select>
        <span role="status">{visibleRules.length} / {state.rules.length} 条</span>
      </div>
      <div id="ruleList">
        {visibleRules.length===0&&<div className="panel empty">没有符合条件的规则</div>}
        {visibleRules.slice(safePage*pageSize,(safePage+1)*pageSize).map(({rule:r,index:i}) => {
          const keywordPreview = (r.keywords || []).slice(0, 8).map(k => (typeof k === 'string' ? k : k.name)).join('、')
            + (r.keywords?.length > 8 ? ' 等 ' + r.keywords.length + ' 类' : '');
          const kindLabel = r.kind === 'any' ? '所有项目' : r.kind === 'file' ? '文件' : '文件夹';
          const actionLabel = ACTION_LABELS[r.action] || '移动';
          const destSummary = r.action === 'rename' ? '原目录（不归档）' : r.action === 'ignore' ? '保留原件' : r.action === 'continue' ? '不执行，继续匹配' : r.action === 'trash' ? '系统回收站' : (r.destination || state.destination || '来源目录内');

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
                  const paused=(state.pausedWatchRoots||[]).includes(folder);
                  const excl = state.watchExclusions?.[folder];
                  const exclCount = (excl?.names?.length || 0) + (excl?.patterns?.length || 0);
                  return (
                    <div key={folder} className="watch-item">
                      <span>{`来源：${folder}${exclCount ? ` · ${exclCount} 条排除规则` : ''}${paused?' · 已暂停':''}`}</span><button type="button" className="btn-sm" onClick={()=>onPauseWatchRoot(folder,!paused)}>{paused?'恢复来源':'暂停来源'}</button>
                    </div>
                  );
                })}
                {!r.sources?.length && <p>尚未设置来源文件夹，不会自动运行</p>}
              </div>
              <p>{'去向：' + destSummary}</p>
              {r.workflowVersion===1&&<p>{'有序动作链：主动作 + '+(r.workflow?.length||0)+' 个后续动作'}</p>}{r.continueAfterCopy&&<p>普通复制完成后继续匹配余下规则</p>}
              {!['trash','ignore','continue','rename'].includes(r.action) && <p>{'年份关键词：' + (keywordPreview || '未设置')}</p>}
              <p>
                {`${r.conditionVersion === 2 ? '复合条件树 ('+({all:'AND',any:'OR',none:'NONE'}[r.conditionTree?.op] || '未知')+') · ' : r.matchMode === 'any' ? '任一条件 · ' : ''}${r.conditionVersion === 2 ? '已配置嵌套条件' : kindLabel}${r.contains ? ' · 名称包含 ' + r.contains : ''}${r.notContains ? ' · 不包含 ' + r.notContains : ''}${r.nameRegex ? ' · 正则 /' + r.nameRegex + '/' : ''}${r.extension ? ' · ' + r.extension : ''}${r.contentContains ? ' · 内容包含 ' + r.contentContains : ''}${Number(r.age) ? ` · ${r.ageType === 'created' ? '创建' : '修改'}超过 ${r.age} 天` : ''}${Number(r.minSizeMB) ? ` · ≥${r.minSizeMB}MB` : ''}${Number(r.maxSizeMB) ? ` · ≤${r.maxSizeMB}MB` : ''} → ${actionLabel}${['trash','ignore','continue','rename'].includes(r.action) ? '' : ' / ' + (GROUPING_LABELS[r.grouping] || '归档年份')}${r.renameTemplate ? ' · 重命名' : ''}${r.cleanNumberSuffix&&!r.renameTemplate ? ' · 清理末尾编号' : ''}${r.recursive ? (Number(r.maxDepth) > 0 ? ` · 递归 ${r.maxDepth} 层` : ' · 递归全部文件') : ''}${r.recursive && r.pruneEmptyDirs ? ' · 清理空目录' : ''}${r.script ? ' · 执行脚本' : ''}${state.tagsAvailable && r.tags?.length ? ' · Finder 标签 ' + r.tags.join('、') : ''}`}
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

      {pages>1&&<div className="preview-pager"><button disabled={safePage===0} onClick={()=>setPage(safePage-1)}>上一页</button><span>{safePage+1} / {pages}</span><button disabled={safePage+1>=pages} onClick={()=>setPage(safePage+1)}>下一页</button></div>}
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
      {state.developerMode&&<section className="rules-tools" aria-labelledby="rulesToolsHeading">
        <div className="row"><div><h2 id="rulesToolsHeading">兼容工具</h2><small>仅已有或特殊用途需要；普通整理不依赖这些功能。</small></div><button type="button" aria-expanded={toolsOpen} onClick={()=>{setToolsVisited(true);setToolsOpen(v=>!v);}}>{toolsOpen?'收起兼容工具':'打开兼容工具'}</button></div>
        {toolsVisited&&<div className="compat-tools-content" hidden={!toolsOpen}><Suspense fallback={<p role="status">正在加载兼容工具…</p>}>
          <SmartFolderPanel/>
          <RemoteProfilePanel onMessage={onRuleSyncMessage}/>
          <IncrementalSyncPanel active={toolsOpen&&visible} onMessage={onRuleSyncMessage}/>
          <RuleSyncPanel onState={onRuleSyncState} onMessage={onRuleSyncMessage}/>
        </Suspense></div>}
      </section>}
    </div>
  );
}
