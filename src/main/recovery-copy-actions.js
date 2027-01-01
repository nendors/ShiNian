// User-approved safety export: copy a regular registered candidate to a new,
// independently selected filename, without moving/deleting recovery artifacts.
const {fs,handleStatExact}=require('./exact-stat');
const {sameIdentity:preciseIdentity,sameRevision:preciseRevision}=require('./safe-install');
const { constants } = require('node:fs');
const { createHash, randomUUID } = require('node:crypto');
const path = require('node:path');
const { statNoLinks, readRecord, readEvents, inspectJournal } = require('./recovery-worker');
const { proofOf, compareProof, validFingerprint, absolute, same } = require('./recovery-format');
const { RecoveryRegistry } = require('./recovery-registry');
const { syncRoots, isUnderRoot, readAttributes, isOnlineOnly, isStrictUnknown,macCloudProtected } = require('./cloud-files');

function assert(condition, message) { if (!condition) throw new Error(message); }
function overlapRoot(root, file) {
  const r = path.relative(root, file);
  return !r || (r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r));
}
function recoveryPath(file) {
  return file.split(/[\\/]+/).some(segment => /^\.shinian-(?:overwrite|rename|recovery-copy|sync-archive|verified-copy|verified-move|retire-copy|rule-trash|workflow)-/i.test(segment));
}
function sameIdentity(a, b) {
  return preciseIdentity(a,b);
}
function exactRevision(a, b) {
  return preciseRevision(a,b)&&(!a.copyNativeBound&&!b.copyNativeBound||a.birthtimeNsExact===b.birthtimeNsExact&&a.nlink===b.nlink);
}
function wrappedFingerprint(raw) {
  // Matches the regular-file root fingerprint of undo.js/copy-worker.cjs.
  return createHash('sha256').update(JSON.stringify(['', 'file'])).update(Buffer.from(raw, 'hex')).digest('hex');
}
const exportProof=stat=>({...proofOf(stat),birthtimeNsExact:stat.birthtimeNsExact,nlink:stat.nlink});
async function currentProof(file) {
  const result = await statNoLinks(file);
  assert(result.state === 'present' && result.stat.isFile(), '候选不是可读取的普通文件或经过链接');
  const proof = exportProof(result.stat);
  assert(proof.ino && proof.dev !== null, '当前文件系统不能提供可核验身份');
  return proof;
}
async function plainFolder(folder) {
  const result = await statNoLinks(folder);
  assert(result.state === 'present' && result.stat.isDirectory(), '目标必须是存在且无链接的独立目录');
  const proof = proofOf(result.stat);
  assert(proof.ino && proof.dev !== null, '当前目录不能提供可核验身份');
  return proof;
}
async function verifyLocalCandidate(file) {
  // Windows placeholders must be explicitly confirmed on disk; if the known
  // sync-root probe fails or returns an invalid status, fail closed.
  if (process.platform === 'win32') {
    assert(!file.startsWith('\\\\'), '不支持 UNC 网络位置的恢复另存');
    if (isUnderRoot(file, syncRoots())) {
      let attrs;
      try { [attrs] = await readAttributes([file]); } catch { throw new Error('无法核实云盘本地状态，不执行另存'); }
      assert(!isStrictUnknown(attrs) && !isOnlineOnly(attrs), '云盘候选不是已核实的本地文件');
    }
  } else if (process.platform === 'darwin') {
    assert(!file.endsWith('.icloud')&&!macCloudProtected(file), 'macOS云目录或iCloud占位文件不支持恢复另存');
  }
}

async function resolveCandidate(registryRoot, id, key, protectedRoots=[]) {
  assert(!await require('./retained-tree-handoff').hasRelocation(registryRoot,id),'完整保管见证已存在，请使用对应保留移交入口，不从旧位置另存');
  const relocation=require('./workflow-stage-relocation');
  if(await relocation.hasStageRelocation(registryRoot,id)){
    assert(key==='relocated-payload','生成暂存移交登记存在，请从核验位置处理，不采用旧另存候选');
    const r=await relocation.resolveRelocatedPayload(registryRoot,id,protectedRoots),record=await readRecord(registryRoot,id),current=await currentProof(r.file);
    assert(exactRevision({...r.proof,copyNativeBound:true},current),'已移交负载身份变化');
    current.copyNativeBound=true;
    return {file:r.file,filename:path.basename(record.target),expectedFingerprint:r.fingerprint,current,allOriginalPaths:[record.source,record.target,record.staged,record.quarantined,r.file],relocatedSource:r.source,relocatedTarget:r.target,relocationIntentDigest:r.intentDigest,protectedRoots:[...protectedRoots]};
  }
  assert(key!=='relocated-payload','未找到已核验移交登记');

  const record = await readRecord(registryRoot, id);
  const events = await readEvents(registryRoot, id);
  const journal = await inspectJournal(record);
  assert(journal.status === 'mapping-matches' && events.valid, '恢复清单或事件无效，不能另存此登记项');
  assert(!['completed', 'rolled-back'].includes(events.phase), '该登记已结束，不提供恢复另存');
  let file, filename, expectedProof = null, expectedFingerprint = null, allOriginalPaths;
  if (record.operation === 'overwrite') {
    allOriginalPaths = [record.source, record.target, record.staged, record.previous,...(record.rollbackNew?[record.rollbackNew]:[]),...(record.sourceRoot?[record.quarantined]:[])];
    assert(['previous', 'staged', 'target',...(record.rollbackNew?['rollbackNew']:[]),...(record.sourceRoot?['quarantined']:[])].includes(key), '无效覆盖恢复候选');
    file = record[key];
    filename = path.basename(record.target);
    if (key === 'previous') {expectedProof = record.previousProof;expectedFingerprint=events.events.find(event=>event.phase==='old-target-staged')?.fingerprint||null;}
    else {
      expectedFingerprint = events.events.find(event => event.phase === 'stage-verified')?.fingerprint;
      assert(validFingerprint(expectedFingerprint), '未找到新副本已完成核验的历史指纹，禁止另存该候选');
    }
  }else if(record.operation==='rule-trash'){
    allOriginalPaths=[record.source,record.quarantined];assert(key==='quarantined','无效规则回收恢复候选');
    file=record.quarantined;filename=path.basename(record.source);
    expectedFingerprint=events.events.find(event=>event.phase==='stage-verified')?.fingerprint;
    assert(validFingerprint(expectedFingerprint),'未找到已核验规则回收指纹');
  }else if(record.operation==='retire-copy'){
    allOriginalPaths=[record.source,record.target,record.quarantined,...(record.custodyVersion===4?[record.custody]:[])];
    assert(key==='quarantined'||record.custodyVersion===4&&key==='custody','无效副本隔离恢复候选');
    file=record[key];filename=path.basename(record.target);
    if(key==='custody'){const event=events.events.find(e=>e.phase==='custody-verified');expectedProof=event?.custodyProof;expectedFingerprint=event?.fingerprint;assert(expectedProof&&require('./safe-install').hasExactIdentity(expectedProof),'撤销保管凭据未确认');}
    else expectedFingerprint=events.events.find(event=>event.phase==='stage-verified')?.fingerprint;
    assert(validFingerprint(expectedFingerprint),'未找到待撤销副本的核验历史指纹');
  } else if(record.operation==='native-move'){
    allOriginalPaths=[record.source,record.quarantined,record.target];assert(['source','quarantined','target'].includes(key),'无效原生移动候选');
    file=record[key];filename=path.basename(record.source);expectedProof=key==='quarantined'?null:record.sourceProof;
    expectedFingerprint=events.events.find(event=>event.phase==='stage-verified')?.fingerprint;
    if(key==='quarantined'&&record.custodyVersion===2){const event=events.events.find(event=>event.phase==='custody-verified');expectedProof=event?.custodyProof;expectedFingerprint=event?.fingerprint;assert(expectedProof&&require('./safe-install').hasExactIdentity(expectedProof),'原生独立保管凭据未持久确认');}
    assert(validFingerprint(expectedFingerprint),'未找到原生移动核验历史指纹');
  } else if (['verified-copy','verified-move'].includes(record.operation)) {
    const moving=record.operation==='verified-move';allOriginalPaths=[record.source,record.target,record.staged,...(moving?[record.quarantined]:[]),...((record.custodyVersion===1||record.custodyVersion===3)?[record.custody]:[])];
    assert((moving?['staged','target','quarantined',...((record.custodyVersion===1||record.custodyVersion===3)?['custody']:[])]:['staged','target']).includes(key),'无效普通事务恢复候选');
    file=record[key];filename=path.basename(record.target);
    if(key==='custody'){
      const event=events.events.find(event=>event.phase==='custody-verified');expectedFingerprint=event?.fingerprint;expectedProof=event?.custodyProof;
      assert(expectedProof&&require('./safe-install').hasExactIdentity(expectedProof),'独立保管凭据未持久确认，禁止另存');
    }else expectedFingerprint=events.events.find(event=>event.phase==='stage-verified')?.fingerprint;
    if(record.copyPublication){const evidence=require('./recovery-format').nativeCopyEventProof(events);assert(evidence,'原生复制事件或对象凭据不一致');expectedProof=key==='target'?(evidence.target?.copyObjectProof||evidence.stage.copyObjectProof):evidence.stage.copyObjectProof;}
    assert(validFingerprint(expectedFingerprint),'未找到核验历史指纹，禁止另存');
  } else if (record.operation === 'batch-rename') {
    allOriginalPaths = record.entries.flatMap(e => [e.original, e.staging, e.destination]);
    const parsed = /^(\d+):(original|staging|destination)$/.exec(key);
    assert(parsed, '无效重命名恢复候选');
    const entry = record.entries[Number(parsed[1])];
    assert(entry, '无效重命名恢复候选编号');
    file = entry[parsed[2]];
    filename = path.basename(entry.original);
    expectedProof = entry.originalProof;
  } else throw new Error('另存登记自身不提供递归恢复动作，请从原事务重新选择');
  const current = await currentProof(file);
  if (expectedProof) assert(compareProof(expectedProof, current) === 'identity-and-metadata-same', '候选文件身份或元数据已改变，禁止另存');
  if(record.copyPublication)assert(current.nlink===1&&current.birthtimeNsExact===expectedProof.birthtimeNsExact,'原生复制候选链接数或出生身份已改变，禁止另存');
  if(record.copyPublication)current.copyNativeBound=true;
  await verifyLocalCandidate(file);
  return { file, filename, expectedProof, expectedFingerprint, current, allOriginalPaths };
}
async function exportSpacePreflight(folder,folderProof,current){
  assert(Number.isSafeInteger(current.size)&&current.size>=0&&typeof current.sizeExact==='string'&&/^\d{1,16}$/.test(current.sizeExact)&&BigInt(current.sizeExact)===BigInt(current.size),'独立另存对象精确字节数超出可核验范围');
  const space=await fs.statfs(folder,{bigint:true}),{bsize,bavail,ffree}=space;
  assert(typeof bsize==='bigint'&&bsize>0n&&bsize<=4294967296n&&typeof bavail==='bigint'&&bavail>=0n&&bavail<=18446744073709551615n&&typeof ffree==='bigint'&&ffree>=0n&&ffree<=18446744073709551615n,'另存目标卷容量信息无法核验');
  const requiredBlocks=(BigInt(current.sizeExact)+bsize-1n)/bsize+3n;
  assert(requiredBlocks<=bavail&&ffree>=3n,'另存目标卷可用容量或文件节点不足，未开始另存');
  assert(sameIdentity(folderProof,await plainFolder(folder)),'另存目标目录在容量检查期间变化');
  return {requiredBytes:String(requiredBlocks*bsize),availableBytes:String(bavail*bsize),availableInodes:String(ffree)};
}
const directoryWitness=chain=>chain.map(({dir,st})=>({dir,st:{...proofOf(st),birthtimeNsExact:st.birthtimeNsExact}}));
const sameDirectoryWitness=(a,b)=>Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every(({dir,st},i)=>dir===b[i].dir&&sameIdentity(st,b[i].st)&&st.birthtimeNsExact===b[i].st.birthtimeNsExact);
async function exportTargetChain(target){
 const chain=directoryWitness(await require('./verified-copy').checkedParent(target));
 assert(require('./recovery-format').validParentChain(target,chain),'另存目标完整目录身份无法核验');
 return chain;
}
async function assertExportTargetChain(target,expected){
 assert(require('./recovery-format').validParentChain(target,expected),'另存目标原始目录身份凭据缺失');
 await require('./verified-copy').assertDirectoryChain(expected,fs);
}
async function selectedTarget(registryRoot, candidate, folder) {
  assert(absolute(folder), '目标目录必须为明确选择的绝对路径');
  assert(!recoveryPath(folder) && !overlapRoot(registryRoot, folder), '不能把另存副本写入恢复藏目录或登记目录');
  if (process.platform === 'win32') {
    assert(!folder.startsWith('\\\\') && !isUnderRoot(folder, syncRoots())&&!macCloudProtected(folder), '请选择非网络、非已知云盘同步根的独立目标目录');
  }
  if(candidate.relocationIntentDigest){
    assert(![candidate.relocatedSource,candidate.relocatedTarget].some(root=>overlapRoot(root,folder)||overlapRoot(folder,root)),'独立另存目录不得与原暂存或移交位置重叠');
    assert(!require('./sync-protection').intersectsProtected(folder,[...candidate.protectedRoots,...syncRoots()]),'同步保护目录禁止另存移交负载');
  }
  const folderProof = await plainFolder(folder);
  const target = path.join(folder, candidate.filename);
  // Even a currently vacant original name is not an independent recovery
  // copy. A deliberate move back to the original name is a different action.
  assert(!candidate.allOriginalPaths.some(file => same(file, target)), '目标是原事务路径，请选择另一个独立目录');
  assert((await statNoLinks(target)).state === 'missing', '目标已存在或无法安全核验；不会覆盖');
  const exportTargetAncestors=candidate.relocationIntentDigest?await exportTargetChain(target):null;
  if(exportTargetAncestors)assert(sameIdentity(folderProof,exportTargetAncestors.at(-1).st),'另存目标目录身份变化');
  const spacePreview=candidate.relocationIntentDigest?await exportSpacePreflight(folder,folderProof,candidate.current):null;
  if(exportTargetAncestors)await assertExportTargetChain(target,exportTargetAncestors);
  return { target, folderProof,spacePreview,exportTargetAncestors };
}
async function hashRegular(file, expected, onProgress, output) {
  const before = await currentProof(file);
  assert(exactRevision(expected, before), '文件在预检后发生变化');
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  const hash = createHash('sha256');
  const buffer = Buffer.alloc(1024 * 1024);
  let offset = 0, lastProgress = Date.now();
  try {
    assert(exactRevision(expected, exportProof(await handleStatExact(handle))), '文件在打开时发生变化');
    while (true) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
      if (!bytesRead) break;
      assert(offset + bytesRead <= expected.size, '文件在读取时增长');
      const chunk = buffer.subarray(0, bytesRead);
      hash.update(chunk);
      if (output) {
        let written = 0;
        while (written < bytesRead) {
          const result = await output.write(chunk, written, bytesRead - written, offset + written);
          assert(result.bytesWritten > 0, '暂存写入未前进');
          written += result.bytesWritten;
        }
      }
      offset += bytesRead;
      if (Date.now() - lastProgress >= 250) { lastProgress = Date.now(); onProgress?.('copy-progress'); }
    }
    assert(offset === expected.size, '文件读取长度不一致');
    assert(exactRevision(expected, exportProof(await handleStatExact(handle))), '文件在读取时变化');
  } finally { await handle.close(); }
  assert(exactRevision(expected, await currentProof(file)), '读取后文件身份或元数据发生变化');
  return hash.digest('hex');
}

async function prepareCopy(registryRoot, request, onProgress) {
  const { id, candidateKey, directory } = request;
  const candidate = await resolveCandidate(registryRoot, id, candidateKey,request.protectedRoots||[]);
  const { target, folderProof,spacePreview,exportTargetAncestors } = await selectedTarget(registryRoot, candidate, directory);
  onProgress?.('hashing-source');
  const sha256 = await hashRegular(candidate.file, candidate.current, onProgress);
  if(exportTargetAncestors)await assertExportTargetChain(target,exportTargetAncestors);
  if (candidate.expectedFingerprint) assert(wrappedFingerprint(sha256) === candidate.expectedFingerprint, '候选内容与已核验历史指纹不一致');
  const historicalStatus = candidate.expectedFingerprint ? 'historical-content-matches' : 'current-bytes-only';
  return {
    id, candidateKey, source: candidate.file, directory, target, sourceProof: candidate.current,
    folderProof, currentSha256: sha256, historicalStatus,
    expectedFingerprint: candidate.expectedFingerprint || null, size: candidate.current.size,
    ...(candidate.relocationIntentDigest?{relocationIntentDigest:candidate.relocationIntentDigest,protectedRoots:candidate.protectedRoots,spacePreview,exportTargetAncestors}:{}),
  };
}

async function durableManifest(file, value) {
  const handle = await fs.open(file, 'wx', 0o600);
  try { await handle.writeFile(JSON.stringify(value, null, 2)); await handle.sync(); }
  finally { await handle.close(); }
}
async function safeMark(registry, id, phase, detail = {}) {
  await registry.mark(id, phase, detail).catch(() => {});
}
async function removeOwned(file, stat) {
  const actual = await statNoLinks(file);
  assert(actual.state === 'present' && sameIdentity(stat, proofOf(actual.stat)), '暂存路径已变化，保留供检查');
  await fs.unlink(file);
}

async function confirmCopy(registryRoot, plan, onProgress, protectedRoots=[]) {
  // The main process issues a one-time immutable plan; nevertheless resolve
  // source from the registry again and verify both identities before copying.
  assert(plan && validFingerprint(plan.currentSha256), '另存确认凭据无效');
  const roots=[...(plan.protectedRoots||[]),...protectedRoots];
  const candidate = await resolveCandidate(registryRoot, plan.id, plan.candidateKey,roots);
  assert(candidate.relocationIntentDigest===plan.relocationIntentDigest,'移交凭据已变化');
  assert(same(candidate.file, plan.source) && exactRevision(candidate.current, plan.sourceProof), '预检后候选文件已变化');
  assert((candidate.expectedFingerprint || null) === plan.expectedFingerprint, '历史核验凭据已变化');
  const { target, folderProof,exportTargetAncestors } = await selectedTarget(registryRoot, candidate, plan.directory);
  assert(same(target, plan.target) && sameIdentity(folderProof, plan.folderProof), '预检后目标目录已变化');
  if(candidate.relocationIntentDigest){assert(sameDirectoryWitness(plan.exportTargetAncestors,exportTargetAncestors),'原始另存目标目录身份已变化');await assertExportTargetChain(target,plan.exportTargetAncestors);}
  assert(plan.historicalStatus === (candidate.expectedFingerprint ? 'historical-content-matches' : 'current-bytes-only'), '另存凭据类型已变化');

  const registry = new RecoveryRegistry(registryRoot);
  const id = randomUUID(), root = path.join(plan.directory, '.shinian-recovery-copy-' + id);
  const staged = path.join(root, 'incoming'), journal = path.join(root, 'RECOVERY.json');
  await registry.register({
    id, operation: 'recovery-copy', root, journal, source: candidate.file, target, staged,
    sourceTransactionId: plan.id, sourceProof: plan.sourceProof,
    expectedCurrentSha256: plan.currentSha256, historicalStatus: plan.historicalStatus,
    ...(candidate.relocationIntentDigest?{relocationIntentDigest:candidate.relocationIntentDigest,exportTargetAncestors:plan.exportTargetAncestors}:{}),
  });
  const strict=Boolean(candidate.relocationIntentDigest),handoff=require('./custody-handoff'),targetAncestorDigest=strict?handoff.digest(JSON.stringify(plan.exportTargetAncestors)):null;
  if(strict)await handoff.syncDir(registryRoot);
  let stageCreated = false, installed = false,stageAncestorChain;
  const guard=async()=>{if(strict){await assertExportTargetChain(target,plan.exportTargetAncestors);if(stageAncestorChain)await assertExportTargetChain(staged,stageAncestorChain);assert(!require('./sync-protection').intersectsProtected(plan.directory,[...roots,...syncRoots()]),'同步保护目录禁止另存移交负载');}};
  try {
    await guard();await fs.mkdir(root, { mode: 0o700 });
    stageCreated = true;
    const rootProof = await plainFolder(root);
    if(strict){stageAncestorChain=await exportTargetChain(staged);assert(sameDirectoryWitness(stageAncestorChain.slice(0,-1),plan.exportTargetAncestors)&&sameIdentity(stageAncestorChain.at(-1).st,rootProof),'另存暂存原始目录身份变化');await guard();}
    await durableManifest(journal, { version: 2, transactionId: id, operation: 'recovery-copy', source: candidate.file, target, staged, sourceTransactionId: plan.id,...(strict?{exportTargetAncestors:plan.exportTargetAncestors}:{}) });
    const journalProof = await currentProof(journal);
    onProgress?.('stage-created');
    await guard();const output = await fs.open(staged, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW || 0), 0o600);
    let copiedHash;
    try { copiedHash = await hashRegular(candidate.file, plan.sourceProof, onProgress, output); await output.sync(); }
    finally { await output.close(); }
    assert(copiedHash === plan.currentSha256, '源文件当前内容已变化，保留暂存，不安装');
    const stagedProof = await currentProof(staged);
    const verified = await hashRegular(staged, stagedProof, onProgress);
    assert(verified === plan.currentSha256, '暂存副本完整摘要不一致，不安装');
    if(strict){await guard();assert(stagedProof.nlink===1,'独立另存暂存链接数无效');await handoff.syncDir(root);await registry.mark(id,'stage-verified',{fingerprint:verified,copyObjectProof:{...stagedProof,targetAncestorDigest}});}
    else await safeMark(registry, id, 'stage-verified', { fingerprint: verified });
    if(candidate.relocationIntentDigest){
      const current=await resolveCandidate(registryRoot,plan.id,plan.candidateKey,roots);
      assert(current.relocationIntentDigest===plan.relocationIntentDigest&&exactRevision(plan.sourceProof,current.current),'已移交负载在安装前变化');
    }
    assert(exactRevision(plan.sourceProof, await currentProof(candidate.file)), '源文件在安装前已变化，不安装');
    assert(sameIdentity(plan.folderProof, await plainFolder(plan.directory)), '目标目录在安装前已变化');
    assert(sameIdentity(rootProof, await plainFolder(root)), '暂存目录在安装前已变化');
    assert(exactRevision(stagedProof, await currentProof(staged)), '暂存副本在安装前已变化');
    // Exclusive same-volume hard link never replaces a concurrent target.
    // Unsupported filesystems fail safely, with the verified stage preserved.
    if(strict){
      await guard();
      await handoff.moveBound({source:staged,target,directory:plan.directory,sourceProof:stagedProof,sourceParent:stageAncestorChain.at(-1).st,targetParent:plan.exportTargetAncestors.at(-1).st,sourceAncestorChain:stageAncestorChain,targetAncestorChain:plan.exportTargetAncestors});
    }else await fs.link(staged, target);
    installed = true;
    await guard();
    const targetProof = await currentProof(target);
    if(strict)assert(!sameIdentity(targetProof,plan.sourceProof)&&targetProof.nlink===1&&targetProof.birthtimeNsExact===stagedProof.birthtimeNsExact&&require('./safe-install').sameContentRevision(targetProof,stagedProof),'另存目标必须是独立文件对象，且与暂存身份和内容版本一致');
    assert(sameIdentity(stagedProof, targetProof), '安装后目标身份不一致');
    assert(await hashRegular(target, targetProof, onProgress) === plan.currentSha256, '安装后目标摘要不同，保留所有副本');
    if(strict)await guard();
    if(strict)await registry.mark(id,'target-installed',{fingerprint:plan.currentSha256,copyObjectProof:{...targetProof,targetAncestorDigest}});
    else await safeMark(registry, id, 'target-installed', { fingerprint: plan.currentSha256 });
    // Only remove our verified private stage link and own journal on success;
    // never remove the old recovery artifact, user source or installed target.
    try {
      await guard();
      if(strict)await handoff.absent(staged);else await removeOwned(staged, targetProof);
      await removeOwned(journal, journalProof);
      assert(sameIdentity(rootProof, await plainFolder(root)), '暂存目录已变化');
      await fs.rmdir(root);
      if(strict){await handoff.syncDir(plan.directory);await registry.mark(id,'completed');}
      else await safeMark(registry, id, 'completed');
    } catch (cleanup) { await safeMark(registry, id, 'cleanup-pending', { note: cleanup.message });if(strict)throw cleanup; }
    return { transactionId: id, sourceTransactionId: plan.id, file: target, sha256: plan.currentSha256,
      historicalStatus: plan.historicalStatus, copyVerified: true, sourcePreserved: true };
  } catch (error) {
    await safeMark(registry, id, stageCreated || installed ? 'recovery-required' : 'rolled-back', { note: error.message });
    // Errors including worker interruption deliberately retain any partial or
    // completed stage/target; no automatic retry or rollback deletion.
    error.message += '；未覆盖原数据，查看另存登记 ' + id + ' 核验实际位置';
    throw error;
  }
}
const exportReceiptPath=(root,id)=>path.join(root,id+'.relocated-export-receipt.json');
async function observeRelocatedExport(registryRoot,record,eventLog,journal,protectedRoots=[],internal=false){
  const result={readOnly:true,sourceNotModifiedByObserver:true,capacityReleased:false,completeCleanup:false,targetAncestorBinding:record.exportTargetAncestors?'historical-full-chain':'legacy-not-recorded'};
  try{
    assert(record.operation==='recovery-copy'&&record.relocationIntentDigest&&eventLog.valid,'独立另存登记或事件缺失');
    const handoff=require('./custody-handoff'),p=await handoff.readBoundJSON(path.join(registryRoot,record.sourceTransactionId+'.stage-relocation-intent.json'));
    assert(p.digest===record.relocationIntentDigest&&p.value.id===record.sourceTransactionId&&record.source===path.join(p.value.target,p.value.relativeRoot,'original')&&exactRevision({...record.sourceProof,copyNativeBound:true},p.value.payloadProof)&&wrappedFingerprint(record.expectedCurrentSha256)===p.value.fingerprint,'原移交历史绑定变化');
    assert(![registryRoot,record.root,record.target].some(f=>require('./sync-protection').intersectsProtected(f,[...protectedRoots,...syncRoots()])),'另存位置属于同步保护');
    const stages=eventLog.events.filter(e=>e.phase==='stage-verified'),targets=eventLog.events.filter(e=>e.phase==='target-installed'),stage=stages[0],target=targets[0];
    assert(stages.length===1&&targets.length<=1&&eventLog.events[0]===stage&&stage.copyObjectProof?.nlink===1&&stage.fingerprint===record.expectedCurrentSha256&&!sameIdentity(stage.copyObjectProof,record.sourceProof),'缺少唯一独立暂存对象和历史摘要');
    const targetAncestorDigest=record.exportTargetAncestors?handoff.digest(JSON.stringify(record.exportTargetAncestors)):undefined;
    assert(stage.copyObjectProof.targetAncestorDigest===targetAncestorDigest&&(!target||target.copyObjectProof?.targetAncestorDigest===targetAncestorDigest),'目标原始目录链持久对象凭据不一致');
    if(target)assert(target.copyObjectProof?.nlink===1&&target.fingerprint===stage.fingerprint&&target.copyObjectProof.birthtimeNsExact===stage.copyObjectProof.birthtimeNsExact&&require('./safe-install').sameContentRevision(target.copyObjectProof,stage.copyObjectProof),'目标持久对象与已核验暂存不一致');
    assert(eventLog.events.every(e=>['stage-verified','target-installed','recovery-required','cleanup-pending','completed'].includes(e.phase)),'未知另存事件序列');
    if(record.exportTargetAncestors)await assertExportTargetChain(record.target,record.exportTargetAncestors);
    const [s,t,marker]=await Promise.all([statNoLinks(record.staged),statNoLinks(record.target),statNoLinks(exportReceiptPath(registryRoot,record.id))]);
    assert(['missing','present'].includes(marker.state),'独立另存回执路径不安全');
    assert(!target||marker.state==='missing','出现两个独立另存回执，禁止自动采信');
    if(s.state==='present'&&t.state==='missing'&&!target&&marker.state==='missing'&&journal.status==='mapping-matches'){
      const current=await currentProof(record.staged);
      assert(exactRevision({...stage.copyObjectProof,copyNativeBound:true},current)&&await hashRegular(record.staged,{...current,copyNativeBound:true})===record.expectedCurrentSha256,'独立暂存对象已变化');
      if(record.exportTargetAncestors)await assertExportTargetChain(record.target,record.exportTargetAncestors);
      return {...result,state:'stage-verified',file:record.staged,independentObjectVerified:true};
    }
    assert(s.state==='missing'&&t.state==='present'&&(journal.status==='mapping-matches'||journal.status==='missing'&&Boolean(target)),'独立另存位置或清单不明确，保留全部');
    const current=await currentProof(record.target),expected=target?.copyObjectProof||stage.copyObjectProof;
    assert(current.nlink===1&&current.birthtimeNsExact===expected.birthtimeNsExact&&require('./safe-install').sameContentRevision(current,expected)&&(!target||exactRevision({...expected,copyNativeBound:true},current))&&await hashRegular(record.target,{...current,copyNativeBound:true})===record.expectedCurrentSha256,'独立目标身份或摘要变化');
    assert((await handoff.readBoundJSON(path.join(registryRoot,record.sourceTransactionId+'.stage-relocation-intent.json'))).digest===record.relocationIntentDigest,'原移交历史绑定变化');
    if(record.exportTargetAncestors)await assertExportTargetChain(record.target,record.exportTargetAncestors);
    const evidence={version:1,id:record.id,sourceTransactionId:record.sourceTransactionId,relocationIntentDigest:record.relocationIntentDigest,recordDigest:handoff.digest(JSON.stringify(record)),eventDigest:handoff.digest(JSON.stringify(eventLog.events)),target:record.target,sha256:record.expectedCurrentSha256,targetProof:current,noDelete:true,noMove:true,capacityReleased:false};
    if(marker.state==='present'){
      const receipt=(await handoff.readBoundJSON(exportReceiptPath(registryRoot,record.id))).value;
      assert(JSON.stringify(receipt)===JSON.stringify(evidence),'补记独立另存回执或当前对象不一致');
    }
    return {...result,state:target?'target-receipt-verified':marker.state==='present'?'target-receipt-recovered':'target-awaiting-receipt',file:record.target,independentObjectVerified:true,...(internal?{receiptEvidence:evidence}:{})};
  }catch(error){return {...result,state:'blocked',reason:error.message};}
}
async function confirmRelocatedExportReceipt(root,id,confirmed,protectedRoots=[]){
  assert(confirmed===true,'必须明确确认仅补记独立另存回执');
  const audit=async()=>{const record=await readRecord(root,id),events=await readEvents(root,id),journal=await inspectJournal(record);return observeRelocatedExport(root,record,events,journal,protectedRoots,true);};
  const before=await audit();assert(before.state==='target-awaiting-receipt'&&before.receiptEvidence,'没有可补记的已核验独立目标');
  const handoff=require('./custody-handoff'),receipt=exportReceiptPath(root,id);
  await handoff.durable(receipt,JSON.stringify(before.receiptEvidence));
  const after=await audit();assert(after.state==='target-receipt-recovered','补记后独立目标或历史状态变化，保留全部凭据');
  return {id,file:after.file,noDelete:true,noMove:true,completeCleanup:false,capacityReleased:false,receiptRecovered:true};
}
module.exports = { prepareCopy, confirmCopy, wrappedFingerprint,observeRelocatedExport,confirmRelocatedExportReceipt,exportSpacePreflight };
