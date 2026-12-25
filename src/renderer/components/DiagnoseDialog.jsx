import React, { useState } from 'react';
import { useBackend } from '../backend.jsx';
import { ModalDialog } from './ModalDialog.jsx';

export function DiagnoseDialog({ open, onClose }) {
  const backend = useBackend();
  const [filePath, setFilePath] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [report, setReport] = useState(null);

  const runDiagnose = async target => {
    setBusy(true);
    setError('');
    try {
      const result = await backend.diagnose(target);
      setReport(result);
    } catch (err) {
      setError(err.message);
      setReport(null);
    } finally {
      setBusy(false);
    }
  };

  const handlePick = async () => {
    try {
      const picked = await backend.pickFile();
      if (!picked) return;
      setFilePath(picked);
      await runDiagnose(picked);
    } catch (err) {
      setError(err.message);
    }
  };

  return (
    <ModalDialog id="diagnoseDialog" open={open} onClose={onClose}>
      <h2>单文件规则诊断</h2>
      <p>选择一个文件，逐条查看每条规则的条件命中详情与预期去向，不会修改文件。</p>
      <div className="actions">
        <button type="button" className="primary" disabled={busy} onClick={handlePick}>
          {busy ? '正在分析…' : '选择文件并诊断'}
        </button>
        {filePath && (
          <button type="button" disabled={busy} onClick={() => runDiagnose(filePath)}>重新诊断</button>
        )}
      </div>
      {filePath && <p className="path">{filePath}</p>}
      {error && <p role="alert">{error}</p>}
      {report && (
        <div className="diagnose-results">
          <p>
            {`大小 ${(report.size / 1024).toFixed(1)} KB · 识别日期 ${new Date(report.dateInfo.date).toLocaleDateString()}（${report.dateInfo.dateSource === 'filename' ? '文件名年份' : report.dateInfo.dateSource === 'modified' ? '修改日期' : '创建日期'}）`}
          </p>
          {report.rules.map(rule => (
            <article key={rule.id} className="rule-card">
              <div className="row">
                <strong>{rule.name}</strong>
                <span>{!rule.enabled ? '已停用' : !rule.sourceMatched ? '来源不匹配' : rule.matched ? '✓ 命中' : '✗ 未命中'}</span>
              </div>
              {rule.sourceMatched && rule.checks.length === 0 && <p>无额外条件，匹配来源内所有项目</p>}
              {rule.checks.map((c, idx) => (
                <p key={idx}>{`${c.passed ? '✓' : '✗'} ${c.label}：${c.detail}`}</p>
              ))}
              {rule.previewTarget && <p>{`预期去向：${rule.previewTarget}`}</p>}
            </article>
          ))}
        </div>
      )}
      <div className="actions">
        <button type="button" onClick={onClose}>关闭</button>
      </div>
    </ModalDialog>
  );
}
