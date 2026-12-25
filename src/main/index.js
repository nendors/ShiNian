const { app, BrowserWindow, dialog, shell, Menu, Tray, nativeImage, nativeTheme } = require('electron');
const path = require('node:path');

// Preserve the existing data location when the installer supplies a product name.
if (!process.env.SHI_NIAN_SMOKE_DIR) {
  app.setPath('userData', path.join(app.getPath('appData'), 'hazelforhinto'));
}

const { createRuntimeLog } = require('./runtime-log');
const runtimeLog = createRuntimeLog(app.getPath('userData'));
process.on('uncaughtExceptionMonitor', (error, origin) => runtimeLog.write('fatal', origin, error));

const { ConfigStore } = require('./config-store');
const { registerIpc } = require('./ipc');
const { shouldIgnoreWatchEntry, monitoredPaths, deferResult, recordResults, processPathsNow, filterMisplacedArchiveFiles } = require('./pipeline');
const { archiveRootsForConfig } = require('./organizer');
const { DuplicateIndex } = require('./duplicate-index-service');
const filesystem = require('./filesystem');
const { SourceMonitor } = require('./source-monitor');
const { DateNormalizer } = require('./dates-service');
const taskHistory = require('../shared/task-history');
const retryPolicy = require('./retry-policy');
const startup = require('./startup');
const { ContentRecognizer, needsContent } = require('./content');
const { due } = require('./automation');
const { FileTasks } = require('./file-tasks');
const { findOnlineOnly } = require('./cloud-files');
const { pathKey } = require('../shared/path-key');

const sourceMonitor = new SourceMonitor();
const archiveMonitor = new SourceMonitor();
const stable = new Map();
const stableCandidates = new Set();
const archiveStable = new Map();
const archiveCandidates = new Set();

let main, configStore, dateNormalizer, duplicateIndex, contentRecognizer;
let busy = false;
let tray, quitting = false, exitWait;
let checkingWatches = false;

const fileTasks = new FileTasks(status => {
  busy = status.busy;
  contentRecognizer?.setBusy(status.busy);
  if (main && !main.isDestroyed()) main.webContents.send('tasks', status);
});

function showMain() {
  if (main && !main.isDestroyed()) {
    if (main.isMinimized()) main.restore();
    main.show();
    main.focus();
  }
}

function updateTray() {
  if (quitting || !tray || tray.isDestroyed() || !configStore) return;
  const config = configStore.config;
  tray.setToolTip(`拾年 · 自动整理${config.paused ? '已暂停' : '运行中'}`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开工作台', click: showMain },
    { type: 'separator' },
    {
      label: config.paused ? '启用自动整理' : '暂停自动整理',
      click: async () => {
        config.paused = !config.paused;
        try {
          await configStore.save();
          broadcast();
        } catch (e) {
          dialog.showErrorBox('设置保存失败', e.message);
        }
      },
    },
    { type: 'separator' },
    { label: '退出拾年', click: () => app.quit() },
  ]));
}

function broadcast() {
  updateTray();
  if (!configStore) return;
  if (main && !main.isDestroyed()) main.webContents.send('state', configStore.config);
}

function windowFor(file, options) {
  const w = new BrowserWindow({
    icon: path.join(__dirname, '../../assets/icon.png'),
    ...options,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  let restarted = false;
  w.webContents.on('render-process-gone', (_, details) => {
    runtimeLog.write('error', 'renderer.exit', `${file}: ${details.reason}, exit code ${details.exitCode}`);
    if (quitting || restarted || details.reason === 'clean-exit' || w.isDestroyed()) return;
    restarted = true;
    runtimeLog.write('warn', 'renderer.reload', file);
    w.webContents.reload();
  });
  w.webContents.on('preload-error', (_, script, error) => runtimeLog.write('error', 'renderer.preload', `${file}: ${script}\n${error.stack || error.message}`));
  w.webContents.on('console-message', details => {
    if (details.level === 'error') runtimeLog.write('error', 'renderer.console', `${file}: ${details.message}`);
  });
  w.loadFile(path.join(__dirname, '../renderer-dist', file)).catch(error => runtimeLog.write('error', 'renderer.load', error));
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('will-navigate', e => e.preventDefault());
  return w;
}

function reportProgress(text, details = {}) {
  if (fileTasks.update({ message: text, ...details })) {
    if (main && !main.isDestroyed()) main.webContents.send('progress', text);
  }
}

filesystem.setProgress(reportProgress);

function runPipeline(paths, preview = false, rules = true, automaticRetry = false) {
  return processPathsNow({
    paths,
    preview,
    rules,
    automaticRetry,
    configStore,
    dateNormalizer,
    duplicateIndex,
    contentRecognizer,
    stable,
    reportProgress,
    trash: file => shell.trashItem(file),
    currentTask: fileTasks.current,
    broadcast,
  });
}

function processPaths(paths, preview = false, rules = true) {
  if (quitting) return Promise.reject(new Error('应用正在退出，未接收新任务'));
  const label = preview ? '预览规则' : rules === 'archive' ? '归档目录纠偏' : '整理文件';
  return fileTasks.run(
    () => runPipeline(paths, preview, rules),
    label,
    { scope: `${paths.length} 项文件或文件夹`, source: paths.length === 1 ? paths[0] : '' },
  );
}

function scanPaths(preview, ruleId = null) {
  if (quitting) return Promise.reject(new Error('应用正在退出，未接收新任务'));
  const rule = ruleId ? configStore.config.rules.find(r => r.id === ruleId) : null;
  const label = preview ? '预览规则' : rule ? `运行规则 · ${rule.name}` : '运行整理规则';
  return fileTasks.run(
    async () => {
      reportProgress('正在读取监控目录…', { phase: 'listing', source: '', processed: null, total: null });
      const paths = await monitoredPaths(configStore.config, source => configStore.excluded(source), { ruleId });
      return runPipeline(paths, preview, ruleId || true);
    },
    label,
    { scope: rule ? `规则「${rule.name}」` : '监控文件夹' },
  );
}

app.on('second-instance', showMain);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  runtimeLog.write('info', 'app.start', `拾年 ${app.getVersion()} · Electron ${process.versions.electron} · ${process.platform}/${process.arch}`);
  app.on('child-process-gone', (_, details) => {
    if (details.reason !== 'clean-exit') runtimeLog.write('error', 'child.exit', `${details.type}: ${details.reason}, exit code ${details.exitCode}`);
  });
  app.whenReady().then(async () => {
    configStore = new ConfigStore(path.join(app.getPath('userData'), 'settings.json'), {
      onPaused: () => contentRecognizer?.cancelPrefetch(),
    });
    const startupAvailable = app.isPackaged && process.platform === 'win32';
    const config = await configStore.load({
      startupAvailable,
      startupEnabled: startupAvailable ? startup.read(app).enabled : false,
    });

    dateNormalizer = new DateNormalizer(reportProgress, path.join(app.getPath('userData'), 'scan-cache'));
    duplicateIndex = new DuplicateIndex(path.join(app.getPath('userData'), 'duplicate-index.json'), reportProgress);
    duplicateIndex.load().then(() => { delete config.indexError; broadcast(); }).catch(error => { config.indexError = error.message; broadcast(); });
    contentRecognizer = new ContentRecognizer(path.join(app.getPath('userData'), 'content.sqlite'), status => {
      if (main && !main.isDestroyed()) main.webContents.send('recognition', status);
    });

    nativeTheme.themeSource = ['system', 'dark', 'light'].includes(config.theme) ? config.theme : 'system';
    nativeTheme.on('updated', () => {
      if (main && !main.isDestroyed()) main.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#161e1c' : '#f5f6f8');
    });

    Menu.setApplicationMenu(null);
    const launchedAtStartup = process.argv.includes('--startup');
    main = windowFor('index.html', {
      width: 1140,
      height: 780,
      minWidth: 900,
      minHeight: 620,
      show: !launchedAtStartup,
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#161e1c' : '#f5f6f8',
      title: '拾年 · 文件自动整理',
    });

    tray = new Tray(require('./tray-icon')(nativeImage));
    tray.on('click', showMain);
    tray.on('double-click', showMain);
    updateTray();

    main.on('close', event => { if (!quitting) { event.preventDefault(); main.hide(); } });

    registerIpc({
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
      processPathsNow: runPipeline,
      scanPaths,
      reportProgress,
      broadcast,
      showMain,
      isQuitting: () => quitting,
      runtimeLog,
    });

    setInterval(async () => {
      if (quitting || busy || checkingWatches || configStore.config.autoRetry === false) return;
      const pending = retryPolicy.due(configStore.config.history);
      if (!pending.length) return;
      fileTasks.run(async () => {
        const currentPending = retryPolicy.due(configStore.config.history);
        if (!currentPending.length) return [];
        const rules = new Map(currentPending.map(item => [item.source, item.rules]));
        try {
          return await runPipeline(currentPending.map(item => item.source), false, rules, true);
        } catch (error) {
          const results = currentPending.map(item => (
            retryPolicy.retryable(error)
              ? deferResult(item, error, stable)
              : { source: item.source, error: error.message, time: new Date().toISOString() }
          ));
          await recordResults({
            configStore,
            results,
            rulesFor: source => rules.get(source),
            automaticRetry: true,
            currentTask: fileTasks.current,
            broadcast,
          });
          return results;
        }
      }, '自动重试待办', { scope: `${pending.length} 项，等待文件稳定后重新整理` }).catch(error => runtimeLog.write('error', 'files.retry', error));
    }, 5000);

    const scheduleWatchLoop = () => {
      const pollMs = Math.max(1, Math.min(60, Number(configStore.config.watchPollSeconds) || 3)) * 1000;
      const timer = setTimeout(async () => {
        await runWatchTick();
        if (!quitting) scheduleWatchLoop();
      }, pollMs);
      timer.unref?.();
    };

    const runWatchTick = async () => {
      const cfg = configStore.config;
      if (cfg.paused || busy || quitting || checkingWatches) return;
      checkingWatches = true;
      try {
        if (cfg.schedule.mode !== 'realtime') {
          if (due(cfg.schedule, cfg.lastScheduleRun)) {
            cfg.lastScheduleRun = Date.now();
            try { await scanPaths(false); cfg.lastScheduleError = ''; } catch (e) { cfg.lastScheduleError = e.message; }
            await configStore.save();
            broadcast();
          }
          return;
        }

        const ready = [];
        const pendingSources = new Set(taskHistory.pending(cfg.history, pathKey).map(item => pathKey(item.source)));
        const recursiveOptions = {};
        const excludedDirs = [...configStore.destinationSubtrees].sort();
        for (const rule of cfg.rules) {
          if (!rule.enabled || !rule.recursive) continue;
          const rawDepth = Number(rule.maxDepth || 0);
          const depth = rawDepth > 0 ? rawDepth : 0;
          for (const folder of rule.sources || []) {
            const key = pathKey(folder);
            const prev = recursiveOptions[key];
            if (!prev) recursiveOptions[key] = { recursive: true, maxDepth: depth, excludedDirs };
            else if (prev.maxDepth !== 0 && (depth === 0 || depth > prev.maxDepth)) prev.maxDepth = depth;
          }
        }
        const update = await sourceMonitor.poll(cfg.watches, cfg.watchExclusions, [...stableCandidates], recursiveOptions);
        for (const error of update.errors) runtimeLog.write('warn', 'watch.folder', `${error.folder}: ${error.message}`);
        for (const source of update.removed) { stable.delete(source); stableCandidates.delete(source); }

        const prefetch = [];
        const excluded = source => configStore.excluded(source);
        const watchRoots = cfg.watches.map(folder => path.resolve(folder));
        const depthOf = source => {
          const parent = path.dirname(path.resolve(source));
          for (const root of watchRoots) {
            const rel = path.relative(root, parent);
            if (!rel) return 0;
            if (!rel.startsWith('..') && !path.isAbsolute(rel)) return rel.split(path.sep).length;
          }
          return 0;
        };
        for (const { file: source, name, stat } of update.updates) {
          if (shouldIgnoreWatchEntry(source, name, { excluded, pendingSources, stat, depth: depthOf(source) })) continue;
          const stamp = `${stat.size}:${stat.mtimeMs}`;
          const previous = stable.get(source);
          if (previous?.signature !== stamp) {
            stable.set(source, { signature: stamp, since: Date.now(), done: false });
            stableCandidates.add(source);
            if (stat.type === 'file' && needsContent(source, stat, cfg.rules)) prefetch.push(source);
          }
        }
        if (cfg.prefetchContent !== false && !busy && prefetch.length) {
          const online = await findOnlineOnly(prefetch).catch(() => new Set());
          contentRecognizer.prefetch(prefetch.filter(file => !online.has(file)));
        }

        const stableMs = Math.max(1, Math.min(300, Number(cfg.stableSeconds) || 10)) * 1000;
        const unavailableFolders = update.errors.map(error => path.resolve(error.folder));
        const inUnavailable = source => unavailableFolders.some(folder => {
          const rel = path.relative(folder, path.resolve(source));
          return !rel || (!rel.startsWith('..') && !path.isAbsolute(rel));
        });
        for (const source of stableCandidates) {
          if (inUnavailable(source)) continue;
          const previous = stable.get(source);
          if (!previous || pendingSources.has(pathKey(source))) { stableCandidates.delete(source); continue; }
          if (!previous.done && Date.now() - previous.since >= stableMs) {
            ready.push(source);
            previous.done = true;
            stableCandidates.delete(source);
          }
        }
        if (ready.length) await processPaths(ready).catch(error => runtimeLog.write('error', 'files.process', error));

        // 归档目录自动监测与位置纠偏
        const watchKeySet = new Set(cfg.watches.map(pathKey));
        const archiveFolders = cfg.watchArchive !== false
          ? archiveRootsForConfig(cfg).filter(folder => !watchKeySet.has(pathKey(folder)))
          : [];
        const archiveRecOpts = Object.fromEntries(
          archiveFolders.map(folder => [pathKey(folder), { recursive: true, maxDepth: 0, includeYearDirs: true }]),
        );
        const archiveUpdate = await archiveMonitor.poll(archiveFolders, {}, [...archiveCandidates], archiveRecOpts);
        for (const error of archiveUpdate.errors) runtimeLog.write('warn', 'watch.archive', `${error.folder}: ${error.message}`);
        for (const source of archiveUpdate.removed) { archiveStable.delete(source); archiveCandidates.delete(source); }

        if (archiveFolders.length) {
          for (const { file: source, name, stat } of archiveUpdate.updates) {
            if (stat.type !== 'file') continue;
            if (shouldIgnoreWatchEntry(source, name, { pendingSources, stat, depth: 1 })) continue;
            const stamp = `${stat.size}:${stat.mtimeMs}`;
            const previous = archiveStable.get(source);
            if (previous?.signature !== stamp) {
              archiveStable.set(source, { signature: stamp, since: Date.now(), done: false });
              archiveCandidates.add(source);
            }
          }
          const archiveUnavailable = archiveUpdate.errors.map(error => path.resolve(error.folder));
          const inArchiveUnavailable = source => archiveUnavailable.some(folder => {
            const rel = path.relative(folder, path.resolve(source));
            return !rel || (!rel.startsWith('..') && !path.isAbsolute(rel));
          });
          const archiveReady = [];
          for (const source of archiveCandidates) {
            if (inArchiveUnavailable(source)) continue;
            const previous = archiveStable.get(source);
            if (!previous || pendingSources.has(pathKey(source))) { archiveCandidates.delete(source); continue; }
            if (!previous.done && Date.now() - previous.since >= stableMs) {
              archiveReady.push(source);
              previous.done = true;
              archiveCandidates.delete(source);
            }
          }
          if (archiveReady.length) {
            const misplaced = await filterMisplacedArchiveFiles(archiveReady, cfg, file => contentRecognizer.text(file));
            if (misplaced.length) {
              await processPaths(misplaced, false, 'archive').catch(error => runtimeLog.write('error', 'archive.correct', error));
            }
          }
        } else {
          archiveStable.clear();
          archiveCandidates.clear();
        }
      } catch (error) {
        runtimeLog.write('error', 'watch.poll', error);
      } finally {
        checkingWatches = false;
      }
    };
    scheduleWatchLoop();
    runtimeLog.write('info', 'app.ready');
  }).catch(error => {
    runtimeLog.write('fatal', 'app.startup', error);
    app.exit(1);
  });
}

app.on('window-all-closed', () => {});

app.on('before-quit', event => {
  quitting = true;
  if (busy) {
    event.preventDefault();
    tray?.setToolTip('拾年 · 等待当前任务完成后退出');
    if (!exitWait) exitWait = setInterval(() => { if (!busy) { clearInterval(exitWait); app.quit(); } }, 250);
    return;
  }
  duplicateIndex?.close();
  contentRecognizer?.close();
  dateNormalizer?.close();
  sourceMonitor.close();
  archiveMonitor.close();
  filesystem.close();
  require('./io-watchdog').close();
});

app.on('will-quit', () => {
  runtimeLog.write('info', 'app.stop');
  tray?.destroy();
});
