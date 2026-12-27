'use strict';

const advanced=require('./advanced-conditions');
const MAX_DEPTH=6,MAX_NODES=64;
const KEYS=['kind','contains','notContains','extension','age','minSizeMB','maxSizeMB','nameRegex','contentContains','always',...advanced.KEYS];
const LABELS={
  kind:'项目类型',contains:'文件名包含',notContains:'文件名不包含',extension:'扩展名',
  ...advanced.LABELS,age:'文件年龄',minSizeMB:'文件大小下限',maxSizeMB:'文件大小上限',nameRegex:'文件名正则',contentContains:'文件内容包含',always:'无额外条件（始终匹配）',
};
const groupNames={all:'所有条件（AND）',any:'任一条件（OR）',none:'无条件命中（NONE）'};
const hasTreeConfig=rule=>Object.hasOwn(rule,'conditionVersion')||Object.hasOwn(rule,'conditionTree');
const leafCost=key=>(key==='nameRegex'||key==='baseNameRegex')?'regex':['contentContains','contentNotContains','contentEmpty'].includes(key)?'content':(key==='childCount'||key==='nativeLock'||key==='macDeclaredType'||key==='windowsDeclaredMime'||key==='linuxDeclaredMime'||key==='fileKind'||key==='imageDimension'||key==='audioProperty'||key==='videoProperty'||['downloadHost','downloadPath','macDownloadHost','macDownloadPath','mailHeaderFrom'].includes(key)||key.startsWith('macFinder')||key.startsWith('macLastUsed')||key.startsWith('windowsRecentRecord')||key.startsWith('local')||key.startsWith('firstSeen')||key.startsWith('lastSuccess'))?'structure':'metadata';
function schemaError(message,nodePath='root'){
  return Object.assign(new Error('复合条件结构无效：'+message+'（'+nodePath+'）'),{code:'RULE_SCHEMA_INVALID',nodePath});
}
function activeLegacyConditions(rule){
  return Boolean(rule.kind&&rule.kind!=='any'||rule.contains||rule.notContains||rule.extension||rule.nameRegex||rule.contentContains||['age','minSizeMB','maxSizeMB'].some(key=>rule[key]!=null&&rule[key]!==''&&Number(rule[key])!==0));
}
function validateConditionTree(rule,{validateRegex=null}={}){
  if(rule.conditionVersion!==2)throw schemaError('必须显式设置 conditionVersion:2');
  if(activeLegacyConditions(rule))throw schemaError('新条件树不得与启用的旧版平面条件混用；请先显式迁移');
  if(rule.conditionTree?.type!=='group')throw schemaError('根节点必须为条件组');
  const seen=new Set();let count=0;
  function visit(node,nodePath,depth){
    if(!node||typeof node!=='object'||Array.isArray(node)||seen.has(node))throw schemaError('节点必须为独立对象',nodePath);
    if(depth>MAX_DEPTH||++count>MAX_NODES)throw schemaError('超过最多 '+MAX_DEPTH+' 层或 '+MAX_NODES+' 个节点限制',nodePath);
    seen.add(node);
    if(node.type==='group'){
      if(!Object.hasOwn(groupNames,node.op))throw schemaError('分组选项只能为 all、any 或 none',nodePath);
      if(!Array.isArray(node.children)||!node.children.length||node.children.length>MAX_NODES)throw schemaError('分组至少一个子条件且数量有限',nodePath);
      node.children.forEach((child,index)=>visit(child,nodePath+'.'+index,depth+1));
      return;
    }
    if(node.type!=='condition'||!KEYS.includes(node.key))throw schemaError('未知条件类型',nodePath);
    const {key,value}=node;if(rule.action==='trash'&&key==='windowsRecentRecordWithinDays')throw schemaError('Windows路径记录不是实际打开时间，不允许直接用作回收站规则',nodePath);
    if(rule.action==='trash'&&key==='mailHeaderFrom')throw schemaError('邮件头部可伪造，不允许直接触发回收站',nodePath);
    if(rule.action==='trash'&&['downloadPath','macDownloadHost','macDownloadPath'].includes(key))throw schemaError('来源标记可由外部程序改变，不允许直接用来源路径触发回收站',nodePath);
    if(rule.action==='trash'&&key==='nativeLock')throw schemaError('原生锁证据不代表未来可写状态，不允许直接触发回收站',nodePath);
    if(rule.action==='trash'&&key==='childCount'&&value?.scope==='recursive')throw schemaError('递归计数条件不允许直接触发回收站，先使用安全复制或移动核对',nodePath);
    if(rule.action==='trash'&&key.startsWith('macFinder'))throw schemaError('Finder可变属性不能直接触发回收站，先使用安全复制或移动核对',nodePath);
    if(rule.action==='trash'&&['macDeclaredType','windowsDeclaredMime','linuxDeclaredMime'].includes(key))throw schemaError('系统登记扩展名类型不证明内容，不允许直接触发回收站',nodePath);
    if(rule.action==='trash'&&key==='fileKind')throw schemaError('文件头签名不代表完整内容，不允许直接触发回收站',nodePath);
    if(rule.action==='trash'&&key==='videoProperty')throw schemaError('视频容器属性不能证明完整内容，不允许直接触发回收站',nodePath);
    if(rule.action==='trash'&&key==='audioProperty')throw schemaError('音频容器属性不能证明完整内容，不允许直接触发回收站',nodePath);
    if(rule.action==='trash'&&key==='imageDimension')throw schemaError('图片头部尺寸不代表完整内容，不允许直接触发回收站',nodePath);
    if(rule.action==='trash'&&key==='customPredicate')throw schemaError('自定义表达式不允许直接触发回收站，先使用安全复制或移动核对',nodePath);
    if(key==='customPredicate'){try{require('./custom-predicate').compile(value);}catch(error){throw schemaError(error.message,nodePath);}}
    else if(advanced.KEYS.includes(key)){if(!advanced.validAdvanced(key,value))throw schemaError('高级条件参数无效：'+key,nodePath);if(key==='baseNameRegex'&&validateRegex)try{validateRegex(value);}catch(error){throw schemaError(error.message,nodePath);}}
    else if(key==='kind'){
      if(!['file','folder'].includes(value))throw schemaError('项目类型只能为 file 或 folder',nodePath);
    }else if(key==='age'){
      if(!value||typeof value!=='object'||Array.isArray(value)||!Number.isFinite(value.days)||value.days<=0||!['modified','created','legacy-created'].includes(value.basis))throw schemaError('年龄必须含正数 days 与合法 basis',nodePath);
    }else if(key==='minSizeMB'||key==='maxSizeMB'){
      if(!Number.isFinite(value)||value<=0)throw schemaError('大小必须为正数',nodePath);
    }else if(key==='always'){
      if(value!==true)throw schemaError('始终匹配必须显式设置 value:true',nodePath);
    }else{
      const limit=key==='nameRegex'?256:key==='contentContains'?4096:512;
      if(typeof value!=='string'||!value.length||value.length>limit)throw schemaError('字符串条件为空或超出长度 '+limit,nodePath);
      if(key==='nameRegex'&&validateRegex)try{validateRegex(value);}catch(error){throw schemaError(error.message,nodePath);}
    }
  }
  visit(rule.conditionTree,'root',1);
  return rule.conditionTree;
}

// Conversion is a draft helper only. The caller must explicitly opt in and
// clear legacy active fields before saving. "created" preserves the historical
// mtime behavior through the visible legacy-created option.
function legacyConditionTree(rule){
  if(hasTreeConfig(rule))throw schemaError('该规则已声明条件树');
  const children=[],add=(key,value)=>children.push({type:'condition',key,value});
  if(rule.kind&&rule.kind!=='any')add('kind',rule.kind==='folder'?'folder':'file');
  for(const key of ['contains','notContains','extension','nameRegex','contentContains'])if(rule[key]){if(typeof rule[key]!=='string')throw schemaError('旧规则字符串条件无效：'+key);add(key,rule[key]);}
  if(Number(rule.age)>0)add('age',{days:Number(rule.age),basis:rule.ageType==='created'?'legacy-created':'modified'});
  for(const key of ['minSizeMB','maxSizeMB'])if(Number(rule[key])>0)add(key,Number(rule[key]));
  if(!children.length)add('always',true);
  return{type:'group',op:rule.matchMode==='any'?'any':'all',children};
}
function initialCheck(rec,reason){
  if(rec.node.type==='group')return{key:'group',label:groupNames[rec.node.op],operator:rec.node.op,nodePath:rec.path,depth:rec.depth,nodeType:'group',cost:'group',passed:null,status:'not-evaluated',detail:reason};
  return{key:rec.node.key,label:LABELS[rec.node.key],nodePath:rec.path,depth:rec.depth,nodeType:'condition',cost:leafCost(rec.node.key),passed:null,status:'not-evaluated',detail:reason};
}
class ConditionRun{
  constructor(tree,reason='等待条件评估'){
    this.nodes=[];this.leaves=[];
    const build=(node,nodePath,depth,parent)=>{
      const rec={node,path:nodePath,depth,parent,children:[]};
      rec.check=initialCheck(rec,reason);this.nodes.push(rec);
      if(node.type==='group')rec.children=node.children.map((child,index)=>build(child,nodePath+'.'+index,depth+1,rec));
      else this.leaves.push(rec);
      return rec;
    };
    this.root=build(tree,'root',1,null);
  }
  set(rec,check){
    rec.check={...rec.check,...check,nodePath:rec.path,depth:rec.depth,nodeType:'condition',cost:leafCost(rec.node.key)};
    this.recompute();
  }
  recompute(){
    // A decided group stays decided. Children are visited in deterministic
    // cost phases; expensive members of decided groups are not executed.
    for(const rec of [...this.nodes].reverse()){
      if(rec.node.type!=='group'||rec.check.status!=='not-evaluated')continue;
      const statuses=rec.children.map(child=>child.check.status),op=rec.node.op;
      const passed=statuses.filter(status=>status==='passed').length,failed=statuses.filter(status=>status==='failed').length;
      let value=null;
      if(statuses.includes('error')){
        rec.check={...rec.check,status:'error',passed:null,detail:'必要子条件评估异常，保留源项目并停止规则'};
        continue;
      }
      if(op==='all')value=failed?false:passed===statuses.length?true:null;
      else if(op==='any')value=passed?true:failed===statuses.length?false:null;
      else value=passed?false:failed===statuses.length?true:null;
      if(value!==null)rec.check={...rec.check,status:value?'passed':'failed',passed:value,detail:`${groupNames[op]}${value?'成立':'不成立'}：${passed} 个命中、${failed} 个不匹配、${statuses.length-passed-failed} 个未评估`};
    }
  }
  active(rec){
    if(rec.check.status!=='not-evaluated')return false;
    for(let parent=rec.parent;parent;parent=parent.parent)if(parent.check.status!=='not-evaluated')return false;
    return true;
  }
  evidence(reason='条件组已决，不再评估此项'){
    return this.nodes.map(rec=>{
      if(rec.check.status!=='not-evaluated')return rec.check;
      let parent=rec.parent;while(parent&&parent.check.status==='not-evaluated')parent=parent.parent;
      const explanation=parent?parent.check.status==='error'?`祖先条件组 ${parent.path} 评估异常，未执行此项`:`祖先条件组 ${parent.path} 已判定，未执行此项`:reason;
      return{...rec.check,detail:explanation};
    });
  }
  result(){
    const status=this.root.check.status;
    return{matched:status==='passed',status:status==='passed'?'matched':status==='failed'?'not-matched':status,checks:this.evidence(status==='error'?'必要条件评估异常，保留源项目':'条件组已决，未执行此项')};
  }
}
function skippedTreeChecks(rule,reason){
  try{return new ConditionRun(validateConditionTree(rule),reason).evidence(reason);}
  catch{return[{key:'conditionTree',label:'复合条件',passed:null,status:'not-evaluated',detail:reason,cost:'group',nodePath:'root',depth:1,nodeType:'group'}];}
}

// Metadata pass is synchronous and bounded. It is reused for the true
// evaluation's cheapest phase and monitor hints, never executes regex or OCR.
function metadataTreeDecision(rule,leafEvaluator){
  try{
    const run=new ConditionRun(validateConditionTree(rule));
    for(const rec of run.leaves)if(leafCost(rec.node.key)==='metadata'&&run.active(rec))run.set(rec,leafEvaluator(rec.node));
    if(run.root.check.status==='passed')return'matched';
    if(run.root.check.status==='failed')return'not-matched';
    if(run.leaves.some(rec=>run.active(rec)&&['regex','structure'].includes(leafCost(rec.node.key))))return'regex';
    if(run.leaves.some(rec=>run.active(rec)&&leafCost(rec.node.key)==='content'))return'content';
    return'regex';
  }catch{return'regex';}
}
async function evaluateConditionTree(rule,{metadata,regex,content,structure}){
  let run;
  try{run=new ConditionRun(validateConditionTree(rule));}
  catch(error){
    error.ruleEvaluation={matched:false,status:'error',checks:[{key:'conditionTree',label:'复合条件',passed:null,status:'error',detail:error.message,cost:'group',nodePath:error.nodePath||'root',depth:1,nodeType:'group'}]};
    throw error;
  }
  for(const [cost,evaluator]of [['metadata',metadata],['regex',regex],['structure',structure],['content',content]]){
    for(const rec of run.leaves){
      if(leafCost(rec.node.key)!==cost||!run.active(rec))continue;
      try{run.set(rec,cost==='metadata'?evaluator(rec.node):await evaluator(rec.node));}
      catch(caught){
        const error=caught instanceof Error?caught:new Error(String(caught));error.code ||= 'RULE_EVALUATION_ERROR';
        run.set(rec,{passed:null,status:'error',detail:error.message});
        error.ruleEvaluation=run.result();error.ruleEvaluation.status='error';
        throw error;
      }
    }
  }
  return run.result();
}
module.exports={MAX_DEPTH,MAX_NODES,KEYS,LABELS,hasTreeConfig,validateConditionTree,legacyConditionTree,skippedTreeChecks,metadataTreeDecision,evaluateConditionTree};
