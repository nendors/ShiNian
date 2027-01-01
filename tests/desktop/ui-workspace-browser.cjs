'use strict';
// Real built renderer with test-only fixture backend. This checks responsive
// layout/controls, not real IPC or filesystem operations.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{chromium}=require('playwright'),{performance}=require('node:perf_hooks');
(async()=>{
 const dir=path.resolve(__dirname,'../../src/renderer-dist'),origin='https://hazel-ui-fixture.test';
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE,args:['--no-sandbox','--disable-dev-shm-usage']});
 try{
  for(const viewport of [{width:900,height:620},{width:1024,height:768},{width:1280,height:720},{width:1440,height:900},{width:1920,height:1080}]){
   const page=await browser.newPage({viewport}),errors=[],latencies=[];page.on('pageerror',e=>errors.push(e.message));
   await page.route(origin+'/**',route=>{const file=path.resolve(dir,new URL(route.request().url()).pathname.slice(1)||'index.html');if(!file.startsWith(dir+path.sep)||!fs.existsSync(file))return route.fulfill({status:404});return route.fulfill({body:fs.readFileSync(file),contentType:file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html'});});
   await page.addInitScript(()=>{
    const rules=Array.from({length:26},(_,i)=>({id:'r'+i,name:'测试规则 '+String(i).padStart(2,'0'),enabled:i%2===0,kind:'any',action:'move',grouping:'year',sources:['D:/测试/长目录名/来源'+i],keywords:[],conditionVersion:2,conditionTree:{type:'group',op:'all',children:[{type:'condition',key:'contains',value:'文件'}]}}));
    let state={theme:'light',paused:true,rules,watches:rules.map(r=>r.sources[0]),history:[{id:'a',source:'D:/测试/文件.pdf',target:'D:/归档/文件.pdf',time:new Date().toISOString(),action:'move'},{id:'b',source:'D:/测试/锁定.xlsx',verificationPending:true,skipped:'文件被占用',time:new Date().toISOString()}],destination:'D:/测试归档',keywords:[],schedule:{mode:'interval',minutes:30,time:'09:00'}};
    const events={},noop=()=>()=>{};
    let compareGate=null,prepareGate=null,nameGate=null,nameConfirmGate=null,keepGate=null;
    const long='D:/synthetic/'+('very-long-directory-segment-'.repeat(8));
    window.__holdKeepPrepare=()=>{keepGate=gate('keep')};window.__releaseKeepPrepare=()=>{keepGate?.resolve();keepGate=null};
    const gate=kind=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
    window.__holdNamePreview=()=>{nameGate=gate('name')};
    window.__releaseNamePreview=()=>{nameGate?.resolve();nameGate=null};
    window.__holdNameConfirm=()=>{nameConfirmGate=gate('confirm')};
    window.__releaseNameConfirm=()=>{nameConfirmGate?.resolve();nameConfirmGate=null};
    window.__holdVersionCompare=()=>{compareGate=gate('compare')};
    window.__releaseVersionCompare=()=>{compareGate?.resolve();compareGate=null};
    window.__holdVersionPrepare=()=>{prepareGate=gate('prepare')};
    window.__releaseVersionPrepare=()=>{prepareGate?.resolve();prepareGate=null};

    let graphRows=[],manualLink=false;
    window.__graphHint=hint=>events.graphHints?.([hint]);window.api={onGraphHints:fn=>{events.graphHints=fn;return()=>{delete events.graphHints}},graphList:async()=>structuredClone(graphRows),graphChoose:async()=>{window.__graphPreview=(window.__graphPreview||0)+1;return {token:'fixture-graph',root:long,targetName:'文件关系图.html',fileCount:2,skipped:1,bytes:1024,relativeExamples:['资料/含空格 # % 图.docx','超长名字'.repeat(30)+'.pdf'],warning:'不覆盖同名文件'}},graphRefresh:async id=>{if(id!=='fixture-graph-row')throw Error('id');window.__graphRefresh=(window.__graphRefresh||0)+1;if(graphRows[0]?.fileCount===3)return {unchanged:true,warning:'没有文件元数据变化，保留原图谱，不写入文件。'};return {token:'fixture-refresh',refresh:true,root:long,targetName:'文件关系图.html',fileCount:3,skipped:1,bytes:1536,delta:{added:1,changed:0,moved:0,removed:0,unchanged:2},relativeExamples:['资料/新增.txt'],warning:'仅刷新已登记图谱'}},graphRelationPage:async(id,{revision,search='',offset=0,anchor})=>{if(id!=='fixture-graph-row'||revision!==(graphRows[0].revision||1))throw Error('relation revision');const candidates=[{id:'aa',relative:'资料/项目 A.txt'},{id:'bb',relative:'资料/超长名字'.repeat(16)+'.docx'}].filter(x=>x.relative.includes(search));return{revision,offset,items:candidates.map(x=>({...x,relation:manualLink&&anchor&&x.id!==anchor?{from:'aa',to:'bb'}:null})),nextOffset:null};},graphRelationPreview:async(id,revision,edit)=>{if(id!=='fixture-graph-row'||revision!==graphRows[0].revision||edit.from===edit.to)throw Error('edit');window.__relationPreviews=(window.__relationPreviews||0)+1;return{token:'fixture-'+edit.op,refresh:true,root:long,targetName:'文件关系图.html',fileCount:3,skipped:0,bytes:1536,relationPreview:{op:edit.op,from:'资料/项目 A.txt',to:'资料/超长名字'.repeat(16)+'.docx'},relativeExamples:[],delta:{added:0,changed:0,moved:0,removed:0,unchanged:3},warning:'只改变关联'};},graphConfirm:async token=>{if(!['fixture-graph','fixture-refresh','fixture-add','fixture-remove'].includes(token))throw Error('token');if(token==='fixture-add'||token==='fixture-remove'){manualLink=token==='fixture-add';graphRows[0].revision++;window.__relationsConfirmed=(window.__relationsConfirmed||0)+1;return{created:false,refreshed:true,complete:true,id:graphRows[0].id};}window.__graphConfirmed=(window.__graphConfirmed||0)+1;graphRows=[{id:'fixture-graph-row',root:long,createdAt:new Date().toISOString(),fileCount:token==='fixture-refresh'?3:2,revision:token==='fixture-refresh'?2:1}];return {created:token==='fixture-graph',refreshed:token==='fixture-refresh',complete:true,id:graphRows[0].id}},graphOpen:async id=>{if(id!=='fixture-graph-row')throw Error('id');window.__graphOpened=true;return true},webdavProfiles:async()=>({profiles:[{id:'remote',name:'SyntheticRemote'.repeat(6),url:'https://example.invalid/'+'x'.repeat(180)}],available:true}),smartFolderList:async()=>[{id:'query',root:long,query:{name:'LongSyntheticQuery'.repeat(8),minMB:null,maxMB:null,days:0}}],incrementalSyncChoose:async kind=>long+kind,autoSyncList:async()=>{window.__autoSyncReads=(window.__autoSyncReads||0)+1;return []},versionReviewKeepPrepare:async(group,keep,scope,cross)=>{if(group!=='v'||keep!=='a'||scope!=='both'||cross)throw Error('group selection');window.__groupPrepared=(window.__groupPrepared||0)+1;return {planId:'fixture-group',keep:{name:'方案.pdf',file:'D:/测试/方案.pdf',size:100},others:[{name:'方案(1).pdf',file:'D:/测试/方案(1).pdf',size:120,modifiedAt:new Date().toISOString(),identical:false}],count:1,byteIdenticalCount:0};},versionReviewKeepConfirm:async id=>{if(id!=='fixture-group')throw Error('group plan');window.__groupConfirmed=(window.__groupConfirmed||0)+1;return{keep:'D:/测试/方案.pdf',recycled:['D:/测试/方案(1).pdf'],pending:[],remaining:[],complete:true,warning:''}},versionReviewKeepCompared:async(comparison,side)=>{window.__keepRequested=side;window.__keepStarted=(window.__keepStarted||0)+1;if(keepGate)await keepGate.promise;window.__keepConfirmed=(window.__keepConfirmed||0)+1;return{keep:'D:/测试/方案.pdf',recycled:['D:/测试/方案(1).pdf'],pending:[],remaining:[],complete:true,warning:''}},closeAllPending:async()=>{window.__closedAll=(window.__closedAll||0)+1;state={...state,history:state.history.map(h=>h.verificationPending?{...h,resolvedAt:new Date().toISOString(),retryExhausted:true,retryAfter:null}:h)};events.state?.(structuredClone(state));return{closedCount:1,sourceCount:1,blocked:0};},pdfPasswordStatus:async()=>({available:false,rememberedCount:0,sessionCount:0}),publicReleaseInfo:async()=>({current:"2.0.0-dev.1"}),state:async()=>structuredClone(state),tasks:async()=>({busy:false,waiting:0,tasks:[]}),recognition:async()=>({active:null,waiting:0}),onState:f=>(events.state=f,()=>{}),onTasks:noop,onRecognition:noop,onProgress:noop,save:async p=>(state={...state,...p},structuredClone(state)),preferences:async p=>{await new Promise(r=>setTimeout(r,180));state={...state,...p};events.state?.(structuredClone(state));return structuredClone(state);},recoveryList:async()=>({transactions:[],totalRegistrations:0,invalid:[]}),nameReviewList:async({offset=0,query=''}={})=>{(window.__reviewListQueries??=[]).push(['names',query]);return{total:31,offset,nextOffset:offset===0?30:null,items:[{id:offset===0?'a':'z',name:offset===0?'未命名.pdf':'第31份.pdf',file:'D:/测试/'+(offset===0?'未命名.pdf':'第31份.pdf'),reason:'默认名称'}]}},nameReviewPrepare:async()=>{window.__namePreviewStarted=(window.__namePreviewStarted||0)+1;if(nameGate)await nameGate.promise;return{token:'fixture',originalName:'未命名.pdf',options:[{style:'title',name:'归档通知.pdf'}],reason:'明确标题',excerpt:'演示本地文本',...(state.nameLearning?{learned:{style:'title',examples:3,share:80},learning:{state:'recommended',canLearn:true,samples:3,independentSamples:3,required:3}}:{learned:null,learning:{state:'disabled',canLearn:false}})}},nameReviewConfirm:async(token,name,learn)=>{window.__learnArg=learn;window.__nameConfirmStarted=(window.__nameConfirmStarted||0)+1;if(nameConfirmGate)await nameConfirmGate.promise;window.__confirmedName=name;return{updated:{id:'a'},learned:false}},versionReviewList:async({query=''}={})=>{(window.__reviewListQueries??=[]).push(['versions',query]);return{total:1,offset:0,groups:[{key:'v',baseName:'方案.pdf',folder:'D:/测试',items:[{id:'a',name:'方案.pdf',file:'D:/测试/方案.pdf'},{id:'b',name:'方案(1).pdf',file:'D:/测试/方案(1).pdf'}]}]}},versionReviewCompare:async(a,b,defer)=>{window.__versionCompareStarted=(window.__versionCompareStarted||0)+1;if(compareGate)await compareGate.promise;return {comparisonId:'fixture-compare',identical:false,left:{name:'方案.pdf',file:'D:/测试/方案.pdf',size:100,modifiedAt:new Date().toISOString(),labels:[]},right:{name:'方案(1).pdf',file:'D:/测试/方案(1).pdf',size:200,modifiedAt:new Date().toISOString(),labels:['编号 1']},advice:'内容不同',recommendation:window.__versionBlocked?{kind:'blocked',message:'当前不能回收任一侧。',reason:'同步保护',side:null}:{kind:'review',message:'内容不同，暂无可靠保留建议。',reason:'修改时间不是权威依据。',side:null},keepUnavailableReason:window.__versionBlocked?'同步保护':'',issues:[],detailsDeferred:defer===true,differences:defer===true?null:{available:true,similarity:67,leftCount:3,rightCount:3,matched:2,removedCount:1,addedCount:1,removedEntries:[{line:1,text:'旧行'}],addedEntries:[{line:2,text:'新行'}],sampleTruncated:true}}},versionReviewDetails:async id=>{if(id!=='fixture-compare')throw Error('invalid comparison');window.__detailsCalls=(window.__detailsCalls||0)+1;return {detailsDeferred:false,issues:[],differences:{available:true,similarity:67,leftCount:3,rightCount:3,matched:2,removedCount:1,addedCount:1,removedEntries:[{line:1,text:'旧行'}],addedEntries:[{line:2,text:'新行'}],sampleTruncated:true}}},versionReviewArchivePrepare:async()=>{window.__versionPrepareStarted=(window.__versionPrepareStarted||0)+1;if(prepareGate)await prepareGate.promise;return {planId:'fixture-plan',source:'D:/测试/方案(1).pdf',keep:'D:/测试/方案.pdf',target:'D:/测试/归档/方案(1).pdf'}},versionReviewArchiveConfirm:async()=>{window.__versionConfirmCalled=(window.__versionConfirmCalled||0)+1;return{}}};
    window.__setTheme=theme=>{state={...state,theme};events.state?.(structuredClone(state));};
    window.__replaceRuleName=(id,name)=>{state={...state,rules:state.rules.map(r=>r.id===id?{...r,name}:r)};events.state?.(structuredClone(state));};
    window.__setLegacyRule=enabled=>{state={...state,rules:state.rules.map(r=>r.id==='r0'?{...r,workflowVersion:enabled?1:null,workflow:enabled?[{id:'legacy-script',type:'script',script:'D:/fixture/safe-legacy.cmd'}]:null}:r)};events.state?.(structuredClone(state));};
    window.__setNameEnabled=enabled=>{state={...state,nameReviewEnabled:enabled};events.state?.(structuredClone(state));};
    window.__setVersionEnabled=enabled=>{state={...state,versionReviewEnabled:enabled};events.state?.(structuredClone(state));};
    window.__addAutoWait=()=>{state={...state,history:[{id:'auto',source:'D:/测试/自动等待.xlsx',verificationPending:true,retryAfter:Date.now()+60000,retryAttempts:1,time:new Date().toISOString()},...state.history]};events.state?.(structuredClone(state));};
    let pendingSnapshot=null;
    window.__addPendingGroup=()=>{pendingSnapshot=state.history;const time=new Date().toISOString();state={...state,history:[{id:'gnew',source:'D:/测试/同一文件.pdf',verificationPending:true,retryAfter:Date.now()+30000,time},{id:'gold',source:'d:/测试/同一文件.pdf',retryExhausted:true,verificationPending:true,retryAttempts:5,time},{id:'grecovery',source:'D:/测试/同一文件.pdf',pendingRecycle:['private fixture'],time},{id:'gmanual',source:'D:/测试/人工核验.pdf',verificationPending:true,retryExhausted:true,retryAttempts:4,time},...state.history]};events.state?.(structuredClone(state));};
    window.__restorePendingGroup=()=>{state={...state,history:pendingSnapshot};events.state?.(structuredClone(state));};

   });
   await page.goto(origin+'/');await page.locator('#destination').filter({hasText:'D:/测试归档'}).waitFor({timeout:10000}).catch(async e=>{console.error('Fixture startup diagnostics',errors,await page.locator('body').innerText({timeout:3000}));throw e;});
   assert.equal(await page.locator('#count').innerText(),'1');assert.equal(await page.locator('.nav-count').innerText(),'1');
   await page.getByRole('button',{name:'进入人工处理 →'}).click();await page.getByRole('button',{name:'查看待办',exact:true}).click();await page.locator('.pending-sources').waitFor();assert.equal(await page.getByRole('button',{name:/仅关闭三次失败/}).count(),1);
   await page.locator('#sidebarAppVersion').filter({hasText:'2.0.0-dev.1 开发版'}).waitFor({state:'attached'});
   page.once('dialog',dialog=>dialog.accept());
   await page.getByRole('button',{name:'一键关闭全部待办',exact:true}).click();await page.waitForFunction(()=>window.__closedAll===1);await page.getByText(/已关闭 1 个文件的 1 条待办/).waitFor();assert.equal(await page.getByRole('button',{name:'一键关闭全部待办',exact:true}).isEnabled(),false);
   assert.equal(await page.evaluate(async()=> (await window.api.state()).history.length),2);
   await page.evaluate(()=>window.__addAutoWait());
   await page.locator('aside [data-tab="manual"]').click();await page.getByText('自动处理中：1 个待办来源',{exact:true}).waitFor();
   assert.equal(await page.locator('.nav-count').count(),0); // waiting automatic jobs are not manual alerts
   await page.evaluate(()=>window.__reviewListQueries=[]);
   await page.locator('aside [data-tab="history"]').click();
   assert.equal(await page.getByRole('button',{name:'一键关闭全部待办',exact:true}).count(),0);
   await page.getByRole('button',{name:'去人工处理待办',exact:true}).waitFor();
   await page.locator('aside [data-tab="manual"]').click();
   await page.getByText(/无需先核验数量/).waitFor();
   await page.waitForTimeout(250);
   assert.deepEqual(await page.evaluate(()=>window.__reviewListQueries),[]);
   await page.getByRole('button',{name:'按需核验数量',exact:true}).click();
   await page.getByText(/的核验快照/).waitFor();
   assert.deepEqual(await page.evaluate(()=>window.__reviewListQueries),[['names',''],['versions','']]);

   // Current workbench groups retry history by source, while preserving actual
   // recovery-only restrictions and the independent complete Activity history.
   await page.evaluate(()=>{window.__addPendingGroup();});
   await page.locator('.manual-review-nav [data-tab="manual-pending"]').click();
   await page.getByRole('region',{name:'按文件显示当前待办'}).waitFor();
   await page.getByRole('button',{name:'全部（3）',exact:true}).click();
   assert.equal(await page.locator('.pending-source-card').count(),3);
   const recoveryCard=page.locator('.pending-source-card[data-pending-phase="recovery"]');
   assert.equal(await recoveryCard.count(),1);
   assert.equal(await recoveryCard.getByRole('button',{name:'进入恢复中心'}).count(),1);
   assert.equal(await recoveryCard.getByRole('button',{name:'重试核验'}).count(),0);
   assert.equal(await recoveryCard.getByRole('button',{name:'关闭重试待办'}).count(),0);
   assert.equal(await page.locator('.pending-source-card[data-pending-phase="automatic"] button').count(),0);
   assert.equal(await page.locator('.pending-source-card[data-pending-phase="manual"]').count(),1);
   await page.getByRole('button',{name:'查看完整历史',exact:true}).click();
   await page.locator('#history .filter-pill[data-filter=todo].active').waitFor();
   assert.equal(await page.locator('#historyList').isVisible(),true);
   await page.evaluate(()=>window.__restorePendingGroup());



   await page.locator('[data-tab=settings]').click();await page.locator('#themeMode').selectOption('system');
   await page.emulateMedia({colorScheme:'dark'});await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark');
   await page.emulateMedia({colorScheme:'light'});await page.waitForFunction(()=>document.documentElement.dataset.theme==='light');
   const goTab=async tab=>{if(tab==='versions'){if(!await page.locator('[data-review-mode=versions]').isVisible())await goTab('names');await page.locator('[data-review-mode=versions]').click();return;}if(['names','recovery'].includes(tab)&&!(await page.locator('[data-tab="'+tab+'"]').isVisible()))await page.locator('aside [data-tab="manual"]').click();await page.locator('[data-tab="'+tab+'"]').click();};
   for(const theme of ['light','dark']){
    await page.locator('[data-tab=settings]').click();await page.locator('#themeMode').selectOption(theme);
    await page.waitForFunction(async(theme)=>document.documentElement.dataset.theme===theme&&(await window.api.state()).theme===theme,theme);
    await page.emulateMedia({colorScheme:theme==='light'?'dark':'light'});
    await page.waitForFunction(async(theme)=>{
     const wanted=theme==='dark'?'rgb(19, 27, 28)':'rgb(245, 247, 246)';
     const correct=()=>document.documentElement.dataset.theme===theme&&getComputedStyle(document.body).backgroundColor===wanted;
     await new Promise(r=>requestAnimationFrame(r));if(!correct())return false;
     await new Promise(r=>requestAnimationFrame(r));return correct()&&(await window.api.state()).theme===theme;
    },theme,{timeout:5000});
    for(const tab of ['overview','rules','history','manual','names','versions','recovery','settings','graph']){
     const start=performance.now();await goTab(tab);await page.locator('#'+tab).waitFor({state:'visible'});latencies.push(performance.now()-start);
     assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),viewport.width+' '+theme+' '+tab+' horizontal overflow');
    }
   }
   await goTab('graph');await page.getByRole('button',{name:'选择目录并预览'}).click();await page.getByRole('region',{name:'生成预览'}).waitFor();assert.equal(await page.evaluate(()=>window.__graphConfirmed||0),0);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
   await page.getByRole('button',{name:'取消',exact:true}).click();assert.equal(await page.evaluate(()=>window.__graphConfirmed||0),0);
   await page.getByRole('button',{name:'选择目录并预览'}).click();await page.getByRole('button',{name:'确认生成',exact:true}).click();await page.getByRole('button',{name:'打开图谱',exact:true}).waitFor();assert.equal(await page.evaluate(()=>window.__graphConfirmed),1);
   await page.getByRole('button',{name:'打开图谱',exact:true}).click();await page.waitForFunction(()=>window.__graphOpened===true);
   await page.evaluate(()=>window.__graphHint({id:'fixture-graph-row',status:'dirty',at:Date.now()}));await page.getByText('检测到整理目录变化，建议更新',{exact:true}).waitFor();
   assert.equal(await page.evaluate(()=>window.__graphConfirmed),1);
   await page.evaluate(()=>window.__graphHint({id:'fixture-graph-row',status:'uncertain',at:Date.now()}));await page.getByText('监控事件不完整，建议重新核验',{exact:true}).waitFor();
   await page.getByRole('button',{name:'更新图谱',exact:true}).click();await page.getByRole('region',{name:'刷新预览'}).waitFor();
   assert.match(await page.getByRole('region',{name:'刷新预览'}).innerText(),/新增 1/);
   await page.getByRole('button',{name:'取消',exact:true}).click();assert.equal(await page.evaluate(()=>window.__graphConfirmed),1);
   await page.getByRole('button',{name:'更新图谱',exact:true}).click();await page.getByRole('button',{name:'确认刷新',exact:true}).click();
   await page.getByText('已安全刷新，可以打开新版图谱。').waitFor();assert.equal(await page.evaluate(()=>window.__graphConfirmed),2);
   await page.getByRole('button',{name:'更新图谱',exact:true}).click();await page.getByText('没有文件元数据变化，保留原图谱，不写入文件。').waitFor();assert.equal(await page.evaluate(()=>window.__graphConfirmed),2);
   await page.getByRole('button',{name:'手动关联',exact:true}).click();await page.getByRole('region',{name:'手动关联文件'}).waitFor();assert.ok(await page.locator('.graph-relation-editor').evaluate(el=>el.scrollWidth<=el.clientWidth+2));
   await page.getByRole('textbox',{name:'搜索相对路径'}).fill('项目 A');await page.getByRole('button',{name:'搜索',exact:true}).click();await page.locator('.graph-candidates li').filter({hasText:'项目 A.txt'}).waitFor();await page.getByRole('button',{name:'选择',exact:true}).click();
   await page.getByRole('button',{name:'建立关联',exact:true}).click();await page.getByRole('region',{name:'关联变更预览'}).waitFor();assert.ok(await page.locator('.graph-preview').evaluate(el=>el.scrollWidth<=el.clientWidth+2));
   assert.equal(await page.evaluate(()=>window.__relationsConfirmed||0),0);
   await page.getByRole('button',{name:'取消',exact:true}).click();
   await page.getByRole('button',{name:'手动关联',exact:true}).click();await page.locator('.graph-candidates li').filter({hasText:'项目 A.txt'}).getByRole('button',{name:'选择',exact:true}).click();
   await page.getByRole('button',{name:'建立关联',exact:true}).click();await page.getByRole('button',{name:'确认关联变更',exact:true}).click();await page.waitForFunction(()=>window.__relationsConfirmed===1);
   await page.getByRole('button',{name:'手动关联',exact:true}).click();await page.locator('.graph-candidates li').filter({hasText:'项目 A.txt'}).getByRole('button',{name:'选择',exact:true}).click();
   await page.getByRole('button',{name:'移除关联',exact:true}).click();await page.getByRole('button',{name:'确认关联变更',exact:true}).click();await page.waitForFunction(()=>window.__relationsConfirmed===2);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
   
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
   await goTab('names');
   const learningToggle=page.getByLabel('本地学习命名习惯',{exact:true});
   assert.equal(await learningToggle.isChecked(),false);
   await learningToggle.check();await page.waitForFunction(async()=>!(await window.api.state()).developerMode&&(await window.api.state()).nameLearning===true);
   await page.getByRole('button',{name:/未命名.pdf/}).click();
   await page.getByText('习惯推荐',{exact:false}).waitFor();await page.getByText(/模板加权支持占 80%/).waitFor();
   const recordFeedback=page.getByLabel(/从本次选中的候选模板学习/);
   assert.equal(await recordFeedback.isChecked(),true);
   await page.getByLabel('新文件名').fill('manual.pdf');
   assert.equal(await recordFeedback.isChecked(),false);assert.equal(await recordFeedback.isEnabled(),false);
   await page.getByRole('button',{name:/归档通知.pdf/}).click();assert.equal(await recordFeedback.isEnabled(),true);assert.equal(await recordFeedback.isChecked(),true);
   await recordFeedback.uncheck();assert.equal(await recordFeedback.isChecked(),false);
   await learningToggle.uncheck();await page.waitForFunction(async()=>(await window.api.state()).nameLearning===false);
   await page.getByRole('button',{name:'确认安全改名'}).waitFor({state:'hidden'});
   assert.equal(await page.evaluate(()=>window.__nameConfirmStarted||0),0);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
   await page.evaluate(()=>{window.__namePreviewStarted=0;window.__holdNamePreview();});
   await page.getByRole('button',{name:/未命名.pdf/}).click();await page.waitForFunction(()=>window.__namePreviewStarted===1);
   await page.locator('[data-tab="overview"]').click();await goTab('names');await page.evaluate(()=>window.__releaseNamePreview());
   await page.getByText('本地识别或安全改名进行中；不上传文件。',{exact:true}).waitFor({state:'hidden'});
   assert.equal(await page.getByText('演示本地文本',{exact:true}).count(),0);assert.equal(await page.getByRole('button',{name:'确认安全改名'}).count(),0);
   await page.getByRole('button',{name:/未命名.pdf/}).click();await page.getByText('演示本地文本').waitFor();
   await page.locator('#names').getByRole('button',{name:'下一页',exact:true}).click();await page.getByRole('button',{name:/第31份.pdf/}).waitFor();assert.equal(await page.getByRole('button',{name:'确认安全改名'}).count(),0);
   await page.locator('#names').getByRole('button',{name:'上一页',exact:true}).click();await page.getByRole('button',{name:/未命名.pdf/}).click();await page.getByText('演示本地文本').waitFor();
   await page.evaluate(()=>window.__setNameEnabled(false));await page.getByText('开发者配置已关闭内容预览；请启用后再识别。').waitFor();assert.equal(await page.getByRole('button',{name:'确认安全改名'}).count(),0);
   await page.evaluate(()=>window.__setNameEnabled(true));await page.getByRole('button',{name:/未命名.pdf/}).click();await page.getByText('演示本地文本').waitFor();
   assert.equal(await page.evaluate(()=>window.__confirmedName),undefined);await page.evaluate(()=>window.__holdNameConfirm());
   await page.getByRole('button',{name:'确认安全改名'}).click();await page.waitForFunction(()=>window.__nameConfirmStarted===1);await page.locator('[data-tab="overview"]').click();await goTab('names');await page.evaluate(()=>window.__releaseNameConfirm());
   await page.waitForFunction(()=>window.__confirmedName==='归档通知.pdf');assert.equal(await page.evaluate(()=>window.__nameConfirmStarted),1);assert.equal(await page.evaluate(()=>window.__learnArg),false);assert.equal(await page.getByRole('button',{name:'确认安全改名'}).count(),0);
   await page.getByLabel('候选来源',{exact:true}).selectOption('both');
   await page.getByLabel('搜索待命名文件').fill('方案');
   await goTab('versions');
   assert.equal(await page.getByLabel('版本候选来源').inputValue(),'both');
   assert.equal(await page.getByLabel('搜索版本组').inputValue(),'方案');
   assert.equal(await page.getByRole('button',{name:'选择本地文件夹',exact:true}).count(),1);
   await page.getByRole('button',{name:/方案.pdf · 2 个候选/}).waitFor();
   await page.evaluate(()=>window.__reviewListQueries=[]);
   // Send rapid real input events inside one 180ms debounce window.
   await page.getByLabel('搜索版本组').evaluate(el=>{
     const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
     for(const value of ['f','fi','fil','file','final']){setter.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}));}
   });
   await page.waitForFunction(()=>window.__reviewListQueries?.some(([mode,q])=>mode==='versions'&&q==='final'));
   assert.deepEqual(await page.evaluate(()=>window.__reviewListQueries),[['versions','final']]);
   await page.getByLabel('搜索版本组').fill('');
   await page.getByRole('button',{name:/方案.pdf · 2 个候选/}).click();await page.evaluate(()=>window.__holdVersionCompare());
   await page.getByRole('button',{name:'本地比较内容'}).click();await page.waitForFunction(()=>window.__versionCompareStarted===1);await page.locator('[data-tab="overview"]').click();await goTab('versions');await page.evaluate(()=>window.__releaseVersionCompare());
   await page.getByText('正在本地核验或提取文字，不上传文件。',{exact:true}).waitFor({state:'hidden'});
   assert.equal(await page.getByText('内容不同',{exact:true}).count(),0);
   await page.getByRole('button',{name:/方案.pdf · 2 个候选/}).click();await page.getByRole('button',{name:'本地比较内容'}).click();await page.getByText('内容不同',{exact:true}).first().waitFor();assert.equal(await page.evaluate(()=>window.__detailsCalls||0),0);await page.getByRole('button',{name:'查看文字差异（按需）'}).click();await page.getByText('第 1 行：旧行',{exact:true}).waitFor();await page.getByText('第 2 行：新行',{exact:true}).waitFor();await page.getByText('文档文本超出节选范围，以下不是完整差异。').waitFor();
   assert.equal(await page.getByRole('button',{name:'定位此文件',exact:true}).count(),0);
   assert.equal(await page.getByRole('button',{name:'将此版本移入归档',exact:true}).count(),0);
   const keepLeft=page.getByRole('button',{name:'保留左侧，回收右侧',exact:true});
   assert.equal(await keepLeft.count(),1);assert.equal(await page.getByRole('button',{name:'保留右侧，回收左侧',exact:true}).count(),1);
   await page.getByText('内容不同，暂无可靠保留建议。',{exact:true}).waitFor();
   assert.equal(await page.evaluate(()=>window.__keepStarted||0),0);
   await page.evaluate(()=>window.__versionBlocked=true);
   await page.getByRole('button',{name:'本地比较内容'}).click();await page.getByText('当前不能回收任一侧。',{exact:true}).waitFor();
   assert.equal(await keepLeft.isEnabled(),false);assert.equal(await page.getByRole('button',{name:'保留右侧，回收左侧',exact:true}).isEnabled(),false);
   assert.equal(await page.evaluate(()=>window.__keepStarted||0),0);
   await page.evaluate(()=>window.__versionBlocked=false);
   await page.getByRole('button',{name:'本地比较内容'}).click();await page.getByText('内容不同，暂无可靠保留建议。',{exact:true}).waitFor();
   assert.equal(await keepLeft.isEnabled(),true);

   await page.evaluate(()=>window.__holdKeepPrepare());
   await keepLeft.click();await page.waitForFunction(()=>window.__keepStarted===1);
   await page.locator('[data-tab="history"]').click();await goTab('versions');await page.evaluate(()=>window.__releaseKeepPrepare());
   await page.waitForFunction(()=>window.__keepConfirmed===1);await page.getByText(/已将对侧版本移入系统回收站/).waitFor();
   assert.equal(await page.getByRole('button',{name:/确认移入回收站/}).count(),0);
   assert.equal(await page.evaluate(()=>window.__keepRequested),'left');
   await page.evaluate(()=>window.__setVersionEnabled(false));await page.getByText('开发者设置已关闭版本比较。',{exact:true}).waitFor();
   assert.equal(await page.getByLabel('搜索版本组').isEnabled(),false);assert.equal(await page.getByRole('button',{name:'选择本地文件夹'}).isEnabled(),false);
   await page.evaluate(()=>window.__setVersionEnabled(true));await page.getByRole('button',{name:/方案.pdf · 2 个候选/}).waitFor();
   await page.getByRole('button',{name:/方案.pdf · 2 个候选/}).click();
   await page.getByText('整组只保留一份（需预览确认）',{exact:true}).click();
   await page.getByLabel('选择整组保留版本').selectOption('a');
   await page.getByRole('button',{name:'预览整组回收清单'}).click();
   await page.getByRole('region',{name:'整组回收确认清单'}).waitFor();
   assert.equal(await page.evaluate(()=>window.__groupConfirmed||0),0);
   await page.getByRole('region',{name:'整组回收确认清单'}).getByRole('button',{name:'取消',exact:true}).click();
   assert.equal(await page.evaluate(()=>window.__groupConfirmed||0),0);
   await page.getByRole('button',{name:'预览整组回收清单'}).click();
   await page.getByRole('button',{name:'确认保留选定件并回收其余 1 项'}).click();
   await page.waitForFunction(()=>window.__groupConfirmed===1);




   await page.locator('[data-tab="settings"]').click();
   assert.equal(await page.locator('#settings').getByRole('button',{name:'Linux：选择本机卷回收站'}).count(),0);
   await page.locator('[data-tab="rules"]').click();
   assert.equal(await page.locator('.rules-tools').count(),0);
   await page.locator('#newRule').click();const suffix=page.locator('#editor input[name=cleanNumberSuffix]');await suffix.waitFor();assert.equal(await suffix.isChecked(),true);assert.equal(await page.locator('#ruleAdvanced').evaluate(e=>e.open),false);await suffix.uncheck();assert.equal(await suffix.isChecked(),false);assert.equal(await page.locator('#ruleAdvanced').evaluate(e=>e.open),false);await page.locator('#cancelEdit').click();
   await page.locator('#ruleList .rule-card').first().getByRole('button',{name:'编辑',exact:true}).click();
   assert.equal(await page.locator('#editor input[name=cleanNumberSuffix]').isChecked(),false);
   const simpleType=page.locator('#editor').getByLabel('条件 1 类型');
   await simpleType.waitFor();assert.equal(await simpleType.locator('option[value="imageDimension"]').count(),0);
   await page.locator('#cancelEdit').click();
   await page.locator('[data-tab="settings"]').click();await page.getByRole('button',{name:'打开高级设置（开发者模式）'}).click();await page.locator('#developer').waitFor({state:'visible'});
   await page.locator('[data-tab="rules"]').click();assert.equal(await page.locator('#ruleList .rule-card').count(),12);
   // Real CSS regression: expanded utility panels and long unbroken text
   // must not widen the document or turn Chinese action labels vertical.
   await page.evaluate(()=>window.__replaceRuleName('r0','Long_unbroken_rule_'.repeat(7)));
   assert.equal(await page.locator('.compat-tools-content').count(),0);assert.equal(await page.evaluate(()=>window.__autoSyncReads||0),0);
   await page.locator('#newRule').click();await page.getByRole('button',{name:'启用动作链'}).click();
   const palette=page.locator('.workflow-step select').first();await palette.waitFor();assert.equal(await palette.locator('option').count(),8);assert.equal(await palette.locator('option[value=sftp]').count(),0);
   await page.getByRole('button',{name:'显示兼容动作'}).click();assert.equal(await palette.locator('option[value=sftp]').count(),1);
   await page.getByRole('button',{name:'隐藏兼容动作'}).click();assert.equal(await palette.locator('option[value=sftp]').count(),0);
   await page.locator('#cancelEdit').click();
   await page.evaluate(()=>window.__setLegacyRule(true));await page.locator('#ruleList .rule-card').first().getByText('有序动作链：主动作 + 1 个后续动作').waitFor();await page.locator('#ruleList .rule-card').first().getByRole('button',{name:'编辑',exact:true}).click();
   const legacy=page.locator('.workflow-step select').first();await legacy.waitFor();await page.waitForFunction(()=>document.querySelector('.workflow-step select')?.value==='script');assert.equal(await legacy.inputValue(),'script');assert.equal(await legacy.locator('option').count(),9);assert.equal(await legacy.locator('option[value=sftp]').count(),0);
   await page.locator('#cancelEdit').click();assert.equal(await page.evaluate(async()=>((await api.state()).rules[0].workflow[0].type)),'script');await page.evaluate(()=>window.__setLegacyRule(false));
   await page.getByRole('button',{name:'打开兼容工具'}).click();
   await page.getByRole('button',{name:'管理查询',exact:true}).click();await page.waitForFunction(()=>window.__autoSyncReads===1);
   await page.getByRole('button',{name:'配置远端目标',exact:true}).click();
   await page.getByRole('button',{name:'选择来源',exact:true}).click();await page.getByRole('button',{name:'选择目标',exact:true}).click();
   await page.getByText(/SyntheticRemoteSyntheticRemote/).waitFor();await page.getByText(/LongSyntheticQueryLongSyntheticQuery/).waitFor();
   assert.ok(await page.evaluate(()=>{const root=document.querySelector('#rules').getBoundingClientRect();return document.documentElement.scrollWidth<=innerWidth+1&&[...document.querySelectorAll('#rules button,#rules strong,#rules .sync-path-row .path')].every(e=>{const r=e.getBoundingClientRect();return !r.width||(r.left>=root.left-1&&r.right<=root.right+1)})}),'rules expanded layout overflow '+viewport.width);
   assert.ok(await page.evaluate(()=>{const el=document.querySelector('.smart-query-grid input[type=checkbox]'),r=el.getBoundingClientRect();return Math.abs(r.width-16)<=1&&Math.abs(r.height-16)<=1}),'smart folder checkbox size');
   await page.evaluate(()=>window.__replaceRuleName('r0','测试规则 00'));
   await page.getByRole('button',{name:'收起兼容工具'}).click();assert.equal(await page.locator('.compat-tools-content').isVisible(),false);
   await page.getByRole('button',{name:'打开兼容工具'}).click();await page.getByText(/SyntheticRemoteSyntheticRemote/).waitFor();
   await page.getByRole('button',{name:'收起兼容工具'}).click();
   await page.getByLabel('搜索规则').fill('25');assert.equal(await page.locator('#ruleList .rule-card').count(),1);
   assert.match(await page.locator('#ruleList').innerText(),/测试规则 25/);
   await page.locator('[data-tab="history"]').click();
   await page.evaluate(()=>window.__replaceRuleName('r25','更新规则 25'));
   await page.locator('[data-tab="rules"]').click();
   assert.equal(await page.getByLabel('搜索规则').inputValue(),'25');await page.locator('#ruleList').getByText('更新规则 25',{exact:true}).waitFor();
   await page.locator('#ruleList .status-pill').click();
   assert.equal(await page.evaluate(async()=>((await api.state()).rules.find(r=>r.id==='r25').enabled)),true);
   await page.locator('#ruleList .status-pill').click();
   assert.equal(await page.evaluate(async()=>((await api.state()).rules.find(r=>r.id==='r25').enabled)),false);
   await page.evaluate(()=>window.__replaceRuleName('r25','测试规则 25'));
   await page.getByLabel('搜索规则').fill('');await page.getByLabel('筛选规则状态').selectOption('enabled');
   assert.equal(await page.locator('#ruleList .rule-card').count(),12);await page.getByRole('button',{name:'下一页',exact:true}).click();assert.equal(await page.locator('#ruleList .rule-card').count(),1);
   await page.getByLabel('筛选规则状态').selectOption('all');await page.locator('#ruleList .rule-card').first().getByRole('button',{name:'编辑',exact:true}).click();
   const dialog=page.locator('#editor[open]');await dialog.waitFor();await dialog.getByRole('button',{name:'动作',exact:true}).click();
   assert.ok(await dialog.locator('#ruleActionSection').isVisible());
   await dialog.getByRole('button',{name:'条件',exact:true}).click();await dialog.getByLabel('条件 1 类型').selectOption('imageDimension');
   await dialog.getByLabel('图片尺寸轴').selectOption('height');await dialog.getByLabel('图片尺寸比较',{exact:true}).selectOption('lte');await dialog.getByLabel('图片像素',{exact:true}).fill('1080');
   assert.equal(await dialog.getByLabel('图片像素',{exact:true}).inputValue(),'1080');assert.equal(await dialog.getByLabel('图片尺寸轴').inputValue(),'height');
   await dialog.getByLabel('条件 1 类型').selectOption('fileKind');await dialog.getByLabel('文件头签名').selectOption('gzip');assert.equal(await dialog.getByLabel('文件头签名').inputValue(),'gzip');
   await page.locator('#cancelEdit').click();await dialog.waitFor({state:'hidden'});
   const nav=page.locator('[data-tab="overview"]');await nav.focus();assert.equal(await nav.evaluate(el=>document.activeElement===el),true);await page.keyboard.press('Enter');await page.locator('#overview').waitFor();
   assert.deepEqual(errors,[]);latencies.sort((a,b)=>a-b);console.log('PASS',viewport.width+'x'+viewport.height,'light/dark, all seven views, 26 rules, filtering, pagination and keyboard; fixture Playwright round-trip navigation P95 ms',latencies[Math.ceil(latencies.length*.95)-1].toFixed(1));
   await page.close();
  }
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1)});
