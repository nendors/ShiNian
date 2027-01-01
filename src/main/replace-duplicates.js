const {isOrganizingExcluded:organizingExcluded}=require('./temporary-files');
const fs=require('./exact-stat').fs;
const path=require('node:path');
const {signature}=require('./duplicate-index');
const {inside,execute}=require('./organizer');
const {createHash}=require('node:crypto');
const {proofOf}=require('./recovery-format');
const {retireCopy}=require('./retire-copy');
const {pathKey,samePath}=require('../shared/path-key');
const {pendingGroups,needsRecovery}=require('./retry-policy');
const filesystem = require('./filesystem');
const {changedError}=require('./safe-install');
function wrappedFingerprint(hash){if(!/^[a-f0-9]{64}$/i.test(hash))throw Error('重复摘要无效');return createHash('sha256').update(JSON.stringify(['','file'])).update(Buffer.from(hash,'hex')).digest('hex');}
function rememberRetirement(item,data,file){if(data){(item.retireRecoveries??=[]).push(data);(item.pendingRecycle??=[]).push(file);return false;}return true;}

async function refreshArchive(item, history, verifiedFiles, trash,protectedRoots=()=>[]) {
  if (item.skipped || item.directory || item.conflictPolicy !== 'rename' || !item.undoFingerprint) return;
  const active = entry => entry.target && !entry.error && !entry.skipped && !entry.undoneAt && !entry.replacedAt;
  const old = history.find(entry => entry.source && samePath(entry.source, item.source) && active(entry));
  if (!old?.undoFingerprint || organizingExcluded(old.target) || old.action !== item.action || old.ruleId !== item.ruleId
      || !samePath(old.preferredTarget || old.target, item.preferredTarget)
      || samePath(old.target, item.target) || samePath(old.target, item.source)
      || history.find(entry => active(entry) && samePath(entry.target, old.target)) !== old) return;

  const staged = item.target;
  const proof = verifiedFiles.get(staged);
  if (!proof) return;
  try {
    const oldStat = await filesystem.lstat(old.target);
    if (!oldStat.isFile() || await filesystem.fingerprint(old.target) !== old.undoFingerprint) {
      throw new Error('原归档文件已被修改');
    }
    const stagedStat = await filesystem.lstat(staged);
    if (signature(stagedStat) !== proof.stamp) throw new Error('新归档文件已被修改');
    if (signature(await filesystem.lstat(old.target)) !== signature(oldStat)) throw new Error('原归档文件已被修改');
    const retired=await retireCopy({source:staged,target:old.target,undoFingerprint:old.undoFingerprint},{recycle:true,witnessFingerprint:item.undoFingerprint,trash});
    if(rememberRetirement(item,retired,old.target))item.recycledDuplicates=[...(item.recycledDuplicates||[]),old.target];
  } catch (error) {
    item.replacementWarnings = [{ file: old.target, reason: error.message }];
    return;
  }
  if (!samePath(item.target, item.preferredTarget)) {
    await restoreName(item, old.target, verifiedFiles, item.replacementWarnings ??= [],protectedRoots);
  }
  old.replacedAt = item.time;
  old.replacement = item.target;

}

async function restoreName(item, target, verifiedFiles, warnings,protectedRoots=()=>[]) {
  const staged = item.target;
  const proof = verifiedFiles.get(staged);
  try {
    const stagedStat=await filesystem.lstat(staged);
    if(!proof||signature(stagedStat)!==proof.stamp||!stagedStat.isFile())throw Error('新归档文件已被修改或不是已核验普通文件');
    const expected=wrappedFingerprint(proof.hash);
    const reverse=await execute({source:staged,target,action:'move'},async()=>{
      if(signature(await filesystem.lstat(staged))!==proof.stamp||await filesystem.fingerprint(staged)!==expected)throw changedError(staged);
    },null,()=>{},null,null,false,{protectedRoots});
    if(reverse.undoFingerprint!==expected)throw changedError(target);
    const actual=await filesystem.lstat(target);if(await filesystem.fingerprint(target)!==expected)throw changedError(target);
    item.target=target;
    if(reverse.copyRecovery?.id)(item.postMoveRecoveries??=[]).push({source:reverse.source,target:reverse.target,copyRecovery:reverse.copyRecovery,undoFingerprint:reverse.undoFingerprint});
    for(const data of item.retireRecoveries||[])if(samePath(data.witnessPath||data.source,staged)){data.witnessPath=target;data.witnessProof=proofOf(actual);}
    for(const data of item.postMoveRecoveries||[])if(samePath(data.target,staged))data.target=target;
    verifiedFiles.delete(staged);verifiedFiles.set(target,{...proof,stamp:signature(actual)});
  }catch(error){warnings.push({file:target,reason:error.message});}
}

// Only run after the new copy is verified. Recycling failures leave both copies.
async function recycleDuplicates(item,groups,{verifiedFiles,index,trash,removed=new Set(),previous=new Map(),sources=[],protectedRoots=()=>[]}){
  const recycled=[],retired=[],warnings=[];
  if(!groups?.length)return{recycled,retired,warnings};
  const proof=verifiedFiles.get(item.target);
  for(const group of groups){
    if(!group.files.some(file=>file.source&&samePath(file.source,item.source)))continue;
    for(const entry of group.files){
      const old=entry.source?(previous.get(pathKey(entry.file))??previous.get(entry.file)):entry;
      const oldKey=old?.file?pathKey(old.file):null;
      if(!old||organizingExcluded(old.file)||samePath(old.file,item.target)||removed.has(oldKey)||removed.has(old.file)||sources.some(source=>inside(source,old.file)))continue;
      try{
        if(!proof||proof.hash!==group.hash||signature(await fs.lstat(item.target))!==proof.stamp)throw new Error('新副本已变化或尚未完成核验，旧副本保留');
        if(!old.stamp||await index.hash(old.file,false,old.stamp)!==group.hash)throw new Error('旧副本内容已变化，保留原文件');
        // Recheck the new copy after potentially long old-file verification.
        if(signature(await fs.lstat(item.target))!==proof.stamp)throw new Error('新副本已变化，旧副本保留');
        const proofDigest=wrappedFingerprint(group.hash);
        const pending=await retireCopy({source:item.target,target:old.file,undoFingerprint:proofDigest},{recycle:true,witnessFingerprint:proofDigest,trash});
        removed.add(oldKey);if(rememberRetirement(item,pending,old.file))recycled.push(old.file);else retired.push(old.file);
      }catch(error){warnings.push({file:old.file,reason:error.message});}
    }
  }
  const desiredName=item.suffixCleanup?.canonicalTarget || item.preferredTarget;
  if (item.conflictPolicy === 'rename' && desiredName
      && !samePath(item.target, desiredName)
      && [...recycled,...retired].some(file => samePath(file, desiredName))) {
    await restoreName(item, desiredName, verifiedFiles, warnings,protectedRoots);
    if (samePath(item.target, desiredName)) removed.delete(pathKey(item.target));
  }
  return{recycled,retired,warnings};
}
function resolvePending(history,results,now=new Date().toISOString()){
  const blocked=new Set([...pendingGroups(history)].filter(([,rows])=>rows.some(needsRecovery)).map(([key])=>key));
  const completed=new Set(results.filter(item=>item.source&&!item.error&&!item.verificationPending&&(((item.target||item.trashed)&&!item.skipped)||item.skipped==='已位于目标目录')).map(item=>pathKey(item.source)));
  for(const item of history)if(!item.resolvedAt&&item.source&&completed.has(pathKey(item.source))&&!blocked.has(pathKey(item.source))&&(item.verificationPending||item.duplicates?.length&&item.skipped)){item.resolvedAt=now;item.resolution='已重新核实并处理';}
}
function reconcilePending(history){
  const blocked=new Set([...pendingGroups(history)].filter(([,rows])=>rows.some(needsRecovery)).map(([key])=>key));
  const completed=new Set();
  for(const item of history){
    if(!item.source)continue;
    const key=pathKey(item.source);
    if((item.target||item.trashed)&&!item.error&&!item.skipped)completed.add(key);
    else if(completed.has(key)&&!blocked.has(key)&&!item.resolvedAt&&(item.verificationPending||item.duplicates?.length&&item.skipped)){item.resolvedAt=new Date().toISOString();item.resolution='后续记录已核实并处理';}
  }
}
module.exports={recycleDuplicates,refreshArchive,resolvePending,reconcilePending};
