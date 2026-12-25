const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { validateKeywords } = require('./organizer');
const { migrateSources, watchedFolders, validateRuleRegex } = require('./rule-sources');
const { reconcilePending } = require('./replace-duplicates');
const { options: dateOptions } = require('./dates');
const retryPolicy = require('./retry-policy');
const { pathKey } = require('../shared/path-key');

const DEFAULTS = {
  theme: 'system',
  schedule: { mode: 'realtime', minutes: 30, time: '09:00' },
  lastScheduleRun: 0,
  destination: '',
  keywords: [],
  paused: true,
  watchArchive: true,
  watches: [],
  rules: [{
    id: 'default',
    name: '按文件日期归档',
    enabled: true,
    kind: 'any',
    contains: '',
    extension: '',
    age: 0,
    action: 'move',
    grouping: 'year',
    destination: '',
  }],
  history: [],
};

function normalizeWatchExclusions(rules, rawExclusions, pruneOrphans = false) {
  if (!rawExclusions || typeof rawExclusions !== 'object') return {};
  const canonicalSources = new Map();
  for (const rule of rules || []) {
    for (const folder of rule.sources || []) {
      const key = pathKey(folder);
      if (!canonicalSources.has(key)) canonicalSources.set(key, folder);
    }
  }
  const normalized = {};
  for (const [folder, rule] of Object.entries(rawExclusions)) {
    if (!rule || (!rule.names?.length && !rule.patterns?.length)) continue;
    const key = pathKey(folder);
    if (pruneOrphans && !canonicalSources.has(key)) continue;
    const targetFolder = canonicalSources.get(key) || folder;
    normalized[targetFolder] = rule;
  }
  return normalized;
}

class ConfigStore {
  constructor(configFile, { onPaused = () => {} } = {}) {
    this.configFile = configFile;
    this.onPaused = onPaused;
    this.config = structuredClone(DEFAULTS);
    this.saveQueue = Promise.resolve();
    this.recoveryBlocked = false;
    this.destinationAncestors = new Set();
    this.destinationSubtrees = new Set();
    this.archivedDirectories = new Set();
  }

  async load({ startupAvailable = false, startupEnabled = false } = {}) {
    let configWarning = '';
    this.recoveryBlocked = false;
    try {
      const parsed = JSON.parse(await fs.readFile(this.configFile, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
        || ['history', 'rules', 'watches', 'keywords'].some(key => Object.hasOwn(parsed, key) && !Array.isArray(parsed[key]) && !(key === 'keywords' && typeof parsed[key] === 'string'))
        || ['history', 'rules'].some(key => Array.isArray(parsed[key]) && parsed[key].some(item => !item || typeof item !== 'object' || Array.isArray(item)))) {
        throw new Error('配置结构无效');
      }
      this.config = { ...DEFAULTS, ...parsed };
    } catch (error) {
      if (error.code !== 'ENOENT') {
        // Never overwrite an older recovery copy.
        let backup = this.configFile + '.backup';
        try { await fs.copyFile(this.configFile, backup, fs.constants.COPYFILE_EXCL); }
        catch (backupError) {
          backup = this.configFile + '.backup-' + randomUUID();
          try { await fs.copyFile(this.configFile, backup, fs.constants.COPYFILE_EXCL); }
          catch { backup = ''; }
        }
        this.recoveryBlocked = !backup;
        configWarning = backup
          ? '配置文件读取失败，已备份为 ' + path.basename(backup) + ' 并恢复默认设置'
          : '配置文件读取失败，无法创建备份；原配置仍保留';
      }
      this.config = structuredClone(DEFAULTS);
    }

    const config = this.config;
    config.rules = migrateSources(config.rules, config.watches).map(rule => ({
      ...rule,
      keywords: validateKeywords(rule.keywords ?? config.keywords),
    }));
    config.watches = watchedFolders(config.rules);
    config.watchExclusions = normalizeWatchExclusions(config.rules, config.watchExclusions, false);

    for (const item of config.history) item.id ||= randomUUID();
    reconcilePending(config.history);
    retryPolicy.initialize(config.history);
    config.datePolicy = dateOptions(config.datePolicy);

    delete config.conversion;
    config.tagsAvailable = process.platform === 'darwin';
    config.startupAvailable = startupAvailable;
    config.startup = startupEnabled;
    if (configWarning) config.configWarning = configWarning;
    else delete config.configWarning;

    this.rebuildOutputExclusions();
    return config;
  }

  rebuildOutputExclusions() {
    this.destinationAncestors = new Set();
    this.destinationSubtrees = new Set();
    this.archivedDirectories = new Set();
    const watchRoots = (this.config.watches || []).map(folder => path.resolve(folder));
    const watchKeys = new Set(watchRoots.map(pathKey));
    const isWatchOrAncestor = candidate => watchRoots.some(watchRoot => {
      const rel = path.relative(candidate, watchRoot);
      return !rel || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
    });
    const roots = [this.config.destination, ...this.config.rules.map(rule => rule.destination)].filter(Boolean);
    for (const folder of roots) {
      const resolved = path.resolve(folder);
      if (!isWatchOrAncestor(resolved)) this.destinationSubtrees.add(pathKey(resolved));
      let current = resolved;
      while (true) {
        this.destinationAncestors.add(pathKey(current));
        const parent = path.dirname(current);
        if (parent === current) break;
        current = parent;
      }
    }
    for (const record of this.config.history) {
      if (record.target && !record.error) {
        const dirKey = pathKey(path.dirname(record.target));
        if (!watchKeys.has(dirKey)) this.archivedDirectories.add(dirKey);
      }
    }
  }

  excluded(source) {
    if (this.destinationAncestors.has(pathKey(source))) return true;
    let current = path.resolve(source);
    while (true) {
      const key = pathKey(current);
      if (this.destinationSubtrees.has(key) || this.archivedDirectories.has(key)) return true;
      const parent = path.dirname(current);
      if (parent === current) return false;
      current = parent;
    }
  }

  applyRuleUpdate(data) {
    if (this.recoveryBlocked) throw new Error('配置文件无法备份，请先保留或修复原配置');
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('无效的规则设置');
    // Preserve the current configuration when an individual UI setting changes.
    // Legacy callers sending a complete snapshot still use the same validation.
    if (Object.hasOwn(data, 'rules') && !Array.isArray(data.rules)) throw new Error('无效的规则列表');
    if (Object.hasOwn(data, 'datePolicy') && (!data.datePolicy || typeof data.datePolicy !== 'object' || Array.isArray(data.datePolicy))) throw new Error('无效的日期策略');
    const nextKeywords = Object.hasOwn(data, 'keywords') ? validateKeywords(data.keywords) : this.config.keywords;
    const rules = Object.hasOwn(data, 'rules') || Object.hasOwn(data, 'keywords')
      ? migrateSources(data.rules ?? this.config.rules, []).map(rule => validateRuleRegex({
          ...rule, keywords: validateKeywords(rule.keywords ?? nextKeywords),
        }))
      : this.config.rules;
    if (Object.hasOwn(data, 'destination') && typeof data.destination !== 'string') throw new Error('无效的归档目录');
    const next = {
      ...this.config,
      datePolicy: Object.hasOwn(data, 'datePolicy') ? dateOptions({ ...this.config.datePolicy, ...data.datePolicy }) : this.config.datePolicy,
      destination: Object.hasOwn(data, 'destination') ? data.destination : this.config.destination,
      keywords: nextKeywords,
      paused: Object.hasOwn(data, 'paused') ? !!data.paused : this.config.paused,
      watches: watchedFolders(rules),
      watchExclusions: normalizeWatchExclusions(rules, this.config.watchExclusions, true),
      rules,
    };
    this.config = next;
    delete this.config.configWarning;
    this.rebuildOutputExclusions();
    return next;
  }

  save() {
    if (this.recoveryBlocked) return Promise.reject(new Error('配置文件无法备份，原配置未覆盖'));
    if (this.config.paused) this.onPaused();
    this.rebuildOutputExclusions();
    const data = JSON.stringify(this.config, null, 2);
    this.saveQueue = this.saveQueue.catch(() => {}).then(async () => {
      const tmp = this.configFile + '.tmp';
      await fs.writeFile(tmp, data);
      await fs.rename(tmp, this.configFile);
    });
    return this.saveQueue;
  }
}

module.exports = { ConfigStore, DEFAULTS };
