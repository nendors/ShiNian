import React, { useEffect, useState } from 'react';
import { useBackend } from '../backend.jsx';
import { ModalDialog } from './ModalDialog.jsx';
import RenameCandidates from '../../shared/rename-candidates.js';

function splitBase(filePath, isDirectory) {
  const name = filePath.split(/[\\/]/).pop() || '';
  if (isDirectory) return { stem: name, ext: '' };
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return { stem: name, ext: '' };
  return { stem: name.slice(0, dot), ext: name.slice(dot) };
}

export function BatchRenameDialog({ open, task, onRenamed, onClose }) {
  const backend = useBackend();
  const [rows, setRows] = useState([]);
  const [onlySuggested, setOnlySuggested] = useState(true);
  const [template, setTemplate] = useState('{name}_{seq}{ext}');
  const [startSeq, setStartSeq] = useState(1);
  const [padDigits, setPadDigits] = useState(2);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open || !task) return;
    const items = (task.visible || []).filter(
      h => h.target && !h.error && !h.skipped && !h.undoneAt && !h.replacedAt && !h.trashed,
    );
    const analyzed = RenameCandidates.analyzeRenameCandidates(items);
    const hasSuggested = analyzed.some(entry => entry.needsRename);

    setRows(analyzed.map(entry => ({
      id: entry.item.id,
      currentPath: entry.currentPath,
      dir: entry.dir,
      directory: Boolean(entry.item.directory),
      originalName: entry.baseName,
      newName: entry.baseName,
      needsRename: entry.needsRename,
      reason: entry.reason,
      checked: entry.needsRename,
      date: entry.item.date || entry.item.time,
    })));
    setOnlySuggested(hasSuggested);
    setTemplate('{name}_{seq}{ext}');
    setStartSeq(1);
    setPadDigits(2);
    setError('');
  }, [open, task]);

  const applyTemplate = () => {
    const seqByDir = new Map();
    const digits = Math.max(1, Math.min(6, Number(padDigits) || 2));
    setRows(prev => prev.map(row => {
      if (!row.checked) return row;
      const nextSeq = seqByDir.get(row.dir) ?? (Number(startSeq) || 1);
      seqByDir.set(row.dir, nextSeq + 1);
      const { stem, ext } = splitBase(row.currentPath, row.directory);
      const d = row.date ? new Date(row.date) : new Date();
      const valid = Number.isFinite(d.getTime());
      const tokens = {
        seq: String(nextSeq).padStart(digits, '0'),
        name: stem,
        ext,
        year: valid ? String(d.getFullYear()) : '',
        month: valid ? String(d.getMonth() + 1).padStart(2, '0') : '',
        day: valid ? String(d.getDate()).padStart(2, '0') : '',
      };
      const rendered = template.replace(/\{(seq|name|ext|year|month|day)\}/g, (_, k) => tokens[k] ?? '');
      return { ...row, newName: rendered };
    }));
    setError('');
  };

  const cleanSelectedSuffixes = () => {
    setRows(prev=>prev.map(row=>row.checked?{...row,newName:RenameCandidates.cleanNumberSuffix(row.originalName,row.directory)}:row));
    setError('');
  };
  const suggestedCount = rows.filter(r => r.needsRename).length;
  const visibleRows = onlySuggested && suggestedCount > 0 ? rows.filter(r => r.needsRename) : rows;
  const changedRows = rows.filter(r => r.checked && r.newName.trim() && r.newName.trim() !== r.originalName);
  const allVisibleChecked = visibleRows.length > 0 && visibleRows.every(r => r.checked);

  const handleSubmit = async () => {
    if (busy || !changedRows.length) return;
    setBusy(true);
    setError('');
    try {
      const updated = await backend.renameBatch(changedRows.map(r => ({ id: r.id, newName: r.newName })));
      onRenamed(updated.length);
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalDialog id="batchRenameDialog" open={open} preventEscape={busy} onClose={onClose}>
      <h2>{`整理命名 · ${task?.label || '整理任务'}`}</h2>
      <p>
        {suggestedCount > 0
          ? `已自动识别 ${suggestedCount} 项名称相近或不够清晰的文件并默认勾选；名称清晰的文件默认保持不变。`
          : '未发现明显需要改名的文件，默认全部不勾选；如需微调可手动勾选并修改。'}
      </p>

      <div className="batch-template-bar">
        <label>
          命名模板（按目录独立编号）
          <input
            value={template}
            disabled={busy}
            placeholder="例如：发票_{seq}{ext}"
            onChange={e => setTemplate(e.target.value)}
          />
        </label>
        <label>
          起始序号
          <input
            type="number"
            min="0"
            value={startSeq}
            disabled={busy}
            onChange={e => setStartSeq(Number(e.target.value))}
          />
        </label>
        <label>
          序号位数
          <input
            type="number"
            min="1"
            max="6"
            value={padDigits}
            disabled={busy}
            onChange={e => setPadDigits(Number(e.target.value))}
          />
        </label>
        <button type="button" disabled={busy || !rows.some(r => r.checked)} onClick={applyTemplate}>
          套用模板
        </button>
        <button type="button" disabled={busy||!rows.some(r=>r.checked&&RenameCandidates.cleanNumberSuffix(r.originalName,r.directory)!==r.originalName)} onClick={cleanSelectedSuffixes}>清理勾选编号（仅预览）</button>
      </div>

      <div className="batch-rename-list">
        <div className="batch-rename-head">
          <label className="check">
            <input
              type="checkbox"
              checked={allVisibleChecked}
              disabled={busy}
              onChange={e => {
                const checked = e.target.checked;
                const visibleIds = new Set(visibleRows.map(v => v.id));
                setRows(prev => prev.map(r => (visibleIds.has(r.id) ? { ...r, checked } : r)));
              }}
            />
            {`全选当前（${visibleRows.filter(r => r.checked).length}/${visibleRows.length}）`}
          </label>
          <div className="actions" style={{ margin: 0 }}>
            {suggestedCount > 0 && (
              <button
                type="button"
                className="btn-sm btn-ghost"
                onClick={() => setOnlySuggested(v => !v)}
              >
                {onlySuggested ? `查看全部 (${rows.length})` : `仅看建议 (${suggestedCount})`}
              </button>
            )}
            <span>{`待修改 ${changedRows.length} 项`}</span>
          </div>
        </div>

        {visibleRows.map(row => (
          <div key={row.id} className="batch-rename-row">
            <input
              type="checkbox"
              checked={row.checked}
              disabled={busy}
              aria-label={`选择 ${row.originalName}`}
              onChange={e => {
                const checked = e.target.checked;
                setRows(prev => prev.map(r => (r.id === row.id ? { ...r, checked } : r)));
              }}
            />
            <div className="batch-rename-names">
              <small title={row.currentPath}>
                {`${row.originalName}${row.reason ? ` · 建议：${row.reason}` : ' · 名称清晰（无需改名）'}`}
              </small>
              <input
                value={row.newName}
                disabled={busy || !row.checked}
                aria-label={`${row.originalName} 的新名称`}
                onChange={e => {
                  const val = e.target.value;
                  setRows(prev => prev.map(r => (r.id === row.id ? { ...r, newName: val } : r)));
                }}
              />
            </div>
          </div>
        ))}
      </div>

      {error && <p role="alert" className="batch-rename-error">{error}</p>}
      <div className="actions">
        <button type="button" disabled={busy} onClick={onClose}>取消</button>
        <button type="button" className="primary" disabled={busy || !changedRows.length} onClick={handleSubmit}>
          {busy ? '正在重命名…' : `确认重命名（${changedRows.length}）`}
        </button>
      </div>
    </ModalDialog>
  );
}
