'use strict';
const path=require('node:path');
const fs=require('./filesystem'),{samePath}=require('../shared/path-key'),{sameRevision,sameContentRevision,sameIdentity,changedError,optionalStat}=require('./safe-install');
const {execute,availableTarget}=require('./organizer'),{fingerprint}=require('./undo');
const {runScript,readTags,writeTags}=require('./automation'),{intersectsProtected,contains}=require('./sync-protection'),{hasRecoveryPath}=require('./temporary-files');
const {getWorkflowJournal}=require('./workflow-journal'),{resolveStep}=require('./workflow-schema');
const {finalizeVerifiedCopy,checkedParent,recheck}=require('./verified-copy'),{finalizeOverwrite}=require('./verified-overwrite'),chain=require('./workflow-chain'),nativeChain=require('./workflow-native-custody'),mixedChain=require('./workflow-mixed-witness');
function ensurePath(file,roots){if(!file||hasRecoveryPath(file)||require('./temporary-files').isGraphPath(file)||intersectsProtected(file,roots))throw Object.assign(Error('动作链不支持同步保护/内部恢复目录：'+file),{code:'WORKFLOW_PATH_BLOCKED'});}
async function checkJavaScriptPath(file,roots){
 const cloud=require('./cloud-files'),all=[...new Set([...roots,...cloud.syncRoots()])];
 if(intersectsProtected(file,all)||hasRecoveryPath(file)||require('./temporary-files').isGraphPath(file)||(await cloud.findOnlineOnly([file],{strictRoots:all})).has(file))throw Error('禁止读取或执行同步保护、仅在线或内部恢复路径的本机程序或脚本');
}
async function checkMediaPaths(input,target,roots){
 const cloud=require('./cloud-files'),all=[...new Set([...roots,...cloud.syncRoots()])];
 if(intersectsProtected(input,all)||intersectsProtected(target,all)||(await cloud.findOnlineOnly([input],{strictRoots:all})).has(input))throw Error('同步保护或仅在线媒体禁止导入');
}
function checkWorkflowPaths(item,roots=[]){ensurePath(item.source,roots);ensurePath(item.target,roots);for(const step of item.workflowPlan.preview){ensurePath(step.input,roots);ensurePath(step.target,roots);}}
const OPEN_TYPES={'.pdf':'pdf','.png':'png','.jpg':'jpeg','.jpeg':'jpeg','.gif':'gif','.webp':'webp','.mp4':'mp4','.m4v':'mp4','.mov':'mp4'};
function openType(file,dir){const kind=OPEN_TYPES[path.extname(file).toLowerCase()];if(dir||!kind)throw Error('自动默认应用打开只支持已识别的PDF、普通图片及ISO媒体文件，不执行脚本、快捷方式、程序或未知类型');return kind;}
async function preflightWorkflow(item,roots=[],notifyWorkflow,watchRoots=[],desktopWorkflow,webdavWorkflow){
 checkWorkflowPaths(item,roots);
 let active=item.target,activeDirectory=item.directory;
 const preview=[];
 for(const step of item.workflowPlan.steps){
  const target=resolveStep(step,active,activeDirectory);ensurePath(active,roots);ensurePath(target,roots);
  let next=target,remoteDestination,scriptPreview,mediaPreview,applicationPreview,shortcutPreview;
  if(['copy','move','zip','unzip','shortcut','macAlias','linuxLink','mediaLibrary'].includes(step.type)){
   if(step.type==='shortcut'&&(process.platform!=='win32'||typeof desktopWorkflow!=='function'))throw Error('Windows快捷方式仅在实际Windows桌面接口可用时启用');
   if(step.type==='macAlias'&&process.platform!=='darwin'||step.type==='linuxLink'&&process.platform!=='linux')throw Error('当前平台不支持此原生文件链接');
   if(watchRoots.some(root=>{const rel=path.relative(step.directory,root);return !rel||(!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep));}))throw Error('后续动作目标不能是监控根或其祖先，避免循环整理');
   if(activeDirectory&&contains(active,step.directory))throw Error('后续输出目录不能位于输入文件夹内部');
   await checkedParent(path.join(step.directory,'_'));
   if(step.type==='mediaLibrary'){if(activeDirectory||path.extname(item.source).toLowerCase()!==path.extname(active).toLowerCase())throw Error('媒体库导入仅支持保留扩展名的普通媒体文件');await checkMediaPaths(item.source,active,roots);await checkMediaPaths(item.source,target,roots);mediaPreview=await require('./media-library').verifyMedia(item.source,step.libraryType);}
   if(samePath(active,target))throw Error('后续动作的输入与输出相同');
   if(step.conflictPolicy==='skip'&&await optionalStat(fs,target))throw Error('动作链预检：后续目标已存在，整链不执行：'+target);
   if(step.conflictPolicy==='rename')next=await availableTarget(target);
  }else if(step.type==='rename'){
   if(samePath(active,target)||await optionalStat(fs,target))throw Error('动作链预检：重命名目标相同或已存在：'+target);
  }else if(step.type==='automator'){
   if(process.platform!=='darwin')throw Error('当前系统不支持原生Automator');
   await checkJavaScriptPath(step.automator.path,roots);scriptPreview=(await require('./automator-action').preflight(step.automator)).proof;
  }else if(step.type==='macShortcut'){
   if(process.platform!=='darwin')throw Error('当前系统不支持Apple Shortcuts');
   shortcutPreview=await require('./mac-shortcuts-action').preflight(step.shortcut);
  }else if(step.type==='appleScript'){
   if(process.platform!=='darwin')throw Error('当前系统不支持原生AppleScript');
   await checkJavaScriptPath(step.appleScript.path,roots);scriptPreview=(await require('./apple-script-action').preflight(step.appleScript)).proof;
  }else if(step.type==='javascript'){
   await checkJavaScriptPath(step.script,roots);
   scriptPreview=(await require('./javascript-action').snapshotScript(step.script)).proof;
  }else if(step.type==='script'){
   const st=await fs.lstat(step.script);if(!st.isFile()||st.isSymbolicLink()||intersectsProtected(step.script,roots))throw Error('动作链脚本不是可用的本地普通文件');
   const ext=path.extname(step.script).toLowerCase();if(ext==='.ps1'&&process.platform!=='win32'||ext==='.sh'&&process.platform==='win32')throw Error('动作链脚本与当前平台不兼容');
  }else if(step.type==='tags'&&process.platform!=='darwin')throw Error('Finder标签尚不适用于当前平台');
  else if(step.type==='notify'&&typeof notifyWorkflow!=='function')throw Error('当前系统通知接口不可用');
  else if(['webdav','sftp','ftps'].includes(step.type)){if(activeDirectory||typeof webdavWorkflow!=='function')throw Error('远端动作要求普通文件和本机已授权目标');remoteDestination=(await webdavWorkflow('preview',step.profileId,active,undefined,undefined,step.type)).destination;}
  else if(step.type==='finderMetadata'){if(process.platform!=='darwin'||activeDirectory)throw Error('原生Finder编辑仅支持macOS普通文件');require('./mac-finder-edit-journal').getFinderEditJournal();}
  else if(step.type==='hiddenExtension'&&(process.platform!=='darwin'||activeDirectory||!path.extname(active)||path.basename(active).startsWith('.')))throw Error('Finder扩展名显示仅支持macOS有扩展名普通文件');
  else if(step.type==='nativeReadonly'&&(activeDirectory||step.attribute==='macImmutable'&&process.platform!=='darwin'))throw Error('只读属性仅适用于普通文件；macOS锁定标志仅支持真实macOS');
  else if(step.type==='openWith'){await checkJavaScriptPath(step.application.path,roots);openType(active,activeDirectory);applicationPreview=await require('./open-application').preflightApplication(step.application);}
  else if(['openDefault','reveal'].includes(step.type)){
   if(typeof desktopWorkflow!=='function')throw Error('当前系统桌面调用不可用');
   if(step.type==='openDefault')openType(active,activeDirectory);
  }
  ensurePath(next,roots);preview.push({id:step.id,type:step.type,input:active,target:next,...(remoteDestination?{remoteDestination}:{}),...(scriptPreview?{scriptPreview}:{}),...(applicationPreview?{applicationPreview}:{}),...(shortcutPreview?{shortcutPreview}:{}),...(mediaPreview?{mediaPreview}:{}),...(step.type==='nativeReadonly'?{nativePreview:{readonly:step.readonly,attribute:step.attribute||'writeBits'}}:{}),...(step.type==='finderMetadata'?{finderPreview:{mode:step.mode,tag:step.tag,color:step.color,commentLength:step.comment?.length}}:{}),...(step.type==='hiddenExtension'?{hiddenPreview:{hidden:step.hidden}}:{}),...(step.type==='localMetadata'?{metadataPreview:{mode:step.mode,...(step.tags?{tags:step.tags}:{}),...(step.comment?{commentLength:step.comment.length}:{})}}:{})});active=next;if(step.type==='zip')activeDirectory=false;else if(step.type==='unzip')activeDirectory=true;
 }
 return preview;
}
async function workflowRevision(file){const st=await fs.lstat(file);if(st.isSymbolicLink()||(!st.isFile()&&!st.isDirectory()))throw changedError(file);if(st.isDirectory())await fs.treeSnapshot(file);const content=await fingerprint(file);if(!sameRevision(st,await fs.lstat(file)))throw changedError(file);return {...st,workflowFingerprint:content};}
async function checkedActive(file,expectedStat,expectedFingerprint){
 if(!sameRevision(expectedStat,await optionalStat(fs,file))||await fingerprint(file)!==expectedFingerprint||!sameRevision(expectedStat,await optionalStat(fs,file)))throw changedError(file);
}
async function verifyShortcutTarget(file,expected,fingerprintBefore){
 const refreshed=await fs.lstat(file);
 if(!sameContentRevision(expected,refreshed)||await fingerprint(file)!==fingerprintBefore||!sameRevision(refreshed,await fs.lstat(file)))throw changedError(file);
 return !sameRevision(expected,refreshed);
}
async function prepareResume(item,journal,roots,notifyWorkflow,watchRoots,desktopWorkflow,webdavWorkflow){
 const saved=journal.get(item.workflowRunId),old=item.workflowSteps||[],row=old.find(e=>e.type==='wait'&&e.status==='failed'&&e.resumeEligible===true),hash=require('./workflow-schema').ruleHash;
 if(item.workflowStatus!=='partial'||item.replacedAt||item.undoneAt||item.resolvedAt||!row||!saved||saved.phase!=='failed'||saved.step!==row.index||saved.rule_id!==item.ruleId||saved.source_key!==require('../shared/path-key').pathKey(item.source)||saved.rule_version!==item.workflowPlan?.ruleVersion||hash(saved.plan.steps)!==hash(item.workflowPlan.steps)||JSON.stringify(saved.evidence)!==JSON.stringify(old)||old.length!==item.workflowPlan.steps.length+1||!old.every((entry,i)=>entry.index===i&&entry.status===(i<row.index?'completed':i===row.index?'failed':'not-run'))||!samePath(item.target,row.input)||!samePath(old[row.index-1]?.output,row.input))throw Error('等待记录、规则版本或前序证据已失效，禁止恢复');
 if(item.workflowChainVersion===1){const checked=chain.assertChain(item,saved);for(const r of checked.records)await chain.assertRegistration(r);}
 const step=item.workflowPlan.steps[row.index-1],deadline=Date.parse(row.waitingUntil),started=Date.parse(row.waitOriginalStartedAt);
 if(step?.type!=='wait'||step.seconds!==row.waitSeconds||!Number.isFinite(deadline)||!Number.isFinite(started)||deadline!==started+step.seconds*1000||deadline>Date.now()+301000||!row.resumeProof||!row.resumeProof.fingerprint||(row.resumeAttempts||[]).length>=10)throw Error('等待截止时间或恢复凭据无效');
 checkWorkflowPaths(item,roots);ensurePath(row.input,roots);await checkedParent(row.input);
 const active=await workflowRevision(row.input);
 if(!sameRevision(row.resumeProof.proof,active)||row.resumeProof.fingerprint!==active.workflowFingerprint)throw changedError(row.input);
 // A recovery transaction manually resolved since the original wait is
 // not implicitly reopened; refuse rather than replay or retire anything.
 for(const r of item.workflowRecoveries||[]){
  const id=r.copyRecovery?.id||r.overwriteRecovery?.id,info=id&&await require('./recovery-registry').inspectRecoveryTransaction(id);
  if(!info||!['target-installed','source-cleanup-finished','installation-finished'].includes(info.phase))throw Error('前序恢复登记状态已变化，禁止继续');
 }
 const remaining={...item,target:row.input,directory:active.isDirectory(),workflowPlan:{...item.workflowPlan,steps:item.workflowPlan.steps.slice(row.index-1),preview:item.workflowPlan.preview.slice(row.index-1)}};
 const expected=await preflightWorkflow(remaining,roots,notifyWorkflow,watchRoots,desktopWorkflow,webdavWorkflow);
 for(const [i,e] of expected.entries())if(e.type==='javascript'&&!require('./javascript-action').sameScript(e.scriptPreview,saved.plan.preview[row.index-1+i]?.scriptPreview))throw Error('等待期间JavaScript脚本发生变化，禁止继续');
 for(const [i,e] of expected.entries())if(e.type==='appleScript'&&!require('./apple-script-action').sameScript(e.scriptPreview,saved.plan.preview[row.index-1+i]?.scriptPreview))throw Error('等待期间AppleScript发生变化，禁止继续');
 for(const [i,e] of expected.entries())if(e.type==='automator'&&!require('./automator-action').samePlan(e.scriptPreview,saved.plan.preview[row.index-1+i]?.scriptPreview))throw Error('等待期间Automator工作流变化，禁止继续');
 for(const [i,e] of expected.entries())if(e.type==='macShortcut'&&!require('./mac-shortcuts-action').samePlan(e.shortcutPreview,saved.plan.preview[row.index-1+i]?.shortcutPreview))throw Error('等待期间系统快捷指令身份发生变化，禁止继续');
 for(const [i,e] of expected.entries())if(e.type==='openWith'&&!require('./open-application').samePlan(e.applicationPreview,saved.plan.preview[row.index-1+i]?.applicationPreview))throw Error('等待期间指定应用发生变化，禁止继续');
 await checkedActive(row.input,active,active.workflowFingerprint);
 return {row,active,deadline,expected};
}
// A synchronous gate at a new effect boundary. Do not inject it into the
// recovery/finalization of a transaction already begun: that could strand
// an isolated source or partially installed target.
function assertWorkflowAuthorized(stillAllowed){
 if(stillAllowed()!==true)throw Object.assign(Error('规则、保护策略或暂停状态已变化，停止尚未开始的动作链步骤；保留文件和恢复证据'),{code:'WORKFLOW_POLICY_CHANGED'});
}
async function runWorkflow(item,{executePrimary,protectedRoots=[],watchRoots=[],notifyWorkflow,desktopWorkflow,webdavWorkflow,reportProgress=()=>{},resume=false,stillAllowed=()=>true}){
 if(item.skipped&&!resume)return item;
 const journal=getWorkflowJournal();let attempt,record,stepIndex=0,active,activeStat,activeFingerprint,resumed,startIndex=0,expected;
 if(resume){
  resumed=await prepareResume(item,journal,protectedRoots,notifyWorkflow,watchRoots,desktopWorkflow,webdavWorkflow);
  assertWorkflowAuthorized(stillAllowed);
  attempt=journal.resumeWait(item.workflowRunId,resumed.row.index,item.workflowSteps);
  record=structuredClone(item);record.workflowStatus='running';record.workflowSteps=record.workflowSteps.slice(0,resumed.row.index);
  for(const key of ['error','skipped','workflowJournalError','retryAfter','retryExhausted'])delete record[key];
  active=resumed.row.input;activeStat=resumed.active;activeFingerprint=activeStat.workflowFingerprint;startIndex=resumed.row.index-1;stepIndex=resumed.row.index;expected=resumed.expected;
 }else{
  const initial=await workflowRevision(item.source);
  expected=await preflightWorkflow(item,protectedRoots,notifyWorkflow,watchRoots,desktopWorkflow,webdavWorkflow);
  if(process.platform==='linux'&&nativeChain.pure(item))await nativeChain.preflight(item,initial,expected);
  if(mixedChain.eligible(item))await mixedChain.preflight(item,initial,expected);
  for(const [i,e] of expected.entries())if(e.type==='javascript'&&!require('./javascript-action').sameScript(e.scriptPreview,item.workflowPlan.preview[i]?.scriptPreview))throw Error('JavaScript脚本在计划后变化，整链不执行');
  for(const [i,e] of expected.entries())if(e.type==='appleScript'&&!require('./apple-script-action').sameScript(e.scriptPreview,item.workflowPlan.preview[i]?.scriptPreview))throw Error('AppleScript在计划后变化，整链不执行');
  for(const [i,e] of expected.entries())if(e.type==='automator'&&!require('./automator-action').samePlan(e.scriptPreview,item.workflowPlan.preview[i]?.scriptPreview))throw Error('Automator工作流在计划后变化，整链不执行');
  for(const [i,e] of expected.entries())if(e.type==='macShortcut'&&!require('./mac-shortcuts-action').samePlan(e.shortcutPreview,item.workflowPlan.preview[i]?.shortcutPreview))throw Error('系统快捷指令在计划后变化，整链不执行');
  for(const [i,e] of expected.entries())if(e.type==='openWith'&&!require('./open-application').samePlan(e.applicationPreview,item.workflowPlan.preview[i]?.applicationPreview))throw Error('指定应用在计划后变化，整链不执行');
  assertWorkflowAuthorized(stillAllowed);
  attempt=journal.begin({...item,workflowPlan:{...item.workflowPlan,preview:expected}},initial);
  if(attempt.blocked)return {...item,skipped:attempt.phase==='done'?'此规则和文件修订的动作链此前已完成，不重复执行':'该文件仍有未确认的动作链记录，禁止自动重复，请核对历史和恢复中心',workflowRunId:attempt.id,workflowStatus:attempt.phase==='done'?'already-done':'blocked'};
  record={...item,workflowRunId:attempt.id,workflowStatus:'running',workflowChainVersion:1,workflowLastVerifiedTarget:item.source,workflowSteps:[],workflowRecoveries:[],workflowStages:[]};active=item.source;activeStat=initial;
 }
 const evidence=record.workflowSteps,nativeMovement=process.platform==='linux'&&nativeChain.pure(item),nativeMixed=mixedChain.eligible(item),adapt=effect=>nativeMixed?mixedChain.nativeItem(effect):nativeMovement?nativeChain.nativeItem(effect):effect;
 const begin=(index,type,input,target)=>{
  stepIndex=index;assertWorkflowAuthorized(stillAllowed);const row={index,type,input,target,status:'running',startedAt:new Date().toISOString()};
  evidence.push(row);journal.update(attempt.id,'running',index,evidence);
  reportProgress('正在执行动作链 '+(index+1)+'/'+(item.workflowPlan.steps.length+1)+' · '+type,{phase:'workflow',source:input,workflowWaitId:null,waitingUntil:null});return row;
 };
 const linkRecovery=async(row,result)=>{
  const recovery=chain.recoveryOf(result,row.index);
  if(!recovery)throw Error('文件动作缺少独立持久恢复登记，禁止后续动作');
  record.workflowRecoveries.push(recovery);row.recovery=chain.linkOf(recovery);
  journal.update(attempt.id,'running',stepIndex,evidence);
  await chain.assertRegistration(recovery);
 };
 const complete=(row,pathResult,extra={})=>{Object.assign(row,{status:'completed',output:pathResult,endedAt:new Date().toISOString(),...extra});record.workflowLastVerifiedTarget=pathResult;journal.update(attempt.id,'running',stepIndex,evidence);};
 try{
  if(!resume){
  const primaryRow=begin(0,item.action,item.source,item.target);
  assertWorkflowAuthorized(stillAllowed);const primary=await executePrimary(adapt(item));
  if(primary.skipped||primary.error||!primary.target||!primary.undoFingerprint)throw Error(primary.skipped||primary.error||'主动作缺少已核验目标');
  await linkRecovery(primaryRow,primary);
  Object.assign(record,primary,{workflowRunId:attempt.id,workflowStatus:'running',workflowSteps:evidence,workflowRecoveries:record.workflowRecoveries});
  delete record.copyRecovery;delete record.overwriteRecovery;
  if(nativeMovement||nativeMixed){for(const key of ['requireNativeCopy','requireNativeCustody','allowCustodyMove','custodyRetention','fastMove','nativeIndexCompatibleMove','cleanupWarning'])delete record[key];}
  active=primary.target;activeStat=await fs.lstat(active);activeFingerprint=await fingerprint(active);
  if(activeFingerprint!==primary.undoFingerprint)throw changedError(active);
  complete(primaryRow,active,{fingerprint:activeFingerprint});
  }
  for(const [i,step] of item.workflowPlan.steps.entries()){
   if(i<startIndex)continue;
   stepIndex=i+1;
   await checkedActive(active,activeStat,activeFingerprint);
   const proposed=resolveStep(step,active,activeStat.isDirectory());ensurePath(active,protectedRoots);ensurePath(proposed,protectedRoots);
   let target=proposed;
   if(['copy','move','zip','unzip','shortcut','macAlias','linuxLink','mediaLibrary'].includes(step.type)&&step.conflictPolicy==='rename')target=await availableTarget(proposed);
   ensurePath(target,protectedRoots);
   const row=begin(i+1,step.type,active,target);
   if(['copy','move','rename','mediaLibrary'].includes(step.type)){
    if(samePath(active,target)||await optionalStat(fs,target))throw Error('后续动作目标已被占用或与来源相同：'+target);
    const action=step.type==='rename'?'move':step.type==='mediaLibrary'?'copy':step.type;
    if(step.type==='mediaLibrary')await checkMediaPaths(active,target,protectedRoots);
    const media=step.type==='mediaLibrary'?await require('./media-library').verifyMedia(active,step.libraryType):null;
    if(media&&media.format!==expected[i-startIndex]?.mediaPreview?.format)throw Error('媒体格式在预检后变化，停止复制');
    const beforePath=active,beforeStat=activeStat,beforeFingerprint=activeFingerprint;
    assertWorkflowAuthorized(stillAllowed);const effect={source:beforePath,target,action,directory:beforeStat.isDirectory(),conflictPolicy:'rename',allowCustodyMove:false};const result=await execute(adapt(effect),async()=>{assertWorkflowAuthorized(stillAllowed);await checkedActive(beforePath,beforeStat,beforeFingerprint);},null,()=>{},null,null,false,{protectedRoots});
    await linkRecovery(row,result);
    if(result.skipped||result.undoFingerprint!==beforeFingerprint)throw Error('后续动作未得到同字节的已验证结果');
    active=result.target;activeStat=await fs.lstat(active);activeFingerprint=await fingerprint(active);
    if(activeFingerprint!==beforeFingerprint)throw changedError(active);
    record.target=active;complete(row,active,{fingerprint:activeFingerprint,sourceRetained:action==='copy',...(media?{mediaLibraryEvidence:{...media,localCopyVerified:true,applicationIndex:'unverified'}}:{})});
   }else if(['zip','unzip','shortcut','macAlias','linuxLink'].includes(step.type)){
    if(activeStat.isDirectory()&&contains(active,step.directory))throw Error('生成文件的输出目录不能位于输入文件夹内部');
    if(samePath(active,target)||await optionalStat(fs,target))throw Error('生成文件目标已被占用，保留原件');
    const before=active,beforeStat=activeStat,beforeFingerprint=activeFingerprint,parents=await checkedParent(target),stageRoot=path.join(path.dirname(target),'.shinian-workflow-'+attempt.id+'-'+stepIndex),artifact=path.join(stageRoot,step.type==='zip'?'artifact.zip':step.type==='shortcut'?'artifact.lnk':step.type==='macAlias'?'artifact.alias':step.type==='linuxLink'?'artifact.desktop':'artifact');
    // Evidence is written before any generated output. Failure leaves a
    // discoverable private stage rather than deleting unverified files.
    row.stagingPath=stageRoot;journal.update(attempt.id,'running',stepIndex,evidence);
    await recheck(parents);assertWorkflowAuthorized(stillAllowed);await fs.mkdir(stageRoot,{mode:0o700});const rootStat=await fs.lstat(stageRoot);
    if(rootStat.isSymbolicLink()||!rootStat.isDirectory())throw changedError(stageRoot);
    row.stagingProof=require('./recovery-format').proofOf(rootStat);row.stagingParentChain=parents.map(({dir,st})=>({dir,st:require('./recovery-format').proofOf(st)}));journal.update(attempt.id,'running',stepIndex,evidence);record.workflowStages.push({root:stageRoot,proof:row.stagingProof});
    let generated;
    if(step.type==='shortcut'){
     await desktopWorkflow('createShortcut',before,artifact);
     await desktopWorkflow('verifyShortcut',before,artifact);
     generated={target:before,platform:'win32'};
    }else if(['macAlias','linuxLink'].includes(step.type)){generated={target:before,...await require('./platform-link').create(step.type,before,artifact)};}
    else generated=await fs.zipArtifact(step.type,before,artifact,reportProgress);
    let shortcutMetadataChanged=false;
    if(step.type==='shortcut'){
      // Windows shell can assign NTFS object-ID metadata to the link target.
      // This is not a content rewrite. Only tolerate ctime differences in
      // this specific native branch after exact identity/mtime/size and full
      // bytes are revalidated and the freshly read revision is stable.
      shortcutMetadataChanged=await verifyShortcutTarget(before,beforeStat,beforeFingerprint);
    }else await checkedActive(before,activeStat,activeFingerprint);
    await recheck(parents);
    if(!sameIdentity(rootStat,await optionalStat(fs,stageRoot)))throw changedError(stageRoot);
    const artifactStat=await fs.lstat(artifact),proof=await fingerprint(artifact);
    const result=await execute({source:artifact,target,action:'move',directory:artifactStat.isDirectory(),conflictPolicy:'skip',allowCustodyMove:false},async()=>{if(!sameIdentity(rootStat,await optionalStat(fs,stageRoot))||await fingerprint(artifact)!==proof)throw changedError(artifact);});
    await linkRecovery(row,result);
    if(result.skipped||result.undoFingerprint!==proof||result.target!==target)throw Error('生成文件未得到已验证的完整目标');
    active=result.target;activeStat=await fs.lstat(active);activeFingerprint=await fingerprint(active);if(activeFingerprint!==proof)throw changedError(active);
    record.target=active;
    if(step.type==='shortcut'){await desktopWorkflow('verifyShortcut',before,active);shortcutMetadataChanged=(await verifyShortcutTarget(before,beforeStat,beforeFingerprint))||shortcutMetadataChanged;complete(row,active,{fingerprint:activeFingerprint,sourceRetained:true,shortcutEvidence:{...generated,targetMetadataChanged:shortcutMetadataChanged}});}
    else if(['macAlias','linuxLink'].includes(step.type)){await require('./platform-link').verify(step.type,before,active);await checkedActive(before,beforeStat,beforeFingerprint);complete(row,active,{fingerprint:activeFingerprint,sourceRetained:true,shortcutEvidence:{...generated,...(step.type==='macAlias'?{targetIdentity:require('./recovery-format').proofOf(beforeStat),targetFingerprint:beforeFingerprint}:{})}});}
    else complete(row,active,{fingerprint:activeFingerprint,sourceRetained:true,zipEvidence:generated});
   }else if(step.type==='automator'){
    await checkJavaScriptPath(step.automator.path,protectedRoots);await checkedActive(active,activeStat,activeFingerprint);
    const plan=expected[i-startIndex]?.scriptPreview;row.scriptIntent={sha256:plan?.sha256,bytes:plan?.bytes,mode:plan?.mode};journal.update(attempt.id,'running',stepIndex,evidence);
    assertWorkflowAuthorized(stillAllowed);const result=await require('./automator-action').runAutomator(step.automator,plan,active,file=>checkedActive(file,activeStat,activeFingerprint));
    activeStat=await fs.lstat(active);if(activeStat.isSymbolicLink()||(!activeStat.isFile()&&!activeStat.isDirectory()))throw changedError(active);
    activeFingerprint=await fingerprint(active);complete(row,active,{automatorEvidence:result,externalEffects:true,fingerprint:activeFingerprint});
   }else if(step.type==='macShortcut'){
    await checkedActive(active,activeStat,activeFingerprint);const plan=expected[i-startIndex]?.shortcutPreview;
    row.shortcutIntent={id:plan?.id,name:plan?.name,contentRevision:'unavailable'};journal.update(attempt.id,'running',stepIndex,evidence);
    assertWorkflowAuthorized(stillAllowed);const result=await require('./mac-shortcuts-action').runShortcut(step.shortcut,plan,active,file=>checkedActive(file,activeStat,activeFingerprint));
    activeStat=await fs.lstat(active);if(activeStat.isSymbolicLink()||(!activeStat.isFile()&&!activeStat.isDirectory()))throw changedError(active);
    activeFingerprint=await fingerprint(active);complete(row,active,{macShortcutEvidence:result,externalEffects:true,fingerprint:activeFingerprint});
   }else if(step.type==='appleScript'){
    await checkJavaScriptPath(step.appleScript.path,protectedRoots);await checkedActive(active,activeStat,activeFingerprint);
    const plan=expected[i-startIndex]?.scriptPreview;row.scriptIntent={sha256:plan?.sha256,bytes:plan?.bytes,mode:plan?.mode};journal.update(attempt.id,'running',stepIndex,evidence);
    assertWorkflowAuthorized(stillAllowed);const result=await require('./apple-script-action').runAppleScript(step.appleScript,plan,item.source,active);
    activeStat=await fs.lstat(active);if(activeStat.isSymbolicLink()||(!activeStat.isFile()&&!activeStat.isDirectory()))throw changedError(active);
    activeFingerprint=await fingerprint(active);complete(row,active,{appleScriptEvidence:result,externalEffects:true,fingerprint:activeFingerprint});
   }else if(step.type==='javascript'){
    await checkJavaScriptPath(step.script,protectedRoots);
    const plan=expected[i-startIndex]?.scriptPreview;row.scriptIntent={sha256:plan?.sha256,bytes:plan?.bytes,mode:plan?.mode};journal.update(attempt.id,'running',stepIndex,evidence);
    assertWorkflowAuthorized(stillAllowed);const result=await require('./javascript-action').runJavaScript(step.script,plan,item.source,active);
    activeStat=await fs.lstat(active);if(activeStat.isSymbolicLink()||(!activeStat.isFile()&&!activeStat.isDirectory()))throw changedError(active);activeFingerprint=await fingerprint(active);complete(row,active,{javascriptEvidence:result,externalEffects:true,fingerprint:activeFingerprint});
   }else if(step.type==='script'){
    // Explicit locally selected scripts are not a sandbox. Effects cannot be
    // rolled back or replayed automatically; store status, never raw stdout.
    assertWorkflowAuthorized(stillAllowed);const result=await runScript(step.script,item.source,active);
    activeStat=await fs.lstat(active);if(activeStat.isSymbolicLink()||(!activeStat.isFile()&&!activeStat.isDirectory()))throw changedError(active);
    activeFingerprint=await fingerprint(active);complete(row,active,{stdoutLength:result.stdout.length,stderrLength:result.stderr.length,externalEffects:true,fingerprint:activeFingerprint});
   }else if(step.type==='tags'){
    const before=await readTags(active),after=[...new Set([...before,...step.tags])];assertWorkflowAuthorized(stillAllowed);await writeTags(active,after);
    if(JSON.stringify(await readTags(active))!==JSON.stringify(after))throw Error('标签写入后的核验未通过');
    activeStat=await fs.lstat(active);activeFingerprint=await fingerprint(active);complete(row,active,{tagsBefore:before,tagsAfter:after});
   }else if(step.type==='localMetadata'){
    assertWorkflowAuthorized(stillAllowed);const metadata=await require('./local-metadata').applyLocalMetadata(active,activeStat,step);await checkedActive(active,activeStat,activeFingerprint);complete(row,active,{localMetadata:metadata,externalEffects:true});
   }else if(step.type==='openWith'){
    await checkJavaScriptPath(step.application.path,protectedRoots);await checkedActive(active,activeStat,activeFingerprint);
    assertWorkflowAuthorized(stillAllowed);const application=await require('./open-application').runApplication(step.application,expected[i-startIndex]?.applicationPreview,active);
    complete(row,active,application);
   }else if(['openDefault','reveal'].includes(step.type)){
    // A shell request is not proof that another application actually opened.
    if(step.type==='openDefault'&&await fs.sniffKind(active)!==openType(active,activeStat.isDirectory()))throw Error('文件内容类型与扩展名不一致，拒绝打开默认应用');
    await checkedActive(active,activeStat,activeFingerprint);
    assertWorkflowAuthorized(stillAllowed);await desktopWorkflow(step.type,active);
    complete(row,active,{externalEffects:true,desktopRequest:'submitted',applicationOpened:'unverified'});
   }else if(step.type==='finderMetadata'){
    // Only after history is durable and temporary recovery hardlinks are removed.
    row.finderIntent={proof:require('./native-hidden-extension').intentOf(activeStat,activeFingerprint,false),action:require('./mac-finder-metadata-edit').validateAction(step)};
    row.status='pending-finalize';journal.update(attempt.id,'running',stepIndex,evidence);
   }else if(step.type==='hiddenExtension'){
    row.hiddenIntent=require('./native-hidden-extension').intentOf(activeStat,activeFingerprint,step.hidden);row.status='pending-finalize';journal.update(attempt.id,'running',stepIndex,evidence);
   }else if(step.type==='nativeReadonly'){
    // The verified copy/move still has private recovery links. Record the
    // intended write now, but apply only after history is durable and the
    // private stages are safely cleaned. No later workflow step may follow.
    row.nativeIntent=(step.attribute==='macImmutable'?require('./mac-immutable-action'):require('./native-readonly')).intentOf(activeStat,activeFingerprint,step.readonly);row.status='pending-finalize';journal.update(attempt.id,'running',stepIndex,evidence);
   }else if(['webdav','sftp','ftps'].includes(step.type)){
    assertWorkflowAuthorized(stillAllowed);const uploaded=await webdavWorkflow('upload',step.profileId,active,async intent=>{row.remoteIntent=intent;journal.update(attempt.id,'running',stepIndex,evidence);},bytes=>reportProgress('正在核验远端副本…',{phase:'workflow',source:active,bytesRead:bytes,bytesTotal:activeStat.size}),step.type);
    await checkedActive(active,activeStat,activeFingerprint);complete(row,active,{remoteEvidence:uploaded,externalEffects:true});
   }else if(step.type==='wait'){
    const previous=resumed&&i===startIndex?resumed.row:null,waitStarted=previous?Date.parse(previous.waitOriginalStartedAt):Date.now(),deadline=previous?resumed.deadline:waitStarted+step.seconds*1000;row.waitOriginalStartedAt=new Date(waitStarted).toISOString();row.waitingUntil=new Date(deadline).toISOString();row.waitSeconds=step.seconds;
    if(previous)row.resumeAttempts=[...(previous.resumeAttempts||[]),{startedAt:previous.startedAt,endedAt:previous.endedAt,error:previous.error,waitingUntil:previous.waitingUntil}];
    row.resumeProof={proof:require('./recovery-format').proofOf(activeStat),fingerprint:activeFingerprint};
    journal.update(attempt.id,'running',stepIndex,evidence);
    assertWorkflowAuthorized(stillAllowed);await require('./workflow-wait').waitFor(attempt.id,deadline,remaining=>reportProgress('动作链等待：剩余 '+Math.ceil(remaining/1000)+' 秒',{phase:'workflow-wait',source:active,workflowWaitId:attempt.id,waitingUntil:deadline}));
    await checkedActive(active,activeStat,activeFingerprint);complete(row,active,{waitCompleted:true});
    reportProgress('动作链等待完成',{phase:'workflow',source:active,workflowWaitId:null,waitingUntil:null});
   }else if(step.type==='notify'){
    assertWorkflowAuthorized(stillAllowed);await notifyWorkflow(step.message,active);complete(row,active,{externalEffects:true});
   }
  }
  // Whole-chain undo is not implied by the first archive fingerprint: extra
  // copies and external effects need individually reviewed reversal steps.
  delete record.undoFingerprint;record.undoUnavailable='有序动作链含后续操作，不能用单一归档撤销冒充完整链路回滚';
  record.workflowStatus='steps-completed';journal.update(attempt.id,'steps-completed',stepIndex,evidence);return record;
 }catch(error){
  const row=evidence.at(-1);if(row?.status==='running')Object.assign(row,{status:'failed',error:error.message,endedAt:new Date().toISOString(),...(row.type==='wait'&&row.resumeProof&&error.code==='WORKFLOW_WAIT_CANCELLED'?{resumeEligible:true}:{})});
  else evidence.push({index:stepIndex,type:stepIndex===0?item.action:item.workflowPlan.steps[stepIndex-1]?.type||'preflight',input:active,status:'failed',error:error.message,endedAt:new Date().toISOString()});
  if(error.code==='WORKFLOW_POLICY_CHANGED'){evidence.at(-1).policyBlocked=true;record.configurationChanged=true;}
  for(let i=stepIndex+1;i<=item.workflowPlan.steps.length;i++)evidence.push({index:i,type:item.workflowPlan.steps[i-1].type,status:'not-run'});
  try{journal.update(attempt.id,'failed',stepIndex,evidence);}catch(e){record.workflowJournalError=e.message;}
  delete record.undoFingerprint;delete record.copyRecovery;delete record.overwriteRecovery;record.workflowStatus='partial';record.target=active===item.source?item.target:active;
  record.error='动作链已停止，保留现存文件和恢复证据：'+error.message;record.undoUnavailable='动作链未完整完成，不允许盲目重试或整体撤销';
  if(error.retainedTarget)record.retainedTarget=error.retainedTarget;
  return record;
 }
}
async function cleanupWorkflowRecoveries(item,trash,protectedRoots=[]){
 const outcomes=[];
 for(const r of item.workflowRecoveries||[]){
  try{await chain.assertRegistration(r);}catch(error){outcomes.push({record:r,error:error.message});(item.replacementWarnings??=[]).push({file:r.target,reason:error.message});continue;}
  if(r.copyRecovery?.id){const result=await finalizeVerifiedCopy(structuredClone(r));outcomes.push({record:r,result});if(result?.complete===false)(item.replacementWarnings??=[]).push({file:r.target,reason:'动作链恢复登记尚未清理：'+result.reason});}
  if(r.overwriteRecovery){
   const result=await finalizeOverwrite(structuredClone(r),trash),oldTarget=path.join(path.dirname(r.overwriteRecovery.root),path.basename(r.overwriteRecovery.previous));outcomes.push({record:r,result});
   if(!result.complete)(item.replacementWarnings??=[]).push({file:oldTarget,reason:result.reason});
   else{item.pendingRecycle=(item.pendingRecycle||[]).filter(p=>!samePath(p,oldTarget));(item.recycledDuplicates??=[]).push(oldTarget);}
  }
 }
 if(item.workflowStages?.length)item.workflowStageRetention=[];
 for(const stage of item.workflowStages||[]){try{const evidence=await require('./workflow-stage-audit').auditStage(item,stage,protectedRoots);(item.workflowStageRetention??=[]).push(evidence);if(evidence.state==='missing')continue;if(evidence.state==='retained'){(item.replacementWarnings??=[]).push({file:stage.root,reason:'生成暂存含已登记隔离负载，保留恢复证据：'+evidence.recoveryId});continue;}const st=await optionalStat(fs,stage.root);if(!st||!st.isDirectory()||st.isSymbolicLink()||!require('./safe-install').sameObjectId(st,stage.proof)||(await fs.readdir(stage.root)).length)throw Error('恢复暂存尚有内容或身份变化，未删除');await fs.rmdir(stage.root);evidence.state='removed-empty';}catch(error){(item.workflowStageRetention??=[]).push({root:stage.root,state:'blocked',reason:error.message});(item.replacementWarnings??=[]).push({file:stage.root,reason:error.message});}}
 return outcomes;
}
async function verifiedRetainedAliasArtifact(item,last,outcomes){
 const incomplete=outcomes.filter(x=>x.error||x.result?.complete!==true);
 if(!incomplete.length)return false;
 if(incomplete.length!==1||incomplete[0].error)throw Error('Finder替身有未确认的恢复暂存');
 const {record:r}=incomplete[0],d=r.copyRecovery,stage=item.workflowStageRetention?.find(x=>x.stepIndex===last.index);
 if(!d?.sourceRoot||d.nativeMove||d.custodyMove||d.nativePublication||d.directory||r.stepIndex!==last.index||r.target!==last.output||stage?.state!=='retained'||stage.recoveryId!==d.id||stage.payload!==d.quarantined||!stage.shared||stage.root!==path.dirname(r.source))throw Error('Finder替身暂存不是已核验的生成负载');
 const info=await chain.assertRegistration(r);
 if(info.phase!=='cleanup-pending'||info.locations.quarantined.status!=='present'||info.locations.staged?.status!=='present')throw Error('Finder替身生成负载登记尚未确认');
 const staged=path.join(d.root,'incoming'),journal=path.join(d.root,'RECOVERY.json'),paths=[[d.root,d.rootProof],[journal,d.journalProof],[d.sourceRoot,d.sourceRootProof],[d.quarantined,d.quarantinedProof],[staged,d.stagedProof],[r.target,d.stagedProof]],stats=await Promise.all(paths.map(([file])=>fs.lstat(file))),{matchesProof}=require('./verified-copy');
 if(paths.some(([,proof],i)=>!matchesProof(stats[i],proof))||!sameIdentity(stats[3],stats[4])||!sameIdentity(stats[3],stats[5])||stats[3].nlink<2||JSON.stringify((await fs.readdir(d.root)).sort())!==JSON.stringify(['RECOVERY.json','incoming'].sort())||JSON.stringify(await fs.readdir(d.sourceRoot))!==JSON.stringify(['original']))throw Error('Finder替身生成负载身份或清单变化');
 for(const file of [d.quarantined,staged,r.target])if(await fingerprint(file)!==r.undoFingerprint)throw changedError(file);
 for(let i=0;i<paths.length;i++)if(!sameRevision(stats[i],await optionalStat(fs,paths[i][0])))throw changedError(paths[i][0]);
 if((item.replacementWarnings||[]).some(w=>![r.target,stage.root].includes(w.file))||(item.workflowStageRetention||[]).some(x=>['blocked','retained'].includes(x.state)&&x!==stage))throw Error('Finder替身以外存在未确认恢复暂存');
 return true;
}
async function finalizeWorkflow(item,trash,protectedRoots=[],stillAllowed=()=>true){
 if(item.workflowStatus!=='steps-completed')return false;
 const journal=getWorkflowJournal(),last=item.workflowSteps?.at(-1),step=item.workflowPlan.steps.length;
 if(item.workflowChainVersion===1)try{
  const checked=chain.assertChain(item,journal.get(item.workflowRunId));
  for(const r of checked.records)await chain.assertRegistration(r);
 }catch(error){
  item.workflowStatus='partial';item.error='动作链历史证据未确认，保留全部登记：'+error.message;
  try{journal.update(item.workflowRunId,'failed',step,item.workflowSteps);}catch(e){item.workflowJournalError=e.message;}
  return true;
 }
 if(item.workflowRecoveries?.some(r=>r.copyRecovery?.copyPublication==='linux-rename-v1'&&mixedChain.eligible(item))){
  try{
   const outcome=await mixedChain.finalizeRegisteredMixed(item,journal.get(item.workflowRunId),protectedRoots);
   journal.update(item.workflowRunId,'done',step,item.workflowSteps);item.workflowStatus='completed';item.workflowCustodyRetained=outcome.custodyRetained;item.cleanupWarning=outcome.reason;
  }catch(error){item.workflowStatus='partial';item.error=error.message;try{journal.update(item.workflowRunId,'failed',step,item.workflowSteps);}catch(e){item.workflowJournalError=e.message;}}
  return true;
 }
 if(item.workflowRecoveries?.some(r=>r.copyRecovery?.custodyVersion===2)){
  try{
   const outcome=await nativeChain.finalize(item,journal.get(item.workflowRunId),protectedRoots);
   journal.update(item.workflowRunId,'done',step,item.workflowSteps);item.workflowStatus='completed';item.workflowCustodyRetained=outcome.custodyRetained;item.cleanupWarning=outcome.reason;
  }catch(error){item.workflowStatus='partial';item.error=error.message;try{journal.update(item.workflowRunId,'failed',step,item.workflowSteps);}catch(e){item.workflowJournalError=e.message;}}
  return true;
 }
 // A pending native last step may change permissions and impede cleanup;
 // the first complete history record is durable before cleaning, and no
 // native write is performed until the recovery links are gone.
 if(last?.type==='finderMetadata'&&last.status==='pending-finalize'){
  try{
   await cleanupWorkflowRecoveries(item,trash,protectedRoots);
   if(item.replacementWarnings?.length)throw Error('恢复暂存未完全清理，不修改Finder元数据');
   ensurePath(last.input,protectedRoots);await checkedParent(last.input);
   const before=await fs.lstat(last.input),intent=last.finderIntent;
   if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||!sameContentRevision(intent.proof,before)||before.mode!==intent.proof.mode||await fingerprint(last.input)!==intent.proof.fingerprint||!sameRevision(before,await fs.lstat(last.input)))throw changedError(last.input);
   assertWorkflowAuthorized(stillAllowed);last.status='running';journal.update(item.workflowRunId,'steps-completed',step,item.workflowSteps);
   last.finderEvidence=await require('./mac-finder-edit-journal').getFinderEditJournal().apply(item.workflowRunId,last.input,before,intent.action);
   last.output=last.input;last.status='completed';last.endedAt=new Date().toISOString();journal.update(item.workflowRunId,'done',step,item.workflowSteps);item.workflowStatus='completed';
  }catch(error){
   last.status='failed';last.error=error.message;if(error.code==='WORKFLOW_POLICY_CHANGED'){last.policyBlocked=true;item.configurationChanged=true;}last.endedAt=new Date().toISOString();item.workflowStatus='partial';item.error='Finder元数据修改未确认，保留实际文件和私有登记，不自动重试：'+error.message;
   try{journal.update(item.workflowRunId,'failed',step,item.workflowSteps);}catch(e){item.workflowJournalError=e.message;}
  }
  return true;
 }
 if(last?.type==='hiddenExtension'&&last.status==='pending-finalize'){
  try{
   await cleanupWorkflowRecoveries(item,trash,protectedRoots);
   if(item.replacementWarnings?.length)throw Error('恢复暂存未完全清理，不修改Finder属性');
   ensurePath(last.input,protectedRoots);assertWorkflowAuthorized(stillAllowed);last.status='running';journal.update(item.workflowRunId,'steps-completed',step,item.workflowSteps);
   last.hiddenEvidence=await require('./native-hidden-extension').applyHiddenExtension(last.input,last.hiddenIntent);
   last.output=last.input;last.status='completed';last.endedAt=new Date().toISOString();journal.update(item.workflowRunId,'done',step,item.workflowSteps);item.workflowStatus='completed';
  }catch(error){
   last.status='failed';last.error=error.message;if(error.code==='WORKFLOW_POLICY_CHANGED'){last.policyBlocked=true;item.configurationChanged=true;}last.endedAt=new Date().toISOString();item.workflowStatus='partial';item.error='Finder扩展名属性未确认完成，保留实际文件，不自动重试：'+error.message;
   try{journal.update(item.workflowRunId,'failed',step,item.workflowSteps);}catch(e){item.workflowJournalError=e.message;}
  }
  return true;
 }
 if(last?.type==='nativeReadonly'&&last.status==='pending-finalize'){
  try{
   await cleanupWorkflowRecoveries(item,trash,protectedRoots);
   if(item.replacementWarnings?.length)throw Error('恢复暂存未完全清理，不修改文件属性');
   ensurePath(last.input,protectedRoots);
   assertWorkflowAuthorized(stillAllowed);last.status='running';journal.update(item.workflowRunId,'steps-completed',step,item.workflowSteps);
   last.nativeEvidence=last.nativeIntent.attribute==='macImmutable'?await require('./mac-immutable-action').applyMacImmutable(last.input,last.nativeIntent):await require('./native-readonly').applyNativeReadonly(last.input,last.nativeIntent);
   last.output=last.input;last.status='completed';last.endedAt=new Date().toISOString();
   journal.update(item.workflowRunId,'done',step,item.workflowSteps);item.workflowStatus='completed';
  }catch(error){
   last.status='failed';last.error=error.message;if(error.code==='WORKFLOW_POLICY_CHANGED'){last.policyBlocked=true;item.configurationChanged=true;}last.endedAt=new Date().toISOString();item.workflowStatus='partial';item.error='系统只读或锁定属性未确认完成，保留实际文件，不自动重试：'+error.message;
   try{journal.update(item.workflowRunId,'failed',step,item.workflowSteps);}catch(e){item.workflowJournalError=e.message;}
  }
  return true;
 }
 // A native Finder bookmark may be tagged stale after the transaction's
 // private hardlinks are removed. Verify native link format and actual target
 // identity again before declaring the final step complete.
 if(last?.type==='macAlias'&&last.status==='completed'){
  try{
   if(item.replacementWarnings?.length)throw Error('Finder替身已有未确认恢复警告');
   const outcomes=await cleanupWorkflowRecoveries(item,trash,protectedRoots),retainedArtifact=await verifiedRetainedAliasArtifact(item,last,outcomes);
   if(item.replacementWarnings?.length&&!retainedArtifact)throw Error('Finder替身恢复暂存未全部核验');
   const archived=await fs.lstat(last.input),alias=await fs.lstat(last.output);
   if(archived.nlink!==1||!sameIdentity(archived,last.shortcutEvidence.targetIdentity)||await fingerprint(last.input)!==last.shortcutEvidence.targetFingerprint||await fingerprint(last.output)!==last.fingerprint)throw changedError(last.input);
   const result=await require('./platform-link').verify('macAlias',last.input,last.output);
   if(!sameRevision(archived,await optionalStat(fs,last.input))||!sameRevision(alias,await optionalStat(fs,last.output)))throw changedError(last.output);
   last.shortcutEvidence={...last.shortcutEvidence,...result,postCleanupVerified:true,recoveryArtifactRetained:retainedArtifact};
   journal.update(item.workflowRunId,'done',step,item.workflowSteps);item.workflowStatus='completed';
  }catch(error){
   last.status='failed';last.error=error.message;item.workflowStatus='partial';item.error='Finder替身清理后未通过原生核验；保留全部实际文件：'+error.message;
   try{journal.update(item.workflowRunId,'failed',step,item.workflowSteps);}catch(e){item.workflowJournalError=e.message;}
  }
  return true;
 }
 // Ordinary workflows preserve the existing journal-before-cleanup order.
 try{journal.update(item.workflowRunId,'done',step,item.workflowSteps);item.workflowStatus='completed';}
 catch(error){item.workflowStatus='history-pending';item.workflowJournalError=error.message;return true;}
 await cleanupWorkflowRecoveries(item,trash,protectedRoots);return true;
}
module.exports={verifyShortcutTarget,workflowRevision,checkWorkflowPaths,preflightWorkflow,runWorkflow,finalizeWorkflow,verifiedRetainedAliasArtifact};
