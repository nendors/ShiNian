const { app, BrowserWindow, dialog, shell, Menu, Tray, nativeImage, nativeTheme, Notification, safeStorage } = require('electron');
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
const { configureRecoveryRegistry } = require('./recovery-registry');
const { configureWorkflowJournal,closeWorkflowJournal }=require('./workflow-journal');
const {configureLocalMetadata,closeLocalMetadata}=require('./local-metadata');
const ruleState=require('./rule-state');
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
const { findOnlineOnly,macCloudProtected } = require('./cloud-files');
const {intersectsProtected}=require('./sync-protection');
const {isPaused}=require('./watch-pause');
const { pathKey } = require('../shared/path-key');
const {stableSignature}=require('../shared/file-signature');

const sourceMonitor = new SourceMonitor();
const archiveMonitor = new SourceMonitor();
const stable = new Map();
const stableCandidates = new Set();
const archiveStable = new Map();
const archiveCandidates = new Set();

let main, configStore, dateNormalizer, duplicateIndex, contentRecognizer;
let busy = false;
let tray, quitting = false, exitWait, pdfVault, webdavProfiles;
let checkingWatches = false, createMainWindow, updateInstalling=false;
const {runConfigWrite,configurationPending}=require('./config-write');

const fileTasks = new FileTasks(status => {
  busy = status.busy;
  contentRecognizer?.setBusy(status.busy);
  if (main && !main.isDestroyed()) main.webContents.send('tasks', status);
},{beforeStart:task=>{if(configStore?.recoveryBlocked&&!task.allowFrozenRead)throw Object.assign(Error('配置或历史结果未确认，当前队列已冻结；文件未执行'),{code:'CONFIG_BLOCKED'});}});

function showMain() {
  if ((!main||main.isDestroyed())&&!quitting)createMainWindow?.();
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
      enabled:!configStore.recoveryBlocked&&!configurationPending(configStore),
      click: async () => {
        const paused=!configStore.config.paused;
        try {
          await runConfigWrite(configStore,fileTasks,async persist=>{
            configStore.config.paused=paused;
            await persist();broadcast();
          },{label:paused?'暂停自动整理':'启用自动整理',onFrozen:broadcast});
        } catch (e) {dialog.showErrorBox('设置保存失败', e.message);}
        finally{broadcast();}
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

function workflowServices(){return {
    webdavWorkflow:async(type,id,file,prepare,progress,protocol='webdav')=>{
      const transfer=protocol==='sftp'?require('./sftp-transfer'):protocol==='ftps'?require('./ftps-transfer'):require('./webdav-transfer');
      const checkProfile=profile=>{if((profile.url.startsWith('sftp:')?'sftp':profile.url.startsWith('ftps:')?'ftps':'webdav')!==protocol)throw Error('规则动作和本机远端目标协议不匹配');return profile;};
      if(type==='preview'){if(!await webdavProfiles.available())throw Error('本机远端凭据加密服务不可用');const profile=checkProfile(webdavProfiles.info(id));return {destination:transfer.targetUrls(profile.url,path.basename(file)).final.href+(protocol==='ftps'?'（服务器生成唯一文件名）':'')};}
      if(type!=='upload')throw Error('远端操作类型无效');
      if(intersectsProtected(file,[...(configStore.config.syncProtectedRoots||[]),...require('./cloud-files').syncRoots()])||(await findOnlineOnly([file])).has(file))throw Error('同步保护或仅在线来源不得传输');
      const profile=checkProfile(await webdavProfiles.credentials(id));if(protocol==='sftp')return transfer.uploadSftp(file,profile,{prepare,progress});if(protocol==='ftps')return transfer.uploadFtps(file,profile,{prepare,progress});return transfer.uploadWebDav(file,profile,{stageDirectory:path.join(app.getPath('userData'),'.shinian-webdav-staging'),prepare,progress});
    },
    desktopWorkflow:async(type,file,artifact)=>{
      if(['createShortcut','verifyShortcut'].includes(type)){
        if(process.platform!=='win32')throw Error('当前平台不支持Windows快捷方式');
        if(type==='createShortcut'){if(!shell.writeShortcutLink(artifact,'create',{target:file}))throw Error('系统快捷方式创建失败');return;}
        const info=shell.readShortcutLink(artifact);if(!info.target||info.args)throw Error('系统快捷方式目标或参数核验失败');const native=require('node:fs/promises');if(pathKey(await native.realpath(info.target))!==pathKey(await native.realpath(file)))throw Error('系统快捷方式的目标不一致');return;
      }
      if(type==='reveal'){shell.showItemInFolder(file);return;}
      if(type!=='openDefault')throw Error('未知桌面操作');
      const error=await shell.openPath(file);if(error)throw Error('系统拒绝打开：'+error);
    },
    notifyWorkflow: Notification.isSupported()?async(message,file)=>{const note=new Notification({title:'拾年动作链',body:message+' · '+path.basename(file)});note.show();}:undefined,
    reportProgress,
};}

function runPipeline(paths, preview = false, rules = true, automaticRetry = false, automaticExecution = false) {
  return processPathsNow({
    paths,
    preview,
    rules,
    automaticRetry,
    automaticExecution,
    configStore,
    dateNormalizer,
    duplicateIndex,
    contentRecognizer,
    stable,
    reportProgress,
    trash: file => shell.trashItem(file),
    ...workflowServices(),
    currentTask: fileTasks.current,
    broadcast,
  });
}

function processPaths(paths, preview = false, rules = true, automatic=false) {
  if (!preview && configStore.recoveryBlocked) return Promise.reject(new Error('历史配置等待恢复，已暂停整理'));
  if (quitting) return Promise.reject(new Error('应用正在退出，未接收新任务'));
  const label = preview ? '预览规则' : rules === 'archive' ? '归档目录纠偏' : '整理文件';
  return fileTasks.run(
    async () => {
      if(!automatic)return runPipeline(paths,preview,rules);
      if(configStore.config.paused||configStore.recoveryBlocked||configurationPending(configStore))return [];
      const blocked=retryPolicy.manualStops(configStore.config.history),pending=new Set(retryPolicy.pendingGroups(configStore.config.history).keys()),ready=[];
      for(const source of paths){
        const key=pathKey(source);if(pending.has(key))continue;
        if(blocked.has(key)){let stat;try{stat=await filesystem.lstat(source);}catch{continue;}if(retryPolicy.unchangedManualStop(blocked,source,stat))continue;}
        ready.push(source);
      }
      return ready.length?runPipeline(ready,preview,rules,false,true):[];
    },
    label,
    { scope: `${paths.length} 项文件或文件夹`, source: paths.length === 1 ? paths[0] : '' },
  );
}

function scanPaths(preview, ruleId = null, automatic=false) {
  if (quitting) return Promise.reject(new Error('应用正在退出，未接收新任务'));
  if (!preview && configStore.recoveryBlocked) return Promise.reject(new Error('历史配置等待恢复，已暂停整理'));
  const rule = ruleId ? configStore.config.rules.find(r => r.id === ruleId) : null;
  const label = preview ? '预览规则' : rule ? `运行规则 · ${rule.name}` : '运行整理规则';
  return fileTasks.run(
    async () => {
      if(!preview&&(configStore.recoveryBlocked||configurationPending(configStore)||automatic&&configStore.config.paused))return [];
      reportProgress('正在读取监控目录…', { phase: 'listing', source: '', processed: null, total: null });
      const paths = await monitoredPaths(configStore.config, source => configStore.excluded(source), { ruleId,automatic });
      return runPipeline(paths, preview, ruleId || true,false,automatic);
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
    configureRecoveryRegistry(path.join(app.getPath('userData'), 'recovery-registry'));
    configureWorkflowJournal(path.join(app.getPath('userData'),'.shinian-workflow-state.sqlite'));
    require('./mac-finder-edit-journal').configureFinderEditJournal(path.join(app.getPath('userData'),'.shinian-finder-edits'));
    configureLocalMetadata(path.join(app.getPath('userData'),'.shinian-local-metadata.sqlite'));
    require('./sequence-counter').configureCounter(path.join(app.getPath('userData'),'.shinian-counter.sqlite'));
    ruleState.configureRuleState(path.join(app.getPath('userData'),'.shinian-rule-state.sqlite'));
    require('./recent-usage').configureRecentUsage({platform:process.platform,recentRoot:process.platform==='win32'?path.join(app.getPath('appData'),'Microsoft','Windows','Recent'):null});
    configStore = new ConfigStore(path.join(app.getPath('userData'), 'settings.json'), {
      onPaused: () => contentRecognizer?.cancelPrefetch(),
    });
    const startupAvailable = app.isPackaged && ['win32','darwin','linux'].includes(process.platform);
    const startupInfo=startupAvailable?startup.read(app):{enabled:false};
    const config = await configStore.load({
      startupAvailable,
      appVersion: app.getVersion(),
      startupEnabled: startupInfo.enabled,
    });

    try{await ruleState.reconcileHistory(config.history);}catch(error){config.ruleStateWarning='历史规则状态恢复失败：'+error.message;runtimeLog.write('warn','rule-state.history',error.message);}
    dateNormalizer = new DateNormalizer(reportProgress, path.join(app.getPath('userData'), 'scan-cache'));
    duplicateIndex = new DuplicateIndex(path.join(app.getPath('userData'), 'duplicate-index.json'), reportProgress);
    duplicateIndex.load().then(() => { delete config.indexError; broadcast(); }).catch(error => { config.indexError = error.message; broadcast(); });
    webdavProfiles=new(require('./webdav-profiles').WebDavProfiles)(path.join(app.getPath('userData'),'.shinian-webdav-profiles.sqlite'),safeStorage);
    pdfVault=new(require('./pdf-passwords').PdfPasswordVault)(path.join(app.getPath('userData'),'.shinian-pdf-passwords.sqlite'),safeStorage);
    contentRecognizer = new ContentRecognizer(path.join(app.getPath('userData'), 'content.sqlite'), status => {
      if (main && !main.isDestroyed()) main.webContents.send('recognition', status);
    },file=>pdfVault.get(file));

    nativeTheme.themeSource = ['system', 'dark', 'light'].includes(config.theme) ? config.theme : 'system';
    nativeTheme.on('updated', () => {
      if (main && !main.isDestroyed()) main.setBackgroundColor(nativeTheme.shouldUseDarkColors ? '#161e1c' : '#f5f6f8');
    });

    Menu.setApplicationMenu(null);
    const launchedAtStartup = process.argv.includes('--startup')||startupInfo.wasOpenedAtLogin===true;
    config.startupPlatform=process.platform;config.startupStatus=startupInfo.status||null;
    createMainWindow=()=>{
      if(quitting||main&&!main.isDestroyed())return;
      main=windowFor('index.html',{
        width:1140,height:780,minWidth:900,minHeight:620,show:true,
        backgroundColor:nativeTheme.shouldUseDarkColors?'#161e1c':'#f5f6f8',title:'拾年 · 文件自动整理',
      });
      main.on('close',event=>{if(!quitting){event.preventDefault();main.hide();}});
    };

    tray = new Tray(require('./tray-icon')(nativeImage));
    tray.on('click', showMain);
    tray.on('double-click', showMain);
    updateTray();

    registerIpc({
      app,
      isTrustedSender:event=>require('./ipc-sender').isTrustedIpcSender(event,main&&!main.isDestroyed()?main.webContents:null,path.join(__dirname,'../renderer-dist/index.html')),
      configStore,
      fileTasks,
      contentRecognizer,
      pdfVault,
      webdavProfiles,
      sourceMonitor,
      archiveMonitor,
      stable,
      stableCandidates,
      archiveStable,
      archiveCandidates,
      processPaths,
      processPathsNow: runPipeline,
      workflowServices,
      scanPaths,
      reportProgress,
      broadcast,
      refreshTray:updateTray,
      emitGraphHints:hints=>{if(main&&!main.isDestroyed())main.webContents.send('graph-hints',hints);},
      showMain,
      isQuitting: () => quitting || updateInstalling,
      beginUpdate: () => {
        if(quitting||updateInstalling||checkingWatches||!fileTasks.suspendIfIdle())return false;
        updateInstalling=true;return true;
      },
      endUpdate: () => {updateInstalling=false;fileTasks.resume();},
      runtimeLog,
    });

    if(!launchedAtStartup)createMainWindow();

    setInterval(async () => {
      if (quitting || updateInstalling || busy || checkingWatches || configStore.config.paused || configStore.recoveryBlocked || configurationPending(configStore) || configStore.config.autoRetry === false) return;
      const pending = retryPolicy.due(configStore.config.history,Date.now(),10,item=>!isPaused(item.source,configStore.config.pausedWatchRoots||[]));
      if (!pending.length) return;
      fileTasks.run(async () => {
        if(configStore.config.paused||configStore.recoveryBlocked||configurationPending(configStore))return [];
        const currentPending = retryPolicy.due(configStore.config.history,Date.now(),10,item=>!isPaused(item.source,configStore.config.pausedWatchRoots||[]));
        if (!currentPending.length) return [];
        const rules = new Map(currentPending.map(item => [item.source, item.rules]));
        const ready=[],deferred=[];
        for(const item of currentPending){
          if(item.pendingParentProof){
            const guard=require('./pending-maintenance');
            const status=guard.protectedSource(item.source,configStore.config)?'unknown':await filesystem.checkPendingAbsent(item.source,item.pendingParentProof).catch(()=>'unknown');
            if(status==='unknown'){deferred.push({source:item.source,verificationPending:true,pendingParentProof:item.pendingParentProof,retryProofUncertain:true,skipped:'原目录、磁盘或文件状态变化，等待核验，未执行整理',time:new Date().toISOString()});continue;}
            if(status==='missing'){deferred.push({source:item.source,missingSource:true});continue;}
          }
          ready.push(item);
        }
        if(deferred.length)await recordResults({configStore,results:deferred,rulesFor:source=>rules.get(source),automaticRetry:true,currentTask:fileTasks.current,broadcast});
        if(!ready.length)return [];
        try {
          return await runPipeline(ready.map(item => item.source), false, rules, true, true);
        } catch (error) {
          const results = ready.map(item => (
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

    // Recheck lost sources in small idle batches, without reading content
    // or running a file action. The user sees fewer obsolete pending rows.
    const maintenance=new (require('./pending-maintenance').PendingMaintenance)();
    const housekeepingAllowed=()=>!quitting&&!updateInstalling&&!checkingWatches&&!configStore.config.paused&&!configStore.recoveryBlocked&&!configurationPending(configStore);
    const housekeepingTimer=setInterval(()=>{
      if(busy||!housekeepingAllowed()||!configStore.config.history.some(h=>taskHistory.isPending(h)&&h.pendingParentProof))return;
      fileTasks.run(()=>maintenance.clean({configStore,check:filesystem.checkPendingAbsent,paused:source=>isPaused(source,configStore.config.pausedWatchRoots||[]),allowed:housekeepingAllowed,broadcast}),'自动核验失效待办').catch(e=>runtimeLog.write('warn','pending.housekeeping',e));
    },60000);
    housekeepingTimer.unref?.();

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
      if (cfg.paused || busy || quitting || updateInstalling || checkingWatches || configStore.recoveryBlocked || configurationPending(configStore)) return;
      checkingWatches = true;
      try {
        if (cfg.schedule.mode !== 'realtime') {
          if (due(cfg.schedule, cfg.lastScheduleRun)) {
            cfg.lastScheduleRun = Date.now();
            try { await scanPaths(false,null,true); cfg.lastScheduleError = ''; } catch (e) { cfg.lastScheduleError = e.message; }
            // Scheduled file processing and policy edits share a queue, but
            // this status continuation may run after a configuration change.
            if(configStore.config===cfg&&!configStore.recoveryBlocked&&!configurationPending(configStore)){await configStore.save();broadcast();}
          }
          return;
        }

        const ready = [];
        const pendingSources = new Set(retryPolicy.pendingGroups(cfg.history).keys());
        const manualStops=retryPolicy.manualStops(cfg.history);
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
        const update = await sourceMonitor.poll(cfg.watches.filter(folder=>!macCloudProtected(folder)&&!intersectsProtected(folder,cfg.syncProtectedRoots||[])), cfg.watchExclusions, [...stableCandidates].filter(file=>!macCloudProtected(file)&&!intersectsProtected(file,cfg.syncProtectedRoots||[])), recursiveOptions);
        for (const error of update.errors) runtimeLog.write('warn', 'watch.folder', `${error.folder}: ${error.message}`);
        for (const source of update.removed) { stable.delete(source); stableCandidates.delete(source); }

        const prefetch = [],observed=[];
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
          if (macCloudProtected(source)||intersectsProtected(source,cfg.syncProtectedRoots||[])||shouldIgnoreWatchEntry(source, name, { excluded, pendingSources, stat, depth: depthOf(source) })) continue;
          observed.push({file:source,stat});
          if(retryPolicy.unchangedManualStop(manualStops,source,stat)){stableCandidates.delete(source);continue;}
          if(isPaused(source,cfg.pausedWatchRoots||[]))continue;
          const stamp = stableSignature(stat);
          const previous = stable.get(source);
          if (previous?.signature !== stamp) {
            stable.set(source, { signature: stamp, since: Date.now(), done: false });
            stableCandidates.add(source);
            if (stat.type === 'file' && needsContent(source, stat, cfg.rules)) prefetch.push(source);
          }
        }
        try{await ruleState.observeBatch(observed,update.removed);}catch(error){cfg.ruleStateWarning='监控状态登记异常：'+error.message;runtimeLog.write('warn','rule-state.observe',error.message);}
        if (cfg.prefetchContent !== false && !busy && prefetch.length) {
          const online = await findOnlineOnly(prefetch,{strictRoots:cfg.syncProtectedRoots||[]}).catch(() => new Set(prefetch));
          contentRecognizer.prefetch(prefetch.filter(file => !online.has(file)));
        }

        const stableMs = Math.max(1, Math.min(300, Number(cfg.stableSeconds) || 10)) * 1000;
        const unavailableFolders = update.errors.map(error => path.resolve(error.folder));
        const inUnavailable = source => unavailableFolders.some(folder => {
          const rel = path.relative(folder, path.resolve(source));
          return !rel || (!rel.startsWith('..') && !path.isAbsolute(rel));
        });
        for (const source of stableCandidates) {
          if(macCloudProtected(source)||intersectsProtected(source,cfg.syncProtectedRoots||[])||isPaused(source,cfg.pausedWatchRoots||[])){stableCandidates.delete(source);stable.delete(source);continue;}
          if (inUnavailable(source)) continue;
          const previous = stable.get(source);
          if (!previous || pendingSources.has(pathKey(source))) { stableCandidates.delete(source); continue; }
          if (!previous.done && Date.now() - previous.since >= stableMs) {
            ready.push(source);
            previous.done = true;
            stableCandidates.delete(source);
          }
        }
        if (ready.length) await processPaths(ready,false,true,true).catch(error => runtimeLog.write('error', 'files.process', error));

        // 归档目录自动监测与位置纠偏
        const watchKeySet = new Set(cfg.watches.map(pathKey));
        const archiveFolders = cfg.watchArchive !== false
          ? archiveRootsForConfig(cfg).filter(folder => !watchKeySet.has(pathKey(folder))&&!macCloudProtected(folder)&&!intersectsProtected(folder,cfg.syncProtectedRoots||[]))
          : [];
        const archiveRecOpts = Object.fromEntries(
          archiveFolders.map(folder => [pathKey(folder), { recursive: true, maxDepth: 0, includeYearDirs: true }]),
        );
        const archiveUpdate = await archiveMonitor.poll(archiveFolders, {}, [...archiveCandidates], archiveRecOpts);
        for (const error of archiveUpdate.errors) runtimeLog.write('warn', 'watch.archive', `${error.folder}: ${error.message}`);
        for (const source of archiveUpdate.removed) { archiveStable.delete(source); archiveCandidates.delete(source); }

        if (archiveFolders.length) {
          for (const { file: source, name, stat } of archiveUpdate.updates) {
            if (stat.type !== 'file'||isPaused(source,cfg.pausedWatchRoots||[])) continue;
            if (shouldIgnoreWatchEntry(source, name, { pendingSources, stat, depth: 1 })) continue;
            if(retryPolicy.unchangedManualStop(manualStops,source,stat)){archiveCandidates.delete(source);continue;}
            const stamp = stableSignature(stat);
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
            if(macCloudProtected(source)||intersectsProtected(source,cfg.syncProtectedRoots||[])||isPaused(source,cfg.pausedWatchRoots||[])){archiveCandidates.delete(source);archiveStable.delete(source);continue;}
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
              await processPaths(misplaced, false, 'archive',true).catch(error => runtimeLog.write('error', 'archive.correct', error));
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
  require('./workflow-wait').cancelAll(true);
  if (busy) {
    event.preventDefault();
    tray?.setToolTip('拾年 · 等待当前任务完成后退出');
    if (!exitWait) exitWait = setInterval(() => { if (!busy) { clearInterval(exitWait); app.quit(); } }, 250);
    return;
  }
  duplicateIndex?.close();
  contentRecognizer?.close();
  pdfVault?.close();
  webdavProfiles?.close();
  dateNormalizer?.close();
  configStore?.closeArchive();
  sourceMonitor.close();
  archiveMonitor.close();
  filesystem.close();
  require('./io-watchdog').close();
  closeWorkflowJournal();closeLocalMetadata();ruleState.closeRuleState();require('./sequence-counter').closeCounter();
});

app.on('will-quit', () => {
  runtimeLog.write('info', 'app.stop');
  tray?.destroy();
});
