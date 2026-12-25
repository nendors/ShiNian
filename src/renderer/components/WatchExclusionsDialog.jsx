import React, { useEffect, useRef, useState } from 'react';
import { useBackend } from '../backend.jsx';
import { ModalDialog } from './ModalDialog.jsx';

export function WatchExclusionsDialog({ open, folder, rule, onSaved, onClose }) {
  const backend = useBackend();
  const [namesText, setNamesText] = useState('');
  const [patternsText, setPatternsText] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [matches, setMatches] = useState(null);
  const [busy, setBusy] = useState(false);
  const revisionRef = useRef(0);

  const buildValue = (names = namesText, patterns = patternsText, cs = caseSensitive) => {
    const lines = text => text.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    return { names: lines(names), patterns: lines(patterns), caseSensitive: cs };
  };

  const runPreview = async (targetFolder, value) => {
    const revision = ++revisionRef.current;
    setStatus('正在读取匹配项…');
    setError('');
    setMatches(null);
    try {
      const result = await backend.previewExclusions(targetFolder, value);
      if (revision !== revisionRef.current) return;
      setStatus(`已检查 ${result.scanned} 项，匹配 ${result.total} 项${result.truncated ? '（展示前 200 项）' : ''}`);
      setMatches(result);
    } catch (err) {
      if (revision === revisionRef.current) {
        setStatus('预览失败');
        setError(err.message);
      }
    }
  };

  useEffect(() => {
    if (!open || !folder) return;
    const names = (rule?.names || []).join('\n');
    const patterns = (rule?.patterns || []).join('\n');
    const cs = !!rule?.caseSensitive;
    setNamesText(names);
    setPatternsText(patterns);
    setCaseSensitive(cs);
    setError('');
    setMatches(null);
    runPreview(folder, buildValue(names, patterns, cs));
  }, [backend, open, folder, rule]);

  const markDirty = () => {
    revisionRef.current++;
    setMatches(null);
    setStatus('规则已修改，请重新预览');
    setError('');
  };

  const handleSave = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const nextState = await backend.saveExclusions(folder, buildValue());
      revisionRef.current++;
      onSaved(nextState);
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalDialog
      id="watchExclusionsDialog"
      open={open}
      preventEscape={busy}
      onClose={() => { revisionRef.current++; onClose(); }}
    >
      <h2>来源目录排除设置</h2>
      <p id="exclusionFolder" className="path">{folder || ''}</p>
      <p>同一来源目录的所有规则共用此设置。只匹配第一层名称；命中文件夹时整体排除。手动拖放不受影响。</p>
      <label>
        精确名称（每行一个）
        <textarea
          id="exclusionNames"
          rows={3}
          placeholder={'临时资料\n不整理.txt'}
          disabled={busy}
          value={namesText}
          onChange={e => { setNamesText(e.target.value); markDirty(); }}
        />
      </label>
      <label>
        正则表达式（每行一条，不加 / 分隔符）
        <textarea
          id="exclusionPatterns"
          rows={3}
          placeholder={'^备份\n\\.(tmp|bak)$'}
          disabled={busy}
          value={patternsText}
          onChange={e => { setPatternsText(e.target.value); markDirty(); }}
        />
      </label>
      <label className="check">
        <input
          id="exclusionCase"
          type="checkbox"
          disabled={busy}
          checked={caseSensitive}
          onChange={e => { setCaseSensitive(e.target.checked); markDirty(); }}
        />
        区分大小写
      </label>
      <div className="actions">
        <button id="previewExclusions" type="button" onClick={() => runPreview(folder, buildValue())}>预览匹配</button>
        <span id="exclusionStatus" role="status">{status}</span>
      </div>
      <div id="exclusionMatches">
        {matches && !matches.total && '当前没有匹配项。'}
        {matches?.items?.map(item => (
          <div key={item.path} className="exclusion-match">
            <span title={item.path}>{`${item.kind === 'folder' ? '文件夹' : item.kind === 'file' ? '文件' : '其他'} · ${item.name}`}</span>
            <button type="button" onClick={() => backend.open(item.path)}>定位</button>
          </div>
        ))}
      </div>
      <p id="exclusionError" role="alert">{error}</p>
      <div className="actions">
        <button id="cancelExclusions" type="button" disabled={busy} onClick={() => { revisionRef.current++; onClose(); }}>取消</button>
        <button id="saveExclusions" type="button" className="primary" disabled={busy} onClick={handleSave}>保存排除规则</button>
      </div>
    </ModalDialog>
  );
}
