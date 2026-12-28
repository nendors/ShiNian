'use strict';
// Actual portable/DMG package acceptance; disposable GitHub POSIX runners only.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{spawn,spawnSync}=require('node:child_process'),{createHash}=require('node:crypto'),{createReadStream}=require('node:fs'),{setTimeout:delay}=require('node:timers/promises');
const version=require('../../package.json').version,platform=process.platform,arch=process.arch,report={version,platform,arch,sha:process.env.GITHUB_SHA,steps:[]};
let root,child,cdp,mount,exe,env,runtimeEvidence;
const runtimeNotices=require("../../scripts/runtime-notices.cjs");
const exists=async file=>fs.access(file).then(()=>true,()=>false);
async function sha(file){const hash=createHash('sha256');for await(const bytes of createReadStream(file))hash.update(bytes);return hash.digest('hex');}
function cmd(file,args,cwd=root){const result=spawnSync(file,args,{cwd,encoding:'utf8',timeout:180000,maxBuffer:16*1024*1024});if(result.error)throw result.error;if(result.status!==0)throw Error(path.basename(file)+' failed: '+String(result.stderr||result.stdout).slice(-1000));return result.stdout;}
function mark(name,details={}){report.steps.push({name,...details});console.log('PASS',name,JSON.stringify(details));}
async function wait(fn,label,seconds=60){let latest;for(let i=0;i<seconds*5;i++){try{const value=await fn();if(value)return value;}catch(e){latest=e;}await delay(200);}throw Error(label+' failed: '+(latest?.message||'timeout'));}
async function openMaintenance(c){
 await c.eval("document.querySelector('[data-tab=settings]').click()");
 await wait(()=>c.eval("document.querySelector('[data-tab=settings]').getAttribute('aria-current')==='page'"),'ordinary settings navigation');
 assert.equal(await c.eval("Array.from(document.querySelectorAll('#settings h3')).some(x=>x.textContent==='未完成下载检查')"),false,'advanced maintenance must not appear in ordinary settings');
 await c.eval("Array.from(document.querySelectorAll('#settings button')).find(b=>b.textContent==='打开高级设置（开发者模式）').click()");
 await wait(()=>c.eval("document.querySelector('[data-tab=developer]')?.getAttribute('aria-current')==='page' && !!document.querySelector('#developer')"),'developer tools navigation');
 await c.eval("Array.from(document.querySelectorAll('#developer summary')).find(s=>s.textContent.startsWith('高级文件维护')).click()");
 await wait(()=>c.eval("Array.from(document.querySelectorAll('#developer h3')).some(x=>x.textContent==='未完成下载检查'&&x.getClientRects().length>0)"),'expanded developer maintenance');
}
async function closeMaintenance(c){
 await c.eval("Array.from(document.querySelectorAll('#developer button')).find(b=>b.textContent==='退出开发者模式').click()");
 await wait(()=>c.eval("!document.querySelector('#developer') && document.querySelector('[data-tab=settings]').getAttribute('aria-current')==='page'"),'exit developer tools');
}
class CDP{
 constructor(ws){this.ws=ws;this.next=0;this.pending=new Map();ws.addEventListener('message',e=>{const data=JSON.parse(e.data),p=this.pending.get(data.id);if(!p)return;this.pending.delete(data.id);clearTimeout(p.timer);data.error?p.reject(Error(data.error.message)):p.resolve(data.result);});}
 async eval(expression){const id=++this.next,result=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{this.pending.delete(id);reject(Error('CDP timeout'));},90000);this.pending.set(id,{timer,resolve,reject});this.ws.send(JSON.stringify({id,method:'Runtime.evaluate',params:{expression,awaitPromise:true,returnByValue:true}}));});if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);return result.result?.value;}
 close(){for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(Error('CDP closed'));}this.pending.clear();this.ws.close();}
}
async function stop(){
 if(cdp){cdp.close();cdp=null;}
 if(child){const pid=child.pid;if(pid){try{process.kill(-pid,'SIGTERM');}catch{};await delay(1200);try{process.kill(-pid,'SIGKILL');}catch{}}child=null;}
}
async function configureLinuxSandbox(directory){
 const sandbox=path.join(directory,'chrome-sandbox'),st=await fs.lstat(sandbox);assert.ok(st.isFile()&&!st.isSymbolicLink(),'packaged SUID helper must be actual file');
 // Only on the verified disposable CI runner. Test with Chromium sandbox
 // intact; do not bypass it with --no-sandbox.
 cmd('sudo',['chown','root:root',sandbox]);cmd('sudo',['chmod','4755',sandbox]);const actual=await fs.stat(sandbox);assert.equal(actual.uid,0);assert.equal(actual.mode&0o4777,0o4755);
}
async function install(artifact){
 if(platform==='darwin'&&artifact.endsWith('.zip')){
  const target=path.join(root,'mac-zip');await fs.mkdir(target,{recursive:true});cmd('ditto',['-x','-k',artifact,target]);exe=path.join(target,'ShiNian.app','Contents','MacOS','ShiNian');assert.ok(await exists(exe));
 }else if(platform==='darwin'){
  mount=path.join(root,'mounted');await fs.mkdir(mount,{recursive:true});cmd('hdiutil',['attach','-readonly','-nobrowse','-mountpoint',mount,artifact]);
  try{const source=path.join(mount,'ShiNian.app'),target=path.join(root,'ShiNian.app');assert.ok(await exists(source));await fs.rm(target,{recursive:true,force:true});cmd('ditto',[source,target]);exe=path.join(target,'Contents','MacOS','ShiNian');assert.ok(await exists(exe));}
  finally{cmd('hdiutil',['detach',mount]);mount=null;}
 }else if(artifact.endsWith('.tar.gz')){
  const target=path.join(root,'linux-tar');await fs.mkdir(target,{recursive:true});cmd('tar',['-xzf',artifact,'-C',target]);const candidates=[path.join(target,'shinian')];for(const e of await fs.readdir(target,{withFileTypes:true}))if(e.isDirectory())candidates.push(path.join(target,e.name,'shinian'));const found=[];for(const f of candidates)if(await exists(f))found.push(f);assert.equal(found.length,1,'portable tar must contain unique executable');exe=found[0];await configureLinuxSandbox(path.dirname(exe));
 }else{
  const image=path.join(root,'ShiNian.AppImage'),extracted=path.join(root,'appimage-extracted');await fs.copyFile(artifact,image);await fs.chmod(image,0o700);assert.equal(await sha(image),await sha(artifact));
  await fs.mkdir(extracted,{recursive:true});cmd(image,['--appimage-extract'],extracted);const appRoot=path.join(extracted,'squashfs-root');exe=path.join(appRoot,'AppRun');assert.ok(await exists(exe));await configureLinuxSandbox(appRoot);

 }
 const packaged=platform==='darwin'?path.join(path.dirname(exe),'..','Resources','THIRD_PARTY_LICENSES.txt'):path.join(path.dirname(exe),'resources','THIRD_PARTY_LICENSES.txt');
 const generated=path.resolve(__dirname,'../../artifacts/THIRD_PARTY_LICENSES.txt');assert.ok(await exists(packaged),'actual package must contain third-party notices');
 assert.equal(await sha(packaged),await sha(generated),'installed notices must match build evidence');mark('actual packaged third-party notice verified',{sha256:await sha(packaged)});
 const resources=path.dirname(packaged),noticeDir=platform==='darwin'?resources:path.dirname(exe);
 const appSource=path.join(resources,'app');for(const doc of ['README.md','LICENSE.md','THIRD_PARTY_NOTICES.md','licenses/ShiNian-1.x-ISC.txt']){const installedDoc=path.join(appSource,doc),expectedDoc=path.resolve(__dirname,'../../',doc);assert.ok(await exists(installedDoc),'installed user manual or license missing: '+doc);assert.equal(await sha(installedDoc),await sha(expectedDoc),'installed document differs from source: '+doc);}mark('actual packaged manual and license files match exact source',{files:4});
 runtimeEvidence=runtimeNotices.verifyInstalled(noticeDir,resources,path.resolve(__dirname,'../../artifacts/ELECTRON_RUNTIME_NOTICES.json'));mark('actual Electron and Chromium notices exact',{files:runtimeEvidence.files});
}
async function launch(){
 const server=require('node:net').createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;await new Promise(resolve=>server.close(resolve));
 child=spawn(exe,['--remote-debugging-port='+port,'--remote-debugging-address=127.0.0.1'],{cwd:root,env,detached:true,stdio:['ignore','ignore','pipe']});
 let errorText='';child.stderr.on('data',d=>{errorText=(errorText+d).slice(-2000);});child.on('error',e=>console.error('package launch',e.message));
 try{const page=await wait(async()=>{if(child.exitCode!==null)throw Error('app exited '+child.exitCode+' '+errorText);const response=await fetch('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(1000)});return (await response.json()).find(t=>t.type==='page'&&t.url?.includes('renderer-dist/index.html')&&t.webSocketDebuggerUrl);},'actual package renderer');
  const ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('CDP open timeout')),15000);ws.addEventListener('open',()=>{clearTimeout(timer);resolve();},{once:true});ws.addEventListener('error',()=>{clearTimeout(timer);reject(Error('CDP socket failed'));},{once:true});});cdp=new CDP(ws);await wait(()=>cdp.eval('Boolean(window.api&&document.getElementById("drop"))'),'actual preload');runtimeNotices.verifyVersions(await cdp.eval('api.runtimeVersions()'),runtimeEvidence);mark('actual packaged runtime versions match source pins',{electron:runtimeEvidence.electron,node:runtimeEvidence.node,chrome:runtimeEvidence.chrome});return cdp;
 }catch(error){throw Error(error.message+' · '+errorText.slice(-800));}
}
(async()=>{
 assert.equal(process.env.GITHUB_ACTIONS,'true');assert.equal(process.env.HAZEL_PLATFORM_ACCEPTANCE,'1');assert.ok(['darwin','linux'].includes(platform));assert.ok(process.env.RUNNER_TEMP);
 const artifact=path.resolve(process.argv[2]),secondary=path.resolve(process.argv[3]);assert.ok(await exists(artifact)&&await exists(secondary));report.artifact=path.basename(artifact);report.sha256=await sha(artifact);report.secondary={artifact:path.basename(secondary),sha256:await sha(secondary)};
 root=await fs.mkdtemp(path.join(process.env.RUNNER_TEMP,'shinian-native-package-'));root=await fs.realpath(root);
 env={...process.env};delete env.ELECTRON_RUN_AS_NODE;delete env.SHI_NIAN_SMOKE_DIR;delete env.SHI_NIAN_TEST_APP;env.XDG_CONFIG_HOME=path.join(root,'config');env.XDG_CACHE_HOME=path.join(root,'cache');if(platform==='linux')env.XDG_DATA_HOME=path.join(root,'data');delete env.APPIMAGE_EXTRACT_AND_RUN;env.TMPDIR=root;
 // macOS uses the runner's actual Application Support directory; refuse
 // to seed any previously existing profile. Linux uses private XDG config.
 const profile=platform==='darwin'?path.join(os.homedir(),'Library','Application Support','hazelforhinto'):path.join(env.XDG_CONFIG_HOME,'hazelforhinto');
 assert.equal(await exists(profile),false,'package test requires a fresh disposable profile');
 await install(artifact);let c=await launch(),state=await c.eval('api.state()');assert.equal(state.savedAppVersion,version);assert.equal(state.history.length,0);
 const source=path.join(root,'source'),destination=path.join(root,'archive');await fs.mkdir(source);const fixture=path.join(source,'sample.txt');await fs.writeFile(fixture,'native installed package fixture');
 const rule={id:'native-package-test',name:'原生包实际验收',sources:[source],destination,enabled:true,kind:'file',action:'copy',grouping:'year',conflictPolicy:'rename'};
 await c.eval('api.save({rules:['+JSON.stringify(rule)+'],paused:true,datePolicy:{enabled:false}})');const result=(await c.eval("api.scan(false,'native-package-test')")).find(r=>r.source===fixture);
 assert.ok(result?.target&&result.undoFingerprint&&!result.error&&!result.skipped);assert.equal(await fs.readFile(result.target,'utf8'),'native installed package fixture');assert.equal(await fs.readFile(fixture,'utf8'),'native installed package fixture');
 const saved=await c.eval('api.state()');assert.equal(saved.history.length,1);assert.equal((await c.eval('api.historyArchiveStatus()')).committed.count,1);mark('actual native package launch, preload, safe file copy and independent history',{history:1});
 assert.equal(saved.startupPlatform,platform);assert.equal(saved.startupAvailable,true);
 // Verify actual installed preload and rendered settings entry, plus
 // denial without an authorized candidate; never open a real user picker.
 await openMaintenance(c);
 assert.equal(await c.eval(`Boolean(typeof api.temporaryReviewScan==='function'&&typeof api.temporaryArchivePrepare==='function'&&typeof api.temporaryArchiveConfirm==='function'&&Array.from(document.querySelectorAll('#developer h3')).some(x=>x.textContent==='未完成下载检查'&&x.getClientRects().length>0))`),true);
 assert.equal(await c.eval('api.temporaryArchivePrepare("invalid","invalid",false).then(()=>false,()=>true)'),true);
 assert.equal(await c.eval('api.temporaryArchiveConfirm("invalid",true).then(()=>false,()=>true)'),true);
 assert.deepEqual((await c.eval('api.state()')).history.map(h=>h.id),saved.history.map(h=>h.id));
 await closeMaintenance(c);
 mark('actual package unfinished download review and authorization denial without history mutation');
 assert.equal(await c.eval(`typeof api.sftpRecoveryRetry==='function'&&typeof api.sftpRecoveryRetryInspect==='function'`),true);
 assert.equal(await c.eval('api.sftpRecoveryRetry("invalid",1,false).then(()=>false,()=>true)'),true);
 assert.equal(await c.eval('api.sftpRecoveryRetryInspect("invalid",1,true).then(()=>false,()=>true)'),true);
 assert.deepEqual((await c.eval('api.state()')).history.map(h=>h.id),saved.history.map(h=>h.id));
 mark('actual installed SFTP single-retry authorization and unknown-intent refusal');
 const statusPage=await c.eval('api.nameReviewStatusPage(['+JSON.stringify(result.id)+'])');assert.equal(statusPage.readOnly,true);assert.equal(statusPage.rows.length,1);assert.notEqual(statusPage.rows[0].status,'unknown');
 assert.equal(await c.eval("api.nameReviewStatusPage(['forged-candidate']).then(()=>false,()=>true)"),true);
 assert.equal(await c.eval('api.incrementalSyncPreview(false).then(()=>false,()=>true)'),true);assert.equal(await c.eval('api.autoSyncAdd(15,true).then(()=>false,()=>true)'),true);
 assert.deepEqual((await c.eval('api.state()')).history.map(h=>h.id),saved.history.map(h=>h.id));
 mark('actual native package metadata status and unselected sync root authorization denial');
 // Verify the actual memoized views keep independent selection state and
 // reflect the same authoritative history after navigation.
 const todayCell=await c.eval("Array.from(document.querySelectorAll('#activityCalendar rect[data-day]')).at(-1)?.getAttribute('data-day')");assert.ok(todayCell);
 await c.eval("Array.from(document.querySelectorAll('#activityCalendar rect[data-day]')).find(x=>x.getAttribute('data-day')==="+JSON.stringify(todayCell)+").dispatchEvent(new MouseEvent('click',{bubbles:true}))");
 await wait(()=>c.eval("document.querySelector('[data-tab=history]').getAttribute('aria-current')==='page'"),'history heatmap navigation');
 assert.equal(await c.eval("document.querySelector('[data-tab=history]').getAttribute('aria-current')"),'page');
 await c.eval("document.querySelector('[data-tab=overview]').click()");
 await wait(()=>c.eval("document.querySelector('[data-tab=overview]').getAttribute('aria-current')==='page'"),'overview return');
 assert.equal(await c.eval("document.querySelector('#activityCalendar rect[aria-pressed=true]')?.getAttribute('data-day')"),todayCell);
 await c.eval("document.getElementById('clearActivityDay').click()");
 await wait(()=>c.eval("!document.querySelector('#activityCalendar rect[aria-pressed=true]')"),'heatmap clear');
 assert.equal(await c.eval("Number(document.getElementById('count').textContent)"),1);
 mark('actual installed memoized heatmap selection and current history remain consistent');


 let macBaseline=null;
 if(platform==='linux'){
  assert.equal(await c.eval('typeof api.reviewRecycleVolume'), 'function');assert.equal(await c.eval("api.reviewRecycleVolume({days:0,limitGB:1}).then(()=>false,()=>true)"),true);
  await openMaintenance(c);
  assert.equal(await c.eval("Array.from(document.querySelectorAll('#developer button')).some(b=>b.textContent==='Linux：选择本机卷回收站'&&b.getClientRects().length>0)"),true);
  await closeMaintenance(c);
  mark('actual installed Linux local volume picker entry and invalid options refusal');
  // Isolated genuine desktop trash directory: test the installed package's
  // preload/IPC route, not the runner's personal trash or a mocked response.
  const files=path.join(env.XDG_DATA_HOME,'Trash','files'),info=path.join(env.XDG_DATA_HOME,'Trash','info');
  await fs.mkdir(files,{recursive:true});await fs.mkdir(info,{recursive:true});
  const payload=path.join(files,'id-1'),evidence=path.join(info,'id-1.trashinfo');
  await fs.writeFile(payload,'local package fixture');await fs.writeFile(evidence,'[Trash Info]\nPath=/old/final.txt\nDeletionDate=2001-01-01T10:00:00\n');
  const review=await c.eval('api.reviewRecycle({days:30,limitGB:1})');
  assert.equal(review.supported,true);assert.equal(review.complete,true);assert.equal(review.totalCount,1);
  assert.equal(review.totalBytes,Buffer.byteLength('local package fixture'));assert.equal(review.candidates.length,1);assert.equal(review.candidates[0].name,'final.txt');
  assert.equal(review.canOpen,false);assert.equal(await fs.readFile(payload,'utf8'),'local package fixture');
  assert.match(await fs.readFile(evidence,'utf8'),/DeletionDate=2001-01-01/);mark('actual Linux package reads isolated home-trash metadata without mutation',{count:review.totalCount});
  const folder=path.join(files,'cached-folder'),folderInfo=path.join(info,'cached-folder.trashinfo'),sizeCache=path.join(env.XDG_DATA_HOME,'Trash','directorysizes');await fs.mkdir(folder);await fs.writeFile(path.join(folder,'keep'),'untouched private fixture');await fs.writeFile(folderInfo,'[Trash Info]\nPath=/old/Folder\nDeletionDate=2001-01-01T10:00:00\n');const stamp=String((await fs.stat(folderInfo,{bigint:true})).mtimeNs/1000000000n),cacheText='8192 '+stamp+' cached-folder\n';await fs.writeFile(sizeCache,cacheText);const cached=await c.eval('api.reviewRecycle({days:30,limitGB:1})');assert.equal(cached.complete,true);assert.equal(cached.totalCount,2);assert.equal(cached.totalBytes,null);assert.equal(cached.cachedDirectoryBytes,8192);assert.equal(cached.cachedOldDirectoryBytes,8192);assert.equal(cached.cachedDirectoryCount,1);assert.equal(cached.candidates.find(x=>x.name==='Folder').directoryCachedBytes,8192);assert.equal(cached.candidates.find(x=>x.name==='Folder').bytes,null);assert.equal(await fs.readFile(sizeCache,'utf8'),cacheText);assert.equal(await fs.readFile(path.join(folder,'keep'),'utf8'),'untouched private fixture');mark('actual packaged Linux directory cache is separate from verified bytes and unchanged');
  const registration=path.join(env.XDG_CONFIG_HOME,'autostart','com.hinto.shinian.desktop');assert.equal(await exists(registration),false);
  await c.eval('api.preferences({startup:true})');assert.equal((await c.eval('api.state()')).startup,true);assert.match(await fs.readFile(registration,'utf8'),/X-ShiNian-Managed=true/);
  await c.eval('api.preferences({startup:false})');assert.equal((await c.eval('api.state()')).startup,false);assert.equal(await exists(registration),false);mark('actual Linux private XDG registration and removal verified');
 }else {
  mark('actual macOS main-app login status inspected without changing runner login settings',{status:saved.startupStatus});
  const trash=await c.eval('api.reviewRecycle({days:30,limitGB:1})');
  if(trash.supported){assert.equal(trash.dateEvidence,'unavailable');assert.equal(trash.unknownCount,trash.scanned);assert.equal(trash.candidates.length,0);assert.ok(trash.totalBytes===null||Number.isSafeInteger(trash.totalBytes));}else assert.ok(trash.reason);
  mark('actual installed macOS home Trash metadata or safe refusal',{supported:trash.supported,complete:trash.complete??null});
  // Actual installed application path through preload/IPC; the runner is
  // disposable. Only app identifiers, never any user's documents or deletion.
  const macDb=path.join(profile,'.shinian-mac-app-sweep.sqlite'),review=await c.eval('api.appSweepReview()');
  assert.equal(review.supported,true);assert.ok(Number.isInteger(review.currentCount));assert.equal(review.knownCount,0);assert.equal(review.candidates.length,0);assert.equal(await exists(macDb),false);
  if(review.complete){const captured=await c.eval('api.appSweepCapture()');assert.ok(captured.supported&&captured.knownCount>=captured.currentCount);macBaseline=captured.knownCount;assert.ok(await exists(macDb));}
  mark('actual installed macOS app inventory read-only review',{complete:review.complete,baseline:macBaseline,diagnostics:review.diagnostics??null});
 }


 await stop();await install(secondary);c=await launch();state=await c.eval('api.state()');assert.deepEqual(state.history.map(h=>h.id),saved.history.map(h=>h.id));assert.equal((await c.eval('api.historyArchiveStatus()')).committed.count,1);
 const restartedStatus=await c.eval('api.nameReviewStatusPage(['+JSON.stringify(result.id)+'])');assert.equal(restartedStatus.readOnly,true);assert.equal(restartedStatus.rows[0].status,statusPage.rows[0].status);assert.equal(restartedStatus.rows[0].id,result.id);assert.equal(await fs.readFile(result.target,'utf8'),'native installed package fixture');
 mark('actual native package restart retains read-only file status and contents');
 if(platform==='linux'){const repeat=await c.eval('api.reviewRecycle({days:30,limitGB:1})');assert.equal(repeat.complete,true);assert.equal(repeat.totalCount,2);assert.equal(repeat.cachedDirectoryBytes,8192);assert.ok(repeat.candidates.some(x=>x.name==='final.txt'));assert.equal(await fs.readFile(path.join(env.XDG_DATA_HOME,'Trash','files','id-1'),'utf8'),'local package fixture');mark('actual Linux secondary package preserves isolated trash metadata');}
 else{const review=await c.eval('api.appSweepReview()');assert.equal(review.supported,true);assert.equal(review.knownCount,macBaseline??0);mark('actual macOS secondary package preserves local app baseline',{baseline:macBaseline});}
 const undo=await c.eval('api.undo('+JSON.stringify(result.id)+')');assert.ok(undo.undoneAt);assert.equal(await exists(fixture),true);assert.equal(await exists(result.target),false);mark('actual package replacement, restart and persisted undo worked');
 // Exercise the installed local learning loop using a new isolated document,
 // then reopen the actual application to validate persisted feedback.
 const nameSource=path.join(root,'name-source'),nameDest=path.join(root,'name-archive'),nameBody='标题：项目采购归档通知\n日期：2026年12月25日\n资格审核 组织会议';
 await fs.mkdir(nameSource);const nameless=path.join(nameSource,'unknown.txt');await fs.writeFile(nameless,nameBody);
 const nameRule={...rule,id:'name-package-test',name:'本地学习实际验收',sources:[nameSource],destination:nameDest};
 await c.eval('api.save({rules:['+JSON.stringify(nameRule)+'],paused:true})');
 await c.eval('api.preferences({nameReviewEnabled:true,nameLearning:true})');
 assert.equal((await c.eval('api.nameLearningStatus()')).examples,0);
 const named=(await c.eval("api.scan(false,'name-package-test')")).find(r=>r.source===nameless);assert.ok(named?.target&&!named.error&&!named.skipped);
 const preview=await c.eval('api.nameReviewPrepare('+JSON.stringify(named.id)+')');assert.equal(preview.offline,true);assert.equal(preview.modelWarning,'');assert.ok(preview.options.some(x=>x.name==='项目采购归档通知.txt'));
 const learned=await c.eval('api.nameReviewConfirm('+JSON.stringify(preview.token)+',"项目采购归档通知.txt",true)');assert.equal(learned.learned,true);assert.equal(await fs.readFile(learned.updated.target,'utf8'),nameBody);assert.equal(await fs.readFile(nameless,'utf8'),nameBody);
 assert.equal((await c.eval('api.nameLearningStatus()')).examples,1);
 await stop();c=await launch();assert.equal((await c.eval('api.nameLearningStatus()')).examples,1);assert.equal(await fs.readFile(learned.updated.target,'utf8'),nameBody);
 mark('actual installed offline naming feedback survives app restart',{samples:1});report.success=true;
})().catch(e=>{report.success=false;report.error=e.stack||String(e);console.error('NATIVE PACKAGE FAIL',report.error);process.exitCode=1;}).finally(async()=>{await stop();if(mount){try{cmd('hdiutil',['detach',mount]);}catch{}}if(root)await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:200}).catch(()=>{});await fs.writeFile(process.env.HAZEL_NATIVE_REPORT||'native-package-report.json',JSON.stringify(report,null,2));console.log('NATIVE PACKAGE RESULT',report.success?'PASS':'FAIL');});
