const fs=require('node:fs/promises');
const path=require('node:path');
const {signature}=require('./duplicate-index');
const {inside}=require('./organizer');
const {pathKey,samePath}=require('../shared/path-key');
const filesystem = require('./filesystem');
const {isRecoveryArtifact}=require('./safe-install');

async function refreshArchive(item, history, verifiedFiles, trash) {
  if (item.skipped || item.directory || item.conflictPolicy !== 'rename' || !item.undoFingerprint) return;
  const active = entry => entry.target && !entry.error && !entry.skipped && !entry.undoneAt && !entry.replacedAt;
  const old = history.find(entry => entry.source && samePath(entry.source, item.source) && active(entry));
  if (!old?.undoFingerprint || isRecoveryArtifact(old.target) || old.action !== item.action || old.ruleId !== item.ruleId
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
    await trash(old.target);
  } catch (error) {
    item.replacementWarnings = [{ file: old.target, reason: error.message }];
    return;
  }
  if (!samePath(item.target, item.preferredTarget)) {
    await restoreName(item, old.target, verifiedFiles, item.replacementWarnings ??= []);
  }
  old.replacedAt = item.time;
  old.replacement = item.target;
  item.recycledDuplicates = [old.target];
}

async function restoreName(item, target, verifiedFiles, warnings) {
  const staged = item.target;
  const proof = verifiedFiles.get(staged);
  let reservation;
  let installed = false;
  let stagedStat;
  try {
    stagedStat = await filesystem.lstat(staged);
    if (!proof || signature(stagedStat) !== proof.stamp) throw new Error('新归档文件已被修改');
    await filesystem.reserve(target);
    reservation = signature(await filesystem.lstat(target));
    await filesystem.rename(staged, target);
    installed = true;
  } catch (error) {
    if (reservation) {
      const actual = await filesystem.lstat(target).catch(() => null);
      if (actual && signature(actual) === reservation) {
        await filesystem.rm(target, { force: true }).catch(() => {});
      } else if (actual && actual.dev === stagedStat.dev && actual.ino === stagedStat.ino) {
        installed = true;
      }
    }
    warnings.push({ file: target, reason: error.message });
  }
  if (installed) {
    item.target = target;
    verifiedFiles.delete(staged);
    const actual = await filesystem.lstat(item.target).catch(() => null);
    if (actual && actual.dev === stagedStat.dev && actual.ino === stagedStat.ino
        && actual.size === stagedStat.size && actual.mtimeMs === stagedStat.mtimeMs) {
      verifiedFiles.set(item.target, { ...proof, stamp: signature(actual) });
    }
  }
}

// Only run after the new copy is verified. Recycling failures leave both copies.
async function recycleDuplicates(item,groups,{verifiedFiles,index,trash,removed=new Set(),previous=new Map(),sources=[]}){
  const recycled=[],warnings=[];
  if(!groups?.length)return{recycled,warnings};
  const proof=verifiedFiles.get(item.target);
  for(const group of groups){
    if(!group.files.some(file=>file.source&&samePath(file.source,item.source)))continue;
    for(const entry of group.files){
      const old=entry.source?(previous.get(pathKey(entry.file))??previous.get(entry.file)):entry;
      const oldKey=old?.file?pathKey(old.file):null;
      if(!old||isRecoveryArtifact(old.file)||samePath(old.file,item.target)||removed.has(oldKey)||removed.has(old.file)||sources.some(source=>inside(source,old.file)))continue;
      try{
        if(!proof||proof.hash!==group.hash||signature(await fs.lstat(item.target))!==proof.stamp)throw new Error('新副本已变化或尚未完成核验，旧副本保留');
        if(!old.stamp||await index.hash(old.file,false,old.stamp)!==group.hash)throw new Error('旧副本内容已变化，保留原文件');
        // Recheck the new copy after potentially long old-file verification.
        if(signature(await fs.lstat(item.target))!==proof.stamp)throw new Error('新副本已变化，旧副本保留');
        await trash(old.file);removed.add(oldKey);recycled.push(old.file);
      }catch(error){warnings.push({file:old.file,reason:error.message});}
    }
  }
  if (item.conflictPolicy === 'rename' && item.preferredTarget
      && !samePath(item.target, item.preferredTarget)
      && recycled.some(file => samePath(file, item.preferredTarget))) {
    await restoreName(item, item.preferredTarget, verifiedFiles, warnings);
    if (samePath(item.target, item.preferredTarget)) removed.delete(pathKey(item.target));
  }
  return{recycled,warnings};
}
function resolvePending(history,results,now=new Date().toISOString()){
  const completed=new Set(results.filter(item=>item.source&&!item.error&&!item.verificationPending&&(((item.target||item.trashed)&&!item.skipped)||item.skipped==='已位于目标目录')).map(item=>pathKey(item.source)));
  for(const item of history)if(!item.resolvedAt&&item.source&&completed.has(pathKey(item.source))&&(item.verificationPending||item.duplicates?.length&&item.skipped)){item.resolvedAt=now;item.resolution='已重新核实并处理';}
}
function reconcilePending(history){
  const completed=new Set();
  for(const item of history){
    if(!item.source)continue;
    const key=pathKey(item.source);
    if((item.target||item.trashed)&&!item.error&&!item.skipped)completed.add(key);
    else if(completed.has(key)&&!item.resolvedAt&&(item.verificationPending||item.duplicates?.length&&item.skipped)){item.resolvedAt=new Date().toISOString();item.resolution='后续记录已核实并处理';}
  }
}
module.exports={recycleDuplicates,refreshArchive,resolvePending,reconcilePending};
