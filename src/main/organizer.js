const { evaluateOrderedRules } = require('./rule-sources');
const { pathKey, samePath } = require('../shared/path-key');
const fs = require('./filesystem');
const path = require('node:path');
const { optionalStat, sameRevision } = require('./safe-install');
const { analyze, ruleMetadata } = require('./dates');
const { readExifDate, EXIF_EXTENSIONS } = require('./exif-date');
const { isTemporaryName,hasRecoveryPath } = require('./temporary-files');
const {executeSyncArchive}=require('./sync-archive');
const {executeVerifiedCopy}=require('./verified-copy');
const {buildWorkflow,validateWorkflow}=require('./workflow-schema');
const {captureConfig,extractCaptures,expandCaptures,checkExpandedTarget}=require('./capture-variables');
const counters=require('./sequence-counter');

const inside = (parent, child) => {
  const r = path.relative(parent, child);
  return !r || (r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r));
};

function rootSources(paths) {
  const unique = [...new Map(paths.map(file => {
    const resolved = path.resolve(file);
    return [pathKey(resolved), resolved];
  })).values()];
  const selected = new Set(unique.map(pathKey));
  return unique.filter(file => {
    let parent = path.dirname(file);
    while (parent !== file) {
      if (selected.has(pathKey(parent))) return false;
      const next = path.dirname(parent);
      if (next === parent) break;
      parent = next;
    }
    return true;
  });
}

function validateKeywords(keywords = []) {
  if (!Array.isArray(keywords)) throw new Error('关键词必须为列表');
  const groups = new Map();
  for (const value of keywords) {
    let name, aliases;
    if (typeof value === 'string') {
      const separator = value.search(/[=＝]/);
      name = (separator < 0 ? value : value.slice(0, separator)).trim();
      aliases = separator < 0 ? [] : value.slice(separator + 1).split(/[|｜]/);
      if (!name && separator < 0) continue;
    } else if (value && typeof value === 'object' && Array.isArray(value.aliases)) {
      name = String(value.name || '').trim();
      aliases = value.aliases;
    } else {
      throw new Error('无效的关键词分类');
    }
    if (!name || name.length > 64 || /[<>:"/\\|?*\x00-\x1f=＝]/.test(name) || /[. ]$/.test(name) || /^\.+$/.test(name) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(name)) {
      throw new Error(`关键词不能用作文件夹名称：${name}`);
    }
    const key = name.toLocaleLowerCase();
    const group = groups.get(key) || { name, aliases: [] };
    for (const term of aliases.map(a => String(a).trim()).filter(Boolean)) {
      if (term.length > 64 || /[\x00-\x1f|｜,，;；=＝]/.test(term)) throw new Error(`无效的同义词：${term}`);
      if (![group.name, ...group.aliases].some(a => a.toLocaleLowerCase() === term.toLocaleLowerCase())) group.aliases.push(term);
    }
    if (group.aliases.length > 30) throw new Error('每个分类最多设置 30 个同义词');
    groups.set(key, group);
  }
  return [...groups.values()].map(group => (group.aliases.length ? group : group.name));
}

async function exists(p) {
  try {
    await fs.lstat(p);
    return true;
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw e;
  }
}

const caseFold = name => (process.platform === 'win32' || process.platform === 'darwin' ? name.toLowerCase() : name);

// One directory listing replaces a stat per "(n)" probe, so hundreds of name clashes cost one read.
async function availableTarget(preferred, modifiedMs) {
  if (!(await exists(preferred))) return preferred;
  const parsed = path.parse(preferred);
  let taken = null;
  try {
    taken = new Set((await fs.readdir(parsed.dir)).map(caseFold));
  } catch {}
  const base = Number.isFinite(modifiedMs) && parsed.name.replace(/(?: *\([1-9]\d{0,2}\)| *（[1-9]\d{0,2}）)+$/u, '') || parsed.name;
  const suffixes = [];
  if (Number.isFinite(modifiedMs)) {
    const date = new Date(modifiedMs);
    const pad = value => String(value).padStart(2, '0');
    const day = [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(pad).join('-');
    const time = [date.getHours(), date.getMinutes(), date.getSeconds()].map(pad).join('');
    suffixes.push(' ' + day, ' ' + day + ' ' + time);
  }
  for (let n = 1; ; ) {
    const dated = suffixes.shift();
    const suffix = dated ?? ' (' + n++ + ')';
    const name = base + suffix + parsed.ext;
    if (dated && (process.platform === 'win32' ? name.length : Buffer.byteLength(name)) > 255) continue;
    const candidate = path.join(parsed.dir, name);
    if (taken ? !taken.has(caseFold(name)) : !(await exists(candidate))) return candidate;
  }
}

const FAST_MOVE_FALLBACK = new Set(['EXDEV', 'ENOTSUP']);

async function sameVolume(source, target) {
  try {
    const [from, to] = await Promise.all([fs.lstat(source), fs.lstat(path.dirname(target))]);
    return from.devExact&&to.devExact ? from.devExact!=='0'&&from.devExact===to.devExact : Number.isSafeInteger(from.dev)&&Number.isSafeInteger(to.dev)&&from.dev!==0&&from.dev===to.dev;
  } catch {
    return false;
  }
}

function sanitizeSegment(segment) {
  return String(segment || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').trim();
}

function applyTemplate(template, tokens, isPath = false) {
  const replaced = String(template || '').replace(/\{(year|month|day|name|ext|keyword|rule|counter)\}/g, (_, key) => tokens[key] ?? '');
  if (!isPath) {
    const clean = sanitizeSegment(replaced);
    if (!clean || /^\.+$/.test(clean)) throw new Error(`无效的重命名模板结果：${template}`);
    return clean;
  }
  const parts = replaced
    .split(/[\\/]+/)
    .map(part => sanitizeSegment(part))
    .filter(part => part && !/^\.+$/.test(part));
  return parts.join(path.sep);
}

const validatedKeywordsCache = new Map();

function cachedValidateKeywords(keywords) {
  if (!Array.isArray(keywords)) return validateKeywords(keywords);
  const key = JSON.stringify(keywords);
  if (validatedKeywordsCache.has(key)) return validatedKeywordsCache.get(key);
  const result = validateKeywords(keywords);
  if (validatedKeywordsCache.size >= 64) validatedKeywordsCache.clear();
  validatedKeywordsCache.set(key, result);
  return result;
}

function resolveArchiveRoot(source, rule, config) {
  if (rule?.destination) return path.resolve(rule.destination);
  if (config.destination) return path.resolve(config.destination);
  if (rule?.recursive && Array.isArray(rule.sources) && rule.sources.length) {
    const matched = rule.sources
      .map(folder => path.resolve(folder))
      .filter(folder => inside(folder, source) && !samePath(folder, source))
      .sort((a, b) => b.length - a.length);
    if (matched.length) return matched[0];
  }
  return path.resolve(path.dirname(source));
}

function buildPlanTarget(source, stat, date, rule, config, captures=null, counter=null) {
  const root = resolveArchiveRoot(source, rule, config);
  const grouping = rule?.grouping || 'year';
  const matched = (grouping === 'year' || grouping === 'custom')
    ? cachedValidateKeywords(rule?.keywords ?? config.keywords).find(k => (
      typeof k === 'string' ? [k] : [k.name, ...k.aliases]
    ).some(term => path.basename(source).toLocaleLowerCase().includes(term.toLocaleLowerCase())))
    : null;
  const keyword = typeof matched === 'string' ? matched : matched?.name || null;

  const year = String(date.getFullYear());
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const parsed = stat.isDirectory() ? { name: path.basename(source), ext: '' } : path.parse(source);
  const tokens = {
    year,
    month,
    day,
    name: parsed.name,
    ext: parsed.ext,
    keyword: keyword || '',
    rule: sanitizeSegment(rule?.name || '按文件日期归档'),counter:counter?.text||'',
  };

  let folder;
  if (grouping === 'custom' && rule?.subfolderTemplate) {
    const sub = applyTemplate(expandCaptures(rule.subfolderTemplate,captures), tokens, true);
    folder = sub ? path.join(root, sub) : root;
  } else {
    const group = grouping === 'extension'
      ? (stat.isDirectory() ? '文件夹' : path.extname(source).slice(1).toLowerCase() || '无扩展名')
      : grouping === 'month'
        ? `${year}-${month}`
        : year;
    folder = keyword ? path.join(root, group, keyword) : path.join(root, group);
  }

  const fileName = rule?.renameTemplate ? applyTemplate(expandCaptures(rule.renameTemplate,captures), tokens, false) : path.basename(source);
  if(captures||counter){checkExpandedTarget(root,folder,fileName);if(stat.isFile()&&path.extname(fileName).toLowerCase()!==path.extname(source).toLowerCase())throw Error('命名捕获或序号必须保留原文件扩展名');}
  return { root, keyword, folder, target: path.join(folder, fileName) };
}

function archiveRootsForConfig(config) {
  const raw = [
    config?.destination,
    ...(config?.rules || []).filter(r => r.enabled && r.destination && !['trash','ignore','continue','rename'].includes(r.action)).map(r => r.destination),
  ].filter(Boolean);
  return [...new Map(raw.map(folder => {
    const resolved = path.resolve(folder);
    return [pathKey(resolved), resolved];
  })).values()];
}

const {cleanNumberSuffix}=require('../shared/rename-candidates');
async function chooseSuffixTarget(original, source, stat, rule, archiveMode=false) {
  if (archiveMode || rule?.cleanNumberSuffix !== true || rule.renameTemplate) return {preferredTarget:original};
  const name=path.basename(original), cleaned=cleanNumberSuffix(name,stat.isDirectory());
  if (cleaned===name) return {preferredTarget:original};
  const canonicalTarget=path.join(path.dirname(original),cleaned);
  const occupied=await exists(canonicalTarget);
  return {
    preferredTarget:occupied ? original : canonicalTarget,
    suffixCleanup:{originalTarget:original,canonicalTarget,status:occupied?'conflict-kept':'planned-clean',reason:occupied?'原名已存在，保留编号并核验重复':'原名当前空闲，计划清理末尾编号'},
  };
}
async function plan(source, config, rules = true, extractText = null, dateOverride = null, knownStat = null, counterContext = counters.createCounterContext(true)) {
  source = path.resolve(source);
  if(require('./cloud-files').macCloudProtected(source))return {source,skipped:'macOS系统云目录禁止自动读取或整理'};
  if (isTemporaryName(path.basename(source))||hasRecoveryPath(source)) return { source, skipped: '临时文件' };
  const stat = knownStat
    ? { ...knownStat, isDirectory: () => knownStat.type === 'directory', isFile: () => knownStat.type === 'file', isSymbolicLink: () => knownStat.type === 'link' }
    : await fs.lstat(source);
  if (stat.isSymbolicLink()) throw new Error('暂不整理符号链接');

  const archiveMode = rules === 'archive';
  if (archiveMode && stat.isDirectory()) return { source, skipped: '归档纠偏仅处理文件' };

  let dateStat = stat;
  if (dateOverride != null && typeof dateOverride !== 'object') {
    dateStat = Object.create(stat);
    dateStat.birthtimeMs = new Date(dateOverride).getTime();
    dateStat.birthtime = new Date(dateOverride);
  }
  const exifDate = !dateOverride?.date && archiveMode && stat.isFile() && config.datePolicy?.exif !== false && EXIF_EXTENSIONS.test(source)
    ? await readExifDate(source)
    : null;
  const dateInfo = dateOverride?.date ? dateOverride : analyze(source, dateStat, config.datePolicy, exifDate);
  const { dateSource } = dateInfo;
  const date = new Date(dateInfo.date);
  if (!Number.isFinite(date.getTime())) throw new Error('无法读取有效的文件日期');

  let rule = null;
  const fallback = rules === 'fallback';
  const mode = archiveMode ? 'archive' : fallback ? 'fallback' : rules ? 'normal' : 'manual';
  const evaluationStat = knownStat ? stat : ruleMetadata(stat,dateInfo,true);
  let ruleEvidence = {version:1,mode,outcome:'manual',winnerRuleId:null,winnerRuleName:null,winnerIndex:null,blocked:false,blockedByRuleId:null,blockedReason:null,rules:[]};
  if (archiveMode) {
    const matchedRoots = archiveRootsForConfig(config)
      .filter(root => inside(root, source) && !samePath(root, source))
      .sort((a, b) => b.length - a.length);
    if (!matchedRoots.length) return { source, skipped: '不在归档目录内' };
    const archiveRoot = matchedRoots[0];
    const evaluated = await evaluateOrderedRules(config.rules || [], source, evaluationStat, {
      mode, extractText, protectedRoots:config.syncProtectedRoots||[], scope: r => {
        const destination=r.destination||config.destination;
        const matched=Boolean(!['trash','ignore','continue','rename'].includes(r.action)&&destination&&samePath(path.resolve(destination),archiveRoot));
        return{kind:'archive-destination',matched,sources:Array.isArray(r.sources)?r.sources:null,recursive:Boolean(r.recursive),maxDepth:Number(r.maxDepth||0),destination:destination||null,archiveRoot,detail:matched?'归档纠偏目标与规则归档根一致':['trash','ignore','continue','rename'].includes(r.action)?'归档纠偏不启用回收站、忽略或继续匹配规则':'归档根与规则不一致'};
      },
    });
    ruleEvidence=evaluated.evidence;
    if(evaluated.error)throw evaluated.error;
    if(evaluated.winner)rule={...evaluated.winner,action:'move',renameTemplate:'',destination:archiveRoot,name:`${evaluated.winner.name||'按文件日期归档'}（归档纠偏）`};
    else{
      ruleEvidence.outcome='fallback';
      rule={id:null,name:'归档目录纠偏',action:'move',grouping:'year',destination:archiveRoot,keywords:config.keywords};
    }
  } else if (rules) {
    const candidateRules = typeof rules === 'string' && !fallback
      ? (config.rules||[]).filter(r => r.id === rules)
      : config.rules||[];
    const evaluated=await evaluateOrderedRules(candidateRules,source,evaluationStat,{mode,extractText,protectedRoots:config.syncProtectedRoots||[]});
    ruleEvidence=evaluated.evidence;
    if(evaluated.error)throw evaluated.error;
    rule=evaluated.winner;
    if(!rule&&fallback)ruleEvidence.outcome='fallback';
  }
  if (rules && !rule && !fallback && !archiveMode) return { source, skipped: '没有匹配规则',ruleEvidence };

  if(!archiveMode&&rule?.action==='ignore')return {source,action:'ignore',ignoredByRule:true,skipped:'命中忽略规则，原件与日期保持不变',ruleId:rule.id,rule:rule.name,ruleEvidence};
  if(archiveMode&&(rule?.captureVersion===1||rule?.counterVersion===1))return {source,skipped:'捕获或序号模板规则的归档纠偏需人工核对，避免改名后再次错误匹配',ruleEvidence};
  if(!archiveMode&&rule?.action==='rename'){
    const item=await require('./in-place-rename-plan').planInPlaceRename(source,rule,{protectedRoots:[...(config.syncProtectedRoots||[]),...require('./cloud-files').syncRoots()],tokens:{year:String(date.getFullYear()),month:String(date.getMonth()+1).padStart(2,'0'),day:String(date.getDate()).padStart(2,'0')}});
    return {...item,ruleEvidence,date:date.toISOString(),dateSource,filenameYear:dateInfo.filenameYear};
  }
  if(!archiveMode&&rule)validateWorkflow(rule);
  let captures=null;try{if(!archiveMode&&rule){captureConfig(rule);captures=await extractCaptures(rule,source);if(captures)ruleEvidence.capture={status:'matched',variables:Object.keys(captures)};}}catch(error){ruleEvidence.capture={status:'error',reason:error.message};ruleEvidence.blocked=true;ruleEvidence.blockedByRuleId=rule?.id;ruleEvidence.blockedReason=error.message;ruleEvidence.outcome='blocked';error.ruleEvidence=ruleEvidence;throw error;}
  if (rule?.action === 'trash') {
    return {
      source,
      target: null,
      preferredTarget: null,
      directory: stat.isDirectory(),
      archiveRoot: null,
      keyword: null,
      action: 'trash',
      conflictPolicy: 'rename',
      ruleId: rule.id || null,
      rule: rule.name || '移入回收站',
      ruleEvidence,
      script: rule.script || '',
      tags: rule.tags || [],
      date: date.toISOString(),
      dateSource,
      filenameYear: dateInfo.filenameYear,
    };
  }

  let targetPlan,counter=null;try{if(!archiveMode&&rule)counter=await counters.reserveCounter(rule,source,date,counterContext);if(counter)ruleEvidence.counter={number:counter.value,text:counter.text,period:counter.period,preview:counter.preview,previousReservation:counter.existing,completed:counter.completed};if(counter?.completed)return {source,counterCompleted:true,skipped:'此文件身份和内容已完成序号归档，不自动重复',ruleEvidence};targetPlan=buildPlanTarget(source,stat,date,rule,config,captures,counter);}catch(error){if(captures||rule?.counterVersion===1||error.code==='RULE_COUNTER_INVALID'){if(error.code==='RULE_COUNTER_INVALID'||rule?.counterVersion===1)ruleEvidence.counter={status:'error',reason:error.message};else ruleEvidence.capture={status:'error',reason:error.message};ruleEvidence.blocked=true;ruleEvidence.blockedByRuleId=rule?.id;ruleEvidence.blockedReason=error.message;ruleEvidence.outcome='blocked';error.ruleEvidence=ruleEvidence;}throw error;}
  const { root, keyword, folder, target: originalTarget }=targetPlan;
  if(require('./cloud-files').macCloudProtected(originalTarget)||require('./cloud-files').macCloudProtected(root))return {source,skipped:'macOS系统CloudStorage目录暂不允许自动归档；请使用独立普通本机目录',ruleEvidence};
  const {preferredTarget,suffixCleanup}=await chooseSuffixTarget(originalTarget,source,stat,rule,archiveMode);
  if([originalTarget,preferredTarget].some(require('./temporary-files').isGraphPath))return {source,skipped:'保留文件关系图专用名称',ruleEvidence};
  if (stat.isDirectory() && inside(source, folder)) throw new Error('目标目录不能位于待整理文件夹内部');
  if (samePath(preferredTarget, source)) return { source, skipped: '已位于目标目录',ruleEvidence };

  // Cleaning a name is never permission to overwrite another file.
  const conflictPolicy = suffixCleanup ? 'rename' : rule?.conflictPolicy || 'rename';
  if (conflictPolicy === 'skip' && await exists(preferredTarget)) {
    return { source, skipped: '目标已存在，按规则跳过',ruleEvidence };
  }

  const modifiedMs = stat.isFile() ? evaluationStat.mtimeMs : undefined;
  const target = ['overwrite','skip'].includes(conflictPolicy) ? preferredTarget : await availableTarget(preferredTarget, modifiedMs);
  const workflowPlan=!archiveMode&&rule?buildWorkflow(rule,target,stat.isDirectory(),{captures,name:stat.isDirectory()?path.basename(source):path.parse(source).name,ext:stat.isDirectory()?'':path.extname(source),year:String(date.getFullYear()),month:String(date.getMonth()+1).padStart(2,'0'),day:String(date.getDate()).padStart(2,'0'),rule:rule.name||'',keyword:keyword||''}):null;
  return {
    source,
    target,
    preferredTarget,
    modifiedMs,
    ...(suffixCleanup?{suffixCleanup}:{}),
    ...(workflowPlan?{workflowPlan}:{}),
    ...(counter?{counterEvidence:{number:counter.value,text:counter.text,period:counter.period,preview:counter.preview,previousReservation:counter.existing,reservation:counter.reservation},counterProof:counter.sourceProof}:{}),
    conflictPolicy,
    directory: stat.isDirectory(),
    archiveRoot: root,
    keyword: keyword || null,
    action: rule?.action || 'move',
    ...(!archiveMode&&rule?.continueAfterCopy===true?{continueAfterCopy:true}:{}),
    ruleId: rule?.id || null,
    rule: rule?.name || '按文件日期归档',
    ruleEvidence,
    script: rule?.script || '',
    tags: rule?.tags || [],
    date: date.toISOString(),
    dateSource,
    filenameYear: dateInfo.filenameYear,
  };
}

async function diagnose(source, config, extractText = null, ruleId = null) {
  source = path.resolve(source);
  const {findOnlineOnly,syncRoots}=require('./cloud-files'),{pathPolicy}=require('./sync-protection');const strictRoots=[...new Set([...(config.syncProtectedRoots||[]),...syncRoots()])];const policy=pathPolicy(source,strictRoots);if(policy&&policy.kind!=='protected'||(await findOnlineOnly([source],{strictRoots})).has(source))throw Error('同步文件状态未知或仅在线，不读取内容或文件头');
  const stat = await fs.lstat(source);
  if (stat.isSymbolicLink()) throw new Error('暂不支持诊断符号链接');
  const exifDate = stat.isFile() && EXIF_EXTENSIONS.test(source) ? await readExifDate(source) : null;
  const dateInfo = analyze(source, stat, config.datePolicy, exifDate);
  const rulesToCheck = ruleId ? config.rules.filter(r => r.id === ruleId) : config.rules;
  const evaluated=await evaluateOrderedRules(rulesToCheck||[],source,ruleMetadata(stat,dateInfo,true),{extractText,protectedRoots:strictRoots});
  const results=await Promise.all(evaluated.evidence.rules.map(async entry=>{
    let previewTarget=null;
    if(entry.status==='matched-continue')previewTarget='无操作，继续匹配';
    else if(entry.status==='matched'){
      const r=evaluated.winner;
      try{captureConfig(r);if(r.action==='rename'){const d=new Date(dateInfo.date);const p=await require('./in-place-rename-plan').planInPlaceRename(source,r,{protectedRoots:strictRoots,tokens:{year:String(d.getFullYear()),month:String(d.getMonth()+1).padStart(2,'0'),day:String(d.getDate()).padStart(2,'0')}});previewTarget=p.skipped||p.target;}else if(r.action==='trash')previewTarget='移入系统回收站';else if(r.action==='ignore')previewTarget='保留原件，不修改日期';else if(r.action==='continue')previewTarget='无操作，继续匹配';else{const captures=await extractCaptures(r,source);if(captures)evaluated.evidence.capture={status:'matched',variables:Object.keys(captures)};const counter=await counters.reserveCounter(r,source,new Date(dateInfo.date),counters.createCounterContext(true));if(counter)evaluated.evidence.counter={number:counter.value,text:counter.text,period:counter.period,preview:true};const original=buildPlanTarget(source,stat,new Date(dateInfo.date),r,config,captures,counter).target;previewTarget=(await chooseSuffixTarget(original,source,stat,r)).preferredTarget;}}
      catch(error){previewTarget=`目标路径错误：${error.message}`;if(r.captureVersion===1||['RULE_CAPTURE_INVALID','RULE_COUNTER_INVALID'].includes(error.code)){if(error.code==='RULE_COUNTER_INVALID'||r.counterVersion===1)evaluated.evidence.counter={status:'error',reason:error.message};else evaluated.evidence.capture={status:'error',reason:error.message};evaluated.evidence.blocked=true;evaluated.evidence.blockedByRuleId=r.id;evaluated.evidence.blockedReason=error.message;}}
    }
    return{...entry,previewTarget};
  }));
  const {winnerRuleId,winnerRuleName,winnerIndex,blocked,blockedByRuleId,blockedReason}=evaluated.evidence;
  return{source,directory:stat.isDirectory(),size:stat.size,dateInfo,winnerRuleId,winnerRuleName,winnerIndex,blocked,blockedByRuleId,blockedReason,capture:evaluated.evidence.capture,counter:evaluated.evidence.counter,rules:results};
}

async function execute(item, validateSource = null, restoreDates = null, progress = () => {}, verifyCopy = null, trash = null, skipOverwrite = false, nativeMovePolicy = null) {
  if (item.skipped) return item;
  if(item.requireNativeCopy){if(item.workflowPlan||item.inPlaceRename||item.syncProtection||item.conflictPolicy==='overwrite'||item.action!=='copy')throw require('./verified-copy').independentRetirementBlocked();return require('./workflow-native-copy').executeNativeCopy(item,validateSource,restoreDates,progress,verifyCopy,nativeMovePolicy?.protectedRoots||[]);}
  if(require('./cloud-files').macCloudProtected(item.source)||require('./cloud-files').macCloudProtected(item.target))throw Error('macOS系统云目录禁止自动读取或修改');
  if(item.inPlaceRename){
    const current=await fs.lstat(item.source);
    if(!current.isFile()||current.isSymbolicLink()||current.nlink!==1||!require('./safe-install').hasExactIdentity(current)||!samePath(path.dirname(item.source),path.dirname(item.target))||item.action!=='move'||item.conflictPolicy!=='skip'||item.syncProtection||await optionalStat(fs,item.target))throw Error('原地改名执行条件变化，保留原件');
    if(['linux','darwin'].includes(process.platform)&&item.renameBinding){
      if(item.workflowPlan||item.allowCustodyMove===false)throw require('./verified-copy').independentRetirementBlocked();
      const check=async()=>{await require('./in-place-rename-plan').assertRenameBinding(item);if(validateSource)await validateSource();await require('./in-place-rename-plan').assertRenameBinding(item);};
      await check();return executeVerifiedCopy(item,current,check,null,progress,verifyCopy,{fast:true,requireExistingParent:true,protectedRoots:nativeMovePolicy?.protectedRoots||[]});
    }
    if(nativeMovePolicy&&process.platform==='win32'){
      const native=await require('./native-move').tryWindowsNativeMove(item,current,validateSource,verifyCopy,{...nativeMovePolicy,progress});
      if(native)return native;
      if(item.renameBinding)throw require('./verified-copy').independentRetirementBlocked();
    }
    if(process.platform==='win32'&&item.renameBinding)throw require('./verified-copy').independentRetirementBlocked();
    return executeVerifiedCopy(item,current,validateSource,null,progress,verifyCopy,{fast:true});
  }
  if(item.syncProtection)return executeSyncArchive(item,validateSource,restoreDates,progress,verifyCopy);
  const stat = await fs.lstat(item.source);
  if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) throw new Error('暂不整理符号链接或特殊文件');
  if (!item.target) throw new Error('缺少目标路径');
  if (samePath(item.target, item.source)) return { ...item, skipped: '已位于目标目录' };
  if (inside(item.target, item.source) || (stat.isDirectory() && inside(item.source, item.target))) {
    throw new Error('源项目与目标路径互相包含，已阻止整理');
  }
  if(item.requireNativeCustody){
    if(process.platform!=='linux'||item.action!=='move'||!stat.isFile()||item.workflowPlan||item.allowFastMove===false||item.allowCustodyMove===false||item.syncProtection||item.conflictPolicy==='overwrite')throw require('./verified-copy').independentRetirementBlocked();
    await require('./verified-copy').checkedParent(item.target,true);
    const result=await require('./native-move').tryPosixBoundMove(item,stat,validateSource,verifyCopy,{protectedRoots:nativeMovePolicy?.protectedRoots||[],progress});
    if(!result||result.copyRecovery?.custodyVersion!==2)throw require('./verified-copy').independentRetirementBlocked();
    return result;
  }
  if (item.conflictPolicy === 'overwrite' && !skipOverwrite) {
    return require('./verified-overwrite').executeOverwrite(item,validateSource,restoreDates,progress,verifyCopy,trash);
  }
  if(stat.isDirectory())return require('./verified-directory').executeVerifiedDirectory(item,stat,validateSource,restoreDates,progress,verifyCopy);
  if(item.action==='copy'&&stat.isFile())return executeVerifiedCopy(item,stat,validateSource,restoreDates,progress,verifyCopy);
  if(item.action==='move'&&item.allowFastMove===false&&(!['linux','darwin'].includes(process.platform)||item.allowCustodyMove===false||item.workflowPlan||!require('./recovery-registry').isRecoveryRegistryConfigured()))throw require('./verified-copy').independentRetirementBlocked();
  await fs.mkdir(path.dirname(item.target), { recursive: true });
  // Same-volume fast movement shares the durable staged transaction; never
  // unlink the original public pathname. Unsupported linking may fall back
  // only if the source revision is unchanged and no destination exists.
  if(nativeMovePolicy&&process.platform==='win32'){
    const native=await require('./native-move').tryWindowsNativeMove(item,stat,validateSource,verifyCopy,{...nativeMovePolicy,progress});
    if(native)return native;
    const cross=await require('./native-cross-volume').tryWindowsNativeCrossVolumeMove(item,stat,validateSource,restoreDates,progress,verifyCopy,nativeMovePolicy);
    if(cross)return cross;
  }
  if(item.action==='move'&&item.allowFastMove!==false&&stat.isFile()&&await sameVolume(item.source,item.target)){
    try{return await executeVerifiedCopy(item,stat,validateSource,restoreDates,progress,verifyCopy,{fast:true,protectedRoots:nativeMovePolicy?.protectedRoots||[]});}
    catch(error){
      if(!FAST_MOVE_FALLBACK.has(error.code)||error.retainedTarget||
          !sameRevision(stat,await optionalStat(fs,item.source))||
          await optionalStat(fs,item.target))throw error;
      if(item.allowCustodyMove===false||item.workflowPlan){const blocked=require('./verified-copy').independentRetirementBlocked();blocked.cause=error;throw blocked;}
    }
  }
  if(stat.isFile()&&item.action==='move')return executeVerifiedCopy(item,stat,validateSource,restoreDates,progress,verifyCopy);
  throw Object.assign(new Error('暂不支持该文件动作'),{code:'UNSUPPORTED_FILE'});
}

module.exports = { plan, execute, diagnose, inside, validateKeywords, availableTarget, cleanNumberSuffix, rootSources, archiveRootsForConfig };
