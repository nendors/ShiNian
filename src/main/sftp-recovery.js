'use strict';
const path=require('node:path');
const {inspectSftpIntent,recoveryUrls,uploadSftp}=require('./sftp-transfer');
const {lstatExact}=require('./exact-stat'),{hasExactIdentity,sameRevision}=require('./safe-install'),{checkedParent,recheck}=require('./verified-copy');
const {intersectsProtected,protectionContains}=require('./sync-protection'),{hasRecoveryPath,isTemporaryName}=require('./temporary-files');
const {readAttributes,isStrictUnknown,isOnlineOnly}=require('./cloud-files');
function recoveryContext(run,index){
 if(!run||!['running','failed','steps-completed','abandoned'].includes(run.phase)||!Number.isInteger(index)||index<1||index>12)throw Error('仅支持已有远端中断登记');
 const row=run.evidence?.find(r=>r.index===index),step=run.plan?.steps?.[index-1];
 if(row?.type!=='sftp'||step?.type!=='sftp'||step.confirmExternal!==true||typeof step.profileId!=='string'||typeof row.input!=='string'||!row.remoteIntent||row.remoteEvidence?.remoteVerified===true)throw Error('没有未确认的SFTP远端计划');
 return {row,profileId:step.profileId};
}
async function inspectRecovery(run,index,profiles,progress,retryIntent=null){
 const {row,profileId}=recoveryContext(run,index);
 // Check the non-secret profile URL against durable intent before touching
 // credentials or opening a connection. No new host can be selected here.
 const info=profiles.info(profileId);recoveryUrls(info,row.input,row.remoteIntent);
 const intent=retryIntent||row.remoteIntent;
 if(intent.destination!==row.remoteIntent.destination||intent.hostBinding!==row.remoteIntent.hostBinding||intent.bytes!==row.remoteIntent.bytes||intent.sha256!==row.remoteIntent.sha256)throw Error('远端重发登记与原登记不一致');
 recoveryUrls(info,row.input,intent);
 const profile=await profiles.credentials(profileId);
 return inspectSftpIntent(row.input,profile,intent,{progress});
}
async function localResidency(file){
 if(process.platform!=='win32')return true;
 try{const a=await readAttributes([file],{recursiveDirectories:false,timeoutMs:5000});return a.length===1&&!isStrictUnknown(a[0])&&!isOnlineOnly(a[0]);}catch{return false;}
}
async function retryRecovery(journal,id,index,profiles,{protectedRoots=()=>[],privateRoots=()=>[],residency=localResidency,progress=()=>{},confirmed=false}={}){
 if(confirmed!==true)throw Error('必须明确授权重发原文件到原SFTP服务器');
 const run=journal.get(id),{row,profileId}=recoveryContext(run,index);
 if(run.phase!=='failed'||run.step!==index||row.status!=='failed'||!run.evidence.slice(0,index).every(e=>e.status==='completed')||!run.evidence.slice(index+1).every(e=>e.status==='not-run')||journal.sftpRetry(id,index))throw Error('不允许重放旧动作链或重复重发登记');
 const source=row.input,intent=row.remoteIntent,info=profiles.info(profileId);recoveryUrls(info,source,intent);
 const guard=()=>{
  if(!path.isAbsolute(source)||path.resolve(source)!==source||hasRecoveryPath(source)||isTemporaryName(path.basename(source))||intersectsProtected(source,protectedRoots())||privateRoots().some(p=>typeof p==='string'&&path.isAbsolute(p)&&protectionContains(p,source)))throw Error('原本机来源在保护或私有目录，不重发');
 };
 guard();const parents=await checkedParent(source),original=await lstatExact(source);
 if(!original.isFile()||original.isSymbolicLink()||!hasExactIdentity(original)||original.size!==intent.bytes)throw Error('本机原件身份或长度无法核验，不重发');
 const validateSource=async()=>{
  guard();await recheck(parents);if(await residency(source)!==true||!sameRevision(original,await lstatExact(source)))throw Error('本机原件已改变或非明确常驻，不重发');
  await recheck(parents);guard();
 };
 await validateSource();const profile=await profiles.credentials(profileId);let begun=false;
 try{
  const evidence=await uploadSftp(source,profile,{expectedIntent:intent,validateSource,progress,
   beforeConnect:()=>{journal.beginSftpRetry(id,index);begun=true;},
   prepare:next=>journal.prepareSftpRetry(id,index,next)
  });
  return journal.finishSftpRetry(id,index,evidence);
 }catch(error){
  if(begun){try{journal.finishSftpRetry(id,index);}catch{/* durable running record stays ambiguous */}}
  throw error;
 }
}
module.exports={recoveryContext,inspectRecovery,retryRecovery};
