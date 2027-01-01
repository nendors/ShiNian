const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const {HistoryArchive}=require('./history-archive');
const {lstatExact,handleStatExact}=require('./exact-stat'),{sameRevision,sameIdentity}=require('./safe-install'),{proofOf}=require('./recovery-format');
const historyDigest=text=>createHash('sha256').update(text).digest('hex');
async function settingsParents(file){
  const parent=path.dirname(file),root=path.parse(parent).root,entries=[];let current=root;
  for(const part of ['',...path.relative(root,parent).split(path.sep).filter(Boolean)]){if(part)current=path.join(current,part);const st=await lstatExact(current);if(!st.isDirectory()||st.isSymbolicLink()||!st.ino)throw Object.assign(Error('设置目录经过链接或非普通目录'),{code:'CONFIG_UNSAFE_PATH'});entries.push({file:current,proof:proofOf(st)});}
  return entries;
}
async function recheckSettingsParents(entries){for(const e of entries)if(!sameIdentity(e.proof,await lstatExact(e.file)))throw Error('设置目录身份已变化，禁止写入');}

const {normalizeRoots}=require('./sync-protection');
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
  pausedWatchRoots: [],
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
    this.pendingPolicyWrites=0;
    this.historyArchive=new HistoryArchive(configFile+'.history.sqlite');this.historyArchiveService=null;this.archiveEnabled=false;this.lastArchiveDigest=null;this.lastArchiveId=null;this.diskProof=null;this.diskDigest=null;
    this.destinationAncestors = new Set();
    this.destinationSubtrees = new Set();
    this.archivedDirectories = new Set();
  }

  async load({ startupAvailable = false, startupEnabled = false, appVersion = null } = {}) {
    let configWarning = '';
    let upgradePending = false;
    this.recoveryBlocked = false;this.archiveEnabled=Boolean(appVersion);this.lastArchiveDigest=null;this.lastArchiveId=null;this.diskProof=null;this.diskDigest=null;
    try {
      const parents=await settingsParents(this.configFile),originalStat=await lstatExact(this.configFile);if(!originalStat.isFile()||originalStat.isSymbolicLink())throw Object.assign(Error('设置路径不是安全普通文件'),{code:'CONFIG_UNSAFE_PATH'});
      const originalBytes = await fs.readFile(this.configFile);if(!sameRevision(originalStat,await lstatExact(this.configFile)))throw Object.assign(Error('读取设置期间文件变化'),{code:'CONFIG_UNSAFE_PATH'});await recheckSettingsParents(parents);this.diskProof=proofOf(originalStat);this.diskDigest=historyDigest(originalBytes);
      const parsed = JSON.parse(originalBytes.toString('utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
        || ['history', 'rules', 'watches', 'keywords'].some(key => Object.hasOwn(parsed, key) && !Array.isArray(parsed[key]) && !(key === 'keywords' && typeof parsed[key] === 'string'))
        || ['history', 'rules'].some(key => Array.isArray(parsed[key]) && parsed[key].some(item => !item || typeof item !== 'object' || Array.isArray(item)))) {
        throw new Error('配置结构无效');
      }
      this.config = { ...DEFAULTS, ...parsed };
      if(this.archiveEnabled){
        try{this.lastArchiveId=parsed.historyArchiveId??null;if(parsed.historyArchiveVersion===1&&!this.historyArchive.paths())throw Error('已登记的独立历史备份文件缺失');const token=await this.historyArchiveCall('observeText',[JSON.stringify(parsed.history||[]),this.lastArchiveId]);this.lastArchiveDigest=token.digest;this.lastArchiveId=token.archiveId;this.config.historyArchiveVersion=1;this.config.historyArchiveId=token.archiveId;}
        catch(error){this.recoveryBlocked=true;this.config.paused=true;configWarning='独立历史备份核验失败，已保留原配置并暂停整理：'+error.message;}
      }
      if (appVersion && parsed.savedAppVersion !== appVersion && !this.recoveryBlocked) {
        // Keep exact pre-upgrade bytes and never replace an existing backup.
        const backup = this.configFile + '.pre-upgrade-' + randomUUID();
        try {
          const handle = await fs.open(backup, 'wx', 0o600);
          try { await handle.writeFile(originalBytes); await handle.sync(); }
          finally { await handle.close(); }
          const verified = await fs.readFile(backup);
          if (!verified.equals(originalBytes)) throw new Error('升级备份内容校验失败');
          this.config.savedAppVersion = appVersion;
          upgradePending = true;
          this.config.upgradeBackup = path.basename(backup);
          configWarning = '升级前完整备份已保存：' + path.basename(backup);
        } catch {
          // Continue read-only, keeping all existing records and the original file.
          this.recoveryBlocked = true;
          this.config.paused = true;
          configWarning = '升级备份失败，已暂停整理并保留原配置与历史；请检查数据目录。';
        }
      } else if (appVersion&&!this.recoveryBlocked) this.config.savedAppVersion = appVersion;
    } catch (error) {
      if(error.code==='CONFIG_UNSAFE_PATH'){this.recoveryBlocked=true;configWarning='设置路径不安全或读取期间变化，未覆盖原配置。';}
      else if (error.code !== 'ENOENT') {
        // Never overwrite an older recovery copy.
        let backup = this.configFile + '.backup';
        try { await fs.copyFile(this.configFile, backup, fs.constants.COPYFILE_EXCL); }
        catch (backupError) {
          backup = this.configFile + '.backup-' + randomUUID();
          try { await fs.copyFile(this.configFile, backup, fs.constants.COPYFILE_EXCL); }
          catch { backup = ''; }
        }
        this.recoveryBlocked = Boolean(appVersion) || !backup;
        configWarning = backup
          ? '配置文件读取失败，已备份为 ' + path.basename(backup) + (appVersion ? '，已暂停整理，禁止覆盖原配置' : ' 并恢复默认设置')
          : '配置文件读取失败，无法创建备份；原配置仍保留';
      }
      this.config = structuredClone(DEFAULTS);
      if (error.code === 'ENOENT' && appVersion) {
        const prefix = path.basename(this.configFile);
        const candidates = await fs.readdir(path.dirname(this.configFile)).catch(() => []);
        if (candidates.some(n => n === prefix+'.tmp' || n.startsWith(prefix+'.tmp-') || n.startsWith(prefix+'.history.sqlite') || n.startsWith(prefix+'.backup') || n.startsWith(prefix+'.pre-upgrade-'))) {
          this.recoveryBlocked = true;
          configWarning = '原配置缺失但发现历史备份，已暂停整理，未写入空白配置；请从数据目录核对旧文件。';
        } else this.config.savedAppVersion = appVersion;
      }
    }

    const config = this.config;
    try { config.syncProtectedRoots=normalizeRoots(config.syncProtectedRoots); } catch { this.recoveryBlocked=true; config.paused=true; configWarning='同步保护目录配置无效，已暂停整理；请保留原设置并修复。'; }
    config.rules = migrateSources(config.rules, config.watches).map(rule => ({
      ...rule,
      keywords: validateKeywords(rule.keywords ?? config.keywords),
    }));
    config.watches = watchedFolders(config.rules);
    try{config.pausedWatchRoots=require('./watch-pause').normalizePaused(config.pausedWatchRoots);}catch{this.recoveryBlocked=true;config.paused=true;configWarning='暂停来源配置无效，已保留旧配置并暂停自动整理。';}
    config.watchExclusions = normalizeWatchExclusions(config.rules, config.watchExclusions, false);

    for (const item of config.history) item.id ||= randomUUID();
    reconcilePending(config.history);
    retryPolicy.initialize(config.history);
    config.datePolicy = dateOptions(config.datePolicy);

    delete config.conversion;
    if (this.recoveryBlocked) config.paused = true;
    config.tagsAvailable = process.platform === 'darwin';
    config.shortcutAvailable=process.platform==='win32';
    config.startupAvailable = startupAvailable;
    config.startup = startupEnabled;
    if (configWarning) config.configWarning = configWarning;
    else delete config.configWarning;

    this.rebuildOutputExclusions();
    if (upgradePending && !this.recoveryBlocked) {
      try { await this.save(); }
      catch {
        this.recoveryBlocked = true;
        config.paused = true;
        config.configWarning = '升级保存失败；原始备份保留，已暂停整理。';
      }
    }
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
    const roots = [this.config.destination, ...this.config.rules.flatMap(rule => [!['trash','ignore','continue','rename'].includes(rule.action)?rule.destination:null,...(rule.enabled&&rule.workflowVersion===1&&Array.isArray(rule.workflow)?rule.workflow.filter(s=>s&&['move','copy','zip','unzip','shortcut','macAlias','linuxLink','mediaLibrary'].includes(s.type)&&typeof s.directory==='string'&&path.isAbsolute(s.directory)).map(s=>s.directory):[])])].filter(Boolean);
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

  historyArchiveCall(method,args=[]) {
    if(!this.historyArchiveService)this.historyArchiveService=new (require('./process-service').ProcessService)('history-archive',{file:this.historyArchive.file},()=>{},{idleMs:60000});
    if(method==='page')args=[args[0],args[1],this.lastArchiveId,args[2]];
    else if(['status','exportData'].includes(method))args=[...args,this.lastArchiveId];
    return this.historyArchiveService.call(method,args,{timeout:120000});
  }
  // Explicit migration rehearsal only, not an automatic write or read source.
  // Serial with settings saves; compare exact persisted bytes, never the
  // mutable in-memory history. Existing settings and backup stay authoritative.
  reconcileHistoryShadow(){
    const operation=this.saveQueue.catch(()=>{}).then(async()=>{
      if(this.recoveryBlocked||!this.archiveEnabled||!this.lastArchiveId||!this.lastArchiveDigest||!this.diskProof||!this.diskDigest)throw Error('设置或已确认历史不可核验，禁止影子迁移');
      const parents=await settingsParents(this.configFile),before=await lstatExact(this.configFile);
      if(!before.isFile()||before.isSymbolicLink()||!sameIdentity(this.diskProof,before))throw Error('设置身份变化，禁止影子迁移');
      const bytes=await fs.readFile(this.configFile);
      if(historyDigest(bytes)!==this.diskDigest||!sameRevision(before,await lstatExact(this.configFile)))throw Error('设置内容变化，禁止影子迁移');
      await recheckSettingsParents(parents);
      const parsed=JSON.parse(bytes.toString('utf8')),text=JSON.stringify(parsed.history||[]);
      if(parsed.historyArchiveId!==this.lastArchiveId||parsed.historyArchiveVersion!==1||historyDigest(text)!==this.lastArchiveDigest)throw Error('持久设置与已确认备份不一致，不创建影子索引');
      const result=await this.historyArchiveCall('reconcileShadow',[text,this.lastArchiveId,this.lastArchiveDigest]);
      if(!sameRevision(before,await lstatExact(this.configFile)))throw Error('对账期间原设置变化，影子结果不可作为当前状态');
      await recheckSettingsParents(parents);
      return result;
    });
    this.saveQueue=operation;
    return operation;
  }
  closeArchive(){return this.historyArchiveService?.close();}
  save() {
    if (this.recoveryBlocked) return Promise.reject(new Error('配置文件无法备份，原配置未覆盖'));
    if (this.config.paused) this.onPaused();
    this.rebuildOutputExclusions();
    if(this.archiveEnabled)this.config.historyArchiveVersion=1;
    let data = JSON.stringify(this.config, null, 2);const capturedArchiveId=this.config.historyArchiveId,historyText=this.archiveEnabled?JSON.stringify(this.config.history):null,digest=this.archiveEnabled?historyDigest(historyText):null;
    this.saveQueue = this.saveQueue.catch(() => {}).then(async () => {
      const parents=await settingsParents(this.configFile);let token=null;
      if(this.archiveEnabled){const exists=this.historyArchive.paths();if(this.lastArchiveDigest!==null&&!exists)throw Error('独立历史备份文件缺失，当前设置保留不覆盖');if(digest!==this.lastArchiveDigest||!exists)token=await this.historyArchiveCall('prepareText',[historyText,this.lastArchiveId,this.lastArchiveDigest]);else await this.historyArchiveCall('assertAnchor',[this.lastArchiveId,this.lastArchiveDigest]);const archiveId=token?.archiveId||this.lastArchiveId;if(!archiveId)throw Error('独立历史备份身份未确认');if(capturedArchiveId!==archiveId){const captured=JSON.parse(data);captured.historyArchiveId=archiveId;data=JSON.stringify(captured,null,2);}}
      await recheckSettingsParents(parents);
      const tmp=this.configFile+'.tmp-'+randomUUID(),bytes=Buffer.from(data),handle=await fs.open(tmp,'wx+',0o600);let temporaryProof;
      try{
        const created=await handleStatExact(handle);await recheckSettingsParents(parents);
        if(!created.isFile()||!sameIdentity(created,await lstatExact(tmp)))throw Error('新设置临时文件身份变化，未写入');
        await handle.writeFile(bytes);await handle.sync();
        const written=await handleStatExact(handle),actual=Buffer.alloc(bytes.length);let got=0;
        while(got<actual.length){const {bytesRead}=await handle.read(actual,got,actual.length-got,got);if(!bytesRead)break;got+=bytesRead;}
        if(got!==bytes.length||!actual.equals(bytes)||!sameRevision(written,await handleStatExact(handle))||!sameRevision(written,await lstatExact(tmp)))throw Error('新设置写入校验失败，旧设置保留');
        temporaryProof=proofOf(written);
      }finally{await handle.close();}
      await recheckSettingsParents(parents);
      if(!sameRevision(temporaryProof,await lstatExact(tmp)))throw Error('临时设置已变化，禁止发布');
      try{const prior=await lstatExact(this.configFile);if(!prior.isFile()||prior.isSymbolicLink()||!this.diskProof||!sameIdentity(this.diskProof,prior))throw Error('设置文件已被外部修改，禁止替换；新设置单独保留');if(!sameRevision(this.diskProof,prior)){const bytes=await fs.readFile(this.configFile);if(historyDigest(bytes)!==this.diskDigest||!sameRevision(prior,await lstatExact(this.configFile)))throw Error('设置文件已被外部修改，禁止替换；新设置单独保留');}}catch(error){if(error.code!=='ENOENT')throw error;if(this.diskProof)throw Error('原设置文件意外缺失，禁止覆盖；新设置单独保留');}
      await recheckSettingsParents(parents);if(!sameRevision(temporaryProof,await lstatExact(tmp)))throw Error('临时设置竞争，禁止发布');
      await fs.rename(tmp, this.configFile);this.diskProof=proofOf(await lstatExact(this.configFile));this.diskDigest=historyDigest(data);
      if(process.platform!=='win32'){
        const directory=await fs.open(path.dirname(this.configFile),'r');
        try{await directory.sync();}catch(error){if(!['EINVAL','ENOTSUP','EOPNOTSUPP'].includes(error.code))throw error;}finally{await directory.close();}
      }
      if(token){await this.historyArchiveCall('commit',[token]);this.lastArchiveDigest=token.digest;this.lastArchiveId=token.archiveId;}if(this.archiveEnabled)this.config.historyArchiveId=this.lastArchiveId;
    });
    return this.saveQueue;
  }
}

module.exports = { ConfigStore, DEFAULTS };
