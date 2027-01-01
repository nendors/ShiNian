const { ipcMain, dialog, shell, nativeTheme } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { validateKeywords, diagnose } = require('./organizer');
const { findRuleSource, validateRuleRegex, legacyConditionTree, migrateSources, watchedFolders } = require('./rule-sources');
const { validateSchedule } = require('./automation');
const { undo, persistUndoHistory } = require('./undo');
const {getWorkflowJournal,listWorkflowRuns}=require('./workflow-journal');
const { undoTask } = require('./undo-task');
const { renameHistoryEntries, finalizeRenameRecovery } = require('./rename-history');
const filesystem = require('./filesystem');
const watchExclusions = require('./watch-exclusions');
const taskHistory = require('../shared/task-history');
const { deleteExhausted } = require('./retry-policy');
const { pathKey, samePath } = require('../shared/path-key');
const startup = require('./startup');
const {normalizeRoots,intersectsProtected}=require('./sync-protection');
const {NameReview}=require('./name-review');
const {VersionReview}=require('./version-review');
const { listRecoveryTransactions, inspectRecoveryTransaction, resolveRecoveryFolder, prepareRecoveryCopy, confirmRecoveryCopy } = require('./recovery-registry');

function registerIpc({
  app,
  isTrustedSender,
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
  processPathsNow,
  workflowServices,
  scanPaths,
  reportProgress,
  broadcast,
  refreshTray=()=>{},
  emitGraphHints=()=>{},
  showMain,
  isQuitting,
  beginUpdate,
  endUpdate,
  runtimeLog,
}) {
  if(typeof isTrustedSender!=='function')throw Error('缺少 IPC 可信来源校验');
  const wrap=require('./ipc-sender').trustedHandler;
  const handle=(name,fn)=>ipcMain.handle(name,wrap(isTrustedSender,fn));
  const {runConfigWrite,configurationPending}=require('./config-write');
  const configWrite=(label,operation,policy=true)=>{if(isQuitting())throw Error('当前禁止修改配置');const pending=runConfigWrite(configStore,fileTasks,operation,{label,policy,onFrozen:broadcast});if(policy){refreshTray();return pending.finally(refreshTray);}return pending;};
  let retryPendingTask = null,pdfSelection=null;
  const syncChoices={source:null,target:null};
  const syncSettings=()=>({...configStore.config,syncProtectedRoots:[...new Set([...(configStore.config.syncProtectedRoots||[]),...require('./cloud-files').syncRoots()])]});
  const syncDeps={settings:syncSettings,privateRoots:()=>[app.getPath('userData'),...(process.platform==='win32'?[process.env.SystemRoot,process.env.ProgramFiles,process.env['ProgramFiles(x86)']]:process.platform==='darwin'?['/System','/Library']:[]).filter(Boolean)],history:()=>configStore.config.history,save:()=>configStore.save(),broadcast,trash:file=>shell.trashItem(file),cloudCheck:require('./cloud-files').findOnlineOnly,progress:reportProgress};
  const incrementalSync=new(require('./incremental-sync').IncrementalSync)(syncDeps);
  const autoSyncJobs=new(require('./auto-sync-jobs').AutoSyncJobs)({...syncDeps,file:path.join(app.getPath('userData'),'.shinian-auto-sync.sqlite'),fileTasks,isQuitting,isRecoveryBlocked:()=>configStore.recoveryBlocked||configurationPending(configStore),onError:error=>runtimeLog?.write('error','files.auto-sync',error)});
  autoSyncJobs.start();app.once('will-quit',()=>autoSyncJobs.close());
  const ruleSyncSession=new(require('./rule-sync').RuleSyncSession)();
  const smartFolders=new(require('./smart-folders').SmartFolders)(path.join(app.getPath('userData'),'.shinian-smart-folders.sqlite'),{
    scan:(root,recursive,protectedRoots,privateRoots,_progress,identity)=>filesystem.scanSmartFolder(root,recursive,protectedRoots,privateRoots,identity),
    protectedRoots:()=>syncSettings().syncProtectedRoots,
    privateRoots:()=>[app.getPath('userData'),...(process.platform==='win32'?[process.env.SystemRoot,process.env.ProgramFiles,process.env['ProgramFiles(x86)']]:process.platform==='darwin'?['/System','/Library']:[]).filter(Boolean)]
  });
  // Graph roots come only from the native picker. No renderer-supplied
  // filesystem paths, and no write without confirmation of the exact preview.
  const graphPolicy=()=>({protectedRoots:syncSettings().syncProtectedRoots,privateRoots:syncDeps.privateRoots()});
  const graphStore=new(require('./graph-store.cjs').GraphStore)(path.join(app.getPath('userData'),'.shinian-graphs.sqlite'),{policy:graphPolicy});
  const graphExport=new(require('./graph-export.cjs').InitialGraphExport)({workspace:path.join(app.getPath('userData'),'.shinian-graph-staging'),options:graphPolicy,saveRecord:(record,snapshot,expected,edit)=>graphStore.save(record,snapshot,expected,edit),loadRegistered:id=>graphStore.registeredSnapshot(id),trash:file=>shell.trashItem(file)});
  const graphWriteGate=()=>{if(isQuitting()||configStore.recoveryBlocked)throw Error('当前禁止修改文件，请先检查恢复状态');};
  const graphTracker=new(require('./graph-dirty.cjs').GraphDirtyTracker)({policy:graphPolicy,onChange:emitGraphHints});
  const unsubscribeGraph=[sourceMonitor,archiveMonitor].filter(Boolean).map(m=>m.subscribeHints?.(h=>graphTracker.hint(h))).filter(Boolean);
  const graphPreviewTokens=new Map();
  const graphRows=async()=>{const rows=await graphStore.list();graphTracker.sync(rows);return rows.map(r=>({...r,hint:graphTracker.status(r.id)}));};
  graphRows().catch(error=>runtimeLog?.write('warn','graph.hints',error));
  app.once('will-quit',()=>{for(const stop of unsubscribeGraph)stop();graphTracker.close();graphPreviewTokens.clear();});
  const graphPrepareRefresh=async id=>{
    const token=graphTracker.token(id),result=await graphExport.previewRefresh(id);
    if(result.unchanged){graphTracker.checked(token);return result;}
    while(graphPreviewTokens.size>=2)graphPreviewTokens.delete(graphPreviewTokens.keys().next().value);
    if(token)graphPreviewTokens.set(result.token,token);
    return result;
  };
  handle('graphList',()=>graphRows());
  handle('graphChoose',async()=>{
    graphWriteGate();
    const result=await dialog.showOpenDialog({title:'选择文件关系图的本机根目录',properties:['openDirectory']});
    if(result.canceled||!result.filePaths[0])return null;
    return fileTasks.run(async()=>{graphWriteGate();const existing=await graphRows();
      const registered=existing.find(r=>samePath(r.root,result.filePaths[0]));if(registered)return graphPrepareRefresh(registered.id);
      if(existing.length>=32)throw Error('本机图谱目录最多32个');
      return graphExport.preview(result.filePaths[0]);
    },'只读扫描图谱目录');
  });
  handle('graphRefresh',(_,id)=>{
    graphWriteGate();if(typeof id!=='string'||id.length>64)throw Error('图谱登记无效');
    return fileTasks.run(async()=>{graphWriteGate();await graphRows();return graphPrepareRefresh(id);},'预览安全图谱刷新');
  });
  handle('graphRelationPage',(_,id,query)=>{
    graphWriteGate();return fileTasks.run(async()=>{graphWriteGate();return graphStore.relationPage(id,query);},'查询已登记图谱文件');
  });
  handle('graphRelationPreview',(_,id,revision,edit)=>{
    graphWriteGate();if(typeof id!=='string'||id.length>64)throw Error('图谱登记无效');
    return fileTasks.run(async()=>{graphWriteGate();await graphRows();const tracked=graphTracker.token(id);
      const result=await graphExport.previewRelation(id,revision,edit);
      while(graphPreviewTokens.size>=2)graphPreviewTokens.delete(graphPreviewTokens.keys().next().value);
      if(tracked)graphPreviewTokens.set(result.token,tracked);return result;
    },'预览手动关联变更');
  });
  handle('graphConfirm',(_,token)=>{
    graphWriteGate();if(typeof token!=='string'||token.length>64)throw Error('预览令牌无效');
    return fileTasks.run(async()=>{graphWriteGate();const tracked=graphPreviewTokens.get(token);graphPreviewTokens.delete(token);
      const result=await graphExport.confirm(token);
      if(result.complete&&result.refreshed&&tracked)graphTracker.checked(tracked,(tracked.revision||1)+1);
      await graphRows().catch(error=>runtimeLog?.write('warn','graph.hints',error));
      return {created:result.created,refreshed:!!result.refreshed,complete:result.complete,id:result.record.id,warning:result.warning||null};
    },'生成离线文件关系图');
  });
  handle('graphOpen',(_,id)=>{
    if(isQuitting()||typeof id!=='string'||id.length>64)throw Error('图谱登记无效');
    return fileTasks.run(async()=>{const file=await graphStore.verifiedFile(id);const error=await shell.openPath(file);if(error)throw Error('系统无法打开图谱：'+error);return true;},'核验并打开本机图谱');
  });
  handle('smartFolderList',()=>smartFolders.list());
  handle('smartFolderAdd',async(_,query)=>{
    if(isQuitting()||configStore.recoveryBlocked)throw Error('当前禁止修改本机查询配置');
    const normalized=require('./smart-folders').normalizeQuery(query);
    const result=await dialog.showOpenDialog({title:'选择智能文件夹的本机查询范围（只读元数据）',properties:['openDirectory']});
    if(result.canceled||!result.filePaths[0])return null;
    return fileTasks.run(()=>smartFolders.add(result.filePaths[0],normalized),'保存本机智能文件夹');
  });
  handle('smartFolderRemove',(_,id)=>{
    if(isQuitting()||configStore.recoveryBlocked)throw Error('当前禁止修改本机查询配置');
    return fileTasks.run(()=>smartFolders.remove(String(id)),'移除智能查询配置');
  });
  handle('smartFolderRun',(_,id)=>fileTasks.run(()=>smartFolders.run(String(id)),'刷新只读智能查询'));
  handle('smartFolderPage',(_,token,offset)=>smartFolders.page(String(token),offset));

  const nameReview=new NameReview({history:()=>configStore.config.history,recognizer:contentRecognizer,dataDirectory:app.getPath('userData'),settings:()=>configStore.config,saveHistory:()=>configStore.save(),broadcast});
  const versionReview=new VersionReview({history:()=>configStore.config.history,recognizer:contentRecognizer,settings:()=>configStore.config,nameReview,saveHistory:()=>configStore.save(),broadcast,trash:file=>shell.trashItem(file)});
  // A fixed public release check is initiated only by an explicit button;
  // external URLs cannot be supplied by the renderer.
  let releaseCheck=null,installConfirmation=false;
  const {checkRelease,RELEASES}=require('./release-check');
  const updater=new(require('./release-update').ReleaseUpdater)({workspace:app.getPath('userData')});
  app.once('before-quit',()=>updater.cancel());
  handle('publicReleaseInfo',()=>({current:app.getVersion()}));
  handle('publicReleaseCheck',()=>{
    const current=app.getVersion();
    if(!releaseCheck)releaseCheck=checkRelease(current,{fresh:true}).catch(e=>({current,latest:null,status:'unavailable',releasePage:RELEASES,detail:e.message})).then(value=>({...value,checkedAt:Date.now()})).finally(()=>{releaseCheck=null;});
    return releaseCheck;
  });
  handle('publicReleasePage',()=>shell.openExternal(RELEASES));
  handle('publicUpdateStatus',()=>updater.status());
  handle('publicUpdateCancel',()=>updater.cancel());
  handle('publicUpdateDownload',(_,version)=>{
    if(isQuitting())throw Error('应用正在退出');
    return updater.download(app.getVersion(),String(version));
  });
  handle('publicUpdateOpen',async(_,token)=>{
    if(installConfirmation||isQuitting()||configStore.recoveryBlocked)throw Error('当前不可启动安装，请先完成整理或核验恢复状态');
    const state=updater.status();
    if(state.state!=='ready'||typeof token!=='string'||token!==state.token)throw Error('更新下载记录已失效');
    installConfirmation=true;let locked=false;
    try{
      const linux=process.platform==='linux';
      if(!linux&&fileTasks.status().busy)throw Error('请等待整理任务结束后再安装');
      const confirmation=await dialog.showMessageBox({
        type:'question',buttons:['取消',linux?'打开已核验安装包目录':'退出拾年并启动安装器'],defaultId:0,cancelId:0,noLink:true,
        title:'确认安装 '+state.version,
        message:linux?'下载已核验，打开所在目录后由你安装。':'已下载正式安装包，SHA-256 核验通过。是否退出拾年并打开安装器？',
        detail:'文件：'+state.name+'\nSHA-256：'+state.sha256+'\n当前包未证明数字签名或公证，校验值仅证明与官方发行文件一致。'+(linux?'不会自动运行或更改权限。':'仅启动系统安装界面，不静默安装。建议先备份历史。')
      });
      if(confirmation.response!==1)return {cancelled:true};
      if(!linux){
        if(configStore.recoveryBlocked||typeof beginUpdate!=='function'||!beginUpdate())throw Error('整理任务或目录检查仍在进行，稍后再安装');
        locked=true;
      }
      // Re-hash and re-check the exact local path after user confirmation.
      const file=await updater.verifiedFile(token);
      if(linux){shell.showItemInFolder(file);return{opened:true,manual:true};}
      const issue=await shell.openPath(file);if(issue)throw Error('系统无法启动安装器：'+issue);
      app.quit();return {opened:true};
    }catch(error){if(locked)endUpdate?.();throw error;}
    finally{installConfirmation=false;}
  });
  handle('versionReviewList',(_,options)=>versionReview.listLive(options));
  handle('versionReviewCompare',(_,a,b,deferDetails)=>versionReview.compare(String(a),String(b),{deferDetails:deferDetails===true}));
  handle('versionReviewDetails',(_,id)=>versionReview.compareDetails(String(id)));
  handle('versionReviewKeepCompared',(_,comparisonId,side)=>{
    if(isQuitting()||configStore.recoveryBlocked)throw Error('当前禁止修改文件或历史记录');
    return fileTasks.run(()=>versionReview.keepCompared(String(comparisonId),String(side)),'保留选定比较件并回收另一件');
  });
  handle('versionReviewKeepPrepare',(_,group,keep,scope,cross)=>versionReview.prepareKeep(String(group),String(keep),scope,cross));
  handle('versionReviewKeepConfirm',(_,id)=>{
    if(isQuitting()||configStore.recoveryBlocked)throw Error('当前禁止修改文件或历史记录');
    return fileTasks.run(()=>versionReview.confirmKeep(String(id)),'保留选定版本并回收其他版本');
  });
  handle('versionReviewArchivePrepare',async(_,comparisonId,side)=>{
    const result=await dialog.showOpenDialog({title:'选择旧版本的本地归档目录（不会自动移动）',properties:['openDirectory']});
    return result.canceled?null:versionReview.prepareArchive(String(comparisonId),side,result.filePaths[0]);
  });
  handle('versionReviewArchiveConfirm',(_,planId)=>{
    if(isQuitting()||configStore.recoveryBlocked)throw Error('当前禁止修改文件或历史记录');
    return fileTasks.run(()=>versionReview.confirmArchive(String(planId)),'手动版本归档');
  });
  handle('nameReviewList',(_,options)=>nameReview.listLive(options));
  handle('historyPresence',async(_,ids)=>{
    if(!Array.isArray(ids)||ids.length>50||ids.some(id=>typeof id!=='string'||id.length>128))throw Error('只读核验限当前页50条历史');
    const wanted=new Set(ids),rows=configStore.config.history.filter(h=>wanted.has(h.id)&&!h.taskOnly).map(h=>({id:h.id,target:h.replacement||(h.undoneAt&&h.action==='move'?h.source:h.error||h.skipped?h.source:h.target)})).filter(h=>h.target);
    const result=await require('./review-presence').reviewPresence(rows,{roots:nameReview.roots()});
    return Object.fromEntries(rows.map(h=>[h.id,result.byPath.get(pathKey(h.target))]));
  });
  handle('nameReviewStatusPage',(_,ids)=>{if(isQuitting())throw Error('应用正在退出');return fileTasks.run(()=>nameReview.statusPage(ids),'只读检查本页文件状态');});
  handle('nameReviewChooseFolder',async(_,recursive)=>{
    const result=await dialog.showOpenDialog({title:'选择待整理文件夹（仅查看元数据）',properties:['openDirectory']});
    return result.canceled?null:nameReview.scan(result.filePaths[0],recursive===true);
  });
  handle('nameReviewRescan',(_,recursive)=>nameReview.rescan(recursive));
  handle('nameReviewPrepare',(_,id)=>nameReview.prepare(String(id)));
  const nameConflicts=new Map();
  handle('nameReviewCheckTarget',(_,token,name)=>fileTasks.run(async()=>{
    const info=await nameReview.checkTarget(String(token),name);
    if(!info.currentId||!info.existingId)return info;
    try{
      const c=await versionReview.compare(info.currentId,info.existingId,{deferDetails:true});
      await nameReview.assertPending(String(token));
      const plan=randomUUID(),now=Date.now();for(const [id,p]of nameConflicts)if(p.expires<=now)nameConflicts.delete(id);
      while(nameConflicts.size>=32)nameConflicts.delete(nameConflicts.keys().next().value);
      if(!c.sameObject&&!c.keepUnavailableReason)nameConflicts.set(plan,{token:String(token),name:info.desired,comparisonId:c.comparisonId,expires:now+15*60000});
      return {...info,comparison:c,planId:c.sameObject||c.keepUnavailableReason?null:plan};
    }catch(error){return {...info,reason:'无法完整核验同名件：'+error.message+'；不回收现存文件，可选不冲突名称'};}
  },'核验命名冲突'));
  handle('nameReviewResolveConflict',(_,planId,keep,learn)=>{
    if(isQuitting()||configStore.recoveryBlocked)throw Error('当前禁止修改文件或历史记录');
    return fileTasks.run(async()=>{
      const p=nameConflicts.get(String(planId));nameConflicts.delete(String(planId));
      if(!p||p.expires<Date.now()||!['current','existing'].includes(keep))throw Error('重名确认已过期，请重新核验');
      await nameReview.assertPending(p.token);
      const result=await versionReview.keepCompared(p.comparisonId,keep==='current'?'left':'right');
      if(!result.complete)return {result,renamed:false,warning:result.warning||'回收未确认，原件登记保留'};
      if(keep==='existing'){nameReview.tokens.delete(p.token);return {result,renamed:false,keptExisting:true};}
      // The other file is in the recycle bin and the chosen source is still
      // present. Re-check the original rename token and never overwrite a
      // newly created same-name file.
      try{return {result,rename:await nameReview.confirm(p.token,p.name,learn===true),renamed:true};}
      catch(error){return {result,renamed:false,warning:'已回收同名件，保留当前原文件；未能改名：'+error.message};}
    },'处理同名冲突并保留明确选定的文件');
  });

  handle('nameReviewConfirm',(_,token,name,learn)=>{
    if(isQuitting()||configStore.recoveryBlocked)throw new Error('当前禁止修改文件或历史记录');
    return fileTasks.run(()=>nameReview.confirm(String(token),name,learn===true),'确认内容命名');
  });
  handle('nameLearningStatus',()=>nameReview.learner.status());
  handle('nameLearningReset',()=>fileTasks.run(()=>nameReview.learner.reset(),'清空本地命名学习'));

  handle('webdavProfiles',()=>webdavProfiles.list());
  handle('webdavProfileAdd',(_,data)=>{if(isQuitting())throw Error('应用正在退出');return webdavProfiles.add(data);});
  handle('webdavProfileDelete',(_,id)=>{if(isQuitting()||fileTasks.status().busy)throw Error('等待当前文件任务完成后再删除服务器授权');return webdavProfiles.delete(String(id));});
  handle('pdfPasswordStatus',()=>pdfVault.status());
  handle('pdfPasswordClearAll',()=>{if(isQuitting())throw Error('应用正在退出');pdfVault.clearAll();return pdfVault.status();});
  handle('pdfPasswordPick',async()=>{
    const pick=await dialog.showOpenDialog({title:'选择本地加密PDF',properties:['openFile'],filters:[{name:'PDF',extensions:['pdf']}]});
    if(pick.canceled||!pick.filePaths[0])return null;
    const file=pick.filePaths[0],roots=configStore.config.syncProtectedRoots||[];
    if(intersectsProtected(file,roots)||(await require('./cloud-files').findOnlineOnly([file],{strictRoots:roots})).has(file))throw Error('同步保护或仅在线PDF不读取；请使用已下载的本地文件');
    const revision=await require('./pdf-passwords').currentRevision(file);
    pdfSelection={token:randomUUID(),file,revision,expires:Date.now()+300000};
    return {token:pdfSelection.token,file,rememberAvailable:await pdfVault.available()};
  });
  handle('pdfPasswordAuthorize',async(_,token,password,remember)=>{
    if(isQuitting()||!pdfSelection||pdfSelection.token!==token||Date.now()>pdfSelection.expires)throw Error('PDF选择已失效，请重新选择文件');
    const selected=pdfSelection;pdfSelection=null;if(!require('./pdf-passwords').validPassword(password))throw Error('请输入有效PDF密码');
    if(remember===true&&!await pdfVault.available())throw Error('当前系统没有可靠密码存储，可选择仅本次应用会话使用');
    const roots=configStore.config.syncProtectedRoots||[];
    if(intersectsProtected(selected.file,roots)||(await require('./cloud-files').findOnlineOnly([selected.file],{strictRoots:roots})).has(selected.file))throw Error('文件状态已变，不读取同步保护或仅在线PDF');
    if(selected.revision!==await require('./pdf-passwords').currentRevision(selected.file))throw Error('PDF版本已变化，请重新选择');
    await contentRecognizer.text(selected.file,{password,expectedRevision:selected.revision});
    await pdfVault.set(selected.file,password,{remember:remember===true,revision:selected.revision});return pdfVault.status();
  });
  handle('pdfPasswordForget',(_,token)=>{
    if(!pdfSelection||pdfSelection.token!==token||Date.now()>pdfSelection.expires)throw Error('PDF选择已失效，请重新选择文件');
    const file=pdfSelection.file;pdfSelection=null;pdfVault.forget(file);return pdfVault.status();
  });

  handle('state', () => configStore.config);
  handle('runtimeVersions',()=>({electron:process.versions.electron,node:process.versions.node,chrome:process.versions.chrome,platform:process.platform,arch:process.arch}));
  handle('tasks', () => fileTasks.status());
  handle('recognition', () => contentRecognizer.status());
  handle('cancelPrefetch', () => {
    contentRecognizer.cancelPrefetch();
    return contentRecognizer.status();
  });

  handle('mediaLibraryDirectory',(_,kind)=>{
    const names={music:'music',photo:'pictures',video:'videos'},name=names[kind];if(!name)throw Error('媒体库类型无效');
    return app.getPath(name);
  });
  handle('applicationPick',async()=>{
    const result=await dialog.showOpenDialog({properties:process.platform==='darwin'?['openFile','openDirectory']:['openFile'],...(process.platform==='win32'?{filters:[{name:'本机应用',extensions:['exe']}]}:{})});
    if(result.canceled)return null;
    const file=await require('node:fs/promises').realpath(result.filePaths[0]),proof=await require('./open-application').snapshotApplication(file);
    return proof.application;
  });
  handle('automatorPick',async()=>{
    if(process.platform!=='darwin')throw Error('本机不支持原生Automator');
    const result=await dialog.showOpenDialog({properties:['openFile','openDirectory'],filters:[{name:'Automator工作流',extensions:['workflow']}]});
    if(result.canceled)return null;
    const file=await require('node:fs/promises').realpath(result.filePaths[0]),snap=await require('./automator-action').snapshotWorkflow(file);
    return {path:file,sha256:snap.proof.sha256};
  });
  handle('macShortcutList',()=>require('./mac-shortcuts-action').listShortcuts());
  handle('appleScriptPick',async()=>{
    if(process.platform!=='darwin')throw Error('本机不支持原生AppleScript');
    const result=await dialog.showOpenDialog({properties:['openFile'],filters:[{name:'AppleScript UTF-8文本',extensions:['applescript']}]});
    if(result.canceled)return null;
    const file=await require('node:fs/promises').realpath(result.filePaths[0]),snap=await require('./apple-script-action').snapshotScript(file);
    return {path:file,sha256:snap.proof.sha256};
  });
  handle('scriptPick', async (_,mode) => {
    const result = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: '归档后脚本', extensions: mode==='javascript'?['js','cjs','mjs']:process.platform === 'win32' ? ['js', 'cjs', 'ps1'] : ['js', 'cjs', 'sh'] }],
    });
    return result.canceled ? null : result.filePaths[0];
  });

  handle('pauseWatchRoot',(_,folder,paused)=>{
    if(isQuitting()||configStore.recoveryBlocked)throw Error('当前禁止修改来源配置');
    if(typeof folder!=='string'||typeof paused!=='boolean')throw Error('来源暂停参数无效');
    return configWrite(paused?'暂停来源目录':'恢复来源目录',async persist=>{
      const config=configStore.config,previous=config.pausedWatchRoots||[];
      config.pausedWatchRoots=require('./watch-pause').setPausedRoot(previous,folder,paused,(config.rules||[]).flatMap(rule=>rule.sources||[]));
      await persist();
      stable.clear();stableCandidates.clear();archiveStable?.clear();archiveCandidates?.clear();
      sourceMonitor.invalidate();archiveMonitor?.invalidate();contentRecognizer.cancelPrefetch();broadcast();return config;
    });
  });
  handle('schedule', async (_, value) => configWrite('保存整理计划',async persist=>{
    const config = configStore.config;
    config.schedule = validateSchedule(value);
    config.lastScheduleRun = Date.now();
    config.lastScheduleError = '';
    await persist();
    broadcast();
    return config;
  },true));

  handle('preferences', async (_, data) => configWrite('保存应用设置',async persist=>{
    const config = configStore.config;
    if (configStore.recoveryBlocked) throw new Error('历史配置等待恢复，已暂停写入');
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('无效的应用设置');
    if (Object.hasOwn(data, 'theme') && !['system', 'light', 'dark'].includes(data.theme)) throw new Error('无效的外观设置');
    const numericFields = {
      stableSeconds: [1, 300, '文件稳定等待需为 1–300 秒'],
      watchPollSeconds: [1, 60, '监控轮询间隔需为 1–60 秒'],
      retryMaxAttempts: [1, 20, '自动重试上限需为 1–20 次'],
      historyLimit: [50, 2000, '历史每页展示上限需为 50–2000 条'],
      nameLearningThreshold: [20, 80, '相似度阈值需为20–80%'],
      nameLearningMinExamples: [3, 10, '最少需为3–10个确认样本'],
    };
    const syncRoots=Object.hasOwn(data,'syncProtectedRoots')?normalizeRoots(data.syncProtectedRoots):null;
    const numeric = {};
    for (const [key, [min, max, message]] of Object.entries(numericFields)) {
      if (!Object.hasOwn(data, key)) continue;
      const n = Number(data[key]);
      if (!Number.isInteger(n) || n < min || n > max) throw new Error(message);
      numeric[key] = n;
    }
    // Validate everything before modifying state or invoking OS startup changes.
    if (typeof data.startup === 'boolean' && data.startup !== config.startup) {
      if (!config.startupAvailable) throw new Error('请在受支持的打包版中设置登录启动');
      try {
        config.startup = startup.set(app, !!data.startup);
        config.startupStatus=startup.read(app).status||null;
      } catch (error) {
        const state=startup.read(app);config.startup=state.enabled;config.startupStatus=state.status||null;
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
    if (typeof data.nameReviewEnabled==='boolean') config.nameReviewEnabled=data.nameReviewEnabled;
    if (typeof data.nameLearning==='boolean') config.nameLearning=data.nameLearning;
    if (typeof data.versionReviewEnabled==='boolean') config.versionReviewEnabled=data.versionReviewEnabled;
    Object.assign(config, numeric);
    if(syncRoots)config.syncProtectedRoots=syncRoots;
    if (Object.hasOwn(data, 'theme')) {
      config.theme = data.theme;
      nativeTheme.themeSource = data.theme;
    }
    await persist();
    broadcast();
    return config;
  },Object.hasOwn(data||{},'syncProtectedRoots')||Object.hasOwn(data||{},'watchArchive')||Object.hasOwn(data||{},'autoRetry')));

  handle('choose', async () => {
    const result = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] });
    return result.canceled ? null : result.filePaths[0];
  });

  handle('validateKeywords', (_, value) => validateKeywords(value));

  handle('save', async (_, data) => configWrite('保存整理规则',async persist=>{
    const config = configStore.applyRuleUpdate(data);
    stable.clear();
    stableCandidates.clear();
    sourceMonitor.invalidate();
    archiveStable?.clear();
    archiveCandidates?.clear();
    archiveMonitor?.invalidate();
    await persist();
    broadcast();
    return config;
  },true));

  handle('previewExclusions', (_, folder, value) => {
    const canonical = findRuleSource(configStore.config.rules, folder);
    if (!canonical) throw new Error('该目录不在监控列表中');
    return filesystem.previewExclusions(canonical, value);
  });

  handle('saveExclusions', async (_, folder, value) => configWrite('保存来源排除项',async persist=>{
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
    await persist();
    broadcast();
    return config;
  },true));

  handle('process', (_, paths, preview, rules) => {
    if (!Array.isArray(paths) || !paths.every(item => typeof item === 'string' && item)) throw new Error('无效的文件列表');
    return processPaths(paths, preview, rules === 'fallback' || rules === 'archive' ? rules : Boolean(rules));
  });

  handle('cancelTask', (_, id) => fileTasks.cancel(String(id)));

  handle('undoTask', (_, taskId) => {
    if (isQuitting()) throw new Error('应用正在退出，未接收新任务');
    if (configStore.recoveryBlocked) throw new Error('历史配置等待恢复，禁止修改文件或记录');
    return fileTasks.run(async () => {
      const config = configStore.config;
      reportProgress('正在逐项核验并撤销整个任务…', { phase: 'undo', source: '', processed: null, total: null });
      const newlyUndone=[];
      const result = await undoTask(config.history, String(taskId), async item => {if(intersectsProtected(item.target,config.syncProtectedRoots||[])||intersectsProtected(item.source,config.syncProtectedRoots||[])||require('./cloud-files').macCloudProtected(item.target)||require('./cloud-files').macCloudProtected(item.source))throw Error('同步保护目录禁止自动撤销，避免传播删除');const done=await undo(item);newlyUndone.push(done);return done;});
      if (result.undone) {
        config.paused = true;
        await persistUndoHistory(configStore,newlyUndone);
        broadcast();
      }
      return result;
    }, '撤销整个任务');
  });

  handle('undo', (_, id) => {
    if (isQuitting()) throw new Error('应用正在退出，未接收新任务');
    if (configStore.recoveryBlocked) throw new Error('历史配置等待恢复，禁止修改文件或记录');
    return fileTasks.run(async () => {
      const config = configStore.config;
      const index = config.history.findIndex(h => h.id === id);
      if (index < 0) throw new Error('记录已失效');
      if(intersectsProtected(config.history[index].target,config.syncProtectedRoots||[])||intersectsProtected(config.history[index].source,config.syncProtectedRoots||[])||require('./cloud-files').macCloudProtected(config.history[index].target)||require('./cloud-files').macCloudProtected(config.history[index].source))throw Error('同步保护目录禁止自动撤销，避免传播删除');
      reportProgress('正在核验并撤销整理…', { phase: 'undo', source: config.history[index].target, processed: null, total: null });
      config.history[index] = await undo(config.history[index]);
      config.paused = true;
      await persistUndoHistory(configStore,[config.history[index]]);
      broadcast();
      return config.history[index];
    }, '撤销整理');
  });

  handle('renameAttempts',(_,options={})=>require('./rule-state').listRenameAttempts(options));
  handle('copyAttempts',(_,options={})=>require('./rule-state').listCopyAttempts(options));
  handle('abandonCopyAttempt',(_,id)=>{
    if(isQuitting()||configStore.recoveryBlocked)throw Error('当前禁止修改历史记录');
    return fileTasks.run(async()=>{
      require('./rule-state').abandonCopy(String(id));
      configStore.config.paused=true;await configStore.save();broadcast();return true;
    },'人工确认复制登记');
  });
  const appSweep=new(require('./app-sweep-review').AppSweepReview)(path.join(app.getPath('userData'),process.platform==='darwin'?'.shinian-mac-app-sweep.sqlite':'.shinian-app-sweep.sqlite'));
  handle('appSweepCapture',()=>appSweep.capture());
  handle('appSweepReview',()=>appSweep.review());
  handle('appSweepLocate',async(_,token)=>{const file=await appSweep.locate(token);shell.showItemInFolder(file);return true;});
  const appSweepArchive=new(require('./app-sweep-archive').AppSweepArchive)({
    review:appSweep,history:()=>configStore.config.history,saveHistory:()=>configStore.save(),broadcast,progress:reportProgress,
    protectedRoots:()=>syncSettings().syncProtectedRoots,
    privateRoots:()=>[app.getPath('userData'),...(process.platform==='win32'?[process.env.SystemRoot,process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.ProgramData]:process.platform==='darwin'?['/System','/Library']:[]).filter(Boolean)],
    watchRoots:()=>[...(configStore.config.rules||[]).flatMap(r=>r.sources||[]),...require('./organizer').archiveRootsForConfig(configStore.config)]
  });
  handle('appSweepArchivePrepare',async(_,token,confirmed)=>{
    if(confirmed!==true||isQuitting()||configStore.recoveryBlocked)throw Error('必须先明确确认，且恢复中心没有未确认事务');
    await appSweep.assertCandidate(String(token));
    const result=await dialog.showOpenDialog({title:'选择独立同卷的本机应用残留归档目录',properties:['openDirectory']});
    if(result.canceled||!result.filePaths[0])return null;
    return fileTasks.run(()=>appSweepArchive.prepare(String(token),result.filePaths[0],true),'应用残留只读归档预览');
  });
  handle('appSweepArchiveConfirm',(_,planId,confirmed)=>{
    if(confirmed!==true||isQuitting()||configStore.recoveryBlocked)throw Error('必须明确确认，且恢复中心没有未确认事务');
    return fileTasks.run(()=>appSweepArchive.confirm(String(planId),true),'手动应用残留归档');
  });

  const temporaryReview=new(require('./temporary-review').TemporaryReview)({
    protectedRoots:()=>syncSettings().syncProtectedRoots,
    privateRoots:()=>[app.getPath('userData'),...(process.platform==='win32'?[process.env.SystemRoot,process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.ProgramData]:process.platform==='darwin'?['/System','/Library','/Applications']:['/usr','/etc','/var','/proc','/sys','/dev','/boot']).filter(Boolean)],progress:reportProgress
  });
  handle('temporaryReviewScan',async(_,days)=>{
    const valid=require('./temporary-review').daysOf(days);
    const picked=await dialog.showOpenDialog({title:'选择要只读检查的本机下载目录（不递归、不删除）',properties:['openDirectory']});
    if(picked.canceled||!picked.filePaths[0])return null;
    return fileTasks.run(()=>temporaryReview.scan(picked.filePaths[0],valid),'只读检查未完成下载');
  });
  handle('temporaryReviewPage',(_,token,offset)=>temporaryReview.page(String(token),offset));
  handle('temporaryReviewLocate',async(_,token,rowToken)=>{
    const file=await temporaryReview.locate(String(token),String(rowToken));shell.showItemInFolder(file);return true;
  });
  const temporaryArchive=new(require('./temporary-archive').TemporaryArchive)({
    review:temporaryReview,history:()=>configStore.config.history,saveHistory:()=>configStore.save(),broadcast,progress:reportProgress,
    watchRoots:()=>[...(configStore.config.watches||[]),...(configStore.config.rules||[]).flatMap(r=>r.sources||[]),...require('./organizer').archiveRootsForConfig(configStore.config)]
  });
  handle('temporaryArchivePrepare',async(_,token,rowToken,confirmed)=>{
    if(confirmed!==true||isQuitting()||configStore.recoveryBlocked)throw Error('必须明确确认且恢复中心没有阻塞事务');
    await temporaryReview.locate(String(token),String(rowToken));
    const picked=await dialog.showOpenDialog({title:'选择独立同卷的本机下载碎片归档目录（仅预览）',properties:['openDirectory']});
    if(picked.canceled||!picked.filePaths[0])return null;
    return fileTasks.run(()=>temporaryArchive.prepare(String(token),String(rowToken),picked.filePaths[0],true),'下载碎片手动归档预览');
  });
  handle('temporaryArchiveConfirm',(_,planId,confirmed)=>{
    if(confirmed!==true||isQuitting()||configStore.recoveryBlocked)throw Error('必须明确确认且恢复中心没有阻塞事务');
    return fileTasks.run(()=>temporaryArchive.confirm(String(planId),true),'手动归档下载碎片');
  });
  handle('reviewRecycle',(_,options)=>require('./recycle-review').reviewRecycle(options));
  handle('reviewRecycleVolume',async(_,options)=>{
    if(process.platform!=='linux')throw Error('当前平台不支持独立Linux回收站检查');
    require('./recycle-review').parseOptions(options);
    const selection=await dialog.showOpenDialog({title:'选择本机挂载卷的根目录（只读回收站、不删除）',properties:['openDirectory']});
    if(selection.canceled||selection.filePaths.length!==1)return null;
    return require('./linux-volume-trash').reviewSelectedLocalVolume(selection.filePaths[0],options);
  });
  handle('openRecycle',()=>require('./recycle-review').openRecycle());
  handle('undoFinderMetadata',(_,id,index,confirmed)=>{
    if(confirmed!==true||isQuitting()||configStore.recoveryBlocked)throw Error('须明确确认并处于可修改状态');
    return fileTasks.run(async()=>{
      const h=configStore.config.history.find(h=>h.id===String(id)),row=h?.workflowSteps?.find(s=>s.index===Number(index)&&s.status==='completed'&&s.type==='finderMetadata');
      if(!h||h.workflowStatus!=='completed'||!row?.output||row.finderEvidence?.status!=='committed'||row.finderEvidence.eventId!==h.workflowRunId||row.finderUndoAt||row.finderUndoPending||h.replacedAt||h.undoneAt)throw Error('Finder编辑历史不存在或不再有效');
      const saved=getWorkflowJournal().get(h.workflowRunId),original=saved?.evidence?.find(s=>s.index===row.index);
      if(saved?.phase!=='done'||original?.output!==row.output||original?.finderEvidence?.fingerprint!==row.finderEvidence.fingerprint)throw Error('本机动作链登记不一致');
      const roots=[...new Set([...(configStore.config.syncProtectedRoots||[]),...require('./cloud-files').syncRoots()])];
      if(intersectsProtected(row.output,roots)||require('./temporary-files').hasRecoveryPath(row.output))throw Error('同步保护或恢复目录禁止修改');
      row.finderUndoPending=new Date().toISOString();await configStore.save();
      const result=await require('./mac-finder-edit-journal').getFinderEditJournal().undo(row.finderEvidence.eventId,{confirmNative:true,expectedFile:row.output,expectedFingerprint:row.finderEvidence.fingerprint});
      row.finderUndoAt=new Date().toISOString();delete row.finderUndoPending;row.finderUndoEvidence=result;await configStore.save();broadcast();return result;
    },'恢复Finder标签或注释');
  });
  handle('undoHiddenExtension',(_,id,index)=>{
    if(isQuitting()||configStore.recoveryBlocked)throw Error('当前禁止修改历史记录');
    return fileTasks.run(async()=>{
      const h=configStore.config.history.find(h=>h.id===String(id)),row=h?.workflowSteps?.find(s=>s.index===Number(index)&&s.status==='completed'&&s.type==='hiddenExtension');
      if(!h||!row?.hiddenEvidence?.postProof||!row.hiddenIntent||!row.output||row.hiddenUndoAt||h.replacedAt||h.undoneAt||row.hiddenEvidence.before===row.hiddenEvidence.after)throw Error('Finder属性历史不存在、已恢复或不再有效');
      const roots=[...new Set([...(configStore.config.syncProtectedRoots||[]),...require('./cloud-files').syncRoots()])];
      if(intersectsProtected(row.output,roots)||require('./temporary-files').hasRecoveryPath(row.output))throw Error('同步保护或恢复目录禁止修改');
      row.hiddenUndoPending=new Date().toISOString();await configStore.save();
      const {postProof,before,beforePresent,preFingerprint}=row.hiddenEvidence,result=await require('./native-hidden-extension').applyHiddenExtension(row.output,{...postProof,desired:before},{restoreAbsent:!beforePresent,requireExactRevision:true,expectedFingerprint:preFingerprint});
      row.hiddenUndoAt=new Date().toISOString();delete row.hiddenUndoPending;row.hiddenUndoEvidence=result;await configStore.save();broadcast();return result;
    },'恢复Finder扩展名显示属性');
  });
  handle('undoNativeReadonly',(_,id,index,confirmed)=>{
    if(isQuitting()||configStore.recoveryBlocked)throw Error('当前禁止修改历史记录');
    return fileTasks.run(async()=>{
      const h=configStore.config.history.find(h=>h.id===String(id)),row=h?.workflowSteps?.find(s=>s.index===Number(index)&&s.status==='completed'&&s.type==='nativeReadonly');
      if(!h||!row?.nativeEvidence?.postProof||!row.nativeIntent||!row.output||row.nativeUndoAt||h.replacedAt||h.undoneAt||row.nativeEvidence.before===row.nativeEvidence.after)throw Error('系统属性历史不存在、已恢复或不再有效');
      const roots=[...new Set([...(configStore.config.syncProtectedRoots||[]),...require('./cloud-files').syncRoots()])];
      if(intersectsProtected(row.output,roots)||require('./temporary-files').hasRecoveryPath(row.output))throw Error('同步保护或恢复目录禁止修改');
      const {postProof,before}=row.nativeEvidence,macLock=row.nativeIntent.attribute==='macImmutable';
      if(macLock!==(row.nativeEvidence.attribute==='macImmutable'))throw Error('文件属性历史类型不一致');
      if(macLock)return require('./mac-immutable-action').restoreMacImmutableHistory({history:h,row,run:getWorkflowJournal().get(h.workflowRunId),confirmed,save:()=>configStore.save(),broadcast});
      // Durable user-initiated intent precedes the write. A crash leaves the
      // original post-proof and pending record; no automatic repeat.
      row.nativeUndoPending=new Date().toISOString();await configStore.save();
      const result=await require('./native-readonly').applyNativeReadonly(row.output,{...postProof,desired:before},{restoreMode:row.nativeIntent.mode&0o777,requireExactRevision:true});
      row.nativeUndoAt=new Date().toISOString();delete row.nativeUndoPending;row.nativeUndoEvidence=result;await configStore.save();broadcast();return result;
    },'恢复系统只读属性');
  });
  handle('undoLocalMetadata',(_,id,eventId)=>{
    if(isQuitting()||configStore.recoveryBlocked)throw Error('当前禁止修改历史记录');
    return fileTasks.run(async()=>{
      const h=configStore.config.history.find(h=>h.id===String(id)),row=h?.workflowSteps?.find(s=>s.status==='completed'&&s.localMetadata?.eventId===String(eventId));
      if(!h||!row||!row.output||h.replacedAt||h.undoneAt)throw Error('本机元数据历史记录不存在或不再有效');
      const roots=[...new Set([...(configStore.config.syncProtectedRoots||[]),...require('./cloud-files').syncRoots()])];
      if(intersectsProtected(row.output,roots)||require('./temporary-files').hasRecoveryPath(row.output))throw Error('同步保护或恢复目录禁止修改');
      const result=await require('./local-metadata').revertLocalMetadata(row.output,String(eventId));
      row.metadataUndoAt=result.revertedAt;await configStore.save();broadcast();return result;
    },'恢复本机元数据');
  });
  handle('resumeWorkflowWait',(_,id,confirmed)=>{
    if(confirmed!==true||isQuitting()||configStore.recoveryBlocked)throw Error('须人工确认并处于可修改状态');
    return fileTasks.run(async()=>{
      const config=configStore.config,index=config.history.findIndex(h=>h.id===String(id)),h=config.history[index],hash=require('./workflow-schema').ruleHash;
      const rule=config.rules.find(r=>r.id===h?.ruleId);
      if(!h||!rule?.enabled||hash(rule)!==h.workflowPlan?.ruleVersion)throw Error('原规则已修改或禁用，禁止继续旧动作链');
      const roots=syncSettings().syncProtectedRoots,watchRoots=config.watches||[],runner=require('./workflow-runner');
      const policyHash=value=>hash({rules:value.rules||[],destination:value.destination||'',keywords:value.keywords||[],datePolicy:value.datePolicy||{},watchExclusions:value.watchExclusions||{},syncProtectedRoots:value.syncProtectedRoots||[],watchArchive:value.watchArchive!==false});
      const policy=policyHash(config),initialPaused=Boolean(config.paused);
      const stillAllowed=()=>{const current=configStore.config;return !isQuitting()&&!configStore.recoveryBlocked&&!configurationPending(configStore)&&policyHash(current)===policy&&(!current.paused||initialPaused)&&!require('./watch-pause').isPaused(h.source,current.pausedWatchRoots||[]);};
      if((await require('./cloud-files').findOnlineOnly([h.target])).has(h.target))throw Error('仅在线文件禁止继续');
      const result=await runner.runWorkflow(h,{...workflowServices(),protectedRoots:roots,watchRoots,resume:true,stillAllowed});
      config.history[index]=result;await configStore.save();
      if(result.workflowStatus==='steps-completed'){await runner.finalizeWorkflow(result,file=>shell.trashItem(file),roots,stillAllowed);await configStore.save();}
      if(result.workflowStatus==='completed'){
        try{if(result.counterEvidence)require('./sequence-counter').markCounterCompleted(result.counterEvidence);const state=require('./rule-state');state.recordSuccess([result]);state.recordCopyHistory([result]);}catch(error){config.ruleStateWarning='恢复后成功历史已保存，但状态登记异常：'+error.message;}
      }
      broadcast();return result;
    },'人工继续已取消的动作链等待');
  });
  handle('cancelWorkflowWait',(_,id)=>require('./workflow-wait').cancelWait(String(id)));
  handle('workflowRuns',(_,options={})=>listWorkflowRuns(options));
  handle('sftpRecoveryInspect',(_,id,index,confirmed)=>{
    if(confirmed!==true||isQuitting())throw Error('须明确确认只读访问原SFTP服务器');
    if(typeof id!=='string'||!Number.isInteger(index))throw Error('恢复登记参数无效');
    return fileTasks.run(()=>require('./sftp-recovery').inspectRecovery(getWorkflowJournal().get(id),index,webdavProfiles,bytes=>reportProgress('正在只读核验原SFTP远端副本…',{phase:'verification',bytesRead:bytes})),'SFTP中断远端只读核验');
  });

  handle('sftpRecoveryRetry',(_,id,index,confirmed)=>{
    if(confirmed!==true||isQuitting()||configStore.recoveryBlocked||typeof id!=='string'||!Number.isInteger(index))throw Error('须明确授权且恢复中心未阻塞，参数有效');
    return fileTasks.run(async()=>{
      if(isQuitting()||configStore.recoveryBlocked)throw Error('当前禁止重发');
      return require('./sftp-recovery').retryRecovery(getWorkflowJournal(),id,index,webdavProfiles,{
        confirmed:true,protectedRoots:()=>syncSettings().syncProtectedRoots,
        privateRoots:()=>[app.getPath('userData'),...(process.platform==='win32'?[process.env.SystemRoot,process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.ProgramData]:process.platform==='darwin'?['/System','/Library','/Applications']:['/usr','/etc','/var','/proc','/sys','/dev','/boot']).filter(Boolean)],
        progress:bytes=>reportProgress('正在独立重发并核验原SFTP文件…',{phase:'verification',bytesRead:bytes})
      });
    },'人工单次重发原SFTP文件');
  });
  handle('sftpRecoveryRetryInspect',(_,id,index,confirmed)=>{
    if(confirmed!==true||isQuitting()||typeof id!=='string'||!Number.isInteger(index))throw Error('须确认只读核验本次重发登记');
    return fileTasks.run(()=>{
      const journal=getWorkflowJournal(),retry=journal.sftpRetry(id,index);
      if(!retry?.intent)throw Error('本次重发尚无已登记暂存路径');
      return require('./sftp-recovery').inspectRecovery(journal.get(id),index,webdavProfiles,bytes=>reportProgress('正在核验本次重发远端副本…',{phase:'verification',bytesRead:bytes}),retry.intent);
    },'只读核验本次SFTP重发');
  });

  function acknowledgeRun(runId,entryId=null){
    if(isQuitting()||configStore.recoveryBlocked)throw Error('当前禁止修改历史记录');
    return fileTasks.run(async()=>{
      const config=configStore.config;
      if(entryId&&!config.history.some(h=>h.id===entryId&&h.workflowRunId===runId&&['partial','blocked','history-pending','steps-completed'].includes(h.workflowStatus)))throw Error('该动作链不处于可人工确认的状态');
      const journal=getWorkflowJournal(),current=journal.get(runId);
      if(!current)throw Error('动作链登记不存在');
      if(current.phase!=='abandoned')journal.abandon(runId);
      for(const entry of config.history.filter(h=>h.workflowRunId===runId)){
        entry.workflowStatus='abandoned';entry.resolvedAt=new Date().toISOString();entry.resolution='已人工终止后续动作并保留恢复证据，不会重放相同修订';
      }
      config.paused=true;await configStore.save();broadcast();return true;
    },'人工确认动作链');
  }
  handle('acknowledgeWorkflow',(_,id)=>{
    const entry=configStore.config.history.find(h=>h.id===id);
    if(!entry?.workflowRunId)throw Error('动作链记录不存在');return acknowledgeRun(entry.workflowRunId,id);
  });
  handle('acknowledgeWorkflowRun',(_,id)=>acknowledgeRun(String(id)));

  handle('keepDuplicate', (_, id) => {
    const item = configStore.config.history.find(h => h.id === id && h.duplicates?.length && !h.resolvedAt);
    if (!item) throw new Error('重复记录已处理或已失效');
    if(configStore.config.history.some(h=>h.source&&samePath(h.source,item.source)&&require('./retry-policy').openRecovery(h)))throw Error('该文件有未确认恢复事务，请先检查恢复中心');
    return processPaths([item.source], false, item.rules ?? true);
  });

  handle('retryVerification', (_, id) => {
    if(isQuitting()||configStore.recoveryBlocked)throw Error('当前禁止重新处理待办');
    return fileTasks.run(()=>{
      const history=configStore.config.history,item=history.find(h=>h.id===id&&h.verificationPending&&!h.resolvedAt);
      if(!item)throw Error('待办已处理或记录已失效');
      if(history.some(h=>h.source&&samePath(h.source,item.source)&&require('./retry-policy').openRecovery(h)))throw Error('该文件有未确认恢复事务，请先检查恢复中心');
      return processPathsNow([item.source],false,item.rules??!item.verificationPending,true);
    },'重新核验选定待办');
  });
  handle('closeAllPending',()=>{
    if(isQuitting()||configStore.recoveryBlocked)throw Error('当前禁止修改历史');
    return fileTasks.run(async()=>{
      if(isQuitting()||configStore.recoveryBlocked)throw Error('当前禁止修改历史记录');
      const config=configStore.config,old=config.history,r=require('./retry-policy').closeAllPending(old);
      if(r.closedCount){config.history=r.history;try{await configStore.save();}catch(e){config.history=old;throw e;}}
      broadcast();return {closedCount:r.closedCount,sourceCount:r.sourceCount,blocked:r.blocked};
    },'一键关闭可安全关闭的全部待办');
  });
  handle('closeRepeatedPending',()=>{
    if(isQuitting()||configStore.recoveryBlocked)throw Error('当前禁止修改历史');
    return fileTasks.run(async()=>{
      if(isQuitting()||configStore.recoveryBlocked)throw Error('当前禁止修改历史记录');
      const config=configStore.config,old=config.history,r=require('./retry-policy').closeRepeated(old);
      if(r.closedCount){config.history=r.history;try{await configStore.save();}catch(e){config.history=old;throw e;}}
      broadcast();return {closedCount:r.closedCount,sourceCount:r.sourceCount,blocked:r.blocked};
    },'批量关闭三次以上失败待办');
  });
  handle('closeMissingPending',()=>{
    if(isQuitting()||configStore.recoveryBlocked)throw Error('当前禁止修改历史记录');
    return fileTasks.run(async()=>{
      const config=configStore.config,previous=config.history;
      const policy=require('./retry-policy');
      const rows=[...policy.pendingGroups(previous).values()].filter(group=>!group.some(policy.needsRecovery)).map(group=>({target:group[0].source}));
      const presence=await require('./review-presence').reviewPresence(rows,{roots:nameReview.roots()});
      const missing=rows.filter(r=>presence.byPath.get(pathKey(r.target))==='missing');
      const confirmed=await require('./review-presence').reviewPresence(missing,{roots:nameReview.roots()});
      if(isQuitting()||configStore.recoveryBlocked||config.history!==previous)throw Error('历史记录已变化，请刷新');
      const accepted=new Set(missing.filter(r=>confirmed.byPath.get(pathKey(r.target))==='missing').map(r=>pathKey(r.target)));
      const updated=policy.closeMissing(previous,accepted);
      if(updated.closedCount){config.history=updated.history;try{await configStore.save();}catch(e){config.history=previous;throw e;}broadcast();}
      return {closed:updated.closedCount,unknown:presence.unknownCount,blocked:updated.blocked};
    },'清理已不存在文件的待办记录');
  });
  handle('deleteExhaustedRetry', (_, id) => {
    if (isQuitting()) throw new Error('应用正在退出，未接收新任务');
    if (configStore.recoveryBlocked) throw new Error('历史配置等待恢复，禁止修改文件或记录');
    return fileTasks.run(async () => {
      if (isQuitting() || configStore.recoveryBlocked) throw Error('当前禁止修改历史记录');
      const config = configStore.config;
      const previous = config.history;
      const {history,status,closedCount} = deleteExhausted(previous, id);
      if (status === 'closed') {
        config.history = history;
        try {
          await configStore.save();
        } catch (error) {
          config.history = previous;
          throw error;
        }
      }
      // Also refresh a stale UI on no-op; no persistence or file action needed.
      broadcast();
      return {status,closedCount};
    }, '关闭重试待办');
  });

  handle('retryPending', () => {
    if (isQuitting()) throw new Error('应用正在退出，未接收新任务');
    if (configStore.recoveryBlocked) throw new Error('历史配置等待恢复，禁止修改文件或记录');
    if (retryPendingTask) return retryPendingTask;
    retryPendingTask = fileTasks.run(async () => {
      // Re-read on execution: tasks ahead of this one may already resolve entries.
      const pending = require('./retry-policy').manualPending(configStore.config.history);
      if (!pending.length) return [];
      return processPathsNow(
        pending.map(item => item.source),
        false,
        new Map(pending.map(item => [item.source, item.rules??!item.verificationPending])),true,
      );
    }, '重新处理待办', { scope: '可重试待办（跳过三次以上失败及需恢复的事务）' }).finally(() => {
      retryPendingTask = null;
    });
    return retryPendingTask;
  });

  handle('scan', (_, preview, ruleId = null) => scanPaths(preview, ruleId));
  handle('pickFile', async (_, kind = 'file') => {
    if (!['file', 'directory'].includes(kind)) throw new Error('无效的诊断对象类型');
    const result = await dialog.showOpenDialog({ properties: [kind === 'directory' ? 'openDirectory' : 'openFile'] });
    return result.canceled ? null : result.filePaths[0];
  });
  handle('diagnose', (_, filePath, ruleId = null) => diagnose(
    filePath,
    configStore.config,
    file => contentRecognizer.text(file),
    ruleId,
  ));
  handle('conditionDraft', (_, rule) => legacyConditionTree(rule));
  handle('recoveryPrepare', async (_, id, candidateKey) => {
    const result = await dialog.showOpenDialog({ title: '选择新副本保存位置', properties: ['openDirectory'] });
    if (result.canceled || !result.filePaths[0]) return null;
    return prepareRecoveryCopy(String(id), candidateKey, result.filePaths[0],nameReview.roots());
  });
  handle('recoveryConfirm', (_, token) => confirmRecoveryCopy(String(token),nameReview.roots()));
  // Independent history access is read-only even when the live config is
  // blocked. Export is a new user-selected file and never replaces history.
  handle('historyArchiveStatus',()=>configStore.historyArchiveCall('status'));
  handle('historyArchivePage',(_,id,offset=0,options)=>configStore.historyArchiveCall('page',[Number(id),offset,options]));
  handle('historyArchiveExport',async(_,id)=>{
    if(isQuitting())throw Error('应用正在退出');
    const generation=Number(id);if(!Number.isSafeInteger(generation)||generation<1)throw Error('历史备份批次无效');
    const selected=await dialog.showSaveDialog({title:'导出独立历史备份（不覆盖现有文件）',defaultPath:'拾年历史备份-'+generation+'.json',filters:[{name:'完整历史备份',extensions:['json']}]});
    if(selected.canceled||!selected.filePath)return null;
    return fileTasks.run(async()=>{
      const snapshot=await configStore.historyArchiveCall('exportData',[generation]),data=Buffer.from(snapshot.text);
      const safety=require('./verified-copy'),exact=require('./exact-stat'),identity=require('./safe-install'),root=await safety.checkedParent(selected.filePath),handle=await fs.open(selected.filePath,'wx+',0o600);
      try{const created=await exact.handleStatExact(handle);await safety.recheck(root);if(!created.isFile()||!identity.sameIdentity(created,await exact.lstatExact(selected.filePath)))throw Error('导出目标身份变化，未写入');await handle.writeFile(data);await handle.sync();const written=await exact.handleStatExact(handle),actual=Buffer.alloc(data.length);let got=0;while(got<actual.length){const {bytesRead}=await handle.read(actual,got,actual.length-got,got);if(!bytesRead)break;got+=bytesRead;}await safety.recheck(root);if(got!==data.length||!actual.equals(data)||!identity.sameRevision(written,await exact.handleStatExact(handle))||!identity.sameRevision(written,await exact.lstatExact(selected.filePath)))throw Error('导出字节或路径核验失败，请保留原备份');}finally{await handle.close();}
      return {file:selected.filePath,count:snapshot.count,generation:snapshot.generation,digest:snapshot.digest};
    },'导出已确认的独立历史备份',{allowFrozenRead:true});
  });
  handle('recoveryList', (_, options = {}) => listRecoveryTransactions({...options,protectedRoots:nameReview.roots()}));
  handle('recoveryInspect', (_, id, options) => inspectRecoveryTransaction(String(id), {...options,protectedRoots:nameReview.roots()}));
  handle('recoveryDismissAbsent',(_,id)=>{
    if(isQuitting()||configStore.recoveryBlocked)throw Error('当前禁止关闭恢复记录');
    return fileTasks.run(()=>require('./recovery-registry').dismissAbsentRecovery(String(id),nameReview.roots()),'移除失效恢复记录');
  });
  handle('recoveryCleanupPreview',(_,id)=>{
    if(isQuitting()||configStore.recoveryBlocked)return {eligible:false,folders:[],reason:'当前禁止清理恢复目录，保留全部数据。'};
    return require('./recovery-registry').previewEmptyRecovery(String(id),nameReview.roots());
  });
  handle('recoveryCleanupEmpty',(_,id)=>{
    if(isQuitting()||configStore.recoveryBlocked)throw Error('当前禁止清理恢复目录');
    return fileTasks.run(()=>require('./recovery-registry').cleanupEmptyRecovery(String(id),nameReview.roots()),'核验并清理已登记空暂存目录');
  });
  handle('recoveryCustodyPrepare',async(_,id,action)=>{
    if(isQuitting()||configStore.recoveryBlocked)throw Error('当前禁止独立保管移交');
    const selected=await dialog.showOpenDialog({title:'选择同源卷独立保留目录（不删除文件）',properties:['openDirectory']});
    if(selected.canceled||!selected.filePaths[0])return null;
    if(isQuitting()||configStore.recoveryBlocked)throw Error('当前禁止独立保管移交');
    return fileTasks.run(()=>require('./recovery-registry').prepareCustodyAction(String(id),selected.filePaths[0],action,nameReview.roots()),'核验独立保管移交');
  });
  handle('recoveryCustodyConfirm',(_,token,action,confirmed,evidence)=>{
    if(isQuitting()||configStore.recoveryBlocked||confirmed!==true)throw Error('当前禁止独立保管移交');
    return fileTasks.run(()=>require('./recovery-registry').confirmCustodyAction(String(token),action,true,evidence,nameReview.roots()),'执行明确确认的保管移交或仅补记回执');
  });
  handle('recoveryStageRelocationPrepare',async(_,id)=>{
    if(isQuitting()||configStore.recoveryBlocked)throw Error('当前禁止生成暂存移交');
    const selected=await dialog.showOpenDialog({title:'选择同卷独立保留目录（不删除原件）',properties:['openDirectory']});
    if(selected.canceled||!selected.filePaths[0])return null;
    if(isQuitting()||configStore.recoveryBlocked)throw Error('当前禁止生成暂存移交');
    return fileTasks.run(()=>require('./recovery-registry').prepareGeneratedStageRelocation(String(id),selected.filePaths[0],configStore.config.history||[],nameReview.roots()),'核验生成暂存及同卷保留位置');
  });
  handle('recoveryStageRelocationConfirm',(_,token,confirmed)=>{
    if(isQuitting()||configStore.recoveryBlocked||confirmed!==true)throw Error('当前禁止生成暂存移交');
    return fileTasks.run(()=>require('./recovery-registry').confirmGeneratedStageRelocation(String(token),true,configStore.config.history||[],nameReview.roots()),'明确移交完整生成目录，不删除负载');
  });
  handle('recoveryStageReceiptConfirm',(_,id,confirmed)=>{if(isQuitting()||configStore.recoveryBlocked||confirmed!==true)throw Error('当前禁止补记生成暂存移交回执');return fileTasks.run(()=>require('./recovery-registry').confirmStageRelocationReceipt(String(id),true,nameReview.roots()),'核验并补记已移交目录回执，不移动文件');});
  handle('recoveryExportReceiptConfirm',(_,id,confirmed)=>{if(isQuitting()||configStore.recoveryBlocked||confirmed!==true)throw Error('当前禁止补记独立另存回执');return fileTasks.run(()=>require('./recovery-registry').confirmRelocatedExportReceipt(String(id),true,nameReview.roots()),'仅核验并补记独立另存回执');});
  handle('recoveryOpen', async (_, id) => {
    // Renderer sends only the registered UUID; never accepts an arbitrary folder.
    const folder = await resolveRecoveryFolder(String(id),nameReview.roots());
    const error = await shell.openPath(folder);
    if (error) throw new Error(error);
    return true;
  });
  handle('autoSyncList',()=>autoSyncJobs.list());
  handle('autoSyncAdd',(_,interval,confirmed,includeEmptyFolders=false)=>{
    if(isQuitting()||configStore.recoveryBlocked||!syncChoices.source||!syncChoices.target)throw Error('当前不可授权自动同步，请明确选择来源与目标');
    const {source,target}=syncChoices;return fileTasks.run(()=>autoSyncJobs.add(source,target,interval,confirmed,includeEmptyFolders),'授权仅新增自动同步');
  });
  handle('autoSyncToggle',(_,id,enabled)=>{if(isQuitting()||configStore.recoveryBlocked)throw Error('当前不可修改自动同步');return autoSyncJobs.toggle(String(id),enabled);});
  handle('autoSyncRemove',(_,id)=>{if(isQuitting()||configStore.recoveryBlocked)throw Error('当前不可修改自动同步');return autoSyncJobs.remove(String(id));});
  handle('autoSyncRunSoon',(_,id)=>{if(isQuitting()||configStore.recoveryBlocked)throw Error('当前不可修改自动同步');const jobs=autoSyncJobs.runSoon(String(id));autoSyncJobs.tick().catch(error=>runtimeLog?.write('error','files.auto-sync',error));return jobs;});
  handle('incrementalSyncChoose',async(_,kind)=>{
    if(!['source','target'].includes(kind))throw Error('无效的增量同步目录类型');
    const pick=await dialog.showOpenDialog({title:kind==='source'?'选择增量同步来源（保留全部源件）':'选择增量同步目标',properties:['openDirectory']});
    if(pick.canceled||!pick.filePaths[0])return null;
    syncChoices[kind]=pick.filePaths[0];incrementalSync.plan=null;incrementalSync.conflictPlan=null;return syncChoices[kind];
  });
  handle('incrementalSyncPreview',(_,overwriteManaged,includeEmptyFolders=false)=>{
    if(!syncChoices.source||!syncChoices.target)throw Error('请先选择来源和目标目录');
    return fileTasks.run(()=>incrementalSync.preview(syncChoices.source,syncChoices.target,overwriteManaged===true,includeEmptyFolders===true),'增量同步预览');
  });
  handle('incrementalSyncPage',(_,token,offset)=>incrementalSync.page(String(token),offset));
  handle('incrementalConflictPrepare',(_,token,relative)=>{
    if(isQuitting()||configStore.recoveryBlocked)throw Error('当前禁止执行文件整理');
    return fileTasks.run(()=>incrementalSync.prepareConflict(String(token),String(relative)),'同步冲突另存预览');
  });
  handle('incrementalConflictConfirm',(_,token,confirmed)=>{
    if(confirmed!==true||isQuitting()||configStore.recoveryBlocked)throw Error('当前禁止执行文件整理，须明确确认');
    return fileTasks.run(()=>incrementalSync.confirmConflict(String(token),fileTasks.current,true),'手动保留同步冲突双方');
  });
  handle('incrementalSyncConfirm',(_,token)=>{
    if(isQuitting()||configStore.recoveryBlocked)throw Error('当前禁止执行文件整理');
    return fileTasks.run(()=>incrementalSync.confirm(String(token),fileTasks.current),'确认本地增量同步');
  });
  handle('ruleSyncExport',async()=>{
    if(isQuitting()||configStore.recoveryBlocked)throw Error('当前禁止修改规则状态');
    const result=await dialog.showSaveDialog({title:'保存新的规则同步快照（不覆盖旧文件）',defaultPath:'shinian-rules-sync-'+Date.now()+'.json',filters:[{name:'规则同步快照',extensions:['json']}]});
    if(result.canceled||!result.filePath)return null;
    const selection=await require('./rule-sync').prepareExportPath(result.filePath);
    return fileTasks.run(async()=>{
      const cfg=configStore.config,previous=cfg.ruleSync,hash=require('./workflow-schema').ruleHash,original=hash(cfg.rules),originalSync=hash(previous||{}),output=await require('./rule-sync').exportSnapshot(result.filePath,cfg.rules,previous,selection);
      if(configStore.config!==cfg||hash(cfg.rules)!==original||hash(cfg.ruleSync||{})!==originalSync)throw Error('快照已保存，但本机规则在导出期间变化；请重新导出以更新同步状态');
      cfg.ruleSync=output.sync;try{await configStore.save();}catch(error){cfg.ruleSync=previous;throw Error('快照已保存，规则同步状态保存失败：'+error.message);}broadcast();return {file:result.filePath,state:cfg};
    },'导出规则同步快照');
  });
  handle('ruleSyncPreview',async()=>{
    const pick=await dialog.showOpenDialog({title:'选择规则同步快照（只读预览）',properties:['openFile'],filters:[{name:'规则同步快照',extensions:['json']}]});
    if(pick.canceled||!pick.filePaths[0])return null;
    return ruleSyncSession.preview(pick.filePaths[0],configStore.config.rules,configStore.config.ruleSync);
  });
  handle('ruleSyncConfirm',(_,token,choices)=>{
    if(isQuitting()||configStore.recoveryBlocked)throw Error('当前禁止修改规则状态');
    return configWrite('确认规则同步',async persist=>{
      const previous=configStore.config,hash=require('./workflow-schema').ruleHash,original=hash(previous.rules),originalSync=hash(previous.ruleSync||{}),merged=await ruleSyncSession.confirm(String(token),choices||{},previous.rules,previous.ruleSync);
      if(configStore.config!==previous||hash(previous.rules)!==original||hash(previous.ruleSync||{})!==originalSync)throw Error('确认期间本机规则变化，请重新预览');
      const next=configStore.applyRuleUpdate({rules:merged.rules});next.ruleSync=merged.sync;
      await persist();
      stable.clear();stableCandidates.clear();sourceMonitor.invalidate();archiveStable?.clear();archiveCandidates?.clear();archiveMonitor?.invalidate();contentRecognizer.cancelPrefetch();broadcast();return next;
    });
  });
  handle('exportRules', async () => {
    const result = await dialog.showSaveDialog({
      defaultPath: 'shinian-rules.json',
      filters: [{ name: '拾年规则配置', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) return null;
    await fs.writeFile(result.filePath, JSON.stringify({ version: 1, rules: configStore.config.rules }, null, 2), 'utf8');
    return result.filePath;
  });
  handle('importRules', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: '拾年规则配置', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const raw = JSON.parse(await fs.readFile(result.filePaths[0], 'utf8'));
    const list = Array.isArray(raw) ? raw : raw?.rules;
    if (!Array.isArray(list)) throw new Error('无效的规则文件格式');
    let strippedScripts = 0, disabledDesktopRules=0;
    const imported = migrateSources(list, []).map(rule => {
      const scriptSteps=Array.isArray(rule.workflow)?rule.workflow.filter(step=>['script','javascript','appleScript','macShortcut','automator','openWith','finderMetadata'].includes(step?.type)).length:0;
      if (rule.script) strippedScripts++;
      strippedScripts+=scriptSteps;
      const desktopSteps=Array.isArray(rule.workflow)&&rule.workflow.some(step=>['openDefault','reveal','webdav','sftp','ftps','nativeReadonly','hiddenExtension','mediaLibrary'].includes(step?.type));
      if(desktopSteps)disabledDesktopRules++;
      const workflow=scriptSteps?rule.workflow.filter(step=>!['script','javascript','appleScript','macShortcut','automator','openWith','finderMetadata'].includes(step?.type)):rule.workflow;
      return validateRuleRegex({
        ...rule,
        id: randomUUID(),
        name: String(rule.name || '导入规则').slice(0, 80),
        script: '',
        ...(scriptSteps?{enabled:false,workflowVersion:workflow.length?1:null,workflow:workflow.length?workflow:null}:{}),
        ...(desktopSteps?{enabled:false}:{}),
        keywords: validateKeywords(rule.keywords ?? []),
      });
    });
    return configWrite('导入整理规则',async persist=>{
    const config = configStore.applyRuleUpdate({rules:[...configStore.config.rules,...imported]});
    config.watches = watchedFolders(config.rules);
    stable.clear();
    stableCandidates.clear();
    sourceMonitor.invalidate();
    archiveStable?.clear();
    archiveCandidates?.clear();
    archiveMonitor?.invalidate();
    await persist();
    broadcast();
    return { count: imported.length, strippedScripts,disabledDesktopRules, state: config };
    });
  });
  handle('show', showMain);
  handle('openUserData', () => shell.openPath(app.getPath('userData')));
  handle('openRuntimeLogs', () => shell.openPath(runtimeLog.directory));
  handle('open', (_, p) => shell.showItemInFolder(p));
  handle('renameHistoryTarget', (_, id, newName) => {
    if (isQuitting()) throw new Error('应用正在退出，未接收新任务');
    if (configStore.recoveryBlocked) throw new Error('历史配置等待恢复，禁止修改文件或记录');
    return fileTasks.run(async () => {
      const record=configStore.config.history.find(h=>h.id===id);
      if(record?.target&&(intersectsProtected(record.target,configStore.config.syncProtectedRoots||[])||require('./cloud-files').macCloudProtected(record.target)))throw Error('同步保护目录禁止自动重命名，先核对同步状态');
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
  handle('renameBatch', (_, entries) => {
    if (isQuitting()) throw new Error('应用正在退出，未接收新任务');
    if (configStore.recoveryBlocked) throw new Error('历史配置等待恢复，禁止修改文件或记录');
    if (!Array.isArray(entries)) throw new Error('无效的重命名列表');
    return fileTasks.run(async () => {
      if(entries.some(e=>{const h=configStore.config.history.find(r=>r.id===e.id);return h?.target&&(intersectsProtected(h.target,configStore.config.syncProtectedRoots||[])||require('./cloud-files').macCloudProtected(h.target))}))throw Error('同步保护目录禁止批量重命名，先核对同步状态');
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
