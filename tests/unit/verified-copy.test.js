'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const filesystem=require('../../src/main/filesystem');
const {execute}=require('../../src/main/organizer'),{finalizeVerifiedCopy}=require('../../src/main/verified-copy');
const {configureRecoveryRegistry,inspectRecoveryTransaction,prepareRecoveryCopy,confirmRecoveryCopy}=require('../../src/main/recovery-registry');
async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'verified-copy-'));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const registry=configureRecoveryRegistry(path.join(root,'registry')),source=path.join(root,'source.txt'),target=path.join(root,'out','target.txt');
 await fs.writeFile(source,'original');return {root,registry,source,target,item:{source,target,action:'copy'}};
}
test('ordinary copy publishes an exact no-clobber independent file and retains stage until recorded',async t=>{
 const f=await fixture(t),result=await execute(f.item);
 assert.equal(await fs.readFile(f.source,'utf8'),'original');assert.equal(await fs.readFile(f.target,'utf8'),'original');
 assert.notEqual((await fs.stat(f.source,{bigint:true})).ino,(await fs.stat(f.target,{bigint:true})).ino);
 const info=result.copyRecovery;assert.ok(info.id);
 const before=await inspectRecoveryTransaction(info.id);assert.equal(before.operation,'verified-copy');assert.equal(before.phase,'target-installed');assert.equal(before.locations.staged.status,'present');
 await finalizeVerifiedCopy(result);await assert.rejects(fs.lstat(info.root),{code:'ENOENT'});
 const after=await inspectRecoveryTransaction(info.id);assert.equal(after.phase,'completed');assert.equal(after.status,'completed-recorded');
});
test('a rival final filename arriving during install is preserved, never truncated',async t=>{
 const f=await fixture(t),link=filesystem.link;
 const mock=t.mock.method(filesystem,'link',async(from,to)=>{if(to===f.target)await fs.writeFile(to,'rival',{flag:'wx'});return link(from,to);});
 await assert.rejects(execute(f.item),{code:'EEXIST'});
 assert.equal(await fs.readFile(f.source,'utf8'),'original');assert.equal(await fs.readFile(f.target,'utf8'),'rival');assert.equal(mock.mock.calls.length,1);
});
test('a rival incoming stage before copy receives no bytes and recovery is retained',async t=>{
 const f=await fixture(t),write=filesystem.writeFile;let staged;
 t.mock.method(filesystem,'writeFile',async(file,data,options)=>{const result=await write(file,data,options);if(path.basename(file)==='RECOVERY.json'){staged=path.join(path.dirname(file),'incoming');await fs.writeFile(staged,'staging rival',{flag:'wx'});}return result;});
 await assert.rejects(execute(f.item),{code:'SOURCE_CLEANUP_FAILED'});
 assert.equal(await fs.readFile(staged,'utf8'),'staging rival');assert.equal(await fs.readFile(f.source,'utf8'),'original');await assert.rejects(fs.lstat(f.target),{code:'ENOENT'});
});
test('a target changed just after install is not removed and recovery remains visible',async t=>{
 const f=await fixture(t);let recovery;
 await assert.rejects(execute(f.item,null,null,undefined,async()=>{await fs.unlink(f.target);await fs.writeFile(f.target,'rival');return 'wrong';}),error=>{recovery=error.retainedTarget;return error.code==='SOURCE_CLEANUP_FAILED';});
 assert.equal(await fs.readFile(f.target,'utf8'),'rival');assert.equal(await fs.readFile(f.source,'utf8'),'original');assert.equal(await fs.readFile(path.join(recovery,'incoming'),'utf8'),'original');
 const id=path.basename(recovery).slice('.shinian-verified-copy-'.length),report=await inspectRecoveryTransaction(id);assert.equal(report.phase,'recovery-required');assert.ok(report.copyCandidates.some(c=>c.key==='staged'));
 const output=path.join(f.root,'export');await fs.mkdir(output);
 const prepared=await prepareRecoveryCopy(id,'staged',output);const result=await confirmRecoveryCopy(prepared.token);assert.equal(await fs.readFile(result.file,'utf8'),'original');
});
test('an existing linked destination parent is blocked before writing outside the intended path',async t=>{
 const f=await fixture(t);const outside=path.join(f.root,'outside');await fs.mkdir(outside);await fs.symlink(outside,path.dirname(f.target),process.platform==='win32'?'junction':'dir');
 await assert.rejects(execute(f.item),{code:'FILE_CHANGED'});assert.deepEqual(await fs.readdir(outside),[]);assert.equal(await fs.readFile(f.source,'utf8'),'original');
});
test('source changed during proof validation leaves the public target absent',async t=>{
 const f=await fixture(t);let n=0;
 await assert.rejects(execute(f.item,async()=>{if(++n===2)await fs.writeFile(f.source,'new revision');}),{code:'FILE_CHANGED'});
 assert.equal(await fs.readFile(f.source,'utf8'),'new revision');await assert.rejects(fs.lstat(f.target),{code:'ENOENT'});
});
