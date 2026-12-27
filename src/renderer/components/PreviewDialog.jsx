import React, { useEffect, useMemo, useState } from 'react';
import { ModalDialog } from './ModalDialog.jsx';
import { RuleEvidence } from './RuleEvidence.jsx';

export function PreviewDialog({ open, status, items, pending, scope = '全部规则', onExecute, onClose }) {
  const PAGE_SIZE = 40;
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  useEffect(() => { setPage(0); setFilter('all'); setQuery(''); }, [items]);
  const visible = useMemo(() => items.filter(item => {
    if (filter === 'problem' && !item.skipped && !item.error) return false;
    if (filter === 'actionable' && (item.skipped || item.error)) return false;
    const haystack = [item.source, item.target, item.error, item.skipped].filter(Boolean).join(' ').toLowerCase();
    return !query.trim() || haystack.includes(query.trim().toLowerCase());
  }), [items, filter, query]);
  const pageCount = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const actionable = items.filter(i => !i.skipped && !i.error);
  const moved = actionable.filter(i => i.action === 'move').length;
  const copied = actionable.filter(i => i.action === 'copy').length;
  const trashed = actionable.filter(i => i.action === 'trash').length;
  const skipped = items.filter(i => i.skipped).length;
  const failed = items.filter(i => i.error).length;

  return (
    <ModalDialog id="previewDialog" open={open} onClose={onClose}>
      <h2>规则运行预览</h2>
      <p>范围：{scope}。只读预览不会修改文件；正式运行会重新扫描当前范围及重新计算路径。</p>
      <p id="previewStatus" role="status" aria-live="polite">{status}</p>
      {!pending && items.length > 0 && (
        <p>
          {`清理计划摘要：移动 ${moved} 项 · 复制 ${copied} 项 · 移入回收站 ${trashed} 项 · 跳过 ${skipped} 项 · 异常 ${failed} 项`}
        </p>
      )}
      {!pending && items.length > 0 && (
        <div className="preview-controls">
          <input aria-label="筛选预览路径" placeholder="搜索源文件、目标或原因" value={query} onChange={e => { setQuery(e.target.value); setPage(0); }} />
          <select aria-label="筛选预览状态" value={filter} onChange={e => { setFilter(e.target.value); setPage(0); }}>
            <option value="all">全部</option><option value="actionable">可执行</option><option value="problem">跳过 / 异常</option>
          </select>
        </div>
      )}
      <div id="previewList">
        {visible.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE).map((item, idx) => {
          const old = [...new Set((item.duplicates || []).flatMap(g => g.files.filter(f => !f.source).map(f => f.file)))];
          const destText = item.error || item.skipped || (item.action === 'trash' ? '移入系统回收站' : item.target);
          return (
            <div key={idx} className="preview-item">
              {`${item.source} → ${destText}`}{item.dateNormalization?.creationUnsupported>0&&<small>当前系统不能写创建日期；按文件名年份归档，新副本的创建时间由文件系统决定。</small>}
              {item.syncProtection && <p className="recovery-warning">同步安全归档：仅复制已校验的本地文件，保留原件；远端状态未确认，不自动覆盖或查重回收。</p>}
              {item.suffixCleanup && <p>{item.suffixCleanup.reason} · 原名候选：{item.suffixCleanup.canonicalTarget}</p>}
              {item.ruleEvidence && <RuleEvidence evidence={item.ruleEvidence}/>}
              {(item.verificationIssues || []).map((issue, j) => (
                <p key={j}>{`${issue.file}：${issue.reason}`}</p>
              ))}
              {item.noRetireCopies&&<small>继续匹配安全限制：保留已有副本，不隐式回收。</small>}
              {item.continuationIntent&&<div className="workflow-preview"><p>复制成功后重新匹配原文件（不覆盖、不回收旧副本）：</p>{(item.continuationIntent.children||[]).map((c,i)=><p key={i}>{c.ruleId||'规则'} · {c.target||c.skipped||c.error||'未执行'}</p>)}<small>{item.continuationIntent.reason||'实际以持久历史及文件证据为准'}</small></div>}
              {item.workflowPlan&&<div className="workflow-preview"><p>有序后续动作（只读计划，实际目标可能因冲突变化）：</p><ol>{item.workflowPlan.preview.map(s=><li key={s.id}>{({move:'移动',copy:'复制',rename:'重命名',zip:'ZIP压缩',unzip:'ZIP解压',script:'脚本',javascript:'JavaScript 自动化',appleScript:'macOS AppleScript',macShortcut:'macOS 系统快捷指令',automator:'macOS Automator工作流',mediaLibrary:'本地媒体库复制',tags:'标签',localMetadata:'拾年本地元数据',notify:'通知',openDefault:'默认应用打开',openWith:'指定本机应用打开',reveal:'文件管理器定位',shortcut:'Windows快捷方式',macAlias:'Mac Finder替身',linuxLink:'Linux文件链接',wait:'等待',webdav:'WebDAV上传',sftp:'SFTP加密上传',ftps:'FTPS唯一上传',nativeReadonly:'系统文件属性',finderMetadata:'原生Finder元数据',hiddenExtension:'Finder扩展名显示'})[s.type]||s.type} · {s.input} → {s.remoteDestination||s.target}{s.mediaPreview?' · '+s.mediaPreview.format+' / '+s.mediaPreview.evidence+'，只复制不索引':''}{s.shortcutPreview?' · 已核验本机身份 '+s.shortcutPreview.name+'，内容版本不可核验，预览不运行':''}{s.applicationPreview?' · 已核验应用：'+s.applicationPreview.application.path+' · '+s.applicationPreview.application.sha256.slice(0,12)+'…':''}{s.scriptPreview?' · 脚本摘要 '+s.scriptPreview.sha256.slice(0,12)+'…，预览不执行':''}{s.nativePreview?' · '+(s.nativePreview.attribute==='macImmutable'?(s.nativePreview.readonly?'设置macOS用户锁定':'清除macOS用户锁定'):(s.nativePreview.readonly?'设置只读':'清除只读')):''}{s.finderPreview?' · '+({addTag:'添加标签',removeTag:'删除标签',clearTags:'清除全部原生标签',setTagColor:'调整颜色',setComment:'设置注释',appendComment:'追加注释',clearComment:'清除原生注释'}[s.finderPreview.mode])+(s.finderPreview.tag?'：'+s.finderPreview.tag:'')+(s.finderPreview.color?' / '+s.finderPreview.color:'')+(s.finderPreview.commentLength?' / 注释长度 '+s.finderPreview.commentLength:'')+'，预览不写入':''}{s.hiddenPreview?' · '+(s.hiddenPreview.hidden?'隐藏扩展名':'显示扩展名'):''}{s.metadataPreview?.tags?.length?' · 标签：'+s.metadataPreview.tags.join('、'):''}{s.metadataPreview?.commentLength?' · 注释长度：'+s.metadataPreview.commentLength:''}</li>)}</ol><small>本动作链不隐式回收重复旧件。</small></div>}
              {!item.workflowPlan&&old.length > 0 && (
                <p>{`执行时将核实新副本后回收 ${old.length} 个旧重复文件：${old.join('；')}`}</p>
              )}
            </div>
          );
        })}
      </div>
      {!pending && items.length > 0 && <div className="preview-pager" role="navigation" aria-label="预览分页">
        <button disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>上一页</button>
        <span>{currentPage + 1} / {pageCount} 页 · {visible.length} 项</span>
        <button disabled={currentPage + 1 >= pageCount} onClick={() => setPage(currentPage + 1)}>下一页</button>
      </div>}
      <div className="actions">
        <button id="closePreview" onClick={onClose}>
          {pending ? '收起（预览继续）' : '关闭'}
        </button>
        {!pending && actionable.length > 0 && onExecute && (
          <button id="executePreview" className="primary" onClick={onExecute}>
            按当前范围重新运行
          </button>
        )}
      </div>
    </ModalDialog>
  );
}
