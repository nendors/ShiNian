const path = require('node:path');
const { samePath, pathKey } = require('../shared/path-key');
const {hasExactIdentity,reliableIdentity,sameObjectId,sameContentRevision}=require('./safe-install');
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const PHASES = new Set([
  'registered', 'stage-verified', 'old-target-staged', 'target-installed', 'source-cleanup-started',
  'source-cleanup-finished', 'staging-started', 'staging-finished', 'installation-started', 'installation-finished',
  'history-saved', 'rolled-back', 'recovery-required', 'cleanup-pending', 'completed',
]);
const MAX_RECORD_BYTES = 2 * 1024 * 1024;
const MAX_EVENTS_BYTES = 256 * 1024;

function ensure(condition, reason) { if (!condition) throw new Error(reason); }
function absolute(file) {
  return typeof file === 'string' && file.length <= 32768 && path.isAbsolute(file)
    && !/[\x00-\x1f]/.test(file) && path.resolve(file) === file;
}
function same(a, b) { return absolute(a) && absolute(b) && samePath(a, b); }
function contains(a, b) {
  const r = path.relative(a, b);
  return !!r && r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r);
}
function timestamp(value) { return typeof value === 'string' && Number.isFinite(Date.parse(value)); }
function getKind(stat) {
  return stat?.isSymbolicLink?.() || stat?.type === 'link' ? 'link'
    : stat?.isDirectory?.() || stat?.type === 'directory' ? 'directory'
      : stat?.isFile?.() || stat?.type === 'file' ? 'file' : 'other';
}
function proofOf(stat) {
  return {
    kind: getKind(stat),
    dev: Number.isFinite(stat.dev) ? stat.dev : null,
    ino: Number.isFinite(stat.ino) ? stat.ino : null,
    size: Number.isFinite(stat.size) ? stat.size : null,
    mtimeMs: Number.isFinite(stat.mtimeMs) ? stat.mtimeMs : null,
    ctimeMs: Number.isFinite(stat.ctimeMs) ? stat.ctimeMs : null,
    ...(hasExactIdentity(stat)?{devExact:stat.devExact,inoExact:stat.inoExact,...Object.fromEntries(['sizeExact','mtimeNsExact','ctimeNsExact'].filter(k=>typeof stat[k]==='string').map(k=>[k,stat[k]]))}:{}),
  };
}
function validProof(value) {
  return value && ['file', 'directory'].includes(value.kind)
    && ['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs'].every(k => value[k] === null || Number.isFinite(value[k]))
    && (value.devExact===undefined&&value.inoExact===undefined||hasExactIdentity(value)&&Number(value.devExact)===value.dev&&Number(value.inoExact)===value.ino)
    && ['sizeExact','mtimeNsExact','ctimeNsExact'].every(k=>value[k]===undefined||typeof value[k]==='string'&&/^-?\d{1,32}$/.test(value[k]));
}
function validFingerprint(value) { return typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value); }
function compareProof(expected, observed) {
  if (!validProof(expected) || !validProof(observed)) return 'unverified';
  if (!reliableIdentity(expected)||!reliableIdentity(observed)||(!hasExactIdentity(expected)||!hasExactIdentity(observed))&&(!Number.isSafeInteger(expected.ino)||!Number.isSafeInteger(observed.ino)||!Number.isSafeInteger(expected.dev)||!Number.isSafeInteger(observed.dev)))return 'unverified';
  if (expected.kind !== observed.kind || !sameObjectId(expected,observed)) return 'identity-different';
  // ctime may change when a file is linked or renamed. Size/mtime provide
  // metadata evidence, never a content checksum or proof of unchanged children.
  if (!sameContentRevision(expected,observed)) return 'identity-same-metadata-changed';
  return 'identity-and-metadata-same';
}
function validateRecord(record, expectedId) {
  ensure(record && record.version === 1 && UUID.test(record.id) && (!expectedId || record.id === expectedId), '登记编号或版本无效');
  ensure(timestamp(record.createdAt) && absolute(record.journal), '登记时间或清单路径无效');
  if (record.operation === 'overwrite') {
    const { root, source, target, staged, previous, action } = record;
    ensure([root, source, target, staged, previous].every(absolute), '覆盖登记路径无效');
    ensure(path.basename(root) === '.shinian-overwrite-' + record.id && same(path.dirname(root), path.dirname(target)), '覆盖恢复目录与目标不一致');
    ensure(same(record.journal, path.join(root, 'RECOVERY.json')) && same(staged, path.join(root, 'incoming'))
      && same(previous, path.join(root, 'previous', path.basename(target))), '覆盖暂存映射无效');
    ensure(!same(source, target) && !contains(source, target) && !contains(target, source) && !same(source, root) && !contains(root, source), '源目标互相包含');
    ensure(['copy', 'move'].includes(action), '覆盖操作无效');
    ensure(validProof(record.sourceProof) && validProof(record.previousProof), '覆盖身份凭据无效');
    if(record.rollbackNew!==undefined)ensure(same(record.rollbackNew,path.join(root,'rollback-new')),'覆盖回滚新件路径无效');
    if(record.sourceRoot!==undefined||record.quarantined!==undefined){
      ensure(action==='move'&&absolute(record.sourceRoot)&&absolute(record.quarantined),'覆盖来源隔离登记无效');
      ensure(path.basename(record.sourceRoot)==='.shinian-overwrite-source-'+record.id&&same(path.dirname(record.sourceRoot),path.dirname(source))&&same(record.quarantined,path.join(record.sourceRoot,'original'))&&!contains(record.sourceRoot,target),'覆盖来源隔离路径不一致');
    }
  } else if(record.operation==='rule-trash'){
    const {root,source,quarantined}=record;
    ensure([root,source,quarantined].every(absolute),'规则回收登记路径无效');
    ensure(path.basename(root)==='.shinian-rule-trash-'+record.id&&same(path.dirname(root),path.dirname(source)),'规则回收隔离必须在来源同级');
    ensure(same(record.journal,path.join(root,'RECOVERY.json'))&&same(quarantined,path.join(root,'retired',path.basename(source)))&&validProof(record.sourceProof),'规则回收原件或身份凭据无效');
  } else if (record.operation === 'retire-copy') {
    const {root,source,target,quarantined}=record;
    ensure([root,source,target,quarantined].every(absolute),'副本撤销登记路径无效');
    ensure(path.basename(root)==='.shinian-retire-copy-'+record.id&&same(path.dirname(root),path.dirname(target)),'副本隔离必须与待撤销件同级');
    ensure(same(record.journal,path.join(root,'RECOVERY.json'))&&same(quarantined,record.recycle?path.join(root,'retired',path.basename(target)):path.join(root,'original')),'副本隔离映射无效');
    if(record.recycle)ensure(record.recycle===true&&validFingerprint(record.witnessFingerprint)&&record.previousProof?.kind==='file','回收见证凭据无效');
    ensure(!same(source,target)&&!contains(source,target)&&!contains(target,source)&&!contains(root,source),'见证副本和待撤销件重叠');
    ensure(validProof(record.sourceProof)&&validProof(record.previousProof)&&record.sourceProof.kind===record.previousProof.kind,'副本撤销身份无效');
  } else if (record.operation === 'native-move') {
    const {root,source,target,quarantined}=record;
    ensure([root,source,target,quarantined].every(absolute),'原生移动恢复登记路径无效');
    ensure(path.basename(root)==='.shinian-verified-move-native-'+record.id&&same(path.dirname(root),path.dirname(source)),'原生移动隔离位置无效');
    ensure(same(record.journal,path.join(root,'RECOVERY.json'))&&same(quarantined,path.join(root,'original')),'原生移动暂存映射无效');
    ensure(!same(source,target)&&!contains(source,target)&&!contains(target,source)&&!same(root,target)&&!contains(root,target)&&!same(source,root)&&!contains(root,source),'原生移动路径互相覆盖');
    ensure(validProof(record.sourceProof)&&record.sourceProof.kind==='file'&&hasExactIdentity(record.sourceProof),'原生移动来源身份无效');
  } else if (record.operation === 'verified-move') {
    const {root,source,target,staged,sourceRoot,quarantined}=record;
    ensure([root,source,target,staged,sourceRoot,quarantined].every(absolute),'普通移动恢复登记路径无效');
    ensure(path.basename(root)==='.shinian-verified-move-'+record.id&&same(path.dirname(root),path.dirname(target)),'移动暂存必须与目标同级');
    ensure(path.basename(sourceRoot)==='.shinian-verified-move-source-'+record.id&&same(path.dirname(sourceRoot),path.dirname(source)),'来源隔离必须与原件同级');
    ensure(!same(source,target)&&!contains(source,target)&&!contains(target,source)&&!contains(root,source)&&!contains(sourceRoot,target)&&!same(root,sourceRoot),'移动源目标路径重叠');
    ensure(same(record.journal,path.join(root,'RECOVERY.json'))&&same(staged,path.join(root,'incoming'))&&same(quarantined,path.join(sourceRoot,'original')),'移动暂存映射无效');
    ensure(validProof(record.sourceProof),'移动来源身份无效');
    if(record.publication!==undefined)ensure(record.publication==='native-rename-v1'&&record.sourceProof.kind==='file'&&hasExactIdentity(record.sourceProof),'原生跨卷发布协议无效');
  } else if (record.operation === 'verified-copy') {
    const {root,source,target,staged}=record;
    ensure([root,source,target,staged].every(absolute),'普通复制恢复登记路径无效');
    ensure(path.basename(root)==='.shinian-verified-copy-'+record.id&&same(path.dirname(root),path.dirname(target)),'普通复制暂存必须与目标同级');
    ensure(!same(source,target)&&!contains(source,target)&&!contains(target,source)&&!contains(root,source)&&!same(source,root),'普通复制源目标路径重叠');
    ensure(same(record.journal,path.join(root,'RECOVERY.json'))&&same(staged,path.join(root,'incoming')),'普通复制暂存映射无效');
    ensure(validProof(record.sourceProof),'普通复制来源身份无效');
  } else if (record.operation === 'sync-archive') {
    const {root,source,target,staged,protectedRoot}=record;
    ensure([root,source,target,staged,protectedRoot].every(absolute),'同步暂存登记路径无效');
    ensure(path.basename(root)==='.shinian-sync-archive-'+record.id&&same(path.dirname(root),path.dirname(protectedRoot)),'同步暂存必须位于受保护目录之外的同级位置');
    ensure(contains(protectedRoot,target)&&!contains(protectedRoot,source)&&!same(source,protectedRoot)&&!contains(root,source),'同步归档路径重叠');
    ensure(same(record.journal,path.join(root,'RECOVERY.json'))&&same(staged,path.join(root,'incoming')),'同步暂存映射无效');
    ensure(validProof(record.sourceProof)&&record.sourceProof.kind==='file','同步来源身份无效');
  } else if (record.operation === 'recovery-copy') {
    const { root, source, target, staged, sourceTransactionId } = record;
    ensure(UUID.test(sourceTransactionId) && [root, source, target, staged].every(absolute), '另存恢复路径或来源登记无效');
    ensure(path.basename(root) === '.shinian-recovery-copy-' + record.id && same(path.dirname(root), path.dirname(target)), '另存恢复目录与目标不一致');
    ensure(same(record.journal, path.join(root, 'RECOVERY.json')) && same(staged, path.join(root, 'incoming')), '另存暂存映射无效');
    ensure(!same(source, target) && !same(source, staged) && !contains(root, source), '另存源与目标互相覆盖');
    ensure(validProof(record.sourceProof) && record.sourceProof.kind === 'file' && validFingerprint(record.expectedCurrentSha256), '另存身份或摘要无效');
    ensure(['historical-content-matches', 'current-bytes-only'].includes(record.historicalStatus), '另存凭据状态无效');
  } else if (record.operation === 'batch-rename') {
    ensure(Array.isArray(record.entries) && record.entries.length > 0 && record.entries.length <= 2000, '重命名登记项数无效');
    ensure(path.basename(record.journal) === '.shinian-rename-recovery-' + record.id + '.json'
      && same(path.dirname(record.journal), path.dirname(record.entries[0].original)), '重命名清单位置无效');
    const original = new Set(), stages = new Set(), targets = new Set();
    for (const entry of record.entries) {
      ensure([entry.original, entry.staging, entry.destination].every(absolute) && validProof(entry.originalProof), '重命名映射或身份凭据无效');
      ensure(same(path.dirname(entry.original), path.dirname(entry.staging)) && same(path.dirname(entry.original), path.dirname(entry.destination)),
        '重命名路径跨越同一目录');
      const stagingName = path.basename(entry.staging);
      ensure(stagingName.startsWith('.shinian-rename-') && UUID.test(stagingName.slice('.shinian-rename-'.length)), '重命名暂存路径无效');
      ensure(!same(entry.original, entry.staging) && !same(entry.staging, entry.destination), '重命名路径互相覆盖');
      ensure(!original.has(pathKey(entry.original)) && !stages.has(pathKey(entry.staging)) && !targets.has(pathKey(entry.destination)), '重复登记路径');
      original.add(pathKey(entry.original)); stages.add(pathKey(entry.staging)); targets.add(pathKey(entry.destination));
    }
    for (const stage of stages) ensure(!original.has(stage) && !targets.has(stage), '暂存路径与源或目标重复');
    for (const entry of record.entries) {
      let parent = path.dirname(entry.original);
      while (!same(parent, path.dirname(parent))) {
        ensure(!original.has(pathKey(parent)), '重命名包含另一登记项');
        parent = path.dirname(parent);
      }
    }
  } else throw new Error('未知恢复登记类型');
  return record;
}
function journalMatches(record, manifest) {
  if (!manifest || manifest.version !== 2 || manifest.transactionId !== record.id || manifest.operation !== record.operation) return false;
  if (record.operation === 'overwrite') {
    return ['source', 'target', 'staged', 'previous',...(record.rollbackNew?['rollbackNew']:[]),...(record.sourceRoot?['sourceRoot','quarantined']:[])].every(key => same(record[key], manifest[key]));
  }
  if (record.operation === 'rule-trash') return ['source','quarantined'].every(key=>same(record[key],manifest[key]));
  if (record.operation === 'retire-copy') return ['source','target','quarantined'].every(key=>same(record[key],manifest[key]))&&Boolean(record.recycle)===Boolean(manifest.recycle)&&(!record.recycle||record.witnessFingerprint===manifest.witnessFingerprint);
  if (record.operation === 'native-move') return ['source','target','quarantined'].every(key=>same(record[key],manifest[key]));
  if (record.operation === 'verified-move') return ['source','target','staged','sourceRoot','quarantined'].every(key=>same(record[key],manifest[key]))&&record.publication===manifest.publication;
  if (record.operation === 'verified-copy') return ['source','target','staged'].every(key=>same(record[key],manifest[key]));
  if (record.operation === 'sync-archive') return ['source','target','staged','protectedRoot'].every(key=>same(record[key],manifest[key]));
  if (record.operation === 'recovery-copy') return manifest.sourceTransactionId === record.sourceTransactionId
    && ['source','target','staged'].every(key => same(record[key], manifest[key]));
  return Array.isArray(manifest.entries) && manifest.entries.length === record.entries.length
    && record.entries.every((entry, i) => ['original', 'staging', 'destination'].every(key => same(entry[key], manifest.entries[i]?.[key])));
}
module.exports = { UUID, PHASES, MAX_RECORD_BYTES, MAX_EVENTS_BYTES, absolute, same, getKind, proofOf, validProof, compareProof, validFingerprint, validateRecord, journalMatches, timestamp };
