// Desktop smoke check. Run via Electron with ELECTRON_RUN_AS_NODE removed.
const { app, BrowserWindow, shell }=require('electron');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const appRoot=process.env.SHI_NIAN_TEST_APP||path.resolve(__dirname,'../..');
const fromApp=file=>require(path.join(appRoot,'src/main',file));
const folder=process.env.SHI_NIAN_SMOKE_DIR||path.join(os.tmpdir(),`shinian-smoke-${process.pid}`);
require('node:fs').mkdirSync(folder,{recursive:true});
app.setPath('userData',folder);
const retired=[];
shell.trashItem=async file=>{const relative=path.relative(folder,file);if(relative.startsWith('..')||path.isAbsolute(relative))throw new Error('Smoke test cannot recycle files outside its fixture');const destination=path.join(folder,'test-trash',`${retired.length}-${path.basename(file)}`);await fs.mkdir(path.dirname(destination),{recursive:true});await fs.rename(file,destination);retired.push(file);};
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
      const setVal=(el,v)=>{const proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:el.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(el,v);el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));};
      document.querySelector('[data-tab="rules"]').click();await tick();document.querySelector('#ruleList .rule-card .rule-card-footer .rule-btn-group:last-child button:nth-last-child(2)').click();await tick();
      if(!document.getElementById('keywordSummary').textContent.includes('2 个同义词'))throw new Error('分类摘要未显示同义词数量');
      if(!document.getElementById('manageKeywords').closest('#ruleForm'))throw new Error('关键词应只属于工作台');
      document.getElementById('manageKeywords').click();await tick();
      if(!document.getElementById('keywordDialog').open||document.querySelectorAll('.keyword-edit-row').length!==2)throw new Error('分类编辑列表未正确加载');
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
      document.getElementById('manageKeywords').click();await tick();document.getElementById('keywordBulk').open=true;await new Promise(r=>setTimeout(r,30));setVal(document.getElementById('keywords'),Array.from({length:55},(_,n)=>'分类'+n+'=别名'+n).join('，'));await tick();document.getElementById('importKeywords').click();await tick();
      if(document.querySelectorAll('.keyword-edit-row').length!==20)throw new Error('长分类配置应分页展示');document.querySelector('#keywordPager button:last-child').click();await tick();if(document.querySelector('.keyword-edit-row input').value!=='分类20')throw new Error('分类翻页失败');
      setVal(document.getElementById('keywordSearch'),'别名54');await tick();if(document.querySelectorAll('.keyword-edit-row').length!==1||document.querySelector('.keyword-edit-row input').value!=='分类54')throw new Error('分页搜索应覆盖所有分类');
      document.getElementById('cancelKeywords').click();await tick();
      document.getElementById('ruleForm').requestSubmit();for(let n=0;n<100&&document.getElementById('editor').open;n++)await new Promise(r=>setTimeout(r,20));
      if((await api.state()).rules[0].keywords[1].aliases[1]!=='contract')throw new Error('规则分类未保存');
      if((await api.state()).keywords.length!==2)throw new Error('取消不应保存分类');
      if(document.getElementById('watchList')||document.getElementById('addWatch'))throw new Error('不应在工作台保留独立监控目录管理');
      if(!document.querySelector('#overview .activity-heatmap')||document.querySelector('#history .activity-heatmap'))throw new Error('任务活跃度应只显示在工作台');
      if(document.querySelectorAll('#overview .stats article').length!==3)throw new Error('工作台应恢复三项统计');
      if(document.getElementById('ruleForm').elements.destination.closest('details'))throw new Error('规则目录设置应直接显示');
      document.querySelector('[data-tab="rules"]').click();await tick();
      document.getElementById('newRule').click();await tick();
      if(!document.getElementById('editor').open)throw new Error('规则编辑器未打开');
      if(document.getElementById('ruleAdvanced').open)throw new Error('新规则应折叠高级设置');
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
      if(!dropped.queued||legacy.error||text.error||legacy.skipped||text.skipped)throw new Error('连续拖放未正确排队归档');
      if(await fs.readFile(legacy.target,'utf8')!=='legacy fixture bytes'||await fs.readFile(text.target,'utf8')!=='different plain file contents')throw new Error('归档内容不正确');
      if((await fs.stat(legacy.target)).birthtime.getFullYear()!==2018||!legacy.target.includes(path.join('2018','发票')))throw new Error('Name year and normalized creation date must survive migration');
      const taskGroups=await main.webContents.executeJavaScript("(async()=>HistoryModel.group((await api.state()).history))()");
      if(taskGroups.length!==2||taskGroups.some(task=>!task.id||task.summary.success!==1))throw new Error('History must aggregate completed tasks and omit previews');
      await main.webContents.executeJavaScript(`(async()=>{
        const tick=()=>new Promise(r=>setTimeout(r,20));
        const setVal=(el,v)=>{const proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:el.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(el,v);el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));};
        document.querySelector('[data-tab=history]').click();await tick();document.querySelector('.filter-pill[data-filter="all"]').click();await tick();
        const today=HistoryModel.dayKey(Date.now()),cell=document.querySelector('#activityCalendar rect[data-day="'+today+'"]');
        if(!cell||!cell.getAttribute('aria-label').includes('2 个任务'))throw new Error('Heatmap must count tasks, not files');
        cell.dispatchEvent(new MouseEvent('click',{bubbles:true}));await tick();if(document.getElementById('clearActivityDay').hidden)throw new Error('Heatmap day filter did not activate');
        const emptyDay=[...document.querySelectorAll('#activityCalendar rect')].find(rect=>rect.getAttribute('aria-label').includes('0 个任务'));emptyDay.dispatchEvent(new MouseEvent('click',{bubbles:true}));await tick();
        if(!document.getElementById('historyList').textContent.includes('暂无'))throw new Error('Heatmap date filter must apply to records');document.getElementById('clearActivityDay').click();await tick();
        if(document.querySelectorAll('#historyList .history-item').length)throw new Error('Collapsed history must defer file detail rendering');
        const originalCalendar=document.querySelector('#activityCalendar svg');
        const search=document.getElementById('historySearch');setVal(search,'PLAIN.txt');await tick();
        if(document.querySelector('#activityCalendar svg')!==originalCalendar)throw new Error('Searching records should reuse the heatmap');
        if(document.querySelectorAll('#historyList .history-item').length!==1||!document.querySelector('#historyList details').open)throw new Error('Search must show only matching details and expand their task');
        const originalConfirm=window.confirm;window.confirm=()=>true;
        try{document.querySelector('#historyList .history-item button').click();for(let n=0;n<100;n++){if((await api.state()).history.some(h=>h.source===${JSON.stringify(textSource)}&&h.undoneAt))break;await new Promise(r=>setTimeout(r,20));}}finally{window.confirm=originalConfirm;}
        if(!(await api.state()).history.some(h=>h.source===${JSON.stringify(textSource)}&&h.undoneAt))throw new Error('Undo from search result failed');
        setVal(search,'');await tick();document.querySelector('[data-tab=overview]').click();await tick();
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
    const checkBeforeRetry=DuplicateIndex.prototype.check;let releaseRetry;const retryGate=new Promise(resolve=>{releaseRetry=resolve;});let retryChecks=0;
    DuplicateIndex.prototype.check=async function(...args){retryChecks++;await retryGate;return checkBeforeRetry.apply(this,args);};
    try{
      await main.webContents.executeJavaScript("document.getElementById('retryPending').click();window.repeatedRetries=Promise.all([api.retryPending(),api.retryPending()]);true");
      await main.webContents.executeJavaScript(`(async()=>{for(let n=0;n<100;n++){const status=await api.tasks();if(status.tasks.some(t=>t.label==='重新处理待办')){await new Promise(r=>setTimeout(r,20));if(status.tasks.filter(t=>t.label==='重新处理待办').length!==1||!document.getElementById('retryPending').disabled)throw new Error('Bulk retry must be deduplicated and button disabled');return;}await new Promise(r=>setTimeout(r,20));}throw new Error('Bulk retry task missing');})()`);
      releaseRetry();await main.webContents.executeJavaScript('window.repeatedRetries');
      if(retryChecks!==1)throw new Error('Concurrent bulk retries must share one task');
    }finally{releaseRetry();DuplicateIndex.prototype.check=checkBeforeRetry;}
    if(!retired.includes(oldDuplicate))throw new Error('Verified new file should replace the old archive duplicate');
    const pendingVisible=await main.webContents.executeJavaScript(`(async()=>{document.querySelector('.filter-pill[data-filter="todo"]').click();await new Promise(r=>setTimeout(r,20));return document.getElementById('historyList').textContent;})()`);
    if(!pendingVisible.includes('暂无'))throw new Error('Resolved verification must leave the to-do view');
    if((await main.webContents.executeJavaScript('api.tasks()')).busy)throw new Error('File task queue did not return to idle');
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
    const retryPolicy=fromApp('retry-policy'),originalDue=retryPolicy.due;retryPolicy.due=(history)=>originalDue(history,Date.now()+60000).filter(item=>item.source===autoSource);
    try{await main.webContents.executeJavaScript(`(async()=>{for(let n=0;n<500;n++){if((await api.state()).history.some(item=>item.source===${JSON.stringify(autoSource)}&&item.target&&!item.skipped&&!item.error))return;await new Promise(r=>setTimeout(r,20));}throw new Error('Idle retry did not recover the deferred file');})()`);}finally{retryPolicy.due=originalDue;}
    const {ContentRecognizer}=fromApp('content');const recognizer=new ContentRecognizer(path.join(folder,'smoke-content.sqlite'));
    try{
      const {createCanvas}=require('@napi-rs/canvas');const canvas=createCanvas(700,160),context=canvas.getContext('2d');context.fillStyle='white';context.fillRect(0,0,700,160);context.fillStyle='black';context.font='bold 55px Arial';context.fillText('INVOICE 2026',25,100);const image=path.join(folder,'invoice.png');await fs.writeFile(image,canvas.toBuffer('image/png'));
      if(!/invoice/i.test(await recognizer.text(image)))throw new Error('桌面运行时 OCR 失败');
    }finally{await recognizer.close();}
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
    const log = (await fs.readFile(path.join(folder, 'logs', 'runtime.log'), 'utf8')).trim().split('\n').map(JSON.parse);
    for (const event of ['app.start', 'app.ready', 'renderer.exit', 'renderer.reload']) {
      if (!log.some(entry => entry.event === event)) throw new Error(`Runtime log did not record ${event}`);
    }
    if (errors.length) throw new Error(errors.join('\n'));
    console.log('SMOKE PASS',JSON.stringify(result));
    app.exit(0);
  }catch(e){console.error('SMOKE FAIL',e,errors);app.exit(1);}
});
