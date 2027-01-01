'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {planInPlaceRename}=require('../../src/main/in-place-rename-plan'),{execute}=require('../../src/main/organizer'),{finalizeVerifiedCopy}=require('../../src/main/verified-copy'),{configureRecoveryRegistry,inspectRecoveryTransaction}=require('../../src/main/recovery-registry'),handoff=require('../../src/main/custody-handoff'),filesystem=require('../../src/main/filesystem'),state=require('../../src/main/rule-state'),{processPathsNow}=require('../../src/main/pipeline'),{DateNormalizer}=require('../../src/main/dates-service'),{DuplicateIndex}=require('../../src/main/duplicate-index-service');
const linux={skip:process.platform!=='linux'},present=f=>fs.access(f).then(()=>true,()=>false);
async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'rename-custody-')),outer=path.join(root,'outer'),parent=path.join(outer,'inner'),source=path.join(parent,'report (1).txt'),target=path.join(parent,'report.txt'),folder=path.join(root,'registry');
 t.after(()=>fs.rm(root,{recursive:true,force:true}));await fs.mkdir(parent,{recursive:true});await fs.writeFile(source,'original bytes');
 const registry=configureRecoveryRegistry(folder),rule={id:'rename',name:'rename',enabled:true,kind:'file',sources:[parent],action:'rename',conflictPolicy:'skip',cleanNumberSuffix:true,pruneEmptyDirs:false};
 return {root,outer,parent,source,target,folder,registry,rule};
}
async function changeAncestor(f){const old=f.outer+'-old';await fs.rename(f.outer,old);await fs.mkdir(f.outer);await fs.rename(path.join(old,'inner'),f.parent);}
async function durable(file,value){const h=await fs.open(file,'wx');try{await h.writeFile(JSON.stringify(value));await h.sync();}finally{await h.close();}}
test('bound real standalone rule uses v2 independent inode, verified history and existing single-file handoff; reverse keeps original inode',linux,async t=>{
 const f=await fixture(t),before=await fs.stat(f.source,{bigint:true}),dates=new DateNormalizer(),index=new DuplicateIndex(path.join(f.root,'index.sqlite')),db=path.join(f.root,'state.sqlite'),config={rules:[f.rule],watches:[f.parent],history:[],datePolicy:{enabled:true}};
 state.configureRuleState(db);t.after(async()=>{state.closeRuleState();await dates.close();await index.close();});
 let saves=0;const store={config,save:()=>durable(path.join(f.root,'history-'+(++saves)+'.json'),config)},run=p=>processPathsNow({paths:[p],rules:true,configStore:store,dateNormalizer:dates,duplicateIndex:index,reportProgress:()=>{},currentTask:{id:'rename',label:'rename'},broadcast:()=>{},trash:async()=>assert.fail('no recycle')});
 const [item]=await run(f.source),d=item.copyRecovery;
 assert.equal(item.error,undefined);assert.equal(d.custodyVersion,2);assert.equal(item.custodyRetention.state,'retained');assert.equal((await fs.stat(f.target,{bigint:true})).ino,before.ino);assert.notEqual((await fs.stat(d.quarantined,{bigint:true})).ino,before.ino);assert.equal((await fs.stat(f.target,{bigint:true})).nlink,1n);
 assert.equal(await fs.readFile(d.quarantined,'utf8'),'original bytes');assert.equal(await present(f.source),false);assert.equal((await inspectRecoveryTransaction(d.id)).phase,'custody-retained');
 const logged=JSON.parse(await fs.readFile(path.join(f.folder,d.id+'.json'),'utf8'));assert.deepEqual(logged.renameBinding,item.renameBinding);
 assert.equal(state.listRenameAttempts({includeCompleted:true}).rows[0].phase,'done');assert.equal(state.listRenameAttempts({includeCompleted:true}).rows[0].history_id,item.id);
 const [again]=await run(f.target);assert.ok(again.skipped||again.renameAttemptBlocked);
 const undone=await require('../../src/main/undo').undo(item);await require('../../src/main/undo').persistUndoHistory(store,[undone]);assert.equal(undone.undoRecovery.copyRecovery.custodyVersion,2);assert.equal((await fs.stat(f.source,{bigint:true})).ino,before.ino);assert.equal(await fs.readFile(f.source,'utf8'),'original bytes');
 const dir=path.join(f.root,'retention');await fs.mkdir(dir);
 const preview=await f.registry.prepareCustodyHandoff(d.id,dir);const result=await f.registry.confirmCustodyHandoff(preview.token,true);assert.equal(result.capacityReleased,true);assert.equal(await fs.readFile(result.file,'utf8'),'original bytes');
});
test('stale planned ancestor replacement with child moved back and same original inode refuses before staging',linux,async t=>{
 const f=await fixture(t),item=await planInPlaceRename(f.source,f.rule),before=await fs.stat(f.source,{bigint:true});
 await changeAncestor(f);assert.equal((await fs.stat(f.source,{bigint:true})).ino,before.ino);
 await assert.rejects(execute(item),/目录身份/);assert.equal(await fs.readFile(f.source,'utf8'),'original bytes');assert.equal(await present(f.target),false);assert.deepEqual(await fs.readdir(f.parent),[path.basename(f.source)]);
});
test('native bound ancestor change immediately at actual helper entry refuses same-inode child rename and retains independent original',linux,async t=>{
 const f=await fixture(t),item=await planInPlaceRename(f.source,f.rule),before=await fs.stat(f.source,{bigint:true}),move=handoff.moveBound;let hit=false;
 t.mock.method(handoff,'moveBound',async p=>{hit=true;await changeAncestor(f);return move(p);});
 await assert.rejects(execute(item),{code:'SOURCE_CLEANUP_FAILED'});assert.ok(hit);assert.equal((await fs.stat(f.source,{bigint:true})).ino,before.ino);assert.equal(await present(f.target),false);
 const report=(await f.registry.list()).transactions[0];assert.equal(report.phase,'recovery-required');assert.equal(await fs.readFile(report.locations.quarantined.file,'utf8'),'original bytes');
});
test('folded competitor at actual helper boundary preserves both names and does not claim completion',linux,async t=>{
 const f=await fixture(t),item=await planInPlaceRename(f.source,f.rule),move=handoff.moveBound,competitor=path.join(f.parent,'REPORT.TXT');
 t.mock.method(handoff,'moveBound',async p=>{await fs.writeFile(competitor,'competitor',{flag:'wx'});return move(p);});
 await assert.rejects(execute(item),{code:'SOURCE_CLEANUP_FAILED'});assert.equal(await fs.readFile(competitor,'utf8'),'competitor');assert.equal(await fs.readFile(f.target,'utf8'),'original bytes');
 const report=(await f.registry.list()).transactions[0];assert.equal(report.phase,'recovery-required');assert.equal(await fs.readFile(report.locations.quarantined.file,'utf8'),'original bytes');
});
test('independent bound rename preserves original when public target overwritten after history save',linux,async t=>{
 const f=await fixture(t),item=await execute(await planInPlaceRename(f.source,f.rule)),d=item.copyRecovery;await durable(path.join(f.root,'history.json'),item);await fs.writeFile(f.target,'external replacement');
 const result=await finalizeVerifiedCopy(item);assert.equal(result.complete,false);assert.equal(result.custodyRetained,undefined);assert.equal(await fs.readFile(d.quarantined,'utf8'),'original bytes');
 assert.equal((await inspectRecoveryTransaction(d.id)).phase,'cleanup-pending');
});
test('bound standalone rule history fsync failure leaves v2 C and original candidate with replay blocked after restart',linux,async t=>{
 const f=await fixture(t),dates=new DateNormalizer(),index=new DuplicateIndex(path.join(f.root,'index.sqlite')),db=path.join(f.root,'state.sqlite'),config={rules:[f.rule],watches:[f.parent],history:[],datePolicy:{enabled:false}};
 state.configureRuleState(db);t.after(async()=>{state.closeRuleState();await dates.close();await index.close();});
 let fail=true;const store={config,save:async()=>{if(fail)throw Error('synthetic history fsync failure');}},run=p=>processPathsNow({paths:[p],rules:true,configStore:store,dateNormalizer:dates,duplicateIndex:index,reportProgress:()=>{},currentTask:{id:'rename',label:'rename'},broadcast:()=>{},trash:async()=>assert.fail('no recycle')});
 await assert.rejects(run(f.source),/history fsync failure/);
 const record=(await f.registry.list()).transactions[0];assert.equal(record.phase,'source-cleanup-finished');assert.equal(await fs.readFile(f.target,'utf8'),'original bytes');assert.equal(await fs.readFile(record.locations.quarantined.file,'utf8'),'original bytes');
 const bound=JSON.parse(await fs.readFile(path.join(f.folder,record.id+'.json'),'utf8'));assert.ok(bound.renameBinding.parents.length);assert.equal(state.listRenameAttempts().rows[0].phase,'running');
 state.closeRuleState();state.configureRuleState(db);config.history=[];fail=false;f.rule.cleanNumberSuffix=false;f.rule.renameTemplate='other-{name}{ext}';
 const [blocked]=await run(f.target);assert.ok(blocked.renameAttemptBlocked||blocked.skipped||blocked.error);assert.equal(await present(path.join(f.parent,'other-report.txt')),false);
});
