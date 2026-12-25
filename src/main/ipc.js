const { ipcMain, dialog, shell, nativeTheme } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { validateKeywords, diagnose } = require('./organizer');
const { findRuleSource, validateRuleRegex, migrateSources, watchedFolders } = require('./rule-sources');
const { validateSchedule } = require('./automation');
const { undo } = require('./undo');
const { undoTask } = require('./undo-task');
const { renameHistoryEntries, finalizeRenameRecovery } = require('./rename-history');
const filesystem = require('./filesystem');
const watchExclusions = require('./watch-exclusions');
const taskHistory = require('../shared/task-history');
const { deleteExhausted } = require('./retry-policy');
const { pathKey, samePath } = require('../shared/path-key');
const startup = require('./startup');

function registerIpc({
  app,
  configStore,
  fileTasks,
  contentRecognizer,
  sourceMonitor,
  archiveMonitor,
  stable,
  stableCandidates,
  archiveStable,
  archiveCandidates,
  processPaths,
  processPathsNow,
  scanPaths,
  reportProgress,
  broadcast,
  showMain,
  isQuitting,
  runtimeLog,
}) {
  let retryPendingTask = null;
  ipcMain.handle('state', () => configStore.config);
  ipcMain.handle('tasks', () => fileTasks.status());
  ipcMain.handle('recognition', () => contentRecognizer.status());
  ipcMain.handle('cancelPrefetch', () => {
    contentRecognizer.cancelPrefetch();
    return contentRecognizer.status();
  });

  ipcMain.handle('scriptPick', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: '归档后脚本', extensions: process.platform === 'win32' ? ['js', 'cjs', 'ps1'] : ['js', 'cjs', 'sh'] }],
    });
    return result.canceled ? null : result.filePaths[0];
  });

  ipcMain.handle('schedule', async (_, value) => {
    const config = configStore.config;
    config.schedule = validateSchedule(value);
    config.lastScheduleRun = Date.now();
    config.lastScheduleError = '';
    await configStore.save();
    broadcast();
    return config;
  });

  ipcMain.handle('preferences', async (_, data) => {
    const config = configStore.config;
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('无效的应用设置');
    if (Object.hasOwn(data, 'theme') && !['system', 'light', 'dark'].includes(data.theme)) throw new Error('无效的外观设置');
    const numericFields = {
      stableSeconds: [1, 300, '文件稳定等待需为 1–300 秒'],
      watchPollSeconds: [1, 60, '监控轮询间隔需为 1–60 秒'],
      retryMaxAttempts: [1, 20, '自动重试上限需为 1–20 次'],
      historyLimit: [50, 2000, '历史保留上限需为 50–2000 条'],
    };
    const numeric = {};
    for (const [key, [min, max, message]] of Object.entries(numericFields)) {
      if (!Object.hasOwn(data, key)) continue;
      const n = Number(data[key]);
      if (!Number.isInteger(n) || n < min || n > max) throw new Error(message);
      numeric[key] = n;
    }
    // Validate everything before modifying state or invoking OS startup changes.
    if (typeof data.startup === 'boolean' && data.startup !== config.startup) {
      if (!config.startupAvailable) throw new Error('请在 Windows 打包版中设置开机启动');
      try {
        config.startup = startup.set(app, !!data.startup);
      } catch (error) {
        config.startup = startup.read(app).enabled;
        broadcast();
        throw error;
      }
    }
    if (typeof data.autoRetry === 'boolean') config.autoRetry = data.autoRetry;
    if (typeof data.watchArchive === 'boolean') {
      const changed = config.watchArchive !== data.watchArchive;
      config.watchArchive = data.watchArchive;
      if (changed) {
        archiveStable?.clear();
        archiveCandidates?.clear();
        archiveMonitor?.invalidate();
      }
    }
    if (typeof data.prefetchContent === 'boolean') {
      config.prefetchContent = data.prefetchContent;
      if (!data.prefetchContent) contentRecognizer.cancelPrefetch();
    }
    if (typeof data.developerMode === 'boolean') config.developerMode = data.developerMode;
    Object.assign(config, numeric);
    if (numeric.historyLimit !== undefined && config.history.length > numeric.historyLimit) {
      config.history = config.history.slice(0, numeric.historyLimit);
    }
    if (Object.hasOwn(data, 'theme')) {
      config.theme = data.theme;
      nativeTheme.themeSource = data.theme;
    }
    await configStore.save();
    broadcast();
    return config;
  });

  ipcMain.handle('choose', async () => {
    const result = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] });
    return result.canceled ? null : result.filePaths[0];
  });

  ipcMain.handle('validateKeywords', (_, value) => validateKeywords(value));

  ipcMain.handle('save', async (_, data) => {
    const config = configStore.applyRuleUpdate(data);
    stable.clear();
    stableCandidates.clear();
    sourceMonitor.invalidate();
    archiveStable?.clear();
    archiveCandidates?.clear();
    archiveMonitor?.invalidate();
    await configStore.save();
    broadcast();
    return config;
  });

  ipcMain.handle('previewExclusions', (_, folder, value) => {
    const canonical = findRuleSource(configStore.config.rules, folder);
    if (!canonical) throw new Error('该目录不在监控列表中');
    return filesystem.previewExclusions(canonical, value);
  });

  ipcMain.handle('saveExclusions', async (_, folder, value) => {
    const config = configStore.config;
    const canonical = findRuleSource(config.rules, folder);
    if (!canonical) throw new Error('该目录不在监控列表中');
    const rule = watchExclusions.normalize(value);
    const nextExclusions = { ...config.watchExclusions };
    if (rule.names.length || rule.patterns.length) nextExclusions[canonical] = rule;
    else delete nextExclusions[canonical];
    config.watchExclusions = nextExclusions;
    stable.clear();
    stableCandidates.clear();
    sourceMonitor.invalidate();
    archiveStable?.clear();
    archiveCandidates?.clear();
    archiveMonitor?.invalidate();
    await configStore.save();
    broadcast();
    return config;
  });

  ipcMain.handle('process', (_, paths, preview, rules) => {
    if (!Array.isArray(paths) || !paths.every(item => typeof item === 'string' && item)) throw new Error('无效的文件列表');
    return processPaths(paths, preview, rules === 'fallback' || rules === 'archive' ? rules : Boolean(rules));
  });

  ipcMain.handle('cancelTask', (_, id) => fileTasks.cancel(String(id)));

  ipcMain.handle('undoTask', (_, taskId) => {
    if (isQuitting()) throw new Error('应用正在退出，未接收新任务');
    return fileTasks.run(async () => {
      const config = configStore.config;
      reportProgress('正在逐项核验并撤销整个任务…', { phase: 'undo', source: '', processed: null, total: null });
      const result = await undoTask(config.history, String(taskId), item => undo(item));
      if (result.undone) {
        config.paused = true;
        await configStore.save();
        broadcast();
      }
      return result;
    }, '撤销整个任务');
  });

  ipcMain.handle('undo', (_, id) => {
    if (isQuitting()) throw new Error('应用正在退出，未接收新任务');
    return fileTasks.run(async () => {
      const config = configStore.config;
      const index = config.history.findIndex(h => h.id === id);
      if (index < 0) throw new Error('记录已失效');
      reportProgress('正在核验并撤销整理…', { phase: 'undo', source: config.history[index].target, processed: null, total: null });
      config.history[index] = await undo(config.history[index]);
      config.paused = true;
      await configStore.save();
      broadcast();
      return config.history[index];
    }, '撤销整理');
  });

  ipcMain.handle('keepDuplicate', (_, id) => {
    const item = configStore.config.history.find(h => h.id === id && h.duplicates?.length && !h.resolvedAt);
    if (!item) throw new Error('重复记录已处理或已失效');
    return processPaths([item.source], false, item.rules ?? true);
  });

  ipcMain.handle('retryVerification', (_, id) => {
    const item = configStore.config.history.find(h => h.id === id && h.verificationPending && !h.resolvedAt);
    if (!item) throw new Error('待办已处理或记录已失效');
    return processPaths([item.source], false, item.rules ?? !item.verificationPending);
  });

  ipcMain.handle('deleteExhaustedRetry', (_, id) => {
    if (isQuitting()) throw new Error('应用正在退出，未接收新任务');
    return fileTasks.run(async () => {
      const config = configStore.config;
      const previous = config.history;
      config.history = deleteExhausted(previous, id);
      try {
        await configStore.save();
      } catch (error) {
        config.history = previous;
        throw error;
      }
      broadcast();
    }, '删除重试记录');
  });

  ipcMain.handle('retryPending', () => {
    if (isQuitting()) throw new Error('应用正在退出，未接收新任务');
    if (retryPendingTask) return retryPendingTask;
    retryPendingTask = fileTasks.run(async () => {
      // Re-read on execution: tasks ahead of this one may already resolve entries.
      const pending = taskHistory.pending(configStore.config.history, pathKey);
      if (!pending.length) return [];
      return processPathsNow(
        pending.map(item => item.source),
        false,
        new Map(pending.map(item => [item.source, item.rules])),
      );
    }, '重新处理待办', { scope: '全部未解决待办（相同来源只处理一次）' }).finally(() => {
      retryPendingTask = null;
    });
    return retryPendingTask;
  });

  ipcMain.handle('scan', (_, preview, ruleId = null) => scanPaths(preview, ruleId));
  ipcMain.handle('pickFile', async () => {
    const result = await dialog.showOpenDialog({ properties: ['openFile'] });
    return result.canceled ? null : result.filePaths[0];
  });
  ipcMain.handle('diagnose', (_, filePath, ruleId = null) => diagnose(
    filePath,
    configStore.config,
    file => contentRecognizer.text(file),
    ruleId,
  ));
  ipcMain.handle('exportRules', async () => {
    const result = await dialog.showSaveDialog({
      defaultPath: 'shinian-rules.json',
      filters: [{ name: '拾年规则配置', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) return null;
    await fs.writeFile(result.filePath, JSON.stringify({ version: 1, rules: configStore.config.rules }, null, 2), 'utf8');
    return result.filePath;
  });
  ipcMain.handle('importRules', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: '拾年规则配置', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const raw = JSON.parse(await fs.readFile(result.filePaths[0], 'utf8'));
    const list = Array.isArray(raw) ? raw : raw?.rules;
    if (!Array.isArray(list)) throw new Error('无效的规则文件格式');
    let strippedScripts = 0;
    const imported = migrateSources(list, []).map(rule => {
      if (rule.script) strippedScripts++;
      return validateRuleRegex({
        ...rule,
        id: randomUUID(),
        name: String(rule.name || '导入规则').slice(0, 80),
        script: '',
        keywords: validateKeywords(rule.keywords ?? []),
      });
    });
    const config = configStore.config;
    config.rules = [...config.rules, ...imported];
    config.watches = watchedFolders(config.rules);
    stable.clear();
    stableCandidates.clear();
    sourceMonitor.invalidate();
    archiveStable?.clear();
    archiveCandidates?.clear();
    archiveMonitor?.invalidate();
    await configStore.save();
    broadcast();
    return { count: imported.length, strippedScripts, state: config };
  });
  ipcMain.handle('show', showMain);
  ipcMain.handle('openUserData', () => shell.openPath(app.getPath('userData')));
  ipcMain.handle('openRuntimeLogs', () => shell.openPath(runtimeLog.directory));
  ipcMain.handle('open', (_, p) => shell.showItemInFolder(p));
  ipcMain.handle('renameHistoryTarget', (_, id, newName) => {
    if (isQuitting()) throw new Error('应用正在退出，未接收新任务');
    return fileTasks.run(async () => {
      const updated = await renameHistoryEntries(
        configStore.config.history,
        [{ id, newName }],
        undefined,
        { retainJournal: true },
      );
      if (updated.length) {
        await configStore.save();
        await finalizeRenameRecovery(updated);
        broadcast();
        return updated[0];
      }
      return null;
    }, '重命名归档文件');
  });
  ipcMain.handle('renameBatch', (_, entries) => {
    if (isQuitting()) throw new Error('应用正在退出，未接收新任务');
    if (!Array.isArray(entries)) throw new Error('无效的重命名列表');
    return fileTasks.run(async () => {
      const updated = await renameHistoryEntries(
        configStore.config.history,
        entries,
        undefined,
        { retainJournal: true },
      );
      if (updated.length) {
        await configStore.save();
        await finalizeRenameRecovery(updated);
        broadcast();
      }
      return updated;
    }, '批量重命名归档文件', { scope: `${entries.length} 项文件或文件夹` });
  });
}

module.exports = { registerIpc };
