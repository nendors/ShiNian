'use strict';
const {isOrganizingExcluded:organizingExcluded}=require('./temporary-files');
const path=require('node:path'),{randomUUID}=require('node:crypto');
const {pathKey}=require('../shared/path-key');
const {signature}=require('../shared/file-signature');
const {sameIdentity,hasExactIdentity,optionalStat}=require('./safe-install');
const filesystem=require('./filesystem');
const {pathPolicy,intersectsProtected,contains}=require('./sync-protection');
const {findOnlineOnly,syncRoots}=require('./cloud-files');
const {checkedParent,finalizeVerifiedCopy}=require('./verified-copy');
const {execute,availableTarget}=require('./organizer');
const taskHistory=require('../shared/task-history');
const {versionAdvice}=require('./version-advice');
function familyHint(name){
 const {name:stem,ext}=path.parse(name);
 let base=stem,labels=[],match;
 // Trailing explicit version markers only. A year or bare identifier is not
 // stripped, and a parenthesized duplicate suffix is not a version rank.
 const pattern=/(?:\s*[（(]([1-9]\d{0,2})[）)]|[\s_\-]+((?:v|ver|version|rev)\.?\d+(?:\.\d+){0,3}|draft|final\d*|revised|old|new|copy|初稿|草稿|修订版?\d*|修改版?\d*|最终版?\d*|定稿|终稿|终版|备份|副本|第[1-9]\d{0,2}版)|\s*(修订版|修改版|最终版|定稿|初稿|草稿|终稿|终版|第[1-9]\d{0,2}版))$/iu;
 while((match=base.match(pattern))){const next=base.slice(0,match.index).trimEnd();if(!next)break;labels.unshift(match[1]?'编号 '+match[1]:(match[2]||match[3]));base=next;}
 return{base,extension:ext.toLowerCase(),labels};
}
function active(h){return h?.id&&h.target&&!h.error&&!h.skipped&&!h.undoneAt&&!h.replacedAt&&!h.trashed&&!h.directory&&!organizingExcluded(h.target);}
function groupsFromHistory(history,{query='',offset=0,limit=20,crossDirectory=false,groupKey=null}={}){
 const moved=new Set(history.filter(h=>active(h)&&h.versionArchive&&h.versionSourceRecordId).map(h=>h.versionSourceRecordId));
 const unique=new Map();for(const h of history)if(active(h)&&!moved.has(h.id)&&!unique.has(pathKey(h.target)))unique.set(pathKey(h.target),h);
 const groups=new Map();
 for(const item of unique.values()){
  const file=item.target,hint=familyHint(path.basename(file));
  const key=crossDirectory?'family:'+hint.base.normalize('NFC').toLowerCase()+hint.extension:pathKey(path.join(path.dirname(file),hint.base+hint.extension));
  let group=groups.get(key);if(!group){group={key,baseName:hint.base+hint.extension,folder:path.dirname(file),items:[]};groups.set(key,group);}
  group.items.push({id:item.id,file,name:path.basename(file),labels:hint.labels,recordTime:item.time||null});
 }
 const matches=[...groups.values()].filter(g=>(groupKey===null||g.key===groupKey)&&g.items.length>=2&&g.items.some(i=>i.labels.length)&&[g.baseName,g.folder,...g.items.map(i=>i.file)].join(' ').toLowerCase().includes(String(query).toLowerCase().trim())).map(g=>{const folders=[...new Set(g.items.map(i=>path.dirname(i.file)))];const q=String(query).toLowerCase().trim(),ordered=q?[...g.items].sort((a,b)=>Number(b.file.toLowerCase().includes(q))-Number(a.file.toLowerCase().includes(q))):g.items;return{...g,candidateCount:g.items.length,truncated:g.items.length>100,items:ordered.slice(0,100),folderCount:folders.length,folder:folders.length>1?'跨 '+folders.length+' 个目录':g.folder};});
 limit=Math.max(1,Math.min(50,Number(limit)||20));offset=Math.min(Math.max(0,Math.floor(Number(offset)||0)),Math.max(0,Math.floor((matches.length-1)/limit)*limit));return{total:matches.length,offset,nextOffset:offset+limit<matches.length?offset+limit:null,groups:matches.slice(offset,offset+limit)};
}
function textDifferences(a,b,{leftTruncated=false,rightTruncated=false}={}){
 // Only compare bounded extracted text; never infer file equality from this
 // excerpt. LCS preserves line order and duplicate occurrences, unlike sets.
 const maxChars=65536,maxLines=80,maxShown=8;
 function sample(raw,upstreamTruncated){
  const text=String(raw||''),prefix=text.slice(0,maxChars),lines=prefix.split(/\r?\n/),items=[];let truncated=upstreamTruncated||text.length>maxChars;
  // A character-bounded prefix may end partway through a line.
  if(truncated&&!prefix.endsWith('\n'))lines.pop();
  for(let i=0;i<lines.length;i++){
   const line=lines[i].trim();if(!line)continue;
   if(items.length>=maxLines){truncated=true;break;}
   items.push({line:i+1,text:line});
  }
  return{items,truncated};
 }
 const l=sample(a,leftTruncated),r=sample(b,rightTruncated),left=l.items,right=r.items,m=left.length,n=right.length;
 const dp=Array.from({length:m+1},()=>new Uint16Array(n+1));
 for(let i=m-1;i>=0;i--)for(let j=n-1;j>=0;j--)dp[i][j]=left[i].text===right[j].text?1+dp[i+1][j+1]:Math.max(dp[i+1][j],dp[i][j+1]);
 const removedEntries=[],addedEntries=[];let i=0,j=0;
 const brief=x=>({line:x.line,text:x.text.slice(0,300),textClipped:x.text.length>300});
 while(i<m||j<n){
  if(i<m&&j<n&&left[i].text===right[j].text){i++;j++;}
  else if(i<m&&(j===n||dp[i+1][j]>=dp[i][j+1])){if(removedEntries.length<maxShown)removedEntries.push(brief(left[i]));i++;}
  else{if(addedEntries.length<maxShown)addedEntries.push(brief(right[j]));j++;}
 }
 const common=dp[0][0];
 return {removed:removedEntries.map(x=>x.text),added:addedEntries.map(x=>x.text),removedEntries,addedEntries,
  leftCount:m,rightCount:n,matched:common,removedCount:m-common,addedCount:n-common,
  similarity:Math.round(200*common/Math.max(1,m+n)),available:!!(m||n),limited:true,sampleTruncated:l.truncated||r.truncated};
}
// A version comparison/confirmation must refer to the same directory objects
// as the user's original selection. Do not silently bind a fresh pathname if
// another process moved the selected directory and recreated it in place.
// Unrelated directory entry changes are allowed; the final target is checked
// separately for collisions by the existing verified transaction.
async function assertDirectoryChain(chain,fileSystem){
 if(!Array.isArray(chain)||!chain.length)throw Error('目录选择凭证缺失，请重新比较或预览');
 for(const {dir,st} of chain){
  const current=await fileSystem.lstat(dir);
  if(!hasExactIdentity(st)||!hasExactIdentity(current)||!current.isDirectory()||current.isSymbolicLink()||!sameIdentity(st,current)||typeof st.birthtimeNsExact==='string'&&st.birthtimeNsExact!==current.birthtimeNsExact)throw Error('原始目录身份已变化，请重新比较或预览；保留全部版本');
 }
}
class VersionReview{
 constructor({history,recognizer,settings=()=>({}),fileSystem=filesystem,nameReview=null,saveHistory=async()=>{},broadcast=()=>{},trash=null}){Object.assign(this,{history,recognizer,settings,fileSystem,nameReview,saveHistory,broadcast,trash});this.comparisons=new Map();this.plans=new Map();this.keepPlans=new Map();}
 roots(){return [...new Set([...(this.settings().syncProtectedRoots||[]),...syncRoots()])];}
 privateRoots(){return this.nameReview?.privateRoots()||[];}
 entriesForScope(scope){
  const history=this.history(),scan=this.nameReview?[...this.nameReview.scanned.values()]:[];
  const byPath=new Map();for(const h of history)if(active(h)&&!byPath.has(pathKey(h.target)))byPath.set(pathKey(h.target),h);
  return scope==='selected'?scan.map(h=>byPath.get(pathKey(h.target))||h):scope==='both'?[...history,...scan]:history;
 }
 list(options={}){
  return {...groupsFromHistory(this.entriesForScope(options.scope||'history'),options),scanInfo:this.nameReview?.scanInfo||null};
 }
 async liveEntries(scope){
  const all=this.entriesForScope(scope||'history').filter(active);
  const archivedIds=new Set(all.filter(h=>h.versionArchive&&h.versionSourceRecordId).map(h=>h.versionSourceRecordId));
  const selectedPaths=new Set([...(this.nameReview?.scanned.values()||[])].map(h=>pathKey(h.target)));
  const eligible=all.filter(h=>!archivedIds.has(h.id)&&(!h.versionArchive||(scope==='selected'||scope==='both')&&selectedPaths.has(pathKey(h.target))));
  return require('./review-presence').reviewPresence(eligible,{fileSystem:this.fileSystem,roots:this.roots()});
 }
 async listLive(options={}){
  const live=await this.liveEntries(options.scope);
  return {...groupsFromHistory(live.entries,options),scanInfo:this.nameReview?.scanInfo||null,missingCount:live.missingCount,unknownCount:live.unknownCount};
 }
 item(id){const h=this.history().find(x=>x.id===id);if(active(h))return h;const candidate=this.nameReview?.scanned.get(id)||this.nameReview?.collisionItem?.(id);if(candidate)return candidate;throw Error('记录不存在或不再适用');}
 remember(map,value){const now=Date.now();for(const [id,row]of map)if(row.expires<=now)map.delete(id);while(map.size>=32)map.delete(map.keys().next().value);const id=randomUUID();map.set(id,{...value,expires:now+15*60000});return id;}
 guardPath(file){if(!file||organizingExcluded(file)||this.privateRoots().some(root=>contains(root,file))||intersectsProtected(file,this.roots()))throw Error('不移动同步保护、应用私有或恢复目录中的文件');}
 async assertEvidence(item){
  if(this.item(item.id).target!==item.file)throw Error('文件记录已变化，请重新比较');
  this.guardPath(item.file);await assertDirectoryChain(item.parents,this.fileSystem);const st=await this.fileSystem.lstat(item.file);
  if(!st.isFile()||st.isSymbolicLink()||signature(st)!==item.revision||await this.fileSystem.fingerprint(item.file)!==item.hash)throw Error('文件内容或身份已变化，请重新比较');
  await assertDirectoryChain(item.parents,this.fileSystem);if(signature(await this.fileSystem.lstat(item.file))!==item.revision)throw Error('核验期间文件变化');
 }
 async keepEvidence(id){
  const row=this.item(id),file=row.target;this.guardPath(file);
  if((await findOnlineOnly([file],{strictRoots:this.roots()})).has(file))throw Error('文件仅在线或状态未知，不回收');
  const parents=await checkedParent(file),stat=await this.fileSystem.lstat(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||!hasExactIdentity(stat)||row.scan&&row.scanRevision!==signature(stat))throw Error('文件不是可核验的独立普通文件，保留所有版本');
  const hash=await this.fileSystem.fingerprint(file);if(!/^[a-f0-9]{64}$/i.test(hash))throw Error('无法核验完整文件摘要');
  const evidence={id,file,revision:signature(stat),hash,parents,stat};
  await this.assertEvidence(evidence);return evidence;
 }
 async prepareKeep(groupKey,keepId,scope,crossDirectory){
  if(this.settings().versionReviewEnabled===false||typeof this.trash!=='function')throw Error('版本整理或系统回收站不可用');
  if(typeof groupKey!=='string'||groupKey.length>32768||!['selected','both','history'].includes(scope)||typeof crossDirectory!=='boolean')throw Error('版本组选择无效');
  const group=groupsFromHistory((await this.liveEntries(scope)).entries,{groupKey,crossDirectory,limit:1}).groups[0];
  if(!group||group.truncated||group.items.length<2||!group.items.some(i=>i.id===keepId))throw Error('版本组不存在、已变化或候选过多，不回收；请重新扫描并核对');
  if((scope==='selected'||scope==='both')&&this.nameReview?.scanInfo?.truncated)throw Error('目录扫描结果不完整，不能承诺保留整组唯一版本');
  const keep=await this.keepEvidence(keepId),others=[];
  for(const item of group.items)if(item.id!==keepId){
   const candidate=await this.keepEvidence(item.id);
   if([keep,...others].some(x=>sameIdentity(x.stat,candidate.stat)))throw Error('版本组含同一文件对象的多个名称，保留全部');
   others.push(candidate);
  }
  await this.assertEvidence(keep);for(const row of others)await this.assertEvidence(row);
  const planId=this.remember(this.keepPlans,{keep,others,groupKey,scope,crossDirectory});
  const display=row=>({file:row.file,name:path.basename(row.file),size:row.stat.size,identical:row.hash===keep.hash,modifiedAt:new Date(row.stat.mtimeMs).toISOString()});
  return {planId,keep:display(keep),others:others.map(display),count:others.length,byteIdenticalCount:others.filter(x=>x.hash===keep.hash).length};
 }
 async confirmKeep(planId){
  const p=this.keepPlans.get(planId);this.keepPlans.delete(planId);
  if(this.settings().versionReviewEnabled===false||typeof this.trash!=='function'||!p||p.expires<Date.now())throw Error('回收计划无效或过期，请重新预览');
  const group=groupsFromHistory((await this.liveEntries(p.scope)).entries,{groupKey:p.groupKey,crossDirectory:p.crossDirectory,limit:1}).groups[0];
  if((p.scope==='selected'||p.scope==='both')&&this.nameReview?.scanInfo?.truncated)throw Error('目录扫描结果不完整，不回收任何文件');
  const ids=new Set([p.keep.id,...p.others.map(x=>x.id)]);
  if(!group||group.truncated||group.items.length!==ids.size||group.items.some(x=>!ids.has(x.id)))throw Error('版本组在确认前变化，未回收任何文件');
  return this.retireSelection(p);
 }
 // Direct one-pair decision, bound to the actual comparison rather than a
 // guessed family or newly discovered third file. Consume the comparison
 // token once; any change requires a fresh comparison by the user.
 async keepCompared(comparisonId,side){
  if(this.settings().versionReviewEnabled===false||typeof this.trash!=='function')throw Error('版本整理或系统回收站不可用');
  const comparison=this.comparisons.get(comparisonId);
  if(!comparison||comparison.expires<Date.now()||!['left','right'].includes(side))throw Error('比较已过期，请重新比较');
  this.comparisons.delete(comparisonId);
  if(comparison.sameObject)throw Error('两个名称指向同一文件对象，不回收');
  const proof=async original=>{
   await this.assertEvidence(original);
   const current=await this.keepEvidence(original.id);
   if(current.file!==original.file||current.revision!==original.revision||current.hash!==original.hash)throw Error('文件已变化，请重新比较');
   await this.assertEvidence(original);
   return {...current,parents:original.parents};
  };
  const keep=await proof(comparison[side]),other=await proof(comparison[side==='left'?'right':'left']);
  if(sameIdentity(keep.stat,other.stat))throw Error('两个名称指向同一文件对象，不回收');
  return this.retireSelection({keep,others:[other]});
 }
 async retireSelection(p){
  await this.assertEvidence(p.keep);for(const row of p.others)await this.assertEvidence(row);
  const recycled=[],pending=[],remaining=[];let stopped='';
  for(let i=0;i<p.others.length;i++){
   const row=p.others[i];
   try{
    await this.assertEvidence(p.keep);await this.assertEvidence(row);
    const guard=async()=>{this.guardPath(p.keep.file);this.guardPath(row.file);await this.assertEvidence(p.keep);};
    const recovery=await require('./retire-copy').retireCopy({source:p.keep.file,target:row.file,undoFingerprint:row.hash},{recycle:true,witnessFingerprint:p.keep.hash,candidateProof:row.stat,requireDurable:true,trash:this.trash,guard});
    if(!recovery?.id)throw Error('恢复登记未确认，停止后续回收');
    const time=new Date().toISOString(),history=this.history();
    for(let n=0;n<history.length;n++)if(active(history[n])&&pathKey(history[n].target)===pathKey(row.file))history[n]={...history[n],trashed:true,versionRetiredAt:time};
    const record={id:randomUUID(),source:row.file,target:row.file,directory:false,action:'trash',trashed:true,ruleName:'手动版本回收',manualVersionRetirement:true,versionRelatedKeep:p.keep.file,versionComparedHash:p.keep.hash,retireRecoveries:[recovery],pendingRecycle:[row.file],time};
    taskHistory.stamp([record],{id:randomUUID(),label:'手动版本回收',startedAt:time});history.unshift(record);
    await this.saveHistory();
    const outcome=await require('./retire-copy').finalizeRetiredCopy(recovery,{trash:this.trash,guard});
    if(this.nameReview)for(const [id,h]of this.nameReview.scanned)if(pathKey(h.target)===pathKey(row.file))this.nameReview.scanned.delete(id);
    if(outcome.complete){record.pendingRecycle=[];record.recycledDuplicates=[row.file];recycled.push(row.file);}
    else{pending.push(row.file);stopped='未确认已进入回收站；旧件保留在恢复中心：'+outcome.reason;}
    await this.saveHistory();this.broadcast();
    if(stopped){remaining.push(...p.others.slice(i+1).map(x=>x.file));break;}
   }catch(error){stopped=error.message||String(error);remaining.push(...p.others.slice(i).map(x=>x.file));this.broadcast();break;}
  }
  return {keep:p.keep.file,recycled,pending,remaining,warning:stopped,complete:!stopped&&recycled.length===p.others.length};
 }
 async prepareArchive(comparisonId,side,folder){
  if(this.settings().versionReviewEnabled===false)throw Error('版本整理已关闭');
  const c=this.comparisons.get(comparisonId);if(!c||c.expires<Date.now()||!['left','right'].includes(side))throw Error('比较已过期，请重新比较');
  if(c.sameObject)throw Error('两个名称指向同一文件对象，不按独立旧版本归档');
  const older=c[side],keep=c[side==='left'?'right':'left'];
  if(typeof folder!=='string'||!path.isAbsolute(folder)||path.resolve(folder)===path.parse(path.resolve(folder)).root)throw Error('请选择具体的本地归档文件夹');
  folder=path.resolve(folder);this.guardPath(folder);if(pathKey(folder)===pathKey(path.dirname(older.file)))throw Error('请选择不同于原位置的版本归档目录');
  if((this.settings().watches||[]).some(root=>contains(root,folder)||contains(folder,root)))throw Error('版本归档目标与监控目录重叠，选择独立归档目录以免再次整理');
  const targetParents=await checkedParent(path.join(folder,'_'));await assertDirectoryChain(targetParents,this.fileSystem);await this.assertEvidence(older);await this.assertEvidence(keep);
  const target=await availableTarget(path.join(folder,path.basename(older.file)));this.guardPath(target);
  if(pathKey(target)===pathKey(older.file)||pathKey(target)===pathKey(keep.file))throw Error('目标和比较文件相同');
  await assertDirectoryChain(targetParents,this.fileSystem);
  const planId=this.remember(this.plans,{older,keep,target,targetParents});
  return {planId,source:older.file,keep:keep.file,target,identical:c.identical,collisionRenamed:path.basename(target)!==path.basename(older.file)};
 }
 async confirmArchive(planId){
  const p=this.plans.get(planId);this.plans.delete(planId);
  if(this.settings().versionReviewEnabled===false||!p||p.expires<Date.now())throw Error('归档计划无效或过期，请重新比较');
  this.guardPath(p.target);if((this.settings().watches||[]).some(root=>contains(root,path.dirname(p.target))||contains(path.dirname(p.target),root)))throw Error('监控范围已变化，不归档');
  await assertDirectoryChain(p.targetParents,this.fileSystem);await this.assertEvidence(p.older);await this.assertEvidence(p.keep);
  if(await optionalStat(this.fileSystem,p.target))throw Error('归档目标刚被占用，不覆盖，请重新预览');
  const check=async()=>{
   this.guardPath(p.target);if((this.settings().watches||[]).some(root=>contains(root,path.dirname(p.target))||contains(path.dirname(p.target),root)))throw Error('监控范围已变化，不归档');
   await assertDirectoryChain(p.targetParents,this.fileSystem);await this.assertEvidence(p.older);await this.assertEvidence(p.keep);
  };
  const moved=await execute({source:p.older.file,target:p.target,action:'move',directory:false,conflictPolicy:'skip'},check);
  if(moved.undoFingerprint!==p.older.hash||moved.target!==p.target||moved.skipped)throw Error('旧版本归档未核验成功，请检查恢复中心');
  let keepWarning='';try{await this.assertEvidence(p.keep);}catch{keepWarning='保留版本在归档过程中被外部修改或移走，请重新比较；旧版本已安全归档。';}
  const row={...moved,id:randomUUID(),ruleName:'手动版本归档',versionArchive:true,versionSourceRecordId:p.older.id,versionRelatedKeep:p.keep.file,versionComparedHash:p.keep.hash,versionKeepWarning:keepWarning||undefined,time:new Date().toISOString()};
  taskHistory.stamp([row],{id:randomUUID(),label:'手动版本归档',startedAt:row.time});this.history().unshift(row);
  await this.saveHistory();const cleanup=await finalizeVerifiedCopy(moved);
  if(this.nameReview)for(const [id,h]of this.nameReview.scanned)if(pathKey(h.target)===pathKey(p.older.file))this.nameReview.scanned.delete(id);
  this.broadcast();return {record:row,warning:[keepWarning,cleanup?.complete===false?'已归档，恢复中心仍保留原件：'+cleanup.reason:''].filter(Boolean).join('；')};
 }
 async compare(a,b,{deferDetails=false}={}){
  if(this.settings().versionReviewEnabled===false)throw Error('开发者设置已关闭版本整理');
  const one=this.item(a),two=this.item(b);if(pathKey(one.target)===pathKey(two.target))throw Error('请选择两个不同文件');
  const f1=one.target,f2=two.target;
  const roots=this.roots();const paths=[f1,f2];if(paths.some(organizingExcluded))throw Error('图谱或内部恢复文件禁止版本对比');if(paths.some(f=>this.privateRoots().some(root=>contains(root,f))))throw Error('应用或系统私有目录不允许比较');if(paths.some(f=>{const p=pathPolicy(f,roots);return p&&p.kind!=='protected';})||(await findOnlineOnly(paths,{strictRoots:roots})).size)throw Error('同步文件状态未知或内容尚未本地可用，未读取；请先复制到非同步的普通本机目录，或核验无重解析属性的本机副本');
  const checkStage=async(label,fn)=>{try{return await fn();}catch(error){error.message=label+'未通过：'+error.message+'。原文件保留，请刷新目录或确认本地文件可读后重新比较。';throw error;}};
  const parents1=await checkStage('左侧父目录身份核验',()=>checkedParent(f1)),parents2=await checkStage('右侧父目录身份核验',()=>checkedParent(f2));
  const s1=await checkStage('左侧文件状态核验',()=>this.fileSystem.lstat(f1)),s2=await checkStage('右侧文件状态核验',()=>this.fileSystem.lstat(f2));
  if(one.scan&&one.scanRevision!==signature(s1)||two.scan&&two.scanRevision!==signature(s2))throw Error('扫描后文件变化，请刷新目录');
  if(!s1.isFile()||!s2.isFile()||s1.isSymbolicLink()||s2.isSymbolicLink())throw Error('只能比较普通文件');
  const sameObject=sameIdentity(s1,s2);
  const hash1=await checkStage('左侧完整内容核验',()=>this.fileSystem.fingerprint(f1)),hash2=await checkStage('右侧完整内容核验',()=>this.fileSystem.fingerprint(f2));
  if(!/^[a-f0-9]{64}$/i.test(hash1)||!/^[a-f0-9]{64}$/i.test(hash2))throw Error('无法核验内容摘要，不判断重复');
  const identical=hash1===hash2;
  await checkStage('左侧目录再次核验',()=>assertDirectoryChain(parents1,this.fileSystem));await checkStage('右侧目录再次核验',()=>assertDirectoryChain(parents2,this.fileSystem));
  if(this.item(a).target!==f1||this.item(b).target!==f2||signature(await this.fileSystem.lstat(f1))!==signature(s1)||signature(await this.fileSystem.lstat(f2))!==signature(s2))throw Error('比较期间有文件发生变化，请重新比较');
  const metadata=(h,stat)=>({file:h.target,name:path.basename(h.target),size:stat.size,modifiedAt:new Date(stat.mtimeMs).toISOString(),labels:familyHint(path.basename(h.target)).labels});
  const comparisonId=this.remember(this.comparisons,{left:{id:a,file:f1,revision:signature(s1),hash:hash1,parents:parents1},right:{id:b,file:f2,revision:signature(s2),hash:hash2,parents:parents2},sameObject,identical});
  const result={comparisonId,left:metadata(one,s1),right:metadata(two,s2),exactDuplicate:identical&&!sameObject,sameObject,identical,differences:null,issues:[],detailsDeferred:!identical&&this.settings().nameReviewEnabled!==false,newer:s1.mtimeMs===s2.mtimeMs?null:s1.mtimeMs>s2.mtimeMs?'left':'right',advice:identical?(sameObject?'两个名称指向同一文件对象，不自动回收。':'内容核验一致；不要仅凭文件名删除。'):'内容不同，按疑似版本处理；时间与标签是参考，不代表权威最新版。'};
  // The advice is deliberately separate from the actual selection token.
  // The same destructive guards remain authoritative at confirmation.
  let keepUnavailableReason='';
  if(sameObject)keepUnavailableReason='两个名称指向同一文件对象，不回收。';
  else if(s1.nlink!==1||s2.nlink!==1||!hasExactIdentity(s1)||!hasExactIdentity(s2))keepUnavailableReason='至少一个版本不是可核验的独立普通文件，保留全部版本。';
  else if(typeof this.trash!=='function')keepUnavailableReason='系统回收站当前不可用。';
  else try{this.guardPath(f1);this.guardPath(f2);}catch(error){keepUnavailableReason=error.message;}
  result.keepUnavailableReason=keepUnavailableReason;
  result.recommendation=versionAdvice({left:f1,right:f2,leftHint:familyHint(path.basename(f1)),rightHint:familyHint(path.basename(f2)),identical,sameObject,newer:result.newer,keepUnavailableReason});
  if(result.detailsDeferred&&!deferDetails)Object.assign(result,await this.compareDetails(comparisonId));
  return result;
 }
 // The complete byte digest is computed once before showing either decision.
 // Slow document parsing is explicitly requested and never authorizes recycling.
 // Recheck the same observed revisions and parent identities around extraction;
 // destructive keep still performs the original full digest checks.
 async compareDetails(comparisonId){
  if(this.settings().versionReviewEnabled===false||this.settings().nameReviewEnabled===false)throw Error('本地文字比较已关闭');
  const c=this.comparisons.get(comparisonId);
  if(!c||c.expires<=Date.now())throw Error('比较已过期，请重新比较');
  if(c.identical)return {differences:null,issues:[],detailsDeferred:false};
  const assertCurrent=async item=>{
   if(this.settings().versionReviewEnabled===false||this.settings().nameReviewEnabled===false||this.comparisons.get(comparisonId)!==c||c.expires<=Date.now()||this.item(item.id).target!==item.file)throw Error('比较已变化或过期，请重新比较');
   const roots=this.roots();
   if(organizingExcluded(item.file)||this.privateRoots().some(root=>contains(root,item.file))||(pathPolicy(item.file,roots)&&pathPolicy(item.file,roots).kind!=='protected')||(await findOnlineOnly([item.file],{strictRoots:roots})).size)throw Error('文件状态未知或不再本地可用，未读取');
   await assertDirectoryChain(item.parents,this.fileSystem);
   const stat=await this.fileSystem.lstat(item.file);
   if(!stat.isFile()||stat.isSymbolicLink()||signature(stat)!==item.revision)throw Error('比较期间文件变化，请重新比较');
  };
  const issues=[];let differences=null;
  const preview=async item=>{await assertCurrent(item);try{return await this.recognizer.text(item.file,{preview:true,previewTextOnly:true});}catch(e){issues.push(e.message);return{}}};
  await assertCurrent(c.left);await assertCurrent(c.right);
  const left=await preview(c.left),right=await preview(c.right);
  await assertCurrent(c.left);await assertCurrent(c.right);
  if(left.contentError)issues.push(left.contentError);if(right.contentError)issues.push(right.contentError);
  if(!left.contentError&&!right.contentError&&typeof left.text==='string'&&typeof right.text==='string')differences=textDifferences(left.text,right.text,{leftTruncated:left.textTruncated===true,rightTruncated:right.textTruncated===true});
  return {differences,issues,detailsDeferred:false};

 }
}
module.exports={VersionReview,familyHint,groupsFromHistory,textDifferences};
