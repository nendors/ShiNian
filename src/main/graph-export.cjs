'use strict';
// New export or explicit refresh of an exact registered generated revision.
// Unknown public HTML is never overwritten; use durable verified overwrite.
const path=require('node:path'),{randomUUID,createHash}=require('node:crypto');
const native=require('node:fs/promises'),{constants}=require('node:fs'),{fs:exact,handleStatExact}=require('./exact-stat');
const {sameIdentity,sameRevision,hasExactIdentity,optionalStat}=require('./safe-install');
const {protectionContains}=require('./sync-protection');
const {scanGraphRoot,diffInventory,assertGraphRoot}=require('./graph-index.cjs');
const {generateHtml}=require('./graph-html.cjs');
const {inferNameRelations,applyManualRelationChange}=require('./graph-relations.cjs');
const {buildGraph}=require('./graph-model.cjs');
const {executeVerifiedCopy,finalizeVerifiedCopy,checkedParent,recheck}=require('./verified-copy');
const {executeOverwrite,finalizeOverwrite}=require('./verified-overwrite');
const {markRecovery}=require('./recovery-registry');
const OUTPUT='文件关系图.html',MAX_HTML=32*1024*1024;
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
async function verifiedGeneratedDigest(file,expectedProof,expectedBytes,allowStageLink=false){
 if(!Number.isSafeInteger(expectedBytes)||expectedBytes<1||expectedBytes>MAX_HTML)throw Error('图谱核验范围无效');
 const assertResident=async()=>{if(process.platform==='win32'){const cloud=require('./cloud-files'),attrs=await cloud.readAttributes([file],{recursiveDirectories:false,timeoutMs:5000});if(attrs.length!==1||cloud.isStrictUnknown(attrs[0])||cloud.isOnlineOnly(attrs[0]))throw Error('图谱仅在线或驻留未知，拒绝读取');}};
 await assertResident();
 const parents=await checkedParent(file),before=await exact.lstat(file);
 if(!before.isFile()||before.isSymbolicLink()||!sameIdentity(before,expectedProof)||before.birthtimeNsExact!==expectedProof.birthtimeNsExact||(before.nlink!==1&&(!allowStageLink||before.nlink!==2))||before.size!==expectedBytes)throw Error('实际生成图谱身份变化');
 const h=await native.open(file,constants.O_RDONLY|(constants.O_NOFOLLOW||0));
 try{
  const handleBefore=await handleStatExact(h);if(!sameRevision(before,handleBefore))throw Error('实际生成图谱在读取前变化');
  const bytes=Buffer.alloc(expectedBytes+1);let read=0;while(read<bytes.length){const r=await h.read(bytes,read,bytes.length-read,read);if(!r.bytesRead)break;read+=r.bytesRead;}
  if(read!==expectedBytes||!sameRevision(handleBefore,await handleStatExact(h))||!sameRevision(before,await exact.lstat(file)))throw Error('实际生成图谱在核验期间变化');
  await recheck(parents);await assertResident();return sha(bytes.subarray(0,read));
 }finally{await h.close();}
}
class InitialGraphExport{
 constructor({workspace,options=()=>({}),saveRecord,loadRegistered,trash}){
  if(!path.isAbsolute(workspace)||typeof saveRecord!=='function')throw Error('图谱须配置持久本机记录');
  Object.assign(this,{workspace,options,saveRecord,loadRegistered,trash});this.previews=new Map();
 }
 policy(){const opts=this.options();return {...opts,privateRoots:[...(opts.privateRoots||[]),this.workspace]};}
 target(root){return path.join(root,OUTPUT);}
 async preview(root,relations=[]){
  if(protectionContains(root,this.workspace)||protectionContains(this.workspace,root))throw Error('不能在应用私有目录或其祖先生成图谱');
  const policy=this.policy(),snapshot=await scanGraphRoot(root,policy);
  if(!snapshot.complete)throw Error('扫描不完整或有未知驻留，未准备导出');
  const target=this.target(root);
  if(await optionalStat(exact,target))throw Error('同名文件关系图已存在；本阶段不会覆盖任何文件');
  if(!Array.isArray(relations)||relations.length>10000)throw Error('明确关联超过上限');
  const explicitRelations=buildGraph({files:snapshot.entries,relations}).edges;
  const input={files:snapshot.entries,relations:[...explicitRelations,...inferNameRelations(snapshot.entries)]};
  const html=Buffer.from(generateHtml(input),'utf8');if(html.length>MAX_HTML)throw Error('图谱超过32MiB，请选择较小范围');
  // Preview returns only relative names/counts and a one-time token, not
  // filesystem authority for caller-provided target strings.
  const token=randomUUID(),now=Date.now();
  for(const [k,p]of this.previews)if(p.expires<=now)this.previews.delete(k);
  while(this.previews.size>=2)this.previews.delete(this.previews.keys().next().value);
  this.previews.set(token,{root,target,snapshot,html,explicitRelations,digest:sha(html),expires:now+300000});
  return {token,root,targetName:OUTPUT,fileCount:snapshot.entries.length,bytes:html.length,skipped:snapshot.skipped,relativeExamples:snapshot.entries.slice(0,12).map(x=>x.relative),warning:'文件名称与相对路径可能敏感；独立HTML不会包含正文。不会覆盖同名文件。'};
 }
 async verifyPrior(record){
  if(record.target!==this.target(record.root))throw Error('图谱登记目标无效');
  await assertGraphRoot(record.root,{...this.policy(),expectedRoot:record.rootProof});
  if(await verifiedGeneratedDigest(record.target,record.outputProof,record.bytes)!==record.digest)throw Error('已有图谱内容改变，不能覆盖');
 }
 async previewRefresh(id){return this.prepareRefresh(id);}
 async previewRelation(id,revision,edit){
  if(!Number.isSafeInteger(revision)||revision<1)throw Error('图谱修订无效');
  return this.prepareRefresh(id,{revision,edit});
 }
 async prepareRefresh(id,relationRequest=null){
  if(typeof this.loadRegistered!=='function'||typeof this.trash!=='function')throw Error('安全刷新未配置');
  const {record:prior,snapshot:previous}=await this.loadRegistered(id);
  if(relationRequest&&(prior.revision||1)!==relationRequest.revision)throw Error('图谱修订变化，请重新选择');
  await this.verifyPrior(prior);
  const current=await scanGraphRoot(prior.root,{...this.policy(),expectedRoot:prior.rootProof}),change=diffInventory(previous,current);
  if(!change.complete)throw Error('扫描不完整或有未知驻留，保留旧图谱');
  await this.verifyPrior(prior);
  const delta={added:change.added.length,changed:change.changed.length,moved:change.moved.length,removed:change.removed.length,unchanged:change.unchanged};
  if(!relationRequest&&!delta.added&&!delta.changed&&!delta.moved&&!delta.removed)return {unchanged:true,root:prior.root,delta,warning:'没有文件元数据变化，保留原图谱，不写入文件。'};
  const relationChange=relationRequest?relationRequest.edit:null;
  const explicitRelations=relationRequest?applyManualRelationChange(prior.explicitRelations||[],current.entries,relationChange,new Set(previous.entries.map(e=>e.id))):(prior.explicitRelations||[]);
  const relationPreview=relationRequest?{op:relationChange.op,from:current.entries.find(e=>e.id===relationChange.from).relative,to:current.entries.find(e=>e.id===relationChange.to).relative}:null;
  const html=Buffer.from(generateHtml({files:current.entries,relations:[...explicitRelations,...inferNameRelations(current.entries)]}),'utf8');
  if(html.length>MAX_HTML)throw Error('图谱超过32MiB，请减小范围');
  const token=randomUUID(),now=Date.now();
  for(const [k,p]of this.previews)if(p.expires<=now)this.previews.delete(k);
  while(this.previews.size>=2)this.previews.delete(this.previews.keys().next().value);
  this.previews.set(token,{root:prior.root,target:prior.target,snapshot:current,prior,html,explicitRelations,relationChange,digest:sha(html),expires:now+300000});
  return {token,refresh:true,root:prior.root,targetName:OUTPUT,fileCount:current.entries.length,bytes:html.length,skipped:current.skipped,delta,relationPreview,relativeExamples:current.entries.slice(0,12).map(x=>x.relative),warning:'仅更新已登记的生成图谱，旧版本先隔离核验，登记成功后移入系统回收站；不会修改原始文件。移除是索引差异，不代表删除文件。'};
 }
 async confirmRefresh(preview,current){
  const {prior,root,target}=preview;
  const saved=await this.loadRegistered(prior.id);
  if(JSON.stringify(saved.record)!==JSON.stringify(prior))throw Error('已有图谱修订变化，请重新预览');
  await this.verifyPrior(prior);
  // Verify both the registered SHA and the existing overwrite transaction's
  // richer fingerprint against a single exact target revision before staging.
  const old=await exact.lstat(target);
  const fingerprint=await require('./filesystem').fingerprint(target);
  if(!sameRevision(old,await exact.lstat(target)))throw Error('已有图谱在核验期间变化');
  await this.verifyPrior(prior);
  if(!sameRevision(old,await exact.lstat(target)))throw Error('已有图谱在核验期间变化');
  await native.mkdir(this.workspace,{recursive:true,mode:0o700});
  const parents=await checkedParent(path.join(this.workspace,'_'));
  const source=path.join(this.workspace,'graph-'+randomUUID()+'.html');
  let expected=null,item=null,complete=false;
  const validate=async()=>{await assertGraphRoot(root,{...this.policy(),expectedRoot:prior.rootProof});await recheck(parents);if(!sameRevision(expected,await exact.lstat(source)))throw Error('图谱暂存内容变化');};
  try{
   await recheck(parents);const handle=await native.open(source,'wx',0o600);
   try{await handle.writeFile(preview.html);await handle.sync();}finally{await handle.close();}
   expected=await exact.lstat(source);
   if(!hasExactIdentity(expected)||!expected.isFile()||expected.isSymbolicLink()||expected.nlink!==1)throw Error('图谱暂存身份不可核验');
   await validate();
   if(!sameRevision(old,await exact.lstat(target)))throw Error('已有图谱在提交前变化');
   item=await executeOverwrite({source,target,action:'copy',expectedTarget:{stat:old,fingerprint}},validate,undefined,()=>{},undefined);
   if(!item.overwriteRecovery?.id)throw Error('缺少持久覆盖恢复登记');
   const installed=await exact.lstat(target),proof=item.overwriteRecovery.targetProof;
   if(!sameIdentity(installed,proof)||!installed.birthtimeNsExact||installed.birthtimeNsExact==='0')throw Error('新图谱身份不可核验');
   const record={...prior,explicitRelations:preview.explicitRelations,rootProof:current.rootProof,digest:preview.digest,bytes:preview.html.length,outputProof:{...proof,birthtimeNsExact:installed.birthtimeNsExact},fileCount:current.entries.length,updatedAt:new Date().toISOString()};
   if(await verifiedGeneratedDigest(target,record.outputProof,record.bytes,true)!==record.digest)throw Error('新图谱摘要变化');
   // Never retire the old generation unless private index CAS committed and
   // independently read back. If DB outcome is ambiguous, both candidates plus
   // the central journal remain; attempting blind rollback could desync DB.
   await this.saveRecord(record,current,prior,preview.relationChange);
   const result=await finalizeOverwrite(item,this.trash);
   if(!result.complete)return {created:false,refreshed:true,complete:false,record,warning:'新图谱已登记；旧版保留于恢复中心，请核验。'+(result.reason||'')};
   complete=true;return {created:false,refreshed:true,complete:true,record};
  }catch(error){
   if(item?.overwriteRecovery?.id){await markRecovery(item.overwriteRecovery.id,'recovery-required',{note:'图谱登记未完成；保留新旧图谱独立副本。'+error.message});error.message+='；已保留旧图谱与恢复登记，请在恢复中心核验';}
   throw error;
  }finally{
   if(complete&&expected){try{await recheck(parents);if(sameRevision(expected,await exact.lstat(source)))await native.unlink(source);}catch{}}
  }
 }
 async confirm(token){
  const preview=this.previews.get(token);this.previews.delete(token);
  if(!preview||preview.expires<Date.now())throw Error('图谱预览已过期，请重新选择');
  const root=preview.root,target=preview.target;
  const current=await scanGraphRoot(root,{...this.policy(),expectedRoot:preview.snapshot.rootProof});
  const change=diffInventory(preview.snapshot,current);
  if(!change.complete||change.added.length||change.changed.length||change.moved.length||change.removed.length)throw Error('文件或目录在确认前变化，请重新预览');
  if(preview.prior)return this.confirmRefresh(preview,current);
  if(await optionalStat(exact,target))throw Error('同名文件已出现，保留原文件');
  // Private, exclusively created, fully synced source. A durable normal
  // verified-copy transaction then installs without clobbering concurrent
  // arrivals, and its central recovery is preserved until graph record saves.
  await native.mkdir(this.workspace,{recursive:true,mode:0o700});
  const parents=await checkedParent(path.join(this.workspace,'_'));
  const source=path.join(this.workspace,'graph-'+randomUUID()+'.html');
  let expected=null,record=null,complete=false;
  const rootCheck=async()=>{await assertGraphRoot(root,{...this.policy(),expectedRoot:preview.snapshot.rootProof});await recheck(parents);if(!sameRevision(expected,await exact.lstat(source)))throw Error('预览暂存内容变化');};
  try{
   await recheck(parents);
   const handle=await native.open(source,'wx',0o600);
   try{await handle.writeFile(preview.html);await handle.sync();}finally{await handle.close();}
   expected=await exact.lstat(source);
   if(!hasExactIdentity(expected)||!expected.isFile()||expected.isSymbolicLink()||expected.nlink!==1)throw Error('预览暂存身份无法核验');
   await rootCheck();
   const item=await executeVerifiedCopy({source,target,action:'copy'},expected,rootCheck,undefined,()=>{},undefined,{requireExistingParent:true});
   if(!item.copyRecovery?.id)throw Error('缺少持久恢复登记，保留图谱暂存');
   // Caller must durably persist private graph generation metadata, including
   // exact final digest and root identity, before finalizing the transaction.
   const installed=await exact.lstat(target);
   if(!sameIdentity(installed,item.copyRecovery.stagedProof)||!installed.birthtimeNsExact||installed.birthtimeNsExact==='0')throw Error('实际图谱身份不可核验');
   const outputProof={...item.copyRecovery.stagedProof,birthtimeNsExact:installed.birthtimeNsExact};
   record={id:randomUUID(),root,rootProof:current.rootProof,target,digest:preview.digest,fingerprint:item.undoFingerprint,source,copyRecovery:item.copyRecovery,createdAt:new Date().toISOString(),fileCount:current.entries.length,bytes:preview.html.length,outputProof,schema:1,explicitRelations:preview.explicitRelations};
   if(await verifiedGeneratedDigest(target,outputProof,preview.html.length,true)!==preview.digest)throw Error('实际生成文件摘要变化，保留恢复登记');
   await this.saveRecord(record,current);
   const finalized=await finalizeVerifiedCopy(item);
   if(!finalized?.complete)return {created:true,complete:false,record,warning:'图谱已生成；暂存清理需恢复核验'};
   complete=true;return {created:true,complete:true,record};
  }finally{
   // Never remove a competing/private unknown object. Retain source on any
   // incomplete copy or history failure for the recovery center.
   if(complete&&expected){try{await recheck(parents);if(sameRevision(expected,await exact.lstat(source)))await native.unlink(source);}catch{}}
  }
 }
}
module.exports={InitialGraphExport,OUTPUT,verifiedGeneratedDigest};
