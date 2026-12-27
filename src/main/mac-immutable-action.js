'use strict';
// Owner-only macOS per-file user-immutable flag. This is separate from
// write permission bits and from another process's advisory locks.
const path=require('node:path'),{execFile}=require('node:child_process'),run=require('node:util').promisify(execFile),{lstatExact}=require('./exact-stat');
const {sameContentRevision,sameRevision,hasExactIdentity}=require('./safe-install'),{fingerprint}=require('./undo'),{checkedParent,recheck}=require('./verified-copy');
const fail=message=>Object.assign(Error('macOS文件锁定标志：'+message),{code:'MAC_IMMUTABLE_FAILED'});
function intentOf(st,hash,desired){return {...require('./native-readonly').intentOf(st,hash,desired),attribute:'macImmutable'};}
function ensureLocal(file){
 if(process.platform!=='darwin')throw fail('仅支持真实macOS');
 if(typeof file!=='string'||!path.isAbsolute(file)||path.resolve(file)!==file||/[\x00-\x1f]/.test(file))throw fail('仅支持本机普通文件路径');
 const protection=require('./sync-protection');
 if(protection.intersectsProtected(file,require('./cloud-files').syncRoots())||protection.hasSyncPrivatePath(file)||require('./temporary-files').hasRecoveryPath(file))throw fail('同步保护或恢复路径不可修改');
}
async function invoke(file,st,change){
 const helper=path.join(__dirname,'platform/posix/xattr-helper'),helperStat=await lstatExact(helper);
 if(!helperStat.isFile()||helperStat.isSymbolicLink())throw fail('原生程序不可核验');
 const args=[change?'immutable-cas':'immutable-owner',file,st.devExact,st.inoExact,st.sizeExact,st.mtimeNsExact,st.ctimeNsExact];
 if(change)args.push(change.before?'1':'0',change.desired?'1':'0');
 let output;try{output=(await run(helper,args,{timeout:15000,maxBuffer:256})).stdout.trim();}catch(error){const reason=String(error?.stderr||'').trim();throw fail('系统标志未确认，可能是占用、系统锁、非本机卷或权限边界'+(/^\d+$/.test(reason)?'（'+reason+'）':'')+'；保留实际文件，不自动重试');}
 if(!change){if(!/^[01]$/.test(output))throw fail('标志证据无效');return output==='1';}
 const m=/^([01])\|([01])$/.exec(output);if(!m)throw fail('标志回执无效');
 return {before:m[1]==='1',after:m[2]==='1'};
}
async function readOwnerFlag(file,expected){
 ensureLocal(file);const parents=await checkedParent(file),before=await lstatExact(file);
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.uid!==process.getuid()||!hasExactIdentity(before)||expected&&!sameRevision(expected,before))throw fail('原始身份或所有者变化，禁止读取');
 const value=await invoke(file,before);await recheck(parents);if(!sameRevision(before,await lstatExact(file)))throw fail('读取标志期间文件变化');return value;
}
async function applyMacImmutable(file,intent,{requireExactRevision=false}={}){
 ensureLocal(file);if(intent?.attribute!=='macImmutable'||typeof intent.desired!=='boolean')throw fail('缺少明确的macOS锁定意图');
 const parents=await checkedParent(file),before=await lstatExact(file);
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.uid!==process.getuid()||!hasExactIdentity(before)||!(requireExactRevision?sameRevision(intent,before):sameContentRevision(intent,before))||before.mode!==intent.mode)throw fail('文件身份、所有者、权限或额外硬链接变化，不写入');
 // Native owner/flag/local-volume/placeholder checks precede any content read.
 const prior=await invoke(file,before);
 if(requireExactRevision&&typeof intent.expectedFlag==='boolean'&&intent.expectedFlag!==prior)throw fail('历史锁定状态已变化');
 if(await fingerprint(file)!==intent.fingerprint||!sameRevision(before,await lstatExact(file)))throw fail('归档完整字节及属性摘要变化');
 await recheck(parents);
 const result=await invoke(file,before,{before:prior,desired:intent.desired}),after=await lstatExact(file);
 if(!sameContentRevision(before,after)||before.mode!==after.mode||before.uid!==after.uid||before.gid!==after.gid||before.birthtimeNsExact!==after.birthtimeNsExact||after.nlink!==1||result.before!==prior||result.after!==intent.desired||await invoke(file,after)!==result.after||await fingerprint(file)!==intent.fingerprint||!sameRevision(after,await lstatExact(file)))throw fail('写入后证据不完整，保留实际文件和历史登记，不自动回滚');
 await recheck(parents);
 return {...result,attribute:'macImmutable',platform:'darwin',contentVerified:true,postProof:{...intentOf(after,intent.fingerprint,result.after),expectedFlag:result.after}};
}
// Only a plain copied archive plus one restored user flag has no other
// workflow side effects. Re-enable ordinary verified copy retirement only
// from the durable original journal, never by inventing a fresh digest.
function restoredCopyUndoFingerprint(history,run,restoration){
 const h=history||{},plan=h.workflowPlan?.steps,rows=h.workflowSteps,original=run?.evidence;
 if(h.action!=='copy'||h.workflowStatus!=='completed'||h.error||h.skipped||h.replacedAt||h.undoneAt||h.syncProtection||h.conflictPolicy==='overwrite'||h.overwriteRecovery||h.workflowRecoveries?.some(r=>r.overwriteRecovery)||h.replacementWarnings?.length||h.pendingRecycle?.length||h.recycledDuplicates?.length||!Array.isArray(plan)||plan.length!==1||plan[0]?.type!=='nativeReadonly'||plan[0]?.attribute!=='macImmutable'||!Array.isArray(rows)||rows.length!==2||run?.phase!=='done'||run.step!==1||!Array.isArray(original)||original.length!==2)return null;
 const [primary,flag]=original,[localPrimary,localFlag]=rows,proof=flag?.nativeEvidence?.postProof,digest=primary?.fingerprint;
 if(primary?.index!==0||primary.type!=='copy'||primary.status!=='completed'||primary.input!==h.source||primary.output!==h.target||localPrimary?.fingerprint!==digest||localPrimary.input!==primary.input||localPrimary.output!==primary.output||typeof digest!=='string'||!/^[a-f0-9]{64}$/.test(digest)||flag?.index!==1||flag.type!=='nativeReadonly'||flag.status!=='completed'||flag.input!==h.target||flag.output!==h.target||localFlag?.index!==1||localFlag.output!==flag.output||flag.nativeIntent?.attribute!=='macImmutable'||flag.nativeEvidence?.attribute!=='macImmutable'||flag.nativeEvidence.before!==false||flag.nativeEvidence.after!==true||proof?.fingerprint!==digest||JSON.stringify(localFlag.nativeEvidence?.postProof)!==JSON.stringify(proof)||restoration?.attribute!=='macImmutable'||restoration.before!==true||restoration.after!==false||restoration.contentVerified!==true||restoration.postProof?.expectedFlag!==false||restoration.postProof.fingerprint!==digest)return null;
 return digest;
}
// The IPC entry point uses this same routine. Keep the original durable
// workflow receipt in one explicit argument through confirmation, mutation
// and history persistence; never reconstruct it from renderer input.
async function restoreMacImmutableHistory({history,row,run,confirmed,save,broadcast,apply=applyMacImmutable}){
 if(confirmed!==true)throw Error('须明确确认恢复macOS用户锁定标志');
 const {postProof,before,after}=row?.nativeEvidence||{},original=run?.evidence?.find(s=>s.index===row?.index);
 if(!history||!history.workflowRunId||run?.id!==history.workflowRunId||!history.workflowSteps?.includes(row)||row.status!=='completed'||row.type!=='nativeReadonly'||row.nativeUndoAt||history.replacedAt||history.undoneAt||row.nativeIntent?.attribute!=='macImmutable'||row.nativeEvidence?.attribute!=='macImmutable'||!postProof||typeof before!=='boolean'||typeof after!=='boolean'||before===after||run.phase!=='done'||original?.output!==row.output||original.status!=='completed'||original.nativeIntent?.attribute!=='macImmutable'||original.nativeEvidence?.attribute!=='macImmutable'||JSON.stringify(original.nativeEvidence.postProof)!==JSON.stringify(postProof)||original.nativeEvidence.before!==before||original.nativeEvidence.after!==after)throw Error('原生锁定动作登记与历史不一致，不解除文件锁定');
 // An explicit action is recorded before mutation; pending on interruption
 // is retained, and the native CAS still refuses stale revisions.
 row.nativeUndoPending=new Date().toISOString();await save();
 const result=await apply(row.output,{...postProof,desired:before},{requireExactRevision:true});
 row.nativeUndoAt=new Date().toISOString();delete row.nativeUndoPending;row.nativeUndoEvidence=result;
 const digest=restoredCopyUndoFingerprint(history,run,result);if(digest){history.undoFingerprint=digest;delete history.undoUnavailable;}
 await save();broadcast();return result;
}
module.exports={intentOf,readOwnerFlag,applyMacImmutable,restoredCopyUndoFingerprint,restoreMacImmutableHistory};
