'use strict';
const {isOrganizingExcluded:organizingExcluded}=require('./temporary-files');
const path=require('node:path'),{randomUUID}=require('node:crypto');
const {signature}=require('../shared/file-signature');
const {pathKey}=require('../shared/path-key');
const {analyzeRenameCandidates,cleanNumberSuffix}=require('../shared/rename-candidates');
const {hasExactIdentity}=require('./safe-install');
const {NameLearning}=require('./name-learning');
const {pathPolicy,intersectsProtected,contains,protectionContains}=require('./sync-protection');
const {findOnlineOnly,syncRoots}=require('./cloud-files');
const {validateFileName}=require('./rename-history');
const {checkedParent,recheck,assertDirectoryChain,finalizeVerifiedCopy}=require('./verified-copy');
const {execute}=require('./organizer');
const {optionalStat}=require('./safe-install');
const taskHistory=require('../shared/task-history');
const filesystem=require('./filesystem');
const foldedName=name=>name.normalize('NFC').toLowerCase();
// Preserve exact legacy-safe sample IDs. For an unsafe integer, never
// make two distinct 64-bit identities share one feedback record. A rounded
// legacy sample is ambiguous: keep it, but do not count the same bucket twice.
function learningIdentity(stat){
 if(!hasExactIdentity(stat))return null;
 const oldId='file:'+stat.dev+':'+stat.ino;
 if(Number.isSafeInteger(stat.dev)&&Number.isSafeInteger(stat.ino)&&String(stat.dev)===stat.devExact&&String(stat.ino)===stat.inoExact)return {id:oldId,legacyId:null};
 if(!/^[1-9]\d{0,31}$/.test(stat.birthtimeNsExact||''))return null;
 return {id:'file-exact:'+stat.devExact+':'+stat.inoExact+':'+stat.birthtimeNsExact,legacyId:oldId};
}
const historyContract=item=>JSON.stringify([item.id,item.source,item.target,item.action,item.undoFingerprint,item.copyRecovery?.id,item.nameReviewRecovery?.copyRecovery?.id,item.inPlaceRename===true,item.nativeNameRename===true]);
const ACTIVE=item=>item?.id&&item.target&&!item.error&&!item.skipped&&!item.undoneAt&&!item.replacedAt&&!item.trashed&&!organizingExcluded(item.target);
function safeTitle(value){
 let s=String(value||'').normalize('NFKC').replace(/[<>:"/\\|?*\x00-\x1f]/g,' ').replace(/\s+/g,' ').trim().replace(/[. ]+$/,'');
 // Exclude apparent personal identifiers or contact details from suggested names.
 if(s.length<4||s.length>68||/\d{7,}|身份证|证(?:件|书)?(?:编)?号|手机号|手机号码|联系电话|\b[\w.+-]+@[\w.-]+\b/i.test(s))return '';
 if(/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(s))return '';
 return s;
}
function findDate(text){
 const m=String(text).slice(0,3500).match(/\b(20\d{2}|19\d{2})[年\-/.](\d{1,2})[月\-/.](\d{1,2})(?:日|号|\b)/u);
 if(!m)return null;const [y,mo,d]=m.slice(1).map(Number),date=new Date(Date.UTC(y,mo-1,d));if(date.getUTCFullYear()!==y||date.getUTCMonth()+1!==mo||date.getUTCDate()!==d)return null;
 return String(y)+'-'+String(mo).padStart(2,'0')+'-'+String(d).padStart(2,'0');
}
function candidates(text,filename){
 const lines=String(text||'').normalize('NFKC').split(/\r?\n/).map(x=>x.trim()).filter(Boolean).slice(0,40);
 const candidates=[];
 for(let i=0;i<lines.length;i++){
  const l=lines[i];const tagged=l.match(/^(?:标题|文件名称|文档名称|主题|title)\s*[:：]\s*(.+)$/i);
  const title=safeTitle(tagged?.[1]||l);
  if(!title)continue;
  const docHeading=/(?:通知|公告|报告|方案|说明|意见|公示|清单|登记表|申请表|统计表|采购表|会议纪要|计划|总结|合同|名单|验收表|成绩表)(?:[（(].*[）)])?$/u.test(title);
  if(tagged||docHeading)candidates.push({title,score:tagged?100:80-Math.min(i,30),evidence:tagged?'检测到明确标题字段':'检测到文档标题样式'});
  // PDF text layouts can contain a heading on a short first line; do not
  // generate a filename from arbitrary paragraph text when uncertain.
 }
 const heading=candidates.sort((a,b)=>b.score-a.score)[0];if(!heading)return{title:null,date:null,options:[],reason:'没有足够明确的标题，建议手动命名；不猜测内容'};
 const ext=path.extname(filename);const date=findDate(text);
 const names={title:heading.title+ext};
 if(date){names['date-title']=date+'_'+heading.title+ext;names['title-date']=heading.title+'_'+date+ext;names['year-title']=date.slice(0,4)+'年_'+heading.title+ext;}
 const options=Object.entries(names).map(([style,name])=>({style,name}));
 return{title:heading.title,date,options,reason:heading.evidence};
}
class NameReview{
 constructor({history,recognizer,dataDirectory,settings=()=>({}),saveHistory=async()=>{},broadcast=()=>{},fileSystem=filesystem}){Object.assign(this,{history,recognizer,settings,saveHistory,broadcast,fileSystem,dataDirectory});this.learner=new NameLearning(path.join(dataDirectory,'name-learning.json'));this.tokens=new Map();this.collisionCandidates=new Map();this.scanned=new Map();this.scanInfo=null;this.scanning=false;}
 roots(){return [...new Set([...(this.settings().syncProtectedRoots||[]),...syncRoots()])];}
 privateRoots(){return [this.dataDirectory,...(process.platform==='win32'?[process.env.SystemRoot,process.env.ProgramFiles,process.env['ProgramFiles(x86)']]:[]).filter(Boolean)];}
 async scan(folder,recursive=false){
  if(this.scanning)throw Error('已有命名扫描正在运行');
  this.scanning=true;try{
   const result=await this.fileSystem.scanNameReview(folder,recursive===true,this.roots(),this.privateRoots());
   this.scanned=new Map(result.rows.map(row=>{const id='scan-'+randomUUID();return[id,{id,target:row.file,scanRevision:row.revision,scanRoot:result.root,scan:true}];}));
   const {rows,...info}=result;this.scanInfo=info;this.tokens.clear();this.collisionCandidates.clear();return {...info,count:rows.length};
  }finally{this.scanning=false;}
 }
 async rescan(recursive){if(!this.scanInfo)throw Error('请先选择目录');if(recursive!==undefined&&typeof recursive!=='boolean')throw Error('扫描范围无效');return this.scan(this.scanInfo.root,recursive===undefined?this.scanInfo.recursive:recursive);}
 entriesForScope(scope='history'){
  const records=this.history(),archived=new Set(records.filter(h=>ACTIVE(h)&&h.versionArchive&&h.versionSourceRecordId).map(h=>h.versionSourceRecordId));
  const history=new Map();for(const h of records)if(ACTIVE(h)&&!archived.has(h.id)&&!history.has(pathKey(h.target)))history.set(pathKey(h.target),h);
  const unique=scope==='selected'?new Map():new Map(history);
  if(scope==='selected'||scope==='both')for(const h of this.scanned.values()){const key=pathKey(h.target);if(!unique.has(key))unique.set(key,history.get(key)||h);}
  return [...unique.values()];
 }
 list(options={},entries=this.entriesForScope(options.scope)){
  let {query='',mode='suggested',offset=0,limit=30}=options;
  const matches=analyzeRenameCandidates(entries).filter(e=>(mode==='all'||e.needsRename)&&[e.currentPath,e.reason].join(' ').toLowerCase().includes(String(query).toLowerCase().trim()));
  limit=Math.max(1,Math.min(100,Number(limit)||30));offset=Math.min(Math.max(0,Math.floor(Number(offset)||0)),Math.max(0,Math.floor((matches.length-1)/limit)*limit));
  return{total:matches.length,offset,nextOffset:offset+limit<matches.length?offset+limit:null,scanInfo:this.scanInfo,items:matches.slice(offset,offset+limit).map(e=>({id:e.item.id,file:e.currentPath,name:e.baseName,reason:e.reason||'手动整理',directory:!!e.item.directory,scan:!!e.item.scan}))};
 }
 async listLive(options={}){
  const entries=this.entriesForScope(options.scope);
  const snapshot=await require('./review-presence').reviewPresence(entries,{fileSystem:this.fileSystem,roots:this.roots()});
  const visible=options.mode==='all'?snapshot.entries:snapshot.entries.filter(h=>!h.nameReviewConfirmedAt&&!h.manualNameReview);
  return {...this.list(options,visible),missingCount:snapshot.missingCount,unknownCount:snapshot.unknownCount};
 }
 item(id){const h=this.history().find(x=>x.id===id);if(ACTIVE(h))return h;const scanned=this.scanned.get(id);if(scanned&&this.scanInfo&&contains(this.scanInfo.root,scanned.target))return scanned;throw Error('文件候选或历史记录无效，请刷新');}
 // Only existing UI candidate IDs can be inspected; no arbitrary paths, no
 // content recognition, no write or rule execution. A page never proves a
 // historical success applies to the current byte revision.
 async statusPage(ids){
  if(!Array.isArray(ids)||ids.length<1||ids.length>30||new Set(ids).size!==ids.length||ids.some(id=>typeof id!=='string'||id.length>128))throw Error('状态检查仅支持当前页1至30个候选');
  const rows=ids.map(id=>({id,entry:this.item(id)})),rs=require('./rule-state'),{hasExactIdentity,sameRevision}=require('./safe-install'),{hasRecoveryPath,isTemporaryName}=require('./temporary-files'),{readAttributes,isStrictUnknown,isOnlineOnly}=require('./cloud-files');
  const guard=file=>{
   if(typeof file!=='string'||!path.isAbsolute(file)||path.resolve(file)!==file||hasRecoveryPath(file)||isTemporaryName(path.basename(file))||pathPolicy(file,this.roots())||intersectsProtected(file,this.roots())||
    [...this.privateRoots(),...(process.platform==='darwin'?['/System','/Library']:[])].some(root=>protectionContains(root,file)))throw Error('受保护、临时或应用私有路径，不检查');
  };
  const matchesRevision=async(file,before)=>{const current=await this.fileSystem.lstat(file);return sameRevision(before,current)&&current.birthtimeNsExact===before.birthtimeNsExact;};
  const eligible=[],results=new Map();
  for(const {id,entry} of rows){try{
   const file=entry.target;guard(file);const parents=await checkedParent(file),before=await this.fileSystem.lstat(file);
   if(!before.isFile()||before.isSymbolicLink()||!hasExactIdentity(before)||!before.birthtimeNsExact)throw Error('不是可靠的普通文件身份');
   if(entry.scan&&signature(before)!==entry.scanRevision)throw Error('扫描后文件已变化，请重新扫描');
   eligible.push({id,entry,file,parents,before});
  }catch(e){results.set(id,{id,status:'unknown',reason:e.message});}}
  let local=eligible.map(()=>true);
  if(process.platform==='win32'&&eligible.length){try{const attrs=await readAttributes(eligible.map(x=>x.file),{recursiveDirectories:false,timeoutMs:5000});local=eligible.map((_,i)=>attrs.length===eligible.length&&!isStrictUnknown(attrs[i])&&!isOnlineOnly(attrs[i]));}catch{local=eligible.map(()=>false);}}
  for(let i=0;i<eligible.length;i++){const {id,entry,file,parents,before}=eligible[i];try{
   if(!local[i])throw Error('仅在线、重解析点或本机状态未知');
   guard(file);await recheck(parents);if(this.item(id).target!==file||!await matchesRevision(file,before))throw Error('文件身份或修订已改变，请刷新');
   const evidence=rs.inspectRecordedState(file,before);guard(file);await recheck(parents);if(this.item(id).target!==file||!await matchesRevision(file,before))throw Error('检查期间文件已变化，请刷新');
   results.set(id,{id,status:!evidence.available?'unknown':evidence.pending.length?'blocked':evidence.successes.length?'historical-success':evidence.observed?'observed':'no-record',...evidence});
  }catch(e){results.set(id,{id,status:'unknown',reason:e.message});}}
  return {checkedAt:new Date().toISOString(),readOnly:true,rows:ids.map(id=>results.get(id))};
 }
 async prepare(id){
  if(this.settings().nameReviewEnabled===false)throw Error('开发者设置已关闭智能内容预览');
  const h=this.item(id),file=h.target,contract=h.scan?null:historyContract(h);
  if(this.privateRoots().some(root=>contains(root,file)))throw Error('应用或系统私有目录不允许内容预览或改名');
  const policy=pathPolicy(file,this.roots());if(policy&&(h.scan||policy.kind!=='protected'||(await findOnlineOnly([file],{strictRoots:this.roots()})).has(file)))throw Error('同步文件可能未完整下载或状态未知，未读取内容，请先复制到非同步的普通本机目录，或在Windows核验无重解析属性的本机副本');
  const parents=await checkedParent(file);await assertDirectoryChain(parents,this.fileSystem);
  const before=await this.fileSystem.lstat(file);
  if(h.scan&&signature(before)!==h.scanRevision)throw Error('文件扫描后已变化，请刷新目录');
  if(!before.isFile()||before.isSymbolicLink())throw Error('仅支持普通文件的内容预览');
  const snapshot=signature(before);let localMetadata=null,localMetadataError='',observed=null,recentRuleSuccess=[];try{const rs=require('./rule-state');if(rs.configured()){observed=rs.arrival(file,before);recentRuleSuccess=rs.recentSuccess(before);}}catch{}try{localMetadata=await require('./local-metadata').readLocalMetadata(file,before);}catch(e){localMetadataError=e.message;}let view={text:'',image:null,contentError:'',imageError:''};
  try{view=await this.recognizer.text(file,{preview:true});}catch(e){view.contentError=e.message;}
  await assertDirectoryChain(parents,this.fileSystem);
  if(this.item(id).target!==file||signature(await this.fileSystem.lstat(file))!==snapshot)throw Error('文件在预览期间变化，请重新预览');
  const suggestion=candidates(view.text||'',path.basename(file));
  const cleanedSuffix=cleanNumberSuffix(path.basename(file),false);
  if(cleanedSuffix&&cleanedSuffix!==path.basename(file)){
   suggestion.options=[{style:'clean-number-suffix',name:cleanedSuffix},...suggestion.options.filter(o=>o.name!==cleanedSuffix)];
   suggestion.reason='发现可清理的末尾重复编号；确认前核对是否存在同名文件。'+suggestion.reason;
  }
  let learned=null,vector=[],exampleId=null,modelGeneration=null,legacyExampleId=null,modelWarning='';
  const prefs=this.settings(),required=prefs.nameLearningMinExamples||3;
  // Only concrete, available content templates are learnable. The user can
  // still choose a manual or numeric-suffix name without training the model.
  let learning={state:'disabled',canLearn:false,samples:0,independentSamples:0,required};
  if(prefs.nameLearning===true){
   const templates=suggestion.options.filter(o=>o.style!=='clean-number-suffix');
   learning={...learning,state:templates.length?'unavailable':'no-template'};
   if(templates.length)try{
    const identity=learningIdentity(before);
    if(!identity)modelWarning='文件精确身份不可用，不记录学习样本；仍可手动命名';
    else{
     const m=await this.learner.prepare(view.text||'',{threshold:(prefs.nameLearningThreshold||30)/100,minExamples:required},identity.id,identity.legacyId);
     vector=m.vector;exampleId=m.exampleId;modelGeneration=m.generation;legacyExampleId=m.legacyExampleId;
     learning={...learning,samples:m.count,independentSamples:m.independentCount,canLearn:vector.length>=3&&!m.legacyAmbiguous};
     if(m.legacyAmbiguous){learning.state='unavailable';modelWarning='旧学习样本身份可能重叠，保留旧记录但不重复学习；仍可手动命名';}
     else if(vector.length<3)learning.state='insufficient-text';
     else if(m.prediction&&templates.some(o=>o.style===m.prediction.style)){
      learned=m.prediction;learning.state='recommended';
      suggestion.options.sort((a,b)=>Number(b.style===learned.style)-Number(a.style===learned.style));
     }else if(m.prediction)learning.state='style-unavailable';
     else learning.state=m.independentCount<required?'insufficient-samples':'no-match';
    }
   }catch(e){learning.state='unavailable';learning.canLearn=false;modelWarning='本地学习记录不可读；仍可手动命名';}
  }
  await this.verifyBinding({id,file,snapshot,parents,contract,birthtimeNsExact:before.birthtimeNsExact},false);
  const now=Date.now();for(const [token,v] of this.tokens)if(v.expires<=now)this.tokens.delete(token);if(this.tokens.size>=32)this.tokens.delete(this.tokens.keys().next().value);
  const token=randomUUID();this.tokens.set(token,{id,file,snapshot,parents,contract,birthtimeNsExact:before.birthtimeNsExact,expires:now+15*60000,options:suggestion.options,vector,exampleId,modelGeneration,legacyExampleId,canLearn:learning.canLearn});
  return{token,file,localMetadata,localMetadataError,observed,recentRuleSuccess,originalName:path.basename(file),reason:suggestion.reason,options:suggestion.options,learned,learning,modelWarning,excerpt:String(view.text||'').slice(0,4000),image:view.image||null,contentError:view.contentError||'',imageError:view.imageError||'',offline:true};
 }
 assertHistoryBinding(pending){
  const current=this.item(pending.id),bound=this.history().filter(h=>ACTIVE(h)&&pathKey(h.target)===pathKey(pending.file));
  if(pending.contract===null?(bound.length>0||!current.scan):bound.length!==1||historyContract(bound[0])!==pending.contract||historyContract(current)!==pending.contract)throw Error('命名原历史关联已变化，请重新预览');
  return current;
 }
 async verifyBinding(pending,checkEditPolicy=true){
  if(this.settings().nameReviewEnabled===false)throw Error('智能命名已关闭');
  const current=this.assertHistoryBinding(pending),file=current.target;
  if(file!==pending.file||this.privateRoots().some(root=>contains(root,file))||checkEditPolicy&&intersectsProtected(file,this.roots()))throw Error('文件路径变化或受到保护，不自动改名');
  await assertDirectoryChain(pending.parents,this.fileSystem);
  const st=await this.fileSystem.lstat(file);
  if(!st.isFile()||st.isSymbolicLink()||signature(st)!==pending.snapshot||pending.birthtimeNsExact!==undefined&&st.birthtimeNsExact!==pending.birthtimeNsExact)throw Error('文件已变更，请重新预览');
  await assertDirectoryChain(pending.parents,this.fileSystem);
  if(this.assertHistoryBinding(pending).target!==file||this.privateRoots().some(root=>contains(root,file))||checkEditPolicy&&intersectsProtected(file,this.roots())||this.settings().nameReviewEnabled===false)throw Error('文件路径或安全设置已变化，请重新预览');
  return st;
 }
 async assertPending(token,withStat=false){
  const pending=this.tokens.get(token);
  if(!pending||pending.expires<Date.now()){this.tokens.delete(token);throw Error('预览已过期，请重新查看文件');}
  try{
   const stat=await this.verifyBinding(pending);
   if(this.tokens.get(token)!==pending||pending.expires<Date.now())throw Error('预览已过期，请重新查看文件');
   return withStat?{pending,stat}:pending;
  }catch(error){this.tokens.delete(token);throw error;}
 }
 collisionItem(id){
  const entry=this.collisionCandidates.get(id);
  if(!entry||entry.expires<Date.now()||!this.tokens.has(entry.sourceToken))return null;
  return entry;
 }
 async checkTarget(token,newName){
  const p=await this.assertPending(token),clean=validateFileName(newName),file=p.file;
  if(path.extname(clean)!==path.extname(file))throw Error('内容命名不得改变文件扩展名');
  if(pathKey(path.join(path.dirname(file),clean))===pathKey(file))return {status:'available'};
  const target=path.join(path.dirname(file),clean),occupied=await optionalStat(this.fileSystem,target);
  const names=process.platform==='linux'?await this.fileSystem.readdir(path.dirname(file)):[],folded=new Set(names.map(foldedName)),equivalent=names.filter(x=>foldedName(x)===foldedName(clean));
  if(!occupied&&!equivalent.length){await this.assertPending(token);return {status:'available'};}
  const ext=path.extname(clean),base=clean.slice(0,clean.length-ext.length);let alternate=null;
  for(let i=0;i<100;i++){
    const suffix='_保留副本'+(i?'-'+(i+1):'')+ext;
    let stem='';for(const ch of base){if(Buffer.byteLength(stem+ch+suffix,'utf8')>240||(stem+ch+suffix).length>240)break;stem+=ch;}
    if(!stem)break;
    const name=validateFileName(stem+suffix);
    if(!folded.has(foldedName(name))&&!await optionalStat(this.fileSystem,path.join(path.dirname(file),name))){alternate=name;break;}
  }
  await this.assertPending(token);
  const info={status:'collision',target,alternate,original:path.basename(file),desired:clean};
  if(!occupied||equivalent.some(x=>x!==clean))return {...info,reason:'存在大小写或Unicode等价名称，不授予模糊回收；请选择不冲突的名称'};
  if(!occupied.isFile()||occupied.isSymbolicLink()||!hasExactIdentity(occupied)||occupied.nlink!==1||organizingExcluded(target)||intersectsProtected(target,this.roots()))return {...info,reason:'同名位置不是独立且可核验的普通文件，仅允许保留两份'};
  if((await findOnlineOnly([file,target],{strictRoots:this.roots()})).size)return {...info,reason:'内容仅在线或状态未知，仅允许安全改名到不冲突名称'};
  await this.assertPending(token);
  const now=Date.now();for(const [id,c]of this.collisionCandidates)if(c.expires<=now||!this.tokens.has(c.sourceToken))this.collisionCandidates.delete(id);
  while(this.collisionCandidates.size>=32)this.collisionCandidates.delete(this.collisionCandidates.keys().next().value);
  const existingId='collision-'+randomUUID();
  this.collisionCandidates.set(existingId,{id:existingId,target,scanRevision:signature(occupied),scan:true,sourceToken:token,expires:p.expires});
  return {...info,currentId:p.id,existingId};
 }
 async confirm(token,newName,learn){
  const {pending,stat}=await this.assertPending(token,true),file=pending.file;
  const clean=validateFileName(newName);
  if(path.extname(clean)!==path.extname(file))throw Error('内容命名不得改变文件扩展名');
  if(clean===path.basename(file)){this.tokens.delete(token);return{updated:null,learned:false,learningWarning:''};}
  const target=path.join(path.dirname(file),clean);
  if(pathKey(target)===pathKey(file)||process.platform==='linux'&&foldedName(clean)===foldedName(path.basename(file)))throw Error('仅改变大小写的重命名请使用批量改名');
  if(await optionalStat(this.fileSystem,target))throw Error('同目录已存在同名项目，不覆盖');
  await this.assertPending(token);this.tokens.delete(token);
  const check=()=>this.verifyBinding(pending);
  let result,nativeJournal=null;
  if(['linux','darwin','win32'].includes(process.platform)){
   const bound=require('./in-place-rename-plan'),binding=bound.renameBinding(file,target,stat,pending.parents),item={source:file,target,action:'move',directory:false,conflictPolicy:'skip',inPlaceRename:true,renameBinding:binding};
   if(!pending.birthtimeNsExact||!hasExactIdentity(stat)||stat.nlink!==1)throw Error('人工命名缺少独立精确文件身份，保留原件');
   await bound.assertRenameBinding(item);await check();
   result=await execute(item,check,null,()=>{},null,null,false,{protectedRoots:()=>[...this.roots(),...this.privateRoots()]});
  }else try{result=await execute({source:file,target,action:'move',directory:false,conflictPolicy:'skip',allowCustodyMove:false},check,null,()=>{},null,null,false,{protectedRoots:()=>[...this.roots(),...this.privateRoots()]});}
  catch(error){
   const cause=error.code==='MOVE_RETIREMENT_UNSAFE'?error.cause:error;
   const linkError=['UNKNOWN','ENOTSUP','EOPNOTSUPP','EXDEV','EPERM','EACCES','EINVAL'].includes(cause?.code)&&(cause.syscall==='link'||/\blink ['"]/i.test(cause.message||''));
   if(!linkError||error.retainedTarget||cause.retainedTarget)throw error;
   // A pure failed link is not a successful rename. Confirm that the exact
   // original revision is untouched and the desired name is still absent
   // before using the platform's exclusive (no replace) same-directory move.
   await check();if(await optionalStat(this.fileSystem,target)||stat.nlink!==1||!hasExactIdentity(stat))throw Error('文件系统不能安全建立硬链接，且原件或目标状态不能确认，未改名');
   const hash=await this.fileSystem.fingerprint(file);await check();
   const temporary=[{id:pending.id,target:file,source:file,action:'move',undoFingerprint:hash,directory:false}];
   const rename=require('./rename-history');
   nativeJournal=await rename.renameHistoryEntries(temporary,[{id:pending.id,newName:clean,expectedRevision:pending.snapshot}],null,{retainJournal:true,exclusiveMove:true,expectedParents:pending.parents});
   if(nativeJournal.length!==1||nativeJournal[0].target!==target||await this.fileSystem.fingerprint(target)!==hash)throw Error('独占改名未核验，保留恢复登记，请检查恢复中心');
   result={source:file,target,action:'move',directory:false,undoFingerprint:hash,nativeNameRename:true};
  }
  if(!result.undoFingerprint||result.skipped||result.target!==target)throw Error('重命名未得到已验证的目标');
  const recoveryId=result.copyRecovery?.id||nativeJournal?.recoveryTransactionId;
  try{await assertDirectoryChain(pending.parents,this.fileSystem);this.assertHistoryBinding(pending);}
  catch(error){if(recoveryId)await require('./recovery-registry').markRecovery(recoveryId,'recovery-required',{note:error.message});throw Error('改名后原目录或历史关联变化，保留恢复登记，不自动重试：'+error.message);}
  const history=this.history(),key=pathKey(file);let updated;
  const existing=history.findIndex(x=>ACTIVE(x)&&pathKey(x.target)===key);
  if(existing>=0){
   // Keep the original operation and its original undo proof unchanged.
   const prior=history[existing],currentRecovery=result.copyRecovery?{source:file,target,copyRecovery:result.copyRecovery,undoFingerprint:result.undoFingerprint}:null;
   const recoveries=[...(prior.nameReviewRecoveries||[])];if(prior.nameReviewRecovery&&!recoveries.some(x=>x.copyRecovery?.id===prior.nameReviewRecovery.copyRecovery?.id))recoveries.push(prior.nameReviewRecovery);if(currentRecovery)recoveries.push(currentRecovery);
   updated={...prior,target,renamedAt:new Date().toISOString(),nameReviewConfirmedAt:new Date().toISOString(),nameReviewRecoveryId:result.copyRecovery?.id||nativeJournal?.recoveryTransactionId,...(currentRecovery?{nameReviewRecovery:currentRecovery,nameReviewRecoveries:recoveries}:{}),...(nativeJournal?{nativeNameRename:true}:{})};history[existing]=updated;
   for(let i=0;i<history.length;i++)if(history[i]?.replacedAt&&pathKey(history[i].replacement||'')===key)history[i]={...history[i],replacement:target};
  }else{
   updated={...result,id:randomUUID(),ruleName:'手动命名整理',manualNameReview:true,nameReviewConfirmedAt:new Date().toISOString(),time:new Date().toISOString()};taskHistory.stamp([updated],{id:randomUUID(),label:'手动命名整理',startedAt:updated.time});history.unshift(updated);
  }
  await this.saveHistory();let cleanup;
  try{await assertDirectoryChain(pending.parents,this.fileSystem);}
  catch(error){
   if(recoveryId){const {markRecovery}=require('./recovery-registry');await markRecovery(recoveryId,'history-saved');await markRecovery(recoveryId,'cleanup-pending',{note:error.message});}
   cleanup={complete:false,reason:error.message};
  }
  if(!cleanup)cleanup=nativeJournal?await require('./rename-history').finalizeRenameRecovery(nativeJournal):await finalizeVerifiedCopy(result);
  const cleanupWarning=cleanup?.complete===false?'已改名，恢复中心保留原件：'+cleanup.reason:'';
  for(const [id,row]of this.scanned)if(pathKey(row.target)===key)this.scanned.delete(id);
  this.broadcast();
  const updatedRows=[updated];
  let learned=false,learningWarning='';
  if(updatedRows.length&&learn&&pending.canLearn&&this.settings().nameLearning===true){const style=pending.options.find(x=>x.name===clean)?.style;if(style&&style!=='clean-number-suffix')try{learned=await this.learner.add(pending.vector,style,pending.exampleId,pending.modelGeneration,pending.legacyExampleId);}catch(e){learningWarning='已改名，但本地学习保存失败';}}
  return{updated:updatedRows[0]||null,learned,learningWarning,cleanupWarning};
 }
}
module.exports={NameReview,candidates,learningIdentity,safeTitle,findDate};
