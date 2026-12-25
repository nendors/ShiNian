import React, { useState } from 'react';
const STATUS = {
  matched: '✓ 首条命中',
  'matched-continue':'✓ 已通过，继续匹配',
  'not-matched': '✗ 未命中',
  disabled: '已停用',
  'scope-mismatch': '来源不匹配',
  'not-evaluated': '— 未评估',
  error: '！检查异常',
};
function conditionStatus(check) {
  if (check.status === 'not-evaluated' || check.passed === null && check.status !== 'error') return '— 未检查';
  if (check.status === 'error') return '！检查异常';
  return check.passed === true ? '✓ 通过' : check.passed === false ? '✗ 不通过' : '— 未检查';
}
export function RuleEvidence({ evidence, diagnosis = false }) {
  const [expanded, setExpanded] = useState(false);
  if (!evidence || !Array.isArray(evidence.rules) || (!diagnosis && evidence.version !== 1)) {
    return <p className="muted">旧记录没有保存逐条规则证据；不能据此重建当时的匹配过程。</p>;
  }
  const { rules, blocked, winnerRuleId, winnerRuleName, blockedReason, capture, counter } = evidence;
  const summary = blocked ? '已阻断：' + (blockedReason || '条件检查异常')
    : winnerRuleId ? '首条命中：' + (winnerRuleName || winnerRuleId)
      : evidence.outcome === 'manual' ? '手动整理，不执行自动规则'
      : evidence.outcome === 'fallback' ? '未命中指定规则，采用明确的默认归档路径'
      : '未发现适用规则';
  return <section className="rule-evidence">
    <div className="title-current">
      <strong role="status">{summary}</strong>
      {capture&&<p>{capture.status==='matched'?'命名捕获已核验：'+(Array.isArray(capture.variables)?capture.variables.join('、'):'未知'):'命名捕获失败：'+capture.reason}</p>}
      {counter&&<p>{counter.status==='error'?'持久序号失败：'+counter.reason:(counter.preview?'预览序号（不占号）：':'已预留序号：')+counter.text+' · 范围 '+counter.period+(counter.completed?' · 已完成，不重复归档':counter.previousReservation?' · 同一文件已有登记':'')}</p>}
      <p>{diagnosis ? '检查当前文件和规则的只读证据，不代表已执行。' : '历史保存的当次规则判定；不使用当前规则推测过去。'}</p>
    </div>
    {!diagnosis && rules.length > 0 && <button className="btn-sm" type="button" onClick={() => setExpanded(!expanded)}>{expanded ? '收起规则证据' : '展开规则证据（'+rules.length+'条）'}</button>}
    {(diagnosis || expanded) && rules.map((r,i) => {
      const status = r.status || (!r.enabled ? 'disabled' : !r.sourceMatched ? 'scope-mismatch' : r.matched ? 'matched' : 'not-matched');
      const name = STATUS[status] || '未定义状态';
      return <article className="rule-card rule-evidence-item" key={r.id || i}>
        <div className="row">
          <strong>{i+1}. {r.name}</strong>
          <span className={`evidence-badge evidence-${status}`}>{name}</span>
        </div>
        {r.scope?.detail && <p>来源范围：{r.scope.detail}</p>}
        {r.blockedReason && <p>未继续原因：{r.blockedReason}</p>}
        {r.error?.message && <p role="alert">{r.error.code || '检查异常'}：{r.error.message}</p>}
        {r.sourceMatched && r.checks?.length === 0 && status === 'matched' && <p>无额外条件，当前来源符合范围。</p>}
        {(r.checks || []).map((c,j)=><div className="rule-check" key={c.nodePath || j} style={{marginInlineStart: Math.min(5,Math.max(0,(c.depth || 1)-1))*12}}>
          <strong>{conditionStatus(c)} · {c.label}{c.nodeType === 'group' ? ' ('+({all:'AND',any:'OR',none:'NONE'}[c.operator] || '')+')' : ''}</strong><p>{c.detail}</p>
        </div>)}
        {r.previewTarget && <p>计划去向：{r.previewTarget}</p>}
      </article>;
    })}
  </section>;
}
