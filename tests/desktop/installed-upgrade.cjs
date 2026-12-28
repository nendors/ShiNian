'use strict';
// Run ONLY on a disposable Windows runner. Real NSIS installation and the
// installed executable are tested; no production user profile is touched.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),{spawn,spawnSync}=require('node:child_process');
const {createHash}=require('node:crypto'),{createReadStream}=require('node:fs'),{DatabaseSync}=require('node:sqlite');
const {setTimeout:delay}=require('node:timers/promises');
const [oldInstaller,newInstaller]=process.argv.slice(2).map(p=>path.resolve(p));
const version=require('../../package.json').version,baseline=process.env.HAZEL_UPGRADE_BASELINE_VERSION||'1.4.0';
const baselineHashes={'1.4.0':'68326126823ca39171b61b44723498065befbd4522864d186157f9e2d19f2663','2.0.0':'749719849615d25ff9aa9cf7d1bef54c226dddaed467fb2ef1f3bc12ffe78084'};
const report={version,baseline,sha:process.env.GITHUB_SHA||'local',steps:[]};
let root,installed,appProcess=null,connection=null,runtimeEvidence=null;
const runtimeNotices=require("../../scripts/runtime-notices.cjs");
const exists=async p=>fs.access(p).then(()=>true,()=>false);
async function sha(file){const hash=createHash('sha256');for await(const chunk of createReadStream(file))hash.update(chunk);return hash.digest('hex');}
function command(exe,args,timeout=180000,env=process.env){
 const r=spawnSync(exe,args,{encoding:'utf8',windowsHide:true,timeout,env});
 if(r.error)throw r.error;
 if(r.status!==0)throw Error(path.basename(exe)+' failed with '+r.status+' · '+String(r.stderr||r.stdout||'').slice(-1000));
 return r.stdout;
}
async function waitFor(fn,label,seconds=60){let failure;for(let n=0;n<seconds*5;n++){try{const value=await fn();if(value)return value;}catch(e){failure=e;}await delay(200);}throw Error(label+' failed: '+(failure?.message||'timeout'));}
function mark(name,details={}){report.steps.push({name,time:new Date().toISOString(),...details});console.log('PASS',name,JSON.stringify(details));}
async function terminateInstalled(){
 if(connection){connection.close();connection=null;}
 // Exact private installation path, never kill other processes by name alone.
 if(installed){
  const exe=path.join(installed,'ShiNian.exe');
  const script="$ErrorActionPreference='Stop'; Get-CimInstance Win32_Process -Filter \"name='ShiNian.exe'\" | Where-Object {$_.ExecutablePath -eq $env:HAZEL_SYNTHETIC_INSTALLED_EXE} | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }";
  command('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],30000,{...process.env,HAZEL_SYNTHETIC_INSTALLED_EXE:exe});
 }
 if(appProcess&&!appProcess.killed&&appProcess.exitCode===null){try{command('taskkill.exe',['/PID',String(appProcess.pid),'/T','/F'],30000);}catch{}}
 appProcess=null;await delay(700);
}
async function install(file){
 assert.ok(await exists(file));
 // NSIS requires /D as final argument. Use a fresh no-space path under RUNNER_TEMP.
 command(file,['/S','/D='+installed],240000);
 await waitFor(()=>exists(path.join(installed,'ShiNian.exe')),'installed executable',45);
 await terminateInstalled();
 if(file===newInstaller){const packaged=path.join(installed,'resources','THIRD_PARTY_LICENSES.txt'),generated=process.env.HAZEL_NOTICE_EVIDENCE?path.resolve(process.env.HAZEL_NOTICE_EVIDENCE):path.resolve(__dirname,'../../artifacts/THIRD_PARTY_LICENSES.txt');assert.ok(await exists(packaged),'candidate installed third-party notices missing');assert.equal(await sha(packaged),await sha(generated),'installed notices do not match build');mark('actual Windows installed third-party notice verified',{sha256:await sha(packaged)});
  for(const doc of ['README.md','LICENSE.md','THIRD_PARTY_NOTICES.md','licenses/ShiNian-1.x-ISC.txt']){const installedDoc=path.join(installed,'resources','app',doc),expectedDoc=path.resolve(__dirname,'../../',doc);assert.ok(await exists(installedDoc),'installed user manual or license missing: '+doc);assert.equal(await sha(installedDoc),await sha(expectedDoc),'installed document differs from source: '+doc);}mark('actual installed manual and license files match exact source',{files:4});
  runtimeEvidence=runtimeNotices.verifyInstalled(installed,path.join(installed,'resources'),process.env.HAZEL_RUNTIME_EVIDENCE?path.resolve(process.env.HAZEL_RUNTIME_EVIDENCE):path.resolve(__dirname,'../../artifacts/ELECTRON_RUNTIME_NOTICES.json'));mark('actual Electron and Chromium notices exact',{files:runtimeEvidence.files});}
}
class CDP{
 constructor(socket){this.socket=socket;this.next=0;this.pending=new Map();socket.addEventListener('message',event=>{const data=JSON.parse(event.data);if(!data.id)return;const request=this.pending.get(data.id);if(!request)return;this.pending.delete(data.id);clearTimeout(request.timer);data.error?request.reject(Error(data.error.message)):request.resolve(data.result);});}
 static async connect(url){const socket=new WebSocket(url);await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('CDP open timeout')),15000);socket.addEventListener('open',()=>{clearTimeout(timer);resolve();},{once:true});socket.addEventListener('error',()=>{clearTimeout(timer);reject(Error('CDP websocket error'));},{once:true});});return new CDP(socket);}
 call(method,params={}){return new Promise((resolve,reject)=>{const id=++this.next,timer=setTimeout(()=>{this.pending.delete(id);reject(Error('CDP timeout '+method));},120000);this.pending.set(id,{resolve,reject,timer});this.socket.send(JSON.stringify({id,method,params}));});}
 async eval(expression){const r=await this.call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result?.value;}
 close(){for(const r of this.pending.values()){clearTimeout(r.timer);r.reject(Error('CDP closed'));}this.pending.clear();this.socket.close();}
}
async function launch(){
 const net=require('node:net'),server=net.createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const port=server.address().port;await new Promise(resolve=>server.close(resolve));
 const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;delete env.SHI_NIAN_SMOKE_DIR;delete env.SHI_NIAN_TEST_APP;
 appProcess=spawn(path.join(installed,'ShiNian.exe'),['--remote-debugging-port='+port,'--remote-debugging-address=127.0.0.1'],{cwd:installed,env,windowsHide:false,stdio:'ignore'});
 appProcess.on('error',error=>console.error('installed launch',error.message));
 const target=await waitFor(async()=>{const r=await fetch('http://127.0.0.1:'+port+'/json/list',{signal:AbortSignal.timeout(1000)});const list=await r.json();return list.find(t=>t.type==='page'&&t.url?.includes('renderer-dist/index.html')&&t.webSocketDebuggerUrl);},'installed renderer debugging',60);
 connection=await CDP.connect(target.webSocketDebuggerUrl);
 await waitFor(()=>connection.eval('Boolean(window.api&&document.getElementById("drop"))'),'installed renderer preload',45);
 if(runtimeEvidence){runtimeNotices.verifyVersions(await connection.eval('api.runtimeVersions()'),runtimeEvidence);mark('actual installed runtime versions match source pins',{electron:runtimeEvidence.electron,node:runtimeEvidence.node,chrome:runtimeEvidence.chrome});}
 return connection;
}
async function settings(file){return JSON.parse(await fs.readFile(file,'utf8'));}
function verifyRecords(before,after,ruleId){
 const existing=new Map(after.history.map(h=>[h.id,h]));
 for(const h of before.history.filter(h=>h.ruleId===ruleId)){
  const got=existing.get(h.id);assert.ok(got,'legacy history id missing');
  for(const key of ['id','source','target','action','undoFingerprint','time'])assert.equal(got[key],h[key],'legacy record '+key+' changed');
 }
 const a=before.rules.find(r=>r.id===ruleId),b=after.rules.find(r=>r.id===ruleId);assert.ok(a&&b,'legacy rule lost');
 for(const key of ['id','name','sources','destination','action','grouping','conflictPolicy'])assert.deepEqual(b[key],a[key],'legacy rule '+key+' changed');
}
function verifyIndex(indexFile){
 assert.ok(require('node:fs').existsSync(indexFile),'duplicate-index SQLite missing');
 const db=new DatabaseSync(indexFile,{readOnly:true});
 try{assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');return Number(db.prepare('SELECT count(*) AS n FROM files').get().n);}finally{db.close();}
}
function verifyHistoryArchive(file,expected,expectedId){
 assert.ok(require('node:fs').existsSync(file),'independent history database missing');
 const db=new DatabaseSync(file,{readOnly:true});
 try{assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');const generation=db.prepare("SELECT id,digest,manifest,count FROM generations WHERE phase='committed' ORDER BY id DESC LIMIT 1").get();assert.ok(generation);const archiveId=db.prepare('SELECT id FROM archive_identity WHERE singleton=1').get().id;assert.equal(archiveId,expectedId,'settings and independent archive identity mismatch');assert.match(archiveId,/^[a-f0-9-]{36}$/);
  function ordered(row,depth=0){assert.ok(row&&depth<=16);const value=JSON.parse(row.manifest);if(Array.isArray(value)){assert.equal(value.length,row.count);return value;}assert.equal(value.v,1);assert.ok(value.base<row.id);const prior=ordered(db.prepare('SELECT id,manifest,count FROM generations WHERE id=?').get(value.base),depth+1);assert.ok(value.prefix>=0&&value.suffix>=0&&value.prefix+value.suffix<=prior.length);const hashes=prior.slice(0,value.prefix).concat(value.insert,value.suffix?prior.slice(-value.suffix):[]);assert.equal(hashes.length,row.count);return hashes;}
  const hashes=ordered(generation),find=db.prepare('SELECT json FROM history_rows WHERE hash=?'),records=[];
  for(const h of hashes){const row=find.get(h);assert.ok(row);assert.equal(createHash('sha256').update(row.json).digest('hex'),h);records.push(row.json);}
  const text='['+records.join(',')+']';assert.equal(createHash('sha256').update(text).digest('hex'),generation.digest);const history=JSON.parse(text);assert.equal(history.length,generation.count);assert.deepEqual(history.map(h=>h.id),expected.map(h=>h.id));
  for(const prior of expected){const actual=history.find(h=>h.id===prior.id);for(const key of ['source','target','undoFingerprint','undoneAt'])assert.equal(actual[key],prior[key]);}
  return {count:generation.count,generation:generation.id,digest:generation.digest,archiveId};
 }finally{db.close();}
}
(async()=>{
 assert.equal(process.platform,'win32');assert.equal(process.env.GITHUB_ACTIONS,'true');assert.equal(process.env.HAZEL_INSTALL_ACCEPTANCE,'1');
 assert.ok(oldInstaller&&newInstaller&&process.env.RUNNER_TEMP&&process.env.APPDATA);
 root=await fs.mkdtemp(path.join(process.env.RUNNER_TEMP,'shinian-installed-'));installed=path.join(root,'install');assert.ok(!/\s/.test(installed),'runner test path must have no spaces');
 const userData=path.join(process.env.APPDATA,'hazelforhinto'),settingsFile=path.join(userData,'settings.json'),indexFile=path.join(userData,'duplicate-index.sqlite'),historyArchiveFile=settingsFile+'.history.sqlite';
 // Refuse to seed an existing profile even on a CI runner.
 assert.equal(await exists(userData),false,'disposable runner must not contain an existing app profile');
 report.oldInstallerSha256=await sha(oldInstaller);report.newInstallerSha256=await sha(newInstaller);
 assert.ok(Object.hasOwn(baselineHashes,baseline),'only known official upgrade baselines are permitted');
 assert.equal(report.oldInstallerSha256,baselineHashes[baseline],'official '+baseline+' release checksum');
 const sourceDir=path.join(root,'source'),archive=path.join(root,'archive');await fs.mkdir(sourceDir);
 const files=['legacy-a.txt','legacy-b.txt'];for(const name of files)await fs.writeFile(path.join(sourceDir,name),'synthetic 1.4 history '+name);
 const ruleId='installed-upgrade-fixture',rule={id:ruleId,name:'实际升级测试',enabled:true,kind:'file',sources:[sourceDir],destination:archive,grouping:'year',action:'move',conflictPolicy:'rename'};
 await install(oldInstaller);let c=await launch();
 await c.eval(`(async()=>api.save({...await api.state(),paused:true,rules:[${JSON.stringify(rule)}],datePolicy:{enabled:false}}))()`);
 const legacyRun=await c.eval(`api.scan(false,${JSON.stringify(ruleId)})`);
 assert.equal(legacyRun.filter(x=>x.target&&x.undoFingerprint&&!x.error&&!x.skipped).length,2,'actual '+baseline+' file operations failed');
 const legacyState=await c.eval('api.state()');assert.equal(legacyState.history.filter(x=>x.ruleId===ruleId&&x.undoFingerprint).length,2);
 await terminateInstalled();
 const oldBytes=await fs.readFile(settingsFile),before=JSON.parse(oldBytes);assert.equal(before.history.filter(h=>h.ruleId===ruleId).length,2);
 const oldIndexCount=verifyIndex(indexFile);assert.ok(oldIndexCount>0,'legacy actual index empty');mark('official '+baseline+' real install and generated history',{history:before.history.length,indexCount:oldIndexCount,settingsSha256:await sha(settingsFile)});
 await install(newInstaller);c=await launch();const after=await c.eval('api.state()');assert.equal(after.savedAppVersion,version);verifyRecords(before,after,ruleId);
 const upgraded=await settings(settingsFile);assert.ok(upgraded.upgradeBackup,'missing pre-upgrade backup');const backupBytes=await fs.readFile(path.join(userData,upgraded.upgradeBackup));assert.ok(backupBytes.equals(oldBytes),'pre-upgrade bytes are not identical');
 const newIndexCount=verifyIndex(indexFile);assert.ok(newIndexCount>0,'upgraded index empty');const firstArchive=verifyHistoryArchive(historyArchiveFile,after.history,upgraded.historyArchiveId);assert.equal((await c.eval('api.historyArchiveStatus()')).committed.count,after.history.length);mark('in-place candidate install retains history/rules/index and exact backup',{history:after.history.length,indexCount:newIndexCount,backup:upgraded.upgradeBackup,independentHistory:firstArchive});
 // Actual installed Windows native review: no real-user profile, no deletes.
 const appDb=path.join(userData,'.shinian-app-sweep.sqlite');
 const recycle=await c.eval('api.reviewRecycle({days:30,limitGB:5})');
 assert.equal(recycle.supported,true);assert.ok(Number.isSafeInteger(recycle.totalCount)&&Number.isSafeInteger(recycle.totalBytes));assert.ok(recycle.scanned<=2000);
 const appReview=await c.eval('api.appSweepReview()');assert.equal(appReview.supported,true);assert.ok(Number.isInteger(appReview.currentCount));assert.equal(appReview.knownCount,0);assert.equal(appReview.candidates.length,0);assert.equal(await exists(appDb),false,'read-only app inventory created baseline');
 let appBaseline=null;if(appReview.complete){const capture=await c.eval('api.appSweepCapture()');assert.ok(capture.supported&&capture.knownCount>=capture.currentCount);assert.ok(await exists(appDb));appBaseline=capture.knownCount;}
 mark('actual installed Windows read-only recycle and app review',{recycleScanned:recycle.scanned,complete:appReview.complete,appBaseline});
 const oldEntry=before.history.find(h=>h.ruleId===ruleId&&h.source.endsWith('legacy-a.txt'));
 const undo=await c.eval(`api.undo(${JSON.stringify(oldEntry.id)})`);assert.ok(undo.undoneAt);assert.equal(await fs.readFile(oldEntry.source,'utf8'),'synthetic 1.4 history legacy-a.txt');assert.equal(await exists(oldEntry.target),false);mark('candidate actually undoes a '+baseline+' record');
 // Add a new candidate record from a separate folder so the undone file stays.
 const nextSource=path.join(root,'new-source');await fs.mkdir(nextSource);await fs.writeFile(path.join(nextSource,'new.txt'),'new candidate history');
 await c.eval(`(async()=>api.save({...await api.state(),paused:true,rules:(await api.state()).rules.map(r=>r.id===${JSON.stringify(ruleId)}?{...r,sources:[${JSON.stringify(nextSource)}]}:r)}))()`);
 const result=await c.eval(`api.scan(false,${JSON.stringify(ruleId)})`);assert.equal(result.filter(x=>x.target&&x.undoFingerprint&&!x.error&&!x.skipped).length,1);
 // Native registered type is also verified through the actually installed
 // candidate, using only stock read-only Windows registration and fixture
 // folders. Unknown registration is previewed but not processed.
 const mimeSource=path.join(root,'installed-mime-source'),mimeUnknownSource=path.join(root,'installed-mime-unknown'),mimeDest=path.join(root,'installed-mime-archive');
 await fs.mkdir(mimeSource);await fs.mkdir(mimeUnknownSource);
 const mimeFile=path.join(mimeSource,'synthetic.txt'),mimeUnknown=path.join(mimeUnknownSource,'unknown.shinian-unregistered-9f7a2'),mimePayload='synthetic installed MIME fixture';
 await fs.writeFile(mimeFile,mimePayload);await fs.writeFile(mimeUnknown,'unknown');
 const mimeRule={id:'installed-mime-fixture',name:'本机登记MIME验收',enabled:true,kind:'any',sources:[mimeSource,mimeUnknownSource],destination:mimeDest,grouping:'year',action:'copy',conditionVersion:2,conditionTree:{type:'group',op:'all',children:[{type:'condition',key:'windowsDeclaredMime',value:{mime:'text/*'}}]}};
 await c.eval(`(async()=>api.save({paused:true,rules:[...(await api.state()).rules,${JSON.stringify(mimeRule)}]}))()`);
 const mimePreview=await c.eval("api.scan(true,'installed-mime-fixture')");
 assert.ok(mimePreview.some(x=>x.source===mimeFile&&!x.error&&x.ruleEvidence?.rules?.[0]?.checks?.some(ch=>ch.key==='windowsDeclaredMime'&&ch.passed===true&&ch.detail.includes('text/plain'))));assert.ok(mimePreview.some(x=>x.source===mimeUnknown&&x.error));assert.equal(await exists(mimeDest),false);
 await c.eval(`(async()=>api.save({paused:true,rules:(await api.state()).rules.map(r=>r.id==='installed-mime-fixture'?{...r,sources:[${JSON.stringify(mimeSource)}]}:r)}))()`);
 const mimeDone=(await c.eval("api.scan(false,'installed-mime-fixture')")).find(x=>x.source===mimeFile);
 assert.ok(mimeDone?.target&&!mimeDone.error&&!mimeDone.skipped&&mimeDone.undoFingerprint);assert.equal(await fs.readFile(mimeFile,'utf8'),mimePayload);assert.equal(await fs.readFile(mimeDone.target,'utf8'),mimePayload);assert.equal(await fs.readFile(mimeUnknown,'utf8'),'unknown');
 mark('actual installed Windows registered MIME preview/copy and unknown refusal');
 // A local, synthetic protected root proves packaged integration, NOT a
 // real sync-client or remote transfer. No external location or credential.
 const syncSource=path.join(root,'local-input'),syncRoot=path.join(root,'protected-output');await fs.mkdir(syncSource);await fs.mkdir(syncRoot);
 const syncFile=path.join(syncSource,'safe.txt'),syncBytes='synthetic protected archive fixture';await fs.writeFile(syncFile,syncBytes);
 const syncRule={id:'installed-sync-fixture',name:'本地同步保护测试',enabled:true,kind:'file',sources:[syncSource],destination:syncRoot,grouping:'year',action:'move',conflictPolicy:'rename'};
 await c.eval(`api.preferences({syncProtectedRoots:[${JSON.stringify(syncRoot)}]})`);
 await c.eval(`(async()=>api.save({paused:true,rules:[...(await api.state()).rules,${JSON.stringify(syncRule)}]}))()`);
 const syncPreview=(await c.eval("api.scan(true,'installed-sync-fixture')")).find(x=>x.source===syncFile);
 assert.ok(syncPreview&&!syncPreview.error&&!syncPreview.skipped);assert.equal(syncPreview.action,'copy');assert.equal(syncPreview.syncProtection.remoteStatus,'unverified');
 const syncDone=(await c.eval("api.scan(false,'installed-sync-fixture')")).find(x=>x.source===syncFile);
 assert.ok(syncDone?.target&&!syncDone.error&&!syncDone.skipped);assert.equal(syncDone.action,'copy');assert.equal(syncDone.syncProtection.sourceRetained,true);assert.equal(syncDone.syncProtection.remoteStatus,'unverified');
 assert.equal(await fs.readFile(syncFile,'utf8'),syncBytes);assert.equal(await fs.readFile(syncDone.target,'utf8'),syncBytes);assert.equal(path.dirname(syncDone.syncProtection.stageRoot),root);assert.equal(await exists(syncDone.syncProtection.stageRoot),false);
 const syncRepeat=(await c.eval("api.scan(true,'installed-sync-fixture')")).find(x=>x.source===syncFile);assert.match(syncRepeat?.skipped||'',/已完成本地同步安全归档/);mark('actual installed protected archive keeps source and refuses repeat',{remoteStatus:'unverified'});
 await terminateInstalled();
 const saved=await settings(settingsFile),ids=saved.history.map(h=>h.id),independentSaved=verifyHistoryArchive(historyArchiveFile,saved.history,saved.historyArchiveId);assert.equal(saved.historyArchiveId,firstArchive.archiveId);assert.equal(ids.length,before.history.length+3);assert.ok(saved.history.find(h=>h.id===oldEntry.id).undoneAt);
 c=await launch();const restarted=await c.eval('api.state()');assert.deepEqual(restarted.history.map(h=>h.id),ids);assert.ok(restarted.history.find(h=>h.id===oldEntry.id).undoneAt);await terminateInstalled();mark('candidate restart preserves old, resumed and undo history');
 const beforeUninstall=await fs.readFile(settingsFile),beforeArchiveUninstall=await sha(historyArchiveFile),beforeAppUninstall=appBaseline!==null?await sha(appDb):null;
 const uninstallers=(await fs.readdir(installed)).filter(n=>/^uninstall.*\.exe$/i.test(n));assert.equal(uninstallers.length,1,'unique installed uninstaller required');
 command(path.join(installed,uninstallers[0]),['/S'],240000);await waitFor(async()=>!(await exists(path.join(installed,'ShiNian.exe'))),'actual uninstall removed executable',45);
 assert.ok((await fs.readFile(settingsFile)).equals(beforeUninstall),'uninstall changed or deleted history');assert.equal(await sha(historyArchiveFile),beforeArchiveUninstall,'uninstall removed or changed independent history database');assert.deepEqual(verifyHistoryArchive(historyArchiveFile,saved.history,saved.historyArchiveId),independentSaved);if(beforeAppUninstall)assert.equal(await sha(appDb),beforeAppUninstall,'uninstall changed app baseline');mark('actual silent uninstall did not remove profile or independent history archive');
 await install(newInstaller);c=await launch();const reinstalled=await c.eval('api.state()');assert.deepEqual(reinstalled.history.map(h=>h.id),ids);assert.ok(reinstalled.history.find(h=>h.id===oldEntry.id).undoneAt);assert.ok(verifyIndex(indexFile)>0);assert.equal((await c.eval('api.historyArchiveStatus()')).committed.count,ids.length);verifyHistoryArchive(historyArchiveFile,reinstalled.history,(await settings(settingsFile)).historyArchiveId);const reviewed=await c.eval('api.appSweepReview()');assert.equal(reviewed.knownCount,appBaseline??0);await terminateInstalled();
 mark('actual reinstall preserves all history, rule state and usable index');report.success=true;
})().catch(error=>{report.success=false;report.error=error.stack||String(error);console.error('INSTALLED UPGRADE FAIL',report.error);process.exitCode=1;}).finally(async()=>{
 try{await terminateInstalled();}catch(error){console.error('cleanup',error.message);}
 const output=path.resolve(process.env.HAZEL_UPGRADE_REPORT||'installed-upgrade-report.json');
 await fs.writeFile(output,JSON.stringify(report,null,2));console.log('INSTALLED UPGRADE RESULT',report.success?'PASS':'FAIL');
});
