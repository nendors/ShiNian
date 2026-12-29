'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const actual=require('../../src/main/filesystem'),quarantine=require('../../src/main/private-quarantine');
const {executeNativeCrossVolumeMove,PUBLICATION}=require('../../src/main/native-cross-volume');
const {finalizeVerifiedCopy}=require('../../src/main/verified-copy'),{configureRecoveryRegistry,inspectRecoveryTransaction,listRecoveryTransactions}=require('../../src/main/recovery-registry');
// Windows hosted runners may already have a separate workspace volume.
// Prove the volume identity differs before choosing that writable fixture
// directory; no virtual disk mount, user directory or administrator action.
function existingWindowsFixtureRoot(){if(process.platform!=='win32')return null;try{const native=require('node:fs'),a=native.statSync(os.tmpdir(),{bigint:true}),b=native.statSync(process.cwd(),{bigint:true});return a.dev!==b.dev&&b.isDirectory()?process.cwd():null;}catch{return null;}}
const configuredRoot=process.env.HAZEL_CROSS_VOLUME_TEST_ROOT||existingWindowsFixtureRoot();
async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-cross-native-')),targetRoot=await fs.mkdtemp(path.join(configuredRoot,'native-publish-'));
 t.after(async()=>{await fs.rm(root,{recursive:true,force:true,maxRetries:6,retryDelay:100});await fs.rm(targetRoot,{recursive:true,force:true,maxRetries:6,retryDelay:100});});
 const source=path.join(root,'原件 % #.txt'),target=path.join(targetRoot,'归档 % #.txt'),restore=path.join(root,'restore');
 await fs.writeFile(source,'cross volume exact bytes');await fs.mkdir(restore);
 const stat=await actual.lstat(source),dst=await actual.lstat(targetRoot);assert.notEqual(stat.devExact,dst.devExact,'fixture must actually cross volumes');
 const registry=configureRecoveryRegistry(path.join(root,'registry')),operations=[];
 const residentCheck=async files=>{for(const f of files){const st=await fs.lstat(f);assert.ok(st.isFile()||st.isDirectory());}};
 const moveExclusive=async(a,b)=>{operations.push([a,b]);assert.equal((await actual.lstat(a)).devExact,(await actual.lstat(path.dirname(b))).devExact);return quarantine.moveExclusive(a,b);};
 const item={source,target,action:'move',conflictPolicy:'skip'};
 return {root,targetRoot,source,target,stat,item,registry,restore,operations,residentCheck,moveExclusive};
}
const opts=(f,extra={})=>({residentCheck:f.residentCheck,moveExclusive:f.moveExclusive,...extra}),read=p=>fs.readFile(p,'utf8');
const cross={skip:!configuredRoot};
test('actual separate-volume native publication retains private original, one target link, durable journal and recovery export',cross,async t=>{
 const f=await fixture(t);const unlink=actual.unlink,link=actual.link;
 t.mock.method(actual,'unlink',async(file,...args)=>{assert.notEqual(file,f.source);assert.notEqual(file,f.target);return unlink(file,...args);});
 t.mock.method(actual,'link',async()=>assert.fail('normal native publication must not use hardlink'));
 const notifications=new Set(),watcher=require('node:fs').watch(f.targetRoot,(event,name)=>{if(name)notifications.add(String(name));});t.after(()=>watcher.close());
 const item=await executeNativeCrossVolumeMove(f.item,f.stat,null,null,()=>{},()=>actual.fingerprint(f.target),opts(f));
 assert.equal(f.operations.length,2);const d=item.copyRecovery;assert.equal(d.nativePublication,PUBLICATION);assert.equal(item.nativeCrossVolumeMove,true);assert.equal(item.fastMove,undefined);
 assert.equal(await read(f.target),'cross volume exact bytes');assert.equal(await read(d.quarantined),'cross volume exact bytes');
 assert.equal((await actual.lstat(f.target)).nlink,1);assert.equal((await actual.lstat(f.target)).inoExact,d.stagedProof.inoExact);assert.equal((await actual.lstat(d.quarantined)).inoExact,f.stat.inoExact);
 assert.notEqual(d.targetProof.devExact,d.quarantinedProof.devExact);await assert.rejects(fs.stat(f.source),{code:'ENOENT'});await assert.rejects(fs.stat(path.join(d.root,'incoming')),{code:'ENOENT'});
 const recovered=await inspectRecoveryTransaction(d.id);assert.equal(recovered.operation,'verified-move');assert.equal(recovered.nativePublication,true);assert.equal(recovered.phase,'source-cleanup-finished');assert.equal(recovered.status,'both-preserved');
 const plan=await f.registry.prepareCopy(d.id,'quarantined',f.restore);await f.registry.confirmCopy(plan.token);
 assert.equal(await read(path.join(f.restore,path.basename(f.target))),'cross volume exact bytes');
 const deadline=Date.now()+6000;while(!notifications.has(path.basename(f.target))&&Date.now()<deadline)await new Promise(r=>setTimeout(r,25));assert.ok(notifications.has(path.basename(f.target)));
 assert.equal((await finalizeVerifiedCopy(item)).complete,true);assert.equal((await inspectRecoveryTransaction(d.id)).phase,'completed');await assert.rejects(fs.stat(d.root),{code:'ENOENT'});await assert.rejects(fs.stat(d.sourceRoot),{code:'ENOENT'});assert.equal(await read(f.target),'cross volume exact bytes');
 console.log('REAL CROSS VOLUME NATIVE PUBLICATION AND RECOVERY PASS');
});
test('target competitor during native stage publication keeps all exact content without isolating public source',cross,async t=>{
 const f=await fixture(t);let calls=0;
 const move=async(a,b)=>{calls++;await fs.writeFile(b,'destination competitor',{flag:'wx'});return quarantine.moveExclusive(a,b);};
 await assert.rejects(executeNativeCrossVolumeMove(f.item,f.stat,null,null,()=>{},null,opts(f,{moveExclusive:move})),{code:'SOURCE_CLEANUP_FAILED'});
 assert.equal(calls,1);assert.equal(await read(f.source),'cross volume exact bytes');assert.equal(await read(f.target),'destination competitor');
 const tx=(await listRecoveryTransactions()).transactions.find(x=>x.nativePublication);assert.equal(tx.phase,'recovery-required');assert.equal(await read(tx.locations.staged.file),'cross volume exact bytes');assert.equal(tx.locations.quarantined.status,'missing');
});
test('response lost after actual target rename is verified once; failed source isolation preserves public original and target',cross,async t=>{
 const f=await fixture(t);let calls=0;
 const move=async(a,b)=>{calls++;if(calls===1){await quarantine.moveExclusive(a,b);throw Error('lost completed response');}throw Error('source locked');};
 await assert.rejects(executeNativeCrossVolumeMove(f.item,f.stat,null,null,()=>{},null,opts(f,{moveExclusive:move})),{code:'SOURCE_CLEANUP_FAILED'});
 assert.equal(calls,2);assert.equal(await read(f.target),'cross volume exact bytes');assert.equal(await read(f.source),'cross volume exact bytes');
 const tx=(await listRecoveryTransactions()).transactions.find(x=>x.nativePublication);assert.equal(tx.phase,'recovery-required');assert.equal(tx.locations.target.status,'present');assert.equal(tx.locations.source.status,'present');
});
test('history/target changed and new protected roots preserve privately isolated original',cross,async t=>{
 const f=await fixture(t),item=await executeNativeCrossVolumeMove(f.item,f.stat,null,null,()=>{},null,opts(f)),d=item.copyRecovery;
 const protection=await finalizeVerifiedCopy(item,{protectedRoots:()=>[f.targetRoot]});assert.equal(protection.complete,false);assert.equal(await read(d.quarantined),'cross volume exact bytes');
 await fs.writeFile(f.target,'user edited target');const edited=await finalizeVerifiedCopy(item);assert.equal(edited.complete,false);assert.equal(await read(d.quarantined),'cross volume exact bytes');assert.equal(await read(f.target),'user edited target');
});
test('Windows actual production cross-volume organizer no hardlink publication and ADS retention',{skip:process.platform!=='win32'||!configuredRoot},async t=>{
 const f=await fixture(t);await fs.writeFile(f.source+':shinian-native','stream bytes');const fp=await actual.fingerprint(f.source);
 const result=await require('../../src/main/organizer').execute(f.item,null,null,()=>{},()=>actual.fingerprint(f.target),null,false,{protectedRoots:()=>[]});
 assert.equal(result.copyRecovery?.nativePublication,PUBLICATION);assert.equal(result.nativeCrossVolumeMove,true);assert.equal(await fs.readFile(f.target+':shinian-native','utf8'),'stream bytes');assert.equal(await actual.fingerprint(f.target),fp);assert.equal((await actual.lstat(f.target)).nlink,1);
 assert.equal((await finalizeVerifiedCopy(result)).complete,true);console.log('REAL WINDOWS CROSS VOLUME ORGANIZER NATIVE PUBLICATION PASS');
});
test('verified-move native publication is explicit in journal; malformed mode is rejected',async t=>{
 const {validateRecord,journalMatches}=require('../../src/main/recovery-format'),id=require('node:crypto').randomUUID(),root=path.join(os.tmpdir(),'.shinian-verified-move-'+id),sourceRoot=path.join(os.tmpdir(),'.shinian-verified-move-source-'+id);
 const src=path.join(os.tmpdir(),'cross-source'),target=path.join(os.tmpdir(),'cross-target'),base={version:1,id,createdAt:new Date().toISOString(),operation:'verified-move',root,sourceRoot,source:src,target,staged:path.join(root,'incoming'),quarantined:path.join(sourceRoot,'original'),journal:path.join(root,'RECOVERY.json'),sourceProof:{kind:'file',dev:2,ino:3,devExact:'2',inoExact:'3',size:5,mtimeMs:9,ctimeMs:10}};
 const r=validateRecord({...base,publication:PUBLICATION});const manifest={...r,version:2,transactionId:id};assert.equal(journalMatches(r,manifest),true);assert.equal(journalMatches(r,{...manifest,publication:undefined}),false);assert.throws(()=>validateRecord({...base,publication:'unknown'}));
});

test('source replaced during staging never publishes independent copy or deletes replacement',cross,async t=>{
 const f=await fixture(t),fingerprint=actual.fingerprint;let staged=null;
 t.mock.method(actual,'fingerprint',async(file,...args)=>{if(path.basename(file)==='incoming'&&!staged){staged=file;await fs.rename(f.source,path.join(f.root,'original-elsewhere'));await fs.writeFile(f.source,'other source revision',{flag:'wx'});}return fingerprint(file,...args);});
 await assert.rejects(executeNativeCrossVolumeMove(f.item,f.stat,null,null,()=>{},null,opts(f)),{code:'SOURCE_CLEANUP_FAILED'});
 assert.equal(f.operations.length,0);assert.equal(await read(f.source),'other source revision');assert.equal(await read(staged),'cross volume exact bytes');await assert.rejects(fs.stat(f.target),{code:'ENOENT'});
});
test('target replacement after publication before source isolation preserves both source and competitor',cross,async t=>{
 const f=await fixture(t),callback=async()=>{await fs.rename(f.target,path.join(f.targetRoot,'copied-predecessor'));await fs.writeFile(f.target,'new target revision',{flag:'wx'});return actual.fingerprint(path.join(f.targetRoot,'copied-predecessor'));};
 await assert.rejects(executeNativeCrossVolumeMove(f.item,f.stat,null,null,()=>{},callback,opts(f)),{code:'SOURCE_CLEANUP_FAILED'});
 assert.equal(f.operations.length,1);assert.equal(await read(f.source),'cross volume exact bytes');assert.equal(await read(f.target),'new target revision');
});
