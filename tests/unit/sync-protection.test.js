const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {processPathsNow}=require('../../src/main/pipeline'),{DateNormalizer}=require('../../src/main/dates-service'),{DuplicateIndex}=require('../../src/main/duplicate-index-service'),{configureRecoveryRegistry,inspectRecoveryTransaction}=require('../../src/main/recovery-registry'),{findOnlineOnly}=require('../../src/main/cloud-files'),{normalizeRoots,pathPolicy,intersectsProtected}=require('../../src/main/sync-protection'),filesystem=require('../../src/main/filesystem');
async function fixture(t){
 const base=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'shinian-sync-'))),root=path.join(base,'Synology Drive'),source=path.join(base,'local.txt');await fs.mkdir(root);await fs.writeFile(source,'verified file content');
 const dates=new DateNormalizer(),index=new DuplicateIndex(path.join(base,'index.sqlite')),reg=configureRecoveryRegistry(path.join(base,'registry'));t.after(async()=>{await dates.close();await index.close();await fs.rm(base,{recursive:true,force:true});});
 const config={destination:root,syncProtectedRoots:[root],rules:[],history:[],watches:[],datePolicy:{enabled:false}};
 let duplicateCalls=0;const oldCheck=index.check.bind(index);index.check=(...a)=>{duplicateCalls++;return oldCheck(...a);};
 let trashCalls=0;
 const run=(sources=[source],preview=false)=>processPathsNow({paths:sources,preview,rules:false,configStore:{config,save:async()=>{}},dateNormalizer:dates,duplicateIndex:index,reportProgress:()=>{},currentTask:{id:'sync-test',label:'sync'},broadcast:()=>{},trash:async()=>{trashCalls++;throw Error('must not trash');},cloudCheck:async()=>new Set()});
 return {base,root,source,run,config,reg,duplicateCalls:()=>duplicateCalls,trashCalls:()=>trashCalls};
}
test('confirmed protected target stages outside sync root, locally verifies and publishes copy, retains original, prevents repeat',async t=>{
 const f=await fixture(t);
 const preview=(await f.run([f.source],true))[0];
 assert.equal(preview.action,'copy');assert.equal(preview.syncProtection.remoteStatus,'unverified');assert.equal(f.duplicateCalls(),0);
 const item=(await f.run())[0];
 assert.equal(item.error,undefined);assert.equal(item.action,'copy');assert.equal(item.syncProtection.sourceRetained,true);
 assert.equal(await fs.readFile(item.target,'utf8'),'verified file content');assert.equal(await fs.readFile(f.source,'utf8'),'verified file content');
 assert.equal(path.dirname(item.syncProtection.stageRoot),f.base);await assert.rejects(fs.access(item.syncProtection.stageRoot));
 const tx=await inspectRecoveryTransaction(item.syncProtection.transactionId);assert.equal(tx.status,'completed-recorded');assert.equal(tx.remoteStatus,'unverified');
 const second=(await f.run())[0];assert.match(second.skipped,/已完成本地同步安全归档/);assert.equal(f.trashCalls(),0);assert.equal(f.duplicateCalls(),0);
 // Legacy pre-exact identity history is conservatively recognized and must not make another copy.
 const saved=f.config.history.find(h=>h.id===item.id);saved.syncProtection.sourceRevision=require('../../src/shared/file-signature').legacySignature(await filesystem.lstat(f.source));const legacy=(await f.run())[0];assert.match(legacy.skipped,/已完成本地同步安全归档/);
});
test('protected target competing file at installation is never overwritten; stage registration remains inspectable',async t=>{
 const f=await fixture(t),target=(await f.run([f.source],true))[0].target,link=filesystem.link;
 t.mock.method(filesystem,'link',async(from,to)=>{if(to===target)await fs.writeFile(to,'remote contender',{flag:'wx'});return link(from,to);});
 const item=(await f.run())[0];assert.ok(item.retainedTarget);
 assert.equal(await fs.readFile(target,'utf8'),'remote contender');assert.equal(await fs.readFile(f.source,'utf8'),'verified file content');
 const entries=(await f.reg.list()).transactions;assert.equal(entries.length,1);assert.equal(entries[0].operation,'sync-archive');
 assert.equal(await fs.readFile(path.join(item.retainedTarget,'incoming'),'utf8'),'verified file content');
});
test('protected source/conflict and provider working paths are not opened or processed',async t=>{
 const f=await fixture(t),conflict=path.join(f.root,'report conflict 2026-12-25.txt'),work=path.join(f.root,'.SynologyWorkingDirectory');await fs.mkdir(work);const internal=path.join(work,'temp.bin');await fs.writeFile(conflict,'keep A');await fs.writeFile(internal,'keep B');
 const results=await f.run([conflict,internal]);
 assert.ok(results.every(x=>x.skipped));assert.equal(f.duplicateCalls(),0);assert.equal(await fs.readFile(conflict,'utf8'),'keep A');assert.equal(await fs.readFile(internal,'utf8'),'keep B');
 assert.equal(pathPolicy(conflict,[f.root]).kind,'conflict');assert.ok(intersectsProtected(f.base,[f.root]));
 assert.deepEqual(normalizeRoots([f.root,path.join(f.root,'child')]),[f.root]);
});
test('explicit protected root residency detection fails closed; legacy OneDrive probe failure stays unchanged',async()=>{
 const root=path.resolve('sync-local'),file=path.join(root,'file.txt'),other=path.resolve('other.txt');
 const failed=await findOnlineOnly([file,other],{platform:'win32',roots:[],strictRoots:[root],read:async()=>{throw Error('probe failure')}});
 assert.deepEqual([...failed],[file]);
 const unknown=await findOnlineOnly([file],{platform:'win32',roots:[],strictRoots:[root],read:async()=>[0]});assert.deepEqual([...unknown],[file]);
 const pinned=await findOnlineOnly([file],{platform:'win32',roots:[],strictRoots:[root],read:async()=>[32]});assert.equal(pinned.size,0);
 const old=await findOnlineOnly([file],{platform:'win32',roots:[root],read:async()=>{throw Error('failure')}});assert.equal(old.size,0);
 const otherPlatform=await findOnlineOnly([file],{platform:'darwin',strictRoots:[root]});assert.deepEqual([...otherPlatform],[file]);
});

test('case-only competing target and Windows incompatible names or long path fail conservatively',async t=>{
 const f=await fixture(t),target=(await f.run([f.source],true))[0].target;
 await fs.mkdir(path.dirname(target),{recursive:true});const differentCase=path.join(path.dirname(target),path.basename(target).toUpperCase());await fs.writeFile(differentCase,'existing different case');
 // On a case-sensitive disk target selection may not detect differently cased names;
 // final staging publisher must still refuse or choose a distinct suffix.
 const result=(await f.run())[0];
 assert.equal(await fs.readFile(differentCase,'utf8'),'existing different case');assert.equal(await fs.readFile(f.source,'utf8'),'verified file content');
 if(!result.error&&!result.skipped)assert.notEqual(result.target.toLowerCase(),differentCase.toLowerCase());
 const {syncPathIssue}=require('../../src/main/sync-protection');
 assert.ok(syncPathIssue(f.root,path.join(f.root,'CON.txt')));
 assert.ok(syncPathIssue(f.root,path.join(f.root,'x'.repeat(250)+'.txt')));
});
test('a competing private stage cannot be overwritten by synchronization archive copy',async t=>{
 const f=await fixture(t),write=filesystem.writeFile;let stage;
 t.mock.method(filesystem,'writeFile',async(file,data,options)=>{const result=await write(file,data,options);if(path.basename(file)==='RECOVERY.json'){stage=path.join(path.dirname(file),'incoming');await fs.writeFile(stage,'private competitor',{flag:'wx'});}return result;});
 const item=(await f.run())[0];assert.ok(item.retainedTarget);assert.equal(await fs.readFile(stage,'utf8'),'private competitor');assert.equal(await fs.readFile(f.source,'utf8'),'verified file content');
});

test('sync archive rejects a protected root behind a directory alias before staging or publishing',async t=>{
 const f=await fixture(t),alias=path.join(f.base,'alias'),actual=path.join(f.base,'actual');
 await fs.mkdir(actual);const realRoot=path.join(actual,'sync');await fs.mkdir(realRoot);
 await fs.symlink(actual,alias,process.platform==='win32'?'junction':'dir');
 const logicalRoot=path.join(alias,'sync');f.config.destination=logicalRoot;f.config.syncProtectedRoots=[logicalRoot];
 const result=(await f.run())[0];assert.ok(result.error||result.skipped);
 assert.deepEqual(await fs.readdir(realRoot),[]);assert.equal(await fs.readFile(f.source,'utf8'),'verified file content');
 assert.equal((await f.reg.list()).transactions.length,0);
});
test('sync archive does not publish into replaced target ancestor after staging',async t=>{
 const f=await fixture(t),target=(await f.run([f.source],true))[0].target,parent=path.dirname(target);
 assert.notEqual(parent,f.root);const moved=parent+'-old';
 const write=filesystem.writeFile;let swapped=false;
 t.mock.method(filesystem,'writeFile',async(file,data,options)=>{
  const result=await write(file,data,options);
  if(!swapped&&path.basename(file)==='RECOVERY.json'){
   await fs.rename(parent,moved);await fs.mkdir(parent);await fs.writeFile(path.join(parent,'competitor.txt'),'independent');
   swapped=true;
  }return result;
 });
 const result=(await f.run())[0];assert.ok(swapped);assert.ok(result.error||result.skipped,JSON.stringify(result));assert.ok(result.retainedTarget);
 await assert.rejects(fs.access(target));assert.equal(await fs.readFile(path.join(parent,'competitor.txt'),'utf8'),'independent');
 assert.equal(await fs.readFile(f.source,'utf8'),'verified file content');
});

test('protected root case/Unicode aliases are conservatively blocked even on case-sensitive volumes',async t=>{
 const f=await fixture(t),strict=path.join(f.base,'Café Sync'),caseVariant=path.join(f.base,'CAFÉ SYNC'),unicodeVariant=path.join(f.base,'Cafe\u0301 Sync');
 await fs.mkdir(strict);for(const root of [caseVariant,unicodeVariant]){try{await fs.mkdir(root);}catch(e){if(e.code!=='EEXIST')throw e;}const file=path.join(root,'kept.txt');await fs.writeFile(file,'do not organize or read for rules');
  assert.ok(pathPolicy(file,[strict]));assert.ok(intersectsProtected(root,[strict]));assert.ok(intersectsProtected(f.base,[strict]));
  f.config.syncProtectedRoots=[strict];const result=(await f.run([file]))[0];assert.ok(result.skipped,JSON.stringify(result));assert.equal(await fs.readFile(file,'utf8'),'do not organize or read for rules');
 }
 assert.equal(f.duplicateCalls(),0);assert.equal(f.trashCalls(),0);assert.equal((await f.reg.list()).transactions.length,0);
 assert.equal(pathPolicy(path.join(f.base,'Café Sync unrelated','file.txt'),[strict]),null);
});
test('portable alias match never authorizes automatic writing to differently spelled protected targets',async t=>{
 const f=await fixture(t),strict=path.join(f.base,'Café Sync'),variant=path.join(f.base,'Cafe\u0301 Sync');await fs.mkdir(strict);try{await fs.mkdir(variant);}catch(e){if(e.code!=='EEXIST')throw e;}
 f.config.destination=variant;f.config.syncProtectedRoots=[strict];
 const item=(await f.run())[0];assert.ok(item.skipped||item.error,JSON.stringify(item));assert.equal(await fs.readFile(f.source,'utf8'),'verified file content');assert.deepEqual(await fs.readdir(variant),[]);assert.equal((await f.reg.list()).transactions.length,0);
});
