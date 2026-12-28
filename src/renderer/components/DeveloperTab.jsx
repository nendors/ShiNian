import React, { useEffect, useState } from 'react';
import {AppSweepPanel} from './AppSweepPanel.jsx';
import {TemporaryReviewPanel} from './TemporaryReviewPanel.jsx';
import {RecycleReviewPanel} from './RecycleReviewPanel.jsx';
import {SyncProtectionPanel} from './SyncProtectionPanel.jsx';
import { useBackend } from '../backend.jsx';

export function DeveloperTab({
  hidden,
  state,
  taskState,
  recognition,
  onSavePreferences,
  onSaveDatePolicy,
  onOpenDiagnose,
  onExportRules,
  onImportRules,
  onExitDeveloperMode,
}) {
  const backend = useBackend();
  const [showConfigJson, setShowConfigJson] = useState(false);
  const [stableSeconds, setStableSeconds] = useState(state.stableSeconds ?? 10);
  const [watchPollSeconds, setWatchPollSeconds] = useState(state.watchPollSeconds ?? 3);
  const [retryMaxAttempts, setRetryMaxAttempts] = useState(state.retryMaxAttempts ?? 5);
  const [learningStatus,setLearningStatus]=useState(null);
  const [learningError,setLearningError]=useState('');
  const [learningThreshold,setLearningThreshold]=useState(state.nameLearningThreshold??30);
  const [learningExamples,setLearningExamples]=useState(state.nameLearningMinExamples??3);
  useEffect(()=>{setLearningThreshold(state.nameLearningThreshold??30);setLearningExamples(state.nameLearningMinExamples??3);},[state.nameLearningThreshold,state.nameLearningMinExamples]);
  useEffect(()=>{if(!hidden&&backend.nameLearningStatus)backend.nameLearningStatus().then(setLearningStatus).catch(()=>setLearningStatus(null));},[hidden,backend]);
  const [historyLimit, setHistoryLimit] = useState(Math.min(100,state.historyLimit ?? 100));

  useEffect(() => {
    setStableSeconds(state.stableSeconds ?? 10);
    setWatchPollSeconds(state.watchPollSeconds ?? 3);
    setRetryMaxAttempts(state.retryMaxAttempts ?? 5);
    setHistoryLimit(Math.min(100,state.historyLimit ?? 100));
  }, [state.stableSeconds, state.watchPollSeconds, state.retryMaxAttempts, state.historyLimit]);

  const updatePref = patch => onSavePreferences(patch);

  const updateDate = patch => onSaveDatePolicy(patch);

  return (
    <section id="developer" className={`tab preferences${hidden ? ' hidden' : ''}`}>
      <article className="panel">
        <div className="row">
          <h3>开发者模式</h3>
          <button type="button" onClick={onExitDeveloperMode}>退出开发者模式</button>
        </div>
        <p>包含底层日期写回、监控与重试参数调优、单文件规则诊断及运行态信息。快捷键 Ctrl+Shift+D 可快速切换。</p>
      </article>

      <SyncProtectionPanel state={state} onSavePreferences={onSavePreferences}/>
      <details className="panel"><summary>高级文件维护（临时文件、回收站、应用残留）</summary>
      <TemporaryReviewPanel/><RecycleReviewPanel/><AppSweepPanel/>
      </details>
      <article className="panel">
        <h3>日期归档</h3>
        <label className="preference-row">
          <div>
            按文件名中的年份归档
            <p>仅当文件名包含「YYYY年」（如「2024年_发票.pdf」）时优先按该年份归档；不含「年」字样或关闭时按文件日期归档。{state.startupPlatform==='linux'?' Linux 原生文件系统通常不允许写创建日期，仅根据名称归档，不伪造文件系统创建时间。':''}</p>
          </div>
          <input
            id="date_enabled"
            type="checkbox"
            checked={!!state.datePolicy?.enabled}
            onChange={e => updateDate({ enabled: e.target.checked })}
          />
        </label>
        <label className="preference-row">
          <div>
            照片优先使用拍摄日期
            <p>读取 JPG / TIFF 的 EXIF 拍摄时间；文件名含年份时仍以名称年份为准，不会改写文件时间。</p>
          </div>
          <input
            id="date_exif"
            type="checkbox"
            checked={state.datePolicy?.exif !== false}
            onChange={e => updateDate({ exif: e.target.checked })}
          />
        </label>
        <label className="preference-row">
          <div>
            自动监测归档目录并纠偏
            <p>持续监测归档目录内的文件；当发现年份、关键词分类不对或直接放入根目录的文件时，自动移至正确位置并清理空目录。</p>
          </div>
          <input
            id="watchArchive"
            type="checkbox"
            checked={state.watchArchive !== false}
            onChange={e => updatePref({ watchArchive: e.target.checked })}
          />
        </label>
      </article>

      <article className="panel">
        <h3>本地智能命名与学习</h3>
        <p>默认不上传文件，不自动采纳建议。识别、学习和建议均在本机运行；确认后才改名。</p>
        <label className="check"><input type="checkbox" checked={state.nameReviewEnabled!==false} onChange={e=>updatePref({nameReviewEnabled:e.target.checked})}/> 启用本地命名内容预览</label>
        <label className="check"><input type="checkbox" checked={state.versionReviewEnabled!==false} onChange={e=>updatePref({versionReviewEnabled:e.target.checked})}/> 启用本地版本内容比较</label>
        <label className="check"><input type="checkbox" checked={state.nameLearning===true} onChange={e=>updatePref({nameLearning:e.target.checked})}/> 启用本地命名模板增量学习</label>
        <div className="form-grid"><label>相似度阈值（20–80%）<input type="number" min="20" max="80" value={learningThreshold} onChange={e=>setLearningThreshold(Number(e.target.value))}/></label><label>推荐所需最少确认样本（3–10）<input type="number" min="3" max="10" value={learningExamples} onChange={e=>setLearningExamples(Number(e.target.value))}/></label></div>
        <div className="actions"><button type="button" className="primary" onClick={()=>updatePref({nameLearningThreshold:learningThreshold,nameLearningMinExamples:learningExamples})}>应用学习参数</button><button type="button" onClick={async()=>{if(!window.confirm('清空本地学习记录？不会修改任何文件或历史。'))return;try{await backend.nameLearningReset();setLearningStatus(await backend.nameLearningStatus());setLearningError('');}catch(e){setLearningError(e.message);}}}>清空学习记录</button></div>
        {learningError&&<p role="alert">{learningError}</p>}
        <small>{learningStatus?learningStatus.examples+' / '+learningStatus.maximum+' 个本地确认样本':'暂未读取学习记录'}；仅保存加盐特征和模板类型，不保存提取正文。</small>
      </article>
      <article className="panel">
        <h3>高级日期写入策略</h3>
        <label className="preference-row">
          同时整理文件夹本身的创建日期
          <input
            id="date_includeFolders"
            type="checkbox"
            checked={!!state.datePolicy?.includeFolders}
            onChange={e => updateDate({ includeFolders: e.target.checked })}
          />
        </label>
        <label className="preference-row">
          同时调整修改日期的年份
          <input
            id="date_fixModified"
            type="checkbox"
            checked={!!state.datePolicy?.fixModified}
            onChange={e => updateDate({ fixModified: e.target.checked })}
          />
        </label>
        <p>仅在启用名称年份识别时生效。文件夹内部逐项梳理，预览不写入日期。</p>
      </article>

      <article className="panel">
        <h3>占用重试与 OCR 后台调度</h3>
        <label className="preference-row">
          文件稳定后自动重试待办
          <input
            id="autoRetry"
            type="checkbox"
            checked={state.autoRetry !== false}
            onChange={e => updatePref({ autoRetry: e.target.checked })}
          />
        </label>
        <label className="preference-row">
          监控空闲时预识别需要匹配内容的文件（最多排队 10 项）
          <input
            id="prefetchContent"
            type="checkbox"
            checked={state.prefetchContent !== false}
            onChange={e => updatePref({ prefetchContent: e.target.checked })}
          />
        </label>

        <div className="form-grid" style={{ marginTop: 14 }}>
          <label>
            文件稳定等待时间（1–300 秒）
            <input
              type="number"
              min="1"
              max="300"
              value={stableSeconds}
              onChange={e => setStableSeconds(Number(e.target.value))}
            />
          </label>
          <label>
            监控轮询间隔（1–60 秒）
            <input
              type="number"
              min="1"
              max="60"
              value={watchPollSeconds}
              onChange={e => setWatchPollSeconds(Number(e.target.value))}
            />
          </label>
          <label>
            自动重试上限（1–20 次）
            <input
              type="number"
              min="1"
              max="20"
              value={retryMaxAttempts}
              onChange={e => setRetryMaxAttempts(Number(e.target.value))}
            />
          </label>
          <label>
            活动每页任务上限（50–100，不删除历史）
            <input
              type="number"
              min="50"
              max="100"
              value={historyLimit}
              onChange={e => setHistoryLimit(Number(e.target.value))}
            />
          </label>
        </div>
        <div className="actions">
          <button
            type="button"
            className="primary"
            onClick={() => updatePref({
              stableSeconds: Number(stableSeconds),
              watchPollSeconds: Number(watchPollSeconds),
              retryMaxAttempts: Number(retryMaxAttempts),
              historyLimit: Number(historyLimit),
            })}
          >
            应用运行参数
          </button>
        </div>
      </article>

      <article className="panel">
        <h3>诊断与配置工具</h3>
        <div className="actions" style={{ flexWrap: 'wrap' }}>
          <button type="button" className="primary" onClick={onOpenDiagnose}>单文件规则诊断</button>
          <button type="button" onClick={() => backend.openUserData()}>打开数据目录</button>
          <button type="button" onClick={() => backend.openRuntimeLogs()}>打开运行日志目录</button>
          <button type="button" onClick={onImportRules}>导入规则 JSON</button>
          <button type="button" onClick={onExportRules}>导出规则 JSON</button>
          <button type="button" onClick={() => setShowConfigJson(v => !v)}>
            {showConfigJson ? '收起运行态配置' : '查看运行态配置'}
          </button>
        </div>
        <p>
          {`监控目录：${state.watches.length} 个 · 规则数：${state.rules.length} 条 · 历史记录：${state.history.length} 条`}
        </p>
        {state.ruleStateWarning&&<p role="alert" className="recovery-warning">{state.ruleStateWarning}</p>}
        <p>
          {`任务队列：${taskState?.busy ? `执行中（${taskState.active || '未知'}），等待 ${taskState.waiting} 项` : '空闲'} · 重复索引：${state.indexError ? '异常（' + state.indexError + '）' : '正常'} · OCR：${recognition?.active ? recognition.active.file : '空闲'}`}
        </p>
        {showConfigJson && (
          <pre style={{ maxHeight: 240, overflow: 'auto', fontSize: 12 }}>
            {JSON.stringify({ ...state, history: `[${state.history.length} items]` }, null, 2)}
          </pre>
        )}
      </article>
    </section>
  );
}
