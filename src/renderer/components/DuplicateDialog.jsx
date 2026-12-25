import React from 'react';
import { useBackend } from '../backend.jsx';
import { ModalDialog } from './ModalDialog.jsx';

export function DuplicateDialog({ open, item, onKeepDuplicate, onClose }) {
  const backend = useBackend();
  return (
    <ModalDialog id="duplicateDialog" open={open} onClose={onClose}>
      <h2>历史重复记录</h2>
      <p id="duplicateSummary">
        {item ? `${item.source}：这是历史待核实记录。重新执行时会在归档目录内跨年份、分类和子文件夹查重，核实新副本后自动回收旧重复副本。` : ''}
      </p>
      <div id="duplicateList">
        {(item?.duplicates || []).map((group, idx) => (
          <article key={idx} className="rule-card">
            <strong>{`${group.size.toLocaleString()} 字节 · SHA-256 ${group.hash.slice(0, 16)}…`}</strong>
            {group.files.map((f, fIdx) => (
              <div key={fIdx} className="preview-item">
                <p>{`${f.source ? '本次来源' : '目录已有'}：${f.file}`}</p>
                <button onClick={() => backend.open(f.file)}>定位文件</button>
              </div>
            ))}
          </article>
        ))}
      </div>
      <div className="actions">
        <button id="closeDuplicate" onClick={onClose}>关闭</button>
        <button id="keepDuplicate" className="primary" onClick={() => item && onKeepDuplicate(item)}>
          迁移新文件并回收旧重复副本
        </button>
      </div>
    </ModalDialog>
  );
}
