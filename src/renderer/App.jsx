import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useBackend } from './backend.jsx';
import HistoryModel from '../shared/task-history.js';
import { OverviewTab } from './components/OverviewTab.jsx';
import { GraphTab } from './components/GraphTab.jsx';
import { RulesTab } from './components/RulesTab.jsx';
import { HistoryTab } from './components/HistoryTab.jsx';
import { SettingsTab } from './components/SettingsTab.jsx';
import { DeveloperTab } from './components/DeveloperTab.jsx';
import {ReviewWorkbench} from './components/ReviewWorkbench.jsx';
import {ManualReviewCenter,ManualReviewNav,MANUAL_TABS} from './components/ManualReviewCenter.jsx';
import { RecoveryTab } from './components/RecoveryTab.jsx';
import { RuleEditorDialog } from './components/RuleEditorDialog.jsx';
import { WatchExclusionsDialog } from './components/WatchExclusionsDialog.jsx';
import { PreviewDialog } from './components/PreviewDialog.jsx';
import { DuplicateDialog } from './components/DuplicateDialog.jsx';
import { DiagnoseDialog } from './components/DiagnoseDialog.jsx';
import { BatchRenameDialog } from './components/BatchRenameDialog.jsx';

const PAGES = {
  overview: ['整理工作台', '查看监控、待办和整理状态；从文件或规则开始。'],
  graph: ['文件关系图', '生成随目录携带的离线文件浏览与关联图。'],
  rules: ['自动化规则', '管理匹配条件、动作、运行顺序及来源范围。'],
  manual: ['人工处理中心','集中核验待办、命名、版本、恢复；优先告诉你下一步。'],
  'manual-pending': ['人工处理中心 · 失败与待办','查看失败原因、重试、关闭失效记录与连续失败待办。'],
  history: ['活动记录', '核实重复、查看失败原因、撤销已完成的整理。'],
  versions: ['文件整理','统一整理名称、比较版本，保留明确选定的文件。'],
  names: ['文件整理','统一整理名称、比较版本，保留明确选定的文件。'],
  recovery: ['恢复中心', '核验事务登记和保留数据，安全定位恢复资料。'],
  settings: ['应用设置', '外观与系统启动偏好。'],
  developer: ['开发者模式', '底层日期策略、后台调度、单文件诊断与运行态信息。'],
};

function NavIcon({id}) {
  const shapes={graph:<><circle cx="12" cy="5" r="3"/><circle cx="5" cy="18" r="3"/><circle cx="19" cy="18" r="3"/><path d="m10 8-4 7m8-7 4 7M8 18h8"/></>,manual:<><rect x="3" y="3" width="18" height="18" rx="3"/><path d="m7 12 3 3 7-7"/></>,overview:<><rect x="3" y="3" width="18" height="18" rx="3"/><path d="M3 10h18M10 10v11"/></>,rules:<><path d="M5 6h14M5 12h14M5 18h14"/><circle cx="9" cy="6" r="2" fill="var(--ui-surface)"/><circle cx="15" cy="12" r="2" fill="var(--ui-surface)"/><circle cx="10" cy="18" r="2" fill="var(--ui-surface)"/></>,history:<><circle cx="12" cy="12" r="9"/><path d="M12 7v5l4 2"/></>,versions:<><rect x="7" y="7" width="13" height="13" rx="2"/><path d="M4 16V4h12M10 12h7M10 16h7"/></>,names:<><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 9h8M8 13h8M8 17h4"/></>,recovery:<><path d="M4 12a8 8 0 1 1 3 6M4 12V5m0 7h7"/></>,settings:<><circle cx="12" cy="12" r="3"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2.2 2.2m9.6 9.6L19 19M19 5l-2.2 2.2m-9.6 9.6L5 19"/></>,developer:<><path d="m9 6-6 6 6 6m6-12 6 6-6 6m-2-14-2 16"/></>};
  return <svg className="nav-icon" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{shapes[id]}</svg>;
}
const EMPTY_STATE = {
  theme: 'system',
  schedule: { mode: 'realtime', minutes: 30, time: '09:00' },
  destination: '',
  keywords: [],
  paused: true,
  watches: [],
  rules: [],
  history: [],
  datePolicy: { enabled: true, includeFolders: true, fixModified: false },
};

export function App() {
  const backend = useBackend();
  const [state, setState] = useState(EMPTY_STATE);
  const [appVersion,setAppVersion]=useState(null);
  const [loaded, setLoaded] = useState(false);
  const [tab, setTab] = useState('overview');
  const [message, setMessage] = useState('准备就绪');
  const [taskState, setTaskState] = useState(null);
  const [recognition, setRecognition] = useState({ active: null, waiting: 0, stopping: false });
  const [activityDay, setActivityDay] = useState('');
  const [historyView,setHistoryView]=useState({filter:'all',request:0});
  const [retryPendingBusy, setRetryPendingBusy] = useState(false);

  const [editingRule, setEditingRule] = useState(null);
  const [exclusionFolder, setExclusionFolder] = useState(null);
  const [duplicateItem, setDuplicateItem] = useState(null);
  const [diagnoseOpen, setDiagnoseOpen] = useState(false);
  const [batchRenameTask, setBatchRenameTask] = useState(null);

  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewPending, setPreviewPending] = useState(false);
  const [previewStatus, setPreviewStatus] = useState('');
  const [previewItems, setPreviewItems] = useState([]);
  const [previewScope, setPreviewScope] = useState(null);

  const previewPendingRef = useRef(false);
  const activeTaskRef = useRef(null);
  const devClickRef = useRef({ count: 0, lastAt: 0 });

  const act = useCallback(async fn => {
    try {
      return await fn();
    } catch (e) {
      setMessage(e.message);
    }
  }, []);

  const saveState = useCallback(async next => {
    const saved = await backend.save(next);
    setState(saved);
    return saved;
  }, [backend]);

  const handleResults = useCallback(items => {
    const cleaned = items.filter(x => x.missingSource).length;
    const activeItems = items.filter(x => !x.missingSource);
    const failed = activeItems.filter(x => x.error).length;
    const summary = `处理 ${items.length} 项，成功 ${activeItems.filter(x => (x.target || x.trashed) && !x.error && !x.skipped).length} 项，待重试 ${activeItems.filter(x => x.verificationPending).length} 项，待核实 ${activeItems.filter(x => x.duplicates && x.skipped).length} 项，待回收 ${activeItems.reduce((n,x)=>n+(x.pendingTrash?1:0)+(x.pendingRecycle?.length||0),0)} 项，失败 ${failed} 项`;
    setMessage(cleaned ? `${summary}（已关闭 ${cleaned} 项失效待办，历史保留）` : summary);
    const duplicate = activeItems.find(x => x.duplicates?.length && x.skipped);
    if (duplicate) setDuplicateItem(duplicate);
  }, []);

  useEffect(()=>{let alive=true;backend.publicReleaseInfo().then(info=>{if(alive&&typeof info?.current==='string')setAppVersion(info.current);}).catch(()=>{});return()=>{alive=false;};},[backend]);

  // Apply an acknowledged preference before the next paint. Only system
  // mode listens for OS changes; explicit themes cannot be overwritten by an
  // older media-query notification while the renderer is switching modes.
  useLayoutEffect(() => {
    const mode = state?.theme || 'system';
    if (mode !== 'system') {
      document.documentElement.dataset.theme = mode;
      return;
    }
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const applyTheme = () => {
      document.documentElement.dataset.theme = media.matches ? 'dark' : 'light';
    };
    applyTheme();
    media.addEventListener('change', applyTheme);
    return () => media.removeEventListener('change', applyTheme);
  }, [state?.theme]);

  useEffect(() => {
    if (state.configWarning) setMessage(state.configWarning);
    else if (state.indexError) setMessage('重复索引暂不可用：' + state.indexError + '；文件会保留，稍后可重试');
  }, [state.configWarning, state.indexError]);

  useEffect(() => {
    const offState = backend.onState(next => { setState(next); setLoaded(true); });
    const offTasks = backend.onTasks(next => {
      setTaskState(next);
      activeTaskRef.current = next.active;
      if (previewPendingRef.current) {
        setPreviewStatus(
          next.active === '预览规则'
            ? '正在扫描并核验规则，请稍候…'
            : next.busy
              ? `预览已排队，等待「${next.active || '当前任务'}」完成…`
              : '正在准备预览…',
        );
      }
    });
    const offProgress = backend.onProgress(text => {
      setMessage(text);
      if (previewPendingRef.current && activeTaskRef.current === '预览规则') setPreviewStatus(text);
    });
    const offRecognition = backend.onRecognition(setRecognition);

    backend.state().then(next => { setState(next); setLoaded(true); }).catch(e => setMessage(e.message));
    backend.tasks().then(next => { setTaskState(next); activeTaskRef.current = next.active; }).catch(e => setMessage(e.message));
    backend.recognition().then(setRecognition).catch(e => setMessage(e.message));

    const prevent = e => e.preventDefault();
    window.addEventListener('dragover', prevent);
    window.addEventListener('drop', prevent);
    return () => {
      offState?.();
      offTasks?.();
      offProgress?.();
      offRecognition?.();
      window.removeEventListener('dragover', prevent);
      window.removeEventListener('drop', prevent);
    };
  }, [backend]);

  const handlePreview = useCallback(async (ruleId = null) => {
    setPreviewOpen(true);
    if (previewPendingRef.current) return;
    setPreviewItems([]);
    setPreviewScope(ruleId);
    if (!loaded) {
      setPreviewStatus('设置尚在加载，请稍后重新点击预览。');
      return;
    }
    if (!state.watches.length || (ruleId && !state.rules.some(r => r.id === ruleId && r.enabled && r.sources?.length))) {
      setPreviewStatus('尚未添加有效来源，请编辑自动化规则添加来源文件夹并启用规则。');
      return;
    }

    previewPendingRef.current = true;
    setPreviewPending(true);
    setPreviewStatus(
      taskState?.active === '预览规则'
        ? '正在扫描并核验规则，请稍候…'
        : taskState?.busy
          ? `预览已排队，等待「${taskState.active || '当前任务'}」完成…`
          : '正在准备预览…',
    );
    try {
      const items = await backend.scan(true, ruleId);
      setPreviewItems(items);
      setPreviewStatus(items.length ? `预览完成，共 ${items.length} 项；文件未移动。` : '没有可处理项目：监控目录为空，或项目已被排除。');
    } catch (error) {
      setPreviewStatus('预览失败：' + error.message);
      setMessage('预览失败，请查看预览窗口中的原因。');
    } finally {
      previewPendingRef.current = false;
      setPreviewPending(false);
    }
  }, [backend, loaded, state.watches, state.rules, taskState]);

  const savePreferences = useCallback(async prefs => {
    try {
      const next = await backend.preferences(prefs);
      setState(next);
      setMessage('应用设置已保存');
      return next;
    } catch (e) {
      setMessage(e.message);
      try { setState(await backend.state()); } catch {}
    }
  }, [backend]);

  const toggleDeveloperMode = useCallback(async enabled => {
    const next = await savePreferences({ developerMode: enabled });
    if (next) {
      setTab(enabled ? 'developer' : 'settings');
      setMessage(enabled ? '已进入开发者模式（Ctrl+Shift+D 可随时切换）' : '已退出开发者模式');
    }
  }, [savePreferences]);

  useEffect(() => {
    const onKeyDown = e => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        toggleDeveloperMode(!state.developerMode);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [state.developerMode, toggleDeveloperMode]);

  const handleSideBottomClick = () => {
    if (state.developerMode) {
      setTab('developer');
      return;
    }
    const now = Date.now();
    if (now - devClickRef.current.lastAt > 2500) devClickRef.current.count = 0;
    devClickRef.current.lastAt = now;
    devClickRef.current.count += 1;
    if (devClickRef.current.count >= 5) {
      devClickRef.current.count = 0;
      toggleDeveloperMode(true);
    } else if (devClickRef.current.count >= 3) {
      setMessage(`再点击 ${5 - devClickRef.current.count} 次进入开发者模式`);
    }
  };

  const manualActive=MANUAL_TABS.includes(tab);
  const manualNavigate=useCallback(id=>{if(id==='manual-pending'){setActivityDay('');setHistoryView(v=>({filter:'todo',request:v.request+1}));}setTab(id);},[]);
  const [pageTitle, pageDescription] = PAGES[tab] || PAGES.overview;
  const pendingStatus=useMemo(()=>HistoryModel.pendingOverview(state.history,{autoRetry:state.autoRetry,paused:state.paused}),[state.history,state.autoRetry,state.paused]);
  const pendingCount=pendingStatus.total,manualCount=pendingStatus.manual+pendingStatus.recovery;
  const selectActivityDay=useCallback(day=>{setActivityDay(day);if(day)setTab('history');},[]);
  const taskStatusText = taskState?.busy
    ? `${taskState.active || '准备处理'}${taskState.waiting ? ` · 等待 ${taskState.waiting} 项任务` : ''}`
    : '';

  // Navigation changes only the section visibility. Keep each mounted
  // content tree and its draft state, but do not reconstruct unrelated cards
  // on a tab-only render. Include all live handler/state dependencies.
  const todayKey=HistoryModel.dayKey(new Date());
  const overviewContent = useMemo(() => (
        <OverviewTab
          state={state}
          taskState={taskState}
          message={message}
          activityDay={activityDay}
          pendingStatus={pendingStatus}
          onOpenManual={()=>manualNavigate('manual')}
          onSelectActivityDay={selectActivityDay}
          onDropFiles={files => {
            setMessage('正在整理…');
            act(async () => handleResults(await backend.process(files, false, false)));
          }}
          onPickDestination={() => act(async () => {
            const p = await backend.choose();
            if (p) await saveState({ destination: p });
          })}
          onResetDestination={() => act(() => saveState({ destination: '' }))}
          onOpenRules={()=>setTab('rules')}
          onOpenHistory={(filter)=>{setActivityDay('');setHistoryView(v=>({filter:typeof filter==='string'?filter:'all',request:v.request+1}));setTab('history');}}
          onOpenRecovery={()=>setTab('recovery')}
          onPreview={()=>handlePreview()}
          previewPending={previewPending}
          onTogglePause={()=>act(()=>saveState({paused:!state.paused}))}
        />
  ), [state, taskState, message, activityDay, pendingStatus, manualNavigate, selectActivityDay, act, backend, handleResults, saveState, handlePreview, previewPending, todayKey]);
  const rulesVisible=tab==='rules';
  const rulesContent = useMemo(() => (
        <RulesTab
          state={state}
          visible={rulesVisible}
          previewPending={previewPending}
          onNewRule={() => setEditingRule({
            id: crypto.randomUUID(),
            name: '新规则',
            enabled: true,
            kind: 'any',
            contains: '',
            extension: '',
            age: 0,
            action: 'move',
            conflictPolicy: 'rename',
            cleanNumberSuffix: true,
            grouping: 'year',
            destination: '',
          })}
          onEditRule={r => setEditingRule(r)}
          onDuplicateRule={r => act(() => {
            const copy = structuredClone(r);
            copy.id = crypto.randomUUID();
            copy.name = `${r.name}（副本）`;
            return saveState({ rules: [...state.rules, copy] });
          })}
          onRunRule={ruleId => act(async () => handleResults(await backend.scan(false, ruleId)))}
          onToggleRule={index => act(() => {
            const rules = state.rules.map((r, i) => (i === index ? { ...r, enabled: !r.enabled } : r));
            return saveState({ rules });
          })}
          onMoveRuleUp={index => act(() => {
            if (!index) return;
            const rules = [...state.rules];
            [rules[index - 1], rules[index]] = [rules[index], rules[index - 1]];
            return saveState({ rules });
          })}
          onMoveRuleDown={index => act(() => {
            if (index >= state.rules.length - 1) return;
            const rules = [...state.rules];
            [rules[index + 1], rules[index]] = [rules[index], rules[index + 1]];
            return saveState({ rules });
          })}
          onDeleteRule={index => act(() => {
            if (!window.confirm('删除规则「'+state.rules[index].name+'」？已整理的文件和历史不受影响。')) return;
            const rules = state.rules.filter((_, i) => i !== index);
            return saveState({ rules });
          })}
          onOpenDiagnose={() => setDiagnoseOpen(true)}
          onExportRules={() => act(async () => {
            const savedPath = await backend.exportRules();
            if (savedPath) setMessage(`已导出规则到 ${savedPath}`);
          })}
          onImportRules={() => act(async () => {
            const res = await backend.importRules();
            if (res) {
              setState(res.state);
              setMessage(
                `已导入 ${res.count} 条规则${res.strippedScripts?`；移除 ${res.strippedScripts} 条外部脚本绑定并停用有关规则`:''}${res.disabledDesktopRules?`；停用 ${res.disabledDesktopRules} 条外部动作规则，核对后再启用`:''}`,
              );
            }
          })}
          onSaveSchedule={schedule => act(async () => {
            const next = await backend.schedule(schedule);
            setState(next);
            setMessage('运行计划已保存');
          })}
          onTogglePause={() => act(() => saveState({ paused: !state.paused }))}
          onRuleSyncState={setState}
          onRuleSyncMessage={setMessage}
          onPauseWatchRoot={(folder,paused)=>act(async()=>{setState(await backend.pauseWatchRoot(folder,paused));setMessage(paused?'来源已暂停（保留文件）':'来源已恢复，将重新核验');})}
          onPreview={() => handlePreview()}
          onPreviewRule={ruleId => handlePreview(ruleId)}
          onRunNow={() => act(async () => handleResults(await backend.scan(false)))}
        />
  ), [state, rulesVisible, previewPending, act, backend, handleResults, saveState, handlePreview]);
  const pendingView=tab==='manual-pending',historyVisible=tab==='history'||pendingView;
  const reviewTab=tab==='names'||tab==='versions'?tab:null;
  const reviewState=useMemo(()=>({nameReviewEnabled:state.nameReviewEnabled,versionReviewEnabled:state.versionReviewEnabled,nameLearning:state.nameLearning,developerMode:state.developerMode}),[state.nameReviewEnabled,state.versionReviewEnabled,state.nameLearning,state.developerMode]);
  const historyContent = useMemo(() => (
        <HistoryTab
          state={state}
          manualMode={pendingView}
          visible={historyVisible}
          pendingStatus={pendingStatus}
          onOpenRecovery={()=>setTab('recovery')}
          onOpenHistory={()=>{setActivityDay('');setHistoryView(v=>({filter:'all',request:v.request+1}));setTab('history');}}
          onOpenManual={()=>manualNavigate('manual-pending')}
          taskState={taskState}
          recognition={recognition}
          activityDay={activityDay}
          historyView={historyView}
          onClearActivityDay={() => setActivityDay('')}
          retryPendingBusy={retryPendingBusy}
          onCancelPrefetch={() => act(async () => setRecognition(await backend.cancelPrefetch()))}
          onRetryPending={() => act(async () => {
            if (retryPendingBusy) return;
            setRetryPendingBusy(true);
            setMessage('重新处理待办已提交，将按顺序执行');
            try {
              const items = await backend.retryPending();
              if (items.length) handleResults(items);
              else setMessage('待办已由其他任务处理，无需重复执行');
            } finally {
              setRetryPendingBusy(false);
            }
          })}
          onUndo={h => {
            const note = h.recycledDuplicates?.length ? ' 已回收的旧副本需从系统回收站单独恢复。' : '';
            const promptText = h.action === 'copy'
              ? '撤销将移除本次复制生成的副本，并暂停自动整理。继续？'
              : '撤销将移回原位置，并暂停自动整理。继续？';
            if (!window.confirm(promptText + note)) return;
            act(async () => {
              await backend.undo(h.id);
              setMessage('已撤销，自动整理已暂停，避免立即再次归档');
            });
          }}
          onRename={async (id, newName) => {
            const updated = await act(() => backend.renameHistoryTarget(id, newName));
            if (updated) {
              setMessage(`已重命名为 ${newName.trim()}`);
              return true;
            }
            return false;
          }}
          onBatchRename={task => setBatchRenameTask(task)}
          onRetryVerification={id => act(async () => handleResults(await backend.retryVerification(id)))}
          onDeleteExhaustedRetry={id => {
            if (!window.confirm('关闭这条待办及同文件更早的重试？历史和源文件均保留。')) return;
            return act(async () => {
              const result=await backend.deleteExhaustedRetry(id);
              if(result.status==='closed')setMessage(`已关闭 ${result.closedCount} 条重试待办，历史仍保留`);
              else if(result.status==='already-handled'||result.status==='not-found')setMessage('该待办已处理或不再存在，无需重复关闭');
              else setMessage('待办状态已更新，未关闭正在重试的记录，请查看最新状态');
            });
          }}
          onReview={item => setDuplicateItem(item)}
          onCancelWorkflowWait={id=>act(async()=>{if(await backend.cancelWorkflowWait(id))setMessage('已取消动作链等待，保留现有文件与恢复证据');})}
          onCancelTask={id => act(async () => {
            setMessage((await backend.cancelTask(id)) ? '已取消排队中的任务' : '任务已经开始，无法取消');
          })}
          onUndoTask={(task, count) => {
            if (!window.confirm(`将逐项核验并撤销「${task.label}」中的 ${count} 项整理，并暂停自动整理。已回收的旧副本需从系统回收站单独恢复。继续？`)) return;
            act(async () => {
              const result = await backend.undoTask(task.id);
              setMessage(result.failed.length
                ? `已撤销 ${result.undone}/${result.total} 项；${result.failed.length} 项未撤销：${result.failed[0].message}`
                : `已撤销 ${result.undone} 项，自动整理已暂停`);
            });
          }}
        />
  ), [state, pendingView, historyVisible, pendingStatus, taskState, recognition, activityDay, historyView, retryPendingBusy, act, backend, handleResults, todayKey, manualNavigate]);
  const settingsContent = useMemo(() => (
        <SettingsTab
          state={state}
          onOpenAdvanced={()=>toggleDeveloperMode(true)}
          onSavePreferences={savePreferences}
          onSaveDatePolicy={datePolicy => act(async () => {
            await saveState({ datePolicy });
            setMessage('日期整理设置已保存');
          })}
        />
  ), [state, savePreferences, act, saveState,toggleDeveloperMode]);

  return (
    <>
      <aside>
        <div className="brand-header">
          <div className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 32 32" width="22" height="22" fill="none">
              <path d="M5 9.5C5 7.84 6.34 6.5 8 6.5h5.2l2.3 2.5H24c1.66 0 3 1.34 3 3v10.5c0 1.66-1.34 3-3 3H8c-1.66 0-3-1.34-3-3V9.5Z" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
              <path d="M11 16.5h10M11 20.5h6.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </div>
          <div className="brand-text">
            <div className="brand"><b>拾年</b><span>SHI NIAN</span></div>
            <p className="caption">让文件各归其位</p>
          </div>
        </div>
        <nav aria-label="主导航">
          <span className="nav-label">工作区</span>
          {[
            ['overview', '整理工作台'],
            ['rules', '自动化规则'],
            ['files', '文件整理'],
            ['manual', '人工处理'],
            ['graph', '文件关系图'],
            ['history', '活动记录'],
            ['settings', '应用设置'],
            ...(state.developerMode ? [['developer', '开发者']] : []),
          ].map(([id,label])=>{
            const reviewActive=tab==='names'||tab==='versions';
            const active=tab===id||id==='files'&&reviewActive||id==='manual'&&manualActive&&!reviewActive;
            return <button key={id} className={`nav${active?' active':''}`} data-tab={id} aria-current={active?'page':undefined} aria-label={label} title={label} onClick={()=>{if(id==='history'){setActivityDay('');setHistoryView(v=>({filter:'all',request:v.request+1}));}setTab(id==='files'?'names':id);}}>
              <NavIcon id={id==='files'?'names':id}/><span className="nav-text">{label}</span>{id==='manual'&&manualCount>0&&<span className="nav-count" title="需要人工关注（不含自动重试）">{manualCount>99?'99+':manualCount}</span>}
            </button>;
          })}
        </nav>
        <div className="side-bottom" onClick={handleSideBottomClick} title="连续点击 5 次进入开发者模式">
          <span className="dot"></span> 本地处理 · 隐私优先
          <p id="sidebarAppVersion">{appVersion ? appVersion+(appVersion.includes('-')?' 开发版':' 正式版') : '版本读取中'} · 本机数据</p>
        </div>
      </aside>

      <main>
        <header className="workspace-header">
          <div>
            <span className="eyebrow">拾年 / 工作区</span>
            <h1 id="title">{pageTitle}</h1>
            <p id="pageDescription">{pageDescription}</p>
          </div>
          <div className="workspace-status"><span className={`system-chip ${state.paused?'chip-paused':'chip-active'}`}><span className="chip-dot"/>自动化{state.paused?'暂停':'运行'}</span><span className="system-chip">{taskState?.busy?'任务处理中':'任务空闲'}{taskState?.waiting?' · '+taskState.waiting+' 排队':''}</span></div>
        </header>

        {manualActive&&<ManualReviewNav tab={tab} onNavigate={manualNavigate}/>}
        <ManualReviewCenter hidden={tab!=='manual'} state={state} pendingStatus={pendingStatus} onNavigate={manualNavigate}/>
        <section id="overview" className={`tab${tab==='overview'?'':' hidden'}`}>{overviewContent}</section>

        <section id="rules" className={`tab${tab==='rules'?'':' hidden'}`}>{rulesContent}</section>

        {tab==='graph'&&<section id="graph" className="tab"><GraphTab/></section>}

        <section id="history" className={`tab${tab==='history'||tab==='manual-pending'?'':' hidden'}`}>{historyContent}</section>

        <section id="settings" className={`tab preferences${tab==='settings'?'':' hidden'}`}>{settingsContent}</section>

        {state.developerMode && (
          <DeveloperTab
            hidden={tab !== 'developer'}
            state={state}
            taskState={taskState}
            recognition={recognition}
            onSavePreferences={savePreferences}
            onSaveDatePolicy={datePolicy => act(async () => {
              await saveState({ datePolicy });
              setMessage('日期整理设置已保存');
            })}
            onOpenDiagnose={() => setDiagnoseOpen(true)}
            onExportRules={() => act(async () => {
              const savedPath = await backend.exportRules();
              if (savedPath) setMessage(`已导出规则到 ${savedPath}`);
            })}
            onImportRules={() => act(async () => {
              const res = await backend.importRules();
              if (res) {
                setState(res.state);
                setMessage(
                  `已导入 ${res.count} 条规则${res.strippedScripts?`；移除 ${res.strippedScripts} 条外部脚本绑定并停用有关规则`:''}${res.disabledDesktopRules?`；停用 ${res.disabledDesktopRules} 条外部动作规则，核对后再启用`:''}`,
                );
              }
            })}
            onExitDeveloperMode={() => toggleDeveloperMode(false)}
          />
        )}

        <ReviewWorkbench tab={reviewTab} state={reviewState} onNavigate={manualNavigate} onSavePreferences={savePreferences} onMessage={setMessage}/>
        <RecoveryTab hidden={tab !== 'recovery'} />

        <footer className="workspace-footer">
          <span className="footer-local">● 本地处理</span>
          <span id="message">{message}</span>
          <span id="taskStatus" role="status">{taskStatusText}</span>
        </footer>
      </main>

      <RuleEditorDialog
        open={Boolean(editingRule)}
        rule={editingRule}
        state={state}
        onOpenExclusions={folder => setExclusionFolder(folder)}
        onClose={() => setEditingRule(null)}
        onMessage={setMessage}
        onSaveRule={data => act(async () => {
          const rules = [...state.rules];
          const idx = rules.findIndex(r => r.id === data.id);
          if (idx < 0) rules.push(data);
          else rules[idx] = data;
          await saveState({ rules });
          setEditingRule(null);
        })}
      />

      <WatchExclusionsDialog
        open={Boolean(exclusionFolder)}
        folder={exclusionFolder}
        rule={exclusionFolder ? state.watchExclusions?.[exclusionFolder] : null}
        onClose={() => setExclusionFolder(null)}
        onSaved={next => {
          setState(next);
          setMessage('监控排除规则已保存');
        }}
      />

      <PreviewDialog
        open={previewOpen}
        status={previewStatus}
        items={previewItems}
        pending={previewPending}
        scope={previewScope ? state.rules.find(r => r.id === previewScope)?.name || '已删除的规则' : '全部已启用规则'}
        onExecute={() => {
          if (!window.confirm('将按当前规则重新扫描该范围，文件可能已变化，实际结果不保证与预览完全相同。继续执行？')) return;
          setPreviewOpen(false);
          act(async () => handleResults(await backend.scan(false, previewScope)));
        }}
        onClose={() => setPreviewOpen(false)}
      />

      <DiagnoseDialog open={diagnoseOpen} rules={state.rules} onClose={() => setDiagnoseOpen(false)} />

      <BatchRenameDialog
        open={Boolean(batchRenameTask)}
        task={batchRenameTask}
        onClose={() => setBatchRenameTask(null)}
        onRenamed={count => setMessage(`已批量重命名 ${count} 项`)}
      />

      <DuplicateDialog
        open={Boolean(duplicateItem)}
        item={duplicateItem}
        onClose={() => setDuplicateItem(null)}
        onKeepDuplicate={item => {
          setDuplicateItem(null);
          act(async () => handleResults(await backend.keepDuplicate(item.id)));
        }}
      />
    </>
  );
}
