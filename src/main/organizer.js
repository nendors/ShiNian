const { matchesSource, evaluateRuleConditions } = require('./rule-sources');
const { pathKey, samePath } = require('../shared/path-key');
const fs = require('./filesystem');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { optionalStat, sameIdentity, sameRevision, existsError, changedError, installNoClobber, removeIfOwned } = require('./safe-install');
const { analyze } = require('./dates');
const { readExifDate, EXIF_EXTENSIONS } = require('./exif-date');
const { copy } = require('./io-watchdog');
const { isTemporaryName } = require('./temporary-files');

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
const SOURCE_LOCK_ERRORS = new Set(['EBUSY', 'EACCES', 'EPERM']);

async function sameVolume(source, target) {
  try {
    const [from, to] = await Promise.all([fs.lstat(source), fs.lstat(path.dirname(target))]);
    return Number.isFinite(from.dev) && from.dev !== 0 && from.dev === to.dev;
  } catch {
    return false;
  }
}

function sanitizeSegment(segment) {
  return String(segment || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '').trim();
}

function applyTemplate(template, tokens, isPath = false) {
  const replaced = String(template || '').replace(/\{(year|month|day|name|ext|keyword|rule)\}/g, (_, key) => tokens[key] ?? '');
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

function buildPlanTarget(source, stat, date, rule, config) {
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
    rule: sanitizeSegment(rule?.name || '按文件日期归档'),
  };

  let folder;
  if (grouping === 'custom' && rule?.subfolderTemplate) {
    const sub = applyTemplate(rule.subfolderTemplate, tokens, true);
    folder = sub ? path.join(root, sub) : root;
  } else {
    const group = grouping === 'extension'
      ? (stat.isDirectory() ? '文件夹' : path.extname(source).slice(1).toLowerCase() || '无扩展名')
      : grouping === 'month'
        ? `${year}-${month}`
        : year;
    folder = keyword ? path.join(root, group, keyword) : path.join(root, group);
  }

  const fileName = rule?.renameTemplate ? applyTemplate(rule.renameTemplate, tokens, false) : path.basename(source);
  return { root, keyword, folder, target: path.join(folder, fileName) };
}

function archiveRootsForConfig(config) {
  const raw = [
    config?.destination,
    ...(config?.rules || []).filter(r => r.enabled && r.destination).map(r => r.destination),
  ].filter(Boolean);
  return [...new Map(raw.map(folder => {
    const resolved = path.resolve(folder);
    return [pathKey(resolved), resolved];
  })).values()];
}

async function plan(source, config, rules = true, extractText = null, dateOverride = null, knownStat = null) {
  source = path.resolve(source);
  if (isTemporaryName(path.basename(source))) return { source, skipped: '临时文件' };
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
  if (archiveMode) {
    const matchedRoots = archiveRootsForConfig(config)
      .filter(root => inside(root, source) && !samePath(root, source))
      .sort((a, b) => b.length - a.length);
    if (!matchedRoots.length) return { source, skipped: '不在归档目录内' };
    const archiveRoot = matchedRoots[0];
    for (const r of config.rules || []) {
      if (!r.enabled || r.action === 'trash') continue;
      const ruleDest = r.destination || config.destination;
      if (!ruleDest || !samePath(path.resolve(ruleDest), archiveRoot)) continue;
      const evaluation = await evaluateRuleConditions(r, source, stat, { extractText });
      if (evaluation.matched) {
        rule = {
          ...r,
          action: 'move',
          renameTemplate: '',
          destination: archiveRoot,
          name: `${r.name || '按文件日期归档'}（归档纠偏）`,
        };
        break;
      }
    }
    if (!rule) {
      rule = {
        id: null,
        name: '归档目录纠偏',
        action: 'move',
        grouping: 'year',
        destination: archiveRoot,
        keywords: config.keywords,
      };
    }
  } else if (rules) {
    const candidateRules = typeof rules === 'string' && !fallback
      ? config.rules.filter(r => r.id === rules)
      : config.rules;
    for (const r of candidateRules) {
      if (!r.enabled || !matchesSource(r, source)) continue;
      const evaluation = await evaluateRuleConditions(r, source, stat, { extractText });
      if (evaluation.matched) {
        rule = r;
        break;
      }
    }
  }
  if (rules && !rule && !fallback && !archiveMode) return { source, skipped: '没有匹配规则' };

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
      script: rule.script || '',
      tags: rule.tags || [],
      date: date.toISOString(),
      dateSource,
      filenameYear: dateInfo.filenameYear,
    };
  }

  const { root, keyword, folder, target: preferredTarget } = buildPlanTarget(source, stat, date, rule, config);
  if (stat.isDirectory() && inside(source, folder)) throw new Error('目标目录不能位于待整理文件夹内部');
  if (samePath(preferredTarget, source)) return { source, skipped: '已位于目标目录' };

  const conflictPolicy = rule?.conflictPolicy || 'rename';
  if (conflictPolicy === 'skip' && await exists(preferredTarget)) {
    return { source, skipped: '目标已存在，按规则跳过' };
  }

  const modifiedMs = stat.isFile() ? stat.mtimeMs : undefined;
  const target = conflictPolicy === 'overwrite' ? preferredTarget : await availableTarget(preferredTarget, modifiedMs);
  return {
    source,
    target,
    preferredTarget,
    modifiedMs,
    conflictPolicy,
    directory: stat.isDirectory(),
    archiveRoot: root,
    keyword: keyword || null,
    action: rule?.action || 'move',
    ruleId: rule?.id || null,
    rule: rule?.name || '按文件日期归档',
    script: rule?.script || '',
    tags: rule?.tags || [],
    date: date.toISOString(),
    dateSource,
    filenameYear: dateInfo.filenameYear,
  };
}

async function diagnose(source, config, extractText = null, ruleId = null) {
  source = path.resolve(source);
  const stat = await fs.lstat(source);
  if (stat.isSymbolicLink()) throw new Error('暂不支持诊断符号链接');
  const exifDate = stat.isFile() && EXIF_EXTENSIONS.test(source) ? await readExifDate(source) : null;
  const dateInfo = analyze(source, stat, config.datePolicy, exifDate);
  const rulesToCheck = ruleId ? config.rules.filter(r => r.id === ruleId) : config.rules;
  const results = [];

  for (const r of rulesToCheck) {
    const sourceMatched = matchesSource(r, source);
    let evaluation = { matched: false, checks: [] };
    if (sourceMatched) {
      try {
        evaluation = await evaluateRuleConditions(r, source, stat, { extractText });
      } catch (error) {
        evaluation = { matched: false, checks: [{ label: '条件检查', passed: false, detail: error.message }] };
      }
    }
    let previewTarget = null;
    if (r.enabled && sourceMatched && evaluation.matched) {
      if (r.action === 'trash') previewTarget = '移入系统回收站';
      else {
        try {
          previewTarget = buildPlanTarget(source, stat, new Date(dateInfo.date), r, config).target;
        } catch (error) {
          previewTarget = `目标路径错误：${error.message}`;
        }
      }
    }
    results.push({
      id: r.id,
      name: r.name,
      enabled: !!r.enabled,
      sourceMatched,
      matched: Boolean(r.enabled && sourceMatched && evaluation.matched),
      matchMode: r.matchMode || 'all',
      checks: evaluation.checks,
      previewTarget,
    });
  }

  return {
    source,
    directory: stat.isDirectory(),
    size: stat.size,
    dateInfo,
    rules: results,
  };
}

// Overwrite is a separate transaction: an existing target stays untouched
// until a new copy is complete, verified and accompanied by a source proof.
// The previous target remains in a private sibling directory until installation
// and (for a move) source cleanup have succeeded.
async function executeOverwrite(item, validateSource, restoreDates, progress, verifyCopy, trash) {
  const target = item.target;
  const old = await optionalStat(fs, target);
  if (!old) return execute(item, validateSource, restoreDates, progress, verifyCopy, trash, true);
  if (old.isSymbolicLink() || (!old.isFile() && !old.isDirectory())) throw new Error('不支持覆盖特殊文件或符号链接');
  const sourceStat = await fs.lstat(item.source);
  const root = path.join(path.dirname(target), '.shinian-overwrite-' + randomUUID());
  const staged = path.join(root, 'incoming');
  const previousDir = path.join(root, 'previous');
  const previous = path.join(previousDir, path.basename(target));
  let stagedStat = null, installedStat = null, verifiedFingerprint = null, previousStat = null;
  let installed = false, sourceCleanupStarted = false, sourceIntact = true;
  await fs.mkdir(root, { mode: 0o700 });
  try {
    item.target = staged; // existing restore/fingerprint callbacks resolve the current item target
    if (sourceStat.isDirectory()) await fs.mkdir(staged);
    else await fs.reserve(staged);
    const copyResult = await copy(item.source, staged, { progress });
    if (restoreDates) await restoreDates();
    verifiedFingerprint = await fs.fingerprint(staged);
    if (copyResult?.fingerprint !== verifiedFingerprint) throw changedError(staged);
    if (validateSource) await validateSource();
    if (sourceStat.isFile() || old.isFile()) {
      // Verify hard links are supported before changing the old target.
      const probeSource = path.join(root, 'probe-source');
      const probe = path.join(root, 'link-probe');
      await fs.reserve(probeSource);
      await fs.link(probeSource, probe);
      await fs.unlink(probe);
      await fs.unlink(probeSource);
    }
    await fs.mkdir(previousDir, { mode: 0o700 });
    // Persist recovery mapping before touching the previous target. A crash
    // between rename/install leaves both copies and this private manifest.
    await fs.writeFile(path.join(root, 'RECOVERY.json'), JSON.stringify({
      operation: 'overwrite', source: item.source, target, staged, previous,
    }, null, 2), { flag: 'wx', mode: 0o600 });
    stagedStat = await fs.lstat(staged);
    if (!sameRevision(old, await optionalStat(fs, target))) throw changedError(target);

    // This rename is into a new private directory, never another user's file.
    try { await fs.rename(target, previous); }
    catch (error) {
      const saved = await optionalStat(fs, previous).catch(() => null);
      if (!sameIdentity(old, saved)) throw error;
    }
    previousStat = await fs.lstat(previous);
    if (!sameIdentity(old, previousStat) || old.size !== previousStat.size || old.mtimeMs !== previousStat.mtimeMs) throw changedError(previous);

    await installNoClobber(fs, staged, target, stagedStat, { keepFileLink: sourceStat.isFile() });
    installed = true;
    installedStat = await fs.lstat(target);
    item.target = target;
    const targetProof = verifyCopy ? await verifyCopy() : await fs.fingerprint(target);
    if (targetProof !== verifiedFingerprint) throw changedError(target);
    item.undoFingerprint = targetProof;
    if (validateSource) await validateSource();
    if (item.action === 'move') {
      sourceCleanupStarted = true;
      try { await fs.rm(item.source, { recursive: true }); }
      catch (error) {
        const actual = await optionalStat(fs, item.source).catch(() => sourceStat);
        if (!sourceStat.isDirectory() && ['FILE_TIMEOUT', 'ENOENT'].includes(error.code) && !actual) {
          item.cleanupWarning = '源文件删除响应异常，复核后已确认源文件移除、归档副本完整';
        } else {
          sourceIntact = !!actual && sameIdentity(actual, sourceStat)
            && await fs.fingerprint(item.source).catch(() => null) === verifiedFingerprint;
          if (!sourceIntact) {
            error.retainedTarget = target;
            error.code = 'SOURCE_CLEANUP_FAILED';
            error.message += '；源项目清理未完成，新归档及原目标备份已保留：' + root;
          }
          throw error;
        }
      }
    }
  } catch (error) {
    item.target = target;
    // Never delete the only verified copy or a concurrently edited target.
    const canRestore = !sourceCleanupStarted || sourceIntact;
    let rollbackOk = canRestore;
    if (canRestore && installed) {
      try {
        const actual = await optionalStat(fs, target);
        if (!sameIdentity(installedStat, actual) || await fs.fingerprint(target) !== verifiedFingerprint) throw changedError(target);
        await removeIfOwned(fs, target, installedStat);
      } catch (failure) {
        rollbackOk = false;
        error.message += '；新档未清理，保留：' + target + ' · ' + failure.message;
      }
    }
    if (canRestore && previousStat) {
      try {
        if (await optionalStat(fs, target)) throw existsError(target);
        // For files the successful hard-link probe guarantees no-clobber
        // install. Directory restore never overwrites a non-empty directory.
        await installNoClobber(fs, previous, target, previousStat);
      } catch (failure) {
        rollbackOk = false;
        error.message += '；原目标已保留于：' + previous + ' · ' + failure.message;
      }
    } else if (await optionalStat(fs, previous).catch(() => null)) {
      // Old-target rename succeeded but its response/stat could not be
      // confirmed. Do not delete the private directory automatically.
      rollbackOk = false;
    }
    if (rollbackOk) {
      try { await fs.rm(root, { recursive: true, force: true }); }
      catch (cleanup) {
        rollbackOk = false;
        error.message += '；暂存清理失败：' + cleanup.message;
      }
    }
    if (!rollbackOk) {
      error.retainedTarget ||= root;
      error.code = 'SOURCE_CLEANUP_FAILED';
      error.message += '；恢复目录已保留，请检查后再重试：' + root;
    }
    delete item.undoFingerprint;
    throw error;
  }

  item.target = target;
  item.overwroteTarget = true;
  // Only retire the original target after the new one and source state are
  // proven. A recycle failure preserves the backup and records its path.
  try {
    if (trash) await trash(previous);
    else await fs.rm(previous, { recursive: true, force: true });
    await fs.rm(root, { recursive: true, force: true });
  } catch (error) {
    item.replacementWarnings = [...(item.replacementWarnings || []), { file: previous, reason: '原目标已暂存，回收或清理失败：' + error.message }];
  }
  return item;
}

async function execute(item, validateSource = null, restoreDates = null, progress = () => {}, verifyCopy = null, trash = null, skipOverwrite = false) {
  if (item.skipped) return item;
  const stat = await fs.lstat(item.source);
  if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) throw new Error('暂不整理符号链接或特殊文件');
  if (!item.target) throw new Error('缺少目标路径');
  if (samePath(item.target, item.source)) return { ...item, skipped: '已位于目标目录' };
  if (inside(item.target, item.source) || (stat.isDirectory() && inside(item.source, item.target))) {
    throw new Error('源项目与目标路径互相包含，已阻止整理');
  }
  if (item.conflictPolicy === 'overwrite' && !skipOverwrite) {
    return executeOverwrite(item, validateSource, restoreDates, progress, verifyCopy, trash);
  }
  await fs.mkdir(path.dirname(item.target), { recursive: true });
  // Reserve the name atomically: never merge or overwrite an existing item.
  if (stat.isDirectory()) await fs.mkdir(item.target);
  else await fs.reserve(item.target);
  const reservation = await fs.lstat(item.target);
  let moved = false;
  try {
    // Same-volume file moves are an atomic rename: no data is rewritten and timestamps survive.
    // The source is re-verified first; folders and cross-volume moves keep the verified-copy path.
    if (item.action === 'move' && item.allowFastMove !== false && !stat.isDirectory() && await sameVolume(item.source, item.target)) {
      if (validateSource) await validateSource();
      if (!sameRevision(reservation, await fs.lstat(item.target))) throw changedError(item.target);
      try {
        await fs.rename(item.source, item.target);
        moved = true;
      } catch (error) {
        // A timed-out worker can have completed the atomic rename before its
        // response was lost. Never delete the sole file because the RPC failed.
        let sourceAfter, targetAfter;
        try {
          [sourceAfter, targetAfter] = await Promise.all([optionalStat(fs, item.source), optionalStat(fs, item.target)]);
        } catch {
          error.retainedTarget = item.target;
          throw error;
        }
        if (!sourceAfter && sameIdentity(stat, targetAfter)) {
          moved = true;
          item.cleanupWarning = '重命名响应异常，复核后已确认原文件完整移动';
        } else if (!sameIdentity(stat, sourceAfter) || !sameRevision(reservation, targetAfter)) {
          error.retainedTarget = item.target;
          throw error;
        } else if (!FAST_MOVE_FALLBACK.has(error.code)) throw error;
      }
    }
    if (!moved) {
      const copied = await copy(item.source, item.target, { progress });
      if (restoreDates) await restoreDates();
      item.undoFingerprint = verifyCopy ? await verifyCopy() : await fs.fingerprint(item.target);
      if (copied?.fingerprint !== item.undoFingerprint) {
        throw Object.assign(new Error('归档副本与实际复制的内容不一致，已保留来源'), { code: 'FILE_CHANGED', path: item.target });
      }
      if (validateSource) await validateSource();
    }
  } catch (error) {
    if (!error.retainedTarget) {
      try {
        // The cleanup owns only the reserved inode; if the source disappeared
        // or another process replaced the name, preserve every remaining copy.
        if (!(await optionalStat(fs, item.source))) throw changedError(item.source);
        await removeIfOwned(fs, item.target, reservation);
      } catch (cleanupError) {
        error.retainedTarget = item.target;
        error.message += `；未完成副本清理失败，已保留：${item.target} · ${cleanupError.message}`;
      }
    }
    if (error.retainedTarget) error.code = 'SOURCE_CLEANUP_FAILED';
    throw error;
  }
  if (moved) {
    // The file is already at its destination, so a failed fingerprint must never remove it.
    try {
      item.undoFingerprint = verifyCopy ? await verifyCopy() : await fs.fingerprint(item.target);
    } catch (error) {
      delete item.undoFingerprint;
      item.undoUnavailable = error.message;
    }
    item.fastMove = true;
    return item;
  }
  if (item.action === 'move') {
    try {
      await fs.rm(item.source, { recursive: true });
    } catch (error) {
      if (!stat.isDirectory() && ['FILE_TIMEOUT', 'ENOENT'].includes(error.code)) {
        try {
          await fs.lstat(item.source);
        } catch (checkError) {
          if (checkError.code === 'ENOENT') {
            return { ...item, cleanupWarning: '源文件删除响应异常，复核后已确认源文件移除、归档副本完整' };
          }
        }
      }
      if (!stat.isDirectory() && SOURCE_LOCK_ERRORS.has(error.code)) {
        let rolledBack = false;
        try {
          const sourceFingerprint = await fs.fingerprint(item.source);
          const targetFingerprint = await fs.fingerprint(item.target);
          if (sourceFingerprint === item.undoFingerprint && targetFingerprint === item.undoFingerprint) {
            await fs.rm(item.target, { force: true });
            rolledBack = true;
          }
        } catch {
          // Keep the copy when neither its contents nor rollback can be confirmed.
        }
        if (rolledBack) throw error;
      }
      error.retainedTarget = item.target;
      error.code = 'SOURCE_CLEANUP_FAILED';
      error.message = `源项目清理未完成，归档副本已保留，请检查后手动处理：${item.target} · ${error.message}`;
      throw error;
    }
  }
  return item;
}

module.exports = { plan, execute, diagnose, inside, validateKeywords, availableTarget, rootSources, archiveRootsForConfig };
