'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const actual=require('../../src/main/filesystem'),quarantine=require('../../src/main/private-quarantine');
const {executeNativeMove,nativeEligible}=require('../../src/main/native-move');
const {finalizeVerifiedCopy}=require('../../src/main/verified-copy');
const {configureRecoveryRegistry,inspectRecoveryTransaction,listRecoveryTransactions}=require('../../src/main/recovery-registry');
async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-native-move-'));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:6,retryDelay:100}));
 const from=path.join(root,'from'),to=path.join(root,'to'),restore=path.join(root,'recover');await Promise.all([fs.mkdir(from),fs.mkdir(to),fs.mkdir(restore)]);
 const source=path.join(from,'资料 # %.txt'),target=path.join(to,'归档 # %.txt');await fs.writeFile(source,'actual-original');
 const registry=configureRecoveryRegistry(path.join(root,'private'));
 const stat=await actual.lstat(source),item={action:'move',conflictPolicy:'skip',source,target};
 // Genuine platform no-replace move, not a mocked filesystem; Windows
 // stricter native primitive and residency are independently gated before
 // production can enable this path.
 const residentCheck=async files=>{for(const file of files){const s=await fs.lstat(file);assert.ok(s.isDirectory()||s.isFile());}};
 let count=0;
 const moveExclusive=async(a,b)=>{count++;await quarantine.moveExclusive(a,b);};
 return {root,source,target,restore,stat,item,registry,residentCheck,moveExclusive,moveCount:()=>count};
}
const options=(f,replace={})=>({residentCheck:f.residentCheck,moveExclusive:f.moveExclusive,...replace});
test('native move durable real exclusive rename preserves original inode and verified independent backup',async t=>{
 const f=await fixture(t),original=await fs.readFile(f.source),identity=f.stat;
 const result=await executeNativeMove(f.item,f.stat,null,null,options(f));assert.equal(f.moveCount(),1);
 await assert.rejects(fs.lstat(f.source),{code:'ENOENT'});const stat=await actual.lstat(f.target);assert.equal(stat.inoExact,identity.inoExact);assert.equal(stat.devExact,identity.devExact);assert.equal(stat.nlink,1);
 assert.deepEqual(await fs.readFile(f.target),original);assert.equal(result.copyRecovery.nativeMove,true);
 const id=result.copyRecovery.id,recovered=await inspectRecoveryTransaction(id);
 assert.equal(recovered.operation,'native-move');assert.equal(recovered.locations.target.comparison,'identity-and-metadata-same');assert.equal(recovered.locations.quarantined.status,'present');assert.equal(await fs.readFile(recovered.locations.quarantined.file,'utf8'),'actual-original');assert.notEqual((await actual.lstat(recovered.locations.quarantined.file)).inoExact,identity.inoExact);
 assert.ok(recovered.copyCandidates.some(c=>c.key==='target'&&c.verification==='historical-fingerprint-required'));
 const plan=await f.registry.prepareCopy(id,'target',f.restore);assert.equal(plan.historicalStatus,'historical-content-matches');const copied=await f.registry.confirmCopy(plan.token);assert.ok(copied);assert.deepEqual(await fs.readFile(path.join(f.restore,path.basename(f.source))),original);
 const finalized=await finalizeVerifiedCopy(result);assert.equal(finalized.complete,false);assert.equal(finalized.moved,true);assert.equal(finalized.custodyRetained,true);assert.equal((await inspectRecoveryTransaction(id)).phase,'custody-retained');assert.deepEqual(await fs.readFile(result.copyRecovery.quarantined),original);assert.notEqual((await actual.lstat(result.copyRecovery.quarantined)).inoExact,stat.inoExact);
 assert.deepEqual(await fs.readFile(f.target),original);assert.equal((await actual.lstat(f.target)).nlink,1);
});
test('collision before stage leaves original; collision after stage preserves candidate and unrelated target',async t=>{
 const f=await fixture(t);await fs.writeFile(f.target,'existing');
 await assert.rejects(executeNativeMove(f.item,f.stat,null,null,options(f)),/占用/);assert.equal(f.moveCount(),0);assert.equal(await fs.readFile(f.source,'utf8'),'actual-original');await fs.unlink(f.target);
 let count=0;const move=async(a,b)=>{if(++count===1)await fs.writeFile(f.target,'new competitor');return quarantine.moveExclusive(a,b);};
 await assert.rejects(executeNativeMove(f.item,f.stat,null,null,options(f,{moveExclusive:move})),/保留原件/);
 assert.equal(await fs.readFile(f.target,'utf8'),'new competitor');
 const registration=(await listRecoveryTransactions()).transactions.find(x=>x.operation==='native-move');assert.equal(registration.locations.quarantined.status,'present');
 assert.equal(await fs.readFile(registration.locations.quarantined.file,'utf8'),'actual-original');
 assert.ok(registration.copyCandidates.some(c=>c.key==='quarantined'));assert.ok(!registration.copyCandidates.some(c=>c.key==='target'));
});
test('response loss after actual move is verified and never repeats a rename',async t=>{
 const f=await fixture(t);let count=0;
 const move=async(a,b)=>{count++;await quarantine.moveExclusive(a,b);throw Error('injected response loss');};
 const r=await executeNativeMove(f.item,f.stat,null,null,options(f,{moveExclusive:move}));assert.equal(count,1);assert.match(r.cleanupWarning,/响应异常/);const finalized=await finalizeVerifiedCopy(r);assert.equal(finalized.complete,false);assert.equal(finalized.moved,true);assert.equal(finalized.custodyRetained,true);assert.equal((await inspectRecoveryTransaction(r.copyRecovery.id)).phase,'custody-retained');assert.equal(count,1);assert.equal(await fs.readFile(r.copyRecovery.quarantined,'utf8'),'actual-original');assert.equal(await fs.readFile(f.target,'utf8'),'actual-original');
});
test('target modified before history cleanup retains transaction and does not remove edited target',async t=>{
 const f=await fixture(t),r=await executeNativeMove(f.item,f.stat,null,null,options(f));
 await fs.writeFile(f.target,'user edit');const cleanup=await finalizeVerifiedCopy(r);assert.equal(cleanup.complete,false);assert.equal(await fs.readFile(f.target,'utf8'),'user edit');assert.equal((await inspectRecoveryTransaction(r.copyRecovery.id)).phase,'cleanup-pending');
});
test('no native transaction on linked, protected, overwrite, or unverified paths',async t=>{
 const f=await fixture(t);assert.equal(nativeEligible(f.item,f.stat,[path.dirname(f.source)]),false);
 assert.equal(nativeEligible({...f.item,conflictPolicy:'overwrite'},f.stat),false);
 await fs.link(f.source,path.join(path.dirname(f.source),'alias.txt'));const current=await actual.lstat(f.source);
 assert.equal(nativeEligible(f.item,current),false);await assert.rejects(executeNativeMove(f.item,current,null,null,options(f)),/前置/);
 assert.equal(f.moveCount(),0);
});
test('actual Windows production organizer chooses strict no-link NTFS move and emits new target name',{skip:process.platform!=='win32'},async t=>{
 const f=await fixture(t),{execute}=require('../../src/main/organizer');
 await fs.writeFile(f.source+':shinian-native','ADS preserved');
 const original=await actual.lstat(f.source),fp=await actual.fingerprint(f.source);
 const notifications=new Set(),watcher=require('node:fs').watch(path.dirname(f.target),(event,filename)=>{if(filename)notifications.add(String(filename));});t.after(()=>watcher.close());
 // Allow the native watcher to start, then exercise actual organizer path
 // with explicit policy. A file watcher is not proof of Everything's index.
 await new Promise(r=>setTimeout(r,150));
 const item=await execute(f.item,null,null,()=>{},()=>actual.fingerprint(f.target),null,false,{protectedRoots:()=>[]});
 assert.equal(item.copyRecovery?.nativeMove,true);assert.equal(item.fastMove,true);assert.equal(item.undoFingerprint,fp);
 const after=await actual.lstat(f.target);assert.equal(after.inoExact,original.inoExact);assert.equal(after.devExact,original.devExact);assert.equal(after.nlink,1);
 assert.equal(await fs.readFile(f.target+':shinian-native','utf8'),'ADS preserved');assert.equal(await actual.fingerprint(f.target),fp);const retained=await finalizeVerifiedCopy(item);assert.equal(retained.complete,false,JSON.stringify(retained));assert.equal(retained.custodyRetained,true,JSON.stringify(retained));assert.equal(await actual.fingerprint(item.copyRecovery.quarantined),fp);assert.notEqual((await actual.lstat(item.copyRecovery.quarantined)).inoExact,after.inoExact);assert.equal(await fs.readFile(item.copyRecovery.quarantined+':shinian-native','utf8'),'ADS preserved');
 const deadline=Date.now()+6000;while(!notifications.has(path.basename(f.target))&&Date.now()<deadline)await new Promise(r=>setTimeout(r,50));
 assert.ok(notifications.has(path.basename(f.target)),'real Windows target-directory notification missing');
 console.log('REAL WINDOWS ORGANIZER STRICT NATIVE MOVE AND TARGET EVENT PASS');
});
test('native movement registration required, invalid source and target mapping refused',async t=>{
 const f=await fixture(t);configureRecoveryRegistry(path.join(f.root,'not-a-directory'));await fs.writeFile(path.join(f.root,'not-a-directory'),'registry blocked');
 await assert.rejects(executeNativeMove(f.item,f.stat,null,null,options(f)),/保留原件/);
 assert.equal(f.moveCount(),0);assert.equal(await fs.readFile(f.source,'utf8'),'actual-original');await assert.rejects(fs.stat(f.target),{code:'ENOENT'});
});
test('source replacement after independent backup keeps both the original content and new source',async t=>{
 const f=await fixture(t),fingerprint=actual.fingerprint;let backupPath;
 t.mock.method(actual,'fingerprint',async(file,...args)=>{
  if(path.basename(file)==='original'&&file.includes('.shinian-verified-move-native-')&&!backupPath){
   backupPath=file;await fs.rename(f.source,path.join(f.root,'independent-original'));await fs.writeFile(f.source,'replacement from a different writer');
  }
  return fingerprint(file,...args);
 });
 await assert.rejects(executeNativeMove(f.item,f.stat,null,null,options(f)),/保留原件/);
 assert.equal(f.moveCount(),0);assert.equal(await fs.readFile(f.source,'utf8'),'replacement from a different writer');assert.equal(await fs.readFile(backupPath,'utf8'),'actual-original');await assert.rejects(fs.stat(f.target),{code:'ENOENT'});
 const record=(await listRecoveryTransactions()).transactions.find(x=>x.operation==='native-move');assert.equal(record.locations.source.comparison,'identity-different');assert.ok(record.copyCandidates.some(c=>c.key==='quarantined'));
});
test('independent backup survives original target edit, and can be safely exported after history interruption',async t=>{
 const f=await fixture(t),r=await executeNativeMove(f.item,f.stat,null,null,options(f));const backup=r.copyRecovery.quarantined;
 await fs.writeFile(f.target,'new content after movement');assert.equal((await finalizeVerifiedCopy(r)).complete,false);
 assert.equal(await fs.readFile(backup,'utf8'),'actual-original');const plan=await f.registry.prepareCopy(r.copyRecovery.id,'quarantined',f.restore);assert.equal(plan.historicalStatus,'historical-content-matches');
 await f.registry.confirmCopy(plan.token);assert.equal(await fs.readFile(path.join(f.restore,path.basename(f.source)),'utf8'),'actual-original');assert.equal(await fs.readFile(f.target,'utf8'),'new content after movement');
});

test('new sync protection before historical cleanup preserves independent recovery copy',async t=>{
 const f=await fixture(t),r=await executeNativeMove(f.item,f.stat,null,null,options(f));
 const result=await finalizeVerifiedCopy(r,{protectedRoots:()=>[path.dirname(f.target)]});
 assert.equal(result.complete,false);assert.match(result.reason,/同步位置变化/);
 assert.equal(await fs.readFile(f.target,'utf8'),'actual-original');assert.equal(await fs.readFile(r.copyRecovery.quarantined,'utf8'),'actual-original');
 assert.equal((await inspectRecoveryTransaction(r.copyRecovery.id)).phase,'cleanup-pending');
});

test('native independent recovery survives public deletion in final private retirement window',async t=>{
 const f=await fixture(t),r=await executeNativeMove(f.item,f.stat,null,null,options(f));const backup=r.copyRecovery.quarantined;
 const h=await fs.open(path.join(f.root,'history.json'),'wx');try{await h.writeFile(JSON.stringify(r));await h.sync();}finally{await h.close();}
 const unlink=actual.unlink;let hit=false;
 t.mock.method(actual,'unlink',async(file,...args)=>{if(file===backup){hit=true;await fs.unlink(f.target);}return unlink(file,...args);});
 const result=await finalizeVerifiedCopy(r);console.log('native retirement evidence',JSON.stringify({complete:result.complete,hit,targetPresent:await fs.access(f.target).then(()=>true,()=>false),backupPresent:await fs.access(backup).then(()=>true,()=>false)}));assert.equal(result.complete,false);assert.equal(await fs.readFile(backup,'utf8'),'actual-original');assert.equal(hit,false);
});

test('admitted native backup capacity remains charged and changed backup is not exported as original',async t=>{
 const f=await fixture(t),r=await executeNativeMove(f.item,f.stat,null,null,options(f)),d=r.copyRecovery;
 const result=await finalizeVerifiedCopy(r);assert.equal(result.custodyRetained,true);assert.equal(result.complete,false);
 assert.equal((await inspectRecoveryTransaction(d.id)).phase,'custody-retained');
 const ledger=new (require('node:sqlite').DatabaseSync)(path.join(f.root,'private','.move-custody-capacity.sqlite'),{readOnly:true});
 assert.equal(ledger.prepare('SELECT bytes FROM reservations WHERE id=?').get(d.id).bytes,d.custodyBytes);ledger.close();
 await fs.appendFile(d.quarantined,'changed backup');
 await assert.rejects(f.registry.prepareCopy(d.id,'quarantined',f.restore),/身份或元数据已改变/);
 const source=path.join(path.dirname(f.source),'next.txt'),target=path.join(path.dirname(f.target),'next.txt');await fs.writeFile(source,'next source');
 await assert.rejects(executeNativeMove({...f.item,source,target},await actual.lstat(source),null,null,options(f)),{code:'MOVE_CUSTODY_CAPACITY'});
 assert.equal(await fs.readFile(source,'utf8'),'next source');await assert.rejects(fs.access(target));assert.equal(await fs.readFile(f.target,'utf8'),'actual-original');
});

test('legacy native backup without custody authorization cannot be retired on successful final checks',async t=>{
 const f=await fixture(t),r=await executeNativeMove(f.item,f.stat,null,null,options(f)),backup=r.copyRecovery.quarantined;
 delete r.copyRecovery.custodyVersion;const result=await finalizeVerifiedCopy(r);assert.equal(result.complete,false);assert.match(result.reason,/旧原生移动/);
 assert.equal(await fs.readFile(backup,'utf8'),'actual-original');assert.equal((await inspectRecoveryTransaction(r.copyRecovery.id)).phase,'cleanup-pending');
});

test('native custody proof survives actual target deletion after final target fingerprint',async t=>{
 const f=await fixture(t),r=await executeNativeMove(f.item,f.stat,null,null,options(f)),fp=actual.fingerprint;let hit=false;
 t.mock.method(actual,'fingerprint',async(file,...args)=>{const hash=await fp(file,...args);if(file===f.target&&!hit){hit=true;await fs.unlink(f.target);}return hash;});
 const done=await finalizeVerifiedCopy(r);assert.equal(done.complete,false);assert.ok(hit);await assert.rejects(fs.access(f.target));
 assert.equal(await fs.readFile(r.copyRecovery.quarantined,'utf8'),'actual-original');
 const plan=await f.registry.prepareCopy(r.copyRecovery.id,'quarantined',f.restore);assert.equal(plan.historicalStatus,'historical-content-matches');await f.registry.confirmCopy(plan.token);
 assert.equal(await fs.readFile(path.join(f.restore,path.basename(f.source)),'utf8'),'actual-original');
});

test('native custody recovery is usable if process loses acknowledgment before stage event',async t=>{
 const f=await fixture(t),mark=f.registry.mark.bind(f.registry);let id;
 t.mock.method(f.registry,'mark',async(i,phase,detail)=>{await mark(i,phase,detail);if(phase==='custody-verified'){id=i;throw Error('durable acknowledgement lost');}});
 await assert.rejects(executeNativeMove(f.item,f.stat,null,null,options(f)),/保留原件/);assert.ok(id);
 assert.equal(await fs.readFile(f.source,'utf8'),'actual-original');await assert.rejects(fs.access(f.target));
 const result=await inspectRecoveryTransaction(id);assert.ok(result.copyCandidates.some(x=>x.key==='quarantined'));
 const plan=await f.registry.prepareCopy(id,'quarantined',f.restore);await f.registry.confirmCopy(plan.token);assert.equal(await fs.readFile(path.join(f.restore,path.basename(f.source)),'utf8'),'actual-original');
});
