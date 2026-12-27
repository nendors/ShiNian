'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {lstatExact}=require('../../src/main/exact-stat'),{fingerprint}=require('../../src/main/undo'),{intentOf,applyNativeReadonly}=require('../../src/main/native-readonly');
const readonly=st=>(st.mode&0o222)===0;
async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-readonly-')),file=path.join(root,'普通文件.txt'),cleanup=[];await fs.writeFile(file,'original bytes');
 t.after(async()=>{for(const fn of cleanup)await fn();async function clear(dir){for(const e of await fs.readdir(dir,{withFileTypes:true})){const p=path.join(dir,e.name);if(e.isDirectory())await clear(p);else if(e.isFile())await fs.chmod(p,0o600).catch(()=>{});}}await clear(root);await fs.rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
 return{root,file,cleanup};
}
async function intent(file,desired){return intentOf(await lstatExact(file),await fingerprint(file),desired);}
test('actual native read-only and clear on regular file verify byte identity and preserve unrelated properties',async t=>{
 const f=await fixture(t),initial=await lstatExact(f.file),locked=await applyNativeReadonly(f.file,await intent(f.file,true));
 const st=await lstatExact(f.file);assert.equal(locked.contentVerified,true);assert.equal(locked.before,false);assert.equal(locked.after,true);assert.equal(readonly(st),true);assert.equal(st.inoExact,initial.inoExact);assert.equal(st.mtimeNsExact,initial.mtimeNsExact);assert.equal(await fs.readFile(f.file,'utf8'),'original bytes');
 if(process.platform==='win32')assert.equal(locked.attributesAfter&~0x81,locked.attributesBefore&~0x81);else assert.equal(st.mode&~0o222,initial.mode&~0o222);
 const unlocked=await applyNativeReadonly(f.file,await intent(f.file,false));assert.equal(unlocked.before,true);assert.equal(unlocked.after,false);assert.equal(readonly(await lstatExact(f.file)),false);assert.equal(await fs.readFile(f.file,'utf8'),'original bytes');
});
test('native attribute refuses replacement identity, changed content, extra hardlinks and directories without write',async t=>{
 const f=await fixture(t),original=await intent(f.file,true);await fs.rename(f.file,path.join(f.root,'prior.txt'));await fs.writeFile(f.file,'replacement');await assert.rejects(applyNativeReadonly(f.file,original),/改变/);assert.equal(readonly(await lstatExact(f.file)),false);
 const stale=await intent(f.file,true);await fs.writeFile(f.file,'changed content');await assert.rejects(applyNativeReadonly(f.file,stale),/改变/);
 const other=path.join(f.root,'other-link.txt');await fs.link(f.file,other);await assert.rejects(applyNativeReadonly(f.file,await intent(f.file,true)),/硬链接/);assert.equal(readonly(await lstatExact(other)),false);
 assert.throws(()=>intentOf({isFile:()=>false,isSymbolicLink:()=>false},'0'.repeat(64),true),/普通文件/);
});
async function workflowFixture(t){
 const f=await fixture(t),sourceDir=path.join(f.root,'source'),archive=path.join(f.root,'archive');await fs.mkdir(sourceDir);const source=path.join(sourceDir,'source.txt');await fs.writeFile(source,'workflow bytes');
 const {processPathsNow}=require('../../src/main/pipeline'),{DateNormalizer}=require('../../src/main/dates-service'),{DuplicateIndex}=require('../../src/main/duplicate-index-service'),{configureRecoveryRegistry}=require('../../src/main/recovery-registry'),{configureWorkflowJournal,getWorkflowJournal,closeWorkflowJournal}=require('../../src/main/workflow-journal');
 const dates=new DateNormalizer(),idx=new DuplicateIndex(path.join(f.root,'index.sqlite'));configureRecoveryRegistry(path.join(f.root,'recovery'));configureWorkflowJournal(path.join(f.root,'workflow.sqlite'));f.cleanup.push(async()=>{closeWorkflowJournal();await dates.close();await idx.close();});
 const rule={id:'readonly-workflow',name:'只读',enabled:true,kind:'file',sources:[sourceDir],destination:archive,grouping:'year',action:'copy',workflowVersion:1,workflow:[{id:'readonly',type:'nativeReadonly',readonly:true,confirmNative:true}]},cfg={rules:[rule],history:[],watches:[sourceDir],datePolicy:{enabled:false}};
 const run=(preview,save=async()=>{})=>processPathsNow({paths:[source],rules:true,preview,configStore:{config:cfg,save},dateNormalizer:dates,duplicateIndex:idx,reportProgress:()=>{},currentTask:{id:'readonly',label:'只读'},broadcast:()=>{},trash:async()=>assert.fail('unexpected recycle'),cloudCheck:async()=>new Set()});
 return{...f,source,archive,run,cfg,rule,getWorkflowJournal};
}
test('native workflow preview has no effects; real copy history persists before native permission, private links removed before write and no replay',async t=>{
 const f=await workflowFixture(t);const [p]=await f.run(true);assert.equal(p.workflowPlan.preview[0].type,'nativeReadonly');assert.equal(readonly(await lstatExact(f.source)),false);await assert.rejects(fs.access(f.archive));
 let first=true;const [done]=await f.run(false,async()=>{if(first){first=false;const h=f.cfg.history[0];assert.equal(h.workflowSteps.at(-1).status,'pending-finalize');assert.equal(readonly(await lstatExact(h.target)),false);assert.equal(f.getWorkflowJournal().list().rows[0].phase,'steps-completed');}});
 assert.equal(done.workflowStatus,'completed',JSON.stringify(done.workflowSteps));assert.equal(done.workflowSteps.at(-1).nativeEvidence.after,true);assert.equal(readonly(await lstatExact(done.target)),true);assert.equal((await lstatExact(done.target)).nlink,1);assert.equal(readonly(await lstatExact(f.source)),false);assert.equal(await fs.readFile(done.target,'utf8'),'workflow bytes');
 const [again]=await f.run(false);assert.equal(again.workflowStatus,'already-done');
 // Clear only this synthetic target before Windows fixture cleanup.
 await applyNativeReadonly(done.target,await intent(done.target,false));
});
test('history save failure keeps permission unchanged and journal prevents uncertain native execution',async t=>{
 const f=await workflowFixture(t);await assert.rejects(f.run(false,async()=>{throw Error('fixture history unavailable');}),/fixture history unavailable/);
 const record=f.cfg.history[0];assert.equal(record.workflowSteps.at(-1).status,'pending-finalize');assert.equal(readonly(await lstatExact(record.target)),false);assert.equal(f.getWorkflowJournal().list().rows[0].phase,'steps-completed');
 const [again]=await f.run(false);assert.equal(again.workflowStatus,'blocked');assert.equal(readonly(await lstatExact(record.target)),false);
});
test('native readonly schema requires explicit confirmation, last step and boolean value',()=>{
 const {validateWorkflow}=require('../../src/main/workflow-schema'),base={action:'copy',workflowVersion:1};
 assert.throws(()=>validateWorkflow({...base,workflow:[{id:'x',type:'nativeReadonly',readonly:true}]}),/明确确认/);
 assert.throws(()=>validateWorkflow({...base,workflow:[{id:'x',type:'nativeReadonly',readonly:true,confirmNative:true},{id:'y',type:'notify',message:'later'}]}),/最后一步/);
 assert.throws(()=>validateWorkflow({...base,workflow:[{id:'x',type:'nativeReadonly',readonly:'yes',confirmNative:true}]}),/明确确认/);
 assert.throws(()=>validateWorkflow({...base,workflow:[{id:'x',type:'nativeReadonly',readonly:true,attribute:'systemImmutable',confirmNative:true}]}),/明确确认/);
});

test('native attribute restores recorded write bits exactly and rejects a later changed revision',async t=>{
 const f=await fixture(t);if(process.platform!=='win32')await fs.chmod(f.file,0o664);
 const before=await lstatExact(f.file),locked=await applyNativeReadonly(f.file,await intent(f.file,true));
 const restored=await applyNativeReadonly(f.file,{...locked.postProof,desired:false},{restoreMode:before.mode&0o777,requireExactRevision:true});
 assert.equal(restored.after,false);assert.equal((await lstatExact(f.file)).mode,before.mode);
 const next=await applyNativeReadonly(f.file,await intent(f.file,true));
 // Explicit independent permission changes invalidate the original revision.
 await new Promise(r=>setTimeout(r,25));await applyNativeReadonly(f.file,await intent(f.file,false));if(process.platform!=='win32'){await new Promise(r=>setTimeout(r,25));await applyNativeReadonly(f.file,await intent(f.file,true));}
 await assert.rejects(applyNativeReadonly(f.file,{...next.postProof,desired:false},{restoreMode:before.mode&0o777,requireExactRevision:true}),/改变/);
 await applyNativeReadonly(f.file,await intent(f.file,false));
});


test('macOS owner immutable attribute is explicit, history-bound and refused before non-Mac primary copy',{skip:process.platform==='darwin'},async t=>{
 const f=await workflowFixture(t),step=f.rule.workflow[0];step.attribute='macImmutable';
 const [preview]=await f.run(true);assert.match(preview.skipped,/macOS锁定标志/);await assert.rejects(fs.access(f.archive));
 const [actual]=await f.run(false);assert.match(actual.skipped,/macOS锁定标志/);
 assert.equal(await fs.readFile(f.source,'utf8'),'workflow bytes');await assert.rejects(fs.access(f.archive));
});
test('native macOS immutable CAS changes only owner flag, verifies original bytes and rejects stale restoration or hardlinks',{skip:process.platform!=='darwin'},async t=>{
 const f=await fixture(t),mac=require('../../src/main/mac-immutable-action'),setFlag=await require('../fixtures/mac-flag-fixture.cjs').makeFlagFixture(f.root);
 const before=await lstatExact(f.file),hash=await fingerprint(f.file);
 try{
  const locked=await mac.applyMacImmutable(f.file,mac.intentOf(before,hash,true));
  assert.equal(locked.before,false);assert.equal(locked.after,true);assert.equal(locked.attribute,'macImmutable');assert.equal(await mac.readOwnerFlag(f.file),true);
  assert.equal((await lstatExact(f.file)).mode,before.mode);assert.equal(await fingerprint(f.file),hash);assert.equal(await fs.readFile(f.file,'utf8'),'original bytes');
  const restored=await mac.applyMacImmutable(f.file,{...locked.postProof,desired:false},{requireExactRevision:true});
  assert.equal(restored.before,true);assert.equal(restored.after,false);assert.equal(await mac.readOwnerFlag(f.file),false);
  const again=await mac.applyMacImmutable(f.file,mac.intentOf(await lstatExact(f.file),hash,true));
  await new Promise(r=>setTimeout(r,25));setFlag(f.file,false);await new Promise(r=>setTimeout(r,25));setFlag(f.file,true);
  await assert.rejects(mac.applyMacImmutable(f.file,{...again.postProof,desired:false},{requireExactRevision:true}),/变化/);
  assert.equal(await mac.readOwnerFlag(f.file),true);
 }finally{setFlag(f.file,false);}
 const linked=path.join(f.root,'hardlink.txt');await fs.link(f.file,linked);
 await assert.rejects(mac.applyMacImmutable(f.file,mac.intentOf(await lstatExact(f.file),hash,true)),/硬链接/);
 assert.equal(await fs.readFile(linked,'utf8'),'original bytes');
});
test('real macOS locked archive waits for durable history, blocks ordinary undo until explicit lock restoration',{skip:process.platform!=='darwin'},async t=>{
 const f=await workflowFixture(t),mac=require('../../src/main/mac-immutable-action'),setFlag=await require('../fixtures/mac-flag-fixture.cjs').makeFlagFixture(f.root);f.rule.workflow[0].attribute='macImmutable';
 const [p]=await f.run(true);assert.equal(p.workflowPlan.preview[0].nativePreview.attribute,'macImmutable');await assert.rejects(fs.access(f.archive));
 let target=null,first=true;
 try{
  const [done]=await f.run(false,async()=>{if(first){first=false;const h=f.cfg.history[0];target=h.target;assert.equal(h.workflowSteps.at(-1).status,'pending-finalize');assert.equal((await require('../../src/main/native-lock-state').probe(target,'macImmutable',require('../../src/main/recovery-format').proofOf(await lstatExact(target)))).blocked,false);}});
  target=done.target;assert.equal(done.workflowStatus,'completed',JSON.stringify(done.workflowSteps));const last=done.workflowSteps.at(-1);assert.equal(last.nativeEvidence.attribute,'macImmutable');assert.equal(last.nativeEvidence.after,true);assert.equal(await mac.readOwnerFlag(target),true);assert.equal(await mac.readOwnerFlag(f.source),false);
  assert.equal(await fs.readFile(target,'utf8'),'workflow bytes');await assert.rejects(require('../../src/main/undo').undo(done),/先在同一历史步骤/);
  const persisted=[];const restored=await mac.restoreMacImmutableHistory({history:done,row:last,run:f.getWorkflowJournal().get(done.workflowRunId),confirmed:true,save:async()=>persisted.push(structuredClone(done)),broadcast:()=>{}});
  assert.equal(restored.after,false);assert.equal(await mac.readOwnerFlag(target),false);assert.equal(persisted.length,2);assert.ok(persisted[0].workflowSteps.at(-1).nativeUndoPending);assert.ok(persisted[1].workflowSteps.at(-1).nativeUndoAt);assert.equal(persisted[1].undoFingerprint,await fingerprint(target));
  assert.equal((await f.run(false))[0].workflowStatus,'already-done');
  const retired=await require('../../src/main/undo').undo(done);assert.ok(retired.undoneAt);await require('../../src/main/undo').finalizeUndo(retired);await assert.rejects(fs.access(target));assert.equal(await fs.readFile(f.source,'utf8'),'workflow bytes');
 }finally{if(target&&await fs.stat(target).then(()=>true,()=>false))setFlag(target,false);}
});


test('restored owner flag enables ordinary copy retirement only for a sole flag step with matching durable primary evidence',()=>{
 const {restoredCopyUndoFingerprint:allow}=require('../../src/main/mac-immutable-action'),hash='a'.repeat(64);
 const primary={index:0,type:'copy',status:'completed',input:'/source',output:'/target',fingerprint:hash},flag={index:1,type:'nativeReadonly',status:'completed',input:'/target',output:'/target',nativeIntent:{attribute:'macImmutable'},nativeEvidence:{attribute:'macImmutable',before:false,after:true,postProof:{fingerprint:hash}}};
 const history={action:'copy',source:'/source',target:'/target',workflowStatus:'completed',workflowPlan:{steps:[{type:'nativeReadonly',attribute:'macImmutable'}]},workflowSteps:[structuredClone(primary),structuredClone(flag)]},run={phase:'done',step:1,evidence:[primary,flag]},restored={attribute:'macImmutable',before:true,after:false,contentVerified:true,postProof:{expectedFlag:false,fingerprint:hash}};
 assert.equal(allow(history,run,restored),hash);
 for(const invalid of [{action:'move'},{conflictPolicy:'overwrite'},{syncProtection:true},{error:'failed'},{replacementWarnings:['pending']},{workflowRecoveries:[{overwriteRecovery:{id:'old'}}]},{workflowSteps:[primary,flag,{type:'notify'}]},{workflowPlan:{steps:[{type:'copy'},{type:'nativeReadonly',attribute:'macImmutable'}]}}])assert.equal(allow({...history,...invalid},run,restored),null);
 assert.equal(allow(history,{...run,phase:'failed'},restored),null);assert.equal(allow(history,{...run,evidence:[{...primary,fingerprint:'b'.repeat(64)},flag]},restored),null);assert.equal(allow(history,run,{...restored,contentVerified:false}),null);assert.equal(allow(history,run,{...restored,postProof:{expectedFlag:false,fingerprint:'b'.repeat(64)}}),null);
});


test('IPC-shared Mac restoration preserves original journal through saved unlock intent and final copy-undo eligibility',async()=>{
 const {restoreMacImmutableHistory}=require('../../src/main/mac-immutable-action'),hash='c'.repeat(64);
 const primary={index:0,type:'copy',status:'completed',input:'/source',output:'/target',fingerprint:hash};
 const flag={index:1,type:'nativeReadonly',status:'completed',input:'/target',output:'/target',nativeIntent:{attribute:'macImmutable'},nativeEvidence:{attribute:'macImmutable',before:false,after:true,postProof:{fingerprint:hash,expectedFlag:true}}};
 const h={workflowRunId:'test-run',action:'copy',source:'/source',target:'/target',workflowStatus:'completed',workflowPlan:{steps:[{type:'nativeReadonly',attribute:'macImmutable'}]},workflowSteps:[structuredClone(primary),structuredClone(flag)],undoUnavailable:'not yet'};
 const row=h.workflowSteps[1],run={id:h.workflowRunId,phase:'done',step:1,evidence:[primary,flag]},proof={attribute:'macImmutable',before:true,after:false,contentVerified:true,postProof:{expectedFlag:false,fingerprint:hash}},events=[];
 const deps={history:h,row,run,confirmed:true,save:async()=>events.push({phase:'save',pending:!!row.nativeUndoPending,digest:h.undoFingerprint}),broadcast:()=>events.push({phase:'broadcast'}),apply:async(file,intent,options)=>{assert.equal(file,h.target);assert.equal(intent.expectedFlag,true);assert.equal(intent.desired,false);assert.equal(options.requireExactRevision,true);events.push({phase:'native'});return proof;}};
 await assert.rejects(restoreMacImmutableHistory({...deps,confirmed:false}),/明确确认/);await assert.rejects(restoreMacImmutableHistory({...deps,run:null}),/登记与历史不一致/);assert.deepEqual(events,[]);
 assert.deepEqual(await restoreMacImmutableHistory(deps),proof);assert.deepEqual(events,[{phase:'save',pending:true,digest:undefined},{phase:'native'},{phase:'save',pending:false,digest:hash},{phase:'broadcast'}]);assert.equal(h.undoFingerprint,hash);assert.equal(h.undoUnavailable,undefined);assert.ok(row.nativeUndoAt);
 await assert.rejects(restoreMacImmutableHistory(deps),/登记与历史不一致/);
});
