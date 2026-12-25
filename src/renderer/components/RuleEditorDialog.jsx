import React, { useEffect, useState } from 'react';
import { useBackend } from '../backend.jsx';
import { ModalDialog } from './ModalDialog.jsx';
import { KeywordEditorDialog } from './KeywordEditorDialog.jsx';

const EMPTY_FORM = {
  id: '',
  name: '新规则',
  enabled: true,
  matchMode: 'all',
  kind: 'any',
  contains: '',
  notContains: '',
  nameRegex: '',
  extension: '',
  age: 0,
  ageType: 'modified',
  minSizeMB: '',
  maxSizeMB: '',
  action: 'move',
  conflictPolicy: 'rename',
  grouping: 'year',
  subfolderTemplate: '',
  renameTemplate: '',
  destination: '',
  contentContains: '',
  recursive: false,
  maxDepth: 0,
  pruneEmptyDirs: true,
  script: '',
  tags: '',
  sources: [],
  keywords: [],
};

export function RuleEditorDialog({ open, rule, state, onSaveRule, onOpenExclusions, onClose, onMessage }) {
  const backend = useBackend();
  const [form, setForm] = useState(EMPTY_FORM);
  const [keywordDialogOpen, setKeywordDialogOpen] = useState(false);

  useEffect(() => {
    if (!open || !rule) return;
    setForm({
      id: rule.id || crypto.randomUUID(),
      name: rule.name ?? '新规则',
      enabled: rule.enabled !== false,
      matchMode: rule.matchMode || 'all',
      kind: rule.kind || 'any',
      contains: rule.contains || '',
      notContains: rule.notContains || '',
      nameRegex: rule.nameRegex || '',
      extension: rule.extension || '',
      age: rule.age ?? 0,
      ageType: rule.ageType || 'modified',
      minSizeMB: rule.minSizeMB || '',
      maxSizeMB: rule.maxSizeMB || '',
      action: rule.action || 'move',
      conflictPolicy: rule.conflictPolicy || 'rename',
      grouping: rule.grouping || 'year',
      subfolderTemplate: rule.subfolderTemplate || '',
      renameTemplate: rule.renameTemplate || '',
      destination: rule.destination || '',
      contentContains: rule.contentContains || '',
      recursive: !!rule.recursive,
      maxDepth: rule.maxDepth ?? 0,
      pruneEmptyDirs: rule.pruneEmptyDirs ?? true,
      script: rule.script || '',
      tags: Array.isArray(rule.tags) ? rule.tags.join('，') : (rule.tags || ''),
      sources: [...(rule.sources || [])],
      keywords: structuredClone(rule.keywords ?? state.keywords ?? []),
    });
    setKeywordDialogOpen(false);
  }, [open, rule]);

  const updateField = (key, value) => setForm(prev => ({ ...prev, [key]: value }));

  const handleSubmit = async e => {
    e.preventDefault();
    await onSaveRule({
      id: form.id,
      name: form.name,
      enabled: !!form.enabled,
      matchMode: form.matchMode,
      kind: form.kind,
      contains: form.contains,
      notContains: form.notContains,
      nameRegex: form.nameRegex,
      extension: form.extension,
      age: Number(form.age || 0),
      ageType: form.ageType,
      minSizeMB: Number(form.minSizeMB || 0),
      maxSizeMB: Number(form.maxSizeMB || 0),
      action: form.action,
      conflictPolicy: form.conflictPolicy,
      grouping: form.grouping,
      subfolderTemplate: form.subfolderTemplate,
      renameTemplate: form.renameTemplate,
      destination: form.destination,
      contentContains: form.contentContains,
      recursive: !!form.recursive,
      maxDepth: Number(form.maxDepth || 0),
      pruneEmptyDirs: Boolean(form.recursive && form.pruneEmptyDirs),
      script: form.script,
      tags: state.tagsAvailable ? form.tags.split(/[,，]/).map(t => t.trim()).filter(Boolean) : [],
      sources: [...form.sources],
      keywords: structuredClone(form.keywords),
    });
  };

  const hasAdvanced = Boolean(
    form.script
    || (state.tagsAvailable && form.tags.trim())
    || form.notContains
    || form.nameRegex
    || form.minSizeMB
    || form.maxSizeMB
    || form.renameTemplate
    || form.subfolderTemplate
    || form.conflictPolicy !== 'rename',
  );

  return (
    <>
      <ModalDialog id="editor" open={open} onClose={onClose}>
        <form id="ruleForm" onSubmit={handleSubmit}>
          <h2>编辑自动化规则</h2>
          <input name="id" type="hidden" value={form.id} />
          <label>
            规则名称
            <input name="name" required maxLength={80} value={form.name} onChange={e => updateField('name', e.target.value)} />
          </label>

          <section className="rule-sources">
            <h3>来源文件夹</h3>
            <p>默认仅处理所选目录第一层；未添加来源的规则不会自动运行。</p>
            <div id="ruleSources">
              {form.sources.length === 0 ? (
                <p className="empty">尚未添加来源</p>
              ) : (
                form.sources.map(folder => {
                  const isSaved = state.rules.some(r => (r.sources || []).includes(folder));
                  const excl = state.watchExclusions?.[folder];
                  const exclCount = (excl?.names?.length || 0) + (excl?.patterns?.length || 0);
                  return (
                    <div key={folder} className="watch-item">
                      <span>{folder + (exclCount ? ` · ${exclCount} 条排除规则` : '')}</span>
                      <button
                        type="button"
                        disabled={!isSaved}
                        title={isSaved ? '设置该来源目录的排除规则' : '请先保存规则后再设置排除'}
                        onClick={() => onOpenExclusions(folder)}
                      >
                        排除设置
                      </button>
                      <button
                        type="button"
                        onClick={() => updateField('sources', form.sources.filter(v => v !== folder))}
                      >
                        移除
                      </button>
                    </div>
                  );
                })
              )}
            </div>
            <button
              type="button"
              id="ruleSourcePick"
              onClick={async () => {
                try {
                  const folder = await backend.choose();
                  if (folder && !form.sources.includes(folder)) {
                    updateField('sources', [...form.sources, folder]);
                  }
                } catch (err) {
                  onMessage(err.message);
                }
              }}
            >
              ＋ 添加来源文件夹
            </button>
            <p style={{ marginTop: 10 }}>
              <label className="check">
                <input
                  name="recursive"
                  type="checkbox"
                  checked={!!form.recursive}
                  onChange={e => updateField('recursive', e.target.checked)}
                />
                递归拆开所有子文件夹内的文件（实时监控 / 立即运行 / 计划任务均生效）
              </label>
            </p>
            {form.recursive && (
              <div style={{ paddingLeft: 20, marginTop: 6 }}>
                <p style={{ margin: '0 0 8px' }}>
                  <label className="check">
                    <input
                      name="pruneEmptyDirs"
                      type="checkbox"
                      checked={!!form.pruneEmptyDirs}
                      onChange={e => updateField('pruneEmptyDirs', e.target.checked)}
                    />
                    移走文件后自动删除留下的空子文件夹（不删除来源根目录，撤销时自动恢复目录）
                  </label>
                </p>
                <label>
                  最大递归深度（0 为不限深度，直接递归到所有最底层文件）
                  <input
                    name="maxDepth"
                    type="number"
                    min="0"
                    max="100"
                    value={form.maxDepth}
                    onChange={e => updateField('maxDepth', e.target.value)}
                  />
                </label>
              </div>
            )}
          </section>

          <div className="form-grid">
            <label>
              条件逻辑
              <select name="matchMode" value={form.matchMode} onChange={e => updateField('matchMode', e.target.value)}>
                <option value="all">满足全部条件（All）</option>
                <option value="any">满足任一条件（Any）</option>
              </select>
            </label>
            <label>
              项目类型
              <select name="kind" value={form.kind} onChange={e => updateField('kind', e.target.value)}>
                <option value="any">文件和文件夹</option>
                <option value="file">仅文件</option>
                <option value="folder">仅文件夹</option>
              </select>
            </label>
            <label>
              文件名包含
              <input name="contains" placeholder="留空匹配全部" value={form.contains} onChange={e => updateField('contains', e.target.value)} />
            </label>
            <label>
              扩展名
              <input name="extension" placeholder="例如 pdf,docx" value={form.extension} onChange={e => updateField('extension', e.target.value)} />
            </label>
            <label>
              时间条件（至少 N 天前）
              <input name="age" type="number" min="0" value={form.age} onChange={e => updateField('age', e.target.value)} />
            </label>
            <label>
              时间基准
              <select name="ageType" value={form.ageType} onChange={e => updateField('ageType', e.target.value)}>
                <option value="modified">修改时间</option>
                <option value="created">创建时间</option>
              </select>
            </label>
            <label>
              执行动作
              <select name="action" value={form.action} onChange={e => updateField('action', e.target.value)}>
                <option value="move">移动</option>
                <option value="copy">复制</option>
                <option value="trash">移入回收站</option>
              </select>
            </label>
            <label hidden={form.action === 'trash'}>
              分组方式
              <select name="grouping" value={form.grouping} onChange={e => updateField('grouping', e.target.value)}>
                <option value="year">归档年份</option>
                <option value="month">归档年月</option>
                <option value="extension">扩展名</option>
                <option value="custom">自定义路径模板</option>
              </select>
            </label>
            <label>
              文件内容包含（含图片 OCR）
              <input
                name="contentContains"
                placeholder="输入要识别并匹配的文字，例如：发票"
                value={form.contentContains}
                onChange={e => updateField('contentContains', e.target.value)}
              />
              <small>图片、扫描版 PDF 会自动进行本地中英文 OCR；文本 PDF、现代 Office 与文本文件直接提取文字。</small>
            </label>
          </div>

          {form.action !== 'trash' && form.grouping === 'custom' && (
            <label>
              自定义子目录模板
              <input
                name="subfolderTemplate"
                placeholder="例如：{year}/{month}/{keyword}（支持 {year} {month} {day} {keyword} {rule}）"
                value={form.subfolderTemplate}
                onChange={e => updateField('subfolderTemplate', e.target.value)}
              />
            </label>
          )}

          <article
            className="panel keyword-panel"
            id="keywordPanel"
            hidden={form.action === 'trash' || (form.grouping !== 'year' && form.grouping !== 'custom')}
          >
            <div className="row">
              <h3>年份内的关键词分类 <span>KEYWORDS</span></h3>
              <button id="manageKeywords" type="button" onClick={() => setKeywordDialogOpen(true)}>管理分类</button>
            </div>
            <p>每个分类对应一个文件夹，同义词归入同一分类；从上到下优先匹配。</p>
            <div id="keywordSummary" className="keyword-summary">
              {!form.keywords.length ? (
                '尚未设置分类，文件直接归入年份目录。'
              ) : (
                <>
                  {form.keywords.slice(0, 8).map((item, idx) => {
                    const name = typeof item === 'string' ? item : item.name;
                    const title = typeof item === 'string' ? item : [item.name, ...item.aliases].join('、');
                    return (
                      <span key={idx} className="keyword-chip" title={title}>
                        {name + (item.aliases?.length ? ` · ${item.aliases.length} 个同义词` : '')}
                      </span>
                    );
                  })}
                  {form.keywords.length > 8 && <span>{`另有 ${form.keywords.length - 8} 个分类`}</span>}
                </>
              )}
            </div>
          </article>

          <div hidden={form.action === 'trash'}>
            <label>
              规则专用目标目录
              <input name="destination" readOnly placeholder="使用工作台归档位置" value={form.destination} />
            </label>
            <div className="actions">
              <button
                type="button"
                id="ruleDestination"
                onClick={async () => {
                  try {
                    const p = await backend.choose();
                    if (p) updateField('destination', p);
                  } catch (err) {
                    onMessage(err.message);
                  }
                }}
              >
                选择目录
              </button>
              <button type="button" id="ruleDestinationReset" onClick={() => updateField('destination', '')}>清除</button>
            </div>
          </div>

          <p>
            <label className="check">
              <input name="enabled" type="checkbox" checked={!!form.enabled} onChange={e => updateField('enabled', e.target.checked)} /> 启用此规则
            </label>
          </p>

          <details id="ruleAdvanced" open={hasAdvanced}>
            <summary>高级条件、重命名模板、子目录递归与归档后动作</summary>
            <div className="form-grid">
              <label>
                文件名不包含（逗号分隔）
                <input name="notContains" placeholder="例如：草稿,备份" value={form.notContains} onChange={e => updateField('notContains', e.target.value)} />
              </label>
              <label>
                文件名正则（忽略大小写）
                <input name="nameRegex" placeholder="例如：^IMG_\\d{8}" value={form.nameRegex} onChange={e => updateField('nameRegex', e.target.value)} />
              </label>
              <label>
                最小文件大小（MB）
                <input name="minSizeMB" type="number" min="0" step="0.1" placeholder="不限" value={form.minSizeMB} onChange={e => updateField('minSizeMB', e.target.value)} />
              </label>
              <label>
                最大文件大小（MB）
                <input name="maxSizeMB" type="number" min="0" step="0.1" placeholder="不限" value={form.maxSizeMB} onChange={e => updateField('maxSizeMB', e.target.value)} />
              </label>
              <label hidden={form.action === 'trash'}>
                同名冲突策略
                <select name="conflictPolicy" value={form.conflictPolicy} onChange={e => updateField('conflictPolicy', e.target.value)}>
                  <option value="rename">自动重命名（保留双方）</option>
                  <option value="skip">跳过不处理</option>
                  <option value="overwrite">覆盖目标文件</option>
                </select>
              </label>
              <label hidden={form.action === 'trash'}>
                文件重命名模板
                <input
                  name="renameTemplate"
                  placeholder="留空保持原名，例如：{year}-{month}-{day}_{name}{ext}"
                  value={form.renameTemplate}
                  onChange={e => updateField('renameTemplate', e.target.value)}
                />
              </label>
            </div>
            <label>
              归档后脚本
              <input name="script" readOnly placeholder="可选：在归档成功后执行" value={form.script} />
              <small>参数 1 为原路径，参数 2 为归档路径。超时 60 秒；脚本外部副作用不支持撤销。</small>
            </label>
            <div className="actions">
              <button
                id="scriptPick"
                type="button"
                onClick={async () => {
                  try {
                    const p = await backend.scriptPick();
                    if (p) updateField('script', p);
                  } catch (err) {
                    onMessage(err.message);
                  }
                }}
              >
                选择脚本
              </button>
              <button id="scriptClear" type="button" onClick={() => updateField('script', '')}>清除脚本</button>
            </div>
            <label id="finderTags" hidden={!state.tagsAvailable}>
              Finder 标签（逗号分隔）
              <input name="tags" placeholder="macOS 专用，例如：工作，已归档" value={form.tags} onChange={e => updateField('tags', e.target.value)} />
            </label>
          </details>

          <div className="actions">
            <button type="button" id="cancelEdit" onClick={onClose}>取消</button>
            <button className="primary" type="submit">保存规则</button>
          </div>
        </form>
      </ModalDialog>

      <KeywordEditorDialog
        open={keywordDialogOpen}
        savedKeywords={form.keywords}
        onClose={() => setKeywordDialogOpen(false)}
        onSave={async keywords => {
          const validated = await backend.validateKeywords(keywords);
          updateField('keywords', validated);
          onMessage('分类已更新到规则草稿，保存规则后生效');
        }}
      />
    </>
  );
}
