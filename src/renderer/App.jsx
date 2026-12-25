import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useBackend } from './backend.jsx';
import { OverviewTab } from './components/OverviewTab.jsx';
import { RulesTab } from './components/RulesTab.jsx';
import { HistoryTab } from './components/HistoryTab.jsx';
import { SettingsTab } from './components/SettingsTab.jsx';
import { DeveloperTab } from './components/DeveloperTab.jsx';
import { RuleEditorDialog } from './components/RuleEditorDialog.jsx';
import { WatchExclusionsDialog } from './components/WatchExclusionsDialog.jsx';
import { PreviewDialog } from './components/PreviewDialog.jsx';
import { DuplicateDialog } from './components/DuplicateDialog.jsx';
import { DiagnoseDialog } from './components/DiagnoseDialog.jsx';
import { BatchRenameDialog } from './components/BatchRenameDialog.jsx';

const PAGES = {
  overview: ['整理工作台', '把整理交给拾年，把时间留给自己。'],
  rules: ['自动化规则', '为每一类文件，找到归处。'],
  history: ['活动记录', '核实重复、查看失败原因、撤销已完成的整理。'],
  settings: ['应用设置', '外观与系统启动偏好。'],
  developer: ['开发者模式', '底层日期策略、后台调度、单文件诊断与运行态信息。'],
};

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
  const [loaded, setLoaded] = useState(false);
  const [tab, setTab] = useState('overview');
  const [message, setMessage] = useState('准备就绪');
  const [taskState, setTaskState] = useState(null);
  const [recognition, setRecognition] = useState({ active: null, waiting: 0, stopping: false });
  const [activityDay, setActivityDay] = useState('');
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
    const summary = `处理 ${items.length} 项，成功 ${activeItems.filter(x => (x.target || x.trashed) && !x.error && !x.skipped).length} 项，待重试 ${activeItems.filter(x => x.verificationPending).length} 项，待核实 ${activeItems.filter(x => x.duplicates && x.skipped).length} 项，失败 ${failed} 项`;
    setMessage(cleaned ? `${summary}（已自动清理 ${cleaned} 项失效记录）` : summary);
    const duplicate = activeItems.find(x => x.duplicates?.length && x.skipped);
    if (duplicate) setDuplicateItem(duplicate);
  }, []);

  useEffect(() => {
    const mode = state?.theme || 'system';
    const applyTheme = () => {
      document.documentElement.dataset.theme = mode === 'system'
        ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
        : mode;
    };
    applyTheme();
    const media = window.matchMedia('(prefers-color-scheme: dark)');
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

  const handlePreview = async (ruleId = null) => {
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
  };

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

  const [pageTitle, pageDescription] = PAGES[tab] || PAGES.overview;
  const taskStatusText = taskState?.busy
    ? `${taskState.active || '准备处理'}${taskState.waiting ? ` · 等待 ${taskState.waiting} 项任务` : ''}`
    : '';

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
        <nav>
          {[
            ['overview', '▦　整理工作台'],
            ['rules', '☷　自动化规则'],
            ['history', '◷　活动记录'],
            ['settings', '⚙　应用设置'],
            ...(state.developerMode ? [['developer', '⌘　开发者']] : []),
          ].map(([id, label]) => (
            <button key={id} className={`nav${tab === id ? ' active' : ''}`} data-tab={id} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </nav>
        <div className="side-bottom" onClick={handleSideBottomClick} title="连续点击 5 次进入开发者模式">
          <span className="dot"></span> 本地处理 · 隐私优先
          <p>Node.js + Electron</p>
        </div>
      </aside>

      <main>
        <header>
          <div>
            <span className="eyebrow">YOUR FILES, IN ORDER</span>
            <h1 id="title">{pageTitle}</h1>
            <p id="pageDescription">{pageDescription}</p>
          </div>
        </header>

        <OverviewTab
          hidden={tab !== 'overview'}
          state={state}
          taskState={taskState}
          message={message}
          activityDay={activityDay}
          onSelectActivityDay={day => {
            setActivityDay(day);
            if (day) setTab('history');
          }}
          onDropFiles={files => {
            setMessage('正在整理…');
            act(async () => handleResults(await backend.process(files, false, false)));
          }}
          onPickDestination={() => act(async () => {
            const p = await backend.choose();
            if (p) await saveState({ destination: p });
          })}
          onResetDestination={() => act(() => saveState({ destination: '' }))}
        />

        <RulesTab
          hidden={tab !== 'rules'}
          state={state}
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
                res.strippedScripts
                  ? `已导入 ${res.count} 条规则（出于安全考虑已清除 ${res.strippedScripts} 条外部脚本绑定）`
                  : `已导入 ${res.count} 条规则`,
              );
            }
          })}
          onSaveSchedule={schedule => act(async () => {
            const next = await backend.schedule(schedule);
            setState(next);
            setMessage('运行计划已保存');
          })}
          onTogglePause={() => act(() => saveState({ paused: !state.paused }))}
          onPreview={() => handlePreview()}
          onPreviewRule={ruleId => handlePreview(ruleId)}
          onRunNow={() => act(async () => handleResults(await backend.scan(false)))}
        />

        <HistoryTab
          hidden={tab !== 'history'}
          state={state}
          taskState={taskState}
          recognition={recognition}
          activityDay={activityDay}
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
            if (!window.confirm('删除这条重试记录和该文件更早的未完成尝试？源文件会保留。')) return;
            act(async () => {
              await backend.deleteExhaustedRetry(id);
              setMessage('已删除重试记录');
            });
          }}
          onReview={item => setDuplicateItem(item)}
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

        <SettingsTab
          hidden={tab !== 'settings'}
          state={state}
          onSavePreferences={savePreferences}
          onSaveDatePolicy={datePolicy => act(async () => {
            await saveState({ datePolicy });
            setMessage('日期整理设置已保存');
          })}
        />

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
                  res.strippedScripts
                    ? `已导入 ${res.count} 条规则（出于安全考虑已清除 ${res.strippedScripts} 条外部脚本绑定）`
                    : `已导入 ${res.count} 条规则`,
                );
              }
            })}
            onExitDeveloperMode={() => toggleDeveloperMode(false)}
          />
        )}

        <footer>
          ◈ 少一点杂乱，多一点从容。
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

      <DiagnoseDialog open={diagnoseOpen} onClose={() => setDiagnoseOpen(false)} />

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
