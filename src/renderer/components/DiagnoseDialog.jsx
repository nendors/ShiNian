import React, { useEffect, useRef, useState } from 'react';
import { useBackend } from '../backend.jsx';
import { ModalDialog } from './ModalDialog.jsx';
import { RuleEvidence } from './RuleEvidence.jsx';

const DATE_LABEL = {filename:'文件名年份',modified:'修改日期',created:'创建日期',exif:'照片拍摄日期'};
export function DiagnoseDialog({ open, onClose, rules = [] }) {
  const backend = useBackend();
  const [filePath, setFilePath] = useState('');
  const [ruleId, setRuleId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [report, setReport] = useState(null);
  const requestId = useRef(0);

  useEffect(() => {
    if (!open) { requestId.current++; setBusy(false); }
  }, [open]);

  const runDiagnose = async (target, scope=ruleId) => {
    const id=++requestId.current;
    setBusy(true); setError(''); setReport(null);
    try {
      const result=await backend.diagnose(target, scope || null);
      if(id===requestId.current) setReport(result);
    } catch (err) {
      if(id===requestId.current) { setError(err.message); setReport(null); }
    } finally {
      if(id===requestId.current) setBusy(false);
    }
  };

  const handlePick = async kind => {
    const id=++requestId.current;setBusy(true);setError('');
    try {
      const picked=await backend.pickFile(kind);
      if(id!==requestId.current)return;
      if(!picked){setBusy(false);return;}
      setFilePath(picked);
      await runDiagnose(picked);
    } catch (err) {
      if(id===requestId.current){setError(err.message);setBusy(false);}
    }
  };

  return (
    <ModalDialog id="diagnoseDialog" open={open} onClose={onClose}>
      <h2>规则状态与匹配诊断</h2>
      <p>选择一个文件或文件夹，查看当前规则为何命中、何处短路、为何不执行。诊断不会移动、改名或回收文件。</p>
      <label>诊断范围<select aria-label="诊断规则范围" value={ruleId} disabled={busy} onChange={e=>{setRuleId(e.target.value);setReport(null);if(filePath)runDiagnose(filePath,e.target.value);}}>
        <option value="">全部规则（按真实优先级）</option>
        {rules.map(r=><option key={r.id} value={r.id}>{r.name}{r.enabled?'':'（停用）'}</option>)}
      </select></label>
      <div className="actions">
        <button type="button" className="primary" disabled={busy} onClick={() => handlePick('file')}>{busy?'正在分析…':'选择文件并诊断'}</button>
        <button type="button" disabled={busy} onClick={() => handlePick('directory')}>选择文件夹</button>
        {filePath && <button type="button" disabled={busy} onClick={()=>runDiagnose(filePath)}>重新诊断</button>}
      </div>
      {filePath && <p className="path">{filePath}</p>}
      {error && <p role="alert">{error}</p>}
      {report && (
        <div className="diagnose-results">
          <p>{report.directory?'文件夹':`大小 ${(report.size / 1024).toFixed(1)} KB`}{report.dateInfo?.date?' · 识别日期 '+new Date(report.dateInfo.date).toLocaleDateString()+'（'+(DATE_LABEL[report.dateInfo.dateSource] || '日期来源待核')+'）':''}</p>
          {report.winnerRuleId === undefined && !report.blocked ? <p>当前后端未提供首命中证据，不推断实际执行结果。</p> : null}
          <RuleEvidence evidence={report} diagnosis />
        </div>
      )}
      <div className="actions"><button type="button" onClick={onClose}>关闭</button></div>
    </ModalDialog>
  );
}
