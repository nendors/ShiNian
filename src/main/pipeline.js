const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { plan, execute, inside, availableTarget, rootSources, archiveRootsForConfig } = require('./organizer');
const { evaluateOrderedRules } = require('./rule-sources');
const { analyze, ruleMetadata } = require('./dates');
const { signature } = require('./duplicate-index-service');
const {legacySignature}=require('../shared/file-signature');
const filesystem = require('./filesystem');
const { recycleDuplicates, refreshArchive, resolvePending } = require('./replace-duplicates');
const taskHistory = require('../shared/task-history');
const watchExclusions = require('./watch-exclusions');
const retryPolicy = require('./retry-policy');
const { runScript, readTags, writeTags } = require('./automation');
const { fingerprint } = require('./undo');
const { pathKey, samePath } = require('../shared/path-key');
const { isTemporaryName, hasRecoveryPath } = require('./temporary-files');
const { findOnlineOnly,macCloudProtected } = require('./cloud-files');
const {pathPolicy,intersectsProtected,syncDestinationPolicy,syncPathIssue}=require('./sync-protection');
const {finalizeSyncArchive}=require('./sync-archive');
const {finalizeVerifiedCopy}=require('./verified-copy');
const {finalizeRetiredCopy}=require('./retire-copy');
const {prepareRuleTrash,finalizeRuleTrash}=require('./rule-trash');
const {finalizeOverwrite}=require('./verified-overwrite');
const {workflowRevision,checkWorkflowPaths,preflightWorkflow,runWorkflow,finalizeWorkflow}=require('./workflow-runner');
const {getWorkflowJournal}=require('./workflow-journal');
const ruleState=require('./rule-state');
const continuationPolicy=require('./rule-continuation'),{ruleHash}=require('./workflow-schema');
const {isPaused,insidePaused}=require('./watch-pause');

function shouldIgnoreWatchEntry(source, name, { excluded, pendingSources, stat, depth = 0 } = {}) {
  if (isTemporaryName(name) || name.startsWith('.')) return true;
  if (depth === 0 && stat?.type === 'directory' && /^\d{4}(-\d{2})?$/.test(name)) return true;
  if (stat?.type === 'link') return true;
  if (excluded?.(source)) return true;
  if (pendingSources?.has(pathKey(source))) return true;
  return false;
}

async function pruneEmptyParentDirs(sourceFile, ruleSources = []) {
  const roots = (ruleSources || []).filter(root => inside(root, sourceFile) && !samePath(root, sourceFile));
  if (!roots.length) return 0;
  // Pick the deepest matching source root so we never step outside or remove the root itself.
  roots.sort((a, b) => path.resolve(b).length - path.resolve(a).length);
  const root = path.resolve(roots[0]);
  let dir = path.dirname(path.resolve(sourceFile));
  let removed = 0;
  while (inside(root, dir) && !samePath(root, dir)) {
    try {
      const entries = await filesystem.readdir(dir);
      if (entries.length > 0) break;
      await filesystem.rmdir(dir);
      removed++;
    } catch {
      break;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return removed;
}

async function collectFolderPaths(folder, exclusionRule, { excluded, pendingSources, manualStops, activeRules = [], maxDepth = 0, depth = 0, out = [], ruleFailures = new Map(),datePolicy }) {
  const entries = await filesystem.readdir(folder);
  const ignored = depth === 0 ? await watchExclusions.matchedNames(entries, exclusionRule) : new Set();
  const candidates = [];
  for (const entry of entries) {
    const source = path.join(folder, entry);
    if (ignored.has(entry) || shouldIgnoreWatchEntry(source, entry, { excluded, pendingSources, depth })) continue;
    candidates.push(source);
  }
  for (let offset = 0; offset < candidates.length; offset += 16) {
    const batch = candidates.slice(offset, offset + 16);
    const stats = await Promise.all(batch.map(file => filesystem.lstat(file).catch(() => null)));
    for (let i = 0; i < batch.length; i++) {
      const source = batch[i];
      const stat = stats[i];
      if (!stat || stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) continue;
      const type = stat.isDirectory() ? 'directory' : 'file';
      if(retryPolicy.unchangedManualStop(manualStops,source,stat))continue;
      if (shouldIgnoreWatchEntry(source, path.basename(source), { excluded, pendingSources, stat: { type }, depth })) continue;
      if (maxDepth <= 0 || depth >= maxDepth) {
        out.push(source);
        continue;
      }
      if (stat.isDirectory()) {
        const metadata=ruleMetadata(stat,analyze(source,stat,datePolicy),true);
        const evaluated=await evaluateOrderedRules(activeRules,source,metadata);
        if(evaluated.error){
          // Folder discovery is part of the same first-rule decision. An error
          // cannot mean "descend into children instead": retain the whole
          // branch and pass the exact evidence to this run's history.
          ruleFailures.set(source,evaluated.error);out.push(source);
        }else if(evaluated.winner&&(evaluated.winner.action==='ignore'||!evaluated.winner.recursive))out.push(source);
        else await collectFolderPaths(source, exclusionRule, { excluded, pendingSources, manualStops, activeRules, maxDepth, depth: depth + 1, out, ruleFailures,datePolicy });
      } else {
        out.push(source);
      }
    }
  }
  return out;
}

async function monitoredPaths(config, excluded, { ruleId = null, automatic=false } = {}) {
  const paths = [];
  const ruleFailures=new Map();
  // Internal in-memory sidecar: existing callers still receive an Array of paths.
  Object.defineProperty(paths,'ruleFailures',{value:ruleFailures});
  const pendingSources = new Set(retryPolicy.pendingGroups(config.history).keys());
  const manualStops=automatic?retryPolicy.manualStops(config.history):null;
  const activeRules = config.rules.filter(r => r.enabled && (!ruleId || r.id === ruleId));
  const folderDepths = new Map();

  for (const rule of activeRules) {
    for (const folder of rule.sources || []) {
      if(macCloudProtected(folder)||intersectsProtected(folder,config.syncProtectedRoots||[])||insidePaused(folder,config.pausedWatchRoots||[]))continue;
      const key = pathKey(folder);
      const prev = folderDepths.get(key);
      const rawDepth = Number(rule.maxDepth || 0);
      const depth = rule.recursive ? (rawDepth > 0 ? rawDepth : 100) : 0;
      if (!prev || depth > prev.depth) folderDepths.set(key, { folder, depth });
    }
  }

  const normalizedExclusions = new Map(
    Object.entries(config.watchExclusions || {}).map(([k, v]) => [pathKey(k), v]),
  );
  for (const { folder, depth } of folderDepths.values()) {
    await collectFolderPaths(folder, normalizedExclusions.get(pathKey(folder)), {
      excluded:source=>isPaused(source,config.pausedWatchRoots||[])||excluded?.(source),
      pendingSources,
      manualStops,
      activeRules,
      maxDepth: depth,
      out: paths,
      ruleFailures,
      datePolicy:config.datePolicy,
    });
  }
  return paths;
}

async function sourceMissing(file) {
  try {
    await filesystem.lstat(file);
    return false;
  } catch (error) {
    return error.code === 'ENOENT';
  }
}

function deferResult(item, error, stable) {
  stable?.delete(item.source);
  return {
    ...item,
    ...(error.ruleEvidence?{ruleEvidence:error.ruleEvidence}:{}),
    skipped: '文件被占用、发生变化或等待响应超时，源项目已保留，稍后自动重试',
    verificationPending: true,
    verificationIssues: [{ file: error.path || item.source, reason: error.message, code: error.code }],
    retainedTarget: error.retainedTarget,
    time: new Date().toISOString(),
  };
}

async function classifyFailure(item, error, stable) {
  if(['MOVE_RETIREMENT_UNSAFE','MOVE_CUSTODY_CAPACITY'].includes(error?.code)){
    stable?.delete(item.source);
    return {...item,error:error.message,skipped:error.message,verificationPending:true,permanentSafetyBlock:true,verificationIssues:[{file:item.source,reason:error.message,code:error.code}],time:new Date().toISOString()};
  }
  if (error?.code === 'ENOENT' && await sourceMissing(item.source)) {
    stable?.delete(item.source);
    return { source: item.source, missingSource: true };
  }
  if (error.retainedTarget) {
    return {
      ...deferResult(item, error, stable),
      skipped: '上次整理保留了副本，请检查源项目和副本后再重试',
    };
  }
  return retryPolicy.retryable(error)
    ? deferResult(item, error, stable)
    : { source: item.source, error: error.message, retainedTarget: error.retainedTarget, ...(error.ruleEvidence||item.ruleEvidence?{ruleEvidence:error.ruleEvidence||item.ruleEvidence}:{}), time: new Date().toISOString() };
}

async function recordResults({ configStore, results, rulesFor, automaticRetry, currentTask, broadcast, trash, continuationContext=null, authorizationStillAllowed=()=>true }) {
  if(continuationContext)for(const result of results){result.continuationFrom=continuationContext.parentId;result.continuationChainId=continuationContext.chainId;}
  const config = configStore.config;
  const missingKeys = new Set(results.filter(r => r.missingSource && r.source).map(r => pathKey(r.source)));
  let purged = false;
  const recoveryPending=new Set([...retryPolicy.pendingGroups(config.history)].filter(([,rows])=>rows.some(retryPolicy.needsRecovery)).map(([key])=>key));
  if (missingKeys.size) {
    // An ENOENT after a recorded pending revision can also mean a detached
    // volume or replaced parent. Retain that group unless the original
    // directory chain is still identifiable.
    for(const [key,rows] of retryPolicy.pendingGroups(config.history)){
      if(!missingKeys.has(key)||recoveryPending.has(key)||!rows[0].pendingParentProof)continue;
      const row=rows[0],maintenance=require('./pending-maintenance');
      if(maintenance.protectedSource(row.source,config)||await filesystem.checkPendingAbsent(row.source,row.pendingParentProof).catch(()=>'unknown')!=='missing'||await filesystem.checkPendingAbsent(row.source,row.pendingParentProof).catch(()=>'unknown')!=='missing'){
        missingKeys.delete(key);
        for(const result of results)if(result.missingSource&&result.source&&pathKey(result.source)===key){delete result.missingSource;result.verificationPending=true;result.pendingParentProof=row.pendingParentProof;result.retryProofUncertain=true;result.skipped='源项目所在目录身份无法核验，保留记录，稍后重试';result.time=new Date().toISOString();}
      }
    }
    for (const h of config.history) {
      if (!h.source || !missingKeys.has(pathKey(h.source)) || recoveryPending.has(pathKey(h.source)) || retryPolicy.needsRecovery(h) || !(taskHistory.isPending(h) || h.error) || h.resolvedAt) continue;
      h.resolvedAt = new Date().toISOString();
      h.resolution = '源项目已不存在，停止自动重试；历史记录保留';
      h.retryAfter = null;
      h.retryExhausted = true;
      purged = true;
    }
  }

  const ignoredKeys=new Set(results.filter(r=>(r.ignoredByRule||r.renameAttemptBlocked)&&r.source).map(r=>pathKey(r.source)));
  if(ignoredKeys.size)for(const item of config.history)if(item.source&&ignoredKeys.has(pathKey(item.source))&&!recoveryPending.has(pathKey(item.source))&&taskHistory.isPending(item)){item.resolvedAt=new Date().toISOString();item.resolution='当前明确无副作用规则保留源项目；停止旧待办重试';item.retryAfter=null;item.retryExhausted=true;purged=true;}
  const recorded = results.filter(r => !r.missingSource && !r.pauseBlocked && !r.ignoredByRule && !r.copyAttemptBlocked && !r.renameAttemptBlocked && !r.counterCompleted && r.workflowStatus!=='already-done' && !(r.workflowStatus==='blocked'&&config.history.some(h=>h.workflowRunId===r.workflowRunId)) && !(rulesFor(r.source) === 'archive' && r.skipped === '已位于目标目录'));
  if (!recorded.length) {
    if (purged) {
      await configStore.save();
      broadcast();
    }
    return;
  }

  let pendingProofBudget=64;
  for (const result of recorded) {
    result.id ||= randomUUID();
    if (result.verificationPending || (result.duplicates?.length && result.skipped)) {
      const mode = rulesFor(result.source);
      result.rules = mode === 'fallback' ? 'fallback' : mode === 'archive' ? 'archive' : Boolean(mode);
      // Record parent identity while this source is still observable. Legacy
      // rows without evidence are never auto-dismissed later.
      if(!result.retryProofUncertain&&!retryPolicy.needsRecovery(result)&&result.source&&!require('./pending-maintenance').protectedSource(result.source,config)){
        if(pendingProofBudget>0){pendingProofBudget--;result.pendingParentProof=await filesystem.capturePendingParent(result.source).catch(()=>null);}
        if(!result.pendingParentProof){const prior=config.history.find(h=>h.source&&samePath(h.source,result.source)&&taskHistory.isPending(h)&&h.pendingParentProof);if(prior)result.pendingParentProof=prior.pendingParentProof;}
      }
    }
  }
  retryPolicy.schedule(config.history, recorded, automaticRetry, Date.now(), config.retryMaxAttempts);
  resolvePending(config.history, recorded);
  // History is an audit trail; display pagination must never discard records.
  config.history = [...taskHistory.stamp(recorded, currentTask), ...config.history];
  await configStore.save();
  for(const item of recorded)if(item.syncProtection?.transactionId&&!item.error&&!item.skipped)await finalizeSyncArchive(item);
  let retirementChanged=false;
  for(const item of recorded)if(!item.error&&!item.skipped){
    if(item.workflowPlan){if(await finalizeWorkflow(item,trash,[...(config.syncProtectedRoots||[]),...require('./cloud-files').syncRoots()],()=>authorizationStillAllowed(item.source,rulesFor(item.source))))retirementChanged=true;continue;}
    if(item.pendingTrash&&item.trashRecovery){
      const outcome=await finalizeRuleTrash(item.trashRecovery,trash);
      if(outcome.complete){item.trashed=true;item.pendingTrash=false;}
      else item.trashWarning='原件仍在恢复登记或回收结果未核实：'+outcome.reason;
      retirementChanged=true;
    }
    if(item.overwriteRecovery){
      delete item.overwriteRetained;
      const outcome=await finalizeOverwrite(item,trash);
      if(outcome.complete){item.pendingRecycle=(item.pendingRecycle||[]).filter(file=>!samePath(file,item.target));item.recycledDuplicates=[...(item.recycledDuplicates||[]),item.target];}
      else if(outcome.retained)item.overwriteRetained=true;
      else (item.replacementWarnings??=[]).push({file:item.target,reason:'覆盖前原件保留于恢复目录：'+outcome.reason});
      retirementChanged=true;
    }
    for(const data of item.retireRecoveries||[]){
      const outcome=await finalizeRetiredCopy(data,{trash});
      if(outcome.complete){
        item.pendingRecycle=(item.pendingRecycle||[]).filter(file=>!samePath(file,data.target));
        item.recycledDuplicates=[...(item.recycledDuplicates||[]),data.target];
      }else (item.replacementWarnings??=[]).push({file:data.target,reason:'旧件仍保留在恢复目录：'+outcome.reason});
      retirementChanged=true;
    }
    for(const reverse of item.postMoveRecoveries||[])await finalizeVerifiedCopy(reverse);
    if(item.copyRecovery?.id){
      const outcome=await finalizeVerifiedCopy(item,{protectedRoots:()=>configStore.config.syncProtectedRoots||[]});
      if(outcome?.complete===false&&!outcome.custodyRetained&&!outcome.retained){(item.replacementWarnings??=[]).push({file:item.target,reason:outcome.reason});retirementChanged=true;}
      if(outcome?.custodyRetained||outcome?.retained)retirementChanged=true;
      if(item.renameAttemptId)ruleState.finishRename(item,outcome?.complete===true||outcome?.moved===true&&outcome?.custodyRetained===true&&item.copyRecovery?.custodyVersion===2&&!!item.copyRecovery.renameBinding);
    }
    else if(item.renameAttemptId)ruleState.finishRename(item,false);
  }
  for(const item of recorded)if(item.renameAttemptId&&(item.error||item.skipped))ruleState.finishRename(item,false);
  if(retirementChanged){resolvePending(config.history,recorded);taskHistory.stamp(recorded,currentTask);await configStore.save();}
  try{for(const item of recorded)if(item.counterEvidence&&!item.error&&!item.skipped&&(!item.workflowPlan||item.workflowStatus==='completed'))require('./sequence-counter').markCounterCompleted(item.counterEvidence);}catch(error){config.ruleStateWarning='序号归档历史已保存，但完成登记异常：'+error.message;console.error(config.ruleStateWarning);}
  try{ruleState.recordSuccess(recorded);ruleState.recordCopyHistory(recorded);}catch(error){config.ruleStateWarning='成功历史已保存，但文件状态登记异常：'+error.message;console.error(config.ruleStateWarning);}
  broadcast();
}

async function processBatchNow({
  paths,
  preview = false,
  rules = true,
  automaticRetry = false,
  automaticExecution = false,
  configStore,
  dateNormalizer,
  duplicateIndex,
  contentRecognizer,
  stable,
  reportProgress,
  notifyWorkflow,
  desktopWorkflow,
  webdavWorkflow,
  trash,
  currentTask,
  broadcast,
  cloudCheck = findOnlineOnly,
  continuationContext=null,
}) {
  const fullConfig=configStore.config,allRules=fullConfig.rules||[],allRuleHash=ruleHash(allRules);
  if(continuationContext&&(continuationContext.ruleHash!==allRuleHash||continuationContext.depth>continuationPolicy.MAX_DEPTH))throw Error('继续匹配规则已变化或超过限定深度');
  const config=continuationContext?{...fullConfig,rules:allRules.slice(continuationContext.afterIndex+1)}:fullConfig;
  // Freeze the user-authorized plan, not the changing history/UI preferences.
  // Pause or policy changes stop subsequent not-yet-started file effects.
  // A transaction already isolated/published is still finalized or recovered.
  const policyHash=value=>ruleHash({rules:value.rules||[],destination:value.destination||'',keywords:value.keywords||[],datePolicy:value.datePolicy||{},watchExclusions:value.watchExclusions||{},syncProtectedRoots:value.syncProtectedRoots||[],watchArchive:value.watchArchive!==false});
  const initialPolicy=policyHash(fullConfig),initialPaused=Boolean(fullConfig.paused);
  const authorizationStillAllowed=(source,mode)=>{
    const current=configStore.config;
    if(configStore.recoveryBlocked||require('./config-write').configurationPending(configStore)||policyHash(current)!==initialPolicy)return false;
    if(current.paused&&(automaticExecution||!initialPaused))return false;
    if((mode||automaticRetry||continuationContext)&&isPaused(source,current.pausedWatchRoots||[]))return false;
    return !continuationContext||ruleHash(current.rules||[])===continuationContext.ruleHash&&(continuationContext.initialPaused||!current.paused);
  };
  const policyStopped='规则、归档保护策略或暂停状态已变化，停止尚未执行的整理；保留原件';
  let preparedDates = false;
  try {
    const ruleMap = rules instanceof Map
      ? new Map([...rules].map(([k, v]) => [pathKey(k), v]))
      : null;
    const rulesFor = source => (ruleMap ? (ruleMap.get(pathKey(source)) ?? false) : rules);
    // Exclusions only guard automatic runs; manual fallback and archive correction ignore watch exclusions.
    const exclusionsApply = source => {
      const mode = rulesFor(source);
      return Boolean(mode) && mode !== 'fallback' && mode !== 'archive';
    };
    const results = [];
    const retainedCopies = new Map();
    for (const entry of config.history || []) {
      if (!entry.source || !entry.retainedTarget || entry.resolvedAt || entry.replacedAt) continue;
      const key = pathKey(entry.source);
      const copies = retainedCopies.get(key) || new Set();
      copies.add(entry.retainedTarget);
      retainedCopies.set(key, copies);
    }
    const protectedRoots=config.syncProtectedRoots||[];
    const syncCompleted=new Map();
    for(const h of config.history||[])if(h.syncProtection?.sourceRevision&&h.source&&!h.error&&!h.skipped&&!h.replacedAt&&!h.undoneAt&&!syncCompleted.has(pathKey(h.source)))syncCompleted.set(pathKey(h.source),h);
    const unique = [],pendingRenames=ruleState.hasPendingRenames();
    const discoveryFailures=paths.ruleFailures instanceof Map?[...paths.ruleFailures]:[];
    for (const source of new Map(paths.map(file => {
      const resolved = path.resolve(file);
      return [pathKey(resolved), resolved];
    })).values()) {
      if((ruleMap||rulesFor(source)||automaticRetry)&&isPaused(source,config.pausedWatchRoots||[])){
        results.push({source,pauseBlocked:true,skipped:'来源目录已暂停，保留文件；恢复后再运行',time:new Date().toISOString()});continue;
      }
      const failedDiscovery=discoveryFailures.find(([blocked])=>inside(blocked,source)||inside(source,blocked));
      if(failedDiscovery){results.push(await classifyFailure({source},failedDiscovery[1],preview?null:stable));continue;}
      if (isTemporaryName(path.basename(source)) || hasRecoveryPath(source)) {
        results.push({ source, skipped: '临时文件', time: new Date().toISOString() });
        continue;
      }
      const sourcePolicy=pathPolicy(source,protectedRoots);
      if (macCloudProtected(source)||sourcePolicy||intersectsProtected(source,protectedRoots)) {
        results.push({source,skipped:macCloudProtected(source)?'macOS系统云目录或包含该目录，禁止自动读取/整理':sourcePolicy?.reason||'来源目录包含同步保护目录，已跳过，避免同步传播',syncProtection:{sourceRetained:true,remoteStatus:'unverified'},time:new Date().toISOString()});continue;
      }
      if(pendingRenames){try{const st=await filesystem.lstat(source),pending=st.isFile()?ruleState.pendingRename(st):null;if(pending){results.push({source,renameAttemptId:pending.id,renameAttemptBlocked:true,skipped:'此前原地改名结果未确认，请查看恢复中心'});continue;}}catch(error){results.push(await classifyFailure({source},error,preview?null:stable));continue;}}
      const prior=syncCompleted.get(pathKey(source));
      if(prior){
        try {const st=await filesystem.lstat(source);if(signature(st)===prior.syncProtection.sourceRevision||!prior.syncProtection.sourceRevision.startsWith('v2:')&&legacySignature(st)===prior.syncProtection.sourceRevision){results.push({source,skipped:'该版本已完成本地同步安全归档，保留原件等待同步确认',syncProtection:{sourceRetained:true,remoteStatus:'unverified'},time:new Date().toISOString()});continue;}}catch{}
      }
      let retainedTarget;
      for (const copy of retainedCopies.get(pathKey(source)) || []) {
        if (!(await sourceMissing(copy))) {
          retainedTarget = copy;
          break;
        }
      }
      if (retainedTarget) {
        results.push(await classifyFailure({ source }, Object.assign(
          new Error('上次整理保留的归档副本仍存在'),
          { code: 'SOURCE_CLEANUP_FAILED', retainedTarget },
        ), preview ? null : stable));
        continue;
      }
      if(continuationContext&&!preview){
        try{const proof=continuationContext.sourceProof,current=await workflowRevision(source);if(!proof||!require('./safe-install').sameRevision(proof.stat,current)||current.workflowFingerprint!==proof.fingerprint)throw Error('源文件在继续匹配前变化');}
        catch(error){results.push({source,continuationBlocked:true,ignoredByRule:true,skipped:error.message,time:new Date().toISOString()});continue;}
      }
      unique.push(source);
    }
    const plans = [];

    const ignoredSources = new Set();
    const watchKeyMap = new Map(config.watches.map(folder => [pathKey(folder), folder]));
    const folderCandidates = new Map();
    for (const source of unique) {
      if (!exclusionsApply(source)) continue;
      let current = path.resolve(source);
      while (true) {
        const parent = path.dirname(current);
        if (parent === current) break;
        const folder = watchKeyMap.get(pathKey(parent));
        if (folder) {
          let entries = folderCandidates.get(folder);
          if (!entries) { entries = new Map(); folderCandidates.set(folder, entries); }
          const name = path.basename(current);
          let list = entries.get(name);
          if (!list) { list = []; entries.set(name, list); }
          list.push(source);
          break;
        }
        current = parent;
      }
    }
    for (const [folder, entries] of folderCandidates) {
      for (const name of await watchExclusions.matchedNames([...entries.keys()], config.watchExclusions?.[folder])) {
        for (const source of entries.get(name)) ignoredSources.add(pathKey(source));
      }
    }

    // Cloud placeholders must not be read: opening them would silently download the file.
    const onlineOnly = await Promise.resolve(cloudCheck(unique,{strictRoots:protectedRoots})).catch(() => new Set(unique.filter(file=>intersectsProtected(file,protectedRoots))));
    for (const source of onlineOnly) {
      results.push({
        source,
        skipped: '包含仅在线的云盘文件，已跳过以避免自动下载；请先在云盘中选择「始终保留在此设备上」',
        time: new Date().toISOString(),
      });
    }
    let sources = rootSources(unique.filter(source => !onlineOnly.has(source))).filter(source => {
      if (ignoredSources.has(pathKey(source)) && exclusionsApply(source)) {
        results.push({ source, skipped: '已匹配监控排除规则', time: new Date().toISOString() });
        return false;
      }
      return true;
    });

    // Ignore must be decided before any date write, not after an otherwise
    // harmless-looking metadata normalization. Where an ignore rule exists,
    // first project date metadata read-only and select ordered rules.
    const precheckSignatures=new Map(),renameReadOnly=new Map();
    if(continuationContext||config.rules?.some(rule=>rule.enabled&&(['ignore','continue','rename'].includes(rule.action)||rule.continueAfterCopy===true))){
      const candidates=sources.filter(source=>exclusionsApply(source)||rulesFor(source)==='fallback');
      if(candidates.length){
        let readOnly;
        try{readOnly=await dateNormalizer.prepare(candidates,config.datePolicy,true);preparedDates=true;}
        catch(error){for(const source of candidates)results.push(await classifyFailure({source},error,stable));const failed=new Set(candidates);sources=sources.filter(source=>!failed.has(source));}
        if(readOnly){
          const rejected=new Set(),ancestors=new Map();
          const evaluateIgnore=async(source,stat,mode)=>{
            const rules=typeof mode==='string'&&mode!=='fallback'?config.rules.filter(r=>r.id===mode):config.rules;
            const evaluated=await evaluateOrderedRules(rules,source,stat,{mode:mode==='fallback'?'fallback':'normal',extractText:file=>contentRecognizer.text(file),protectedRoots});
            if(evaluated.error)throw evaluated.error;
            if(continuationContext&&!evaluated.winner)return {source,ignoredByRule:true,continuationNoMatch:true,skipped:'后续规则无匹配，原件保持不变',ruleEvidence:evaluated.evidence};
            if(continuationContext&&evaluated.winner&&!continuationPolicy.eligibleNext(evaluated.winner))return {source,ignoredByRule:true,continuationBlocked:true,skipped:'后续规则含回收、覆盖或其他外部动作，须单独人工执行',ruleId:evaluated.winner.id,ruleEvidence:evaluated.evidence};
            if(evaluated.winner?.continueAfterCopy===true&&mode===true&&(!continuationPolicy.safeArchivalRule(evaluated.winner)||stat.type!=='file'))return {source,ignoredByRule:true,continuationBlocked:true,skipped:'复制后继续仅支持普通文件与安全复制规则，原件不变',ruleEvidence:evaluated.evidence};
            if(evaluated.winner?.action==='rename')return{source,renameReadOnly:true,ruleId:evaluated.winner.id,ruleEvidence:evaluated.evidence};
            if(evaluated.winner?.action==='ignore')return {source,action:'ignore',ignoredByRule:true,skipped:'命中忽略规则，原件与日期保持不变',ruleId:evaluated.winner.id,rule:evaluated.winner.name,ruleEvidence:evaluated.evidence};
            if(!evaluated.winner&&mode!=='fallback'&&evaluated.evidence.rules.some(r=>r.continued))return{source,action:'continue',ignoredByRule:true,skipped:'继续匹配后无执行规则，原件与日期保持不变',ruleEvidence:evaluated.evidence};
            return null;
          };
          for(const source of candidates)try{
            const report=readOnly.get(source);if(!report||report.errors.length)throw Error('忽略规则预检无法可靠读取来源：'+(report?.errors||[]).map(x=>x.reason).join('；'));
            if(continuationContext&&!preview){const proof=continuationContext.sourceProof,current=await workflowRevision(source);if(!proof||!require('./safe-install').sameRevision(proof.stat,current)||current.workflowFingerprint!==proof.fingerprint)throw Error('继续匹配读取期间源文件变化');}
            const mode=rulesFor(source);
            let ignored=await evaluateIgnore(source,report.metadata,mode);
            if(ignored?.renameReadOnly){renameReadOnly.set(source,{report,ruleId:ignored.ruleId});ignored=null;}
            // A matching ignored folder protects descendants discovered by
            // flattened recursive real-time monitoring as well.
            const roots=config.rules.filter(r=>r.enabled&&(typeof mode!=='string'||mode==='fallback'||r.id===mode)).flatMap(r=>r.sources||[]);
            for(let current=path.dirname(source);!ignored&&roots.some(root=>inside(root,current)&&!samePath(root,current));current=path.dirname(current)){
              const key=String(mode)+'\0'+pathKey(current);
              if(!ancestors.has(key))ancestors.set(key,(async()=>{const st=await filesystem.lstat(current);if(st.isSymbolicLink()||!st.isDirectory())throw Error('上级目录身份不可核验');const info=analyze(current,st,config.datePolicy);return evaluateIgnore(current,ruleMetadata(st,info,true),mode);})());
              const ancestor=await ancestors.get(key);if(ancestor?.action==='ignore')ignored={...ancestor,source,ignoredFolder:current,skipped:'上级文件夹命中忽略规则，保留子项与日期'};
              if(path.dirname(current)===current)break;
            }
            if(!ignored&&report.metadata.type==='directory'&&config.rules.some(rule=>rule.enabled&&rule.action==='ignore'&&(typeof mode!=='string'||mode==='fallback'||mode===rule.id)&&(rule.sources||[]).some(root=>inside(source,root)||rule.recursive&&inside(root,source)))){
              ignored={source,action:'ignore',ignoredByRule:true,skipped:'整个文件夹的子项可能受忽略规则保护，保留文件夹；请调整为逐文件整理'};
            }
            if(ignored){renameReadOnly.delete(source);rejected.add(source);results.push(ignored);}else if(report.sourceRevision)precheckSignatures.set(source,report.sourceRevision);else if(!preview)throw Error('无副作用规则的来源身份凭证缺失，保留源件');
          }catch(error){rejected.add(source);results.push(await classifyFailure({source},error,stable));}
          sources=sources.filter(source=>!rejected.has(source));
        }
      }
    }
    if(!preview)sources=sources.filter(source=>{if(authorizationStillAllowed(source,rulesFor(source)))return true;results.push({source,pauseBlocked:true,configurationChanged:true,continuationBlocked:!!continuationContext,skipped:policyStopped,time:new Date().toISOString()});return false;});
    let dates = new Map();
    if (sources.length) {
      try {
        const normal=sources.filter(source=>!renameReadOnly.has(source));
        if(normal.length)dates=await dateNormalizer.prepare(normal,config.datePolicy,preview,precheckSignatures.size?precheckSignatures:null);
        for(const [source,{report}] of renameReadOnly)dates.set(source,{...report,changed:0,proposed:0,creationUnsupported:0});
        preparedDates = true;
      } catch (error) {
        for (const source of sources) {
          results.push(await classifyFailure({ source }, error, stable));
        }
        if (!preview) await recordResults({ configStore, results, rulesFor, automaticRetry, currentTask, broadcast, trash, continuationContext, authorizationStillAllowed });
        return results;
      }
    }

    const counterContext=require('./sequence-counter').createCounterContext(preview);
    let planned = 0;
    for (const source of sources) {
      reportProgress(`正在匹配规则：${path.basename(source)}`, {
        phase: 'planning',
        source,
        processed: planned++,
        total: sources.length,
        bytesRead: null,
        bytesTotal: null,
      });
      try {
        const report = dates.get(source);
        if (report.errors.length) {
          const error = new Error('日期整理失败，源项目已保留：' + report.errors.map(e => e.file + ' · ' + e.reason).join('；'));
          error.code = report.errors.find(e => retryPolicy.retryable({ code: e.code, message: e.reason }))?.code;
          throw error;
        }
        if(!preview&&report.changed>0&&report.originalMetadata&&report.metadata)try{ruleState.transferAfterDateWrite(source,report.originalMetadata,report.metadata);require('./local-metadata').transferAfterDateWrite(report.originalMetadata,report.metadata);}catch(error){console.error('文件状态迁移异常，保留原登记：',error.message);}
        const plannedItem={
          ...await plan(
            source,
            config,
            rulesFor(source),
            file => {
              reportProgress('正在识别文件内容…', { phase: 'recognition', source: file, processed: planned, total: sources.length });
              return contentRecognizer.text(file);
            },
            report.info,
            report.metadata,
            counterContext,
          ),
          dateNormalization: { changed: report.changed, proposed: report.proposed, creationUnsupported:report.creationUnsupported||0 },
        };
        const matchedRule=(config.rules||[]).find(r=>r.id===plannedItem.ruleId);
        if(renameReadOnly.has(source)&&(!plannedItem.inPlaceRename||plannedItem.ruleId!==renameReadOnly.get(source).ruleId))throw Error('原地改名预检后规则结果变化，保留原件');
        if(plannedItem.inPlaceRename&&!renameReadOnly.has(source))throw Error('原地改名缺少无写入预检，保留原件');
        if(plannedItem.inPlaceRename&&!plannedItem.skipped){
          const revision=await filesystem.lstat(source),prior=ruleState.priorRename(matchedRule,revision);
          if(prior){plannedItem.renameAttemptId=prior.id;plannedItem.renameAttemptBlocked=true;plannedItem.skipped=prior.phase==='done'?'此文件身份与命名模板已完成，不重复改名':'此前改名结果未确认，保留原件并核查恢复记录';}
        }
        if(continuationContext){plannedItem.continuationFrom=continuationContext.parentId;plannedItem.continuationChainId=continuationContext.chainId;plannedItem.noRetireCopies=true;
          if(!plannedItem.skipped&&(!continuationPolicy.eligibleNext(matchedRule)||plannedItem.directory))plannedItem.skipped='后续规则非安全普通文件归档，停止继续匹配';}
        if(plannedItem.continueAfterCopy&&rulesFor(source)===true&&!plannedItem.skipped){
          if(!continuationPolicy.safeArchivalRule(matchedRule)||plannedItem.action!=='copy'||plannedItem.directory||(!preview&&!ruleState.configured()))plannedItem.skipped='复制后继续缺少安全规则或持久状态库，未执行';
          else{plannedItem.noRetireCopies=true;plannedItem.continuationIntent={version:1,id:continuationContext?.chainId||randomUUID(),depth:continuationContext?.depth||0,ruleHash:allRuleHash,afterIndex:allRules.findIndex(r=>r.id===matchedRule.id),status:preview?'planned':'pending',initialPaused:fullConfig.paused===true};}
        }
        if(plannedItem.workflowPlan&&!plannedItem.skipped){
          try{
            checkWorkflowPaths(plannedItem,protectedRoots);
            if(!preview){const prior=getWorkflowJournal().lookup(plannedItem,await workflowRevision(source));if(prior){plannedItem.workflowRunId=prior.id;plannedItem.workflowStatus=prior.phase==='done'?'already-done':'blocked';plannedItem.skipped=prior.phase==='done'?'此规则和文件修订已完成动作链，不重复执行':'已存在未确认的动作链登记，禁止重复执行';}}
            if(!plannedItem.skipped)plannedItem.workflowPlan.preview=await preflightWorkflow(plannedItem,protectedRoots,notifyWorkflow,config.watches||[],desktopWorkflow,webdavWorkflow);
          }
          catch(error){plannedItem.skipped='动作链预检未通过：'+error.message;}
        }
        if(!plannedItem.skipped&&plannedItem.target){
          const sync=syncDestinationPolicy(plannedItem,protectedRoots);
          if(sync&&plannedItem.inPlaceRename)plannedItem.skipped='同步保护目录禁止自动原地改名';
          else if(sync&&(plannedItem.continuationIntent||continuationContext)){plannedItem.skipped='继续匹配不支持同步保护目标，已保留原件';}
          else if(sync){
            plannedItem.syncProtection=sync;
            plannedItem.action='copy';plannedItem.conflictPolicy='rename';plannedItem.script='';plannedItem.tags=[];
            if(plannedItem.counterEvidence)plannedItem.skipped='序号归档暂不支持同步保护目录，拒绝自动更名';
            else if(plannedItem.directory)plannedItem.skipped='同步安全模式暂仅支持普通文件，保留目录原位';
            else if(pathPolicy(plannedItem.target,protectedRoots)?.kind!=='protected')plannedItem.skipped='同步工作目录或冲突文件不可自动归档';
            else {plannedItem.target=await availableTarget(plannedItem.preferredTarget||plannedItem.target,plannedItem.modifiedMs);const issue=syncPathIssue(sync.root,plannedItem.target);if(issue)plannedItem.skipped=issue;}
          }
        }
        if(plannedItem.archiveRoot&&intersectsProtected(plannedItem.archiveRoot,protectedRoots))plannedItem.skipSyncDuplicateIndex=true;
        plans.push(plannedItem);
      } catch (e) {
        results.push(await classifyFailure({ source }, e, stable));
      }
    }

    const sourceSnapshots = new Map([...dates].map(([source, report]) => [source, report.snapshot]));
    let checked = { groups: [], issues: [], snapshots: sourceSnapshots };
    const nonSyncPlans=plans.filter(item=>!item.syncProtection&&!item.skipSyncDuplicateIndex&&!item.inPlaceRename);
    const hasTargetsToVerify = nonSyncPlans.some(item => item.target && !item.error && !item.skipped);
    if (hasTargetsToVerify) {
      reportProgress('正在检查重复文件…', { phase: 'verification', source: '', processed: null, total: null, bytesRead: null, bytesTotal: null });
      try {
        checked = await duplicateIndex.check(nonSyncPlans, sourceSnapshots);
      } catch (error) {
        for (const item of plans) {
          results.push(item.skipped ? item : await classifyFailure(item, error, stable));
        }
        if (!preview) await recordResults({ configStore, results, rulesFor, automaticRetry, currentTask, broadcast, trash, continuationContext, authorizationStillAllowed });
        return results;
      }
      delete config.indexError;
    }

    const { groups, issues, snapshots } = checked;

    const deferred = new Map();
    for (const issue of issues) {
      const list = deferred.get(issue.source) || [];
      list.push(issue);
      deferred.set(issue.source, list);
    }

    const blocked = new Map();
    for (const group of groups) {
      for (const file of group.files) {
        if (!file.source) continue;
        const list = blocked.get(file.source) || [];
        if (!list.includes(group)) list.push(group);
        blocked.set(file.source, list);
      }
    }

    let processed = 0;
    const removed = new Set();
    const previous = new Map();

    for (const item of plans) {
      reportProgress(`${preview ? '检查预览项目' : '处理归档项目'}：${path.basename(item.source)}`, {
        phase: preview ? 'preview' : 'organizing',
        source: item.source,
        processed,
        total: plans.length,
        bytesRead: null,
        bytesTotal: null,
      });
      const duplicates = blocked.get(item.source);
      try {
        if(!preview&&!authorizationStillAllowed(item.source,rulesFor(item.source))){results.push({...item,pauseBlocked:true,configurationChanged:true,continuationBlocked:!!continuationContext,skipped:policyStopped});continue;}
        if (deferred.has(item.source)) {
          stable?.delete(item.source);
          const issuesList = deferred.get(item.source);
          if (issuesList.some(issue => issue.code === 'ENOENT') && await sourceMissing(item.source)) {
            results.push({ source: item.source, missingSource: true });
            continue;
          }
          results.push({
            ...item,
            skipped: '文件变化或暂不可读，核验未完成，已保留源项目；其他项目继续处理',
            verificationPending: true,
            verificationIssues: issuesList,
            time: new Date().toISOString(),
          });
          continue;
        }
        if (!item.skipped) {
          try {
            await duplicateIndex.verifySource(item.source, snapshots.get(item.source));
          } catch (error) {
            stable?.delete(item.source);
            if (error?.code === 'ENOENT' && await sourceMissing(item.source)) {
              results.push({ source: item.source, missingSource: true });
              continue;
            }
            results.push({
              ...item,
              skipped: '源项目已变化或暂不可读，已保留，稍后可重试',
              verificationPending: true,
              verificationIssues: [{ file: error.path || item.source, reason: error.message }],
              time: new Date().toISOString(),
            });
            continue;
          }
        }
        if (preview) {
          if(!item.skipped&&item.action==='copy'&&!item.workflowPlan&&!item.syncProtection&&item.ruleId&&ruleState.configured()&&rulesFor(item.source)!=='archive'){
            const matched=(config.rules||[]).find(rule=>rule.id===item.ruleId);
            if(matched){const revision=await workflowRevision(item.source),prior=ruleState.priorCopy(item,matched,revision,revision.workflowFingerprint);
              if(prior){item.copyAttemptId=prior.id;item.copyAttemptBlocked=true;item.skipped=prior.phase==='done'?'该文件内容与规则修订已经复制，不重复执行':'此前复制结果未确认或已人工终止，保留源件；请查看恢复中心';}}
          }
          results.push({ ...item, duplicates:item.noRetireCopies?undefined:duplicates });
          continue;
        }
        if(!item.skipped&&ruleState.configured()&&item.ruleId&&rulesFor(item.source)!=='archive'){const matched=(config.rules||[]).find(rule=>rule.id===item.ruleId);if(matched)try{item.ruleStateEvidence=ruleState.makeSuccessEvidence(matched,await filesystem.lstat(item.source));}catch(error){config.ruleStateWarning='无法记录该文件的规则状态：'+error.message;}}
        if (!item.skipped && item.action === 'trash') {
          const validateTrash=async()=>{if(!authorizationStillAllowed(item.source,rulesFor(item.source)))throw Error(policyStopped);await duplicateIndex.verifySource(item.source,snapshots.get(item.source));if(!authorizationStillAllowed(item.source,rulesFor(item.source)))throw Error(policyStopped);};
          if(!authorizationStillAllowed(item.source,rulesFor(item.source))){results.push({...item,pauseBlocked:true,configurationChanged:true,skipped:policyStopped});continue;}
          const trashRecovery=await prepareRuleTrash(item.source,validateTrash,item.ruleEvidence);
          results.push({ ...item, trashed:false,pendingTrash:true,trashRecovery,time:new Date().toISOString(),id:randomUUID() });
          continue;
        }

        if (!item.skipped && item.conflictPolicy !== 'overwrite') {
          if(item.conflictPolicy==='skip'){const target=item.preferredTarget||item.target;if(await require('./safe-install').optionalStat(filesystem,target)){results.push({...item,skipped:'执行前目标已被占用，按规则保留源文件',time:new Date().toISOString()});continue;}item.target=target;}
          else if (item.suffixCleanup) {
            // Re-evaluate the canonical name at execution time, not only preview.
            const c=item.suffixCleanup;
            const clean=await availableTarget(c.canonicalTarget,item.modifiedMs);
            if (samePath(clean,c.canonicalTarget)) {
              item.preferredTarget=c.canonicalTarget;item.target=clean;c.status='planned-clean';c.reason='执行前原名空闲';
            } else {
              item.preferredTarget=c.originalTarget;item.target=await availableTarget(c.originalTarget,item.modifiedMs);c.status='conflict-kept';c.reason='执行前原名已被占用，保留编号';
            }
          } else item.target = await availableTarget(item.preferredTarget || item.target, item.modifiedMs);
        }
        const verifiedFiles = new Map();
        const capture = (file, hash, stat) => {
          if (file === item.target) verifiedFiles.set(file, { hash, stamp: signature(stat) });
        };

        const verifyPlannedSource=async()=>{if(!authorizationStillAllowed(item.source,rulesFor(item.source)))throw Error(policyStopped);await duplicateIndex.verifySource(item.source,snapshots.get(item.source));if(item.counterProof)await require('./sequence-counter').verifyCounterSource(item.source,item.counterProof);if(!authorizationStillAllowed(item.source,rulesFor(item.source)))throw Error(policyStopped);};
        if(item.workflowPlan&&!item.skipped){
          try{
            const completed=await runWorkflow(item,{protectedRoots,watchRoots:config.watches||[],notifyWorkflow,desktopWorkflow,webdavWorkflow,reportProgress,stillAllowed:()=>authorizationStillAllowed(item.source,rulesFor(item.source)),executePrimary:(effect=item)=>execute(
              effect,
              verifyPlannedSource,
              ()=>dateNormalizer.restore(dates.get(item.source),item.source,effect.target),
              progress=>reportProgress('正在复制动作链文件…',{phase:'copying',source:progress.file,bytesRead:progress.bytesRead,bytesTotal:progress.bytesTotal}),
              ()=>fingerprint(effect.target,effect.directory?null:capture),trash,false,{protectedRoots:()=>[...(configStore.config.syncProtectedRoots||[]),...require('./cloud-files').syncRoots()]}
            )});
            results.push({...completed,time:new Date().toISOString(),id:randomUUID()});
          }catch(error){
            results.push({...item,error:'动作链未执行：'+error.message,time:new Date().toISOString(),id:randomUUID()});
          }
          continue;
        }
        // Retained-source ordinary rule copies must be exactly-once per
        // source identity, content and rule revision, including after restart.
        // Hashing and snapshot validation happen before any attempt is recorded.
        if(!item.skipped&&item.action==='copy'&&!item.syncProtection&&item.ruleId&&ruleState.configured()&&rulesFor(item.source)!=='archive'){
          const matched=(config.rules||[]).find(rule=>rule.id===item.ruleId);
          if(!matched)throw Error('复制规则已变化，保留源项目');
          const revision=await workflowRevision(item.source);
          await duplicateIndex.verifySource(item.source,snapshots.get(item.source));
          if(item.continuationIntent)item.continuationIntent.sourceProof={stat:require('./recovery-format').proofOf(revision),fingerprint:revision.workflowFingerprint};
          const attempt=ruleState.beginCopy(item,matched,revision,revision.workflowFingerprint);
          if(attempt.blocked){results.push({...item,copyAttemptId:attempt.id,copyAttemptBlocked:true,skipped:attempt.phase==='done'?'该文件内容与规则修订已经复制，不重复执行':'此前复制结果未确认或已人工终止，保留源件；请查看恢复中心',time:new Date().toISOString()});continue;}
          item.copyAttemptId=attempt.id;
        }
        if(!item.skipped&&item.inPlaceRename){
          const matched=(config.rules||[]).find(rule=>rule.id===item.ruleId);
          if(!matched||matched.action!=='rename'||ruleHash(configStore.config.rules||[])!==allRuleHash)throw Error('原地改名规则已变化');
          const revision=await workflowRevision(item.source);await verifyPlannedSource();
          const attempt=ruleState.beginRename(item,matched,revision,revision.workflowFingerprint);
          if(attempt.blocked){results.push({...item,renameAttemptId:attempt.id,renameAttemptBlocked:true,skipped:'此前已应用或未确认改名，保留源件',time:new Date().toISOString()});continue;}
          item.renameAttemptId=attempt.id;
        }
        const completed = {
          ...await execute(
            item,
            verifyPlannedSource,
            () => dateNormalizer.restore(dates.get(item.source), item.source, item.target),
            progress => reportProgress('正在复制文件…', {
              phase: 'copying',
              source: progress.file,
              processed,
              total: plans.length,
              bytesRead: progress.bytesRead,
              bytesTotal: progress.bytesTotal,
            }),
            () => fingerprint(item.target, item.directory ? null : capture),
            trash,false,{protectedRoots:()=>configStore.config.syncProtectedRoots||[]},
          ),
          time: new Date().toISOString(),
          id: randomUUID(),
        };

        if (completed.overwroteTarget) {
          for (const old of [...config.history, ...results]) {
            if (old.target && !old.undoneAt && !old.replacedAt && samePath(old.target, completed.target)) {
              old.replacedAt = completed.time;
              old.replacement = completed.target;
            }
          }
        }
        const followupsAllowed=()=>authorizationStillAllowed(item.source,rulesFor(item.source));
        if(!followupsAllowed())completed.replacementWarnings=[...(completed.replacementWarnings||[]),'归档后规则或保护策略变化；已完成的主事务保留，未启动的后续动作停止'];
        if (followupsAllowed() && !completed.noRetireCopies && rulesFor(item.source) !== 'archive' && !completed.suffixCleanup && !completed.syncProtection && !completed.skipSyncDuplicateIndex) {
          await refreshArchive(completed, config.history, verifiedFiles, trash,()=>configStore.config.syncProtectedRoots||[]);
        }

        if (followupsAllowed() && !completed.skipped && completed.script) {
          reportProgress('正在执行归档后脚本…', { phase: 'script', source: completed.script, processed, total: plans.length });
          try {
            completed.scriptResult = await runScript(completed.script, completed.source, completed.target);
          } catch (e) {
            completed.scriptError = e.message;
          }
        }
        if (followupsAllowed() && !completed.skipped && completed.tags.length && process.platform === 'darwin') {
          reportProgress('正在写入 Finder 标签…', { phase: 'tags', source: completed.target, processed, total: plans.length });
          try {
            completed.tagsBefore = await readTags(completed.target);
            completed.tagsAfter = [...new Set([...completed.tagsBefore, ...completed.tags])];
            await writeTags(completed.target, completed.tagsAfter);
          } catch (e) {
            completed.tagError = e.message;
          }
        }
        if (!completed.skipped && (completed.script || (completed.tags.length && process.platform === 'darwin'))) {
          reportProgress('正在核验归档后动作的结果…', { phase: 'undo-verification', source: completed.target, processed, total: plans.length });
          try {
            completed.undoFingerprint = await fingerprint(completed.target, item.directory ? null : capture);
          } catch (e) {
            delete completed.undoFingerprint;
            completed.undoUnavailable = e.message;
          }
        }
        if (followupsAllowed() && !completed.skipped && duplicates && !completed.syncProtection && !completed.noRetireCopies) {
          reportProgress('新文件已归档，正在核实并回收旧重复副本…', { phase: 'replacing', source: completed.target, processed, total: plans.length });
          const replacement = await recycleDuplicates(completed, duplicates, {
            verifiedFiles,
            index: duplicateIndex,
            trash,
            removed,
            previous,
            sources: unique,
            protectedRoots:()=>configStore.config.syncProtectedRoots||[],
          });
          completed.recycledDuplicates = [...(completed.recycledDuplicates || []), ...replacement.recycled];
          completed.replacementWarnings = [...(completed.replacementWarnings || []), ...replacement.warnings];
          for (const old of [...config.history, ...results]) {
            if (old.target && [...replacement.recycled,...(replacement.retired||[])].some(file => inside(old.target, file))) {
              old.replacedAt = new Date().toISOString();
              old.replacement = completed.target;
            }
          }
        }
        if (verifiedFiles.has(completed.target)) {
          previous.set(pathKey(completed.source), { file: completed.target, stamp: verifiedFiles.get(completed.target).stamp });
        }
        if (completed.suffixCleanup && !completed.skipped) completed.suffixCleanup.status = samePath(completed.target, completed.suffixCleanup.canonicalTarget) ? 'cleaned' : 'conflict-kept';
        results.push(completed);
      } catch (e) {
        // Once a durable attempt exists the effect is ambiguous, even for
        // transient IO errors. Never feed it to the automatic retry queue.
        if(item.renameAttemptId)results.push({...item,error:'原地改名结果待人工核验：'+e.message,retainedTarget:e.retainedTarget,time:new Date().toISOString(),id:randomUUID()});
        else if(item.copyAttemptId)results.push({...item,error:'复制结果待人工核验：'+e.message,retainedTarget:e.retainedTarget,time:new Date().toISOString(),id:randomUUID()});
        else results.push(await classifyFailure(item, e, stable));
      } finally {
        processed++;
        reportProgress(`已处理 ${processed}/${plans.length} 项`, {
          phase: preview ? 'preview' : 'organizing',
          source: item.source,
          processed,
          total: plans.length,
        });
      }
    }

    if (!preview) {
      const rulesById = new Map((config.rules || []).map(r => [r.id, r]));
      const archiveRoots = archiveRootsForConfig(config);
      for (const completed of results) {
        if (completed.skipped || completed.error || completed.missingSource) continue;
        if(completed.inPlaceRename||!authorizationStillAllowed(completed.source,rulesFor(completed.source)))continue;
        if (completed.action !== 'move' && !completed.trashed) continue;
        if (rulesFor(completed.source) === 'archive') {
          await pruneEmptyParentDirs(completed.source, archiveRoots);
          continue;
        }
        const matchedRule = completed.ruleId ? rulesById.get(completed.ruleId) : null;
        if (matchedRule?.recursive && matchedRule.pruneEmptyDirs) {
          await pruneEmptyParentDirs(completed.source, matchedRule.sources);
        }
      }
      await recordResults({ configStore, results, rulesFor, automaticRetry, currentTask, broadcast, trash, continuationContext, authorizationStillAllowed });
    }
    return results;
  } finally {
    if (preparedDates) {
      await dateNormalizer.release().catch(error => console.error('扫描清单回收失败，将在后续启动清理:', error.message));
    }
  }
}

async function processPathsNow(args){
 const results=await processBatchNow(args),all=[...results],preview=args.preview===true,configStore=args.configStore;
 for(const first of results){
  const intent=first.continuationIntent;
  if(!intent||first.error||first.skipped||intent.status!==(preview?'planned':'pending'))continue;
  const config=configStore.config,rule=config.rules?.[intent.afterIndex];
  const setStatus=async(status,reason,children=[])=>{
   if(preview){intent.status=status;intent.reason=reason;intent.children=children;return;}
   const stored=configStore.config.history.find(h=>h.id===first.id);
   if(!stored?.continuationIntent)throw Error('复制结果历史未保留，禁止继续');
   Object.assign(stored.continuationIntent,{status,reason,children,updatedAt:new Date().toISOString()});Object.assign(intent,stored.continuationIntent);
   await configStore.save();args.broadcast();
  };
  try{
   if(!rule||rule.id!==first.ruleId||ruleHash(config.rules)!==intent.ruleHash||(!intent.initialPaused&&config.paused)||isPaused(first.source,config.pausedWatchRoots||[]))throw Error('规则顺序、启停或来源已变化，停止继续');
   if(intent.depth>=continuationPolicy.MAX_DEPTH)throw Error('后续规则超过限定深度');
   if(!preview){
    if(!first.copyAttemptId||!first.copyRecovery?.id||!intent.sourceProof||first.undoFingerprint!==intent.sourceProof.fingerprint)throw Error('首个复制未得到完整事务或字节证据');
    const current=await workflowRevision(first.source),same=require('./safe-install').sameRevision;
    if(!same(intent.sourceProof.stat,current)||intent.sourceProof.fingerprint!==current.workflowFingerprint||await fingerprint(first.target)!==current.workflowFingerprint)throw Error('源文件或已归档副本已变化，停止继续');
    const prior=ruleState.priorCopy(first,rule,current,current.workflowFingerprint),recovery=await require('./recovery-registry').inspectRecoveryTransaction(first.copyRecovery.id);
    if(prior?.id!==first.copyAttemptId||prior.phase!=='done'||recovery.phase!=='completed')throw Error('首个复制的历史、状态或恢复登记尚未完整确认');
   }
   if(intent.afterIndex>=config.rules.length-1){await setStatus('no-match','没有后续规则');continue;}
   await setStatus(preview?'planned':'running',preview?'只读预览后续规则':'先前复制已持久保存且源文件未变化');
   const children=await processPathsNow({...args,paths:[first.source],rules:true,continuationContext:{chainId:intent.id,parentId:first.id||null,ruleHash:intent.ruleHash,afterIndex:intent.afterIndex,depth:intent.depth+1,sourceProof:intent.sourceProof,initialPaused:intent.initialPaused}});
   all.push(...children);
   const blocked=children.some(c=>c.error||c.continuationBlocked||c.continuationIntent?.status==='blocked'||c.skipped&&!c.ignoredByRule&&!c.continuationNoMatch);
   const success=children.some(c=>!c.error&&!c.skipped&&c.target);
   const summary=children.map(c=>({id:c.id||null,ruleId:c.ruleId||c.ruleEvidence?.winnerRuleId||null,action:c.action||null,target:c.target||null,skipped:c.skipped||null,error:c.error||null}));
   await setStatus(blocked?'blocked':success?(preview?'planned':'completed'):'no-match',blocked?'后续规则未安全完成，停止；不自动重放':success?'已核对后续规则':'无后续执行动作',summary);
  }catch(error){await setStatus('blocked',error.message);}
 }
 return all;
}

async function filterMisplacedArchiveFiles(paths, config, extractText = null) {
  const misplaced = [],ruleFailures=new Map();
  Object.defineProperty(misplaced,'ruleFailures',{value:ruleFailures});
  for (const source of paths) {
    try {
      if(macCloudProtected(source))continue;const planned = await plan(source, config, 'archive', extractText);
      if (!planned.skipped) misplaced.push(source);
    } catch(error) {
      if(error.ruleEvidence){misplaced.push(source);ruleFailures.set(source,error);}
      // Other transient stat/read errors retain the original monitor behavior.
    }
  }
  return misplaced;
}

module.exports = { shouldIgnoreWatchEntry, monitoredPaths, deferResult, recordResults, processPathsNow, pruneEmptyParentDirs, filterMisplacedArchiveFiles };
