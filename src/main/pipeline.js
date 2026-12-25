const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { plan, execute, inside, availableTarget, rootSources, archiveRootsForConfig } = require('./organizer');
const { matchesSource, evaluateRuleConditions } = require('./rule-sources');
const { signature } = require('./duplicate-index-service');
const filesystem = require('./filesystem');
const { recycleDuplicates, refreshArchive, resolvePending } = require('./replace-duplicates');
const taskHistory = require('../shared/task-history');
const watchExclusions = require('./watch-exclusions');
const retryPolicy = require('./retry-policy');
const { runScript, readTags, writeTags } = require('./automation');
const { fingerprint } = require('./undo');
const { pathKey, samePath } = require('../shared/path-key');
const { isTemporaryName, hasRecoveryPath } = require('./temporary-files');
const { findOnlineOnly } = require('./cloud-files');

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

async function collectFolderPaths(folder, exclusionRule, { excluded, pendingSources, activeRules = [], maxDepth = 0, depth = 0, out = [] }) {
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
      if (shouldIgnoreWatchEntry(source, path.basename(source), { excluded, pendingSources, stat: { type }, depth })) continue;
      if (maxDepth <= 0 || depth >= maxDepth) {
        out.push(source);
        continue;
      }
      if (stat.isDirectory()) {
        let handledAsFolder = false;
        for (const r of activeRules) {
          if (!matchesSource(r, source)) continue;
          const evalRes = await evaluateRuleConditions(r, source, stat);
          if (evalRes.matched && !r.recursive) {
            handledAsFolder = true;
            break;
          }
          if (evalRes.matched && r.recursive) break;
        }
        if (handledAsFolder) {
          out.push(source);
        } else {
          await collectFolderPaths(source, exclusionRule, { excluded, pendingSources, activeRules, maxDepth, depth: depth + 1, out });
        }
      } else {
        out.push(source);
      }
    }
  }
  return out;
}

async function monitoredPaths(config, excluded, { ruleId = null } = {}) {
  const paths = [];
  const pendingSources = new Set(taskHistory.pending(config.history, pathKey).map(item => pathKey(item.source)));
  const activeRules = config.rules.filter(r => r.enabled && (!ruleId || r.id === ruleId));
  const folderDepths = new Map();

  for (const rule of activeRules) {
    for (const folder of rule.sources || []) {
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
      excluded,
      pendingSources,
      activeRules,
      maxDepth: depth,
      out: paths,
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
    skipped: '文件被占用、发生变化或等待响应超时，源项目已保留，稍后自动重试',
    verificationPending: true,
    verificationIssues: [{ file: error.path || item.source, reason: error.message, code: error.code }],
    retainedTarget: error.retainedTarget,
    time: new Date().toISOString(),
  };
}

async function classifyFailure(item, error, stable) {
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
    : { source: item.source, error: error.message, retainedTarget: error.retainedTarget, time: new Date().toISOString() };
}

async function recordResults({ configStore, results, rulesFor, automaticRetry, currentTask, broadcast }) {
  const config = configStore.config;
  const missingKeys = new Set(results.filter(r => r.missingSource && r.source).map(r => pathKey(r.source)));
  let purged = false;
  if (missingKeys.size) {
    const before = config.history.length;
    config.history = config.history.filter(
      h => !(h.source && missingKeys.has(pathKey(h.source)) && (taskHistory.isPending(h) || h.error)),
    );
    purged = config.history.length !== before;
  }

  const recorded = results.filter(r => !r.missingSource && !(rulesFor(r.source) === 'archive' && r.skipped === '已位于目标目录'));
  if (!recorded.length) {
    if (purged) {
      await configStore.save();
      broadcast();
    }
    return;
  }

  for (const result of recorded) {
    result.id ||= randomUUID();
    if (result.verificationPending || (result.duplicates?.length && result.skipped)) {
      const mode = rulesFor(result.source);
      result.rules = mode === 'fallback' ? 'fallback' : mode === 'archive' ? 'archive' : Boolean(mode);
    }
  }
  retryPolicy.schedule(config.history, recorded, automaticRetry, Date.now(), config.retryMaxAttempts);
  resolvePending(config.history, recorded);
  const historyLimit = Math.max(50, Math.min(2000, Number(config.historyLimit) || 300));
  config.history = [...taskHistory.stamp(recorded, currentTask), ...config.history].slice(0, historyLimit);
  await configStore.save();
  broadcast();
}

async function processPathsNow({
  paths,
  preview = false,
  rules = true,
  automaticRetry = false,
  configStore,
  dateNormalizer,
  duplicateIndex,
  contentRecognizer,
  stable,
  reportProgress,
  trash,
  currentTask,
  broadcast,
  cloudCheck = findOnlineOnly,
}) {
  const config = configStore.config;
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
    const unique = [];
    for (const source of new Map(paths.map(file => {
      const resolved = path.resolve(file);
      return [pathKey(resolved), resolved];
    })).values()) {
      if (isTemporaryName(path.basename(source)) || hasRecoveryPath(source)) {
        results.push({ source, skipped: '临时文件', time: new Date().toISOString() });
        continue;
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
    const onlineOnly = await Promise.resolve(cloudCheck(unique)).catch(() => new Set());
    for (const source of onlineOnly) {
      results.push({
        source,
        skipped: '包含仅在线的云盘文件，已跳过以避免自动下载；请先在云盘中选择「始终保留在此设备上」',
        time: new Date().toISOString(),
      });
    }
    const sources = rootSources(unique.filter(source => !onlineOnly.has(source))).filter(source => {
      if (ignoredSources.has(pathKey(source)) && exclusionsApply(source)) {
        results.push({ source, skipped: '已匹配监控排除规则', time: new Date().toISOString() });
        return false;
      }
      return true;
    });

    let dates = new Map();
    if (sources.length) {
      try {
        dates = await dateNormalizer.prepare(sources, config.datePolicy, preview);
        preparedDates = true;
      } catch (error) {
        for (const source of sources) {
          results.push(await classifyFailure({ source }, error, stable));
        }
        if (!preview) await recordResults({ configStore, results, rulesFor, automaticRetry, currentTask, broadcast });
        return results;
      }
    }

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
        plans.push({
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
          ),
          dateNormalization: { changed: report.changed, proposed: report.proposed },
        });
      } catch (e) {
        results.push(await classifyFailure({ source }, e, stable));
      }
    }

    const sourceSnapshots = new Map([...dates].map(([source, report]) => [source, report.snapshot]));
    let checked = { groups: [], issues: [], snapshots: sourceSnapshots };
    const hasTargetsToVerify = plans.some(item => item.target && !item.error && !item.skipped);
    if (hasTargetsToVerify) {
      reportProgress('正在检查重复文件…', { phase: 'verification', source: '', processed: null, total: null, bytesRead: null, bytesTotal: null });
      try {
        checked = await duplicateIndex.check(plans, sourceSnapshots);
      } catch (error) {
        for (const item of plans) {
          results.push(item.skipped ? item : await classifyFailure(item, error, stable));
        }
        if (!preview) await recordResults({ configStore, results, rulesFor, automaticRetry, currentTask, broadcast });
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
          results.push({ ...item, duplicates });
          continue;
        }
        if (!item.skipped && item.action === 'trash') {
          await trash(item.source);
          results.push({ ...item, trashed: true, time: new Date().toISOString(), id: randomUUID() });
          continue;
        }

        if (!item.skipped && item.conflictPolicy !== 'overwrite') {
          item.target = await availableTarget(item.preferredTarget || item.target, item.modifiedMs);
        }
        const verifiedFiles = new Map();
        const capture = (file, hash, stat) => {
          if (file === item.target) verifiedFiles.set(file, { hash, stamp: signature(stat) });
        };

        const completed = {
          ...await execute(
            item,
            () => duplicateIndex.verifySource(item.source, snapshots.get(item.source)),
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
            trash,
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
        if (rulesFor(item.source) !== 'archive') {
          await refreshArchive(completed, config.history, verifiedFiles, trash);
        }

        if (!completed.skipped && completed.script) {
          reportProgress('正在执行归档后脚本…', { phase: 'script', source: completed.script, processed, total: plans.length });
          try {
            completed.scriptResult = await runScript(completed.script, completed.source, completed.target);
          } catch (e) {
            completed.scriptError = e.message;
          }
        }
        if (!completed.skipped && completed.tags.length && process.platform === 'darwin') {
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
        if (!completed.skipped && duplicates) {
          reportProgress('新文件已归档，正在核实并回收旧重复副本…', { phase: 'replacing', source: completed.target, processed, total: plans.length });
          const replacement = await recycleDuplicates(completed, duplicates, {
            verifiedFiles,
            index: duplicateIndex,
            trash,
            removed,
            previous,
            sources: unique,
          });
          completed.recycledDuplicates = [...(completed.recycledDuplicates || []), ...replacement.recycled];
          completed.replacementWarnings = [...(completed.replacementWarnings || []), ...replacement.warnings];
          for (const old of [...config.history, ...results]) {
            if (old.target && replacement.recycled.some(file => inside(old.target, file))) {
              old.replacedAt = new Date().toISOString();
              old.replacement = completed.target;
            }
          }
        }
        if (verifiedFiles.has(completed.target)) {
          previous.set(pathKey(completed.source), { file: completed.target, stamp: verifiedFiles.get(completed.target).stamp });
        }
        results.push(completed);
      } catch (e) {
        results.push(await classifyFailure(item, e, stable));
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
      await recordResults({ configStore, results, rulesFor, automaticRetry, currentTask, broadcast });
    }
    return results;
  } finally {
    if (preparedDates) {
      dateNormalizer.release().catch(error => console.error('扫描清单回收失败，将在后续启动清理:', error.message));
    }
  }
}

async function filterMisplacedArchiveFiles(paths, config, extractText = null) {
  const misplaced = [];
  for (const source of paths) {
    try {
      const planned = await plan(source, config, 'archive', extractText);
      if (!planned.skipped) misplaced.push(source);
    } catch {
      // Transient stat/read errors are retried on subsequent monitor ticks.
    }
  }
  return misplaced;
}

module.exports = { shouldIgnoreWatchEntry, monitoredPaths, deferResult, recordResults, processPathsNow, pruneEmptyParentDirs, filterMisplacedArchiveFiles };
