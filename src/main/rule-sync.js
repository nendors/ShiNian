'use strict';
const {randomUUID,createHash}=require('node:crypto'),path=require('node:path');
const {fs,lstatExact,handleStatExact}=require('./exact-stat'),{sameRevision}=require('./safe-install');
const {ruleHash}=require('./workflow-schema'),{validateRuleRegex}=require('./rule-sources'),{validateKeywords}=require('./organizer');
const LIMIT=2*1024*1024,MAX_RULES=500;
const KEYS=['id','name','enabled','conditionVersion','conditionTree','matchMode','kind','contains','notContains','nameRegex','extension','age','ageType','minSizeMB','maxSizeMB','action','continueAfterCopy','conflictPolicy','grouping','captureVersion','capturePattern','captureDefinitions','counterVersion','counterScope','counterStart','counterWidth','subfolderTemplate','renameTemplate','cleanNumberSuffix','destination','contentContains','recursive','maxDepth','pruneEmptyDirs','workflowVersion','workflow','tags','sources','keywords'];
const hash=data=>createHash('sha256').update(data).digest('hex');
function fail(message){throw Object.assign(Error('规则同步：'+message),{code:'RULE_SYNC_INVALID'});}
function validId(id){return typeof id==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(id);}
function publicRule(rule){
 if(!rule||typeof rule!=='object'||Array.isArray(rule)||!validId(rule.id)||typeof rule.name!=='string'||rule.name.length>80)fail('规则编号或名称无效');
 // No scripts, tokens, history, credentials or unknown extension properties travel.
 const result={};for(const key of KEYS)if(Object.hasOwn(rule,key))result[key]=structuredClone(rule[key]);
 if(result.captureDefinitions&&Array.isArray(result.captureDefinitions))result.captureDefinitions=result.captureDefinitions.map(d=>({name:d?.name,type:d?.type}));
 if(result.tags!==undefined&&(!Array.isArray(result.tags)||result.tags.length>100||result.tags.some(t=>typeof t!=='string'||t.length>80)))fail('标签配置无效');
 if(result.conditionTree){let n=0;const clean=(node,depth=1)=>{if(++n>64||depth>6)fail('条件树超过安全上限');return node?.type==='group'?{type:'group',op:node.op,children:Array.isArray(node.children)?node.children.map(child=>clean(child,depth+1)):node.children}:{type:node?.type,key:node?.key,value:node?.value};};result.conditionTree=clean(result.conditionTree);}
 result.sources=Array.isArray(result.sources)?result.sources:[];
 if(result.sources.length>100||result.sources.some(p=>typeof p!=='string'||!path.isAbsolute(p)||p.length>4096||/[\x00-\x1f]/.test(p)))fail('来源目录无效或与当前平台不兼容');
 if(result.destination!==undefined&&result.destination!==''&&(typeof result.destination!=='string'||!path.isAbsolute(result.destination)||result.destination.length>4096||/[\x00-\x1f]/.test(result.destination)))fail('目标目录无效或平台不兼容');
 if(result.action!==undefined&&!['move','copy','trash','ignore','continue','rename'].includes(result.action))fail('规则动作未知');
 if(result.workflowVersion===1&&Array.isArray(result.workflow)){
  if(result.workflow.some(s=>s?.type==='finderMetadata'))result.enabled=false;
  result.workflow=result.workflow.filter(s=>!['script','javascript','appleScript','macShortcut','automator','openWith','finderMetadata'].includes(s?.type));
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
  else if(localById.get(id)?.script||localById.get(id)?.workflow?.some(s=>['script','javascript','appleScript','macShortcut','automator','openWith'].includes(s?.type)))status='conflict';
  else if(!prior||diverged&&rh!==prior.remoteHash)status='conflict';
  else if(lh===prior.localHash&&rh!==prior.remoteHash)status='remote-change';
  else if(rh===prior.remoteHash)status='local-change';
  else status='conflict';
  rows.push({id,status,local:a?{name:a.name,sources:a.sources,destination:a.destination||'',hash:lh.slice(0,12),localScript:Boolean(localById.get(id)?.script||localById.get(id)?.workflow?.some(s=>['script','javascript','appleScript','macShortcut','automator','openWith'].includes(s?.type)))}:null,incoming:b?{name:b.name,sources:b.sources,destination:b.destination||'',hash:rh.slice(0,12)}:null});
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
async function readSnapshot(file){
 const initial=await lstatExact(file);if(!initial.isFile()||initial.isSymbolicLink()||initial.size>LIMIT)fail('同步文件不是安全普通文件或超过2MiB');
 const handle=await fs.open(file,'r');try{
  if(!sameRevision(initial,await handleStatExact(handle)))fail('同步文件读取前变化');
  const bytes=Buffer.alloc(LIMIT+1),{bytesRead}=await handle.read(bytes,0,bytes.length,0);
  if(bytesRead!==initial.size||!sameRevision(initial,await handleStatExact(handle))||!sameRevision(initial,await lstatExact(file)))fail('同步文件读取时变化');
  const data=bytes.subarray(0,bytesRead);return {snapshot:parseSnapshot(data),digest:hash(data)};
 }finally{await handle.close();}
}
async function exportSnapshot(file,rules,sync){
 const snapshot=makeSnapshot(rules,sync?.channel,sync?.revision||null),bytes=Buffer.from(JSON.stringify(snapshot,null,2));
 if(bytes.length>LIMIT)fail('生成的同步文件超过2MiB');
 const handle=await fs.open(file,'wx',0o600);try{await handle.writeFile(bytes);await handle.sync();}finally{await handle.close();}
 const read=await readSnapshot(file);if(read.digest!==hash(bytes))fail('写入后未核对成功');
 return {snapshot,digest:read.digest,sync:sync?.channel===snapshot.channel?{...sync,revision:snapshot.revision,seenRevisions:[...new Set([...(sync.seenRevisions||[]),sync.revision,snapshot.revision].filter(Boolean))].slice(-128)}:{channel:snapshot.channel,revision:snapshot.revision,seenRevisions:[snapshot.revision],base:snapshot.rules.map(r=>({id:r.id,remoteHash:digestRule(r),localHash:digestRule(r)}))}};
}
class RuleSyncSession{
 constructor(){this.pending=null;}
 async preview(file,rules,sync){
  const data=await readSnapshot(file),token=randomUUID();
  this.pending={file,digest:data.digest,localRevision:revisionKey(rules),syncRevision:ruleHash(sync||{}),token,expires:Date.now()+600000};
  return {...buildPlan(rules,data.snapshot,sync),token};
 }
 async confirm(token,choices,rules,sync){
  const pending=this.pending;this.pending=null;
  if(!pending||token!==pending.token||Date.now()>pending.expires)fail('预览已失效，请重新核对');
  const data=await readSnapshot(pending.file);
  if(data.digest!==pending.digest||revisionKey(rules)!==pending.localRevision||ruleHash(sync||{})!==pending.syncRevision)fail('规则或同步文件已变化，请重新预览');
  return mergePlan(rules,data.snapshot,sync,choices);
 }
}
module.exports={makeSnapshot,parseSnapshot,buildPlan,mergePlan,readSnapshot,exportSnapshot,RuleSyncSession};
