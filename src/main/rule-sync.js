'use strict';
const {randomUUID,createHash}=require('node:crypto'),path=require('node:path');
const {fs,lstatExact,handleStatExact}=require('./exact-stat'),{sameRevision,sameIdentity,hasExactIdentity}=require('./safe-install');
const {checkedParent}=require('./verified-copy'),{constants}=require('node:fs');
const {ruleHash}=require('./workflow-schema'),{validateRuleRegex}=require('./rule-sources'),{validateKeywords}=require('./organizer');
const LIMIT=2*1024*1024,MAX_RULES=500;
const KEYS=['id','name','enabled','conditionVersion','conditionTree','matchMode','kind','contains','notContains','nameRegex','extension','age','ageType','minSizeMB','maxSizeMB','action','continueAfterCopy','conflictPolicy','grouping','captureVersion','capturePattern','captureDefinitions','counterVersion','counterScope','counterStart','counterWidth','subfolderTemplate','renameTemplate','cleanNumberSuffix','destination','contentContains','recursive','maxDepth','pruneEmptyDirs','workflowVersion','workflow','tags','sources','keywords'];
const hash=data=>createHash('sha256').update(data).digest('hex');
function fail(message){throw Object.assign(Error('规则同步：'+message),{code:'RULE_SYNC_INVALID'});}
function validId(id){return typeof id==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(id);}
// Authorization belongs to the originating machine, not to a portable rule
// or a remotely edited snapshot. Never transfer a native mutation, external
// execution/desktop/media permission, or bound upload profile as authority.
const LOCAL_AUTHORITY=new Set(['script','javascript','appleScript','macShortcut','automator','openWith','openDefault','reveal','finderMetadata','nativeReadonly','hiddenExtension','webdav','sftp','ftps','mediaLibrary']);
const hasLocalAuthority=rule=>Boolean(rule?.script||rule?.workflow?.some(s=>LOCAL_AUTHORITY.has(s?.type)));
const VALUE_FIELDS={macDeclaredType:['identifier','match'],windowsDeclaredMime:['mime'],linuxDeclaredMime:['mime'],
 age:['days','basis'],ageMax:['days','basis'],dateRange:['basis','from','to'],weekday:['basis','days'],currentWindow:['days','start','end'],depth:['op','value'],childCount:['op','kind','value','includeHidden','scope'],nativeLock:['provider','blocked'],imageDimension:['axis','op','value'],audioProperty:['axis','op','value'],videoProperty:['axis','op','value'],downloadHost:['field','host','includeSubdomains'],downloadPath:['field','host','includeSubdomains','scheme','pathname','match'],macDownloadHost:['host','includeSubdomains'],macDownloadPath:['host','includeSubdomains','scheme','pathname','match']
};
function portableValue(key,value){
 if(value&&typeof value==='object'&&!Array.isArray(value)&&Object.hasOwn(VALUE_FIELDS,key)){
  return Object.fromEntries(VALUE_FIELDS[key].filter(k=>Object.hasOwn(value,k)).map(k=>[k,structuredClone(value[k])]));
 }
 return value;
}
function publicRule(rule){
 if(!rule||typeof rule!=='object'||Array.isArray(rule)||!validId(rule.id)||typeof rule.name!=='string'||rule.name.length>80)fail('规则编号或名称无效');
 // No scripts, tokens, history, credentials or unknown extension properties travel.
 const result={};for(const key of KEYS)if(Object.hasOwn(rule,key))result[key]=structuredClone(rule[key]);
 if(result.captureDefinitions&&Array.isArray(result.captureDefinitions))result.captureDefinitions=result.captureDefinitions.map(d=>({name:d?.name,type:d?.type}));
 if(result.tags!==undefined&&(!Array.isArray(result.tags)||result.tags.length>100||result.tags.some(t=>typeof t!=='string'||t.length>80)))fail('标签配置无效');
 if(result.conditionTree){let n=0;const clean=(node,depth=1)=>{if(++n>64||depth>6)fail('条件树超过安全上限');return node?.type==='group'?{type:'group',op:node.op,children:Array.isArray(node.children)?node.children.map(child=>clean(child,depth+1)):node.children}:{type:node?.type,key:node?.key,value:portableValue(node?.key,node?.value)};};result.conditionTree=clean(result.conditionTree);}
 result.sources=Array.isArray(result.sources)?result.sources:[];
 if(result.sources.length>100||result.sources.some(p=>typeof p!=='string'||!path.isAbsolute(p)||p.length>4096||/[\x00-\x1f]/.test(p)))fail('来源目录无效或与当前平台不兼容');
 if(result.destination!==undefined&&result.destination!==''&&(typeof result.destination!=='string'||!path.isAbsolute(result.destination)||result.destination.length>4096||/[\x00-\x1f]/.test(result.destination)))fail('目标目录无效或平台不兼容');
 if(result.action!==undefined&&!['move','copy','trash','ignore','continue','rename'].includes(result.action))fail('规则动作未知');
 if(result.workflowVersion===1&&Array.isArray(result.workflow)){
  if(result.workflow.some(s=>LOCAL_AUTHORITY.has(s?.type)))result.enabled=false;
  result.workflow=result.workflow.filter(s=>!LOCAL_AUTHORITY.has(s?.type));
  if(!result.workflow.length){delete result.workflow;delete result.workflowVersion;}
  else result.workflow=require('./workflow-schema').validateWorkflow({...result,script:''});
 }
 result.script='';result.keywords=validateKeywords(result.keywords||[]);return validateRuleRegex(result);
}
function normalizedRules(rules){
 if(!Array.isArray(rules)||rules.length>MAX_RULES)fail('规则数量超过500或格式错误');
 const result=rules.map(publicRule);if(new Set(result.map(r=>r.id)).size!==result.length)fail('规则编号重复');return result;
}
function makeSnapshot(rules,channel=randomUUID(),parentRevision=null){
 if(!validId(channel))fail('同步组编号无效');
 return {format:'shinian-rule-sync',version:1,channel,revision:randomUUID(),parentRevision,createdAt:new Date().toISOString(),rules:normalizedRules(rules)};
}
function parseSnapshot(bytes){
 if(bytes.length>LIMIT)fail('同步文件超过2MiB');let payload;try{payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{fail('同步文件无法解析');}
 if(!payload||payload.format!=='shinian-rule-sync'||payload.version!==1||!validId(payload.channel)||!validId(payload.revision)||(payload.parentRevision!=null&&!validId(payload.parentRevision)))fail('版本或同步组无效');
 return {...payload,rules:normalizedRules(payload.rules)};
}
function mapRules(rules){return new Map(normalizedRules(rules).map(r=>[r.id,r]));}
function digestRule(rule){return rule?ruleHash(rule):null;}
function revisionKey(rules){return ruleHash(rules);}
function baseline(sync,snapshot){return sync?.channel===snapshot.channel&&Array.isArray(sync.base)?new Map(sync.base.map(row=>[row.id,row])):new Map();}
function buildPlan(local,snapshot,sync){
 const l=mapRules(local),r=mapRules(snapshot.rules),base=baseline(sync,snapshot),rows=[],localById=new Map(local.map(rule=>[rule.id,rule]));
 const sameChannel=sync?.channel===snapshot.channel,stale=Boolean(sameChannel&&sync.revision!==snapshot.revision&&sync.seenRevisions?.includes(snapshot.revision)),diverged=Boolean(sameChannel&&sync.revision&&snapshot.revision!==sync.revision&&snapshot.parentRevision!==sync.revision);
 if(stale)fail('该快照已被较新的版本取代，请选择最新快照');
 for(const id of new Set([...l.keys(),...r.keys(),...base.keys()])){
  const a=l.get(id),b=r.get(id),prior=base.get(id),lh=digestRule(a),rh=digestRule(b);
  let status;
  if(lh===rh)status='same';
  else if(!b)status='local-only'; // No deletion propagation, even if remote removed it.
  else if(!a)status=prior?.localHash?'conflict':'incoming-only';
  else if(hasLocalAuthority(localById.get(id)))status='conflict';
  else if(!prior||diverged&&rh!==prior.remoteHash)status='conflict';
  else if(lh===prior.localHash&&rh!==prior.remoteHash)status='remote-change';
  else if(rh===prior.remoteHash)status='local-change';
  else status='conflict';
  rows.push({id,status,local:a?{name:a.name,sources:a.sources,destination:a.destination||'',hash:lh.slice(0,12),localScript:Boolean(hasLocalAuthority(localById.get(id)))}:null,incoming:b?{name:b.name,sources:b.sources,destination:b.destination||'',hash:rh.slice(0,12)}:null});
 }
 return {channel:snapshot.channel,revision:snapshot.revision,newChannel:sync?.channel!==snapshot.channel,diverged,rows};
}
function mergePlan(local,snapshot,sync,choices={}){
 const plan=buildPlan(local,snapshot,sync),remote=mapRules(snapshot.rules),current=new Map(local.map(r=>[r.id,r]));
 for(const row of plan.rows){
  if(row.status==='conflict'&&!['local','incoming'].includes(choices[row.id]))fail('存在未选择的冲突：'+row.id);
  if(['incoming-only','remote-change'].includes(row.status)||row.status==='conflict'&&choices[row.id]==='incoming')current.set(row.id,{...remote.get(row.id),enabled:false});
 }
 const merged=[...current.values()],sanitized=mapRules(merged);
 const priorBase=baseline(sync,snapshot);
 const base=plan.rows.map(({id,status})=>{
  // Local-only edit is not shared simply because an unchanged remote file
  // was read again. Keep the last common local baseline for future conflicts.
  if(status==='local-change'&&priorBase.has(id))return priorBase.get(id);
  return{id,remoteHash:digestRule(remote.get(id)),localHash:digestRule(sanitized.get(id))};
 });
 return {rules:merged,sync:{channel:snapshot.channel,base,revision:snapshot.revision,seenRevisions:[...new Set([...(sync?.channel===snapshot.channel?sync.seenRevisions||[]:[]),...(sync?.channel===snapshot.channel&&sync.revision?[sync.revision]:[]),snapshot.revision])].slice(-128)},plan};
}
function validSnapshotPath(file){
 if(typeof file!=='string'||!path.isAbsolute(file)||path.resolve(file)!==file||/[\x00-\x1f]/.test(file)||require('./temporary-files').hasRecoveryPath(file)||require('./sync-protection').hasSyncPrivatePath(file))fail('快照路径无效或属于私有恢复/同步目录');
 if(require('./cloud-files').macCloudProtected(file))fail('系统CloudStorage占位状态不可核验，请选择已下载的普通本机副本');
}
async function verifyParents(parents){
 if(!Array.isArray(parents)||!parents.length)fail('原选择目录凭据缺失');
 for(const {dir,st} of parents){
  const current=await lstatExact(dir);
  if(!hasExactIdentity(st)||!hasExactIdentity(current)||!current.isDirectory()||current.isSymbolicLink()||!sameIdentity(st,current)||typeof st.birthtimeNsExact==='string'&&st.birthtimeNsExact!==current.birthtimeNsExact)fail('原选择目录已变化，请重新选择');
 }
}
async function prepareExportPath(file){
 validSnapshotPath(file);const parents=await checkedParent(file);await verifyParents(parents);return {file,parents};
}
async function readSnapshot(file,expected=null){
 validSnapshotPath(file);const parents=expected?.parents||await checkedParent(file);await verifyParents(parents);
 const initial=await lstatExact(file);
 if(!initial.isFile()||initial.isSymbolicLink()||!hasExactIdentity(initial)||initial.size>LIMIT)fail('同步文件不是安全普通文件或超过2MiB');
 if(expected?.stat&&!sameRevision(expected.stat,initial))fail('原选择同步文件已变化，请重新预览');
 const cloud=require('./cloud-files'),roots=cloud.syncRoots();
 if((await cloud.findOnlineOnly([file],{strictRoots:roots})).has(file))fail('同步快照尚未本地可用');
 await verifyParents(parents);
 const handle=await fs.open(file,constants.O_RDONLY|(process.platform==='win32'?0:constants.O_NOFOLLOW||0));try{
  if(!sameRevision(initial,await handleStatExact(handle)))fail('同步文件读取前变化');await verifyParents(parents);
  const bytes=Buffer.alloc(LIMIT+1);let bytesRead=0;
  while(bytesRead<bytes.length){const r=await handle.read(bytes,bytesRead,bytes.length-bytesRead,bytesRead);if(!r.bytesRead)break;bytesRead+=r.bytesRead;}
  if(bytesRead!==initial.size||!sameRevision(initial,await handleStatExact(handle))||!sameRevision(initial,await lstatExact(file)))fail('同步文件读取时变化');
  await verifyParents(parents);
  const data=bytes.subarray(0,bytesRead);return {snapshot:parseSnapshot(data),digest:hash(data),proof:{parents,stat:initial}};
 }finally{await handle.close();}
}
async function exportSnapshot(file,rules,sync,selection=null){
 const chosen=selection||await prepareExportPath(file);if(chosen.file!==file)fail('导出路径与原选择不一致');
 validSnapshotPath(file);await verifyParents(chosen.parents);
 const snapshot=makeSnapshot(rules,sync?.channel,sync?.revision||null),bytes=Buffer.from(JSON.stringify(snapshot,null,2));
 if(bytes.length>LIMIT)fail('生成的同步文件超过2MiB');
 await verifyParents(chosen.parents);
 const handle=await fs.open(file,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|(process.platform==='win32'?0:constants.O_NOFOLLOW||0),0o600);let written;
 try{
  const created=await handleStatExact(handle);await verifyParents(chosen.parents);
  if(!created.isFile()||!hasExactIdentity(created)||!sameRevision(created,await lstatExact(file)))fail('导出新文件身份或目录变化，未写入规则内容');
  await handle.writeFile(bytes);await handle.sync();written=await handleStatExact(handle);
  if(!sameRevision(written,await lstatExact(file)))fail('导出快照写入后变化');await verifyParents(chosen.parents);
 }finally{await handle.close();}
 const read=await readSnapshot(file,{parents:chosen.parents,stat:written});if(read.digest!==hash(bytes))fail('写入后未核对成功');
 return {snapshot,digest:read.digest,sync:sync?.channel===snapshot.channel?{...sync,revision:snapshot.revision,seenRevisions:[...new Set([...(sync.seenRevisions||[]),sync.revision,snapshot.revision].filter(Boolean))].slice(-128)}:{channel:snapshot.channel,revision:snapshot.revision,seenRevisions:[snapshot.revision],base:snapshot.rules.map(r=>({id:r.id,remoteHash:digestRule(r),localHash:digestRule(r)}))}};
}
class RuleSyncSession{
 constructor(){this.pending=null;}
 async preview(file,rules,sync){
  const data=await readSnapshot(file),token=randomUUID();
  this.pending={file,digest:data.digest,proof:data.proof,localRevision:revisionKey(rules),syncRevision:ruleHash(sync||{}),token,expires:Date.now()+600000};
  return {...buildPlan(rules,data.snapshot,sync),token};
 }
 async confirm(token,choices,rules,sync){
  const pending=this.pending;this.pending=null;
  if(!pending||token!==pending.token||Date.now()>pending.expires)fail('预览已失效，请重新核对');
  const data=await readSnapshot(pending.file,pending.proof);
  if(data.digest!==pending.digest||revisionKey(rules)!==pending.localRevision||ruleHash(sync||{})!==pending.syncRevision)fail('规则或同步文件已变化，请重新预览');
  return mergePlan(rules,data.snapshot,sync,choices);
 }
}
module.exports={makeSnapshot,parseSnapshot,buildPlan,mergePlan,readSnapshot,prepareExportPath,exportSnapshot,RuleSyncSession};
