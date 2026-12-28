'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),native=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {reviewPresence}=require('../../src/main/review-presence'),{NameReview}=require('../../src/main/name-review'),{VersionReview}=require('../../src/main/version-review');
const {RecoveryRegistry}=require('../../src/main/recovery-registry'),{cleanEmptyArtifacts}=require('../../src/main/recovery-empty-cleanup'),{proofOf}=require('../../src/main/recovery-format'),{lstatExact}=require('../../src/main/exact-stat');
const retry=require('../../src/main/retry-policy');
test('missing candidates leave active queues without destroying historical rows; protected paths stay unknown',async t=>{
 const dir=await native.mkdtemp(path.join(os.tmpdir(),'review-live-'));t.after(()=>native.rm(dir,{recursive:true,force:true}));
 const a=path.join(dir,'未命名.txt'),b=path.join(dir,'未命名(1).txt'),protectedDir=path.join(dir,'protected'),p=path.join(protectedDir,'未命名.txt');
 await native.writeFile(a,'left');await native.writeFile(b,'right');await native.mkdir(protectedDir);
 const history=[{id:'a',target:a},{id:'b',target:b},{id:'p',target:p}];
 const names=new NameReview({history:()=>history,recognizer:null,dataDirectory:path.join(dir,'data'),fileSystem:native,settings:()=>({syncProtectedRoots:[protectedDir]})});
 const versions=new VersionReview({history:()=>history,recognizer:null,fileSystem:native,settings:()=>({syncProtectedRoots:[protectedDir]})});
 assert.equal((await versions.listLive()).total,1);
 await native.unlink(b);
 const ns=await names.listLive(),vs=await versions.listLive();
 assert.equal(ns.missingCount,1);assert.equal(ns.unknownCount,1);assert.equal(ns.items.some(x=>x.id==='b'),false);assert.equal(vs.total,0);assert.equal(history.length,3);
 assert.equal((await reviewPresence(history,{fileSystem:native,roots:[protectedDir]})).entries.length,2);
 await native.writeFile(b,'again');assert.equal((await versions.listLive()).total,1);
});
test('three failed manual pending sources are closed together, but unresolved recoveries and newer/other sources remain',()=>{
 const rows=[{id:'a',source:'/a',verificationPending:true,retryAttempts:3},{id:'a-old',source:'/a',verificationPending:true,retryAttempts:2},{id:'b',source:'/b',verificationPending:true,retryAttempts:4,retainedTarget:'/b-temp'},{id:'c',source:'/c',verificationPending:true,retryAttempts:2}];
 const result=retry.closeRepeated(rows);
 assert.equal(result.closedCount,2);assert.equal(result.sourceCount,1);assert.equal(result.blocked,1);
 assert.equal(result.history[0].retryAfter,null);assert.ok(result.history[1].resolvedAt);assert.equal(result.history[2],rows[2]);assert.equal(result.history[3],rows[3]);assert.equal(rows[0].resolvedAt,undefined);
 assert.deepEqual(retry.manualPending(rows).map(x=>x.id),['c']);
});
async function fixture(t){
 const dir=await native.mkdtemp(path.join(os.tmpdir(),'empty-artifacts-'));t.after(()=>native.rm(dir,{recursive:true,force:true}));
 const source=path.join(dir,'source.txt'),target=path.join(dir,'target.txt'),id=randomUUID(),root=path.join(dir,'.shinian-verified-copy-'+id),journal=path.join(root,'RECOVERY.json'),staged=path.join(root,'incoming'),registryRoot=path.join(dir,'data');
 await native.writeFile(source,'source');await native.writeFile(target,'target');await native.mkdir(root);
 const registry=new RecoveryRegistry(registryRoot);
 await registry.register({id,operation:'verified-copy',source,target,root,journal,staged,sourceProof:proofOf(await lstatExact(source))});
 await native.writeFile(journal,JSON.stringify({version:2,transactionId:id,operation:'verified-copy',source,target,staged}));
 await registry.mark(id,'history-saved');await registry.mark(id,'cleanup-pending');
 return {dir,source,target,id,root,journal,staged,registryRoot,registry};
}
test('clean registered empty artifacts and validated journal without marking a pending transaction complete',async t=>{
 const f=await fixture(t),result=await cleanEmptyArtifacts(f.registryRoot,f.id);
 assert.deepEqual(result.removed,[f.root]);assert.equal(result.unresolved,true);
 await assert.rejects(native.access(f.root));assert.equal(await native.readFile(f.source,'utf8'),'source');assert.equal(await native.readFile(f.target,'utf8'),'target');
 assert.equal((await f.registry.inspect(f.id)).phase,'cleanup-pending');
});
test('refuse temporary file payload, unknown file and protected root without removing journal',async t=>{
 const f=await fixture(t);await native.writeFile(f.staged,'unique bytes');
 await assert.rejects(cleanEmptyArtifacts(f.registryRoot,f.id),/暂存副本/);assert.equal(await native.readFile(f.staged,'utf8'),'unique bytes');await native.unlink(f.staged);
 const foreign=path.join(f.root,'foreign.txt');await native.writeFile(foreign,'foreign');
 await assert.rejects(cleanEmptyArtifacts(f.registryRoot,f.id),/非事务清单/);await native.access(f.journal);await native.unlink(foreign);
 await assert.rejects(cleanEmptyArtifacts(f.registryRoot,f.id,[f.dir]),/同步保护/);await native.access(f.journal);
});
test('recovery preflight reports exact blocker without changing files; confirmation rechecks',async t=>{
 const f=await fixture(t);await native.writeFile(f.staged,'unique bytes');
 const blocked=await f.registry.previewEmpty(f.id,[]);assert.equal(blocked.eligible,false);assert.match(blocked.reason,/暂存副本仍存在/);assert.ok(blocked.reason.includes(f.staged));assert.equal(await native.readFile(f.staged,'utf8'),'unique bytes');await native.access(f.journal);
 await native.unlink(f.staged);const preview=await f.registry.previewEmpty(f.id,[]);assert.equal(preview.eligible,true);assert.deepEqual(preview.folders,[f.root]);await native.access(f.journal);
 await native.writeFile(f.staged,'new data');await assert.rejects(f.registry.cleanupEmpty(f.id,[]),/暂存副本仍存在/);assert.equal(await native.readFile(f.staged,'utf8'),'new data');await native.access(f.journal);await native.unlink(f.staged);
 assert.equal((await f.registry.previewEmpty(f.id,[f.dir])).eligible,false);assert.deepEqual((await f.registry.cleanupEmpty(f.id,[])).removed,[f.root]);assert.equal(await native.readFile(f.source,'utf8'),'source');assert.equal(await native.readFile(f.target,'utf8'),'target');assert.equal((await f.registry.previewEmpty(f.id,[])).eligible,false);assert.equal((await f.registry.inspect(f.id)).phase,'cleanup-pending');
});

test('dismissal of missing artifacts preserves registration, refuses uncertainty and resurfaces when a file returns',async t=>{
 const f=await fixture(t);
 await native.unlink(f.target);
 await assert.rejects(f.registry.dismissAbsent(f.id,[]),/仍存在/);
 await cleanEmptyArtifacts(f.registryRoot,f.id);
 await assert.rejects(f.registry.dismissAbsent(f.id,[f.dir]),/同步保护/);
 const result=await f.registry.dismissAbsent(f.id,[]);
 assert.equal(result.historyPreserved,true);
 assert.equal((await f.registry.inspect(f.id)).phase,'cleanup-pending');
 assert.equal(await native.readFile(f.source,'utf8'),'source');
 assert.equal((await f.registry.list()).transactions.some(x=>x.id===f.id),false);
 const record=(await f.registry.list({includeDismissed:true})).transactions.find(x=>x.id===f.id);
 assert.ok(record?.dismissed);
 await native.writeFile(f.target,'restored');
 assert.equal((await f.registry.list()).transactions.some(x=>x.id===f.id),true);
 assert.equal(await native.readFile(f.target,'utf8'),'restored');
});
