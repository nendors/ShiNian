'use strict';
// Explicit local one-way incremental copy. Never deletes an extra target,
// and overwrites only a previously managed, content-identical destination
// when user chose that policy. All file writes reuse verified transactions.
const path=require('node:path'),{randomUUID,createHash}=require('node:crypto'),fs=require('./filesystem');
const {pathKey,samePath}=require('../shared/path-key'),{contains,protectionContains,hasSyncPrivatePath,intersectsProtected}=require('./sync-protection');
const {hasRecoveryPath,isTemporaryName}=require('./temporary-files'),{hasExactIdentity,sameIdentity,sameRevision,sameContentRevision,optionalStat,changedError}=require('./safe-install');
const {checkedParent,recheck,finalizeVerifiedCopy}=require('./verified-copy'),{finalizeOverwrite}=require('./verified-overwrite'),{execute}=require('./organizer');
const {proofOf}=require('./recovery-format'),taskHistory=require('../shared/task-history');
const {readAttributes,isStrictUnknown,isOnlineOnly}=require('./cloud-files');
const LIMIT=10000;
const fail=message=>Object.assign(Error('增量同步：'+message),{code:'INCREMENTAL_SYNC_INVALID'});
const key=relative=>relative.normalize('NFC').toLowerCase();
const pairId=(source,target)=>createHash('sha256').update(JSON.stringify([pathKey(source),pathKey(target)])).digest('hex');
function eligibleRoots(source,target,protectedRoots,watchRoots,privateRoots=[]){
 if(typeof source!=='string'||typeof target!=='string'||!path.isAbsolute(source)||!path.isAbsolute(target)||/[\x00-\x1f]/.test(source+target)||process.platform==='win32'&&([source,target].some(p=>p.startsWith('\\\\'))))throw fail('仅支持明确选择的本机绝对目录');
 if(hasSyncPrivatePath(source)||hasSyncPrivatePath(target))throw fail('同步客户端内部目录不参与增量同步，保留原件');
 if(privateRoots.some(root=>typeof root==='string'&&path.isAbsolute(root)&&[source,target].some(p=>protectionContains(root,p)||protectionContains(p,root))))throw fail('应用或系统私有目录不参与增量同步，保留原件');
 if(protectionContains(source,target)||protectionContains(target,source)||hasRecoveryPath(source)||hasRecoveryPath(target))throw fail('来源与目标须为不重叠的独立本地目录（包括疑似名称别名）');
 if(source===path.parse(source).root||target===path.parse(target).root)throw fail('不支持整个磁盘根目录');
 if(intersectsProtected(source,protectedRoots)||intersectsProtected(target,protectedRoots))throw fail('同步保护或客户端内部目录不参与增量覆盖；使用安全归档功能');
 if(watchRoots.some(root=>protectionContains(target,root)||protectionContains(root,target)))throw fail('增量目标不能位于自动整理来源内或包含来源，避免重复触发');
}
const validRoot=s=>hasExactIdentity(s)&&typeof s.birthtimeNsExact==='string'&&/^\d{1,24}$/.test(s.birthtimeNsExact)&&BigInt(s.birthtimeNsExact)>0n;
const sameRoot=(a,b)=>validRoot(a)&&validRoot(b)&&sameIdentity(a,b)&&a.birthtimeNsExact===b.birthtimeNsExact;
const rootEvidence=s=>({...proofOf(s),birthtimeNsExact:s.birthtimeNsExact});
async function rootProof(root){const parents=await checkedParent(path.join(root,'_')),st=await fs.lstat(root);if(!st.isDirectory()||st.isSymbolicLink()||!validRoot(st))throw fail('选择目录不是身份可核验的普通目录');await recheck(parents);if(!sameRoot(st,await fs.lstat(root)))throw fail('目录身份已经变化');return st;}
async function checkedRoots(source,target,expected){
 const a=await rootProof(source),b=await rootProof(target);
 if(!validRoot(expected.source)||!validRoot(expected.target))throw fail('原登记缺少可靠创建标记，请重新选择并预览（旧自动任务须重新添加）');
 if(!sameRoot(expected.source,a)||!sameRoot(expected.target,b)||sameIdentity(a,b))throw fail('来源或目标目录已替换，请重新选择并预览');
}
async function localResidency(files,recursive=false){
 if(process.platform!=='win32')return true;
 try{const attrs=await readAttributes(files,{recursiveDirectories:recursive,timeoutMs:recursive?20000:5000});return attrs.length===files.length&&attrs.every(n=>!isStrictUnknown(n)&&!isOnlineOnly(n));}catch{return false;}
}
async function requireResidency(residency,files,recursive=false){if(!await residency(files,recursive))throw fail('目录或文件仅在线、存在重解析点或本机状态未知，保留原件');}
async function inventory(root){
 const rows=await fs.treeSnapshot(root);if(rows.length>LIMIT+1)throw fail('单个目录超过1万项，请拆分同步');
 const map=new Map();
 for(const row of rows){if(!row.relative)continue;const k=key(row.relative);if(map.has(k))throw fail('目录存在大小写或Unicode名称冲突：'+row.relative);map.set(k,row);}
 return map;
}
async function inspectFile(file,expected){
 const parents=await checkedParent(file),stat=await fs.lstat(file);
 if(!stat.isFile()||stat.isSymbolicLink()||!hasExactIdentity(stat)||expected&&!sameRevision(stat,expected))throw changedError(file);
 await recheck(parents);const fingerprint=await fs.fingerprint(file);
 await recheck(parents);const after=await fs.lstat(file);
 if(!sameRevision(stat,after)||stat.birthtimeNsExact!==after.birthtimeNsExact)throw changedError(file);
 return{stat,fingerprint};
}
async function inspectEmptyDirectory(file,expected){
 const parents=await checkedParent(path.join(file,'_')),st=await fs.lstat(file);
 if(!st.isDirectory()||st.isSymbolicLink()||!validRoot(st)||expected&&!sameRevision(st,expected)||(await fs.readdir(file)).length)throw changedError(file);
 await recheck(parents);const fingerprint=await fs.fingerprint(file);
 await recheck(parents);const after=await fs.lstat(file);
 if(!sameRevision(st,after)||st.birthtimeNsExact!==after.birthtimeNsExact)throw changedError(file);
 return {stat:st,fingerprint};
}
function targetRelativeSafe(rel){return rel.split(path.sep).every(n=>n&&n!=='.'&&n!=='..'&&!/[<>:"/\\|?*\x00-\x1f]/.test(n)&&!/[. ]$/.test(n)&&! /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(n));}
function managed(history,pair){
 const found=new Map();for(const h of history){if(h.localSync?.pair!==pair||h.error||h.skipped||h.undoneAt||h.replacedAt||!h.localSync.targetProof)continue;const k=key(h.localSync.relative);if(!found.has(k))found.set(k,h);}return found;
}
async function buildSyncPlan(source,target,{history=[],overwriteManaged=false,includeEmptyFolders=false,reviewExtras=false,protectedRoots=[],watchRoots=[],privateRoots=[],cloudCheck=async()=>new Set(),progress=()=>{},guard=null,residency=localResidency}={}){
 if(typeof source!=='string'||typeof target!=='string'||!path.isAbsolute(source)||!path.isAbsolute(target))throw fail('必须明确选择两个绝对目录');
 source=path.resolve(source);target=path.resolve(target);
 if(guard)await guard();eligibleRoots(source,target,protectedRoots,watchRoots,privateRoots);const roots={source:await rootProof(source),target:await rootProof(target)};
 if(sameIdentity(roots.source,roots.target))throw fail('来源与目标实际相同');
 await requireResidency(residency,[source,target],true);
 if((await cloudCheck([source,target],{strictRoots:protectedRoots})).size)throw fail('目录包含仅在线内容或同步状态未知，保留原件');
 const [from,to]=await Promise.all([inventory(source),inventory(target)]),pair=pairId(source,target),previous=managed(history,pair),rows=[];const nonemptyParents=new Set([...from.values()].map(row=>key(path.dirname(row.relative))));
 for(const [k,entry] of from){
  const directory=entry.kind==='directory';if(entry.kind!=='file'&&!(includeEmptyFolders&&directory&&!nonemptyParents.has(k)))continue;
  if(guard&&rows.length%25===0)await guard();
  const relative=entry.relative,a=path.join(source,relative),b=path.join(target,relative),other=to.get(k);
  let status='add',reason='',actual=null,destination=null,ancestorConflict=false;
  for(let prefix=path.dirname(relative);prefix!=='.';prefix=path.dirname(prefix)){const dest=to.get(key(prefix));if(dest&&(dest.kind!=='directory'||dest.relative!==prefix)){ancestorConflict=true;break;}if(path.dirname(prefix)===prefix)break;}
  if(!targetRelativeSafe(relative)||!contains(source,a)||!contains(target,b))status='conflict',reason='路径不适合作为可移植归档';
  else if(relative.split(path.sep).some(isTemporaryName))status='ignored',reason='临时或未完成下载文件，保留不复制';
  else if(ancestorConflict)status='conflict',reason='目标上级路径存在名称或类型冲突';
  else if(other&&other.relative!==relative)status='conflict',reason='目标存在不同大小写或Unicode形式的同名项';
  else if(other&&other.kind!==entry.kind)status='conflict',reason='目标已有不同类型同名项';
  else if(directory&&other)status='same',reason='目标已有目录及可能的内容，全部保留';
  else{
   try{
    actual=directory?await inspectEmptyDirectory(a,entry):await inspectFile(a,entry);
    if(other){destination=await inspectFile(b,other);const managedRecord=previous.get(k);
     if(actual.fingerprint===destination.fingerprint)status='same';
     else if(overwriteManaged&&managedRecord&&sameContentRevision(destination.stat,managedRecord.localSync.targetProof)&&destination.fingerprint===managedRecord.localSync.targetFingerprint)status='update',reason='上次受管目标身份和内容未变，保留旧版到回收站';
     else status='conflict',reason='目标存在不同内容或无可靠历史；不会覆盖';
    }
   }catch(e){status='conflict';reason=e.message;}
  }
  rows.push({relative,source:a,target:b,status,reason,actual,destination,directory});
  if(rows.length%25===0)progress('正在核验增量同步…',{phase:'verification',source:a,processed:rows.length,total:from.size});
 }
 // An absent source is not evidence that a target should be deleted. Manual
 // review identifies historical managed targets and explicitly keeps all extras.
 const extraEntries=[...to].filter(([k,e])=>e.kind==='file'&&!from.has(k)),extras=extraEntries.length;
 const extraBreakdown={managedUnchanged:0,changedOrUnverified:0,unmanaged:0},possibleMoves=new Map(),candidateAdds=new Map();
 if(reviewExtras)for(const row of rows)if(row.status==='add'&&!row.directory&&row.actual?.fingerprint){const found=candidateAdds.get(row.actual.fingerprint)||[];found.push(row.relative);candidateAdds.set(row.actual.fingerprint,found);}
 if(reviewExtras)for(const [k,entry] of extraEntries){
  if(guard&&rows.length%25===0)await guard();
  const relative=entry.relative,b=path.join(target,relative),a=path.join(source,relative),prior=previous.get(k);
  let status='extra-unmanaged',reason='来源未发现同名文件，目标无本同步历史，保持不动';
  if(prior){
   status='extra-changed';reason='上次同步目标的身份或内容不能确认，保留';
   try{
    if(!targetRelativeSafe(relative)||relative.split(path.sep).some(isTemporaryName)||!contains(target,b)||!contains(source,a)||await optionalStat(fs,a))throw Error('路径或来源状态变化');
    const parents=await checkedParent(b),current=await fs.lstat(b);
    if(!current.isFile()||current.isSymbolicLink()||!sameRevision(current,entry)||!sameContentRevision(current,prior.localSync.targetProof))throw Error('目标身份或修改标记变化');
    const proof=await inspectFile(b,current);await recheck(parents);
    if(proof.fingerprint===prior.localSync.targetFingerprint){status='extra-managed';reason='上次同步目标身份和内容相同，但来源本次缺失；可能移动、改名或删除，暂保留';}
   }catch(e){reason='目标或来源状态未知/已改变，保留：'+e.message;}
  }
  extraBreakdown[status==='extra-managed'?'managedUnchanged':status==='extra-changed'?'changedOrUnverified':'unmanaged']++;
  const extraRow={relative,source:a,target:b,status,reason,directory:false};rows.push(extraRow);
  if(status==='extra-managed'){const fp=prior.localSync.targetFingerprint,found=possibleMoves.get(fp)||[];found.push(extraRow);possibleMoves.set(fp,found);}
  if(rows.length%25===0)progress('核对目标额外文件（只读）…',{phase:'verification',source:b,processed:rows.length,total:from.size+extras});
 }
 for(const [fp,old] of possibleMoves){const added=candidateAdds.get(fp);if(old.length===1&&added?.length===1)old[0].reason+='；新来源 '+added[0]+' 内容相同，可能是改名或移动（仅提示，不改变同步动作）';}
 await checkedRoots(source,target,roots);
 return{source,target,roots,pair,overwriteManaged,includeEmptyFolders,rows,extras,extraBreakdown:reviewExtras?extraBreakdown:null};
}
function summarize(plan){
 const counts={add:0,update:0,same:0,conflict:0,extra:plan.extras};if(plan.includeEmptyFolders)counts.emptyFolders=0;
 for(const row of plan.rows){if(row.status.startsWith('extra-'))continue;counts[row.status]=(counts[row.status]||0)+1;if(row.directory&&row.status==='add')counts.emptyFolders=(counts.emptyFolders||0)+1;}
 return counts;
}
class IncrementalSync{
 constructor({settings,history,save,broadcast=()=>{},trash,cloudCheck,progress=()=>{},guard=null,residency=localResidency,privateRoots=()=>[]}){
  this.settings=settings;this.history=history;this.save=save;this.broadcast=broadcast;this.trash=trash;this.cloudCheck=cloudCheck;this.progress=progress;this.guard=guard;this.residency=residency;this.privateRoots=privateRoots;this.plan=null;this.conflictPlan=null;
 }
 options(overwriteManaged,includeEmptyFolders=false){const cfg=this.settings();return{history:this.history(),overwriteManaged,includeEmptyFolders,protectedRoots:cfg.syncProtectedRoots||[],watchRoots:cfg.watches||[],privateRoots:this.privateRoots(),cloudCheck:this.cloudCheck,progress:this.progress,guard:this.guard,residency:this.residency};}
 async preview(source,target,overwriteManaged=false,includeEmptyFolders=false,reviewExtras=!this.guard){
  this.conflictPlan=null;const plan=await buildSyncPlan(source,target,{...this.options(overwriteManaged===true,includeEmptyFolders===true),reviewExtras:reviewExtras===true});this.plan={...plan,token:randomUUID(),expires:Date.now()+600000};return this.page(this.plan.token,0);
 }
 page(token,offset=0){
  const plan=this.plan;if(!plan||plan.token!==token||Date.now()>plan.expires)throw fail('预览已失效');
  offset=Math.max(0,Math.min(plan.rows.length,Math.floor(Number(offset)||0)));return{token,source:plan.source,target:plan.target,counts:summarize(plan),extraBreakdown:plan.extraBreakdown,total:plan.rows.length,offset,rows:plan.rows.slice(offset,offset+25).map(({relative,status,reason,directory,actual,destination})=>({relative,status,reason,directory,canKeepBoth:!this.guard&&status==='conflict'&&!directory&&!!actual&&!!destination&&actual.fingerprint!==destination.fingerprint})),nextOffset:offset+25<plan.rows.length?offset+25:null};
 }
 async prepareConflict(token,relative){
  this.conflictPlan=null;const plan=this.plan;
  if(this.guard||!plan||plan.token!==token||Date.now()>plan.expires)throw fail('手动冲突预览已失效');
  const row=plan.rows.find(r=>r.relative===relative&&r.status==='conflict'&&!r.directory&&r.actual&&r.destination&&r.actual.fingerprint!==r.destination.fingerprint);
  if(!row)throw fail('仅支持已核验的同名不同内容普通文件，不处理路径或类型冲突');
  const cfg=this.options(false);eligibleRoots(plan.source,plan.target,cfg.protectedRoots,cfg.watchRoots,cfg.privateRoots);await checkedRoots(plan.source,plan.target,plan.roots);
  const parsed=path.parse(row.target),leaf=parsed.name+' (来源副本 '+row.actual.fingerprint.slice(0,12)+')'+parsed.ext,target=path.join(parsed.dir,leaf);
  if(leaf.length>240||target.length>32760||!targetRelativeSafe(path.relative(plan.target,target))||!contains(plan.target,target))throw fail('副本名称过长或不兼容，请人工处理');
  const p={plan,row,target,expires:Math.min(plan.expires,Date.now()+120000),token:randomUUID()};
  await this.validateConflict(p);
  const siblings=await fs.readdir(parsed.dir),existing=siblings.find(n=>key(n)===key(leaf));
  if(existing){
   if(existing!==leaf)throw fail('副本存在大小写或Unicode冲突，保留所有文件');
   await requireResidency(this.residency,[target]);const prior=await inspectFile(target);if(prior.fingerprint!==row.actual.fingerprint)throw fail('副本同名且内容不同，不覆盖');
   await this.validateConflict(p);return{alreadyPresent:true,source:row.source,originalTarget:row.target,target};
  }
  this.conflictPlan=p;return{token:p.token,source:row.source,originalTarget:row.target,target,alreadyPresent:false};
 }
 async validateConflict(p){
  const {plan,row,target}=p,cfg=this.options(false);eligibleRoots(plan.source,plan.target,cfg.protectedRoots,cfg.watchRoots,cfg.privateRoots);await checkedRoots(plan.source,plan.target,plan.roots);
  if(this.cloudCheck&&(await this.cloudCheck([row.source,row.target],{strictRoots:cfg.protectedRoots})).size)throw fail('文件当前状态未知');
  await requireResidency(this.residency,[row.source,row.target,path.dirname(row.source),path.dirname(row.target)]);
  const parents=await checkedParent(row.target),sourceParents=await checkedParent(row.source);
  const [source,original]=await Promise.all([inspectFile(row.source,row.actual.stat),inspectFile(row.target,row.destination.stat)]);
  if(source.fingerprint!==row.actual.fingerprint||original.fingerprint!==row.destination.fingerprint||!samePath(path.dirname(target),path.dirname(row.target)))throw fail('冲突来源或原目标已变化，保留所有文件');
  await recheck(parents);await recheck(sourceParents);
 }
 async confirmConflict(token,task,confirmed){
  const p=this.conflictPlan;this.conflictPlan=null;this.plan=null;
  if(this.guard||confirmed!==true||!p||p.token!==token||Date.now()>p.expires)throw fail('冲突另存计划无效，请重新预览');
  await this.validateConflict(p);
  const {row,target,plan}=p,leaf=path.basename(target),validate=async()=>{await this.validateConflict(p);if((await fs.readdir(path.dirname(target))).some(n=>key(n)===key(leaf))||await optionalStat(fs,target))throw fail('副本名称刚被占用，不覆盖');};
  const item=await execute({source:row.source,target,action:'copy',directory:false,conflictPolicy:'skip'},validate);
  if(item.skipped||item.undoFingerprint!==row.actual.fingerprint||item.target!==target)throw fail('另存未通过核验，请检查恢复中心');
  item.id=randomUUID();item.time=new Date().toISOString();item.ruleName='手动同步冲突双方保留';item.localSyncConflict={pair:plan.pair,relative:row.relative,originalTarget:row.target,sourceFingerprint:row.actual.fingerprint,originalTargetFingerprint:row.destination.fingerprint};
  // Do not assign localSync managed history: the occupied target is never
  // authorized for a future managed overwrite by this independent copy.
  this.history().unshift(...taskHistory.stamp([item],task));await this.save();const cleanup=await finalizeVerifiedCopy(item);this.broadcast();
  return {record:item,warning:cleanup?.complete===false?'已另存，恢复中心仍有待核验暂存：'+cleanup.reason:''};
 }
 async confirm(token,task){
  const plan=this.plan;this.plan=null;this.conflictPlan=null;if(!plan||plan.token!==token||Date.now()>plan.expires)throw fail('预览已失效');
  if(this.guard)await this.guard();const options=this.options(plan.overwriteManaged);eligibleRoots(plan.source,plan.target,options.protectedRoots,options.watchRoots,options.privateRoots);await checkedRoots(plan.source,plan.target,plan.roots);await requireResidency(this.residency,[plan.source,plan.target],true);
  const result={counts:summarize(plan),extraBreakdown:plan.extraBreakdown,copied:0,copiedFolders:0,updated:0,blocked:0,failures:[]};let completed=[];
  const saveBatch=async()=>{
   if(!completed.length)return;
   const batch=completed;completed=[];const history=this.history();
   history.unshift(...taskHistory.stamp(batch,task));await this.save();
   for(const item of batch)if(!item.error){
    if(item.overwriteRecovery){const outcome=await finalizeOverwrite(item,this.trash);if(outcome.complete){item.pendingRecycle=[];item.recycledDuplicates=[item.target];}else item.replacementWarnings=[{file:item.target,reason:outcome.reason}];}
    if(item.copyRecovery?.id){const retired=await finalizeVerifiedCopy(item);if(retired?.complete===false){item.replacementWarnings=[...(item.replacementWarnings||[]),{file:item.target,reason:retired.reason}];result.blocked++;}}
   }
   if(batch.some(item=>item.overwriteRecovery||item.replacementWarnings?.length))await this.save();this.broadcast();
  };
  for(const row of plan.rows){
   if(!['add','update'].includes(row.status))continue;
   if(this.guard)try{await this.guard();}catch(e){if(e.code==='AUTO_SYNC_PAUSED')result.paused=true;else{result.blocked++;result.failures.push({relative:row.relative,reason:e.message});}break;}
   this.progress('正在增量同步 '+row.relative,{phase:'copying',source:row.source,processed:result.copied+result.updated+result.blocked,total:result.counts.add+result.counts.update});
   try{
    await checkedRoots(plan.source,plan.target,plan.roots);const cfg=this.options(plan.overwriteManaged);eligibleRoots(plan.source,plan.target,cfg.protectedRoots,cfg.watchRoots,cfg.privateRoots);
    if(this.cloudCheck&&(await this.cloudCheck([row.source],{strictRoots:cfg.protectedRoots})).size)throw fail('来源已仅在线或同步状态未知');
    const validateSource=async()=>{if(this.guard)await this.guard();const live=this.options(plan.overwriteManaged);eligibleRoots(plan.source,plan.target,live.protectedRoots,live.watchRoots,live.privateRoots);
     await requireResidency(this.residency,[row.source,path.dirname(row.source),...(row.status==='update'?[row.target,path.dirname(row.target)]:[])]);
     const actual=row.directory?await inspectEmptyDirectory(row.source,row.actual.stat):await inspectFile(row.source,row.actual.stat);
     if(actual.stat.birthtimeNsExact!==row.actual.stat.birthtimeNsExact||actual.fingerprint!==row.actual.fingerprint)throw changedError(row.source);};
    await validateSource();
    const current=await optionalStat(fs,row.target);
    if(row.status==='add'&&current||row.status==='update'&&!sameRevision(row.destination.stat,current))throw changedError(row.target);
    const item=await execute({source:row.source,target:row.target,action:'copy',directory:row.directory===true,conflictPolicy:row.status==='update'?'overwrite':'skip',...(row.status==='update'?{expectedTarget:{stat:row.destination.stat,fingerprint:row.destination.fingerprint}}:{})},validateSource,null,()=>{},null,this.trash);
    if(item.undoFingerprint!==row.actual.fingerprint)throw changedError(row.target);
    delete item.expectedTarget;item.id=randomUUID();item.time=new Date().toISOString();item.rule='本地增量同步';item.localSync={pair:plan.pair,relative:row.relative,sourceFingerprint:row.actual.fingerprint,targetFingerprint:item.undoFingerprint,targetProof:proofOf(await fs.lstat(item.target))};
    if(row.status==='update'){for(const prior of [...this.history(),...completed])if(prior.target&&samePath(prior.target,item.target)&&!prior.undoneAt&&!prior.replacedAt){prior.replacedAt=item.time;prior.replacement=item.target;}result.updated++;}else {result.copied++;if(row.directory)result.copiedFolders++;}
    completed.push(item);
   }catch(e){result.blocked++;if(result.failures.length<100)result.failures.push({relative:row.relative,reason:e.message});completed.push({id:randomUUID(),source:row.source,target:row.target,action:'copy',rule:'本地增量同步',error:e.message,retainedTarget:e.retainedTarget,time:new Date().toISOString()});if(e.code==='AUTO_SYNC_PAUSED')result.paused=true;if(this.guard)break;}
   if(completed.length>=100){await saveBatch();if(this.guard&&result.blocked)break;}
  }
  await saveBatch();return result;
 }
}
module.exports={buildSyncPlan,summarize,IncrementalSync,eligibleRoots,rootProof,checkedRoots,rootEvidence,localResidency,requireResidency};
