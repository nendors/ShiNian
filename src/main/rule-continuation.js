'use strict';
// Narrow, explicitly configured continuation. Only ordinary local copy or
// move may follow a verified copy; never re-evaluate preceding rules or allow
// an implicit overwrite, recycle, script, network action or workflow.
const MAX_DEPTH=8;
function safeArchivalRule(rule){return Boolean(rule&&['copy','move'].includes(rule.action)&&[undefined,null,'rename','skip'].includes(rule.conflictPolicy)&&!rule.script&&!rule.tags?.length&&rule.workflowVersion==null&&rule.workflow==null&&rule.counterVersion==null&&rule.captureVersion==null);}
function validateContinuation(rule){
 if(rule.continueAfterCopy!==undefined&&typeof rule.continueAfterCopy!=='boolean')throw Error('复制后继续匹配设置无效');
 if(rule.continueAfterCopy===true&&(rule.action!=='copy'||!safeArchivalRule(rule)))throw Error('复制后继续匹配只允许普通本地复制、无覆盖、无脚本/标签/动作链/序号或捕获');
}
function eligibleNext(rule){return ['ignore','continue'].includes(rule?.action)||safeArchivalRule(rule);}
module.exports={MAX_DEPTH,safeArchivalRule,validateContinuation,eligibleNext};
