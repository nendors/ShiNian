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
