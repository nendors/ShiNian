const {fs,handleStatExact}=require('./exact-stat');
const {sameRevision,sameIdentity}=require('./safe-install');
const {createHash}=require('node:crypto');
const {intersectsProtected}=require('./sync-protection');
const { constants } = require('node:fs');
const path = require('node:path');
const { parentPort, workerData } = require('node:worker_threads');
const {
  UUID, PHASES, MAX_RECORD_BYTES, MAX_EVENTS_BYTES, absolute, getKind, proofOf,
  compareProof, validFingerprint, validateRecord, journalMatches, timestamp,
} = require('./recovery-format');

const COMPLETE_PHASES = new Set(['completed', 'rolled-back']);

async function statNoLinks(file) {
  if (!absolute(file)) throw new Error('不是已登记的绝对路径');
  const root = path.parse(file).root;
  const components = file.slice(root.length).split(path.sep).filter(Boolean);
  let current = root, stat;
  for (const part of ['', ...components]) {
    if (part) current = path.join(current, part);
    try { stat = await fs.lstat(current); }
    catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return { state: 'missing' };
      return { state: 'unavailable', reason: error.code || error.message };
    }
    if (stat.isSymbolicLink()) return { state: 'blocked', reason: '链接路径，不读取内容' };
    if (current !== file && !stat.isDirectory()) return { state: 'missing' };
  }
  return { state: 'present', stat };
}

async function readSmall(file, bytes) {
  const before = await statNoLinks(file);
  if (before.state !== 'present') return before;
  if (!before.stat.isFile()) return { state: 'blocked', reason: '不是普通文件' };
  if (before.stat.size > bytes) return { state: 'blocked', reason: '文件超过读取上限' };
  let handle;
  try {
    handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const current = await handleStatExact(handle);
    if (!current.isFile() || !sameRevision(current,before.stat)) {
      return { state: 'blocked', reason: '读取期间清单发生变化' };
    }
    const buffer = Buffer.alloc(Math.min(bytes, current.size) + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const read = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!read.bytesRead) break;
      offset += read.bytesRead;
    }
    const after = await handleStatExact(handle);
    if (offset > bytes || offset !== current.size || !sameRevision(after,current)) {
      return { state: 'blocked', reason: '读取期间清单发生变化' };
    }
    return { state: 'present', text: buffer.subarray(0, offset).toString('utf8') };
  } catch (error) { return { state: 'unavailable', reason: error.code || error.message }; }
  finally { await handle?.close().catch(() => {}); }
}

async function readRecord(root, id) {
  if (!UUID.test(id)) throw new Error('无效恢复编号');
  const value = await readSmall(path.join(root, id + '.json'), MAX_RECORD_BYTES);
  if (value.state !== 'present') throw new Error(value.reason || '恢复登记不可读或不存在');
  return validateRecord(JSON.parse(value.text), id);
}

async function readEvents(root, id) {
  const value = await readSmall(path.join(root, id + '.jsonl'), MAX_EVENTS_BYTES);
  if (value.state === 'missing') return { valid: true, events: [], phase: 'registered' };
  if (value.state !== 'present') return { valid: false, events: [], phase: 'unknown', reason: value.reason };
  const events = [];
  let valid = true;
  for (const line of value.text.split('\n').filter(Boolean)) {
    try {
      const parsed = JSON.parse(line);
      if (!timestamp(parsed.at) || !PHASES.has(parsed.phase)
        || (parsed.fingerprint !== undefined && !validFingerprint(parsed.fingerprint))) throw new Error('格式无效');
      events.push({ at: parsed.at, phase: parsed.phase, fingerprint: parsed.fingerprint, note: typeof parsed.note === 'string' ? parsed.note.slice(0, 1000) : undefined });
    } catch { valid = false; }
  }
  return { valid, events, phase: valid ? events.at(-1)?.phase || 'registered' : 'unknown', reason: valid ? undefined : '恢复事件存在不完整或无效记录' };
}

async function inspectJournal(record) {
  const value = await readSmall(record.journal, MAX_RECORD_BYTES);
  if (value.state !== 'present') return { status: value.state, reason: value.reason };
  try {
    return journalMatches(record, JSON.parse(value.text))
      ? { status: 'mapping-matches' }
      : { status: 'mismatch', reason: '本地清单与中央登记不一致；不采用本地路径' };
  } catch { return { status: 'invalid', reason: '本地清单不是有效 JSON' }; }
}
async function observe(file, expected = null) {
  const result = await statNoLinks(file);
  if (result.state !== 'present') return { file, status: result.state, reason: result.reason };
  const proof = proofOf(result.stat);
  return {
    file,
    status: ['file', 'directory'].includes(getKind(result.stat)) ? 'present' : 'blocked',
    kind: proof.kind, size: proof.size, mtimeMs: proof.mtimeMs,
    comparison: expected ? compareProof(expected, proof) : 'unverified',
    contentVerified: false,
  };
}

function advice(status) {
  return {
    'completed-recorded': '登记已记录完成，实际路径之后可能由其他程序改变；本页不执行额外操作。',
    'rolled-back-recorded': '登记已记录回滚；打开原目录检查，切勿再次移动没有核验的文件。',
    'both-preserved': '原目标备份及目标路径同时存在；先核对两份内容，禁止直接覆盖或回收。',
    'backup-preserved': '发现原目标备份；确认目标是否空闲、备份内容是否完整，再由用户手工处理。',
    'staging-preserved': '发现新副本暂存位置；暂存可能不完整，先核对原始文件与内容再决定。',
    'manual-review': '实际路径与事务登记不一致或尚未核验，保留所有现存文件，禁止自动处理。',
    'rename-candidates': '在登记位置发现原身份候选；检查每项位置与内容，不能自动认定重命名已完成。',
    'rename-conflicts': '至少一项缺失、身份不同或有多个候选；保留所有副本，逐项核查。',
    'inspection-partial': '本页仅检查部分登记项；请查看其余页，不能视为完整恢复判断。',
    'export-staging-preserved': '另存操作未确认完成，暂存可能不完整；保留源及暂存，不自动清理或重试。',
    'export-target-present': '另存目标路径存在，但当前只读检查未重新核验内容。保留源和目标，不覆盖。',
  }[status] || '保留全部文件并手工核验。';
}

async function inspectRecord(root, record, { offset = 0, entryLimit = 100 } = {}) {
  const eventLog = await readEvents(root, record.id);
  const journal = await inspectJournal(record);
  const result = {
    id: record.id, operation: record.operation, createdAt: record.createdAt,
    phase: eventLog.phase, eventsValid: eventLog.valid, eventsError: eventLog.reason,
    events: eventLog.events, journal: { path: record.journal, ...journal },
    contentVerified: false, readOnly: true,
  };
  if (record.operation === 'overwrite') {
    const [recoveryRoot, source, target, staged, previous] = await Promise.all([
      observe(record.root), observe(record.source, record.sourceProof), observe(record.target, record.previousProof),
      observe(record.staged), observe(record.previous, record.previousProof),
    ]);
    result.locations = { recoveryRoot, source, target, staged, previous };
    if(record.rollbackNew)result.locations.rollbackNew=await observe(record.rollbackNew);
    if(record.sourceRoot){
      const [sourceRecoveryRoot,quarantined]=await Promise.all([observe(record.sourceRoot),observe(record.quarantined,record.sourceProof)]);
      Object.assign(result.locations,{sourceRecoveryRoot,quarantined});
    }
    result.expectedPreviousFingerprint=eventLog.valid?eventLog.events.find(e=>e.phase==='old-target-staged')?.fingerprint||null:null;
    result.action = record.action;
    result.expectedStagedFingerprint = eventLog.valid ? eventLog.events.find(e => e.phase === 'stage-verified')?.fingerprint || null : null;
    if (previous.status === 'present' && target.status === 'present') result.status = 'both-preserved';
    else if (previous.status === 'present') result.status = 'backup-preserved';
    else if (staged.status === 'present') result.status = 'staging-preserved';
    else if (recoveryRoot.status === 'missing' && eventLog.phase === 'completed') result.status = 'completed-recorded';
    else if (recoveryRoot.status === 'missing' && eventLog.phase === 'rolled-back') result.status = 'rolled-back-recorded';
    else result.status = 'manual-review';
    result.openAvailable = recoveryRoot.status === 'present' && recoveryRoot.kind === 'directory';
    result.openFolder = result.openAvailable ? record.root : null;
  } else if(record.operation==='rule-trash'){
    const [recoveryRoot,source,quarantined]=await Promise.all([observe(record.root),observe(record.source,record.sourceProof),observe(record.quarantined,record.sourceProof)]);
    result.locations={recoveryRoot,source,quarantined};result.directory=record.sourceProof.kind==='directory';
    result.expectedStagedFingerprint=eventLog.valid?eventLog.events.find(e=>e.phase==='stage-verified')?.fingerprint||null:null;
    if(recoveryRoot.status==='missing'&&eventLog.phase==='completed')result.status='completed-recorded';
    else if(quarantined.status==='present')result.status='backup-preserved';
    else result.status='manual-review';
    result.openAvailable=recoveryRoot.status==='present'&&recoveryRoot.kind==='directory';result.openFolder=result.openAvailable?record.root:null;
  } else if(record.operation==='retire-copy'){
    const [recoveryRoot,source,target,quarantined]=await Promise.all([observe(record.root),observe(record.source,record.sourceProof),observe(record.target,record.previousProof),observe(record.quarantined,record.previousProof)]);
    result.locations={recoveryRoot,source,target,quarantined};result.directory=record.sourceProof.kind==='directory';result.recycle=record.recycle===true;
    result.expectedStagedFingerprint=eventLog.valid?eventLog.events.find(e=>e.phase==='stage-verified')?.fingerprint||null:null;
    if(recoveryRoot.status==='missing'&&eventLog.phase==='completed')result.status='completed-recorded';
    else if(quarantined.status==='present')result.status=source.status==='present'?'both-preserved':'backup-preserved';
    else result.status='manual-review';
    result.openAvailable=recoveryRoot.status==='present'&&recoveryRoot.kind==='directory';result.openFolder=result.openAvailable?record.root:null;
  } else if(record.operation==='native-move'){
    const [recoveryRoot,source,target,quarantined]=await Promise.all([observe(record.root),observe(record.source,record.sourceProof),observe(record.target,record.sourceProof),observe(record.quarantined)]);
    result.locations={recoveryRoot,source,target,quarantined};result.directory=false;result.action='move';
    result.expectedStagedFingerprint=eventLog.valid?eventLog.events.find(e=>e.phase==='stage-verified')?.fingerprint||null:null;
    if(recoveryRoot.status==='missing'&&eventLog.phase==='completed')result.status='completed-recorded';
    else if(quarantined.status==='present')result.status=target.status==='present'?'both-preserved':'backup-preserved';
    else result.status='manual-review';
    result.openAvailable=recoveryRoot.status==='present'&&recoveryRoot.kind==='directory';result.openFolder=result.openAvailable?record.root:null;
  } else if (['sync-archive','verified-copy','verified-move'].includes(record.operation)) {
    const [recoveryRoot,source,target,staged]=await Promise.all([observe(record.root),observe(record.source,record.sourceProof),observe(record.target),observe(record.staged)]);
    result.locations={recoveryRoot,source,target,staged};
    if(record.publication==='native-rename-v1')result.nativePublication=true;
    result.directory=record.sourceProof?.kind==='directory';
    if(record.operation==='verified-move'){
      const [sourceRecoveryRoot,quarantined]=await Promise.all([observe(record.sourceRoot),observe(record.quarantined,record.sourceProof)]);
      Object.assign(result.locations,{sourceRecoveryRoot,quarantined});result.action='move';
    }
    if(record.operation==='sync-archive')result.remoteStatus='unverified';
    else result.expectedStagedFingerprint=eventLog.valid?eventLog.events.find(e=>e.phase==='stage-verified')?.fingerprint||null:null;
    if(recoveryRoot.status==='missing'&&eventLog.phase==='completed')result.status='completed-recorded';
    else if(staged.status==='present')result.status='staging-preserved';
    else if((result.directory||result.nativePublication)&&result.locations.quarantined?.status==='present')result.status=target.status==='present'?'both-preserved':'backup-preserved';
    else result.status='manual-review';
    result.openAvailable=recoveryRoot.status==='present'&&recoveryRoot.kind==='directory';
    result.openFolder=result.openAvailable?record.root:null;
    if((!result.openAvailable||(result.directory&&staged.status==='missing'))&&record.operation==='verified-move'&&result.locations.sourceRecoveryRoot?.status==='present'&&result.locations.sourceRecoveryRoot?.kind==='directory'){result.openAvailable=true;result.openFolder=record.sourceRoot;}
  } else if (record.operation === 'recovery-copy') {
    const [recoveryRoot, source, target, staged] = await Promise.all([
      observe(record.root), observe(record.source, record.sourceProof), observe(record.target), observe(record.staged),
    ]);
    result.locations = { recoveryRoot, source, target, staged };
    result.sourceTransactionId = record.sourceTransactionId;
    result.expectedCurrentSha256 = record.expectedCurrentSha256;
    result.historicalStatus = record.historicalStatus;
    if (recoveryRoot.status === 'missing' && eventLog.phase === 'completed') result.status = 'completed-recorded';
    else if (recoveryRoot.status === 'missing' && eventLog.phase === 'rolled-back') result.status = 'rolled-back-recorded';
    else if (target.status === 'present') result.status = 'export-target-present';
    else if (staged.status === 'present') result.status = 'export-staging-preserved';
    else result.status = 'manual-review';
    result.openAvailable = recoveryRoot.status === 'present' && recoveryRoot.kind === 'directory';
    result.openFolder = result.openAvailable ? record.root : null;
  } else {
    const start = Math.max(0, Math.min(record.entries.length, Math.floor(Number(offset) || 0)));
    const end = Math.min(record.entries.length, start + Math.max(1, Math.min(100, Number(entryLimit) || 100)));
    result.totalEntries = record.entries.length;
    result.offset = start;
    result.checkedEntries = end - start;
    result.partialInspection = start !== 0 || end !== record.entries.length;
    result.nextOffset = end < record.entries.length ? end : null;
    result.truncated = end < record.entries.length;
    result.entries = [];
    for (const entry of record.entries.slice(start, end)) {
      const locations = {
        original: await observe(entry.original, entry.originalProof),
        staging: await observe(entry.staging, entry.originalProof),
        destination: await observe(entry.destination, entry.originalProof),
      };
      // An occupied but unrelated name, or a same-inode file with changed
      // metadata, is a conflict, not authorization to remove or replace it.
      const matchingPaths = [...new Set(Object.values(locations).filter(p => p.comparison === 'identity-and-metadata-same').map(p => p.file))];
      const occupiedMismatch = Object.values(locations).some(p => p.status === 'present' && p.comparison !== 'identity-and-metadata-same');
      result.entries.push({ locations, matchingPaths, occupiedMismatch, status: matchingPaths.length === 1 && !occupiedMismatch ? 'candidate' : 'conflict' });
    }
    const parent = await observe(path.dirname(record.journal));
    result.openAvailable = parent.status === 'present' && parent.kind === 'directory';
    result.openFolder = result.openAvailable ? parent.file : null;
    const stagingRemains = result.entries.some(e => e.locations.staging.status === 'present');
    if (journal.status === 'missing' && !stagingRemains && eventLog.phase === 'completed') result.status = 'completed-recorded';
    else if (journal.status === 'missing' && !stagingRemains && eventLog.phase === 'rolled-back') result.status = 'rolled-back-recorded';
    else if (result.partialInspection) result.status = 'inspection-partial';
    else result.status = result.entries.some(e => e.status === 'conflict') ? 'rename-conflicts' : 'rename-candidates';
  }
  // These are eligible *preflight requests*, not proven recoverable files.
  // Actual hashing and target selection occur only after the user selects one.
  result.copyCandidates = [];
  if (journal.status === 'mapping-matches' && eventLog.valid && !COMPLETE_PHASES.has(eventLog.phase)) {
    const add = (key, location, verification) => {
      if (location?.status === 'present' && location.kind === 'file') result.copyCandidates.push({ key, file: location.file, verification });
    };
    if (record.operation === 'overwrite') {
      if (result.locations.previous.comparison === 'identity-and-metadata-same') add('previous', result.locations.previous, result.expectedPreviousFingerprint?'historical-fingerprint-required':'current-bytes-only');
      if (result.expectedStagedFingerprint) {
        add('staged', result.locations.staged, 'historical-fingerprint-required');
        add('target', result.locations.target, 'historical-fingerprint-required');
        if(record.sourceRoot)add('quarantined',result.locations.quarantined,'historical-fingerprint-required');
        if(record.rollbackNew)add('rollbackNew',result.locations.rollbackNew,'historical-fingerprint-required');
      }
    } else if(['retire-copy','rule-trash'].includes(record.operation)&&result.expectedStagedFingerprint){
      add('quarantined',result.locations.quarantined,'historical-fingerprint-required');
    } else if(record.operation==='native-move'&&result.expectedStagedFingerprint){
      for(const role of ['source','target'])if(result.locations[role].comparison==='identity-and-metadata-same')add(role,result.locations[role],'historical-fingerprint-required');
      add('quarantined',result.locations.quarantined,'historical-fingerprint-required');
    } else if (['verified-copy','verified-move'].includes(record.operation) && result.expectedStagedFingerprint) {
      add('staged',result.locations.staged,'historical-fingerprint-required');
      add('target',result.locations.target,'historical-fingerprint-required');
      if(record.operation==='verified-move')add('quarantined',result.locations.quarantined,'historical-fingerprint-required');
    } else if (record.operation === 'batch-rename') {
      for (const [index, entry] of result.entries.entries()) {
        for (const [role, location] of Object.entries(entry.locations)) {
          if (location.comparison === 'identity-and-metadata-same') add(`${result.offset + index}:${role}`, location, 'current-bytes-only');
        }
      }
    }
  }
  result.advice = advice(result.status)+(result.directory&&!COMPLETE_PHASES.has(result.phase)?' 目录事务不提供逐文件自动另存：原件及私有暂存按登记路径保留，请打开目录核对完整树。':'');
  return result;
}

// Dismissing obsolete records is not recovery completion or file deletion.
// The durable central registration and its events remain unchanged. If a
// previously missing file returns or its state is not known, show it again.
function dismissalPaths(record){
 if(record.operation==='batch-rename')return{removed:record.entries.flatMap(e=>[e.original,e.staging,e.destination]),other:[],privatePaths:[record.journal]};
 return {removed:[record.operation==='rule-trash'?record.source:record.target].filter(Boolean),other:[record.source].filter(Boolean),privatePaths:[record.root,record.sourceRoot,record.journal,record.staged,record.quarantined,record.previous,record.rollbackNew].filter(Boolean)};
}
async function dismissalEligibility(record,protectedRoots=[]){
 const {removed,other,privatePaths}=dismissalPaths(record);
 if(!removed.length||!privatePaths.length)return{eligible:false,reason:'登记缺少完整位置，保留'};
 const all=[...new Set([...removed,...other,...privatePaths])];
 if(all.some(p=>intersectsProtected(p,protectedRoots)))return{eligible:false,reason:'同步保护位置，保留登记'};
 for(const root of new Set(all.map(p=>path.parse(p).root))){
  const drive=await statNoLinks(root);if(drive.state!=='present'||!drive.stat.isDirectory())return{eligible:false,reason:'磁盘或分区暂不可访问，保留登记'};
 }
 const required=new Set([...removed,...privatePaths]);
 for(const file of all){const state=await statNoLinks(file);
  if(!['present','missing'].includes(state.state))return{eligible:false,reason:'文件状态未知，保留登记：'+file};
  if(required.has(file)&&state.state!=='missing')return{eligible:false,reason:'仍存在需要核对的文件或暂存文件夹：'+file};
 }
 return{eligible:true};
}
const dismissName=id=>id+'.dismissed.json';
const recordDigest=record=>createHash('sha256').update(JSON.stringify(record)).digest('hex');
async function dismissedMarker(root,record){
 const value=await readSmall(path.join(root,dismissName(record.id)),4096);
 if(value.state!=='present')return false;
 try{const marker=JSON.parse(value.text);return marker.version===1&&marker.id===record.id&&marker.recordDigest===recordDigest(record)&&timestamp(marker.dismissedAt);}catch{return false;}
}
async function dismissAbsent(root,id,protectedRoots=[]){
 const record=await readRecord(root,id),events=await readEvents(root,id);
 if(!events.valid)throw Error('事务事件记录异常，保留登记');
 const eligibility=await dismissalEligibility(record,protectedRoots);
 if(!eligibility.eligible)throw Error(eligibility.reason);
 const registered=await statNoLinks(root);if(registered.state!=='present'||!registered.stat.isDirectory())throw Error('恢复登记目录不可用');
 const again=await dismissalEligibility(record,protectedRoots),current=await statNoLinks(root);
 if(!again.eligible||current.state!=='present'||!sameIdentity(registered.stat,current.stat))throw Error(again.reason||'恢复登记目录已变化');
 if(await dismissedMarker(root,record))return {dismissed:true,id,historyPreserved:true};
 const marker=path.join(root,dismissName(id));
 const handle=await fs.open(marker,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|(constants.O_NOFOLLOW||0),0o600);
 try{await handle.writeFile(JSON.stringify({version:1,id,recordDigest:recordDigest(record),dismissedAt:new Date().toISOString()}));await handle.sync();}finally{await handle.close();}
 return {dismissed:true,id,historyPreserved:true};
}
async function listRecords(root, { limit = 25, includeCompleted = false, includeDismissed=false, protectedRoots=[], cursor = null } = {}) {
  if (cursor !== null && !UUID.test(cursor)) throw new Error('无效恢复列表游标');
  const directory = await statNoLinks(root);
  const empty = { transactions: [], invalid: [], scanned: 0, truncated: false, totalRegistrations: 0,
    nextCursor: null, order: 'transaction-id-desc', readOnly: true };
  if (directory.state === 'missing') return empty;
  if (directory.state !== 'present' || !directory.stat.isDirectory()) throw new Error('恢复登记目录不可用或不安全');
  // A stable, opaque UUID cursor is deliberately independent of filesystem
  // timestamps and document contents. Do not concurrently stat thousands of
  // files just to sort them. A refresh begins at the first page; new records
  // added before the cursor are picked up by that refresh.
  const names=await fs.readdir(root),markers=new Set(names.filter(n=>n.endsWith('.dismissed.json')));
  const ids = names.filter(name => name.endsWith('.json') && UUID.test(name.slice(0, -5)))
    .map(name => name.slice(0, -5)).sort().reverse();
  let index = cursor === null ? 0 : ids.findIndex(id => id < cursor);
  if (index < 0) index = ids.length;
  const transactions = [], invalid = [];
  // Filtering completed records is itself bounded, even if a long history
  // contains no active recovery. An empty page may still have a nextCursor.
  const budget = Math.max(limit, Math.min(200, limit * 8));
  let scanned = 0, last = null;
  while (index < ids.length && scanned < budget && transactions.length + invalid.length < limit) {
    const id = ids[index++];
    last = id; scanned++;
    try {
      const record = await readRecord(root, id);
      const events = await readEvents(root, id);
      const dismissed=events.valid&&markers.has(dismissName(id))&&await dismissedMarker(root,record)&&(await dismissalEligibility(record,protectedRoots)).eligible;
      if(dismissed&&!includeDismissed)continue;
      if (!dismissed&&!includeCompleted && COMPLETE_PHASES.has(events.phase)) {
        const artifact = await statNoLinks(record.operation !== 'batch-rename' ? record.root : record.journal);
        if (artifact.state === 'missing' && (!record.sourceRoot||(await statNoLinks(record.sourceRoot)).state==='missing')) continue;
      }
      const transaction = await inspectRecord(root, record, { entryLimit: 10 });
      if(dismissed)transaction.dismissed=true;
      else if(events.valid){
        // Read-only hints only. Full disk and all path checks repeat at click.
        const locations=transaction.locations||{},target=record.operation==='rule-trash'?locations.source:locations.target;
        transaction.dismissAvailable=record.operation==='batch-rename'?false:target?.status==='missing'&&transaction.journal?.status==='missing'&&['recoveryRoot','sourceRecoveryRoot','staged','quarantined','previous','rollbackNew'].every(k=>!locations[k]||locations[k].status==='missing')&&(!locations.source||['present','missing'].includes(locations.source.status));
      }
      transactions.push(transaction);
    } catch (error) { invalid.push({ id, reason: error.message, status: 'invalid-registration' }); }
  }
  const truncated = index < ids.length;
  return { transactions, invalid, scanned, truncated, totalRegistrations: ids.length,
    nextCursor: truncated ? last : null, order: 'transaction-id-desc', readOnly: true };
}
async function executeRequest(root, request) {
  if (!absolute(root)) throw new Error('恢复登记目录无效');
  if (request?.type === 'list') return listRecords(root, request);
  if (request?.type === 'inspect') return inspectRecord(root, await readRecord(root, request.id), request);
  if (request?.type === 'folder') {
    const record = await readRecord(root, request.id);
    let folder = record.operation !== 'batch-rename' ? record.root : path.dirname(record.journal);
    let checked = await statNoLinks(folder);
    if(record.operation==='verified-move'&&(checked.state!=='present'||!checked.stat.isDirectory())){folder=record.sourceRoot;checked=await statNoLinks(folder);}
    if (checked.state !== 'present' || !checked.stat.isDirectory()) throw new Error('已登记恢复文件夹不再存在或不安全');
    return folder;
  }
  if (request?.type === 'dismiss-absent') return dismissAbsent(root,request.id,request.protectedRoots);
  if (request?.type === 'cleanup-preview') return require('./recovery-empty-cleanup').previewEmptyArtifacts(root,request.id,request.protectedRoots);
  if (request?.type === 'cleanup-empty') return require('./recovery-empty-cleanup').cleanEmptyArtifacts(root,request.id,request.protectedRoots);
  if (request?.type === 'copy-prepare') return require('./recovery-copy-actions').prepareCopy(root, request, reportProgress);
  if (request?.type === 'copy-confirm') return require('./recovery-copy-actions').confirmCopy(root, request.plan, reportProgress);
  throw new Error('不支持恢复操作');
}
function reportProgress(phase) { parentPort?.postMessage({ progress: phase }); }
module.exports = { dismissAbsent,dismissalEligibility,executeRequest, statNoLinks, readRecord, readEvents, inspectRecord, inspectJournal, listRecords };
if (require.main === module && parentPort && workerData) {
  executeRequest(workerData.root, workerData.request)
    .then(result => parentPort.postMessage({ result }))
    .catch(error => parentPort.postMessage({ error: error.message }));
}
