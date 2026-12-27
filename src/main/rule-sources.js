const path = require('node:path');
const { pathKey, samePath } = require('../shared/path-key');
const { defaultService: regexService } = require('./rule-regex-service');
const tree=require('./condition-tree');
const advanced=require('./advanced-conditions');
const {validateWorkflow}=require('./workflow-schema');

function inside(parent, child) {
  const r = path.relative(path.resolve(parent), path.resolve(child));
  return !r || (r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r));
}

function matchesSource(rule, file) {
  if (!Array.isArray(rule.sources)) return true;
  const dir = path.dirname(file);
  return rule.sources.some(folder => {
    if (samePath(folder, dir)) return true;
    if (!rule.recursive || !inside(folder, dir)) return false;
    const rel = path.relative(path.resolve(folder), path.resolve(dir));
    const depth = rel ? rel.split(path.sep).length : 0;
    const maxDepth = Number(rule.maxDepth || 0);
    return maxDepth <= 0 || depth <= maxDepth;
  });
}

function findRuleSource(rules, folder) {
  for (const rule of rules) {
    if (!Array.isArray(rule.sources)) continue;
    const match = rule.sources.find(source => samePath(source, folder));
    if (match) return match;
  }
  return null;
}

function hasRuleSource(rules, folder) {
  return findRuleSource(rules, folder) !== null;
}

function splitTerms(value) {
  return String(value || '')
    .split(/[,，]/)
    .map(s => s.trim())
    .filter(Boolean);
}

const CONDITION_ORDER=['kind','contains','notContains','extension','age','minSizeMB','maxSizeMB','nameRegex','contentContains'];
function check(key,label,passed,detail,cost='metadata'){
  return{key,label,passed,status:passed===null?'not-evaluated':passed?'passed':'failed',detail,cost};
}
function itemType(stat,key){
  return typeof stat[key==='file'?'isFile':'isDirectory']==='function' ? stat[key==='file'?'isFile':'isDirectory']() : stat.type===(key==='file'?'file':'directory');
}
function configured(rule){
  return [
    ['kind','项目类型',rule.kind&&rule.kind!=='any','metadata'],
    ['contains','文件名包含',rule.contains,'metadata'],
    ['notContains','文件名不包含',rule.notContains,'metadata'],
    ['extension','扩展名',rule.extension,'metadata'],
    ['age',`距${rule.ageType==='created'?'创建':'修改'}时间`,Number(rule.age)>0,'metadata'],
    ['minSizeMB','文件大小下限',Number(rule.minSizeMB||0)>0,'metadata'],
    ['maxSizeMB','文件大小上限',Number(rule.maxSizeMB||0)>0,'metadata'],
    ['nameRegex','文件名正则',rule.nameRegex,'regex'],
    ['contentContains','文件内容包含',rule.contentContains,'content'],
  ].filter(row=>row[2]);
}
function skippedChecks(rule,reason){
  if(tree.hasTreeConfig(rule))return tree.skippedTreeChecks(rule,reason);
  return configured(rule).map(([key,label,,cost])=>check(key,label,null,reason,cost));
}
function collectMetadataChecks(rule,file,stat){
  const checks=[],baseName=path.basename(file),lowerName=baseName.toLowerCase();
  const isDirectory=itemType(stat,'directory'),isFile=itemType(stat,'file');
  if(rule.kind&&rule.kind!=='any')checks.push(check('kind','项目类型',rule.kind==='folder'?isDirectory:isFile,`要求 ${rule.kind==='folder'?'仅文件夹':'仅文件'}，实际为${isDirectory?'文件夹':isFile?'文件':'其他'}`));
  if(rule.contains)checks.push(check('contains','文件名包含',lowerName.includes(rule.contains.toLowerCase()),`需包含「${rule.contains}」，实际名称「${baseName}」`));
  if(rule.notContains){
    const terms=splitTerms(rule.notContains),hit=terms.find(term=>lowerName.includes(term.toLowerCase()));
    checks.push(check('notContains','文件名不包含',!hit,hit?`命中排除词「${hit}」`:`未包含排除词（${terms.join('、')}）`));
  }
  if(rule.extension){
    const exts=splitTerms(rule.extension).map(x=>'.'+x.replace(/^\./,'').toLowerCase()),actual=path.extname(file).toLowerCase();
    checks.push(check('extension','扩展名',exts.includes(actual),`要求 ${exts.join(' / ')}，实际为 ${actual||'无扩展名'}`));
  }
  if(Number(rule.age)>0){
    // 1.4's execution metadata omitted birthtimeMs, so legacy "created" rules
    // effectively used mtime. Preserve that result instead of silently making
    // a previously unmatched (potentially destructive) rule match in 2.0.
    const legacyCreated=rule.ageType==='created',refMs=stat.mtimeMs,days=Number.isFinite(refMs)?(Date.now()-refMs)/86400000:0,required=Number(rule.age);
    checks.push(check('age',legacyCreated?'距创建时间（旧规则兼容）':'距修改时间',days>=required,`要求 ≥ ${required} 天，实际约 ${days.toFixed(1)} 天${legacyCreated?'；沿用 1.4 实际修改时间匹配语义':''}${stat.ruleTimeProjected?.mtime?'；使用预计规范化后的修改时间':''}`));
  }
  const sizeMB=(stat.size||0)/1048576,min=Number(rule.minSizeMB||0),max=Number(rule.maxSizeMB||0);
  if(min>0)checks.push(check('minSizeMB','文件大小下限',isFile&&sizeMB>=min,isFile?`要求 ≥ ${min} MB，实际 ${sizeMB.toFixed(2)} MB`:'仅适用于文件'));
  if(max>0)checks.push(check('maxSizeMB','文件大小上限',isFile&&sizeMB<=max,isFile?`要求 ≤ ${max} MB，实际 ${sizeMB.toFixed(2)} MB`:'仅适用于文件'));
  return checks;
}

function treeMetadataLeaf(node,file,stat,rule,now){
  if(advanced.KEYS.includes(node.key))return advanced.evaluateMetadata(node,file,stat,rule,now);
  if(node.key==='always')return check('always','无额外条件（始终匹配）',true,'用户显式设置始终匹配');
  if(node.key==='age'){
    const {basis,days}=node.value;
    if(basis==='legacy-created')return collectMetadataChecks({age:days,ageType:'created'},file,stat)[0];
    const created=basis==='created',ref=created?stat.birthtimeMs:stat.mtimeMs,label=created?'距真实创建时间':'距修改时间';
    if(!Number.isFinite(ref)||(created&&ref<=0))throw Object.assign(new Error(label+'不可用，未能判断必要条件；已保留源项目'),{code:'RULE_METADATA_UNAVAILABLE'});
    const actual=(Date.now()-ref)/86400000;
    return check('age',label,actual>=days,`要求 ≥ ${days} 天，实际约 ${actual.toFixed(1)} 天${stat.ruleTimeProjected?.[created?'created':'mtime']?'；预计日期规范化后的时间':''}`);
  }
  const result=collectMetadataChecks({[node.key]:node.value},file,stat)[0];
  if(!result)throw Object.assign(new Error('未知元数据条件：'+node.key),{code:'RULE_SCHEMA_INVALID'});
  return result;
}

async function evaluateTree(rule,file,stat,{extractText,matchRegex,now,protectedRoots}){
  let contentPromise=null;
  try{return await tree.evaluateConditionTree(rule,{
    metadata:node=>treeMetadataLeaf(node,file,stat,rule,now),
    structure:node=>advanced.evaluateStructure(node,file,stat,rule,now,protectedRoots),
    regex:async node=>{
      const value=node.value,input=node.key==='baseNameRegex'&&!itemType(stat,'folder')?path.parse(file).name:path.basename(file),passed=await matchRegex(value,input);
      if(typeof passed!=='boolean')throw Object.assign(new Error('文件名正则服务返回无效结果'),{code:'RULE_REGEX_SERVICE'});
      return check(node.key,node.key==='baseNameRegex'?'基名正则':'文件名正则',passed,`正则 /${value}/i ${passed?'匹配':'不匹配'}「${input}」`,'regex');
    },
    content:async node=>{
      if(!itemType(stat,'file'))return check('contentContains','文件内容包含',false,'仅适用于文件','content');
      if(!extractText)throw Object.assign(new Error('内容识别服务不可用'),{code:'RULE_CONTENT_UNAVAILABLE'});
      if(node.key!=='contentContains')return advanced.evaluateNegativeContent(node,file,stat,()=>contentPromise ||= Promise.resolve().then(()=>extractText(file)));
      contentPromise ||= Promise.resolve().then(()=>extractText(file));
      const text=await contentPromise,passed=text.toLowerCase().includes(node.value.toLowerCase());
      return check('contentContains','文件内容包含',passed,`需包含「${node.value}」，${passed?'已命中':'未命中'}（已提取 ${text.length} 字）`,'content');
    },
  });}catch(error){error.path ||= file;throw error;}
}

// This is only a cheap, synchronous prefetch hint, never an execution result.
// No user regex or OCR runs in the real-time monitor's eligibility loop.
function metadataDecision(rule,file,stat){
  if(!rule.enabled||!matchesSource(rule,file))return 'not-matched';
  if(tree.hasTreeConfig(rule))return tree.metadataTreeDecision(rule,node=>treeMetadataLeaf(node,file,stat,rule));
  const cheap=collectMetadataChecks(rule,file,stat),any=rule.matchMode==='any';
  if(any&&cheap.some(c=>c.passed))return 'matched';
  if(!any&&cheap.some(c=>!c.passed))return 'not-matched';
  if(rule.nameRegex)return 'regex';
  if(rule.contentContains)return itemType(stat,'file')?'content':'not-matched';
  return any&&cheap.length?'not-matched':'matched';
}

async function evaluateRuleConditions(rule,file,stat,{extractText,matchRegex=regexService.test.bind(regexService),now=Date.now(),protectedRoots=[]}={}){
  if(tree.hasTreeConfig(rule))return evaluateTree(rule,file,stat,{extractText,matchRegex,now,protectedRoots});
  const any=rule.matchMode==='any',cheap=collectMetadataChecks(rule,file,stat);
  const checks=new Map(cheap.map(c=>[c.key,c]));
  const complete=(matched,reason)=>{
    for(const omitted of skippedChecks(rule,reason))if(!checks.has(omitted.key))checks.set(omitted.key,omitted);
    return{matched,status:matched?'matched':'not-matched',checks:CONDITION_ORDER.filter(key=>checks.has(key)).map(key=>checks.get(key))};
  };
  const short=()=>any?[...checks.values()].some(c=>c.passed===true):[...checks.values()].some(c=>c.passed===false);
  const shortcutReason=()=>any?'任一条件已命中，无需继续执行昂贵条件':'所有条件模式下已有条件不匹配，无需继续执行昂贵条件';
  const fail=(key,label,cost,error)=>{
    const reason=error instanceof Error?error:new Error(String(error));
    reason.code ||= cost==='regex'?'RULE_REGEX_SERVICE':'RULE_CONTENT_ERROR';
    reason.path ||= file;
    checks.set(key,{...check(key,label,null,reason.message,cost),status:'error'});
    const evaluation=complete(false,'前置条件评估异常，未执行；保留源项目');
    evaluation.status='error';
    reason.ruleEvaluation=evaluation;
    throw reason;
  };
  if(short())return complete(any,shortcutReason());
  if(rule.nameRegex){
    try{
      const passed=await matchRegex(String(rule.nameRegex),path.basename(file));
      if(typeof passed!=='boolean')throw Object.assign(new Error('文件名正则服务返回无效结果'),{code:'RULE_REGEX_SERVICE'});
      checks.set('nameRegex',check('nameRegex','文件名正则',passed,`正则 /${rule.nameRegex}/i ${passed?'匹配':'不匹配'}「${path.basename(file)}」`,'regex'));
    }catch(error){fail('nameRegex','文件名正则','regex',error);}
    if(short())return complete(any,shortcutReason());
  }
  if(rule.contentContains){
    if(!itemType(stat,'file'))checks.set('contentContains',check('contentContains','文件内容包含',false,'仅适用于文件','content'));
    else{
      try{
        if(!extractText)throw Object.assign(new Error('内容识别服务不可用'),{code:'RULE_CONTENT_UNAVAILABLE'});
        const text=await extractText(file),passed=text.toLowerCase().includes(rule.contentContains.toLowerCase());
        checks.set('contentContains',check('contentContains','文件内容包含',passed,`需包含「${rule.contentContains}」，${passed?'已命中':'未命中'}（已提取 ${text.length} 字）`,'content'));
      }catch(error){fail('contentContains','文件内容包含','content',error);}
    }
  }
  return complete(!checks.size||(any?[...checks.values()].some(c=>c.passed):[...checks.values()].every(c=>c.passed)),'条件评估结束');
}

function sourceScope(rule,file){
  const matched=matchesSource(rule,file);
  return{kind:'source',matched,sources:Array.isArray(rule.sources)?[...rule.sources]:null,recursive:Boolean(rule.recursive),maxDepth:Number(rule.maxDepth||0),detail:matched?'位于允许的整理来源内':'不在允许的整理来源或递归深度内'};
}

// Shared first-match evaluator for planning, diagnosing and folder discovery.
// A necessary condition error stops rule selection rather than acting as a
// normal negative condition and falling through to a different action.
async function evaluateOrderedRules(rules,file,stat,{extractText,matchRegex,scope=sourceScope,mode='normal',now=Date.now(),protectedRoots=[]}={}){
  const evidence={version:1,mode,outcome:'not-matched',winnerRuleId:null,winnerRuleName:null,winnerIndex:null,blocked:false,blockedByRuleId:null,blockedReason:null,rules:[]};
  let winner=null,error=null;
  for(const [index,rule]of rules.entries()){
    const ruleScope=scope(rule,file),entry={id:rule.id??null,name:rule.name??'未命名',index,enabled:Boolean(rule.enabled),sourceMatched:Boolean(ruleScope.matched),scope:ruleScope,matchMode:tree.hasTreeConfig(rule)?rule.conditionTree?.op||'all':rule.matchMode||'all',matched:false,checks:[]};
    let reason=null;
    if(!entry.enabled){entry.status='disabled';reason='规则已停用';}
    else if(!entry.sourceMatched){entry.status='scope-mismatch';reason=ruleScope.detail||'整理来源不匹配';}
    else if(winner||error){
      entry.status='not-evaluated';entry.blockedByRuleId=winner?evidence.winnerRuleId:evidence.blockedByRuleId;
      entry.blockedReason=reason=winner?`优先规则「${evidence.winnerRuleName}」已命中，未执行此规则`:`优先规则评估异常，停止后续规则：${evidence.blockedReason}`;
    }else{
      try{
        Object.assign(entry,await evaluateRuleConditions(rule,file,stat,{extractText,matchRegex,now,protectedRoots}));
        if(entry.matched&&rule.action==='continue'){entry.status='matched-continue';entry.continued=true;}
        else if(entry.matched){
          winner=rule;evidence.outcome='matched';evidence.winnerRuleId=entry.id;evidence.winnerRuleName=entry.name;evidence.winnerIndex=index;
        }
      }catch(caught){
        error=caught instanceof Error?caught:new Error(String(caught));error.code ||= 'RULE_EVALUATION_ERROR';
        const evaluated=error.ruleEvaluation;
        Object.assign(entry,evaluated||{checks:[check('evaluation','规则评估',null,error.message)],matched:false,status:'error'});
        entry.status='error';entry.matched=false;entry.error={code:error.code||'RULE_EVALUATION_ERROR',message:error.message};
        if(!evaluated)entry.checks[0].status='error';
        evidence.outcome='blocked';evidence.blocked=true;evidence.blockedByRuleId=entry.id;evidence.blockedReason=entry.error.message;
      }
    }
    if(reason)entry.checks=skippedChecks(rule,reason);
    evidence.rules.push(entry);
  }
  if(error){error.ruleEvidence=evidence;error.path ||= file;}
  return{winner,error,evidence};
}

function validatePattern(pattern,name){
  pattern=String(pattern);
  if(pattern.length>256)throw new Error(`规则「${name||'未命名'}」的正则长度不能超过 256 个字符`);
  // Preserve the existing save-time protection; runtime isolation also catches
  // unsafe ambiguous alternation and old/unvalidated imported expressions.
  if(/(\+|\*|\})\s*\)\s*(\+|\*|\{)/.test(pattern))throw new Error(`规则「${name||'未命名'}」的正则包含高风险嵌套量词，请简化表达式`);
  try{new RegExp(pattern,'i');}catch(error){throw new Error(`规则「${name||'未命名'}」的正则无效：${error.message}`);}
}
function validateRuleConditions(rule){
  require('./rule-continuation').validateContinuation(rule);
  if(rule.action==='rename')require('./in-place-rename-plan').validateRenameRule(rule);
  if(['ignore','continue'].includes(rule.action)&&(rule.script||rule.tags?.length||rule.workflowVersion!=null||rule.workflow!=null||rule.captureVersion!=null||rule.capturePattern))throw Error('忽略或继续匹配规则只能使用无副作用条件，不得绑定脚本、标签、动作链或命名捕获');
  if(tree.hasTreeConfig(rule))tree.validateConditionTree(rule,{validateRegex:pattern=>validatePattern(pattern,rule.name)});
  else if(rule.nameRegex)validatePattern(rule.nameRegex,rule.name);
  validateWorkflow(rule);require('./sequence-counter').validateCounter(rule);require('./capture-variables').captureConfig(rule,pattern=>validatePattern(pattern,rule.name));
  return rule;
}
const validateRuleRegex=validateRuleConditions;
function migrateRuleToConditionTree(rule,conditionTree=tree.legacyConditionTree(rule)){
  const next={...rule,kind:'any',contains:'',notContains:'',extension:'',nameRegex:'',contentContains:'',age:0,ageType:'modified',minSizeMB:0,maxSizeMB:0,matchMode:'all',conditionVersion:2,conditionTree};
  validateRuleConditions(next);
  return{...next,conditionTree:structuredClone(conditionTree)};
}

function migrateSources(rules, watches = []) {
  return rules.map(rule => {
    const raw = Array.isArray(rule.sources) ? rule.sources : watches;
    const deduped = [...new Map(raw.map(folder => [pathKey(folder), folder])).values()];
    return { ...rule, sources: deduped };
  });
}

function watchedFolders(rules) {
  const unique = new Map();
  for (const rule of rules) {
    if (!rule.enabled) continue;
    for (const folder of rule.sources || []) {
      const key = pathKey(folder);
      if (!unique.has(key)) unique.set(key, folder);
    }
  }
  return [...unique.values()];
}

module.exports = {
  matchesSource,
  findRuleSource,
  hasRuleSource,
  metadataDecision,
  sourceScope,
  evaluateOrderedRules,
  evaluateRuleConditions,
  validateRuleRegex,
  validateRuleConditions,
  validateConditionTree:tree.validateConditionTree,
  legacyConditionTree:tree.legacyConditionTree,
  migrateRuleToConditionTree,
  migrateSources,
  watchedFolders,
};
