const {fs,handleStatExact}=require('./exact-stat');
const {sameRevision,sameIdentity}=require('./safe-install');
const {createHash}=require('node:crypto');
const {intersectsProtected}=require('./sync-protection');
const { constants } = require('node:fs');
const path = require('node:path');
const { parentPort, workerData } = require('node:worker_threads');
const {
  UUID, PHASES, MAX_RECORD_BYTES, MAX_EVENTS_BYTES, absolute, getKind, proofOf,
  compareProof, validFingerprint, validProof, validateRecord, journalMatches, timestamp,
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
        || (parsed.fingerprint !== undefined && !validFingerprint(parsed.fingerprint))
        || (parsed.copyObjectProof!==undefined&&(!['stage-verified','target-installed'].includes(parsed.phase)||!validFingerprint(parsed.fingerprint)||!require('./recovery-format').validCopyObjectProof(parsed.copyObjectProof)))
        || (['custody-verified','custody-retained'].includes(parsed.phase)&&(!validFingerprint(parsed.fingerprint)||!validProof(parsed.custodyProof)||parsed.custodyProof.kind!=='file'||!require('./safe-install').hasExactIdentity(parsed.custodyProof)))) throw new Error('格式无效');
      events.push({ at: parsed.at, phase: parsed.phase, fingerprint: parsed.fingerprint, ...(parsed.custodyProof?{custodyProof:parsed.custodyProof}:{}),...(parsed.copyObjectProof?{copyObjectProof:parsed.copyObjectProof}:{}), note: typeof parsed.note === 'string' ? parsed.note.slice(0, 1000) : undefined });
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
    comparison: expected ? expected.birthtimeNsExact&&expected.birthtimeNsExact!==result.stat.birthtimeNsExact?'identity-different':compareProof(expected, proof) : 'unverified',
    contentVerified: false,
  };
}

function advice(status) {
  return {
    'completed-recorded': '登记已记录完成，实际路径之后可能由其他程序改变；本页不执行额外操作。',
    'rolled-back-recorded': '登记已记录回滚；打开原目录检查，切勿再次移动没有核验的文件。',
    'both-preserved': '原目标备份及目标路径同时存在；先核对两份内容，禁止直接覆盖或回收。',
    'custody-retained': '移动已核验；独立保管与来源隔离件均继续保留，可核验另存，容量达到上限时停止新移动。',
    'custody-handed-off':'独立保管移交及额度解除已登记，仍保留文件和回执；本页只核验元数据，未重新验证内容。',
    'retained-tree-handed-off':'来源原件及原事务暂存目录已移交至明确保留位置，回执仍保留；未删除文件或释放磁盘容量。',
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

async function inspectRecord(root, record, { offset = 0, entryLimit = 100, relocationDetails=true, protectedRoots=[], relocationHint=null,retainedHint=null } = {}) {
  const eventLog = await readEvents(root, record.id);
  const journal = await inspectJournal(record);
  const result = {
    id: record.id, operation: record.operation, createdAt: record.createdAt,
    phase: eventLog.phase, eventsValid: eventLog.valid, eventsError: eventLog.reason,
    events: eventLog.events, journal: { path: record.journal, ...journal },
    contentVerified: false, readOnly: true,
  };
  if(record.custodyVersion===2){
    const intent=await readSmall(path.join(root,record.id+'.handoff-intent.json'),64*1024),receipt=await readSmall(path.join(root,record.id+'.handoff-receipt.json'),64*1024);
    if(intent.state!=='missing'||receipt.state!=='missing'){result.handoff={intentStatus:intent.state,receiptStatus:receipt.state,capacityStatus:'unconfirmed'};
      try{if(receipt.state==='present'){const r=JSON.parse(receipt.text);if(r.id===record.id&&absolute(r.target)&&r.source===record.custody){result.handoff.destination=r.target;result.handoff.capacityStatus=require('./move-custody-capacity').handoffStatus(root,record.id,createHash('sha256').update(receipt.text).digest('hex'));}}else if(intent.state==='present'){const r=JSON.parse(intent.text);if(r.id===record.id&&absolute(r.target)&&r.source===record.custody)result.handoff.destination=r.target;}}catch{}
    }
  }
  if([1,3,4].includes(record.custodyVersion)){
    const parts=[];
    for(const role of ['custody','quarantined']){
      const intent=await readSmall(path.join(root,record.id+'.handoff-'+role+'-intent.json'),64*1024),receipt=await readSmall(path.join(root,record.id+'.handoff-'+role+'-receipt.json'),64*1024);
      if(intent.state==='missing'&&receipt.state==='missing')continue;
      const part={role,intentStatus:intent.state,receiptStatus:receipt.state,status:'unknown'};
      try{const i=JSON.parse(intent.text);if(i.id===record.id&&i.role===role&&i.source===record[role]&&absolute(i.target)){part.destination=i.target;part.historicalStatus=i.historicalStatus;const row=require('./move-custody-capacity').partLedger(root,record.id,role,null,null,record.custodyVersion===4?4:undefined);if(row?.intent_digest===createHash('sha256').update(intent.text).digest('hex'))part.status=receipt.state==='present'&&row.receipt_digest===createHash('sha256').update(receipt.text).digest('hex')?'acknowledged':'pending';}}catch{}
      parts.push(part);
    }
    if(parts.length){result.multipartHandoff={parts,capacityStatus:'retained'};const total=await readSmall(path.join(root,record.id+'.handoff-total-receipt.json'),64*1024);if(total.state!=='missing'){result.multipartHandoff.totalReceiptStatus=total.state;result.multipartHandoff.capacityStatus=total.state==='present'?require('./move-custody-capacity').handoffStatus(root,record.id,createHash('sha256').update(total.text).digest('hex')):'unknown';}}
  }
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
    if(record.custodyVersion===4){const event=eventLog.valid?eventLog.events.find(e=>e.phase==='custody-verified'):null;result.locations.custody=await observe(record.custody,event?.custodyProof||null);result.custody={reservedBytes:record.custodyBytes,verified:!!event,fingerprint:event?.fingerprint||null};}
    result.expectedStagedFingerprint=eventLog.valid?eventLog.events.find(e=>e.phase==='stage-verified')?.fingerprint||null:null;
    if(recoveryRoot.status==='missing'&&eventLog.phase==='completed')result.status='completed-recorded';
    else if(quarantined.status==='present')result.status=source.status==='present'?'both-preserved':'backup-preserved';
    else result.status='manual-review';
    result.openAvailable=recoveryRoot.status==='present'&&recoveryRoot.kind==='directory';result.openFolder=result.openAvailable?record.root:null;
  } else if(record.operation==='native-move'){
    const custodyEvent=record.custodyVersion===2&&eventLog.valid?eventLog.events.find(e=>e.phase==='custody-verified'):null;
    const [recoveryRoot,source,target,quarantined]=await Promise.all([observe(record.root),observe(record.source,record.sourceProof),observe(record.target,record.sourceProof),observe(record.quarantined,custodyEvent?.custodyProof||null)]);
    result.locations={recoveryRoot,source,target,quarantined};result.directory=false;result.action='move';
    result.expectedStagedFingerprint=eventLog.valid?eventLog.events.find(e=>e.phase==='stage-verified')?.fingerprint||custodyEvent?.fingerprint||null:null;
    if(recoveryRoot.status==='missing'&&eventLog.phase==='completed')result.status='completed-recorded';
    else if(record.custodyVersion===2&&eventLog.phase==='custody-retained'&&quarantined.comparison==='identity-and-metadata-same')result.status='custody-retained';
    else if(quarantined.status==='present')result.status=target.status==='present'?'both-preserved':'backup-preserved';
    else result.status='manual-review';
    result.openAvailable=recoveryRoot.status==='present'&&recoveryRoot.kind==='directory';result.openFolder=result.openAvailable?record.root:null;
  } else if (['sync-archive','verified-copy','verified-move'].includes(record.operation)) {
    const copyEvidence=record.copyPublication?require('./recovery-format').nativeCopyEventProof(eventLog):null,copyStage=copyEvidence?.stage.copyObjectProof,copyTarget=copyStage&&(copyEvidence.target?.copyObjectProof||copyStage);
    const [recoveryRoot,source,target,staged]=await Promise.all([observe(record.root),observe(record.source,record.sourceProof),observe(record.target,copyTarget||null),observe(record.staged,copyStage||null)]);
    result.locations={recoveryRoot,source,target,staged};if(record.copyPublication)result.nativeCopyPublication=true;
    if(record.publication==='native-rename-v1')result.nativePublication=true;
    result.directory=record.sourceProof?.kind==='directory';
    if(record.operation==='verified-move'){
      const [sourceRecoveryRoot,quarantined]=await Promise.all([observe(record.sourceRoot),observe(record.quarantined,record.sourceProof)]);
      Object.assign(result.locations,{sourceRecoveryRoot,quarantined});result.action='move';
      if(record.custodyVersion===1||record.custodyVersion===3){
        const event=eventLog.valid?eventLog.events.find(e=>e.phase==='custody-verified'):null;
        result.locations.custody=await observe(record.custody,event?.custodyProof||null);result.custody={reservedBytes:record.custodyBytes,verified:!!event,fingerprint:event?.fingerprint||null};
      }
    }
    if(record.operation==='sync-archive')result.remoteStatus='unverified';
    else result.expectedStagedFingerprint=eventLog.valid?eventLog.events.find(e=>e.phase==='stage-verified')?.fingerprint||null:null;
    if(recoveryRoot.status==='missing'&&eventLog.phase==='completed')result.status='completed-recorded';
    else if(staged.status==='present')result.status='staging-preserved';
    else if((record.custodyVersion===1||record.custodyVersion===3)&&eventLog.phase==='custody-retained'&&result.locations.custody?.comparison==='identity-and-metadata-same')result.status='custody-retained';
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
    if(record.relocationIntentDigest)result.independentExport=relocationDetails?await require('./recovery-copy-actions').observeRelocatedExport(root,record,eventLog,journal,protectedRoots):{state:'requires-inspection',readOnly:true};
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
    } else if(['retire-copy','rule-trash'].includes(record.operation)){
      if(result.expectedStagedFingerprint)add('quarantined',result.locations.quarantined,'historical-fingerprint-required');
      if(record.custodyVersion===4&&result.custody?.verified&&result.locations.custody?.comparison==='identity-and-metadata-same')add('custody',result.locations.custody,'historical-fingerprint-required');
    } else if(record.operation==='native-move'&&result.expectedStagedFingerprint){
      for(const role of ['source','target'])if(result.locations[role].comparison==='identity-and-metadata-same')add(role,result.locations[role],'historical-fingerprint-required');
      if(record.custodyVersion!==2||result.locations.quarantined.comparison==='identity-and-metadata-same')add('quarantined',result.locations.quarantined,'historical-fingerprint-required');
    } else if (['verified-copy','verified-move'].includes(record.operation) && (result.expectedStagedFingerprint||result.custody?.verified)) {
      if(result.expectedStagedFingerprint){
        for(const role of ['staged','target'])if(!record.copyPublication||result.locations[role].comparison==='identity-and-metadata-same')add(role,result.locations[role],'historical-fingerprint-required');
        if(record.operation==='verified-move')add('quarantined',result.locations.quarantined,'historical-fingerprint-required');
      }
      if((record.custodyVersion===1||record.custodyVersion===3)&&result.custody?.verified&&result.locations.custody?.comparison==='identity-and-metadata-same')add('custody',result.locations.custody,'historical-fingerprint-required');
    } else if (record.operation === 'batch-rename') {
      for (const [index, entry] of result.entries.entries()) {
        for (const [role, location] of Object.entries(entry.locations)) {
          if (location.comparison === 'identity-and-metadata-same') add(`${result.offset + index}:${role}`, location, 'current-bytes-only');
        }
      }
    }
  }
  const relocation=require('./workflow-stage-relocation');
  if(relocationHint===true||relocationHint===null&&await relocation.hasStageRelocation(root,record.id)){
    result.stageRelocation=relocationDetails?await relocation.inspectStageRelocation(root,record.id,protectedRoots):{state:'requires-inspection',readOnly:true,capacityReleased:false,completeCleanup:false};
    const loc=result.stageRelocation;
    result.openAvailable=['relocated','moved-awaiting-receipt','source-retained'].includes(loc.state);
    result.openFolder=result.openAvailable?(loc.state==='source-retained'?loc.source:loc.target):null;
    result.copyCandidates=loc.state==='relocated'&&loc.payloadKind==='file'?[{key:'relocated-payload',file:loc.payload,verification:'historical-fingerprint-required',independentExport:true}]:[];result.dismissAvailable=false;
  }else if(relocationDetails&&process.platform==='linux'&&record.operation==='verified-move'&&record.sourceRoot&&record.quarantined&&path.dirname(record.sourceRoot)===path.dirname(record.source)&&/^\.shinian-workflow-[a-f0-9-]{36}-\d+$/.test(path.basename(path.dirname(record.source)))&&eventLog.valid&&!COMPLETE_PHASES.has(eventLog.phase)&&journal.status==='mapping-matches'&&result.locations?.quarantined?.status==='present'){
    result.stageRelocationAvailable=true;
  }
  if(!result.stageRelocation&&(result.handoff?.capacityStatus==='released'||result.multipartHandoff?.capacityStatus==='released'))result.status='custody-handed-off';
  const retainedTree=require('./retained-tree-handoff');
  if(!result.stageRelocation&&(retainedHint===true||retainedHint===null&&await retainedTree.hasEvidence(root,record.id))){
    result.retainedTreeHandoff=relocationDetails?await retainedTree.inspect(root,record.id,protectedRoots):{state:'requires-inspection',readOnly:true};
    const state=result.retainedTreeHandoff;
    result.dismissAvailable=false;
    if(relocationDetails){
      if(await retainedTree.hasRelocation(root,record.id))result.copyCandidates=[];
      const parts=state.parts||[],source=parts.find(p=>p.role==='source-root'),target=parts.find(p=>p.role==='target-root'),next=source?.state==='relocated'?target:source;
      if(next?.state==='available'||next?.state==='moved-awaiting-receipt')result.retainedTreeActions=[{kind:next.state==='available'?'retained-root':'retained-root-resume',role:next.role}];
      const open=parts.find(p=>p.role==='target-root'&&['relocated','moved-awaiting-receipt'].includes(p.state))||parts.find(p=>p.role==='source-root'&&['relocated','moved-awaiting-receipt'].includes(p.state));
      if(open){result.openAvailable=true;result.openFolder=open.target;}
      if(target&&['relocated','moved-awaiting-receipt'].includes(target.state))result.journal={path:path.join(target.target,'RECOVERY.json'),status:'mapping-matches',relocated:true};
      if(state.state==='relocated')result.status='retained-tree-handed-off';
    }
  }

  if(relocationDetails&&['linux','darwin','win32'].includes(process.platform)&&eventLog.valid&&journal.status==='mapping-matches'&&!result.stageRelocation){
    const actions=[],present=role=>result.locations?.[role]?.status==='present',missing=role=>result.locations?.[role]?.status==='missing';
    if(record.custodyVersion===2&&eventLog.phase==='custody-retained'&&result.handoff?.capacityStatus!=='released'&&(process.platform!=='win32'||record.workflowBinding||record.renameBinding)){
      if(!result.handoff&&present('quarantined')&&result.locations.quarantined.comparison==='identity-and-metadata-same')actions.push({kind:'single'});
      else if(result.handoff?.intentStatus==='present'&&result.handoff.destination&&missing('quarantined'))actions.push({kind:'single-resume'});
    }
    if((process.platform==='linux'||record.multipartBinding)&&[1,3,4].includes(record.custodyVersion)&&['custody-retained','cleanup-pending'].includes(eventLog.phase)&&eventLog.events.some(e=>e.phase==='history-saved')&&eventLog.events.some(e=>e.phase==='source-cleanup-finished')&&result.custody?.verified&&result.multipartHandoff?.capacityStatus!=='released'){
      const parts=result.multipartHandoff?.parts||[],version=record.custodyVersion===4?4:undefined;
      const c=parts.find(p=>p.role==='custody'),q=parts.find(p=>p.role==='quarantined');
      const offer=(role,p)=>{if(!p&&present(role))actions.push({kind:'part',role,...(version?{custodyVersion:version}:{})});else if(p?.status==='pending'&&p.destination&&missing(role))actions.push({kind:'part-resume',role,...(version?{custodyVersion:version}:{})});};
      if(c?.status!=='acknowledged')offer('custody',c);
      else if(q?.status!=='acknowledged')offer('quarantined',q);
      else actions.push({kind:'total',...(version?{custodyVersion:version}:{})});
    }
    if(actions.length)result.custodyHandoffActions=actions;
  }
  result.advice = advice(result.status)+(result.stageRelocation?' 生成暂存移交仍保留真实负载与登记，不按空残留清理。':'')+(result.directory&&!COMPLETE_PHASES.has(result.phase)?' 目录事务不提供逐文件自动另存：原件及私有暂存按登记路径保留，请打开目录核对完整树。':'');
  return result;
}

// Dismissing obsolete records is not recovery completion or file deletion.
// The durable central registration and its events remain unchanged. If a
// previously missing file returns or its state is not known, show it again.
function dismissalPaths(record){
 if(record.operation==='batch-rename')return{removed:record.entries.flatMap(e=>[e.original,e.staging,e.destination]),other:[],privatePaths:[record.journal]};
 return {removed:[record.operation==='rule-trash'?record.source:record.target].filter(Boolean),other:[record.source].filter(Boolean),privatePaths:[record.root,record.sourceRoot,record.journal,record.staged,record.quarantined,record.custody,record.previous,record.rollbackNew].filter(Boolean)};
}
async function dismissalEligibility(record,protectedRoots=[],registryRoot=null){
 if(registryRoot&&(await require('./workflow-stage-relocation').hasStageRelocation(registryRoot,record.id)||await require('./retained-tree-handoff').hasEvidence(registryRoot,record.id)))return {eligible:false,reason:'存在生成暂存移交登记，保留全部恢复证据'};
 if(record.relocationIntentDigest)return {eligible:false,reason:'保留独立另存及原移交凭据，不自动隐藏'};
 if(require('./recovery-format').isCustodyRecord(record))return{eligible:false,reason:'独立保管登记仍需核验，任何位置缺失都不是释放凭证'};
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
 const eligibility=await dismissalEligibility(record,protectedRoots,root);
 if(!eligibility.eligible)throw Error(eligibility.reason);
 const registered=await statNoLinks(root);if(registered.state!=='present'||!registered.stat.isDirectory())throw Error('恢复登记目录不可用');
 const again=await dismissalEligibility(record,protectedRoots,root),current=await statNoLinks(root);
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
  const relocationMarkers=new Set(names.flatMap(n=>/^[a-f0-9-]{36}\.stage-relocation-(intent|receipt)\.json$/.test(n)?[n.slice(0,36)]:[]));
  const retainedMarkers=new Set(names.flatMap(n=>/^[a-f0-9-]{36}\.retained-tree-(witness|(?:source-root|target-root)-(?:intent|receipt))\.json$/.test(n)?[n.slice(0,36)]:[]));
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
      const dismissed=events.valid&&markers.has(dismissName(id))&&await dismissedMarker(root,record)&&(await dismissalEligibility(record,protectedRoots,root)).eligible;
      if(dismissed&&!includeDismissed)continue;
      if (!require('./recovery-format').isCustodyRecord(record)&&!dismissed&&!includeCompleted && COMPLETE_PHASES.has(events.phase)&&!relocationMarkers.has(record.id)&&!retainedMarkers.has(record.id)) {
        const artifact = await statNoLinks(record.operation !== 'batch-rename' ? record.root : record.journal);
        if (artifact.state === 'missing' && (!record.sourceRoot||(await statNoLinks(record.sourceRoot)).state==='missing')) continue;
      }
      const transaction = await inspectRecord(root, record, { entryLimit: 10, relocationDetails:false, protectedRoots,relocationHint:relocationMarkers.has(record.id),retainedHint:retainedMarkers.has(record.id) });
      if(dismissed)transaction.dismissed=true;
      else if(events.valid){
        // Read-only hints only. Full disk and all path checks repeat at click.
        const locations=transaction.locations||{},target=record.operation==='rule-trash'?locations.source:locations.target;
        transaction.dismissAvailable=transaction.stageRelocation||transaction.retainedTreeHandoff||record.relocationIntentDigest||record.operation==='batch-rename'||require('./recovery-format').isCustodyRecord(record)?false:target?.status==='missing'&&transaction.journal?.status==='missing'&&['recoveryRoot','sourceRecoveryRoot','staged','quarantined','custody','previous','rollbackNew'].every(k=>!locations[k]||locations[k].status==='missing')&&(!locations.source||['present','missing'].includes(locations.source.status));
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
    const relocation=require('./workflow-stage-relocation');
    if(await relocation.hasStageRelocation(root,record.id)){
      const state=await relocation.inspectStageRelocation(root,record.id,request.protectedRoots||[]);
      if(!['relocated','moved-awaiting-receipt','source-retained'].includes(state.state))throw Error('生成暂存移交位置未核验，禁止打开');
      return state.state==='source-retained'?state.source:state.target;
    }
    if(await require('./retained-tree-handoff').hasEvidence(root,record.id)){
      const state=await require('./retained-tree-handoff').inspect(root,record.id,request.protectedRoots||[]);
      const parts=state.parts||[],target=parts.find(p=>p.role==='target-root'&&['relocated','moved-awaiting-receipt'].includes(p.state))||parts.find(p=>p.role==='source-root'&&['relocated','moved-awaiting-receipt'].includes(p.state));
      if(target)return target.target;
      if(await require('./retained-tree-handoff').hasRelocation(root,record.id))throw Error('完整保管移交位置缺少可核验凭据，禁止打开旧位置');
    }
    let folder = record.operation !== 'batch-rename' ? record.root : path.dirname(record.journal);
    let checked = await statNoLinks(folder);
    if(record.operation==='verified-move'&&(checked.state!=='present'||!checked.stat.isDirectory())){folder=record.sourceRoot;checked=await statNoLinks(folder);}
    if (checked.state !== 'present' || !checked.stat.isDirectory()) throw new Error('已登记恢复文件夹不再存在或不安全');
    return folder;
  }
  if(request?.type==='stage-relocation-receipt-confirm')return require('./workflow-stage-relocation').confirmStageRelocationReceipt(root,request.id,request.confirmed,request.protectedRoots||[]);
  if (request?.type === 'dismiss-absent') return dismissAbsent(root,request.id,request.protectedRoots);
  if (request?.type === 'cleanup-preview') return require('./recovery-empty-cleanup').previewEmptyArtifacts(root,request.id,request.protectedRoots);
  if (request?.type === 'cleanup-empty') return require('./recovery-empty-cleanup').cleanEmptyArtifacts(root,request.id,request.protectedRoots);
  if(request?.type==='part-total-prepare')return require('./custody-multipart-handoff').prepareTotal(root,request);
  if(request?.type==='part-total-confirm')return require('./custody-multipart-handoff').confirmTotal(root,request.plan,request.protectedRoots);
  if(request?.type==='part-prepare')return require('./custody-multipart-handoff').preparePart(root,request);
  if(request?.type==='part-confirm')return require('./custody-multipart-handoff').confirmPart(root,request.plan,request.protectedRoots);
  if(request?.type==='part-resume-prepare')return require('./custody-multipart-handoff').preparePartResume(root,request);
  if(request?.type==='part-resume-confirm')return require('./custody-multipart-handoff').confirmPartResume(root,request.plan,request.protectedRoots);
  if(request?.type==='handoff-resume-prepare')return require('./custody-handoff').prepareHandoffResume(root,request);
  if(request?.type==='handoff-resume-confirm')return require('./custody-handoff').confirmHandoffResume(root,request.plan,request.protectedRoots);
  if(request?.type==='retained-tree-prepare')return require('./retained-tree-handoff').prepare(root,request);
  if(request?.type==='retained-tree-confirm')return require('./retained-tree-handoff').confirm(root,request.plan,request.protectedRoots);
  if(request?.type==='retained-tree-resume-prepare')return require('./retained-tree-handoff').prepareResume(root,request);
  if(request?.type==='retained-tree-resume-confirm')return require('./retained-tree-handoff').confirmResume(root,request.plan,request.protectedRoots);
  if(request?.type==='handoff-prepare')return require('./custody-handoff').prepareHandoff(root,request);
  if(request?.type==='handoff-confirm')return require('./custody-handoff').confirmHandoff(root,request.plan,request.protectedRoots);
  if (request?.type === 'copy-prepare') return require('./recovery-copy-actions').prepareCopy(root, request, reportProgress);
  if(request?.type==='export-receipt-confirm')return require('./recovery-copy-actions').confirmRelocatedExportReceipt(root,request.id,request.confirmed,request.protectedRoots||[]);
  if (request?.type === 'copy-confirm') return require('./recovery-copy-actions').confirmCopy(root, request.plan, reportProgress,request.protectedRoots||[]);
  throw new Error('不支持恢复操作');
}
function reportProgress(phase) { parentPort?.postMessage({ progress: phase }); }
module.exports = { dismissAbsent,dismissalEligibility,executeRequest, statNoLinks, readRecord, readEvents, inspectRecord, inspectJournal, listRecords };
if (require.main === module && parentPort && workerData) {
  executeRequest(workerData.root, workerData.request)
    .then(result => parentPort.postMessage({ result }))
    .catch(error => parentPort.postMessage({ error: error.message }));
}
