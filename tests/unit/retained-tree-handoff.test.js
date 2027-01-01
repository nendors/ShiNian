'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {configureRecoveryRegistry}=require('../../src/main/recovery-registry'),{execute}=require('../../src/main/organizer'),{recordResults}=require('../../src/main/pipeline');
const handoff=require('../../src/main/custody-handoff'),tree=require('../../src/main/retained-tree-handoff');
const supported=['linux','win32','darwin'].includes(process.platform),onlyLinux={skip:!supported};
async function fixture(t,{overwrite=false,directory=true,cross=false,historyFails=false}={}){
 const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'retained-tree-')),out=cross?await fs.mkdtemp(path.join(process.env.HAZEL_CROSS_VOLUME_TEST_ROOT,'retained-tree-cross-')):path.join(root,'out');
 t.after(async()=>{if(cross)await fs.rm(out,{recursive:true,force:true});await fs.rm(root,{recursive:true,force:true});});
 await fs.mkdir(out,{recursive:true});const source=path.join(root,'source'),target=path.join(out,'target'),retainedS=path.join(root,'retained'),retainedT=cross?path.join(out,'retained'):retainedS;
 for(const folder of new Set([retainedS,retainedT]))await fs.mkdir(folder,{recursive:true});
 const create=async(file,content)=>{if(directory){await fs.mkdir(path.join(file,'nested','empty'),{recursive:true});await fs.writeFile(path.join(file,'nested','a.txt'),content);}else await fs.writeFile(file,content);};
 const read=file=>fs.readFile(directory?path.join(file,'nested','a.txt'):file,'utf8');
 await create(source,'new data');if(overwrite)await create(target,'old data');
 const registryRoot=path.join(root,'registry'),registry=configureRecoveryRegistry(registryRoot),item={source,target,action:'move',directory,...(overwrite?{conflictPolicy:'overwrite'}:{})};
 const result=await execute(item),d=result.overwriteRecovery||result.copyRecovery,conf={history:[]},save=async()=>{if(historyFails)throw Error('disk full');};
 const record=()=>recordResults({configStore:{config:conf,save},results:[result],rulesFor:()=>false,automaticRetry:false,currentTask:{id:'retained-fixture',label:'整理'},broadcast:()=>{},trash:async()=>assert.fail('must not recycle')});
 if(historyFails)await assert.rejects(record(),/disk full/);else await record();
 return {root,out,source,target,retainedS,retainedT,registryRoot,registry,d,id:d.id,read,result,conf};
}
async function prepare(f,role='source-root',resume=false,dir=role==='source-root'?f.retainedS:f.retainedT){
 const action={kind:resume?'retained-root-resume':'retained-root',role};
 const plan=await f.registry.prepareCustodyAction(f.id,dir,action);
 assert.equal(plan.retainedTree,true);assert.equal(plan.historicalStatus,'historical-content-matches');assert.equal(plan.noDelete,true);assert.equal(plan.capacityReleased,false);
 return {action,plan,confirm:()=>f.registry.confirmCustodyAction(plan.token,action,true,plan.historicalStatus)};
}
async function both(f){
 const a=await prepare(f);assert.equal(a.plan.source,f.d.sourceRoot);
 const ai=await fs.stat(f.d.quarantined,{bigint:true}),result=await a.confirm();
 assert.equal(result.allRootsRetained,false);assert.equal(result.capacityReleased,false);
 const q=path.join(a.plan.target,'original');
 assert.equal(await f.read(q),'new data');assert.equal((await fs.stat(q,{bigint:true})).ino,ai.ino);await assert.rejects(fs.access(f.d.sourceRoot));
 assert.equal(await f.read(f.target),'new data');
 const b=await prepare(f,'target-root');assert.equal(b.plan.source,f.d.root);const rb=await b.confirm();
 assert.equal(rb.allRootsRetained,true);assert.equal(rb.completeCleanup,false);assert.equal(rb.capacityReleased,false);
 await assert.rejects(fs.access(f.d.root));assert.equal(await f.read(q),'new data');assert.equal(await f.read(f.target),'new data');
 const tx=await f.registry.inspect(f.id);assert.equal(tx.retainedTreeHandoff.state,'relocated');assert.equal(tx.retainedTreeActions,undefined);assert.equal(await f.registry.folderFor(f.id),b.plan.target);
 assert.equal((await f.registry.previewEmpty(f.id)).eligible,false);
 assert.equal((await f.registry.list()).transactions.some(x=>x.id===f.id),true);
 await assert.rejects(f.registry.confirmCustodyAction(b.plan.token,b.action,true,b.plan.historicalStatus));
 const journal=JSON.parse(await fs.readFile(path.join(b.plan.target,'RECOVERY.json'),'utf8'));assert.equal(journal.transactionId,f.id);
 return {a:a.plan,b:b.plan,rb};
}
test('whole directory retained original and journal transferred through real registry, without deleting data',onlyLinux,async t=>{
 const f=await fixture(t);assert.equal((await f.registry.inspect(f.id)).retainedTreeActions[0].role,'source-root');
 assert.equal(f.result.directoryRetained,true);
 await assert.rejects(prepare(f,'target-root'));
 const x=await both(f);assert.deepEqual(await fs.readdir(path.join(x.a.target,'original','nested','empty')),[]);assert.deepEqual(await fs.readdir(x.b.target),['RECOVERY.json']);
});
test('overwrite file moves both old target and original distinctly; shared new stage stays a link',onlyLinux,async t=>{
 const f=await fixture(t,{overwrite:true,directory:false});
 const old=(await fs.stat(f.d.previous,{bigint:true})).ino,publicStat=await fs.stat(f.target,{bigint:true});
 const x=await both(f);assert.equal(x.b.sharedStage,true);
 const previous=path.join(x.b.target,'previous',path.basename(f.target)),stage=path.join(x.b.target,'incoming');
 assert.equal(await f.read(previous),'old data');assert.equal((await fs.stat(previous,{bigint:true})).ino,old);
 assert.equal(await f.read(stage),'new data');assert.equal((await fs.stat(stage,{bigint:true})).ino,publicStat.ino);
});
test('actual cross-volume directory overwrite moves each retained root only on its own volume', {skip:!supported||!process.env.HAZEL_CROSS_VOLUME_TEST_ROOT},async t=>{
 const f=await fixture(t,{overwrite:true,cross:true});
 assert.notEqual((await fs.stat(f.retainedS)).dev,(await fs.stat(f.retainedT)).dev);
 await assert.rejects(prepare(f,'source-root',false,f.retainedT),/同.*卷|来源卷/);
 const x=await both(f);assert.equal(await f.read(path.join(x.b.target,'previous',path.basename(f.target))),'old data');assert.deepEqual(await fs.readdir(path.join(x.a.target,'original','nested','empty')),[]);
});
test('history failure never creates a retention witness nor a handoff action',onlyLinux,async t=>{
 const f=await fixture(t,{historyFails:true});
 assert.equal(await tree.hasWitness(f.registryRoot,f.id),false);assert.equal((await f.registry.inspect(f.id)).retainedTreeActions,undefined);
 assert.equal(await f.read(f.d.quarantined),'new data');await assert.rejects(prepare(f));
});
test('source tree edit with same filename or unexpected extra entry blocks move',onlyLinux,async t=>{
 const f=await fixture(t),p=await prepare(f);
 await fs.writeFile(path.join(f.d.quarantined,'nested','a.txt'),'new content');
 await assert.rejects(p.confirm());assert.equal(await f.read(f.d.quarantined),'new content');assert.equal(await f.read(f.target),'new data');await assert.rejects(fs.access(p.plan.target));assert.equal((await f.registry.inspect(f.id)).retainedTreeHandoff.state,'blocked');
});
test('parent replacement or occupied destination prevents move and preserves competitor',onlyLinux,async t=>{
 const f=await fixture(t),p=await prepare(f);await fs.mkdir(p.plan.target);await fs.writeFile(path.join(p.plan.target,'rival'),'untouched');
 await assert.rejects(p.confirm());assert.equal(await f.read(f.d.quarantined),'new data');assert.equal(await fs.readFile(path.join(p.plan.target,'rival'),'utf8'),'untouched');
});
test('lost receipt after actual native relocation can only be acknowledged, never replayed',onlyLinux,async t=>{
 const f=await fixture(t),plan=await tree.prepare(f.registryRoot,{id:f.id,role:'source-root',directory:f.retainedS});
 const writer=process.platform==='win32'?require('../../src/main/windows-retained-io'):handoff,method=process.platform==='win32'?'writeMarker':'durable',durable=writer[method];
 const stub=t.mock.method(writer,method,async(file,...args)=>{if(file.endsWith('-receipt.json'))throw Error('receipt failure');return durable(file,...args);});
 await assert.rejects(tree.confirm(f.registryRoot,plan),/receipt failure/);stub.mock.restore();
 await assert.rejects(fs.access(f.d.sourceRoot));assert.equal(await f.read(path.join(plan.target,'original')),'new data');
 assert.equal((await f.registry.inspect(f.id)).retainedTreeActions[0].kind,'retained-root-resume');
 await assert.rejects(tree.confirm(f.registryRoot,plan));
 const p=await prepare(f,'source-root',true);assert.equal(p.plan.noMove,true);await p.confirm();
 assert.equal((await f.registry.inspect(f.id)).retainedTreeActions[0].role,'target-root');
 assert.equal(await f.read(path.join(plan.target,'original')),'new data');
});
test('mismatched role token invalidates confirmation; protected roots block preflight',onlyLinux,async t=>{
 const f=await fixture(t),p=await prepare(f);
 await assert.rejects(f.registry.confirmCustodyAction(p.plan.token,{kind:'retained-root',role:'target-root'},true,p.plan.historicalStatus));
 await assert.rejects(p.confirm());assert.equal(await f.read(f.d.quarantined),'new data');
 await assert.rejects(f.registry.prepareCustodyAction(f.id,f.retainedS,{kind:'retained-root',role:'source-root'},[f.retainedS]));
});
test('cannot nest another retained transaction root in the first retained tree; same-volume sibling still works',onlyLinux,async t=>{
 const f=await fixture(t,{overwrite:true}),a=await prepare(f);await a.confirm();
 const inside=path.join(a.plan.target,'original','nested','empty');
 await assert.rejects(prepare(f,'target-root',false,inside),/嵌入|包含/);
 assert.equal(await f.read(f.d.previous),'old data');assert.equal(await f.read(path.join(a.plan.target,'original')),'new data');
 const b=await prepare(f,'target-root');await b.confirm();assert.equal((await f.registry.inspect(f.id)).retainedTreeHandoff.state,'relocated');
});
test('same byte object replacement and central event alteration block handoff with original roots intact',onlyLinux,async t=>{
 const f=await fixture(t),p=await prepare(f),file=path.join(f.d.quarantined,'nested','a.txt');
 await fs.rename(file,file+'.displaced');await fs.writeFile(file,'new data');await fs.rm(file+'.displaced');
 await assert.rejects(p.confirm());assert.equal(await f.read(f.d.quarantined),'new data');await assert.rejects(fs.access(p.plan.target));
 await fs.appendFile(path.join(f.registryRoot,f.id+'.jsonl'),JSON.stringify({at:new Date().toISOString(),phase:'cleanup-pending'})+'\n');
 assert.equal((await f.registry.inspect(f.id)).retainedTreeHandoff.state,'blocked');assert.equal(await f.read(f.target),'new data');
});
test('if witness is unavailable after an actual move, remaining intent and receipt block fallback or dismissal',onlyLinux,async t=>{
 const f=await fixture(t),a=await prepare(f);await a.confirm();
 const witness=path.join(f.registryRoot,f.id+'.retained-tree-witness.json');await fs.rename(witness,witness+'.fixture-missing');
 const report=await f.registry.inspect(f.id);assert.equal(report.retainedTreeHandoff.state,'blocked');assert.equal(report.retainedTreeActions,undefined);assert.equal(report.copyCandidates.length,0);
 assert.equal((await f.registry.list()).transactions.some(item=>item.id===f.id&&item.retainedTreeHandoff),true);
 assert.equal((await f.registry.previewEmpty(f.id)).eligible,false);await assert.rejects(f.registry.dismissAbsent(f.id));await assert.rejects(f.registry.folderFor(f.id));
 assert.equal(await f.read(path.join(a.plan.target,'original')),'new data');assert.equal(await f.read(f.target),'new data');
});

test('actual Windows retained-tree descendant reparse metadata is refused before content reads, preserves both trees',{skip:process.platform!=='win32'},async t=>{
 const f=await fixture(t),outside=path.join(f.root,'unrelated'),link=path.join(f.d.quarantined,'nested','junction');
 await fs.mkdir(outside);await fs.writeFile(path.join(outside,'external.txt'),'untouched external bytes');await fs.symlink(outside,link,'junction');
 const cloud=require('../../src/main/cloud-files'),attrs=await cloud.readAttributes([f.d.sourceRoot],{recursiveDirectories:true});
 assert.equal(attrs.length,1);assert.ok(cloud.isOnlineOnly(attrs[0])||cloud.isStrictUnknown(attrs[0]),'nested reparse was not recognized by actual Windows metadata');
 await assert.rejects(tree.prepare(f.registryRoot,{id:f.id,role:'source-root',directory:f.retainedS}));
 assert.equal(await fs.readFile(path.join(outside,'external.txt'),'utf8'),'untouched external bytes');assert.ok((await fs.lstat(link)).isSymbolicLink());assert.equal(await f.read(f.d.quarantined),'new data');assert.equal(await f.read(f.target),'new data');
 assert.deepEqual(await fs.readdir(f.retainedS),[]);
});
test('actual Windows unknown retained metadata fails closed without streaming the retained payload',{skip:process.platform!=='win32'},async t=>{
 const f=await fixture(t),cloud=require('../../src/main/cloud-files'),system=require('../../src/main/filesystem'),read=cloud.readAttributes,hash=system.fingerprint;let denied=0,unsafeReads=0;
 t.mock.method(cloud,'readAttributes',async(files,options)=>{if(files.includes(f.d.sourceRoot)||files.includes(f.d.quarantined)){denied++;return files.map(()=>0);}return read(files,options);});
 t.mock.method(system,'fingerprint',async(file,...args)=>{if(file===f.d.sourceRoot||file===f.d.quarantined)unsafeReads++;return hash(file,...args);});
 await assert.rejects(tree.prepare(f.registryRoot,{id:f.id,role:'source-root',directory:f.retainedS}));
 assert.ok(denied>0);assert.equal(unsafeReads,0);assert.equal(await f.read(f.d.quarantined),'new data');assert.equal(await f.read(f.target),'new data');assert.deepEqual(await fs.readdir(f.retainedS),[]);
});
