// Same-volume, no-clobber installation helpers. A regular file is linked with
// exclusive creation, so a competing file can never be overwritten by rename.

async function optionalStat(fs, file) {
  try { return await fs.lstat(file); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
function hasExactIdentity(stat){return !!stat&&/^-?\d{1,24}$/.test(stat.devExact||'')&&/^-?\d{1,24}$/.test(stat.inoExact||'')&&!['0','-0'].includes(stat.inoExact);}
function reliableIdentity(stat){return hasExactIdentity(stat)||!!stat&&Number.isSafeInteger(stat.dev)&&Number.isSafeInteger(stat.ino)&&stat.ino!==0;}
function sameObjectId(first,second){
 if(!reliableIdentity(first)||!reliableIdentity(second))return false;
 if(hasExactIdentity(first)&&hasExactIdentity(second))return first.devExact===second.devExact&&first.inoExact===second.inoExact;
 // Legacy Number evidence is only usable if both numbers are exact integers.
 return Number.isSafeInteger(first.dev)&&Number.isSafeInteger(first.ino)&&Number.isSafeInteger(second.dev)&&Number.isSafeInteger(second.ino)&&first.dev===second.dev&&first.ino===second.ino;
}
function kind(stat){return stat?.kind||stat?.type||(stat?.isSymbolicLink?.()?'link':stat?.isFile?.()?'file':stat?.isDirectory?.()?'directory':'other');}
function sameIdentity(first,second){return sameObjectId(first,second)&&kind(first)===kind(second);}
function exactOrNumeric(first,second,exact,number){return typeof first?.[exact]==='string'&&typeof second?.[exact]==='string'?first[exact]===second[exact]:first?.[number]===second?.[number];}
function sameContentRevision(first,second){return sameIdentity(first,second)&&exactOrNumeric(first,second,'sizeExact','size')&&exactOrNumeric(first,second,'mtimeNsExact','mtimeMs');}
function sameRevision(first,second){return sameContentRevision(first,second)&&exactOrNumeric(first,second,'ctimeNsExact','ctimeMs');}
function existsError(file) {
  return Object.assign(new Error('目标已被占用，保留原文件：' + file), { code: 'EEXIST', path: file });
}
function changedError(file) {
  return Object.assign(new Error('文件发生变化，保留原文件：' + file), { code: 'FILE_CHANGED', path: file });
}

async function installNoClobber(fs, from, to, expected, { keepFileLink = false } = {}) {
  const source = await fs.lstat(from);
  if (expected && !sameRevision(expected, source)) throw changedError(from);
  if (await optionalStat(fs, to)) throw existsError(to);
  if (source.isFile()) {
    // Refuse on filesystems without hard-link capability rather than use a
    // native rename which could silently overwrite a concurrent arrival.
    try { await fs.link(from, to); }
    catch (error) {
      // A timed-out IPC may actually have installed our link. Only accept the
      // result when both names refer to the exact source inode.
      const installed = await optionalStat(fs, to).catch(() => null);
      // A preexisting hardlink is a real conflict, not proof our operation ran.
      if (error.code !== 'FILE_TIMEOUT' || !sameIdentity(source, installed)) throw error;
    }
    const installed = await optionalStat(fs,to);
    const currentSource = await optionalStat(fs,from);
    // link changes ctime/nlink, not size or modification time. Do not unlink
    // a replacement or a changed file; preserve both names on ambiguity.
    if (!sameContentRevision(source,installed) || !sameContentRevision(source,currentSource)) {
      const error=changedError(from);error.retainedTarget=to;throw error;
    }
    if (!keepFileLink) {
      try { await fs.unlink(from); }
      catch (error) {
        if (!(await optionalStat(fs, from).catch(() => source))) {
          const remains=await optionalStat(fs,to).catch(()=>null);
          if (!sameIdentity(source,remains)) {error.retainedTarget=to;throw error;}
          return {cleanupWarning:'源名称清理响应异常，已复核同一文件仍存在于目标'};
        }
        // Do not remove an unrelated destination if a caller raced us.
        const installed = await optionalStat(fs, to).catch(() => null);
        if (sameIdentity(source, installed)) await fs.unlink(to).catch(() => {});
        throw error;
      }
    }
  } else {
    // A directory rename cannot replace a regular file or non-empty directory.
    // POSIX permits replacing an empty directory, hence the check immediately
    // before rename; Windows may reject an intervening empty directory.
    if (!source.isDirectory()) throw Object.assign(new Error('暂不支持该文件类型'), { code: 'UNSUPPORTED_FILE', path: from });
    try { await fs.rename(from, to); }
    catch (error) {
      const installed = await optionalStat(fs, to).catch(() => null);
      if (!sameIdentity(source, installed) || await optionalStat(fs, from).catch(() => source)) throw error;
    }
  }
}

async function removeIfOwned(fs, file, expected) {
  const current = await optionalStat(fs, file);
  if (!current) return;
  if (!sameIdentity(current, expected)) throw changedError(file);
  await fs.rm(file, { recursive: true, force: true });
}

function isRecoveryArtifact(file) {
  return String(file ?? '').split(/[\\/]+/).some(segment => /^\.shinian-(?:overwrite|rename|recovery-copy|sync-archive|verified-copy|verified-move|retire-copy|rule-trash|workflow)-/i.test(segment));
}
const MOVE_RETIREMENT_BLOCKED='当前无法保证独立原件退休期间的目标并发安全，已保留原件。请使用明确的复制规则或人工处理；禁止自动删除原件。';
function independentRetirementBlocked(){return Object.assign(Error(MOVE_RETIREMENT_BLOCKED),{code:'MOVE_RETIREMENT_UNSAFE'});}
module.exports = { independentRetirementBlocked, isRecoveryArtifact, optionalStat, hasExactIdentity,reliableIdentity,sameObjectId,sameIdentity,sameContentRevision,sameRevision, existsError, changedError, installNoClobber, removeIfOwned };
