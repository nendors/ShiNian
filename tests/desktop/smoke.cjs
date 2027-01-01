// Desktop smoke check. Run via Electron with ELECTRON_RUN_AS_NODE removed.
const { app, BrowserWindow, shell, dialog }=require('electron');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const appRoot=process.env.SHI_NIAN_TEST_APP||path.resolve(__dirname,'../..');
const fromApp=file=>require(path.join(appRoot,'src/main',file));
const folder=process.env.SHI_NIAN_SMOKE_DIR||path.join(os.tmpdir(),`shinian-smoke-${process.pid}`);
require('node:fs').mkdirSync(folder,{recursive:true});
// Keep app-private profile separate from synthetic user files, as on desktop.
const profile=path.join(folder,'profile');require('node:fs').mkdirSync(profile,{recursive:true});
app.setPath('userData',profile);
const retired=[];
shell.trashItem=require('./fixture-trash.cjs').fixtureTrash(folder,retired);
const errors=[];
app.on('web-contents-created',(_,contents)=>{
  contents.on('preload-error',(_,file,error)=>errors.push(`${file}: ${error.message}`));
  contents.on('console-message',event=>{if(event.level==='error')errors.push(event.message);});
  contents.on('did-fail-load',(_,code,message)=>errors.push(`${code}: ${message}`));
});
fromApp('index');
app.whenReady().then(async()=>{
  try{
    for(let n=0;n<100;n++){
      if(BrowserWindow.getAllWindows().length===1&&BrowserWindow.getAllWindows().every(w=>!w.webContents.isLoading()))break;
      await new Promise(r=>setTimeout(r,100));
    }
    const [main, extraWindow] = BrowserWindow.getAllWindows();
    if (!main || extraWindow || !main.webContents.getURL().endsWith('index.html')) {
      throw new Error('应仅创建工作台窗口');
    }
    // The smoke fixture intentionally runs many independent moves in one profile.
    // Use the same explicit user-facing handoff, not an enlarged or reset capacity ledger.
    let fixtureHandoffCount=0;
    async function retainFixtureCustody(limit=4,required=false){
      const directory=path.join(folder,'fixture-custody-retention');await fs.mkdir(directory,{recursive:true});
      const inside=file=>{const r=typeof file==='string'&&path.relative(folder,file);return typeof r==='string'&&r!==''&&r!=='..'&&!r.startsWith('..'+path.sep)&&!path.isAbsolute(r);};
      const picker=dialog.showOpenDialog;let cursor=null,released=0;
      try{
        dialog.showOpenDialog=async()=>({canceled:false,filePaths:[directory]});
        do{
          const page=await main.webContents.executeJavaScript('api.recoveryList('+JSON.stringify({limit:100,cursor})+')');cursor=page.nextCursor;
          for(const row of page.transactions||[]){
            if(released>=limit)break;
            const privateFile=row.locations?.quarantined?.file,publicFile=row.locations?.target?.file;
            if(row.operation!=='native-move'||row.phase!=='custody-retained'||row.handoff||row.locations?.quarantined?.status!=='present'||!inside(privateFile)||!inside(publicFile))continue;
            const detail=await main.webContents.executeJavaScript('api.recoveryInspect('+JSON.stringify(row.id)+')'),action=detail.custodyHandoffActions?.find(x=>x.kind==='single');
            if(!action)continue;
            const before=await fs.lstat(privateFile,{bigint:true}),hash=await fromApp('filesystem').fingerprint(privateFile),publicPresent=await fs.stat(publicFile).then(st=>st.isFile(),()=>false),publicHash=publicPresent?await fromApp('filesystem').fingerprint(publicFile):null;
            const plan=await main.webContents.executeJavaScript('api.recoveryCustodyPrepare('+JSON.stringify(row.id)+','+JSON.stringify(action)+')');
            if(!plan?.noDelete||plan.source!==privateFile||path.dirname(plan.target)!==directory)throw Error('Smoke custody preflight did not bind synthetic object and directory');
            const done=await main.webContents.executeJavaScript('api.recoveryCustodyConfirm('+JSON.stringify(plan.token)+','+JSON.stringify(action)+',true)');
            const after=await fs.lstat(done.file,{bigint:true});
            if(!done.capacityReleased||done.completeCleanup!==false||done.file!==plan.target||before.ino!==after.ino||before.dev!==after.dev||await fromApp('filesystem').fingerprint(done.file)!==hash||await fs.stat(privateFile).then(()=>true,()=>false)||publicPresent&&await fromApp('filesystem').fingerprint(publicFile)!==publicHash)throw Error('Real smoke custody handoff lost data or did not confirm exact capacity receipt');
            const state=await main.webContents.executeJavaScript('api.recoveryInspect('+JSON.stringify(row.id)+')');
            if(state.handoff?.capacityStatus!=='released'||state.handoff.destination!==done.file)throw Error('Real smoke custody receipt not recorded');
            released++;
          }
        }while(cursor&&released<limit);
      }finally{dialog.showOpenDialog=picker;}
      console.log('REAL IPC SYNTHETIC CUSTODY HANDOFF PRESERVED BYTES AND CAPACITY RECEIPT PASS '+released);
      fixtureHandoffCount+=released;if(required&&!fixtureHandoffCount)throw Error('Smoke fixture has no eligible genuine retained object to hand off');
    }
    main.close();
    if(main.isDestroyed()||main.isVisible())throw new Error('关闭工作台应隐藏而不是销毁');
    await main.webContents.executeJavaScript('api.show()');
    if(!main.isVisible())throw new Error('隐藏后工作台应能够恢复');
    const result=await main.webContents.executeJavaScript(`(async()=>{
      if(!window.api)throw new Error('preload API 未加载');
      const s=await api.state(); await api.save({...s,keywords:['发票','合同']});
      await api.preferences({theme:'dark',startup:false});
      await new Promise(r=>setTimeout(r,100));
      if(document.documentElement.dataset.theme!=='dark')throw new Error('深色模式未生效');
      await api.preferences({theme:'light',startup:false});
      await new Promise(r=>setTimeout(r,100));
      if(document.documentElement.dataset.theme!=='light')throw new Error('浅色模式未生效');
      await api.preferences({theme:'system',startup:false});
      if(!s.tagsAvailable&&!document.getElementById('finderTags').hidden)throw new Error('非 macOS 环境不应启用 Finder 标签');
      const archiveDirectory=${JSON.stringify(folder.replace(/\\/g,'/'))}+'/archive';
      await api.save({...await api.state(),destination:archiveDirectory,keywords:['发票=票据|invoice','合同'],rules:(await api.state()).rules.map(r=>({...r,keywords:[{name:'发票',aliases:['票据','invoice']},{name:'合同',aliases:[]}]}))});
      const tick=()=>new Promise(r=>setTimeout(r,20));
      const waitFor=async(predicate,reason)=>{const until=performance.now()+2000;while(!predicate()&&performance.now()<until)await tick();if(!predicate())throw Error(reason);};
      const setVal=(el,v)=>{const proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:el.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(el,v);el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));};
      document.querySelector('[data-tab="rules"]').click();await tick();document.querySelector('#ruleList .rule-card .rule-card-footer .rule-btn-group:last-child button:nth-last-child(2)').click();await tick();
      if(!document.getElementById('keywordSummary').textContent.includes('2 个同义词'))throw new Error('分类摘要未显示同义词数量');
      if(!document.getElementById('manageKeywords').closest('#ruleForm'))throw new Error('关键词应只属于工作台');
      document.getElementById('manageKeywords').click();await waitFor(()=>document.getElementById('keywordDialog').open&&document.querySelectorAll('.keyword-edit-row').length===2,'分类编辑列表未正确加载');
      const nameBounds=document.querySelector('.keyword-edit-row input').getBoundingClientRect(),aliasBounds=document.querySelector('.keyword-edit-row textarea').getBoundingClientRect();if(Math.abs(nameBounds.width-aliasBounds.width)>1||Math.abs(nameBounds.height-aliasBounds.height)>1||Math.abs(nameBounds.top-aliasBounds.top)>1)throw new Error('分类名和同义词输入框应等宽等高并对齐');
      document.getElementById('addKeyword').click();await tick();
      let row=document.querySelector('.keyword-edit-row:last-child');setVal(row.querySelector('input'),'资料');setVal(row.querySelector('textarea'),'文件，document');await tick();
      row.querySelector('button').click();await tick();
      if(document.querySelectorAll('.keyword-edit-row')[1].querySelector('input').value!=='资料')throw new Error('分类顺序未调整');
      setVal(document.getElementById('keywordSearch'),'document');await tick();
      if(document.querySelectorAll('.keyword-edit-row:not([hidden])').length!==1)throw new Error('同义词搜索失败');
      await api.preferences({theme:'system',startup:false});
      if(document.querySelector('.keyword-edit-row input').value!=='资料')throw new Error('后台刷新覆盖了草稿');
      setVal(document.getElementById('keywordSearch'),'');await tick();
      document.querySelectorAll('.keyword-edit-row')[1].querySelector('button:last-child').click();await tick();
      document.getElementById('keywordBulk').open=true;await new Promise(r=>setTimeout(r,50));
      setVal(document.getElementById('keywords'),'发票=票据|invoice\\n合同=协议|contract');await tick();document.getElementById('importKeywords').click();await tick();
      const firstName=document.querySelector('.keyword-edit-row input');setVal(firstName,'/');await tick();document.getElementById('saveKeywords').click();
      for(let n=0;n<100&&!document.getElementById('keywordError').textContent;n++)await new Promise(r=>setTimeout(r,20));
      if(!document.getElementById('keywordError').textContent||!document.getElementById('keywordDialog').open||!document.querySelector('.keyword-row-actions button').disabled)throw new Error('无效分类应保留草稿与排序边界');
      setVal(firstName,'发票');await tick();document.getElementById('saveKeywords').click();
      for(let n=0;n<100&&document.getElementById('keywordDialog').open;n++)await new Promise(r=>setTimeout(r,20));
      if(document.getElementById('keywordDialog').open||!document.getElementById('keywordSummary').textContent.includes('2 个同义词'))throw new Error('分类草稿未保存');
      document.getElementById('manageKeywords').click();await waitFor(()=>document.getElementById('keywordDialog').open&&document.querySelectorAll('.keyword-edit-row').length===2,'重新打开分类编辑列表未正确加载');document.getElementById('keywordBulk').open=true;await new Promise(r=>setTimeout(r,30));setVal(document.getElementById('keywords'),Array.from({length:55},(_,n)=>'分类'+n+'=别名'+n).join('，'));await tick();document.getElementById('importKeywords').click();await tick();
      if(document.querySelectorAll('.keyword-edit-row').length!==20)throw new Error('长分类配置应分页展示');document.querySelector('#keywordPager button:last-child').click();await tick();if(document.querySelector('.keyword-edit-row input').value!=='分类20')throw new Error('分类翻页失败');
      setVal(document.getElementById('keywordSearch'),'别名54');await tick();if(document.querySelectorAll('.keyword-edit-row').length!==1||document.querySelector('.keyword-edit-row input').value!=='分类54')throw new Error('分页搜索应覆盖所有分类');
      document.getElementById('cancelKeywords').click();await tick();
      document.getElementById('ruleForm').requestSubmit();for(let n=0;n<100&&document.getElementById('editor').open;n++)await new Promise(r=>setTimeout(r,20));
      if((await api.state()).rules[0].keywords[1].aliases[1]!=='contract')throw new Error('规则分类未保存');
      if((await api.state()).keywords.length!==2)throw new Error('取消不应保存分类');
      if(document.getElementById('watchList')||document.getElementById('addWatch'))throw new Error('不应在工作台保留独立监控目录管理');
      if(!document.querySelector('#overview .activity-heatmap')||document.querySelector('#history .activity-heatmap'))throw new Error('任务活跃度应只显示在工作台');
      if(document.querySelectorAll('#overview .workspace-metrics .metric').length!==4)throw new Error('工作台需显示四项真实统计（含待办）');
      if(document.getElementById('ruleForm').elements.destination.closest('details'))throw new Error('规则目录设置应直接显示');
      document.querySelector('[data-tab="rules"]').click();await tick();
      document.getElementById('newRule').click();await tick();
      if(!document.getElementById('editor').open)throw new Error('规则编辑器未打开');
      if(document.getElementById('ruleAdvanced').open)throw new Error('新规则应折叠高级设置');
      const suffix=document.querySelector('#editor input[name=cleanNumberSuffix]');if(!suffix?.checked||suffix.closest('details')||!suffix.getClientRects().length)throw new Error('新规则须在常用选项直接显示默认安全编号清理');
      document.getElementById('cancelEdit').click();await tick();
      document.querySelector('[data-tab="history"]').click();await tick();
      document.querySelector('.filter-pill[data-filter="review"]').click();await tick();
      if(!document.getElementById('historyList').textContent.includes('暂无'))throw new Error('活动筛选未显示空状态');
      document.querySelector('[data-tab="overview"]').click();await tick();
      return {keywords:(await api.state()).keywords,drop:!!document.getElementById('drop'),rules:document.getElementById('ruleList').children.length};
    })().catch(error=>{console.error(error.stack);throw error;})`);
    if(errors.length)throw new Error(errors.join('\n'));
    // Exercise real IPC with disk-backed Files, including two concurrent drops.
    const legacySource=path.join(folder,'invoice-2018年.doc'),textSource=path.join(folder,'plain.txt');
    await fs.writeFile(legacySource,'legacy fixture bytes');await fs.writeFile(textSource,'different plain file contents');
    const exactNative=await fs.lstat(textSource,{bigint:true}),exactService=await fromApp('filesystem').lstat(textSource);
    if(exactService.inoExact!==String(exactNative.ino)||exactService.devExact!==String(exactNative.dev)||exactService.mtimeNsExact!==String(exactNative.mtimeNs))throw new Error('Actual Electron filesystem worker lost precise NTFS identity');
    const learningIdentity=fromApp('name-review').learningIdentity,learnA={...exactService,ino:9007199254740992,inoExact:'9007199254740992',birthtimeNsExact:'1700000000000000000'},learnB={...learnA,inoExact:'9007199254740993'};
    if(!learningIdentity(exactService)||learningIdentity(learnA).id===learningIdentity(learnB).id||learningIdentity(learnA).legacyId!==learningIdentity(learnB).legacyId)throw Error('Actual packaged name learning must distinguish adjacent 64-bit IDs without duplicating rounded legacy samples');
    console.log('ACTUAL EXACT LEARNING IDENTITY PASS');
    await main.webContents.executeJavaScript(`(async()=>{for(const id of ['smokeLegacy','smokeText']){const input=document.createElement('input');input.type='file';input.id=id;input.hidden=true;document.body.append(input);}window.smokeQueued=false;api.onTasks(value=>{if(value.waiting>0)window.smokeQueued=true;});})()`);
    main.webContents.debugger.attach('1.3');
    try{
      const {root}=await main.webContents.debugger.sendCommand('DOM.getDocument');
      for(const [selector,file]of [['#smokeLegacy',legacySource],['#smokeText',textSource]]){const {nodeId}=await main.webContents.debugger.sendCommand('DOM.querySelector',{nodeId:root.nodeId,selector});await main.webContents.debugger.sendCommand('DOM.setFileInputFiles',{nodeId,files:[file]});}
      const beforeDate=(await fs.stat(legacySource)).birthtimeMs;
      const previewDate=await main.webContents.executeJavaScript("api.process(Array.from(document.getElementById('smokeLegacy').files),true,false)");
      if(previewDate[0].filenameYear!==2018||(await fs.stat(legacySource)).birthtimeMs!==beforeDate)throw new Error('Date preview must use name year without writing metadata');
      const dropped=await main.webContents.executeJavaScript(`(async()=>{const results=await Promise.all([api.process(Array.from(document.getElementById('smokeLegacy').files),false,false),api.process(Array.from(document.getElementById('smokeText').files),false,false)]);return {results,queued:window.smokeQueued};})()`);
      const legacy=dropped.results[0][0],text=dropped.results[1][0];
      if(!dropped.queued||legacy.error||text.error||legacy.skipped||text.skipped)throw new Error('连续拖放未正确排队归档：'+JSON.stringify({queued:dropped.queued,legacyError:legacy.error,legacySkipped:legacy.skipped,textError:text.error,textSkipped:text.skipped}));
      const review=await main.webContents.executeJavaScript(`(async()=>({preview:await api.nameReviewPrepare(${JSON.stringify(text.id)}),list:await api.nameReviewList({mode:'all'})}))()`);
      if(!review.preview.offline||!review.preview.excerpt.includes('different plain file contents')||!review.list.items.some(i=>i.id===text.id))throw new Error('Real local name preview or candidate list failed');
      const releaseUI=await main.webContents.executeJavaScript("(async()=>({version:(await api.publicReleaseInfo()).current,check:typeof api.publicReleaseCheck==='function',page:typeof api.publicReleasePage==='function',update:await api.publicUpdateStatus(),sidebar:document.querySelector('#sidebarAppVersion')?.textContent,text:document.querySelector('#releaseCheckPanel')?.textContent}))()");
      if(releaseUI.version!==app.getVersion()||!releaseUI.check||!releaseUI.page||!releaseUI.update||!releaseUI.sidebar?.includes(app.getVersion())||!releaseUI.text?.includes('不后台自动更新'))throw new Error('Manual release panel or exact local version unavailable');
      const forgedUpdate=await main.webContents.executeJavaScript("api.publicUpdateOpen('forged-install-token').then(()=>false,()=>true)");if(!forgedUpdate)throw Error('Unverified update token must not launch an installer');
      const scanUI=await main.webContents.executeJavaScript(`(async()=>{
        const tick=()=>new Promise(r=>setTimeout(r,25)),waitFor=async fn=>{const until=Date.now()+6000;do{const value=fn();if(value)return value;await tick();}while(Date.now()<until);throw Error('Shared file review control did not render');};
        const visible=el=>el&&!el.disabled&&el.getClientRects().length,control=sel=>waitFor(()=>{const el=document.querySelector(sel);return visible(el)?el:null;});
        (await control('[data-tab="manual"]')).click();
        (await control('.manual-review-nav [data-tab="names"]')).click();
        const source=await control('.review-workbench-controls select[aria-label="候选来源"]');
        const selectValue=(el,value)=>{Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(el,value);el.dispatchEvent(new Event('change',{bubbles:true}));};
        selectValue(source,'both');await waitFor(()=>source.value==='both');
        (await control('[data-review-mode="versions"]')).click();
        const versionSource=await control('.review-workbench-controls select[aria-label="版本候选来源"]');
        const shared=versionSource.value==='both'&&document.querySelectorAll('.review-workbench-controls').length===1;
        selectValue(versionSource,'history');await waitFor(()=>versionSource.value==='history');
        (await control('[data-review-mode="names"]')).click();
        const returnSource=await control('.review-workbench-controls select[aria-label="候选来源"]');
        const picker=[...document.querySelectorAll('.review-workbench-controls button')].find(b=>b.textContent==='选择本地文件夹');
        const result=shared&&returnSource.value==='history'&&!!visible(picker)&&typeof api.nameReviewChooseFolder==='function'&&typeof api.nameReviewRescan==='function';
        const initialLearning=(await api.state()).nameLearning===true;
        const learning=await control('#names .name-review-privacy input[type=checkbox]');
        learning.click();
        let changed=false;for(let i=0;i<100;i++){if(((await api.state()).nameLearning===true)!==initialLearning){changed=true;break;}await tick();}
        if(!changed)throw Error('Actual local learning switch did not persist preference');
        (await control('#names .name-review-privacy input[type=checkbox]')).click();
        let restored=false;for(let i=0;i<100;i++){if(((await api.state()).nameLearning===true)===initialLearning){restored=true;break;}await tick();}
        if(!restored)throw Error('Actual local learning switch did not restore preference');
        (await control('[data-tab="overview"]')).click();return result;
      })()`);
      if(!scanUI)throw new Error('Explicit shared file scan picker/scope not available');
      console.log('REAL MERGED FILE REVIEW CONTEXT PASS');
      console.log('REAL LOCAL LEARNING TOGGLE PERSISTENCE PASS');
      const fileStatus=await main.webContents.executeJavaScript(`(async()=>({page:await api.nameReviewStatusPage([${JSON.stringify(text.id)}]),forged:await api.nameReviewStatusPage(['forged-candidate']).then(()=>false,()=>true),button:!!document.querySelector('#names button[aria-label="只读检查本页文件状态"]')}))()`);
      if(!fileStatus.button||!fileStatus.forged||!fileStatus.page.readOnly||fileStatus.page.rows.length!==1||fileStatus.page.rows[0].status==='unknown')throw new Error('Read-only file status page and candidate denial failed: '+JSON.stringify(fileStatus));
      console.log('ACTUAL FILE STATUS PAGE READ ONLY AND FORGED CANDIDATE DENIAL PASS');
      if(process.platform==='win32'){
       const {readAttributes,isStrictUnknown,isOnlineOnly}=fromApp('cloud-files'),metaRoot=path.join(folder,'direct-attribute-refresh');await fs.mkdir(metaRoot);
       const beforeName=path.join(metaRoot,'测试属性.txt'),afterName=path.join(metaRoot,'重命名属性.txt');await fs.writeFile(beforeName,'attribute fixture');
       const before=await readAttributes([beforeName,afterName],{recursiveDirectories:false,timeoutMs:5000});if(before.length!==2||isStrictUnknown(before[0])||isOnlineOnly(before[0])||before[1]!==0)throw Error('Actual direct metadata initial response invalid');
       await fs.rename(beforeName,afterName);const after=await readAttributes([beforeName,afterName],{recursiveDirectories:false,timeoutMs:5000});
       if(after[0]!==0||after[1]!==before[0]||await fs.readFile(afterName,'utf8')!=='attribute fixture')throw Error('Actual direct metadata was stale or wrong');
       console.log('ACTUAL DIRECT ATTRIBUTE FRESH METADATA PASS');
      }
      const versionUI=await main.webContents.executeJavaScript(`(async()=>({comparison:await api.versionReviewCompare(${JSON.stringify(legacy.id)},${JSON.stringify(text.id)}),archive:typeof api.versionReviewArchivePrepare==='function'&&typeof api.versionReviewArchiveConfirm==='function'}))()`);
      if(!versionUI.archive||!versionUI.comparison.comparisonId||versionUI.comparison.identical)throw new Error('Real version comparison or archive review interface unavailable');
      if(await fs.readFile(text.target,'utf8')!=='different plain file contents')throw new Error('Local preview must not rename or modify files');
      if(await fs.readFile(legacy.target,'utf8')!=='legacy fixture bytes'||await fs.readFile(text.target,'utf8')!=='different plain file contents')throw new Error('归档内容不正确');
      if(!legacy.target.includes(path.join('2018','发票')))throw new Error('Name year must survive migration');
      if(process.platform==='linux'){if(!legacy.dateNormalization?.creationUnsupported||legacy.dateNormalization.changed!==0||previewDate[0].dateNormalization?.creationUnsupported!==1)throw Error('Linux filename-year classification must clearly report unsupported creation-time write');}
      else if((await fs.stat(legacy.target)).birthtime.getFullYear()!==2018)throw new Error('Native creation date must survive migration');
      const taskGroups=await main.webContents.executeJavaScript("(async()=>HistoryModel.group((await api.state()).history))()");
      if(taskGroups.length!==2||taskGroups.some(task=>!task.id||task.summary.success!==1))throw new Error('History must aggregate completed tasks and omit previews');
      await main.webContents.executeJavaScript(`(async()=>{
        const tick=()=>new Promise(r=>setTimeout(r,20));
        const waitFor=async(fn,label)=>{const until=Date.now()+5000;do{const value=fn();if(value)return value;await tick();}while(Date.now()<until);throw Error('History UI did not render expected state: '+label);};
        const element=selector=>waitFor(()=>document.querySelector(selector),selector);
        const setVal=(el,v)=>{const proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:el.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(el,v);el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));};
        (await element('[data-tab=history]')).click();await waitFor(()=>document.querySelector('#history:not(.hidden)'),'history visible');
        (await element('.filter-pill[data-filter="all"]')).click();await waitFor(()=>document.querySelector('.filter-pill[data-filter="all"].active'),'all filter active');
        const today=HistoryModel.dayKey(Date.now()),cell=await element('#activityCalendar rect[data-day="'+today+'"]');
        if(!cell.getAttribute('aria-label').includes('2 个任务'))throw new Error('Heatmap must count tasks, not files');
        cell.dispatchEvent(new MouseEvent('click',{bubbles:true}));await waitFor(()=>{const el=document.getElementById('clearActivityDay');return el&&!el.hidden;},'heatmap day active');
        const emptyDay=await waitFor(()=>[...document.querySelectorAll('#activityCalendar rect')].find(rect=>rect.getAttribute('aria-label').includes('0 个任务')),'empty day');emptyDay.dispatchEvent(new MouseEvent('click',{bubbles:true}));
        await waitFor(()=>document.getElementById('historyList')?.textContent.includes('暂无'),'empty history day');
        (await element('#clearActivityDay')).click();await waitFor(()=>{const el=document.getElementById('clearActivityDay');return el?.hidden&&document.querySelectorAll('#historyList .task-history').length===2;},'day cleared, two collapsed tasks');
        if(document.querySelectorAll('#historyList .history-item').length)throw new Error('Collapsed history must defer file detail rendering');
        const originalCalendar=await element('#activityCalendar svg');
        const search=await element('#historySearch');setVal(search,'PLAIN.txt');
        await waitFor(()=>document.querySelectorAll('#historyList .history-item').length===1&&document.querySelector('#historyList details')?.open,'one matching open detail');
        if(document.querySelector('#activityCalendar svg')!==originalCalendar)throw new Error('Searching records should reuse the heatmap');
        const dateText=document.querySelector('#historyList .history-item').textContent;
        if(!dateText.includes('归档日期：')||dateText.includes('h.dateNormalization')||dateText.includes('creationUnsupported'))throw Error('Archive date leaked literal renderer expression');
        const originalConfirm=window.confirm;window.confirm=()=>true;
        try{(await element('#historyList .history-item button')).click();for(let n=0;n<100;n++){if((await api.state()).history.some(h=>h.source===${JSON.stringify(textSource)}&&h.undoneAt))break;await tick();}}finally{window.confirm=originalConfirm;}
        if(!(await api.state()).history.some(h=>h.source===${JSON.stringify(textSource)}&&h.undoneAt))throw new Error('Undo from search result failed');
        setVal(search,'');await tick();(await element('[data-tab=overview]')).click();await waitFor(()=>document.querySelector('#overview:not(.hidden)'),'overview visible');
      })()`);
      if(await fs.readFile(textSource,'utf8')!=='different plain file contents')throw new Error('Search undo did not restore original file');
      try{await fs.lstat(legacySource);throw new Error('旧版文件应先移动到归档位置');}catch(e){if(e.code!=='ENOENT')throw e;}
      if(await main.webContents.executeJavaScript("!!document.querySelector('[data-tab=conversion]') || typeof api.queue !== 'undefined'"))throw new Error('Conversion feature must be removed');
    }finally{main.webContents.debugger.detach();}
    // A volatile file must defer only its related source, not reject the scan IPC.
    const watchDirectory=path.join(folder,'watch'),archiveDirectory=path.join(folder,'archive');await fs.mkdir(watchDirectory);
    const changing=path.join(watchDirectory,'changing.txt'),stable=path.join(watchDirectory,'stable.txt');await fs.writeFile(changing,'shared');await fs.writeFile(stable,'stable-only-longer-data');const destination=path.join(archiveDirectory,String((await fs.stat(changing)).birthtime.getFullYear()));await fs.mkdir(destination,{recursive:true});const oldDuplicate=path.join(destination,'existing.txt');await fs.writeFile(oldDuplicate,'shared');
    await main.webContents.executeJavaScript(`(async()=>api.save({...await api.state(),rules:(await api.state()).rules.map(r=>({...r,sources:[${JSON.stringify(watchDirectory)}]})),paused:true}))()`);
    const ignoredFile=path.join(watchDirectory,'skip-2018.txt'),ignoredName=path.join(watchDirectory,'keep-original.txt'),ignoredFolder=path.join(watchDirectory,'备份');
    await fs.writeFile(ignoredFile,'regex excluded');await fs.writeFile(ignoredName,'exact excluded');await fs.mkdir(ignoredFolder);await fs.writeFile(path.join(ignoredFolder,'nested.txt'),'folder excluded');const ignoredBirth=(await fs.stat(ignoredFile)).birthtimeMs;
    await main.webContents.executeJavaScript(`(async()=>{
      const tick=()=>new Promise(r=>setTimeout(r,20));
      const setVal=(el,v)=>{const proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:el.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(el,v);el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));};
      document.querySelector('#ruleList .rule-card .rule-card-footer .rule-btn-group:last-child button:nth-last-child(2)').click();await tick();
      document.querySelector('#ruleSources .watch-item button').click();await tick();
      const names=document.getElementById('exclusionNames'),patterns=document.getElementById('exclusionPatterns');
      setVal(names,'keep-original.txt\\n备份');setVal(patterns,'[');await tick();document.getElementById('previewExclusions').click();
      for(let n=0;n<100&&!document.getElementById('exclusionError').textContent;n++)await new Promise(r=>setTimeout(r,20));
      if(!document.getElementById('exclusionError').textContent)throw new Error('Invalid exclusion regex must show error');
      setVal(patterns,'^skip-');await tick();document.getElementById('previewExclusions').click();
      for(let n=0;n<100&&!document.getElementById('exclusionStatus').textContent.includes('匹配 3 项');n++)await new Promise(r=>setTimeout(r,20));
      if(document.querySelectorAll('.exclusion-match').length!==3||!document.getElementById('exclusionMatches').textContent.includes('备份'))throw new Error('Exclusion preview must list real files and folders');
      document.getElementById('saveExclusions').click();for(let n=0;n<100&&document.getElementById('watchExclusionsDialog').open;n++)await new Promise(r=>setTimeout(r,20));
      if(document.getElementById('watchExclusionsDialog').open)throw new Error('Exclusion settings failed to save');
      document.getElementById('cancelEdit').click();await tick();
    })()`);
    const {DuplicateIndex}=fromApp('duplicate-index-service'),originalCheck=DuplicateIndex.prototype.check;
    DuplicateIndex.prototype.check=async function(...args){const result=await originalCheck.apply(this,args);result.issues.push({source:changing,file:changing,code:'FILE_CHANGED',reason:'File changed during verification'});return result;};
    try{
      const scan=await main.webContents.executeJavaScript('api.scan(false)');
      if(!scan.find(item=>item.source===changing&&item.verificationPending)||!scan.find(item=>item.source===stable&&item.target&&!item.skipped&&!item.error))throw new Error('Volatile file must not block unrelated files');
      if(scan.some(item=>[ignoredFile,ignoredName,ignoredFolder].includes(item.source)))throw new Error('Monitor exclusions must apply to real rule runs');
      if((await fs.stat(ignoredFile)).birthtimeMs!==ignoredBirth||await fs.readFile(path.join(ignoredFolder,'nested.txt'),'utf8')!=='folder excluded')throw new Error('Excluded files and folders must remain untouched');
      if(await fs.readFile(changing,'utf8')!=='shared')throw new Error('Unverified source must remain untouched');
    }finally{DuplicateIndex.prototype.check=originalCheck;}
    // Verify with real original IPC handlers and real file metadata. Simply
    // opening the manual landing page must not schedule both full list scans;
    // the optional count check still reaches exactly one of each.
    const {NameReview}=fromApp('name-review'),{VersionReview}=fromApp('version-review');
    const nameList=NameReview.prototype.listLive,versionList=VersionReview.prototype.listLive;let nameReads=0,versionReads=0;
    NameReview.prototype.listLive=async function(...args){nameReads++;return nameList.apply(this,args);};
    VersionReview.prototype.listLive=async function(...args){versionReads++;return versionList.apply(this,args);};
    try{
      await main.webContents.executeJavaScript(`(async()=>{
        const tick=()=>new Promise(r=>setTimeout(r,25)),wait=async fn=>{const end=Date.now()+8000;do{const v=fn();if(v)return v;await tick();}while(Date.now()<end);throw Error('manual count view missing');};
        document.querySelector('aside [data-tab="history"]').click();await wait(()=>!document.getElementById('history').classList.contains('hidden'));
        document.querySelector('aside [data-tab="manual"]').click();await wait(()=>!document.getElementById('manual').classList.contains('hidden'));
        if(!document.getElementById('manual').textContent.includes('无需先核验数量'))throw Error('manual route must describe fresh destination read');
        await new Promise(r=>setTimeout(r,250));
      })()`);
      if(nameReads||versionReads)throw Error('Landing page automatically scanned candidates '+nameReads+'/'+versionReads);
      await main.webContents.executeJavaScript(`(async()=>{
        const panel=document.getElementById('manual'),button=[...panel.querySelectorAll('button')].find(b=>b.textContent==='按需核验数量');
        if(!button)throw Error('optional summary check absent');button.click();
        const end=Date.now()+12000;while(Date.now()<end){if(panel.textContent.includes('的核验快照'))return true;await new Promise(r=>setTimeout(r,25));}throw Error('manual optional count not acknowledged');
      })()`);
      if(nameReads!==1||versionReads!==1)throw Error('Optional summary repeated or omitted candidate reads '+nameReads+'/'+versionReads);
      console.log('REAL MANUAL OVERVIEW NO IMPLICIT SCANS PASS');
    }finally{NameReview.prototype.listLive=nameList;VersionReview.prototype.listLive=versionList;}
    const pendingUi=await main.webContents.executeJavaScript(`(async()=>{
      const tick=()=>new Promise(r=>setTimeout(r,25)),wait=async fn=>{const end=Date.now()+6000;do{const v=fn();if(v)return v;await tick();}while(Date.now()<end);throw Error('pending workbench state missing');};
      document.querySelector('aside [data-tab="manual"]').click();
      (await wait(()=>document.querySelector('.manual-review-nav [data-tab="manual-pending"]'))).click();
      const panel=await wait(()=>document.querySelector('.pending-sources'));
      const all=[...panel.querySelectorAll('.filter-pills button')].find(b=>b.textContent.startsWith('全部'));
      if(!all)throw Error('current source filters absent');all.click();
      const source=${JSON.stringify(changing)};
      await wait(()=>[...panel.querySelectorAll('.pending-source-card small[title]')].some(x=>x.title===source));
      const matching=[...panel.querySelectorAll('.pending-source-card')].filter(card=>card.querySelector('small[title]')?.title===source);
      if(matching.length!==1)throw Error('pending source duplicated');
      const history=[...panel.querySelectorAll('button')].find(b=>b.textContent==='查看完整历史');history.click();await wait(()=>document.querySelector('#historyList')?.getClientRects().length);
      return true;
    })()`);
    if(!pendingUi)throw Error('Real pending source view failed');
    console.log('REAL PENDING SOURCE WORKBENCH PASS');
    const checkBeforeRetry=DuplicateIndex.prototype.check;let releaseRetry;const retryGate=new Promise(resolve=>{releaseRetry=resolve;});let retryChecks=0;
    DuplicateIndex.prototype.check=async function(...args){retryChecks++;await retryGate;return checkBeforeRetry.apply(this,args);};
    try{
      await main.webContents.executeJavaScript("(async()=>{document.querySelector('aside [data-tab=manual]').click();await new Promise(r=>setTimeout(r,30));document.querySelector('.manual-review-nav [data-tab=manual-pending]').click();for(let i=0;i<100&&!document.getElementById('retryPending');i++)await new Promise(r=>setTimeout(r,20));document.getElementById('retryPending').click();window.repeatedRetries=Promise.all([api.retryPending(),api.retryPending()]);return true;})()");
      await main.webContents.executeJavaScript(`(async()=>{for(let n=0;n<100;n++){const status=await api.tasks();if(status.tasks.some(t=>t.label==='重新处理待办')){await new Promise(r=>setTimeout(r,20));if(status.tasks.filter(t=>t.label==='重新处理待办').length!==1||!document.getElementById('retryPending').disabled)throw new Error('Bulk retry must be deduplicated and button disabled');return;}await new Promise(r=>setTimeout(r,20));}throw new Error('Bulk retry task missing');})()`);
      releaseRetry();await main.webContents.executeJavaScript('window.repeatedRetries');
      if(retryChecks!==1)throw new Error('Concurrent bulk retries must share one task');
    }finally{releaseRetry();DuplicateIndex.prototype.check=checkBeforeRetry;}
    const recycledIndex=retired.findIndex(file=>path.basename(file)===path.basename(oldDuplicate)&&file.includes('.shinian-retire-copy-'));
    const recycleHistory=await main.webContents.executeJavaScript('(async()=> (await api.state()).history)()');
    if(recycledIndex<0||retired.includes(oldDuplicate)||!recycleHistory.some(h=>h.recycledDuplicates?.includes(oldDuplicate)&&!h.pendingRecycle?.length))throw new Error('Verified old duplicate must be quarantined, recycled and durably recorded');
    if(await fs.readFile(path.join(folder,'test-trash',recycledIndex+'-'+path.basename(oldDuplicate)),'utf8')!=='shared')throw new Error('Recycled private archive bytes differ');
    try{await fs.lstat(oldDuplicate);throw new Error('Old public duplicate still exists');}catch(error){if(error.code!=='ENOENT')throw error;}
    const pendingVisible=await main.webContents.executeJavaScript(`(async()=>{document.querySelector('aside [data-tab=history]').click();for(let i=0;i<100&&!document.querySelector('.filter-pill[data-filter="todo"]');i++)await new Promise(r=>setTimeout(r,20));document.querySelector('.filter-pill[data-filter="todo"]').click();await new Promise(r=>setTimeout(r,40));return document.getElementById('historyList').textContent;})()`);
    if(!pendingVisible.includes('暂无'))throw new Error('Resolved verification must leave the to-do view');
    if((await main.webContents.executeJavaScript('api.tasks()')).busy)throw new Error('File task queue did not return to idle');
    // A stale close request can have been queued behind a successful retry.
    const retryClose=await main.webContents.executeJavaScript(`(async()=>{const before=(await api.state()).history;const item=before.find(h=>h.source===${JSON.stringify(changing)}&&h.verificationPending&&h.resolvedAt);if(!item)throw Error('Resolved real retry fixture missing');const one=await api.deleteExhaustedRetry(item.id),two=await api.deleteExhaustedRetry(item.id),missing=await api.deleteExhaustedRetry('missing-stale-fixture-id');return{one,two,missing,same:JSON.stringify(before)===JSON.stringify((await api.state()).history)};})()`);
    if(retryClose.one.status!=='already-handled'||retryClose.two.status!=='already-handled'||retryClose.missing.status!=='not-found'||!retryClose.same)throw Error('Stale retry IPC must be an idempotent no-op preserving history: '+JSON.stringify(retryClose));
    console.log('ACTUAL STALE RETRY CLOSE IPC NO-OP AND HISTORY RETAINED PASS');
    // Preview opens before its backend returns; collapsing/reopening does not submit twice.
    const previewSource=path.join(watchDirectory,'preview.txt');await fs.writeFile(previewSource,'preview fixture');await fs.writeFile(path.join(destination,'preview-old.txt'),'preview fixture');
    const historyCount=await main.webContents.executeJavaScript('(async()=>(await api.state()).history.length)()');const recycledBeforePreview=retired.length;
    const realCheck=DuplicateIndex.prototype.check;let releasePreview,previewCalls=0;const holdPreview=new Promise(resolve=>{releasePreview=resolve;});
    DuplicateIndex.prototype.check=async function(...args){previewCalls++;await holdPreview;return realCheck.apply(this,args);};
    try{
      const opened=await main.webContents.executeJavaScript(`(async()=>{document.getElementById('preview').click();await new Promise(r=>setTimeout(r,20));return document.getElementById('previewDialog').open;})()`);if(!opened)throw new Error('Preview must open immediately');
      await main.webContents.executeJavaScript(`(async()=>{document.getElementById('closePreview').click();document.querySelector('[data-tab=history]').click();for(let n=0;n<100;n++){if(document.getElementById('runningTaskList').textContent.includes('预览规则'))return;await new Promise(r=>setTimeout(r,20));}throw new Error('Active preview not listed in activity');})()`);
      await main.webContents.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');await fs.mkdir(path.join(__dirname,'../../artifacts'),{recursive:true});await fs.writeFile(path.join(__dirname,'../../artifacts','activity-running.png'),(await main.webContents.capturePage()).toPNG());
      await main.webContents.executeJavaScript("document.getElementById('preview').click()");for(let n=0;n<200&&previewCalls===0;n++)await new Promise(r=>setTimeout(r,20));if(previewCalls!==1)throw new Error('Reopening preview submitted a second scan');
      releasePreview();
      await main.webContents.executeJavaScript(`(async()=>{for(let n=0;n<100;n++){if(document.getElementById('previewStatus').textContent.includes('预览完成'))return;await new Promise(r=>setTimeout(r,20));}throw new Error('Preview did not finish');})()`);
      if(!(await main.webContents.executeJavaScript("document.getElementById('previewList').textContent.includes('回收')")))throw new Error('Preview must describe duplicate replacement');
      if((await main.webContents.executeJavaScript('(async()=>(await api.state()).history.length)()'))!==historyCount||retired.length!==recycledBeforePreview)throw new Error('Preview modified history or files');
      if(await fs.readFile(previewSource,'utf8')!=='preview fixture')throw new Error('Preview moved a file');
      if((await main.webContents.executeJavaScript('api.tasks()')).tasks.length)throw new Error('Finished task remained active');
    }finally{releasePreview();DuplicateIndex.prototype.check=realCheck;}
    await main.webContents.executeJavaScript("document.getElementById('closePreview').click()");
    await main.webContents.executeJavaScript('(async()=>api.save({...await api.state(),rules:(await api.state()).rules.map(r=>({...r,sources:[]}))}))()');
    const emptyPrompt=await main.webContents.executeJavaScript(`(async()=>{document.getElementById('preview').click();await new Promise(r=>setTimeout(r,20));return document.getElementById('previewDialog').open&&document.getElementById('previewStatus').textContent.includes('尚未添加');})()`);if(!emptyPrompt)throw new Error('Missing-watch preview should explain what to do');
    await main.webContents.executeJavaScript(`(async()=>{document.getElementById('closePreview').click();await api.save({...await api.state(),rules:(await api.state()).rules.map(r=>({...r,sources:[${JSON.stringify(path.join(folder,'missing-watch'))}]}))});await new Promise(r=>setTimeout(r,20));document.getElementById('preview').click();for(let n=0;n<100;n++){if(document.getElementById('previewStatus').textContent.includes('预览失败'))return;await new Promise(r=>setTimeout(r,20));}throw new Error('Preview failure must be shown inside the dialog');})()`);
    await main.webContents.executeJavaScript('(async()=>api.save({...await api.state(),rules:(await api.state()).rules.map(r=>({...r,sources:[]}))}))()');
    await main.webContents.executeJavaScript("document.getElementById('closePreview').click();document.querySelector('[data-tab=overview]').click()");
    const autoSource=path.join(watchDirectory,'auto-retry.txt');await fs.writeFile(autoSource,'automatic-retry-fixture');await fs.writeFile(path.join(destination,'auto-retry-old.txt'),'automatic-retry-fixture');
    await main.webContents.executeJavaScript(`(async()=>api.save({...await api.state(),rules:(await api.state()).rules.map(r=>({...r,sources:[${JSON.stringify(watchDirectory)}]})),paused:true}))()`);
    const beforeAutoCheck=DuplicateIndex.prototype.check;DuplicateIndex.prototype.check=async function(...args){const result=await beforeAutoCheck.apply(this,args);result.issues.push({source:autoSource,file:autoSource,code:'FILE_TIMEOUT',reason:'simulated idle timeout'});return result;};
    try{const deferred=await main.webContents.executeJavaScript('api.scan(false)');if(!deferred.some(item=>item.source===autoSource&&item.verificationPending))throw new Error('Timeout must enter retry queue');}finally{DuplicateIndex.prototype.check=beforeAutoCheck;}
    const retryPolicy=fromApp('retry-policy'),originalDue=retryPolicy.due;retryPolicy.due=(history,_now,_limit,eligible)=>originalDue(history,Date.now()+60000,10,eligible).filter(item=>item.source===autoSource);
    // Global and scoped pauses must suppress the real background retry tick.
    const autoSucceeded=()=>main.webContents.executeJavaScript('(async()=>(await api.state()).history.some(item=>item.source==='+JSON.stringify(autoSource)+'&&item.target&&!item.skipped&&!item.error))()');
    await new Promise(r=>setTimeout(r,5500));if(await autoSucceeded())throw new Error('Globally paused app ran automatic retry');
    await main.webContents.executeJavaScript('api.pauseWatchRoot('+JSON.stringify(watchDirectory)+',true)');
    await main.webContents.executeJavaScript('api.save({paused:false})');
    await new Promise(r=>setTimeout(r,5500));if(await autoSucceeded())throw new Error('Paused source ran automatic retry');
    await main.webContents.executeJavaScript('api.pauseWatchRoot('+JSON.stringify(watchDirectory)+',false)');
    try{await main.webContents.executeJavaScript(`(async()=>{for(let n=0;n<500;n++){if((await api.state()).history.some(item=>item.source===${JSON.stringify(autoSource)}&&item.target&&!item.skipped&&!item.error))return;await new Promise(r=>setTimeout(r,20));}throw new Error('Idle retry did not recover the deferred file');})()`);}finally{retryPolicy.due=originalDue;await main.webContents.executeJavaScript('api.save({paused:true})');}
    // Explicit action chain: actual renderer IPC, durable journal, UI editor,
    // output path follow-through and repeat prevention.
    const workflowSourceDir=path.join(folder,'workflow-source'),workflowDest=path.join(folder,'workflow-archive'),workflowBackup=path.join(folder,'workflow-backup');
    await fs.mkdir(workflowSourceDir,{recursive:true});await fs.mkdir(workflowBackup,{recursive:true});
    const workflowSource=path.join(workflowSourceDir,'chain.txt');await fs.writeFile(workflowSource,'real desktop workflow fixture');
    const workflowRule={id:'desktop-workflow',name:'桌面动作链验收',enabled:true,kind:'any',conditionVersion:2,conditionTree:{type:'group',op:'all',children:[{type:'condition',key:'nameStarts',value:'chain'},{type:'condition',key:'extensionNot',value:'exe'}]},sources:[workflowSourceDir],destination:workflowDest,grouping:'year',action:'copy',conflictPolicy:'rename',workflowVersion:1,workflow:[{id:'backup',type:'copy',directory:workflowBackup,conflictPolicy:'rename'},{id:'name',type:'rename',name:'done_{name}{ext}'}]};
    await main.webContents.executeJavaScript(`api.save({rules:[${JSON.stringify(workflowRule)}],paused:true})`);
    const workflowPreview=await main.webContents.executeJavaScript("api.scan(true,'desktop-workflow')");
    if(!workflowPreview.some(x=>x.workflowPlan?.preview?.length===2)||await fs.readFile(workflowSource,'utf8')!=='real desktop workflow fixture'||(await fs.readdir(workflowBackup)).length)throw new Error('Desktop workflow preview must list all steps and be read-only');
    await main.webContents.executeJavaScript(`(async()=>{document.querySelector('[data-tab=rules]').click();for(let n=0;n<50&&!document.querySelector('#ruleList .rule-card');n++)await new Promise(r=>setTimeout(r,20));if(!document.getElementById('ruleList').textContent.includes('有序动作链'))throw new Error('Workflow card missing');document.querySelector('#ruleList .rule-card .rule-card-footer .rule-btn-group:last-child button:nth-last-child(2)').click();for(let n=0;n<50&&!document.querySelector('.workflow-step-list');n++)await new Promise(r=>setTimeout(r,20));if(document.querySelectorAll('.workflow-step').length!==2)throw new Error('Workflow editor does not display ordered actions');if(!Array.from(document.querySelectorAll('.condition-leaf select')).some(el=>el.value==='nameStarts')||!Array.from(document.querySelectorAll('.condition-leaf select')).some(el=>el.value==='extensionNot'))throw new Error('Advanced condition editor did not render saved rules');document.getElementById('cancelEdit').click();})()`);
    const chain=await main.webContents.executeJavaScript("api.scan(false,'desktop-workflow')"),chainDone=chain.find(x=>x.source===workflowSource);
    if(chainDone?.workflowStatus!=='completed'||chainDone.workflowSteps.length!==3||chainDone.workflowSteps.some(s=>s.status!=='completed'))throw new Error('Desktop workflow did not complete: '+JSON.stringify(chainDone));
    if(await fs.readFile(path.join(workflowBackup,'done_chain.txt'),'utf8')!=='real desktop workflow fixture'||await fs.readFile(workflowSource,'utf8')!=='real desktop workflow fixture')throw new Error('Desktop workflow output or source mismatch');
    const repeat=await main.webContents.executeJavaScript("api.scan(false,'desktop-workflow')");
    const expectedRetained=[];for(const {copyRecovery:d} of chainDone.workflowRecoveries||[]){for(const file of [d.root,d.sourceRoot].filter(Boolean)){if(path.dirname(file)!==workflowBackup)continue;try{const st=await fs.lstat(file);if(!st.isDirectory()||st.isSymbolicLink())throw new Error('Invalid registered recovery directory');expectedRetained.push(path.basename(file));}catch(e){if(e.code!=='ENOENT')throw e;}}}
    const expectedBackup=['done_chain.txt',...new Set(expectedRetained)].sort(),actualBackup=(await fs.readdir(workflowBackup)).sort();
    if(!repeat.some(x=>x.workflowStatus==='already-done')||JSON.stringify(actualBackup)!==JSON.stringify(expectedBackup))throw new Error('Desktop workflow repeated unchanged source: '+JSON.stringify({repeat:repeat.map(x=>({workflowStatus:x.workflowStatus,error:x.error})),expectedBackup,actualBackup}));
    const waitSourceDir=path.join(folder,'wait-source'),waitOutput=path.join(folder,'wait-output'),waitBackup=path.join(folder,'wait-backup');
    await fs.mkdir(waitSourceDir);await fs.mkdir(waitBackup);const waitFile=path.join(waitSourceDir,'wait.txt');await fs.writeFile(waitFile,'cancellable wait');
    const waitRule={id:'desktop-wait',name:'等待取消验收',enabled:true,kind:'file',sources:[waitSourceDir],destination:waitOutput,grouping:'year',action:'copy',workflowVersion:1,workflow:[{id:'wait',type:'wait',seconds:4},{id:'after',type:'copy',directory:waitBackup,conflictPolicy:'rename'}]};
    await main.webContents.executeJavaScript('api.save({rules:['+JSON.stringify(waitRule)+'],paused:true})');
    const waitTask=main.webContents.executeJavaScript("api.scan(false,'desktop-wait')");let waitId=null;
    for(let n=0;n<200;n++){const tasks=await main.webContents.executeJavaScript('api.tasks()');waitId=tasks.tasks.find(x=>x.progress?.phase==='workflow-wait')?.progress?.workflowWaitId;if(waitId)break;await new Promise(r=>setTimeout(r,20));}
    if(!waitId)throw new Error('Desktop waiting task not shown');
    if(!await main.webContents.executeJavaScript('api.cancelWorkflowWait('+JSON.stringify(waitId)+')'))throw new Error('Active wait cancellation not accepted');
    const waitResult=(await waitTask).find(r=>r.source===waitFile);
    if(waitResult?.workflowStatus!=='partial'||waitResult.workflowSteps[2].status!=='not-run'||(await fs.readdir(waitBackup)).length||await fs.readFile(waitResult.workflowSteps[0].output,'utf8')!=='cancellable wait')throw new Error('Cancelling wait did not preserve completed steps or stop subsequent effects');
    if(!waitResult.workflowSteps[1].resumeEligible)throw new Error('Cancelled wait missing explicit resume evidence');
    const resumedWait=await main.webContents.executeJavaScript('api.resumeWorkflowWait('+JSON.stringify(waitResult.id)+',true)');
    if(resumedWait?.workflowStatus!=='completed'||resumedWait.workflowSteps[0].output!==waitResult.workflowSteps[0].output||resumedWait.workflowSteps[1].waitingUntil!==waitResult.workflowSteps[1].waitingUntil||await fs.readFile(resumedWait.target,'utf8')!=='cancellable wait'||(await fs.readdir(waitBackup)).length!==1)throw new Error('Desktop explicit wait resume failed '+JSON.stringify(resumedWait));
    const jsSourceDir=path.join(folder,'js-source'),jsDest=path.join(folder,'js-archive'),jsScript=path.join(folder,'local-test.mjs'),jsMarker=path.join(folder,'js-result.json');
    await fs.mkdir(jsSourceDir);const jsInput=path.join(jsSourceDir,'javascript.txt');await fs.writeFile(jsInput,'javascript desktop fixture');
    await fs.writeFile(jsScript,'import {writeFileSync} from "node:fs"; writeFileSync('+JSON.stringify(jsMarker)+',JSON.stringify(process.argv.slice(2))); console.log("synthetic-only output");');
    const jsRule={id:'desktop-js',name:'JavaScript真实桌面验收',enabled:true,kind:'file',sources:[jsSourceDir],destination:jsDest,grouping:'year',action:'copy',workflowVersion:1,workflow:[{id:'js',type:'javascript',script:jsScript,confirmExternal:true}]};
    await main.webContents.executeJavaScript('api.save({rules:['+JSON.stringify(jsRule)+'],paused:true})');
    const jsPreview=await main.webContents.executeJavaScript("api.scan(true,'desktop-js')");
    if(!jsPreview.some(r=>r.workflowPlan?.preview?.[0]?.scriptPreview?.sha256)||await fs.stat(jsMarker).then(()=>true,()=>false))throw new Error('JavaScript preview ran code or lacked checksum');
    const jsResult=(await main.webContents.executeJavaScript("api.scan(false,'desktop-js')")).find(r=>r.source===jsInput);
    if(jsResult?.workflowStatus!=='completed'||!jsResult.workflowSteps[1].javascriptEvidence?.sha256||JSON.stringify(jsResult.workflowSteps).includes('synthetic-only output'))throw new Error('Real desktop JavaScript execution failed '+JSON.stringify(jsResult));
    const jsArguments=JSON.parse(await fs.readFile(jsMarker,'utf8'));if(jsArguments[0]!==jsInput||jsArguments[1]!==jsResult.target||await fs.readFile(jsResult.target,'utf8')!=='javascript desktop fixture')throw new Error('JavaScript actual arguments or file mismatch');
    const predicateSourceDir=path.join(folder,'predicate-source'),predicateDest=path.join(folder,'predicate-archive');await fs.mkdir(predicateSourceDir);const predicateInput=path.join(predicateSourceDir,'Report.txt');await fs.writeFile(predicateInput,'actual predicate fixture');
    const predicateRule={id:'desktop-predicate',name:'自定义只读条件',enabled:true,kind:'any',sources:[predicateSourceDir],destination:predicateDest,grouping:'year',action:'copy',conditionVersion:2,conditionTree:{type:'group',op:'all',children:[{type:'condition',key:'customPredicate',value:'kind == "file" && startsWith(lower(name), "report") && sizeBytes > 0'}]}};
    await main.webContents.executeJavaScript('api.save({rules:['+JSON.stringify(predicateRule)+'],paused:true})');
    const predicatePreview=await main.webContents.executeJavaScript("api.scan(true,'desktop-predicate')");
    if(!predicatePreview.some(r=>r.ruleId==='desktop-predicate'&&r.ruleEvidence?.rules?.[0]?.checks?.some(c=>c.key==='customPredicate'&&c.passed===true)))throw Error('Actual custom predicate preview did not match');
    const predicateResult=(await main.webContents.executeJavaScript("api.scan(false,'desktop-predicate')")).find(r=>r.source===predicateInput);
    if(predicateResult?.error||predicateResult?.skipped||!predicateResult?.target||await fs.readFile(predicateResult.target,'utf8')!=='actual predicate fixture'||await fs.readFile(predicateInput,'utf8')!=='actual predicate fixture')throw Error('Actual custom predicate rule did not copy safely');
    const calendarSource=path.join(folder,'calendar-source'),calendarDest=path.join(folder,'calendar-archive');await fs.mkdir(calendarSource);
    const calendarFile=path.join(calendarSource,'calendar.txt'),calendarBytes='calendar synthetic fixture';await fs.writeFile(calendarFile,calendarBytes);
    const calendarRule={id:'desktop-calendar',name:'当前日历日期验收',enabled:true,kind:'any',sources:[calendarSource],destination:calendarDest,grouping:'year',action:'copy',conditionVersion:2,conditionTree:{type:'group',op:'all',children:[{type:'condition',key:'dateRange',value:{basis:'current',from:'2000-01-01',to:'2099-12-31'}}]}};
    const outsideCalendar={...calendarRule,conditionTree:{...calendarRule.conditionTree,children:[{type:'condition',key:'dateRange',value:{basis:'current',from:'2100-01-01'}}]}};
    await main.webContents.executeJavaScript('api.save({rules:['+JSON.stringify(outsideCalendar)+'],paused:true})');
    const outsideResult=await main.webContents.executeJavaScript("api.scan(false,'desktop-calendar')");
    if(outsideResult.some(r=>r.source===calendarFile&&r.target&&!r.skipped)||await fs.stat(calendarDest).then(()=>true,()=>false)||await fs.readFile(calendarFile,'utf8')!==calendarBytes)throw Error('Current calendar condition outside window must preserve source');
    await main.webContents.executeJavaScript('api.save({rules:['+JSON.stringify(calendarRule)+'],paused:true})');
    const calendarPreview=await main.webContents.executeJavaScript("api.scan(true,'desktop-calendar')");
    if(!calendarPreview.some(r=>r.source===calendarFile&&r.ruleEvidence?.rules?.[0]?.checks?.some(c=>c.key==='dateRange'&&c.passed===true&&c.detail.includes('当前本地时钟')))||await fs.stat(calendarDest).then(()=>true,()=>false))throw Error('Current calendar preview must show actual clock without writes');
    const calendarResult=(await main.webContents.executeJavaScript("api.scan(false,'desktop-calendar')")).find(r=>r.source===calendarFile);
    if(!calendarResult?.target||calendarResult.error||calendarResult.skipped||await fs.readFile(calendarResult.target,'utf8')!==calendarBytes||await fs.readFile(calendarFile,'utf8')!==calendarBytes)throw Error('Current calendar rule did not safely copy fixture');
    console.log('CURRENT LOCAL CALENDAR DATE RANGE PREVIEW AND COPY PASS');
    const mailSource=path.join(folder,'mail-fixture-source'),mailDest=path.join(folder,'mail-fixture-archive');await fs.mkdir(mailSource);
    const mailInput=path.join(mailSource,'fixture.eml'),mailBytes='From: Synthetic <fixture@example.invalid>\r\nSubject: fixture-private-header\r\n\r\nfixture-private-body';await fs.writeFile(mailInput,mailBytes);
    const mailRule={id:'desktop-mail-header',name:'本地邮件头部验收',enabled:true,kind:'any',sources:[mailSource],destination:mailDest,grouping:'year',action:'copy',conditionVersion:2,conditionTree:{type:'group',op:'all',children:[{type:'condition',key:'mailHeaderFrom',value:'fixture@example.invalid'}]}};
    await main.webContents.executeJavaScript('api.save({rules:['+JSON.stringify(mailRule)+'],paused:true})');
    const mailPreview=await main.webContents.executeJavaScript("api.scan(true,'desktop-mail-header')");
    const mailChecks=mailPreview.find(r=>r.source===mailInput)?.ruleEvidence?.rules?.[0]?.checks;
    if(!mailChecks?.some(c=>c.key==='mailHeaderFrom'&&c.passed===true)||/fixture@example.invalid|fixture-private-header|fixture-private-body/.test(JSON.stringify(mailChecks)))throw Error('Actual exported EML header evidence failed or exposed private evidence');
    const mailResult=(await main.webContents.executeJavaScript("api.scan(false,'desktop-mail-header')")).find(r=>r.source===mailInput);
    if(!mailResult?.target||mailResult.error||mailResult.skipped||await fs.readFile(mailResult.target,'utf8')!==mailBytes||await fs.readFile(mailInput,'utf8')!==mailBytes)throw Error('Actual mail header rule did not safely copy the EML file');
    console.log('LOCAL EML HEADER CONDITION COPY PASS');
    const dimensionSource=path.join(folder,'dimension-source'),dimensionDest=path.join(folder,'dimension-archive');await fs.mkdir(dimensionSource);
    const dimensionGood=path.join(dimensionSource,'valid.png'),dimensionBad=path.join(dimensionSource,'invalid.png'),dimensionBytes=require('../fixtures/synthetic-media.cjs')['solid.png'];
    await fs.writeFile(dimensionGood,dimensionBytes);await fs.writeFile(dimensionBad,'synthetic-invalid-image');
    const rasters=require('../fixtures/raster-dimensions.cjs'),dimensionW=dimensionBytes.readUInt32BE(16);
    const bmpInput=path.join(dimensionSource,'valid.bmp'),tiffInput=path.join(dimensionSource,'valid.tiff'),tiffBad=path.join(dimensionSource,'ambiguous.tiff');
    const bmpBytes=rasters.bmp(dimensionW,3,{topDown:true,depth:32}),tiffBytes=rasters.tiff(dimensionW,3,{little:false,multiStrip:true}),ambiguous=Buffer.from(tiffBytes);
    ambiguous.writeUInt32BE(8,8+2+9*12); // a second/cyclic IFD is not a single-page claim
    await fs.writeFile(bmpInput,bmpBytes);await fs.writeFile(tiffInput,tiffBytes);await fs.writeFile(tiffBad,ambiguous);
    const dimensionRule={id:'desktop-image-dimension',name:'图片尺寸真实验收',enabled:true,kind:'any',sources:[dimensionSource],destination:dimensionDest,grouping:'year',action:'copy',conditionVersion:2,conditionTree:{type:'group',op:'all',children:[{type:'condition',key:'imageDimension',value:{axis:'width',op:'eq',value:dimensionBytes.readUInt32BE(16)}}]}};
    await main.webContents.executeJavaScript('api.save({rules:['+JSON.stringify(dimensionRule)+'],paused:true})');
    const dimensionPreview=await main.webContents.executeJavaScript("api.scan(true,'desktop-image-dimension')");
    if(!dimensionPreview.some(r=>r.source===dimensionGood&&r.ruleEvidence?.rules?.[0]?.checks?.some(c=>c.key==='imageDimension'&&c.passed===true))||!dimensionPreview.some(r=>r.source===dimensionBad&&r.error)||await fs.stat(dimensionDest).then(()=>true,()=>false))throw Error('Actual image dimension preview did not preserve source/unknown boundary');
    const dimensionResults=await main.webContents.executeJavaScript("api.scan(false,'desktop-image-dimension')"),dimensionResult=dimensionResults.find(r=>r.source===dimensionGood);
    if(!dimensionResult?.target||dimensionResult.error||dimensionResult.skipped||!(await fs.readFile(dimensionResult.target)).equals(dimensionBytes)||!(await fs.readFile(dimensionGood)).equals(dimensionBytes)||!dimensionResults.some(r=>r.source===dimensionBad&&r.error)||await fs.readFile(dimensionBad,'utf8')!=='synthetic-invalid-image')throw Error('Actual image dimension rule did not safely copy the verified image');
    for(const [input,bytes] of [[bmpInput,bmpBytes],[tiffInput,tiffBytes]]){
      if(!dimensionPreview.some(r=>r.source===input&&r.ruleEvidence?.rules?.[0]?.checks?.some(c=>c.key==='imageDimension'&&c.passed===true)))throw Error('Actual BMP/TIFF read-only dimension preview missing');
      const copied=dimensionResults.find(r=>r.source===input);
      if(!copied?.target||copied.error||copied.skipped||!(await fs.readFile(copied.target)).equals(bytes)||!(await fs.readFile(input)).equals(bytes))throw Error('Actual BMP/TIFF dimension archive did not preserve exact original');
    }
    if(!dimensionPreview.some(r=>r.source===tiffBad&&r.error)||!dimensionResults.some(r=>r.source===tiffBad&&r.error)||!(await fs.readFile(tiffBad)).equals(ambiguous))throw Error('Ambiguous TIFF was not safely blocked');
    console.log('BMP AND TIFF DIMENSION PREVIEW COPY AND AMBIGUITY REFUSAL PASS');
    console.log('LOCAL IMAGE DIMENSION CONDITION PREVIEW COPY AND UNKNOWN REFUSAL PASS');
    const audioSource=path.join(folder,'audio-properties-source'),audioDest=path.join(folder,'audio-properties-archive');await fs.mkdir(audioSource);
    const audioFixtures=require('../fixtures/synthetic-media.cjs'),audioFiles=['silence.wav','silence.flac'];for(const name of audioFiles)await fs.writeFile(path.join(audioSource,name),audioFixtures[name]);
    const audioUnknown=path.join(audioSource,'invalid.wav');await fs.writeFile(audioUnknown,audioFixtures['silence.mp3']);
    const audioRule={id:'desktop-audio-properties',name:'音频容器属性实际验收',enabled:true,kind:'any',sources:[audioSource],destination:audioDest,grouping:'year',action:'copy',conditionVersion:2,conditionTree:{type:'group',op:'all',children:[...Object.entries({durationMs:150,sampleRate:8000,channels:1,bitDepth:16}).map(([axis,value])=>({type:'condition',key:'audioProperty',value:{axis,op:'eq',value}}))]}};
    await main.webContents.executeJavaScript('api.save({rules:['+JSON.stringify(audioRule)+'],paused:true})');
    const audioPreview=await main.webContents.executeJavaScript("api.scan(true,'desktop-audio-properties')");
    if(await fs.stat(audioDest).then(()=>true,()=>false)||!audioPreview.some(r=>r.source===audioUnknown&&r.error))throw Error('Audio property preview altered destination or accepted unsupported container');
    const audioResult=await main.webContents.executeJavaScript("api.scan(false,'desktop-audio-properties')");
    for(const name of audioFiles){const input=path.join(audioSource,name),pre=audioPreview.find(r=>r.source===input),out=audioResult.find(r=>r.source===input);
      if(pre?.ruleEvidence?.rules?.[0]?.checks?.filter(c=>c.key==='audioProperty'&&c.passed===true).length!==4||!out?.target||out.error||out.skipped||!(await fs.readFile(out.target)).equals(audioFixtures[name])||!(await fs.readFile(input)).equals(audioFixtures[name]))throw Error('Real audio metadata preview or exact-byte copy failed');}
    if(!audioResult.some(r=>r.source===audioUnknown&&r.error)||!(await fs.readFile(audioUnknown)).equals(audioFixtures['silence.mp3']))throw Error('Unsupported audio was not blocked safely');
    console.log('LOCAL AUDIO WAV FLAC FOUR PROPERTIES PREVIEW COPY AND UNKNOWN REFUSAL PASS');
    const videoSource=path.join(folder,'video-properties-source'),videoDest=path.join(folder,'video-properties-archive');await fs.mkdir(videoSource);
    const videoGood=path.join(videoSource,'solid.mp4'),videoUnknown=path.join(videoSource,'audio-only.mp4'),videoBytes=audioFixtures['solid.mp4'];
    await fs.writeFile(videoGood,videoBytes);await fs.writeFile(videoUnknown,audioFixtures['silence.m4a']);
    const videoRule={id:'desktop-video-properties',name:'视频容器属性实际验收',enabled:true,kind:'any',sources:[videoSource],destination:videoDest,grouping:'year',action:'copy',conditionVersion:2,conditionTree:{type:'group',op:'all',children:Object.entries({durationMs:200,width:16,height:16}).map(([axis,value])=>({type:'condition',key:'videoProperty',value:{axis,op:'eq',value}}))}};
    await main.webContents.executeJavaScript('api.save({rules:['+JSON.stringify(videoRule)+'],paused:true})');
    const vidPre=await main.webContents.executeJavaScript("api.scan(true,'desktop-video-properties')");
    if(await fs.stat(videoDest).then(()=>true,()=>false)||!vidPre.some(r=>r.source===videoUnknown&&r.error)||vidPre.find(r=>r.source===videoGood)?.ruleEvidence?.rules?.[0]?.checks?.filter(c=>c.key==='videoProperty'&&c.passed===true).length!==3)throw Error('Video property preview invalid or mutated files');
    const vidRes=await main.webContents.executeJavaScript("api.scan(false,'desktop-video-properties')"),vid=vidRes.find(r=>r.source===videoGood);
    if(!vid?.target||vid.error||vid.skipped||!(await fs.readFile(vid.target)).equals(videoBytes)||!(await fs.readFile(videoGood)).equals(videoBytes)||!vidRes.some(r=>r.source===videoUnknown&&r.error)||!(await fs.readFile(videoUnknown)).equals(audioFixtures['silence.m4a']))throw Error('Video properties rule is not exact or audio-only not blocked');
    console.log('LOCAL SINGLE VIDEO TRACK THREE PROPERTIES PREVIEW COPY AND AUDIO ONLY REFUSAL PASS');


    // Actual local native application receipt: approval uses the normal picker
    // IPC, preview cannot launch it, and the external process writes the
    // archived synthetic bytes and path independently. Production histories
    // still correctly describe arbitrary external opens as unverified.
    const {createReceiptApp,waitForReceipt}=require('../fixtures/native-open-receipt.cjs');
    const receiver=await createReceiptApp(folder),receiptSource=path.join(folder,'receipt-source'),receiptDest=path.join(folder,'receipt-archive');await fs.mkdir(receiptSource);
    const receiptInput=path.join(receiptSource,'synthetic image.png'),receiptBytes=require('../fixtures/synthetic-media.cjs')['solid.png'];await fs.writeFile(receiptInput,receiptBytes);
    const originalReceiptPicker=dialog.showOpenDialog;let receiptApproval;
    try{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[receiver.application]});receiptApproval=await main.webContents.executeJavaScript('api.applicationPick()');}finally{dialog.showOpenDialog=originalReceiptPicker;}
    if(receiptApproval?.path!==receiver.application||!(/^[0-9a-f]{64}$/.test(receiptApproval.sha256)))throw Error('Actual selected application approval missing');
    const receiptRule={id:'desktop-open-receipt',name:'本机指定应用独立回执',enabled:true,kind:'any',sources:[receiptSource],destination:receiptDest,grouping:'year',action:'copy',workflowVersion:1,workflow:[{id:'receiver',type:'openWith',application:receiptApproval,confirmExternal:true}]};
    await main.webContents.executeJavaScript('api.save({rules:['+JSON.stringify(receiptRule)+'],paused:true})');
    const receiptPreview=await main.webContents.executeJavaScript("api.scan(true,'desktop-open-receipt')");
    if(!receiptPreview.some(r=>r.source===receiptInput&&r.workflowPlan?.preview?.[0]?.applicationPreview?.application?.sha256===receiptApproval.sha256)||await fs.stat(receiver.receipt).then(()=>true,()=>false)||await fs.stat(receiptDest).then(()=>true,()=>false))throw Error('Actual native receiver preview launched or wrote files');
    const receiptResult=(await main.webContents.executeJavaScript("api.scan(false,'desktop-open-receipt')")).find(r=>r.source===receiptInput);
    if(receiptResult?.workflowStatus!=='completed'||receiptResult.workflowSteps?.[1]?.desktopRequest!=='submitted'||receiptResult.workflowSteps?.[1]?.applicationOpened!=='unverified')throw Error('Actual native receiver workflow did not record submitted external effect '+JSON.stringify(receiptResult));
    await waitForReceipt(receiver,receiptResult.target,receiptBytes);
    if(!(await fs.readFile(receiptInput)).equals(receiptBytes)||!(await fs.readFile(receiptResult.target)).equals(receiptBytes))throw Error('Actual native receiver modified original or archive');
    const repeatReceipt=(await main.webContents.executeJavaScript("api.scan(false,'desktop-open-receipt')")).find(r=>r.source===receiptInput);
    if(repeatReceipt?.workflowStatus!=='already-done')throw Error('Actual selected app workflow replayed instead of using durable completion state');
    console.log('NATIVE SELECTED APPLICATION INDEPENDENT DOCUMENT RECEIPT PASS');

    const kindSource=path.join(folder,'kind-proof-source'),kindDest=path.join(folder,'kind-proof-archive');await fs.mkdir(kindSource);
    const kindGood=path.join(kindSource,'valid.bin'),kindBad=path.join(kindSource,'unknown.gz'),kindBytes=require('node:zlib').gzipSync(Buffer.from('synthetic fixture only'));
    await fs.writeFile(kindGood,kindBytes);await fs.writeFile(kindBad,'synthetic unknown bytes');
    const kindRule={id:'desktop-file-kind-proof',name:'原始签名真实验收',enabled:true,kind:'any',sources:[kindSource],destination:kindDest,grouping:'year',action:'copy',conditionVersion:2,conditionTree:{type:'group',op:'all',children:[{type:'condition',key:'fileKind',value:'gzip'}]}};
    await main.webContents.executeJavaScript('api.save({rules:['+JSON.stringify(kindRule)+'],paused:true})');
    const kindPreview=await main.webContents.executeJavaScript("api.scan(true,'desktop-file-kind-proof')");
    if(!kindPreview.some(r=>r.source===kindGood&&r.ruleEvidence?.rules?.[0]?.checks?.some(c=>c.key==='fileKind'&&c.passed===true))||!kindPreview.some(r=>r.source===kindBad&&r.error)||await fs.stat(kindDest).then(()=>true,()=>false))throw Error('Actual file kind preview did not preserve unknown boundary');
    const kindResults=await main.webContents.executeJavaScript("api.scan(false,'desktop-file-kind-proof')"),kindResult=kindResults.find(r=>r.source===kindGood);
    if(!kindResult?.target||kindResult.error||kindResult.skipped||!(await fs.readFile(kindResult.target)).equals(kindBytes)||!(await fs.readFile(kindGood)).equals(kindBytes)||!kindResults.some(r=>r.source===kindBad&&r.error)||await fs.readFile(kindBad,'utf8')!=='synthetic unknown bytes')throw Error('Actual file kind rule did not leave verified sources');
    console.log('LOCAL FILE KIND SIGNATURE PREVIEW COPY AND UNKNOWN REFUSAL PASS');
    if(process.platform==='darwin'){
      const declaredSource=path.join(folder,'declared-type-source'),declaredDest=path.join(folder,'declared-type-archive');await fs.mkdir(declaredSource);
      const declaredImage=path.join(declaredSource,'synthetic.jpg'),declaredUnknown=path.join(declaredSource,'unknown.shinian-unregistered-9f7a2'),declaredText=path.join(declaredSource,'synthetic.txt');
      await fs.writeFile(declaredImage,'synthetic bytes not JPEG');await fs.writeFile(declaredUnknown,'unknown registration');await fs.writeFile(declaredText,'text not image');
      const declaredRule={id:'desktop-mac-declared-type',name:'系统登记类型验收',enabled:true,kind:'any',sources:[declaredSource],destination:declaredDest,grouping:'year',action:'copy',conditionVersion:2,conditionTree:{type:'group',op:'all',children:[{type:'condition',key:'macDeclaredType',value:{identifier:'public.image',match:'conforms'}}]}};
      await main.webContents.executeJavaScript('api.save({rules:['+JSON.stringify(declaredRule)+'],paused:true})');
      const declaredPreview=await main.webContents.executeJavaScript("api.scan(true,'desktop-mac-declared-type')");
      if(!declaredPreview.some(r=>r.source===declaredImage&&r.ruleEvidence?.rules?.[0]?.checks?.some(c=>c.key==='macDeclaredType'&&c.passed===true&&c.detail.includes('public.jpeg')))||!declaredPreview.some(r=>r.source===declaredUnknown&&r.error)||await fs.stat(declaredDest).then(()=>true,()=>false))throw Error('Actual macOS registered type preview failed or unknown matched');
      const declaredRun=await main.webContents.executeJavaScript("api.scan(false,'desktop-mac-declared-type')"),declaredDone=declaredRun.find(r=>r.source===declaredImage);
      if(!declaredDone?.target||declaredDone.error||declaredDone.skipped||await fs.readFile(declaredDone.target,'utf8')!=='synthetic bytes not JPEG'||await fs.readFile(declaredImage,'utf8')!=='synthetic bytes not JPEG'||!declaredRun.some(r=>r.source===declaredUnknown&&r.error)||await fs.readFile(declaredUnknown,'utf8')!=='unknown registration'||declaredRun.some(r=>r.source===declaredText&&r.target&&!r.skipped&&!r.error))throw Error('Registered type classification copied wrong file or changed source');
      console.log('MAC REGISTERED UTI HIERARCHY PREVIEW VERIFIED COPY AND UNKNOWN REFUSAL PASS');
    }
    if(process.platform==='win32'){
      const mimeSource=path.join(folder,'registered-mime-source'),mimeDest=path.join(folder,'registered-mime-archive');await fs.mkdir(mimeSource);
      const mimeText=path.join(mimeSource,'synthetic.txt'),mimeUnknown=path.join(mimeSource,'unknown.shinian-unregistered-9f7a2'),mimeBytes=Buffer.from('%PDF-1.4 synthetic not real document');
      await fs.writeFile(mimeText,mimeBytes);await fs.writeFile(mimeUnknown,'unregistered');
      const mimeRule={id:'desktop-windows-registered-mime',name:'Windows登记MIME验收',enabled:true,kind:'any',sources:[mimeSource],destination:mimeDest,grouping:'year',action:'copy',conditionVersion:2,conditionTree:{type:'group',op:'all',children:[{type:'condition',key:'windowsDeclaredMime',value:{mime:'text/*'}}]}};
      await main.webContents.executeJavaScript('api.save({rules:['+JSON.stringify(mimeRule)+'],paused:true})');
      const mimePreview=await main.webContents.executeJavaScript("api.scan(true,'desktop-windows-registered-mime')");
      if(!mimePreview.some(r=>r.source===mimeText&&r.ruleEvidence?.rules?.[0]?.checks?.some(c=>c.key==='windowsDeclaredMime'&&c.passed===true&&c.detail.includes('text/plain')))||!mimePreview.some(r=>r.source===mimeUnknown&&r.error)||await fs.stat(mimeDest).then(()=>true,()=>false))throw Error('Native Windows registered MIME preview failed or unknown matched');
      const mimeRun=await main.webContents.executeJavaScript("api.scan(false,'desktop-windows-registered-mime')"),mimeDone=mimeRun.find(r=>r.source===mimeText);
      if(!mimeDone?.target||mimeDone.error||mimeDone.skipped||!(await fs.readFile(mimeDone.target)).equals(mimeBytes)||!(await fs.readFile(mimeText)).equals(mimeBytes)||!mimeRun.some(r=>r.source===mimeUnknown&&r.error)||await fs.readFile(mimeUnknown,'utf8')!=='unregistered')throw Error('Native Windows registered MIME rule did not preserve both synthetic originals');
      console.log('WINDOWS REGISTERED MIME FAMILY PREVIEW VERIFIED COPY AND UNKNOWN REFUSAL PASS');
    }
    if(process.platform==='linux'){
      const linuxMimeSource=path.join(folder,'linux-registered-mime-source'),linuxMimeDest=path.join(folder,'linux-registered-mime-archive');await fs.mkdir(linuxMimeSource);
      const linuxMimeText=path.join(linuxMimeSource,'synthetic.TXT'),linuxMimeUnknown=path.join(linuxMimeSource,'unknown.shinian-unregistered-9f7a2'),linuxMimeBytes=Buffer.from('%PDF-1.4 synthetic not real document');
      await fs.writeFile(linuxMimeText,linuxMimeBytes);await fs.writeFile(linuxMimeUnknown,'unregistered');
      const linuxMimeRule={id:'desktop-linux-registered-mime',name:'Linux登记MIME验收',enabled:true,kind:'any',sources:[linuxMimeSource],destination:linuxMimeDest,grouping:'year',action:'copy',conditionVersion:2,conditionTree:{type:'group',op:'all',children:[{type:'condition',key:'linuxDeclaredMime',value:{mime:'text/*'}}]}};
      await main.webContents.executeJavaScript('api.save({rules:['+JSON.stringify(linuxMimeRule)+'],paused:true})');
      const linuxMimePreview=await main.webContents.executeJavaScript("api.scan(true,'desktop-linux-registered-mime')");
      if(!linuxMimePreview.some(r=>r.source===linuxMimeText&&r.ruleEvidence?.rules?.[0]?.checks?.some(c=>c.key==='linuxDeclaredMime'&&c.passed===true&&c.detail.includes('text/plain')))||!linuxMimePreview.some(r=>r.source===linuxMimeUnknown&&r.error)||await fs.stat(linuxMimeDest).then(()=>true,()=>false))throw Error('Native Linux registered MIME preview failed or unknown matched');
      const linuxMimeRun=await main.webContents.executeJavaScript("api.scan(false,'desktop-linux-registered-mime')"),linuxMimeDone=linuxMimeRun.find(r=>r.source===linuxMimeText);
      if(!linuxMimeDone?.target||linuxMimeDone.error||linuxMimeDone.skipped||!(await fs.readFile(linuxMimeDone.target)).equals(linuxMimeBytes)||!(await fs.readFile(linuxMimeText)).equals(linuxMimeBytes)||!linuxMimeRun.some(r=>r.source===linuxMimeUnknown&&r.error)||await fs.readFile(linuxMimeUnknown,'utf8')!=='unregistered')throw Error('Native Linux registered MIME rule did not preserve both synthetic originals');
      console.log('LINUX REGISTERED MIME FAMILY PREVIEW VERIFIED COPY AND UNKNOWN REFUSAL PASS');
    }

    const descSource=path.join(folder,'recursive-count-source'),descInput=path.join(descSource,'packet'),descDest=path.join(folder,'recursive-count-archive');
    await fs.mkdir(path.join(descInput,'nested'),{recursive:true});await fs.writeFile(path.join(descInput,'a.txt'),'recursive one');await fs.writeFile(path.join(descInput,'nested','b.txt'),'recursive two');
    const descRule={id:'desktop-descendants',name:'递归目录计数真实验收',enabled:true,kind:'any',sources:[descSource],destination:descDest,grouping:'year',action:'copy',conditionVersion:2,conditionTree:{type:'group',op:'all',children:[{type:'condition',key:'kind',value:'folder'},{type:'condition',key:'childCount',value:{scope:'recursive',op:'eq',kind:'file',value:2,includeHidden:true}},{type:'condition',key:'childCount',value:{scope:'direct',op:'eq',kind:'folder',value:1,includeHidden:true}}]}};
    await main.webContents.executeJavaScript('api.save({rules:['+JSON.stringify(descRule)+'],paused:true})');
    const descPreview=await main.webContents.executeJavaScript("api.scan(true,'desktop-descendants')");
    if(!descPreview.some(r=>r.source===descInput&&r.ruleEvidence?.rules?.[0]?.checks?.some(c=>c.key==='childCount'&&c.passed===true&&c.countSnapshot?.scope==='recursive'&&/^[a-f0-9]{64}$/.test(c.countSnapshot.digest)))||!descPreview.some(r=>r.source===descInput&&r.ruleEvidence?.rules?.[0]?.checks?.some(c=>c.key==='childCount'&&c.passed===true&&c.countSnapshot?.scope==='direct'&&/^[a-f0-9]{64}$/.test(c.countSnapshot.digest))))throw Error('Actual direct and recursive count preview did not match with exact snapshot evidence');
    const descResult=(await main.webContents.executeJavaScript("api.scan(false,'desktop-descendants')")).find(r=>r.source===descInput);
    if(!descResult?.target||descResult.error||descResult.skipped||await fs.readFile(path.join(descResult.target,'nested','b.txt'),'utf8')!=='recursive two'||await fs.readFile(path.join(descInput,'a.txt'),'utf8')!=='recursive one')throw Error('Actual recursive count rule did not safely copy folder');
    console.log('DIRECT RECURSIVE COUNT EXACT SNAPSHOT VERIFIED COPY PASS');
    const lockProbeSource=path.join(folder,'native-lock-source'),lockProbeDest=path.join(folder,'native-lock-archive'),lockProbeInput=path.join(lockProbeSource,'held.txt');
    await fs.mkdir(lockProbeSource);await fs.writeFile(lockProbeInput,'independent native lock fixture');
    const lockProbeProvider=process.platform==='win32'?'windowsShare':'posixFlock';
    const lockProbeRules=[{id:'native-lock-ignore',name:'真实协作/共享冲突忽略',enabled:true,kind:'any',sources:[lockProbeSource],action:'ignore',conditionVersion:2,conditionTree:{type:'group',op:'all',children:[{type:'condition',key:'nativeLock',value:{provider:lockProbeProvider,blocked:true}}]}},{id:'native-lock-copy',name:'原生锁探测后安全复制',enabled:true,kind:'any',sources:[lockProbeSource],destination:lockProbeDest,grouping:'year',action:'copy',conditionVersion:2,conditionTree:{type:'group',op:'all',children:[{type:'condition',key:'nativeLock',value:{provider:lockProbeProvider,blocked:false}}]}}];
    await main.webContents.executeJavaScript('api.save({rules:'+JSON.stringify(lockProbeRules)+',paused:true})');
    const releaseLockProbe=await require('../fixtures/native-lock-holder.cjs').hold(lockProbeInput,path.join(folder,'native-lock-holder-build'));
    try{
      const lockProbeDiag=await main.webContents.executeJavaScript('api.diagnose('+JSON.stringify(lockProbeInput)+')');
      if(lockProbeDiag.winnerRuleId!=='native-lock-ignore'||!lockProbeDiag.rules[0].checks.some(c=>c.key==='nativeLock'&&c.passed===true&&c.detail.includes('冲突'))||await fs.stat(lockProbeDest).then(()=>true,()=>false))throw Error('Actual independent native holder did not match only non-writing ignore rule');
    }finally{await releaseLockProbe();}
    const lockProbePreview=await main.webContents.executeJavaScript("api.scan(true,'native-lock-copy')");
    if(!lockProbePreview.some(r=>r.source===lockProbeInput&&r.ruleEvidence?.rules?.[0]?.checks?.some(c=>c.key==='nativeLock'&&c.passed===true))||await fs.stat(lockProbeDest).then(()=>true,()=>false))throw Error('Actual released native lock preview did not match');
    const lockProbeResult=(await main.webContents.executeJavaScript("api.scan(false,'native-lock-copy')")).find(r=>r.source===lockProbeInput);
    if(!lockProbeResult?.target||lockProbeResult.error||lockProbeResult.skipped||await fs.readFile(lockProbeResult.target,'utf8')!=='independent native lock fixture'||await fs.readFile(lockProbeInput,'utf8')!=='independent native lock fixture')throw Error('Actual released native lock rule did not copy safely');
    console.log('INDEPENDENT NATIVE LOCK CONFLICT IGNORE AND RELEASED VERIFIED COPY PASS');

    if(process.platform==='win32'){
      const originSource=path.join(folder,'origin-path-source'),originDest=path.join(folder,'origin-path-archive');await fs.mkdir(originSource);const input=path.join(originSource,'fixture.txt');await fs.writeFile(input,'source path actual fixture');await fs.writeFile(input+':Zone.Identifier','[ZoneTransfer]\r\nHostUrl=https://example.com/reports/private-fixture?key=private-token#private-fragment\r\n');
      const originRule={id:'desktop-origin-path',name:'来源路径真实验收',enabled:true,kind:'any',sources:[originSource],destination:originDest,grouping:'year',action:'copy',conditionVersion:2,conditionTree:{type:'group',op:'all',children:[{type:'condition',key:'kind',value:'file'},{type:'condition',key:'downloadPath',value:{field:'hosturl',host:'example.com',includeSubdomains:false,scheme:'https',pathname:'/reports',match:'segmentPrefix'}}]}};
      await main.webContents.executeJavaScript('api.save({rules:['+JSON.stringify(originRule)+'],paused:true})');const preview=await main.webContents.executeJavaScript("api.scan(true,'desktop-origin-path')");
      if(!preview.some(r=>r.source===input&&r.ruleEvidence?.rules?.[0]?.checks?.some(c=>c.key==='downloadPath'&&c.passed===true))||/private-fixture|private-token|private-fragment/.test(JSON.stringify(preview)))throw Error('Actual Windows source path preview did not match without leaking data');
      const originalStream=await fs.readFile(input+':Zone.Identifier');const actual=(await main.webContents.executeJavaScript("api.scan(false,'desktop-origin-path')")).find(r=>r.source===input);
      if(!actual?.target||actual.error||actual.skipped||!(await fs.readFile(actual.target+':Zone.Identifier')).equals(originalStream)||!(await fs.readFile(input+':Zone.Identifier')).equals(originalStream))throw Error('Actual Windows origin file copy did not preserve and verify Mark-of-the-Web');
    }
    if(['darwin','linux'].includes(process.platform)){
      const linkSource=path.join(folder,'native-link-source'),linkDest=path.join(folder,'native-link-archive'),linkOutput=path.join(folder,'native-link-output');
      await fs.mkdir(linkSource);await fs.mkdir(linkOutput);const linkInput=path.join(linkSource,'文件 with space.txt');await fs.writeFile(linkInput,'original local link fixture');
      const type=process.platform==='darwin'?'macAlias':'linuxLink',linkRule={id:'desktop-platform-link',name:'本机真实文件链接',enabled:true,kind:'file',sources:[linkSource],destination:linkDest,grouping:'year',action:'copy',workflowVersion:1,workflow:[{id:'link',type,directory:linkOutput,conflictPolicy:'rename'}]};
      await main.webContents.executeJavaScript('api.save({rules:['+JSON.stringify(linkRule)+'],paused:true})');
      const preview=await main.webContents.executeJavaScript("api.scan(true,'desktop-platform-link')");if(!preview.some(r=>r.workflowPlan?.preview?.[0]?.type===type)||(await fs.readdir(linkOutput)).length)throw Error('Native link preview must not generate data');
      const linked=(await main.webContents.executeJavaScript("api.scan(false,'desktop-platform-link')")).find(r=>r.source===linkInput);
      if(linked?.workflowStatus!=='completed'||!linked.workflowSteps[1].shortcutEvidence||await fs.readFile(linkInput,'utf8')!=='original local link fixture')throw Error('Actual platform file link did not preserve input '+JSON.stringify(linked));
      const prev=linked.workflowSteps[0].output;await fromApp('platform-link').verify(type,prev,linked.target);
    }
    const mediaSourceDir=path.join(folder,'media-source'),mediaDest=path.join(folder,'media-archive'),mediaLibrary=path.join(folder,'media-library');
    await fs.mkdir(mediaSourceDir);await fs.mkdir(mediaLibrary);const mediaInput=path.join(mediaSourceDir,'photo.png'),mediaBytes=require('../fixtures/synthetic-media.cjs')['solid.png'];await fs.writeFile(mediaInput,mediaBytes);
    if(await main.webContents.executeJavaScript("api.mediaLibraryDirectory('photo')")!==app.getPath('pictures'))throw Error('Actual OS-known pictures folder differs');
    const mediaRule={id:'desktop-media',name:'本地媒体库真实桌面验收',enabled:true,kind:'file',sources:[mediaSourceDir],destination:mediaDest,grouping:'year',action:'copy',workflowVersion:1,workflow:[{id:'library',type:'mediaLibrary',libraryType:'photo',directory:mediaLibrary,conflictPolicy:'rename',confirmLibrary:true}]};
    await main.webContents.executeJavaScript('api.save({rules:['+JSON.stringify(mediaRule)+'],paused:true})');
    const mediaPreview=await main.webContents.executeJavaScript("api.scan(true,'desktop-media')");
    if(!mediaPreview.some(r=>r.workflowPlan?.preview?.[0]?.mediaPreview?.format==='png')||(await fs.readdir(mediaLibrary)).length)throw Error('Media preview must be read-only');
    const mediaResult=(await main.webContents.executeJavaScript("api.scan(false,'desktop-media')")).find(r=>r.source===mediaInput);
    if(mediaResult?.workflowStatus!=='completed'||mediaResult.workflowSteps[1].mediaLibraryEvidence?.applicationIndex!=='unverified'||!mediaResult.workflowSteps[1].mediaLibraryEvidence.localCopyVerified)throw Error('Desktop media local library copy failed '+JSON.stringify(mediaResult));
    for(const file of [mediaInput,mediaResult.workflowSteps[0].output,mediaResult.target])if(!(await fs.readFile(file)).equals(mediaBytes))throw Error('Local library import changed original or output bytes');
    const continueSourceDir=path.join(folder,'continue-source'),continueCopy=path.join(folder,'continue-copy'),continueMove=path.join(folder,'continue-move');await fs.mkdir(continueSourceDir);
    const continueInput=path.join(continueSourceDir,'continue.txt');await fs.writeFile(continueInput,'actual ordered rule continuation');
    const copyRule={id:'desktop-continue-a',name:'复制后继续',enabled:true,kind:'file',sources:[continueSourceDir],destination:continueCopy,grouping:'year',action:'copy',continueAfterCopy:true,conflictPolicy:'rename'},moveRule={...copyRule,id:'desktop-continue-b',name:'第二条规则',destination:continueMove,action:'move',continueAfterCopy:false};
    await main.webContents.executeJavaScript('api.save({rules:'+JSON.stringify([copyRule,moveRule])+',paused:true})');
    const continuePreview=await main.webContents.executeJavaScript('api.scan(true)');if(continuePreview.filter(r=>r.source===continueInput).map(r=>r.ruleId).join(',')!=='desktop-continue-a,desktop-continue-b'||await fs.stat(continueCopy).then(()=>true,()=>false))throw Error('Ordered continuation preview must be read-only and show both rules');
    const continueResults=(await main.webContents.executeJavaScript('api.scan(false)')).filter(r=>r.source===continueInput);
    if(continueResults.length!==2||continueResults[0].continuationIntent?.status!=='completed'||continueResults[1].ruleId!=='desktop-continue-b'||await fs.stat(continueInput).then(()=>true,()=>false))throw Error('Actual desktop ordered rule continuation failed '+JSON.stringify(continueResults));
    for(const r of continueResults)if(await fs.readFile(r.target,'utf8')!=='actual ordered rule continuation')throw Error('Continuation lost an independently archived copy');
    if(process.platform==='win32'){
      const shortcutSourceDir=path.join(folder,'shortcut-source'),shortcutDest=path.join(folder,'shortcut-archive'),shortcutOutput=path.join(folder,'shortcut-output');
      await fs.mkdir(shortcutSourceDir,{recursive:true});await fs.mkdir(shortcutOutput,{recursive:true});
      const shortcutSource=path.join(shortcutSourceDir,'示例文件.txt');await fs.writeFile(shortcutSource,'native shell link fixture');
      const shortcutRule={id:'desktop-shortcut',name:'真实Windows快捷方式',enabled:true,kind:'file',sources:[shortcutSourceDir],destination:shortcutDest,grouping:'year',action:'copy',conflictPolicy:'rename',workflowVersion:1,workflow:[{id:'shortcut',type:'shortcut',directory:shortcutOutput,conflictPolicy:'rename'}]};
      await main.webContents.executeJavaScript('api.save({rules:['+JSON.stringify(shortcutRule)+'],paused:true})');
      const shortcutPreview=await main.webContents.executeJavaScript("api.scan(true,'desktop-shortcut')");
      if(!shortcutPreview.some(x=>x.workflowPlan?.preview?.[0]?.type==='shortcut')||(await fs.readdir(shortcutOutput)).length)throw new Error('Shortcut preview must be read-only');
      const records=await main.webContents.executeJavaScript("api.scan(false,'desktop-shortcut')"),record=records.find(r=>r.source===shortcutSource);
      if(record?.workflowStatus!=='completed'||!record.target.endsWith('.lnk')||!record.workflowSteps[1].shortcutEvidence)throw new Error('Native Windows shortcut failed '+JSON.stringify(record));
      const target=shell.readShortcutLink(record.target).target;
      if((await fs.realpath(target)).toLowerCase()!==(await fs.realpath(record.workflowSteps[0].output)).toLowerCase()||await fs.readFile(target,'utf8')!=='native shell link fixture'||await fs.readFile(shortcutSource,'utf8')!=='native shell link fixture')throw Error('Actual Windows link destination or retained original incorrect');
    }
    // Actual no-effect rule in the desktop process: ignored filename year
    // must never trigger the normal metadata correction or later trash.
    const ignoreDir=path.join(folder,'ignore-source');await fs.mkdir(ignoreDir,{recursive:true});const ignoreFile=path.join(ignoreDir,'保留2012年.txt');await fs.writeFile(ignoreFile,'must keep');
    const beforeIgnore=await fs.stat(ignoreFile,{bigint:true});
    const ignoreBase={enabled:true,kind:'file',sources:[ignoreDir],grouping:'year'},ignoreRules=[{...ignoreBase,id:'desktop-pass',name:'继续匹配',action:'continue'},{...ignoreBase,id:'desktop-ignore',name:'忽略保留',action:'ignore',contains:'保留'},{...ignoreBase,id:'desktop-danger',name:'后续危险动作',action:'trash'}];
    await main.webContents.executeJavaScript('api.save({rules:'+JSON.stringify(ignoreRules)+',paused:true,datePolicy:{enabled:true,fixModified:true}})');
    const ignored=await main.webContents.executeJavaScript('api.scan(false)'),ignoredRecord=ignored.find(r=>r.source===ignoreFile),afterIgnore=await fs.stat(ignoreFile,{bigint:true});
    if(!ignoredRecord?.ignoredByRule||ignoredRecord.ruleEvidence?.rules[0]?.status!=='matched-continue'||beforeIgnore.mtimeNs!==afterIgnore.mtimeNs||beforeIgnore.birthtimeNs!==afterIgnore.birthtimeNs||await fs.readFile(ignoreFile,'utf8')!=='must keep')throw Error('Desktop ignore changed source or did not stop later action');
    // Real standalone in-place rule: exact same directory, no metadata write,
    // no repeated prefix, recovery ledger exposed through preload, and undo.
    const renameDir=path.join(folder,'standalone-rename-source');await fs.mkdir(renameDir);const renameSource=path.join(renameDir,'2012-report.txt'),renameTarget=path.join(renameDir,'verified-2012-report.txt');await fs.writeFile(renameSource,'standalone rename fixture');
    const originalRenameStat=await fs.stat(renameSource,{bigint:true});
    const renameRule={id:'desktop-in-place-rename',name:'独立原地改名',enabled:true,kind:'file',sources:[renameDir],action:'rename',conflictPolicy:'skip',renameTemplate:'verified-{name}{ext}',pruneEmptyDirs:false};
    await main.webContents.executeJavaScript('api.save({rules:'+JSON.stringify([renameRule])+',paused:true,datePolicy:{enabled:true,fixModified:true}})');
    await main.webContents.executeJavaScript(`(async()=>{const tick=()=>new Promise(r=>setTimeout(r,40));document.querySelector('[data-tab="rules"]').click();await tick();const row=[...document.querySelectorAll('#ruleList .rule-card')].find(r=>r.textContent.includes('独立原地改名'));if(!row)throw Error('Standalone rule card missing');row.querySelector('.rule-card-footer .rule-btn-group:last-child button:nth-last-child(2)').click();await tick();const form=document.getElementById('ruleForm');if(!document.getElementById('editor').open||form.elements.action.value!=='rename'||document.getElementById('standaloneRenameTemplate').value!=='verified-{name}{ext}'||form.elements.destination.getClientRects().length)throw Error('Standalone rename rule editor exposes wrong fields');form.requestSubmit();for(let n=0;n<100&&document.getElementById('editor').open;n++)await tick();if(document.getElementById('editor').open)throw Error('Standalone rename rule editor could not save');})()`);
    const renamePreview=(await main.webContents.executeJavaScript("api.scan(true,'desktop-in-place-rename')")).find(r=>r.source===renameSource);
    if(renamePreview?.target!==renameTarget||renamePreview.dateNormalization.changed||await fs.stat(renameTarget).then(()=>true,()=>false))throw Error('Standalone rename preview not read-only');
    const renameDone=(await main.webContents.executeJavaScript("api.scan(false,'desktop-in-place-rename')")).find(r=>r.source===renameSource);
    if(renameDone?.target!==renameTarget||renameDone.error||renameDone.skipped||!renameDone.renameAttemptId||!renameDone.fastMove||await fs.stat(renameSource).then(()=>true,()=>false)||await fs.readFile(renameTarget,'utf8')!=='standalone rename fixture')throw Error('Actual standalone rename failed '+JSON.stringify(renameDone));
    const afterRename=await fs.stat(renameTarget,{bigint:true});if(afterRename.ino!==originalRenameStat.ino||afterRename.mtimeNs!==originalRenameStat.mtimeNs)throw Error('Standalone rename changes identity or dates');
    const renameAgain=(await main.webContents.executeJavaScript("api.scan(false,'desktop-in-place-rename')")).find(r=>r.source===renameTarget);if(!renameAgain?.renameAttemptBlocked)throw Error('Standalone rename replay not blocked');
    const renameLedger=await main.webContents.executeJavaScript('api.renameAttempts({includeCompleted:true})');if(!renameLedger.rows.some(r=>r.id===renameDone.renameAttemptId&&r.phase==='done'))throw Error('Standalone rename ledger not available via preload');
    await main.webContents.executeJavaScript('api.undo('+JSON.stringify(renameDone.id)+')');if(await fs.readFile(renameSource,'utf8')!=='standalone rename fixture'||await fs.stat(renameTarget).then(()=>true,()=>false))throw Error('Standalone rename undo failed');
    const afterUndo=(await main.webContents.executeJavaScript("api.scan(false,'desktop-in-place-rename')")).find(r=>r.source===renameSource);if(!afterUndo?.renameAttemptBlocked)throw Error('Standalone rename replay after undo not blocked');
    console.log('STANDALONE IN-PLACE RULE RENAME PREVIEW HISTORY UNDO PASS');
    const zipSourceDir=path.join(folder,'zip-source'),zipOutput=path.join(folder,'zip-output'),zipExtract=path.join(folder,'zip-extract');
    await Promise.all([zipSourceDir,zipOutput,zipExtract].map(p=>fs.mkdir(p,{recursive:true})));
    const zipSource=path.join(zipSourceDir,'zip-fixture.txt');await fs.writeFile(zipSource,'desktop zip fixture bytes');
    const zipRule={id:'desktop-zip',name:'ZIP动作链',enabled:true,kind:'file',sources:[zipSourceDir],destination:workflowDest,grouping:'year',action:'copy',conflictPolicy:'rename',captureVersion:1,capturePattern:'^(?<label>zip-fixture)\\.txt$',captureDefinitions:[{name:'label',type:'text'}],renameTemplate:'{capture.label}{ext}',workflowVersion:1,workflow:[{id:'zip',type:'zip',directory:zipOutput,conflictPolicy:'skip'},{id:'extract',type:'unzip',directory:zipExtract,conflictPolicy:'skip'},{id:'local-tag',type:'localMetadata',mode:'addTags',template:true,tags:['desktop-tag','{capture.label:upper}']}]};
    await main.webContents.executeJavaScript(`api.save({rules:[${JSON.stringify(zipRule)}],paused:true})`);
    const zipPreview=await main.webContents.executeJavaScript("api.scan(true,'desktop-zip')");
    if(!zipPreview.some(x=>x.ruleEvidence?.capture?.status==='matched'&&x.workflowPlan?.preview?.map(s=>s.type).join(',')==='zip,unzip,localMetadata')||(await fs.readdir(zipOutput)).length)throw new Error('ZIP preview must be read-only');
    const zipRun=await main.webContents.executeJavaScript("api.scan(false,'desktop-zip')"),zipDone=zipRun.find(x=>x.source===zipSource);
    if(zipDone?.workflowStatus!=='completed'||zipDone.workflowSteps.length!==4||!zipDone.workflowSteps[3].localMetadata?.after.tags.includes('desktop-tag')||!zipDone.workflowSteps[3].localMetadata?.after.tags.includes('ZIP-FIXTURE')||await fs.readFile(path.join(zipDone.target,'zip-fixture.txt'),'utf8')!=='desktop zip fixture bytes'||await fs.readFile(zipSource,'utf8')!=='desktop zip fixture bytes')throw new Error('Packaged ZIP workflow failed '+JSON.stringify(zipDone));
    const metaHistory=(await main.webContents.executeJavaScript('api.state()')).history.find(h=>h.workflowRunId===zipDone.workflowRunId),metaEvent=zipDone.workflowSteps[3].localMetadata.eventId;
    if(!metaHistory?.id||!metaEvent)throw Error('Missing durable metadata-only undo identity');
    const restoredMeta=await main.webContents.executeJavaScript('api.undoLocalMetadata('+JSON.stringify(metaHistory.id)+','+JSON.stringify(metaEvent)+')');
    const readRestored=await fromApp('local-metadata').readLocalMetadata(zipDone.target);
    if(!restoredMeta.revertedAt||readRestored.tags.length||await fs.readFile(path.join(zipDone.target,'zip-fixture.txt'),'utf8')!=='desktop zip fixture bytes')throw Error('Actual metadata-only undo failed or changed payload');
    if(!zipDone.ruleStateEvidence||fromApp('rule-state').stats().successes<1)throw new Error('Durable actual successful rule state was not persisted');
    // Real IPC persistence and merge: only the native file picker is replaced by a synthetic selection.
    const syncFile=path.join(folder,'rule-sync.json'),incomingFile=path.join(folder,'incoming-sync.json'),oldSaveDialog=dialog.showSaveDialog,oldOpenDialog=dialog.showOpenDialog;
    try{
      dialog.showSaveDialog=async()=>({canceled:false,filePath:syncFile});
      const exported=await main.webContents.executeJavaScript('api.ruleSyncExport()');
      if(exported.file!==syncFile||!exported.state.ruleSync?.channel)throw new Error('Desktop rule synchronization export failed');
      const syncModule=fromApp('rule-sync'),first=await syncModule.readSnapshot(syncFile);
      await main.webContents.executeJavaScript('(async()=>api.save({rules:(await api.state()).rules.map(r=>({...r,name:"本机修改"}))}))()');
      const revised=syncModule.makeSnapshot(first.snapshot.rules.map(r=>({...r,name:'远端修改'})),first.snapshot.channel,first.snapshot.revision);
      await fs.writeFile(incomingFile,JSON.stringify(revised));dialog.showOpenDialog=async()=>({canceled:false,filePaths:[incomingFile]});
      let syncPlan=await main.webContents.executeJavaScript('api.ruleSyncPreview()');
      if(syncPlan.rows[0]?.status!=='conflict')throw new Error('Desktop rule synchronization lost conflicting local edit');
      // A verbatim replacement is still not the file the user previewed.
      const previousBytes=await fs.readFile(incomingFile);await fs.rename(incomingFile,incomingFile+'.prior');await fs.writeFile(incomingFile,previousBytes);
      const denied=await main.webContents.executeJavaScript('api.ruleSyncConfirm('+JSON.stringify(syncPlan.token)+','+JSON.stringify({[syncPlan.rows[0].id]:'incoming'})+').then(()=>"",e=>e.message)');
      if(!denied.includes('已变化')||(await main.webContents.executeJavaScript('api.state()')).rules[0].name!=='本机修改')throw Error('Replaced sync snapshot incorrectly modified rules');
      syncPlan=await main.webContents.executeJavaScript('api.ruleSyncPreview()');
      const merged=await main.webContents.executeJavaScript('api.ruleSyncConfirm('+JSON.stringify(syncPlan.token)+','+JSON.stringify({[syncPlan.rows[0].id]:'incoming'})+')');
      if(merged.rules[0].enabled||merged.rules[0].name!=='远端修改'||!merged.ruleSync.revision)throw new Error('Desktop rule synchronization did not retain safe stopped incoming state');
      const disk=JSON.parse(await fs.readFile(path.join(profile,'settings.json'),'utf8'));
      if(disk.rules[0].enabled||disk.ruleSync.revision!==revised.revision)throw new Error('Desktop sync state was not persisted');
      // Explicit native action remains machine-local and is never exported
      // with a permission that a receiving device could re-enable.
      const localNativeSource=path.join(folder,'sync-auth-source');await fs.mkdir(localNativeSource);const localNative={id:'sync-native-local',name:'本机锁定授权',enabled:false,kind:'file',sources:[localNativeSource],destination:path.join(folder,'sync-auth-archive'),action:'copy',grouping:'year',workflowVersion:1,workflow:[{id:'local-lock',type:'nativeReadonly',attribute:'macImmutable',readonly:true,confirmNative:true}]};
      await main.webContents.executeJavaScript('api.save({paused:true,rules:['+JSON.stringify(localNative)+']})');
      const nativeSnapshot=path.join(folder,'rule-sync-no-native-auth.json');dialog.showSaveDialog=async()=>({canceled:false,filePath:nativeSnapshot});
      await main.webContents.executeJavaScript('api.ruleSyncExport()');
      const rawNative=await fs.readFile(nativeSnapshot,'utf8'),exportedNative=JSON.parse(rawNative).rules[0];
      if(exportedNative.enabled||exportedNative.workflow||/confirmNative|macImmutable/.test(rawNative))throw Error('Native operation authority leaked in actual rule snapshot');
      await main.webContents.executeJavaScript('api.save({paused:true,rules:'+JSON.stringify(merged.rules)+'})');
      console.log('RULE SYNC IDENTICAL REPLACEMENT REFUSAL AND NATIVE AUTHORIZATION STRIPPING PASS');
    }finally{dialog.showSaveDialog=oldSaveDialog;dialog.showOpenDialog=oldOpenDialog;}
    await main.webContents.executeJavaScript("document.querySelector('[data-tab=overview]').click()");
    const {ContentRecognizer}=fromApp('content');const recognizer=new ContentRecognizer(path.join(folder,'smoke-content.sqlite'));
    try{
      const {createCanvas}=require('@napi-rs/canvas');const canvas=createCanvas(700,160),context=canvas.getContext('2d');context.fillStyle='white';context.fillRect(0,0,700,160);context.fillStyle='black';context.font='bold 55px Arial';context.fillText('INVOICE 2026',25,100);const image=path.join(folder,'invoice.png');await fs.writeFile(image,canvas.toBuffer('image/png'));
      if(!/invoice/i.test(await recognizer.text(image)))throw new Error('桌面运行时 OCR 失败');
    }finally{await recognizer.close();}
    await retainFixtureCustody(4);
    // Native OS encryption and offline WebDAV workflow preview.
    if(process.platform==='win32'){
      const remoteProfiles=await main.webContents.executeJavaScript("api.webdavProfileAdd({name:'test WebDAV',url:'https://example.invalid/dav/',username:'fixture-user',password:'synthetic-remote-secret'})");
      if(!remoteProfiles.available||remoteProfiles.profiles.length!==1||JSON.stringify(remoteProfiles).includes('synthetic-remote-secret'))throw Error('Native WebDAV credential profile missing or leaked');
      const remoteId=remoteProfiles.profiles[0].id,remoteSource=path.join(folder,'webdav-preview-source'),remoteArchive=path.join(folder,'webdav-preview-archive');await fs.mkdir(remoteSource);await fs.writeFile(path.join(remoteSource,'preview.txt'),'only preview');
      const remoteRule={id:'desktop-webdav-preview',name:'离线预览远端',enabled:true,kind:'file',sources:[remoteSource],destination:remoteArchive,action:'copy',grouping:'year',workflowVersion:1,workflow:[{id:'upload',type:'webdav',profileId:remoteId,confirmExternal:true}]};
      await main.webContents.executeJavaScript('api.save({rules:['+JSON.stringify(remoteRule)+'],paused:true})');
      const remotePreview=await main.webContents.executeJavaScript("api.scan(true,'desktop-webdav-preview')");
      if(!remotePreview.some(x=>x.workflowPlan?.preview?.[0]?.remoteDestination==='https://example.invalid/dav/preview.txt'))throw Error('Offline remote destination preview mismatch');
      await fs.access(remoteArchive).then(()=>{throw Error('WebDAV preview created an archive');},()=>{});
      for(const name of ['.shinian-webdav-profiles.sqlite','.shinian-webdav-profiles.sqlite-wal']){const data=await fs.readFile(path.join(profile,name)).catch(()=>null);if(data&&data.includes(Buffer.from('synthetic-remote-secret')))throw Error('Remote password was stored plaintext');}
      await main.webContents.executeJavaScript('api.webdavProfileDelete('+JSON.stringify(remoteId)+')');
      const fakePin='SHA256:'+Buffer.alloc(32,9).toString('base64').replace(/=+$/,'');
      const sftpProfiles=await main.webContents.executeJavaScript('api.webdavProfileAdd('+JSON.stringify({name:'SFTP fixture',url:'sftp://example.invalid/archive/',username:'fixture',password:'synthetic-sftp-secret',hostFingerprint:fakePin})+')');
      const sftpId=sftpProfiles.profiles[0]?.id;if(!sftpId||JSON.stringify(sftpProfiles).includes('synthetic-sftp-secret')||JSON.stringify(sftpProfiles).includes(fakePin))throw Error('SFTP native credential profile missing or leaked');
      const sftpRule={...remoteRule,id:'desktop-sftp-preview',workflow:[{id:'upload',type:'sftp',profileId:sftpId,confirmExternal:true}]};
      await main.webContents.executeJavaScript('api.save({rules:['+JSON.stringify(sftpRule)+'],paused:true})');
      const sftpPreview=await main.webContents.executeJavaScript("api.scan(true,'desktop-sftp-preview')");if(!sftpPreview.some(x=>x.workflowPlan?.preview?.[0]?.remoteDestination==='sftp://example.invalid/archive/preview.txt'))throw Error('SFTP offline preview failed');
      await fs.access(remoteArchive).then(()=>{throw Error('SFTP preview created local archive');},()=>{});
      const encrypted=await fs.readFile(path.join(profile,'.shinian-webdav-profiles.sqlite'));if(encrypted.includes(Buffer.from('synthetic-sftp-secret'))||encrypted.includes(Buffer.from(fakePin)))throw Error('SFTP profile plaintext leak');
      await main.webContents.executeJavaScript('api.webdavProfileDelete('+JSON.stringify(sftpId)+')');
      const ftpsProfiles=await main.webContents.executeJavaScript('api.webdavProfileAdd('+JSON.stringify({name:'FTPS fixture',url:'ftps://example.invalid/archive/',username:'fixture',password:'synthetic-ftps-secret'})+')');
      const ftpsId=ftpsProfiles.profiles[0]?.id;if(!ftpsId||JSON.stringify(ftpsProfiles).includes('synthetic-ftps-secret'))throw Error('FTPS profile missing or leaked');
      const ftpsRule={...remoteRule,id:'desktop-ftps-preview',workflow:[{id:'upload',type:'ftps',profileId:ftpsId,confirmExternal:true}]};
      await main.webContents.executeJavaScript('api.save({rules:['+JSON.stringify(ftpsRule)+'],paused:true})');
      const ftpsPreview=await main.webContents.executeJavaScript("api.scan(true,'desktop-ftps-preview')");if(!ftpsPreview.some(x=>x.workflowPlan?.preview?.[0]?.remoteDestination==='ftps://example.invalid/archive/（服务器生成唯一文件名）'))throw Error('FTPS offline preview failed');
      await fs.access(remoteArchive).then(()=>{throw Error('FTPS preview created archive');},()=>{});
      await main.webContents.executeJavaScript('api.webdavProfileDelete('+JSON.stringify(ftpsId)+')');
    }
    // Actual native read-only workflow, committed archive and explicit exact
    // history restoration through desktop IPC. Only synthetic fixture bytes.
    const attributeSource=path.join(folder,'readonly-source'),attributeArchive=path.join(folder,'readonly-archive');await fs.mkdir(attributeSource);const attributeFile=path.join(attributeSource,'fixture.txt');await fs.writeFile(attributeFile,'readonly test');
    const attributeRule={id:'desktop-native-readonly',name:'系统只读',enabled:true,kind:'file',sources:[attributeSource],destination:attributeArchive,action:'copy',grouping:'year',workflowVersion:1,workflow:[{id:'readonly',type:'nativeReadonly',readonly:true,confirmNative:true}]};
    await main.webContents.executeJavaScript('api.save({rules:['+JSON.stringify(attributeRule)+'],paused:true})');
    const attributePreview=await main.webContents.executeJavaScript("api.scan(true,'desktop-native-readonly')");if(!attributePreview.some(x=>x.workflowPlan?.preview?.[0]?.type==='nativeReadonly'))throw Error('Native readonly offline preview failed');
    await fs.access(attributeArchive).then(()=>{throw Error('Readonly preview wrote archive');},()=>{});
    const attributeRun=await main.webContents.executeJavaScript("api.scan(false,'desktop-native-readonly')"),attributeDone=attributeRun.find(r=>r.source===attributeFile);
    if(attributeDone?.workflowStatus!=='completed'||!attributeDone.workflowSteps.at(-1).nativeEvidence?.after||((await fs.stat(attributeDone.target)).mode&0o222)!==0||((await fs.stat(attributeFile)).mode&0o222)===0)throw Error('Actual native readonly workflow failed '+JSON.stringify(attributeDone));
    const attributeHistory=(await main.webContents.executeJavaScript('api.state()')).history.find(h=>h.workflowRunId===attributeDone.workflowRunId);
    const attributeRestored=await main.webContents.executeJavaScript('api.undoNativeReadonly('+JSON.stringify(attributeHistory.id)+','+JSON.stringify(attributeDone.workflowSteps.at(-1).index)+')');
    if(attributeRestored.after||((await fs.stat(attributeDone.target)).mode&0o222)===0||await fs.readFile(attributeDone.target,'utf8')!=='readonly test')throw Error('Actual readonly history restoration failed');
    if(process.platform==='darwin'){
      const immutableSource=path.join(folder,'immutable-source'),immutableArchive=path.join(folder,'immutable-archive');
      await fs.mkdir(immutableSource);const immutableInput=path.join(immutableSource,'fixture.txt');await fs.writeFile(immutableInput,'native user locked archive bytes');
      const clearFixtureFlag=await require('../fixtures/mac-flag-fixture.cjs').makeFlagFixture(folder),macFlag=fromApp('mac-immutable-action');
      const immutableRule={id:'desktop-mac-immutable',name:'Mac用户锁定',enabled:true,kind:'file',sources:[immutableSource],destination:immutableArchive,action:'copy',grouping:'year',workflowVersion:1,workflow:[{id:'immutable',type:'nativeReadonly',attribute:'macImmutable',readonly:true,confirmNative:true}]};
      await main.webContents.executeJavaScript('api.save({rules:['+JSON.stringify(immutableRule)+'],paused:true})');
      const immutablePreview=(await main.webContents.executeJavaScript("api.scan(true,'desktop-mac-immutable')")).find(r=>r.source===immutableInput);
      if(immutablePreview?.workflowPlan?.preview?.[0]?.nativePreview?.attribute!=='macImmutable'||await fs.stat(immutableArchive).then(()=>true,()=>false))throw Error('Mac immutable preview did not remain read only');
      let immutableTarget=immutablePreview.target;try{
        const immutableDone=(await main.webContents.executeJavaScript("api.scan(false,'desktop-mac-immutable')")).find(r=>r.source===immutableInput);immutableTarget=immutableDone?.target||immutableTarget;
        if(immutableDone?.workflowStatus!=='completed'||immutableDone.workflowSteps.at(-1).nativeEvidence?.attribute!=='macImmutable'||!await macFlag.readOwnerFlag(immutableTarget)||await macFlag.readOwnerFlag(immutableInput)||((await fs.stat(immutableTarget)).mode&0o222)===0||await fs.readFile(immutableTarget,'utf8')!=='native user locked archive bytes')throw Error('Actual native macOS user flag workflow failed '+JSON.stringify(immutableDone));
        const immutableHistory=(await main.webContents.executeJavaScript('api.state()')).history.find(h=>h.workflowRunId===immutableDone.workflowRunId),stepIndex=immutableDone.workflowSteps.at(-1).index;
        const deniedUndo=await main.webContents.executeJavaScript('api.undo('+JSON.stringify(immutableHistory.id)+').then(()=>"",e=>e.message)');
        const deniedUnlock=await main.webContents.executeJavaScript('api.undoNativeReadonly('+JSON.stringify(immutableHistory.id)+','+stepIndex+').then(()=>"",e=>e.message)');
        if(!deniedUndo.includes('先在同一历史步骤')||!deniedUnlock.includes('明确确认')||!await macFlag.readOwnerFlag(immutableTarget))throw Error('Mac immutable ordinary undo or unconfirmed unlock was not refused');
        const restoredFlag=await main.webContents.executeJavaScript('api.undoNativeReadonly('+JSON.stringify(immutableHistory.id)+','+stepIndex+',true)');
        if(restoredFlag.after||!restoredFlag.contentVerified||await macFlag.readOwnerFlag(immutableTarget)||await fs.readFile(immutableTarget,'utf8')!=='native user locked archive bytes')throw Error('Mac immutable exact history restoration failed');
        const restoredHistory=(await main.webContents.executeJavaScript('api.state()')).history.find(h=>h.id===immutableHistory.id),durableRestored=JSON.parse(await fs.readFile(path.join(profile,'settings.json'),'utf8')).history.find(h=>h.id===immutableHistory.id),expectedArchiveDigest=await fromApp('undo').fingerprint(immutableTarget);
        if(restoredHistory?.undoFingerprint!==expectedArchiveDigest||durableRestored?.undoFingerprint!==expectedArchiveDigest||!durableRestored.workflowSteps.at(-1).nativeUndoAt||durableRestored.workflowSteps.at(-1).nativeUndoPending||restoredHistory.undoUnavailable)throw Error('Mac immutable exact restored copy-undo eligibility not durably persisted');
        console.log('MAC IMMUTABLE HISTORY COPY UNDO ELIGIBILITY PERSISTED PASS');
        await main.webContents.executeJavaScript('api.undo('+JSON.stringify(immutableHistory.id)+')');
        if(await fs.stat(immutableTarget).then(()=>true,()=>false)||await fs.readFile(immutableInput,'utf8')!=='native user locked archive bytes')throw Error('Mac immutable archive undo did not preserve source');
        console.log('MAC USER IMMUTABLE FLAG WORKFLOW CONFIRMED RESTORE AND UNDO PASS');
      }finally{if(immutableTarget&&await fs.stat(immutableTarget).then(()=>true,()=>false))clearFixtureFlag(immutableTarget,false);}
      const hiddenSource=path.join(folder,'hidden-extension-source'),hiddenArchive=path.join(folder,'hidden-extension-archive');await fs.mkdir(hiddenSource);const hiddenFile=path.join(hiddenSource,'fixture.txt');await fs.writeFile(hiddenFile,'Finder extension test');
      const hiddenRule={id:'desktop-hidden-extension',name:'Finder扩展名显示',enabled:true,kind:'file',sources:[hiddenSource],destination:hiddenArchive,action:'copy',grouping:'year',workflowVersion:1,workflow:[{id:'hidden',type:'hiddenExtension',hidden:true,confirmNative:true}]};
      await main.webContents.executeJavaScript('api.save({rules:['+JSON.stringify(hiddenRule)+'],paused:true})');
      const hiddenPreview=await main.webContents.executeJavaScript("api.scan(true,'desktop-hidden-extension')");if(!hiddenPreview.some(x=>x.workflowPlan?.preview?.[0]?.hiddenPreview?.hidden))throw Error('Finder extension preview missing actual intent');
      await fs.access(hiddenArchive).then(()=>{throw Error('Finder extension preview wrote archive');},()=>{});
      const hiddenRun=await main.webContents.executeJavaScript("api.scan(false,'desktop-hidden-extension')"),hiddenDone=hiddenRun.find(r=>r.source===hiddenFile);
      if(hiddenDone?.workflowStatus!=='completed'||!hiddenDone.workflowSteps.at(-1).hiddenEvidence?.after||await fs.readFile(hiddenDone.target,'utf8')!=='Finder extension test')throw Error('Actual Finder extension workflow failed '+JSON.stringify(hiddenDone));
      const hiddenHistory=(await main.webContents.executeJavaScript('api.state()')).history.find(h=>h.workflowRunId===hiddenDone.workflowRunId);
      const restored=await main.webContents.executeJavaScript('api.undoHiddenExtension('+JSON.stringify(hiddenHistory.id)+','+JSON.stringify(hiddenDone.workflowSteps.at(-1).index)+')');
      if(restored.after||await fs.readFile(hiddenDone.target,'utf8')!=='Finder extension test'||!restored.contentVerified)throw Error('Actual Finder extension history restoration failed');
      console.log('NATIVE FINDER EXTENSION AND HISTORY UNDO PASS');
      const finderSource=path.join(folder,'finder-edit-source'),finderArchive=path.join(folder,'finder-edit-archive');await fs.mkdir(finderSource);const finderFile=path.join(finderSource,'fixture.txt');await fs.writeFile(finderFile,'Finder metadata test');
      const finderRule={id:'desktop-finder-edit',name:'原生Finder元数据',enabled:true,kind:'file',sources:[finderSource],destination:finderArchive,action:'copy',grouping:'year',workflowVersion:1,workflow:[{id:'finder',type:'finderMetadata',mode:'appendComment',comment:'synthetic {name}',template:true,confirmNative:true}]};
      await main.webContents.executeJavaScript('api.save({rules:['+JSON.stringify(finderRule)+'],paused:true})');
      const finderPreview=await main.webContents.executeJavaScript("api.scan(true,'desktop-finder-edit')");
      if(!finderPreview.some(x=>x.workflowPlan?.preview?.[0]?.finderPreview?.commentLength===17))throw Error('Finder edit preview missing intent');
      await fs.access(finderArchive).then(()=>{throw Error('Finder edit preview wrote archive');},()=>{});
      await fs.access(path.join(profile,'.shinian-finder-edits')).then(()=>{throw Error('Finder edit preview wrote journal');},()=>{});
      const finderRun=await main.webContents.executeJavaScript("api.scan(false,'desktop-finder-edit')"),finderDone=finderRun.find(r=>r.source===finderFile);
      if(finderDone?.workflowStatus!=='completed'||finderDone.workflowSteps.at(-1).finderEvidence?.status!=='committed'||await fs.readFile(finderDone.target,'utf8')!=='Finder metadata test')throw Error('Actual Finder metadata workflow failed '+JSON.stringify(finderDone));
      const nativeFinder=fromApp('mac-finder-metadata'),nativeAttrs=fromApp('posix-xattrs'),commentAttr=nativeFinder.ATTRS.macFinderCommentContains;if(nativeFinder.decodeBinary(nativeAttrs.get(finderDone.target,commentAttr))!=='synthetic fixture')throw Error('Dynamic native Finder comment did not resolve original filename');
      const finderHistory=(await main.webContents.executeJavaScript('api.state()')).history.find(h=>h.workflowRunId===finderDone.workflowRunId),finderIndex=finderDone.workflowSteps.at(-1).index;
      if(!finderHistory)throw Error('Finder edit history missing');
      const args=JSON.stringify(finderHistory.id)+','+JSON.stringify(finderIndex);
      const denied=await main.webContents.executeJavaScript('api.undoFinderMetadata('+args+',false).then(()=>false,()=>true)');if(!denied)throw Error('Finder edit undo accepted missing confirmation');
      const undoResult=await main.webContents.executeJavaScript('api.undoFinderMetadata('+args+',true)');
      if(undoResult.status!=='undone'||nativeAttrs.list(finderDone.target).includes(commentAttr)||await fs.readFile(finderFile,'utf8')!=='Finder metadata test'||await fs.readFile(finderDone.target,'utf8')!=='Finder metadata test')throw Error('Actual Finder edit history restoration failed');
      const noReplay=await main.webContents.executeJavaScript('api.undoFinderMetadata('+args+',true).then(()=>false,()=>true)');if(!noReplay)throw Error('Finder edit undo replay accepted');
      console.log('NATIVE FINDER METADATA JOURNAL WORKFLOW AND HISTORY UNDO PASS');
    }
    // Numbering preview allocates no durable numbers; actual rule archive
    // reserves distinct values, avoids replay after source remains.
    const countSource=path.join(folder,'counter-source'),countArchive=path.join(folder,'counter-archive');await fs.mkdir(countSource);await fs.writeFile(path.join(countSource,'a.txt'),'counter A');await fs.writeFile(path.join(countSource,'b.txt'),'counter B');
    const countRule={id:'desktop-counter',name:'编号',enabled:true,kind:'file',sources:[countSource],destination:countArchive,action:'copy',grouping:'year',conflictPolicy:'skip',counterVersion:1,counterScope:'lifetime',counterStart:10,counterWidth:3,renameTemplate:'{counter}_{name}{ext}'};
    await main.webContents.executeJavaScript('api.save({rules:['+JSON.stringify(countRule)+'],paused:true})');
    const countPreview=await main.webContents.executeJavaScript("api.scan(true,'desktop-counter')");if(countPreview.filter(x=>x.counterEvidence).map(x=>x.counterEvidence.number).sort().join(',')!=='10,11')throw Error('Counter preview missing distinct values');
    await fs.access(path.join(profile,'.shinian-counter.sqlite')).then(()=>{throw Error('Counter preview consumed durable value');},()=>{});
    const countRun=await main.webContents.executeJavaScript("api.scan(false,'desktop-counter')");if(countRun.filter(x=>x.counterEvidence&&!x.error&&!x.skipped).map(x=>x.counterEvidence.number).sort().join(',')!=='10,11')throw Error('Actual counter allocation failed');
    for(const result of countRun.filter(x=>x.counterEvidence)){if(!path.basename(result.target).startsWith(result.counterEvidence.text+'_')||await fs.readFile(result.target,'utf8')!==await fs.readFile(result.source,'utf8'))throw Error('Actual counter output mismatch');}
    const countRepeat=await main.webContents.executeJavaScript("api.scan(true,'desktop-counter')");if(countRepeat.filter(x=>x.counterCompleted).length!==2)throw Error('Counter replay not blocked');
    if(process.platform==='win32'){
      // Real Windows .lnk binary from the native Shell, parsed without
      // resolving/launching. Synthetic known path only, never user's Recent.
      const recentFixture=path.join(folder,'recent-link-fixture'),recentFile=path.join(folder,'recent-file.txt');await fs.mkdir(recentFixture);await fs.writeFile(recentFile,'recent fixture');
      const nativeShell=require('electron').shell;if(!nativeShell.writeShortcutLink(path.join(recentFixture,'recent.lnk'),'create',{target:recentFile}))throw Error('Native recent fixture shortcut failed');
      const recentProvider=new(fromApp('recent-usage').RecentUsage)({platform:'win32',recentRoot:recentFixture});
      const recentEvidence=await recentProvider.lookup(recentFile,'windows');if(!recentEvidence.time||!recentEvidence.provenance.includes('不是实际打开时刻'))throw Error('Real Windows shortcut evidence not verified');
      const oldRecent=recentFixture+'-old';await fs.rename(recentFixture,oldRecent);await fs.mkdir(recentFixture);
      if(!await recentProvider.lookup(recentFile,'windows').then(()=>false,()=>true)||await fs.readFile(recentFile,'utf8')!=='recent fixture'||!(await fs.stat(path.join(oldRecent,'recent.lnk'))).isFile())throw Error('Native Recent cache accepted stale folder evidence');
      console.log('NATIVE RECENT ACTUAL SHORTCUT STALE CACHE REJECTION PASS');
      const recycle=await main.webContents.executeJavaScript('api.reviewRecycle({days:30,limitGB:5})');
      if(!recycle.supported||!Number.isSafeInteger(recycle.totalCount)||!Number.isSafeInteger(recycle.totalBytes))throw Error('Actual Windows read-only recycle review failed');
      const appReview=await main.webContents.executeJavaScript('api.appSweepReview()');if(!appReview.supported||!Number.isInteger(appReview.currentCount)||appReview.knownCount!==0||appReview.candidates.length)throw Error('Native app registry read-only preview failed');
      if(appReview.complete){const captured=await main.webContents.executeJavaScript('api.appSweepCapture()');if(!captured.supported||captured.knownCount<captured.currentCount)throw Error('Native app baseline capture failed');}

    }
    const retryDenied=await main.webContents.executeJavaScript('api.sftpRecoveryRetry("invalid",1,false).then(()=>false,()=>true)');
    const retryUnknown=await main.webContents.executeJavaScript('api.sftpRecoveryRetry("invalid",1,true).then(()=>false,()=>true)');
    const verifyUnknown=await main.webContents.executeJavaScript('api.sftpRecoveryRetryInspect("invalid",1,true).then(()=>false,()=>true)');
    if(!retryDenied||!retryUnknown||!verifyUnknown)throw Error('SFTP recovery retry accepted missing authorization or an unknown journal');
    console.log('ACTUAL SFTP RECOVERY RETRY DENIAL PASS');
    // Actual preload/IPC download review; only the picker is substituted.
    // A freshly created fragment must never be described as aged.
    const downloadRoot=path.join(await fs.realpath(folder),'download-review'),downloadPick=dialog.showOpenDialog;
    await fs.mkdir(downloadRoot);const fragment=path.join(downloadRoot,'active.crdownload');await fs.writeFile(fragment,'active download fixture');
    try{
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[downloadRoot]});
      const historyBefore=JSON.stringify((await main.webContents.executeJavaScript('api.state()')).history);
      const result=await main.webContents.executeJavaScript('api.temporaryReviewScan(7)');
      if(result.root!==downloadRoot||result.count!==0||result.visited!==1||result.truncated)throw Error('Actual temporary download review incorrectly lists a fresh file '+JSON.stringify(result));
      const unknown=await main.webContents.executeJavaScript('api.temporaryReviewLocate('+JSON.stringify(result.token)+',"invalid").then(()=>false,()=>true)');
      const deniedArchive=await main.webContents.executeJavaScript('api.temporaryArchivePrepare('+JSON.stringify(result.token)+',"invalid",false).then(()=>false,()=>true)');
      const deniedConfirm=await main.webContents.executeJavaScript('api.temporaryArchiveConfirm("invalid",true).then(()=>false,()=>true)');
      if(!unknown||!deniedArchive||!deniedConfirm||await fs.readFile(fragment,'utf8')!=='active download fixture'||JSON.stringify((await main.webContents.executeJavaScript('api.state()')).history)!==historyBefore)throw Error('Download review changed content/history or accepted forged candidate');
      console.log('ACTUAL TEMPORARY DOWNLOAD REVIEW READ ONLY AND ARCHIVE DENIAL PASS');
    }finally{dialog.showOpenDialog=downloadPick;}
    // Smart folders use actual local metadata scans and persistent queries,
    // with only the directory picker replaced by an isolated fixture.
    const smartRoot=path.join(await fs.realpath(folder),'smart-search');await fs.mkdir(smartRoot);await fs.mkdir(path.join(smartRoot,'nested'));
    await fs.writeFile(path.join(smartRoot,'report.pdf'),'report fixture');await fs.writeFile(path.join(smartRoot,'nested','report2.pdf'),'other report');await fs.writeFile(path.join(smartRoot,'report.txt'),'not matching');
    const smartPick=dialog.showOpenDialog;
    try{
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[smartRoot]});
      const historyBefore=JSON.stringify((await main.webContents.executeJavaScript('api.state()')).history);
      const rows=await main.webContents.executeJavaScript("api.smartFolderAdd({name:'实际查询',contains:'report',extension:'pdf',recursive:true})");
      if(rows.length!==1)throw Error('Smart folder did not persist query');
      const result=await main.webContents.executeJavaScript('api.smartFolderRun('+JSON.stringify(rows[0].id)+')');
      if(result.total!==2||!result.items.some(x=>x.file==='report.pdf')||result.truncated)throw Error('Smart folder actual metadata matches differ');
      await main.webContents.executeJavaScript(`(async()=>{document.querySelector('[data-tab="settings"]').click();await new Promise(r=>setTimeout(r,30));const enter=[...document.querySelectorAll('#settings button')].find(b=>b.textContent==='打开高级设置（开发者模式）');if(!enter)throw Error('Missing advanced settings entry');enter.click();for(let n=0;n<100&&!document.querySelector('#developer');n++)await new Promise(r=>setTimeout(r,20));document.querySelector('[data-tab="rules"]').click();await new Promise(r=>setTimeout(r,30));const openTools=[...document.querySelectorAll('#rules button')].find(b=>b.textContent==='打开兼容工具');if(openTools)openTools.click();let b;for(let n=0;n<100&&!b;n++){b=[...document.querySelectorAll('#rules button')].find(b=>b.textContent==='管理查询');if(!b)await new Promise(r=>setTimeout(r,20));}if(!b)throw Error('Missing smart folder panel');b.click();for(let n=0;n<100;n++){if([...document.querySelectorAll('#rules strong')].some(x=>x.textContent==='实际查询'))return;await new Promise(r=>setTimeout(r,20));}throw Error('Saved smart folder missing in actual renderer');})()`);
      await main.webContents.executeJavaScript('api.smartFolderRemove('+JSON.stringify(rows[0].id)+')');
      if((await main.webContents.executeJavaScript('api.smartFolderList()')).length||JSON.stringify((await main.webContents.executeJavaScript('api.state()')).history)!==historyBefore||await fs.readFile(path.join(smartRoot,'report.pdf'),'utf8')!=='report fixture')throw Error('Smart folder altered file or history');
      await main.webContents.executeJavaScript(`[...document.querySelectorAll('#rules button')].find(b=>b.textContent==='收起')?.click()`);
      console.log('SMART FOLDER SAVED QUERY READ ONLY PASS');
    }finally{dialog.showOpenDialog=smartPick;}
    // First graph: native picker fixture and shell-open receipt only. Actual
    // renderer/preload/main IPC, private SQLite and verified file copy.
    const graphRoot=path.join(await fs.realpath(folder),'graph-project'),graphPick=dialog.showOpenDialog,graphOpen=shell.openPath;
    await fs.mkdir(graphRoot);await fs.writeFile(path.join(graphRoot,'project-plan_v1.txt'),'private content A');await fs.writeFile(path.join(graphRoot,'project-plan_v2.txt'),'private content B');
    try{
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[graphRoot]});
      const p=await main.webContents.executeJavaScript('api.graphChoose()');
      if(p.fileCount!==2||p.root!==graphRoot)throw Error('Graph preview mismatch');
      const target=path.join(graphRoot,'文件关系图.html');
      const result=await main.webContents.executeJavaScript('api.graphConfirm('+JSON.stringify(p.token)+')');
      if(!result.complete||!(await fs.readFile(target,'utf8')).includes('name-overlap')||(await fs.readFile(target,'utf8')).includes('private content A'))throw Error('Graph actual output invalid');
      const rows=await main.webContents.executeJavaScript('api.graphList()');if(rows.length!==1||rows[0].id!==result.id)throw Error('Graph private record missing');
      let opened=null;shell.openPath=async file=>{opened=file;return '';};
      await main.webContents.executeJavaScript('api.graphOpen('+JSON.stringify(result.id)+')');if(opened!==target)throw Error('Graph opened unexpected destination');
      const replay=await main.webContents.executeJavaScript('api.graphConfirm('+JSON.stringify(p.token)+').then(()=>false,()=>true)');if(!replay)throw Error('Graph token replay');
      const noChange=await main.webContents.executeJavaScript('api.graphRefresh('+JSON.stringify(result.id)+')');if(!noChange.unchanged)throw Error('Unchanged graph wrote new revision');
      const oldHtml=await fs.readFile(target,'utf8'),retiredBeforeGraphRefresh=retired.length;await fs.writeFile(path.join(graphRoot,'新增 #.txt'),'original third content');
      const refresh=await main.webContents.executeJavaScript('api.graphRefresh('+JSON.stringify(result.id)+')');
      if(!refresh.refresh||refresh.delta.added!==1||await fs.readFile(target,'utf8')!==oldHtml)throw Error('Graph preview mutated output');
      const updated=await main.webContents.executeJavaScript('api.graphConfirm('+JSON.stringify(refresh.token)+')');
      const htmlUpdated=(await fs.readFile(target,'utf8')).includes('新增 #.txt');
      if(!updated.complete||!updated.refreshed||updated.id!==result.id||!htmlUpdated)throw Error('Graph refresh did not complete: '+JSON.stringify({updated,htmlUpdated}));
      if(retired.length!==retiredBeforeGraphRefresh+1||!retired[retiredBeforeGraphRefresh].includes('.shinian-overwrite-')||path.basename(retired[retiredBeforeGraphRefresh])!=='文件关系图.html'||await fs.readFile(path.join(folder,'test-trash',retiredBeforeGraphRefresh+'-文件关系图.html'),'utf8')!==oldHtml)throw Error('Graph prior revision did not reach the fixture recycle sink intact');
      const records=await main.webContents.executeJavaScript('api.graphList()');if(records.length!==1||records[0].revision!==2||records[0].fileCount!==3)throw Error('Graph refresh index revision mismatch');
      await main.webContents.executeJavaScript('api.graphOpen('+JSON.stringify(result.id)+')');if(opened!==target)throw Error('Refreshed graph verification failed');
      const relPage=await main.webContents.executeJavaScript('api.graphRelationPage('+JSON.stringify(result.id)+',{revision:2,search:"project-plan"})');
      if(relPage.items.length!==2||relPage.items.some(i=>path.isAbsolute(i.relative)))throw Error('Graph manual relation candidate scope invalid');
      const relationEdit={op:'add',from:relPage.items[0].id,to:relPage.items[1].id};
      const graphBeforeEdit=await fs.readFile(target,'utf8');
      const relationPreview=await main.webContents.executeJavaScript('api.graphRelationPreview('+JSON.stringify(result.id)+',2,'+JSON.stringify(relationEdit)+')');
      if(relationPreview.relationPreview?.op!=='add'||await fs.readFile(target,'utf8')!==graphBeforeEdit)throw Error('Graph relation preview incorrectly changed output');
      const relationDone=await main.webContents.executeJavaScript('api.graphConfirm('+JSON.stringify(relationPreview.token)+')');
      if(!relationDone.complete||!(await fs.readFile(target,'utf8')).includes('"evidence":"user-confirmed"'))throw Error('Graph manual relation commit failed: '+JSON.stringify(relationDone));
      const related=await main.webContents.executeJavaScript('api.graphRelationPage('+JSON.stringify(result.id)+','+JSON.stringify({revision:3,anchor:relationEdit.from})+')');
      const relation=related.items.find(i=>i.id===relationEdit.to)?.relation;if(!relation)throw Error('Graph manual relation did not persist');
      const removePreview=await main.webContents.executeJavaScript('api.graphRelationPreview('+JSON.stringify(result.id)+',3,'+JSON.stringify({op:'remove',...relation})+')');
      const removeDone=await main.webContents.executeJavaScript('api.graphConfirm('+JSON.stringify(removePreview.token)+')');
      const afterManual=await fs.readFile(target,'utf8');
      if(!removeDone.complete||afterManual.includes('"evidence":"user-confirmed"')||!afterManual.includes('name-overlap'))throw Error('Graph manual relation removal touched inferred edge');
      const afterRows=await main.webContents.executeJavaScript('api.graphList()');if(afterRows[0].revision!==4)throw Error('Graph manual relation revision invalid');
      console.log('REAL IPC GRAPH MANUAL RELATION ADD REMOVE PASS');
      await main.webContents.executeJavaScript(`(async()=>{document.querySelector('[data-tab="graph"]').click();for(let n=0;n<150;n++){if(document.querySelector('#graph')?.textContent.includes('打开图谱'))return;await new Promise(r=>setTimeout(r,20));}throw Error('Graph actual renderer list missing');})()`);
      if(await fs.readFile(path.join(graphRoot,'project-plan_v1.txt'),'utf8')!=='private content A')throw Error('Graph changed original');
      console.log('REAL IPC GRAPH PICK PREVIEW CONFIRM PERSIST VERIFIED OPEN PASS');
    }finally{dialog.showOpenDialog=graphPick;shell.openPath=graphOpen;}
    // Explicit incremental sync uses real desktop IPC, only folder picker
    // selection is mocked. Old target is recycled via the safe fixture sink.
    const incrementalSource=path.join(folder,'incremental-source'),incrementalTarget=path.join(folder,'incremental-target');await fs.mkdir(incrementalSource);await fs.mkdir(incrementalTarget);
    const incrementalFile=path.join(incrementalSource,'nested.txt'),incrementalDest=path.join(incrementalTarget,'nested.txt');await fs.writeFile(incrementalFile,'version one');await fs.writeFile(path.join(incrementalTarget,'extra.txt'),'untouched');
    const previousDialog=dialog.showOpenDialog;try{
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[incrementalSource]});await main.webContents.executeJavaScript("api.incrementalSyncChoose('source')");
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[incrementalTarget]});await main.webContents.executeJavaScript("api.incrementalSyncChoose('target')");
      let plan=await main.webContents.executeJavaScript('api.incrementalSyncPreview(false)');
      if(plan.counts.add!==1||plan.counts.extra!==1)throw Error('Desktop incremental preview mismatch');
      let result=await main.webContents.executeJavaScript('api.incrementalSyncConfirm('+JSON.stringify(plan.token)+')');
      if(result.copied!==1||await fs.readFile(incrementalDest,'utf8')!=='version one')throw Error('Desktop incremental copy failed');
      await fs.writeFile(incrementalFile,'version two');plan=await main.webContents.executeJavaScript('api.incrementalSyncPreview(true)');
      if(plan.counts.update!==1)throw Error('Desktop managed update not identified');
      result=await main.webContents.executeJavaScript('api.incrementalSyncConfirm('+JSON.stringify(plan.token)+')');
      if(result.updated!==1||await fs.readFile(incrementalDest,'utf8')!=='version two'||await fs.readFile(incrementalFile,'utf8')!=='version two'||await fs.readFile(path.join(incrementalTarget,'extra.txt'),'utf8')!=='untouched')throw Error('Desktop incremental update did not protect source or extras');
      const actualHistory=(await main.webContents.executeJavaScript('api.state()')).history;
      if(!actualHistory.some(h=>h.localSync?.relative==='nested.txt'&&h.recycledDuplicates?.length===1))throw Error('Desktop incremental update is missing durable recovery history');
      const movedSource=path.join(incrementalSource,'renamed.txt');await fs.rename(incrementalFile,movedSource);
      plan=await main.webContents.executeJavaScript('api.incrementalSyncPreview(true)');
      if(plan.extraBreakdown?.managedUnchanged!==1||plan.extraBreakdown?.unmanaged!==1||!plan.rows.some(r=>r.relative==='nested.txt'&&r.status==='extra-managed'&&r.reason.includes('renamed.txt')))throw Error('Actual sync extra-target review missing unique possible rename');
      result=await main.webContents.executeJavaScript('api.incrementalSyncConfirm('+JSON.stringify(plan.token)+')');
      if(result.copied!==1||await fs.readFile(incrementalDest,'utf8')!=='version two'||await fs.readFile(path.join(incrementalTarget,'renamed.txt'),'utf8')!=='version two')throw Error('Extra review unexpectedly removed old target');
      console.log('INCREMENTAL EXTRA TARGET REVIEW RETAIN ALL PASS');
      const conflictSource=path.join(incrementalSource,'both.txt'),conflictTarget=path.join(incrementalTarget,'both.txt');await fs.writeFile(conflictSource,'source independent');await fs.writeFile(conflictTarget,'target independent');
      plan=await main.webContents.executeJavaScript('api.incrementalSyncPreview(true)');
      if(!plan.rows.some(r=>r.relative==='both.txt'&&r.canKeepBoth))throw Error('Actual conflict keep-both action missing');
      const alternate=await main.webContents.executeJavaScript('api.incrementalConflictPrepare('+JSON.stringify(plan.token)+',"both.txt")');
      if(alternate.alreadyPresent)throw Error('Unexpected existing conflict alternate');
      const saved=await main.webContents.executeJavaScript('api.incrementalConflictConfirm('+JSON.stringify(alternate.token)+',true)');
      if(!saved.record.localSyncConflict||saved.record.localSync||await fs.readFile(alternate.target,'utf8')!=='source independent'||await fs.readFile(conflictSource,'utf8')!=='source independent'||await fs.readFile(conflictTarget,'utf8')!=='target independent')throw Error('Keep-both conflict copied wrong bytes or overwrote original');
      plan=await main.webContents.executeJavaScript('api.incrementalSyncPreview(true)');
      const repeated=await main.webContents.executeJavaScript('api.incrementalConflictPrepare('+JSON.stringify(plan.token)+',"both.txt")');
      if(!repeated.alreadyPresent||repeated.target!==alternate.target)throw Error('Existing verified conflict alternate not recognized');
      console.log('INCREMENTAL CONFLICT KEEP BOTH ACTUAL PASS');
      const providerPrivate=path.join(folder,'.SynologyWorkingDirectory');await fs.mkdir(providerPrivate);const privateFile=path.join(providerPrivate,'keep-private.txt');await fs.writeFile(privateFile,'never copy this provider fixture');
      const beforeGuard=(await main.webContents.executeJavaScript('api.state()')).history.map(h=>h.id);
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[providerPrivate]});await main.webContents.executeJavaScript("api.incrementalSyncChoose('source')");
      const refusal=await main.webContents.executeJavaScript("api.incrementalSyncPreview(false).then(()=>false,e=>String(e.message).includes('客户端内部'))");
      const autoRefusal=await main.webContents.executeJavaScript("api.autoSyncAdd(15,true).then(()=>false,e=>String(e.message).includes('客户端内部'))");
      if(!refusal||!autoRefusal||JSON.stringify((await main.webContents.executeJavaScript('api.state()')).history.map(h=>h.id))!==JSON.stringify(beforeGuard)||await fs.readFile(privateFile,'utf8')!=='never copy this provider fixture'||(await fs.readdir(incrementalTarget)).includes('keep-private.txt'))throw Error('Actual incremental private-root guard did not preserve file and history');
      console.log('ACTUAL INCREMENTAL PRIVATE ROOT AND AUTO AUTHORIZATION DENIAL PASS');


    }finally{dialog.showOpenDialog=previousDialog;}
    // Explicitly authorized automatic additive sync stays paused globally;
    // actual background IPC copies only new bytes and keeps conflicts/extras.
    const scheduledSyncSource=path.join(folder,'auto-source'),scheduledSyncTarget=path.join(folder,'auto-target');await fs.mkdir(scheduledSyncSource);await fs.mkdir(scheduledSyncTarget);
    await fs.mkdir(path.join(scheduledSyncSource,'nested','empty'),{recursive:true});await fs.writeFile(path.join(scheduledSyncSource,'unfinished.part'),'partial');await fs.writeFile(path.join(scheduledSyncSource,'new.txt'),'auto new');await fs.writeFile(path.join(scheduledSyncSource,'conflict.txt'),'source version');await fs.writeFile(path.join(scheduledSyncTarget,'conflict.txt'),'target version');await fs.writeFile(path.join(scheduledSyncTarget,'extra.txt'),'untouched');
    const scheduledSyncPicker=dialog.showOpenDialog;try{
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[scheduledSyncSource]});await main.webContents.executeJavaScript("api.incrementalSyncChoose('source')");
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[scheduledSyncTarget]});await main.webContents.executeJavaScript("api.incrementalSyncChoose('target')");
      await main.webContents.executeJavaScript('api.save({rules:[],paused:true})');
      const [scheduledSyncJob]=await main.webContents.executeJavaScript('api.autoSyncAdd(15,true,true)');if(!scheduledSyncJob?.enabled)throw Error('Auto-sync native authorization missing');
      await main.webContents.executeJavaScript('api.autoSyncRunSoon('+JSON.stringify(scheduledSyncJob.id)+')');await new Promise(r=>setTimeout(r,150));
      await fs.access(path.join(scheduledSyncTarget,'new.txt')).then(()=>{throw Error('Auto-sync ignored global pause');},()=>{});
      await main.webContents.executeJavaScript('api.save({paused:false})');await main.webContents.executeJavaScript('api.autoSyncRunSoon('+JSON.stringify(scheduledSyncJob.id)+')');
      let checked;for(let n=0;n<160;n++){[checked]=await main.webContents.executeJavaScript('api.autoSyncList()');if(checked?.lastResult)break;await new Promise(r=>setTimeout(r,100));}
      if(checked?.lastResult?.copied!==2||checked.lastResult.copiedFolders!==1||checked.lastResult.counts.ignored!==1||checked.lastResult.counts.conflict!==1||await fs.readFile(path.join(scheduledSyncTarget,'new.txt'),'utf8')!=='auto new'||await fs.readFile(path.join(scheduledSyncTarget,'conflict.txt'),'utf8')!=='target version'||await fs.readFile(path.join(scheduledSyncTarget,'extra.txt'),'utf8')!=='untouched')throw Error('Actual auto-sync safety check failed '+JSON.stringify(checked));
      if((await fs.readdir(path.join(scheduledSyncTarget,'nested','empty'))).length)throw Error('Auto-sync empty folder not preserved');await fs.access(path.join(scheduledSyncTarget,'unfinished.part')).then(()=>{throw Error('Auto-sync copied incomplete download');},()=>{});
      await main.webContents.executeJavaScript('api.autoSyncToggle('+JSON.stringify(scheduledSyncJob.id)+',false)');await main.webContents.executeJavaScript('api.autoSyncRemove('+JSON.stringify(scheduledSyncJob.id)+')');await main.webContents.executeJavaScript('api.save({paused:true})');
    }finally{dialog.showOpenDialog=scheduledSyncPicker;}
    // Native Windows OS-encrypted PDF password vault, real encrypted file,
    // only the user-selected native file dialog is replaced for the fixture.
    if(process.platform==='win32'){
      const encrypted=require('../fixtures/encrypted-pdf.cjs'),pdfDir=path.join(folder,'encrypted-source'),pdf=path.join(pdfDir,'protected.pdf');await fs.mkdir(pdfDir);await fs.writeFile(pdf,encrypted.bytes);
      const oldPick=dialog.showOpenDialog;try{
        dialog.showOpenDialog=async()=>({canceled:false,filePaths:[pdf]});
        const pick=await main.webContents.executeJavaScript('api.pdfPasswordPick()');
        if(!pick.rememberAvailable)throw Error('Windows OS password encryption unavailable');
        const stored=await main.webContents.executeJavaScript('api.pdfPasswordAuthorize('+JSON.stringify(pick.token)+','+JSON.stringify(encrypted.password)+',true)');
        if(stored.rememberedCount!==1)throw Error('PDF password was not stored in OS-encrypted vault');
        const vaultPath=path.join(profile,'.shinian-pdf-passwords.sqlite'),{PdfPasswordVault}=fromApp('pdf-passwords'),second=new PdfPasswordVault(vaultPath,require('electron').safeStorage);
        try{const credential=await second.get(pdf);if(credential?.password!==encrypted.password)throw Error('Native Windows vault did not reopen');}finally{second.close();}
        const pdfRule={id:'pdf-password-rule',name:'受保护PDF',enabled:true,kind:'file',sources:[pdfDir],destination:path.join(folder,'pdf-archive'),contentContains:'PRIVATE SYNTHETIC PDF 2026',action:'copy',grouping:'year'};
        await main.webContents.executeJavaScript('api.save({rules:['+JSON.stringify(pdfRule)+'],paused:true})');
        const previews=await main.webContents.executeJavaScript("api.scan(true,'pdf-password-rule')");
        if(!previews.some(r=>r.ruleId==='pdf-password-rule'&&r.target&&!r.skipped))throw Error('Actual encrypted PDF rule did not match after authorization');
        for(const name of ['.shinian-pdf-passwords.sqlite','.shinian-pdf-passwords.sqlite-wal','content.sqlite','content.sqlite-wal']){const data=await fs.readFile(path.join(profile,name)).catch(()=>null);if(data&&(data.includes(Buffer.from(encrypted.password))||data.includes(Buffer.from('PRIVATE SYNTHETIC PDF 2026'))))throw Error('Sensitive PDF password or decrypted text persisted in plaintext');}
        const status=await main.webContents.executeJavaScript('api.pdfPasswordClearAll()');if(status.rememberedCount||status.sessionCount)throw Error('Native vault not cleared');
      }finally{dialog.showOpenDialog=oldPick;}
    }
    // Actual version archive IPC: a user-selected directory that is replaced
    // after preview is not silently rebound to a new directory object.
    const versionParentSource=path.join(folder,'version-parent-source'),versionParentArchive=path.join(folder,'version-parent-archive'),versionPriorArchive=path.join(folder,'version-prior-archive');
    const versionParentOld=path.join(versionParentSource,'方案_v1.txt'),versionParentKeep=path.join(versionParentSource,'方案_v2.txt');
    await fs.mkdir(versionParentSource);await fs.mkdir(versionParentArchive);await fs.writeFile(versionParentOld,'first independently preserved');await fs.writeFile(versionParentKeep,'second independently preserved');
    const versionParentPicker=dialog.showOpenDialog;
    try{
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[versionParentSource]});
      await main.webContents.executeJavaScript('api.nameReviewChooseFolder(true)');
      const groups=await main.webContents.executeJavaScript("api.versionReviewList({scope:'selected',crossDirectory:true})"),group=groups.groups.find(g=>g.items.some(x=>x.file===versionParentOld)&&g.items.some(x=>x.file===versionParentKeep));
      if(!group)throw Error('Actual version parent test did not discover both selected versions');
      const oldId=group.items.find(x=>x.file===versionParentOld).id,keepId=group.items.find(x=>x.file===versionParentKeep).id;
      const comparison=await main.webContents.executeJavaScript('api.versionReviewCompare('+JSON.stringify(oldId)+','+JSON.stringify(keepId)+')');
      if(comparison.identical)throw Error('Actual selected versions should differ');
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[versionParentArchive]});
      const preview=await main.webContents.executeJavaScript('api.versionReviewArchivePrepare('+JSON.stringify(comparison.comparisonId)+',"left")');
      await fs.rename(versionParentArchive,versionPriorArchive);await fs.mkdir(versionParentArchive);await fs.writeFile(path.join(versionParentArchive,'independent.txt'),'do not alter');
      const denied=await main.webContents.executeJavaScript('api.versionReviewArchiveConfirm('+JSON.stringify(preview.planId)+').then(()=>"",e=>e.message)');
      if(!denied.includes('目录身份已变化')||await fs.readFile(versionParentOld,'utf8')!=='first independently preserved'||await fs.readFile(versionParentKeep,'utf8')!=='second independently preserved'||(await fs.readdir(versionParentArchive)).join()!=='independent.txt'||(await fs.readdir(versionPriorArchive)).length)throw Error('Replaced version archive destination did not fail closed');
      const renewed=await main.webContents.executeJavaScript('api.versionReviewArchivePrepare('+JSON.stringify(comparison.comparisonId)+',"left")');
      const done=await main.webContents.executeJavaScript('api.versionReviewArchiveConfirm('+JSON.stringify(renewed.planId)+')');
      if(!done.record?.versionArchive||done.record.target!==renewed.target||await fs.readFile(renewed.target,'utf8')!=='first independently preserved'||await fs.readFile(versionParentKeep,'utf8')!=='second independently preserved'||await fs.readFile(path.join(versionParentArchive,'independent.txt'),'utf8')!=='do not alter')throw Error('Fresh explicit version archive did not preserve independent files');
      await main.webContents.executeJavaScript('api.undo('+JSON.stringify(done.record.id)+')');
      if(await fs.readFile(versionParentOld,'utf8')!=='first independently preserved'||await fs.readFile(versionParentKeep,'utf8')!=='second independently preserved')throw Error('Actual version archive undo failed');
      console.log('VERSION ARCHIVE DIRECTORY IDENTITY REFUSAL FRESH APPROVAL AND UNDO PASS');
    }finally{dialog.showOpenDialog=versionParentPicker;}
    // Real preload/IPC, real version identification and recovery-backed
    // retirement; shell trash is the existing fixture-only bin above.
    const keepRoot=path.join(folder,'keep-one-version'),keepFiles=['设计_v1.txt','设计_v2.txt','设计_v3.txt'].map(name=>path.join(keepRoot,name));await fs.mkdir(keepRoot);
    for(let n=0;n<keepFiles.length;n++)await fs.writeFile(keepFiles[n],'version '+n);
    const keepPicker=dialog.showOpenDialog;
    try{
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[keepRoot]});await main.webContents.executeJavaScript('api.nameReviewChooseFolder(true)');
      const groups=await main.webContents.executeJavaScript("api.versionReviewList({scope:'selected',crossDirectory:false})");
      const group=groups.groups.find(g=>g.items.length===3&&g.items.some(x=>x.file===keepFiles[1]));if(!group)throw Error('Actual keep-one version group missing');
      const keep=group.items.find(x=>x.file===keepFiles[1]),plan=await main.webContents.executeJavaScript('api.versionReviewKeepPrepare('+JSON.stringify(group.key)+','+JSON.stringify(keep.id)+',"selected",false)');
      if(plan.count!==2||plan.byteIdenticalCount!==0||plan.keep.file!==keepFiles[1])throw Error('Actual keep-one plan invalid');
      for(let n=0;n<keepFiles.length;n++)if(await fs.readFile(keepFiles[n],'utf8')!=='version '+n)throw Error('Keep-one preview modified a file');
      const retiredBefore=retired.length;
      const outcome=await main.webContents.executeJavaScript('api.versionReviewKeepConfirm('+JSON.stringify(plan.planId)+')');
      if(!outcome.complete||outcome.recycled.length!==2||outcome.pending.length||outcome.remaining.length||await fs.readFile(keepFiles[1],'utf8')!=='version 1')throw Error('Actual keep-one confirmation failed: '+JSON.stringify(outcome));
      for(const n of [0,2]){
       if(await fs.stat(keepFiles[n]).then(()=>true,()=>false))throw Error('Old version still at public path');
       const at=retired.findIndex((file,index)=>index>=retiredBefore&&path.basename(file)===path.basename(keepFiles[n])&&file.includes('.shinian-retire-copy-'));
       if(at<0||await fs.readFile(path.join(folder,'test-trash',at+'-'+path.basename(keepFiles[n])),'utf8')!=='version '+n)throw Error('Old version not safely isolated into fixture bin');
      }
      const h=(await main.webContents.executeJavaScript('api.state()')).history.filter(x=>x.manualVersionRetirement&&x.versionRelatedKeep===keepFiles[1]);
      if(h.length!==2||h.some(x=>!x.trashed||x.pendingRecycle?.length))throw Error('Version retirement history not durable');
      console.log('REAL IPC KEEP ONE VERSION AND FIXTURE RECYCLE OTHER TWO PASS');
    }finally{dialog.showOpenDialog=keepPicker;}
    // A comparison's direct keep action must never retire a third version.
    const pairRoot=path.join(folder,'keep-compared-pair'),pairFiles=['方案_v1.txt','方案_v2.txt','方案_v3.txt'].map(name=>path.join(pairRoot,name));await fs.mkdir(pairRoot);
    for(let n=0;n<pairFiles.length;n++)await fs.writeFile(pairFiles[n],'pair fixture '+n);
    const pairPicker=dialog.showOpenDialog;
    try{
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[pairRoot]});await main.webContents.executeJavaScript('api.nameReviewChooseFolder(true)');
      const groups=await main.webContents.executeJavaScript("api.versionReviewList({scope:'selected',crossDirectory:false})");
      const group=groups.groups.find(g=>g.items.length===3&&g.items.some(x=>x.file===pairFiles[0]));if(!group)throw Error('Exact-pair fixture missing');
      const a=group.items.find(x=>x.file===pairFiles[0]),b=group.items.find(x=>x.file===pairFiles[1]);
      const comparison=await main.webContents.executeJavaScript('api.versionReviewCompare('+JSON.stringify(a.id)+','+JSON.stringify(b.id)+',true)');
      if(comparison.identical||!comparison.detailsDeferred||comparison.differences!==null)throw Error('Actual fast comparison did not defer parsing');
      const detail=await main.webContents.executeJavaScript('api.versionReviewDetails('+JSON.stringify(comparison.comparisonId)+')');
      if(detail.detailsDeferred||!detail.differences?.available||!detail.differences.added.some(x=>x.includes('pair fixture 1')))throw Error('Actual detail IPC did not retrieve expected text');
      console.log('REAL IPC FAST COMPARE AND ON-DEMAND DETAILS PASS');
      const start=retired.length,outcome=await main.webContents.executeJavaScript('api.versionReviewKeepCompared('+JSON.stringify(comparison.comparisonId)+',"left")');
      if(!outcome.complete||outcome.recycled.length!==1||outcome.pending.length||retired.length!==start+1||await fs.readFile(pairFiles[0],'utf8')!=='pair fixture 0'||await fs.readFile(pairFiles[2],'utf8')!=='pair fixture 2'||await fs.stat(pairFiles[1]).then(()=>true,()=>false))throw Error('Exact pair retirement touched another version');
      const replay=await main.webContents.executeJavaScript('api.versionReviewKeepCompared('+JSON.stringify(comparison.comparisonId)+',"left").then(()=>false,()=>true)');if(!replay)throw Error('Consumed comparison must reject replay');
      console.log('REAL IPC COMPARED PAIR ONLY AND TOKEN REPLAY DENIAL PASS');
    }finally{dialog.showOpenDialog=pairPicker;}
    await retainFixtureCustody(4,true);
    // A suffix collision must be inspected before choosing a specific file.
    const collisionRoot=path.join(folder,'name-conflict-pair'),collisionSource=path.join(collisionRoot,'报告(1).txt'),collisionTarget=path.join(collisionRoot,'报告.txt');await fs.mkdir(collisionRoot);await fs.writeFile(collisionSource,'标题：新报告内容');await fs.writeFile(collisionTarget,'原报告内容');
    const collisionPicker=dialog.showOpenDialog;
    try{
      dialog.showOpenDialog=async()=>({canceled:false,filePaths:[collisionRoot]});await main.webContents.executeJavaScript('api.nameReviewChooseFolder(true)');
      const list=await main.webContents.executeJavaScript("api.nameReviewList({scope:'selected',mode:'all'})");
      const source=list.items.find(x=>x.file===collisionSource);if(!source)throw Error('Name conflict candidate missing');
      const preview=await main.webContents.executeJavaScript('api.nameReviewPrepare('+JSON.stringify(source.id)+')');
      const check=await main.webContents.executeJavaScript('api.nameReviewCheckTarget('+JSON.stringify(preview.token)+',"报告.txt")');
      if(check.status!=='collision'||!check.planId||check.comparison.identical||await fs.readFile(collisionTarget,'utf8')!=='原报告内容')throw Error('Name conflict preview unavailable or writes prematurely');
      const start=retired.length,result=await main.webContents.executeJavaScript('api.nameReviewResolveConflict('+JSON.stringify(check.planId)+',"current",false)');
      if(!result.renamed||retired.length!==start+1||await fs.readFile(collisionTarget,'utf8')!=='标题：新报告内容'||await fs.stat(collisionSource).then(()=>true,()=>false))throw Error('Name collision failed exact selection with no overwrite: '+JSON.stringify(result));
      console.log('REAL IPC SUFFIX CONFLICT EXPLICIT KEEP AND SAFE RENAME PASS');
    }finally{dialog.showOpenDialog=collisionPicker;}
    // Actual application history is independently protected and browsable.
    const historyState=await main.webContents.executeJavaScript('api.state()'),archiveStatus=await main.webContents.executeJavaScript('api.historyArchiveStatus()');
    if(!archiveStatus.committed||archiveStatus.committed.count!==historyState.history.length)throw Error('Independent actual history count differs from live history');
    const archivePage=await main.webContents.executeJavaScript('api.historyArchivePage('+archiveStatus.committed.id+',0)');
    if(archivePage.rows.length!==Math.min(20,historyState.history.length)||archivePage.rows[0]?.id!==historyState.history[0]?.id)throw Error('Actual history archive pagination differs');
    await main.webContents.executeJavaScript(`(async()=>{document.querySelector('aside [data-tab=manual]').click();for(let i=0;i<50&&!document.querySelector('[data-tab=recovery]');i++)await new Promise(r=>setTimeout(r,20));document.querySelector('[data-tab=recovery]').click();document.querySelector('#recovery .recovery-advanced').open=true;for(let n=0;n<50;n++){const btn=[...document.querySelectorAll('#recovery button')].find(b=>b.textContent==='核验历史备份');if(btn){btn.click();break;}await new Promise(r=>setTimeout(r,20));}for(let n=0;n<100;n++){if(document.getElementById('recovery').textContent.includes('独立记录版本'))return;await new Promise(r=>setTimeout(r,20));}throw Error('Actual independent history UI missing');})()`);
    const archiveExport=path.join(folder,'history-export.json'),previousSaveDialog=dialog.showSaveDialog;
    try{dialog.showSaveDialog=async()=>({canceled:false,filePath:archiveExport});
      const exported=await main.webContents.executeJavaScript('api.historyArchiveExport('+archiveStatus.committed.id+')');
      const snapshot=JSON.parse(await fs.readFile(archiveExport,'utf8'));if(exported.count!==historyState.history.length||snapshot.digest!==archiveStatus.committed.digest||JSON.stringify(snapshot.history.map(h=>h.id))!==JSON.stringify(historyState.history.map(h=>h.id)))throw Error('Independent archive full export differs from current actual history');
    }finally{dialog.showSaveDialog=previousSaveDialog;}
    await require('./ui-real-perf.cjs').runRealUiPerf(main,folder,path.join(__dirname,'../../artifacts'));
    await fs.mkdir(path.join(__dirname,'../../artifacts'),{recursive:true});
    await fs.writeFile(path.join(__dirname,'../../artifacts','workbench.png'),(await main.webContents.capturePage()).toPNG());
    await main.webContents.executeJavaScript("api.preferences({theme:'dark',startup:false})");await new Promise(r=>setTimeout(r,120));
    await fs.writeFile(path.join(__dirname,'../../artifacts','workbench-dark.png'),(await main.webContents.capturePage()).toPNG());
    const reloaded = require('node:events').once(main.webContents, 'did-finish-load', { signal: AbortSignal.timeout(8000) });
    main.webContents.forcefullyCrashRenderer();
    await reloaded;
    for (let attempt = 0; attempt < 50; attempt++) {
      if (await main.webContents.executeJavaScript("!!document.getElementById('drop')")) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    if (!(await main.webContents.executeJavaScript("!!document.getElementById('drop')"))) {
      throw new Error('工作台在渲染进程退出后未恢复');
    }
    const log = (await fs.readFile(path.join(profile, 'logs', 'runtime.log'), 'utf8')).trim().split('\n').map(JSON.parse);
    for (const event of ['app.start', 'app.ready', 'renderer.exit', 'renderer.reload']) {
      if (!log.some(entry => entry.event === event)) throw new Error(`Runtime log did not record ${event}`);
    }
    if (errors.length) throw new Error(errors.join('\n'));
    console.log('SMOKE PASS',JSON.stringify(result));
    app.exit(0);
  }catch(e){console.error('SMOKE FAIL',e,errors);app.exit(1);}
});
