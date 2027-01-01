const fs = require('./filesystem');
const {sameRevision}=require('./safe-install');
const {readStream}=require('./io-watchdog');
const { createHash } = require('node:crypto');
const path = require('node:path');
const {namedStreamProof,addProof}=require('./windows-streams');
const posixXattrs=require('./posix-xattrs');
const { execute } = require('./organizer');
const {readTags,writeTags}=require('./automation');
async function fingerprint(root, onFileHash = null,onProgress=()=>{}) {
  require('./cloud-files').assertMacCloudOutside(root);
  if(process.env.SHI_NIAN_SERVICE_WORKER!=='1')return fs.fingerprint(root,onFileHash);
  const hash = createHash('sha256');
  let visited=0;
  async function visit(file, relative) {
    const before = await fs.lstat(file);
    if(++visited%100===0)onProgress('正在核验归档结构…',{phase:'verification',source:file,processed:visited,total:null});
    let fileHash;
    hash.update(JSON.stringify([relative, before.isSymbolicLink() ? 'link' : before.isDirectory() ? 'directory' : 'file']));
    if (before.isSymbolicLink()) hash.update(await fs.readlink(file));
    else if (before.isDirectory()) for (const name of (await fs.readdir(file)).sort()) await visit(path.join(file, name), path.join(relative, name));
    else if(before.isFile()) { const content = createHash('sha256');let bytesRead=0;for await (const chunk of readStream(file)){content.update(chunk);bytesRead+=chunk.length;onProgress('正在核验归档内容…',{phase:'verification',source:file,bytesRead,bytesTotal:before.size});}const digest=content.digest();fileHash=digest.toString('hex'); hash.update(digest); }
    else throw Object.assign(new Error('不支持特殊文件核验'),{code:'UNSUPPORTED_FILE',path:file});
    if(before.isFile()||before.isDirectory())addProof(hash,await namedStreamProof(file,before,(bytesRead,bytesTotal)=>onProgress('正在核验附加数据流…',{phase:'verification',source:file,bytesRead,bytesTotal})));
    if(before.isFile()||before.isDirectory())posixXattrs.addProof(hash,await posixXattrs.attributeProof(file,before,(bytesRead,bytesTotal)=>onProgress('正在核验扩展属性…',{phase:'verification',source:file,bytesRead,bytesTotal})));
    const after = await fs.lstat(file);
    if (!sameRevision(before,after)) throw new Error('核验时文件发生变化，请稍后重试');
    if(fileHash&&onFileHash)onFileHash(file,fileHash,after);
  }
  await visit(root, ''); return hash.digest('hex');
}
async function undo(item) {
  if([item.source,item.target].some(f=>require('./cloud-files').macCloudProtected(f)))throw new Error('macOS系统云目录禁止自动撤销，避免同步传播');
  if(item.syncProtection)throw new Error('同步安全归档已保留源文件；禁止直接撤销导致同步删除，请先在客户端核对');
  if(item.workflowSteps?.some(s=>s.type==='nativeReadonly'&&s.nativeIntent?.attribute==='macImmutable'&&s.status==='completed'&&s.nativeEvidence?.after===true&&s.nativeEvidence.before!==s.nativeEvidence.after&&!s.nativeUndoAt))throw Error('归档文件已设置macOS锁定标志，请先在同一历史步骤明确恢复文件锁定，再撤销整理');
  let undoTagError,undoRecovery;
  if (!item.undoFingerprint || item.undoneAt || item.replacedAt || item.error || item.skipped) throw new Error('该记录不支持撤销、已经撤销或已被新文件替换');
  const manual=item.nameReviewRecovery?.copyRecovery?.renameBinding?item.nameReviewRecovery:null;
  const manualGuard=manual?async()=>{
    if(manual.target!==item.target)throw Error('人工命名历史目标不一致，停止撤销');
    if(item.renameBinding)await require('./verified-copy').assertDirectoryChain(item.renameBinding.parents);
    await require('./in-place-rename-plan').assertRenameBinding(manual,true);
  }:null;
  const confirmUnchanged = async () => {
    if(manualGuard)await manualGuard();
    if (await fingerprint(item.target) !== item.undoFingerprint) throw new Error('归档内容已被修改，已停止撤销');
    if(manualGuard)await manualGuard();
  };
  await confirmUnchanged();
  if(item.tagsAfter&&process.platform==='darwin'&&JSON.stringify(await readTags(item.target))!==JSON.stringify(item.tagsAfter))throw new Error('Finder 标签已被修改，已停止撤销');
  if (item.action === 'move') {
    try { await fs.lstat(item.source); throw new Error('原位置已有同名项目，已停止撤销'); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
    if(item.temporaryArchive===true){
      const reversed=await require('./temporary-archive').reverseTemporaryArchive(item,confirmUnchanged);
      undoRecovery={kind:'move',source:reversed.source,target:reversed.target,copyRecovery:reversed.copyRecovery,undoFingerprint:reversed.undoFingerprint};
    }else if(item.nativeNameRename&&!manual&&require('../shared/path-key').samePath(path.dirname(item.target),path.dirname(item.source))){
      const before=await fs.lstat(item.target);await confirmUnchanged();
      if(!sameRevision(before,await fs.lstat(item.target)))throw Error('文件核验期间变化，停止撤销');
      const rows=await require('./rename-history').renameHistoryEntries([{...item,id:item.id||'native-undo'}],[{id:item.id||'native-undo',newName:path.basename(item.source),expectedRevision:require('../shared/file-signature').signature(before)}],null,{retainJournal:true,exclusiveMove:true});
      if(rows.length!==1||rows[0].target!==item.source||await fingerprint(item.source)!==item.undoFingerprint)throw Error('独占撤销未核验，请检查恢复中心');
      undoRecovery={kind:'rename',journal:rows.recoveryJournal,id:rows.recoveryTransactionId};
    }else{
      const bound=['linux','darwin','win32'].includes(process.platform)&&(!manual&&(item.renameBinding||item.copyRecovery?.renameBinding)||manual&&require('../shared/path-key').samePath(path.dirname(item.target),path.dirname(item.source)));
      const renameBinding=bound?await require('./in-place-rename-plan').reverseRenameBinding(manual||item,item.source):null;
      const reversed=await execute({ source:item.target,target:item.source,action:'move',...(item.inPlaceRename||renameBinding?{inPlaceRename:true,conflictPolicy:'skip',...(renameBinding?{renameBinding}:{})}:{}) }, confirmUnchanged,null,()=>{},null,null,false,(item.copyRecovery?.nativeMove||renameBinding)&&process.platform==='win32'?{protectedRoots:()=>require('./cloud-files').syncRoots()}:null);
      if(reversed.copyRecovery?.id)undoRecovery={kind:'move',source:reversed.source,target:reversed.target,copyRecovery:reversed.copyRecovery,undoFingerprint:reversed.undoFingerprint};
    }
    if(item.tagsBefore&&process.platform==='darwin')try{await writeTags(item.source,item.tagsBefore);}catch(e){undoTagError=e.message;}
  } else if (item.action === 'copy') {
    // A restored/native-flag archive may be retired only against the exact
    // post-restoration revision; matching bytes alone cannot authorize a
    // different file installed at that name after the explicit unlock.
    const restoredFlag=item.workflowSteps?.find(s=>s.type==='nativeReadonly'&&s.nativeIntent?.attribute==='macImmutable'&&s.status==='completed');
    let candidateProof=null;
    if(restoredFlag){
      candidateProof=restoredFlag.nativeUndoEvidence?.postProof;
      if(!restoredFlag.nativeUndoAt||restoredFlag.nativeUndoEvidence?.contentVerified!==true||candidateProof?.expectedFlag!==false||candidateProof.fingerprint!==item.undoFingerprint||await require('./mac-immutable-action').readOwnerFlag(item.target,candidateProof))throw Error('恢复后的归档身份或锁定状态变化，保留文件');
    }
    const retired=await require('./retire-copy').retireCopy(item,{candidateProof,...(manualGuard?{guard:manualGuard}:{})});
    if(retired?.id)undoRecovery={kind:'copy',...retired};
  }
  else throw new Error('不支持撤销该操作');
  return { ...item, undoneAt: new Date().toISOString(), undoTagError,...(undoRecovery?{undoRecovery}:{}) };
}
async function finalizeUndo(item){
 const recovery=item?.undoRecovery;if(!recovery)return;
 if(recovery.kind==='move')await require('./verified-copy').finalizeVerifiedCopy(recovery);
 else if(recovery.kind==='copy')await require('./retire-copy').finalizeRetiredCopy(recovery);
 else if(recovery.kind==='rename')await require('./rename-history').finalizeRenameRecovery({recoveryJournal:recovery.journal,recoveryTransactionId:recovery.id});
}
async function persistUndoHistory(configStore,items){
 await configStore.save();
 for(const item of items)await finalizeUndo(item);
}
module.exports = { fingerprint, undo, finalizeUndo, persistUndoHistory };
