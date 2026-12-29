import React, { useEffect, useState } from 'react';
import { useBackend } from '../backend.jsx';
import { ModalDialog } from './ModalDialog.jsx';
import { KeywordEditorDialog } from './KeywordEditorDialog.jsx';
import { ConditionTreeEditor } from './ConditionTreeEditor.jsx';
import {WorkflowEditor} from './WorkflowEditor.jsx';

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
  cleanNumberSuffix: false,
  continueAfterCopy:false,
  destination: '',
  contentContains: '',
  recursive: false,
  maxDepth: 0,
  pruneEmptyDirs: true,
  script: '',
  tags: '',
  sources: [],
  keywords: [],
  conditionVersion: null,
  conditionTree: null,
  workflowVersion:null,workflow:null,captureEnabled:false,capturePattern:'',captureDefinitionsText:'',counterEnabled:false,counterScope:'lifetime',counterStart:1,counterWidth:4,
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
      cleanNumberSuffix: rule.cleanNumberSuffix === true,
      continueAfterCopy:rule.continueAfterCopy===true,
      destination: rule.destination || '',
      contentContains: rule.contentContains || '',
      recursive: !!rule.recursive,
      maxDepth: rule.maxDepth ?? 0,
      pruneEmptyDirs: rule.pruneEmptyDirs ?? true,
      script: rule.script || '',
      tags: Array.isArray(rule.tags) ? rule.tags.join('，') : (rule.tags || ''),
      sources: [...(rule.sources || [])],
      keywords: structuredClone(rule.keywords ?? state.keywords ?? []),
      conditionVersion: rule.conditionVersion ?? null,
      conditionTree: rule.conditionTree ? structuredClone(rule.conditionTree) : null,
      counterEnabled:rule.counterVersion===1,counterScope:rule.counterScope||'lifetime',counterStart:rule.counterStart??1,counterWidth:rule.counterWidth??4,
      workflowVersion:rule.workflowVersion??null,workflow:Array.isArray(rule.workflow)?structuredClone(rule.workflow):null,captureEnabled:rule.captureVersion===1,capturePattern:rule.capturePattern||'',captureDefinitionsText:(Array.isArray(rule.captureDefinitions)?rule.captureDefinitions.filter(d=>d&&typeof d==='object'):[]).map(d=>d.name+':'+d.type).join('\n'),
    });
    setKeywordDialogOpen(false);
  }, [open, rule]);

  const updateField = (key, value) => setForm(prev => ({ ...prev, [key]: value, ...((key==='action'&&value!=='copy'||key==='conflictPolicy'&&value==='overwrite'||['captureEnabled','script','tags'].includes(key)&&value)?{continueAfterCopy:false}:{}), ...(key==='action'&&value==='rename'?{destination:'',grouping:'year',subfolderTemplate:'',conflictPolicy:'skip',renameTemplate:'',cleanNumberSuffix:true,workflowVersion:null,workflow:null,script:'',tags:'',captureEnabled:false,counterEnabled:false,pruneEmptyDirs:false,continueAfterCopy:false}:{}), ...(key==='action'&&['trash','ignore','continue'].includes(value)?{captureEnabled:false,counterEnabled:false,...(['ignore','continue'].includes(value)?{workflowVersion:null,workflow:null,script:'',tags:''}:{})}:{}) }));
  const treeMode = form.conditionVersion === 2;
  const advancedMode=state.developerMode===true;
  const [migrating,setMigrating] = useState(false);
  const [migrationError,setMigrationError] = useState('');
  useEffect(()=>{if(open){setMigrationError('');setMigrating(false)}},[open,rule]);
  async function migrateConditions(){
    if(migrating || treeMode)return;
    setMigrating(true);setMigrationError('');
    try {
      const result=await backend.conditionDraft({...form, age:Number(form.age||0), minSizeMB:Number(form.minSizeMB||0), maxSizeMB:Number(form.maxSizeMB||0)});
      const tree=result.conditionTree || result;
      if(tree?.type!=='group')throw Error('条件组草稿无效');
      setForm(prev=>({...prev, conditionVersion:2,conditionTree:tree}));
    }catch(e){setMigrationError(e.message)}finally{setMigrating(false)}
  }

  const handleSubmit = async e => {
    e.preventDefault();
    await onSaveRule({
      id: form.id,
      name: form.name,
      enabled: !!form.enabled,
      ...(treeMode?{conditionVersion:2,conditionTree:structuredClone(form.conditionTree)}:{}),
      matchMode: treeMode?'all':form.matchMode,
      kind: treeMode?'any':form.kind,
      contains: treeMode?'':form.contains,
      notContains: treeMode?'':form.notContains,
      nameRegex: treeMode?'':form.nameRegex,
      extension: treeMode?'':form.extension,
      age: treeMode?0:Number(form.age || 0),
      ageType: treeMode?'modified':form.ageType,
      minSizeMB: treeMode?0:Number(form.minSizeMB || 0),
      maxSizeMB: treeMode?0:Number(form.maxSizeMB || 0),
      action: form.action,
      conflictPolicy: form.conflictPolicy,
      grouping: form.grouping,
      ...(form.counterEnabled?{counterVersion:1,counterScope:form.counterScope,counterStart:Number(form.counterStart),counterWidth:Number(form.counterWidth)}:{}),
      ...(form.captureEnabled?{captureVersion:1,capturePattern:form.capturePattern,captureDefinitions:form.captureDefinitionsText.split(/\r?\n/).map(line=>line.trim()).filter(Boolean).map(line=>{const [name,...types]=line.split(':');return{name:name.trim(),type:types.join(':').trim()};})}:{}),
      subfolderTemplate: form.subfolderTemplate,
      renameTemplate: form.renameTemplate,
      cleanNumberSuffix: form.cleanNumberSuffix,
      ...(form.continueAfterCopy?{continueAfterCopy:true}:{}),
      destination: form.destination,
      contentContains: treeMode?'':form.contentContains,
      recursive: !!form.recursive,
      maxDepth: Number(form.maxDepth || 0),
      pruneEmptyDirs: Boolean(form.action!=='rename' && form.recursive && form.pruneEmptyDirs),
      ...(form.workflowVersion===1?{workflowVersion:1,workflow:(Array.isArray(form.workflow)?form.workflow.filter(s=>s&&typeof s==='object'):[]).map(({tagsText,localTagsText,...step})=>step.type==='tags'?{...step,tags:(tagsText??step.tags?.join('，')??'').split(/[,，]/).map(t=>t.trim()).filter(Boolean)}:step)}:{}),
      script: form.workflowVersion===1?'':form.script,
      tags: form.workflowVersion===1?[]:state.tagsAvailable ? form.tags.split(/[,，]/).map(t => t.trim()).filter(Boolean) : [],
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
    || form.captureEnabled || form.counterEnabled || form.continueAfterCopy
    || form.renameTemplate
    // Safe suffix cleanup is visible in the ordinary action panel; it must not unfold advanced fields.
    || form.subfolderTemplate
    || form.conflictPolicy !== 'rename',
  );

  return (
    <>
      <ModalDialog id="editor" open={open} onClose={onClose}>
        <form id="ruleForm" onSubmit={handleSubmit}>
          <div className="editor-heading"><div><h2>编辑自动化规则</h2><p>设置来源、匹配条件与执行动作；保存前不会改变当前规则。</p></div><span className="system-chip">规则草稿</span></div>
          <div className="editor-section-nav" aria-label="规则编辑导航">{[['来源','ruleSourceSection'],['条件','ruleConditionSection'],['动作','ruleActionSection'],['高级','ruleAdvanced']].map(([label,id])=><button type="button" key={id} onClick={()=>{const target=document.getElementById(id);if(id==='ruleAdvanced'&&target)target.open=true;target?.scrollIntoView({block:'start',behavior:'instant'});}}>{label}</button>)}</div>
          <input name="id" type="hidden" value={form.id} />
          <label>
            规则名称
            <input name="name" required maxLength={80} value={form.name} onChange={e => updateField('name', e.target.value)} />
          </label>

          <section className="rule-sources" id="ruleSourceSection">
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
                <p style={{ margin: '0 0 8px' }} hidden={form.action==='rename'}>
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

          <section className="panel rule-conditions-panel" id="ruleConditionSection">
            <h3>规则匹配条件</h3>{!advancedMode&&<p className="muted">仅展示常用条件；需要原生属性、复杂组合或动作链时，可在设置中进入开发者模式。现有高级条件不会被丢弃。</p>}
            {treeMode ? <ConditionTreeEditor advanced={advancedMode} tree={form.conditionTree} onChange={v=>updateField('conditionTree',v)}/> : <>
              <p>旧规则保持原判定。可显式迁移到复杂条件组草稿，保存之前不会改变现有规则。</p>
              <button type="button" id="migrateConditions" disabled={migrating} onClick={migrateConditions}>{migrating?'正在转换草稿…':'升级为复杂条件组'}</button>
              {migrationError&&<p role="alert">{migrationError}</p>}
            </>}
          <div className="form-grid" hidden={treeMode}>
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
          </div>
          <div hidden={treeMode}><label>
            文件内容包含（含图片 OCR）
            <input name="contentContains" placeholder="例如：发票" value={form.contentContains} onChange={e => updateField('contentContains', e.target.value)} />
            <small>图片、扫描版 PDF 本地OCR；文本 PDF、现代 Office 与文本文件直接提取文字。</small>
          </label></div>
          </section>
          <div className="form-grid" id="ruleActionSection">
            <label>
              执行动作
              <select name="action" value={form.action} onChange={e => updateField('action', e.target.value)}>
                <option value="move">移动</option>
                <option value="copy">复制</option><option value="rename">原地重命名（不归档）</option>
                <option value="trash" disabled={form.workflowVersion===1}>移入回收站</option><option value="ignore">忽略（保留原件、不修改日期）</option><option value="continue">无副作用，继续匹配下一条</option>
              </select>
            </label>
            <label hidden={['trash','ignore','continue','rename'].includes(form.action)}>
              分组方式
              <select name="grouping" value={form.grouping} onChange={e => updateField('grouping', e.target.value)}>
                <option value="year">归档年份</option>
                <option value="month">归档年月</option>
                <option value="extension">扩展名</option>
                <option value="custom">自定义路径模板</option>
              </select>
            </label>
          </div>

          {!['trash','ignore','continue','rename'].includes(form.action)&&<section className="panel"><label hidden={['trash','ignore','continue','rename'].includes(form.action)} className="check"><input type="checkbox" name="cleanNumberSuffix" checked={form.cleanNumberSuffix} onChange={e=>updateField('cleanNumberSuffix',e.target.checked)} disabled={Boolean(form.renameTemplate)} /> 清理末尾重名编号（如 (1)、（2））</label>
            {form.cleanNumberSuffix && <small>仅未设置重命名模板时生效。仅处理可识别的末尾重名编号，不移除年份或裸数字。确有编号时强制不覆盖；原名被占用则保留编号并核验重复。其他名称仍按同名冲突策略处理。</small>}</section>}
          {form.action==='rename'&&<section className="panel"><h3>原地重命名</h3><p>在原目录内改名，不整理日期、不覆盖、不回收重复文件。每个文件身份和命名模板只执行一次，重启亦不重复。</p><label className="check"><input type="checkbox" checked={form.cleanNumberSuffix} onChange={e=>setForm(prev=>({...prev,cleanNumberSuffix:e.target.checked,renameTemplate:e.target.checked?'':(prev.renameTemplate||'{name}{ext}')}))}/>仅清理末尾重名编号</label>{!form.cleanNumberSuffix&&<label>命名模板<input id="standaloneRenameTemplate" required maxLength={512} value={form.renameTemplate} onChange={e=>updateField('renameTemplate',e.target.value)} placeholder="{year}-{name}{ext}"/></label>}<small>支持 name、ext、year、month、day；必须保留原扩展名，冲突时保留原件。仅普通文件，不支持同步保护目录或额外硬链接。</small></section>}
          {(advancedMode||form.workflowVersion===1)&&!['ignore','continue','rename'].includes(form.action)&&<WorkflowEditor advancedMode={advancedMode} form={form} setForm={setForm} tagsAvailable={state.tagsAvailable} shortcutAvailable={state.shortcutAvailable} platform={state.startupPlatform} onMessage={onMessage}/>}
          {!['trash','ignore','continue','rename'].includes(form.action) && form.grouping === 'custom' && (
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
            hidden={['trash','ignore','continue','rename'].includes(form.action) || (form.grouping !== 'year' && form.grouping !== 'custom')}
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

          <div hidden={['trash','ignore','continue','rename'].includes(form.action)}>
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
            <div className="form-grid" hidden={treeMode}>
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
            </div>
            <div className="form-grid">
              <label hidden={['trash','ignore','continue','rename'].includes(form.action)}>
                同名冲突策略
                <select name="conflictPolicy" disabled={form.counterEnabled} value={form.conflictPolicy} onChange={e => updateField('conflictPolicy', e.target.value)}>
                  <option value="rename">自动重命名（保留不同来源的不同内容）</option>
                  <option value="skip">跳过不处理</option>
                  <option value="overwrite">覆盖目标文件</option>
                </select>
                {form.conflictPolicy==='rename'&&<small>不同来源内容不同时保留双方；完整内容相同可核验回收旧副本。同一来源曾安全归档、原归档未变化的修订更新会保留新版本，旧版本进入系统回收站。</small>}
              </label>
              <label hidden={['trash','ignore','continue','rename'].includes(form.action)}>
                文件重命名模板
                <input
                  name="renameTemplate"
                  placeholder="留空保持原名，例如：{year}-{month}-{day}_{name}{ext}"
                  value={form.renameTemplate}
                  onChange={e => updateField('renameTemplate', e.target.value)}
                />
              </label>
            </div>
            <section hidden={(!advancedMode&&!form.counterEnabled)||['trash','ignore','continue','rename'].includes(form.action)} className="panel"><label className="check"><input type="checkbox" checked={form.counterEnabled} onChange={e=>setForm(prev=>({...prev,counterEnabled:e.target.checked,...(e.target.checked?{continueAfterCopy:false,conflictPolicy:'skip',renameTemplate:prev.renameTemplate.includes('{counter}')?prev.renameTemplate:'{counter}_'+(prev.renameTemplate||'{name}{ext}')}:{})}))}/>启用持久文件序号</label>{form.counterEnabled&&<><div className="form-grid"><label>序号范围<select value={form.counterScope} onChange={e=>updateField('counterScope',e.target.value)}><option value="lifetime">本规则永久递增</option><option value="year">按归档年份独立递增</option><option value="month">按归档年月独立递增</option></select></label><label>起始号<input type="number" min={1} max={99999999} required value={form.counterStart} onChange={e=>updateField('counterStart',e.target.value)}/></label><label>最小补零位数<input type="number" min={1} max={8} required value={form.counterWidth} onChange={e=>updateField('counterWidth',e.target.value)}/></label></div><small>文件名模板使用 {'{counter}'}，必须保留原扩展名；预览不占号，正式归档前本机持久预留。同一身份与内容重复使用相同号、失败允许空号不重用、同名必跳过。修改起始号不倒退，按年/月为归档日期；不自动同步本机序号状态。</small></>}{!form.counterEnabled&&form.renameTemplate.includes('{counter}')&&<small role="alert">请启用持久序号或删除文件名中的 {'{counter}'}。</small>}</section>
            <section hidden={(!advancedMode&&!form.captureEnabled)||['trash','ignore','continue','rename'].includes(form.action)} className="panel"><label className="check"><input type="checkbox" checked={form.captureEnabled} onChange={e=>updateField('captureEnabled',e.target.checked)}/> 启用文件名命名捕获变量</label>{form.captureEnabled&&<><label>捕获正则（命名组）<input required maxLength={256} value={form.capturePattern} onChange={e=>updateField('capturePattern',e.target.value)} placeholder="例如 ^(?<school>.+?)_(?<seq>\d+)\.pdf$"/></label><label>变量定义（每行 名称:类型）<textarea required value={form.captureDefinitionsText} onChange={e=>updateField('captureDefinitionsText',e.target.value)} placeholder={'school:text\nseq:integer\nexamDate:date'}/></label><small>类型 text / integer / date；可在路径或文件名模板使用 {'{capture.school}'}、{'{capture.seq:pad4}'}、{'{capture.examDate:yyyy-MM}'}。不匹配或类型不正确则保留文件，不继续后续规则。</small></>}</section>
            {form.action==='copy'&&(advancedMode||form.continueAfterCopy)&&<section className="panel"><label className="check"><input type="checkbox" checked={form.continueAfterCopy===true} disabled={form.workflowVersion===1||form.conflictPolicy==='overwrite'||form.counterEnabled||form.captureEnabled||Boolean(form.script||form.tags.trim())} onChange={e=>updateField('continueAfterCopy',e.target.checked)}/>运行全部规则时，复制成功后继续匹配剩余规则</label><small>只在首个复制的历史、文件摘要和恢复事务均已确认后，重新匹配原始文件。后续只允许普通复制/移动，不覆盖、不回收旧副本、不自动执行脚本；发现规则或文件变化立即停止。单独运行此规则不会继续。</small></section>}
            <div hidden={(!advancedMode&&!form.script&&!form.tags.trim())||form.workflowVersion===1||['ignore','continue','rename'].includes(form.action)}><label>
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
            </label></div>
          </details>

          <div className="actions editor-footer">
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
