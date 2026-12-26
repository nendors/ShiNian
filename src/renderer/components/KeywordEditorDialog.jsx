import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ModalDialog } from './ModalDialog.jsx';
import PinyinSearch from '../../shared/pinyin-search.js';

const PAGE_SIZE = 20;

export function KeywordEditorDialog({ open, savedKeywords, onSave, onClose }) {
  const [draft, setDraft] = useState([]);
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkText, setBulkText] = useState('');
  const [busy, setBusy] = useState(false);
  const rowsRef = useRef(null);
  const focusLastRef = useRef(false);

  // Initialize before the modal is painted; background state refreshes must
  // not reset an already-open user's draft. Reopening uses the latest values.
  useLayoutEffect(() => {
    if (!open) return;
    const initial = (savedKeywords || []).map(k => (
      typeof k === 'string' ? { name: k, aliases: '' } : { name: k.name, aliases: k.aliases.join('，') }
    ));
    setDraft(initial);
    setPage(0);
    setSearch('');
    setError('');
    setStatus(`共 ${initial.length} 个分类 · 保存后生效`);
    setBulkOpen(false);
  }, [open]);

  useEffect(() => {
    if (focusLastRef.current && rowsRef.current?.lastElementChild) {
      focusLastRef.current = false;
      rowsRef.current.lastElementChild.querySelector('input')?.focus();
    }
  }, [draft, page]);

  const toValues = list => list
    .map(row => ({
      name: row.name.trim(),
      aliases: row.aliases.split(/[,，;；\n|｜]+/).map(s => s.trim()).filter(Boolean),
    }))
    .filter(row => row.name || row.aliases.length);

  const normalizedSearch = search.trim().toLocaleLowerCase();
  const indices = draft
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => !normalizedSearch || PinyinSearch.matches(`${item.name}\n${item.aliases}`, normalizedSearch));
  const pages = Math.max(1, Math.ceil(indices.length / PAGE_SIZE));
  const safePage = Math.min(page, pages - 1);
  const visible = indices.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

  const handleAdd = () => {
    const next = [...draft, { name: '', aliases: '' }];
    focusLastRef.current = true;
    setDraft(next);
    setPage(Math.floor((next.length - 1) / PAGE_SIZE));
    setSearch('');
    setStatus(`共 ${next.length} 个分类 · 保存后生效`);
  };

  const handleImport = () => {
    const imported = bulkText
      .split(/[,，;；\n]+/)
      .map(s => s.trim())
      .filter(Boolean)
      .map(text => {
        const at = text.search(/[=＝]/);
        return {
          name: at < 0 ? text : text.slice(0, at).trim(),
          aliases: at < 0 ? '' : text.slice(at + 1).split(/[|｜]/).join('，'),
        };
      });
    setDraft(imported);
    setPage(0);
    setSearch('');
    setStatus('已导入草稿，请检查后保存');
  };

  const handleSave = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await onSave(toValues(draft));
      onClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalDialog id="keywordDialog" open={open} preventEscape={busy} onClose={onClose}>
      <div className="row">
        <h2>管理关键词分类</h2>
        <button id="addKeyword" type="button" disabled={busy} onClick={handleAdd}>＋ 添加分类</button>
      </div>
      <p>分类名就是年份目录内的文件夹名。同义词支持逗号或换行，无需填写等号和竖线。</p>
      <input
        id="keywordSearch"
        type="search"
        placeholder="搜索分类或同义词"
        aria-label="搜索分类或同义词"
        disabled={busy}
        value={search}
        onChange={e => { setSearch(e.target.value); setPage(0); }}
      />
      <div id="keywordRows" className="keyword-rows" ref={rowsRef}>
        {visible.map(({ item, index }) => (
          <article key={index} className="keyword-edit-row">
            <div className="keyword-fields">
              <label>
                {`${index + 1}. 分类文件夹名`}
                <input
                  value={item.name}
                  maxLength={64}
                  placeholder="例如：发票"
                  disabled={busy}
                  onChange={e => {
                    const next = [...draft];
                    next[index] = { ...next[index], name: e.target.value };
                    setDraft(next);
                  }}
                />
              </label>
              <label>
                同义词（可选）
                <textarea
                  rows={2}
                  value={item.aliases}
                  placeholder={'票据，invoice\n每行或每个逗号分隔一个同义词'}
                  disabled={busy}
                  onChange={e => {
                    const next = [...draft];
                    next[index] = { ...next[index], aliases: e.target.value };
                    setDraft(next);
                  }}
                />
              </label>
            </div>
            <div className="keyword-row-actions">
              {[['上移', -1], ['下移', 1]].map(([label, offset]) => (
                <button
                  key={label}
                  type="button"
                  disabled={busy || index + offset < 0 || index + offset >= draft.length}
                  aria-label={`${label}第 ${index + 1} 个分类`}
                  onClick={() => {
                    const next = [...draft];
                    [next[index], next[index + offset]] = [next[index + offset], next[index]];
                    setDraft(next);
                    if (!normalizedSearch) setPage(Math.floor((index + offset) / PAGE_SIZE));
                  }}
                >
                  {label}
                </button>
              ))}
              <button
                type="button"
                disabled={busy}
                aria-label={`删除第 ${index + 1} 个分类`}
                onClick={() => {
                  const next = draft.filter((_, idx) => idx !== index);
                  setDraft(next);
                  setStatus(`共 ${next.length} 个分类 · 保存后生效`);
                }}
              >
                删除
              </button>
            </div>
          </article>
        ))}
      </div>
      <div id="keywordPager" className="keyword-pager" hidden={pages === 1}>
        <span>{`第 ${safePage + 1}/${pages} 页 · 每页 ${PAGE_SIZE} 个分类`}</span>
        <button type="button" disabled={busy || safePage - 1 < 0} onClick={() => setPage(safePage - 1)}>上一页</button>
        <button type="button" disabled={busy || safePage + 1 >= pages} onClick={() => setPage(safePage + 1)}>下一页</button>
      </div>
      <p id="keywordEmpty" hidden={indices.length > 0}>
        {draft.length ? '没有匹配的分类' : '还没有分类，点击「添加分类」开始配置。'}
      </p>
      <details
        id="keywordBulk"
        open={bulkOpen}
        onToggle={e => {
          const isOpen = e.currentTarget.open;
          setBulkOpen(isOpen);
          if (isOpen) {
            setBulkText(toValues(draft).map(k => (k.aliases.length ? `${k.name}=${k.aliases.join('|')}` : k.name)).join('\n'));
          }
        }}
      >
        <summary>批量文本配置</summary>
        <p>兼容旧写法：每行一个分类，如「发票=票据|invoice」。也可用逗号分隔分类。</p>
        <textarea
          id="keywords"
          rows={5}
          aria-label="批量关键词文本"
          placeholder={'发票=票据|invoice\n合同=协议|contract'}
          disabled={busy}
          value={bulkText}
          onChange={e => setBulkText(e.target.value)}
        />
        <button id="importKeywords" type="button" disabled={busy} onClick={handleImport}>用文本替换当前列表</button>
        <small>替换只修改当前草稿，点击保存后生效。</small>
      </details>
      <p id="keywordError" role="alert">{error}</p>
      <div className="actions">
        <span id="keywordDraftStatus" role="status">{status}</span>
        <button id="cancelKeywords" type="button" disabled={busy} onClick={onClose}>取消</button>
        <button id="saveKeywords" type="button" className="primary" disabled={busy} onClick={handleSave}>
          {busy ? '正在保存…' : '保存分类'}
        </button>
      </div>
    </ModalDialog>
  );
}
