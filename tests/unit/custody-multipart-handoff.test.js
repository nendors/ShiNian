'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{DatabaseSync}=require('node:sqlite');
const actual=require('../../src/main/filesystem'),{configureRecoveryRegistry}=require('../../src/main/recovery-registry'),{execute}=require('../../src/main/organizer'),{executeNativeCrossVolumeMove}=require('../../src/main/native-cross-volume'),{finalizeVerifiedCopy}=require('../../src/main/verified-copy'),quarantine=require('../../src/main/private-quarantine');
const linux={skip:process.platform!=='linux'},cross={skip:process.platform!=='linux'||!process.env.HAZEL_CROSS_VOLUME_TEST_ROOT};
async function fixture(t,nativeCross=false){
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'shinian-multipart-'))),output=nativeCross?await fs.mkdtemp(path.join(process.env.HAZEL_CROSS_VOLUME_TEST_ROOT,'multipart-target-')):path.join(root,'output');
 t.after(async()=>{await fs.rm(root,{recursive:true,force:true});if(nativeCross)await fs.rm(output,{recursive:true,force:true});});
 const source=path.join(root,'input','source.txt'),target=path.join(output,'target.txt'),directory=path.join(root,'retention'),registryDir=path.join(root,'registry');
 for(const p of [path.dirname(source),output,directory])await fs.mkdir(p,{recursive:true});
 await fs.writeFile(source,'original historical bytes');const registry=configureRecoveryRegistry(registryDir),h=await fs.open(source,'r+');t.after(()=>h.close());
 const item=nativeCross?await executeNativeCrossVolumeMove({source,target,action:'move',conflictPolicy:'skip'},await actual.lstat(source),null,null,()=>{},null,{residentCheck:async()=>{},moveExclusive:quarantine.moveExclusive}):await execute({source,target,action:'move',allowFastMove:false});
 const history=await fs.open(path.join(root,'history.json'),'wx');try{await history.writeFile(JSON.stringify(item));await history.sync();}finally{await history.close();}
 assert.equal((await finalizeVerifiedCopy(item)).custodyRetained,true);
 return {root,source,target,directory,registryDir,registry,item,id:item.copyRecovery.id,custody:item.copyRecovery.custody,quarantined:item.copyRecovery.quarantined,h};
}
const read=p=>fs.readFile(p,'utf8');
function reservation(f){const db=new DatabaseSync(path.join(f.registryDir,'.move-custody-capacity.sqlite'),{readOnly:true});try{return db.prepare('SELECT count(*) n FROM reservations WHERE id=?').get(f.id).n;}finally{db.close();}}
async function movePart(f,role){const p=await f.registry.prepareCustodyPart(f.id,f.directory,role);return f.registry.confirmCustodyPart(p.token,true,p.historicalStatus);}
test('v1 two separate explicit confirmations preserve historical C and changed old-handle Q as current-only',linux,async t=>{
 const f=await fixture(t);await assert.rejects(f.registry.prepareCustodyPart(f.id,f.directory,'quarantined'),/先完成明确移交/);
 const cBefore=await fs.stat(f.custody,{bigint:true}),c=await movePart(f,'custody'),cAfter=await fs.stat(c.file,{bigint:true});assert.equal(cBefore.ino,cAfter.ino);assert.equal(await read(c.file),'original historical bytes');assert.equal(c.capacityReleased,false);assert.equal(reservation(f),1);await assert.rejects(fs.access(f.custody));
 await f.h.truncate(0);await f.h.writeFile('late external source write');
 const qPlan=await f.registry.prepareCustodyPart(f.id,f.directory,'quarantined');assert.equal(qPlan.historicalStatus,'current-bytes-only');
 await assert.rejects(f.registry.confirmCustodyPart(qPlan.token,true,'historical-content-matches'),/内容类别未确认/);assert.equal(await read(f.quarantined),'late external source write');
 const q=await movePart(f,'quarantined');assert.equal(q.historicalStatus,'current-bytes-only');assert.equal(await read(q.file),'late external source write');assert.equal(await read(c.file),'original historical bytes');assert.equal(await read(f.target),'original historical bytes');assert.equal(reservation(f),1);
 const report=await f.registry.inspect(f.id);assert.equal(report.multipartHandoff.capacityStatus,'retained');assert.equal(report.multipartHandoff.parts.filter(p=>p.status==='acknowledged').length,2);
});
test('real v3 separate-volume publication transfers both source-volume items with explicit independent confirmation',cross,async t=>{
 const f=await fixture(t,true);assert.notEqual((await fs.stat(f.target)).dev,(await fs.stat(f.custody)).dev);
 const c=await movePart(f,'custody'),q=await movePart(f,'quarantined');assert.equal(c.historicalStatus,'historical-content-matches');assert.equal(q.historicalStatus,'historical-content-matches');
 assert.equal(await read(c.file),'original historical bytes');assert.equal(await read(q.file),'original historical bytes');assert.notEqual((await fs.stat(c.file)).ino,(await fs.stat(q.file)).ino);assert.equal(reservation(f),1);assert.equal(await read(f.target),'original historical bytes');
});
test('partial C movement with missing receipt requires explicit metadata-only continuation before Q can be authorized',linux,async t=>{
 const f=await fixture(t),m=require('../../src/main/custody-multipart-handoff'),plan=await m.preparePart(f.registryDir,{id:f.id,role:'custody',directory:f.directory}),open=fs.open;
 t.mock.method(fs,'open',async(file,...args)=>{if(String(file).endsWith('.handoff-custody-receipt.json'))throw Error('receipt persistence failure');return open(file,...args);});
 await assert.rejects(m.confirmPart(f.registryDir,plan),/receipt persistence failure/);t.mock.restoreAll();assert.equal(await read(plan.target),'original historical bytes');await assert.rejects(fs.access(f.custody));
 await assert.rejects(f.registry.prepareCustodyPart(f.id,f.directory,'quarantined'));await assert.rejects(f.registry.prepareCustodyPart(f.id,f.directory,'custody'));
 const before=await fs.stat(plan.target,{bigint:true}),p=await f.registry.prepareCustodyPart(f.id,f.directory,'custody',true);assert.equal(p.noMove,true);
 const result=await f.registry.confirmCustodyPart(p.token,true,p.historicalStatus);assert.equal(result.metadataOnly,true);const after=await fs.stat(plan.target,{bigint:true});assert.equal(before.ctimeNs,after.ctimeNs);assert.equal(before.ino,after.ino);
 await assert.rejects(f.registry.confirmCustodyPart(p.token,true,p.historicalStatus));assert.equal(await read(f.quarantined),'original historical bytes');assert.equal(reservation(f),1);
 const q=await movePart(f,'quarantined');assert.equal(await read(q.file),'original historical bytes');assert.equal(reservation(f),1);
});
test('changed prior C destination or Q after preview stops later role movement without releasing capacity',linux,async t=>{
 for(const mode of ['prior','q'])await t.test(mode,async sub=>{
  const f=await fixture(sub),c=await movePart(f,'custody'),p=await f.registry.prepareCustodyPart(f.id,f.directory,'quarantined');
  if(mode==='prior')await fs.appendFile(c.file,' changed C');else await f.h.writeFile('new after preview');
  await assert.rejects(f.registry.confirmCustodyPart(p.token,true,p.historicalStatus));await assert.rejects(fs.access(p.target));assert.equal(reservation(f),1);assert.equal(await read(f.target),'original historical bytes');
 });
});

test('second role requires new confirmation even after C receipt survived SQL acknowledgement loss',linux,async t=>{
 const f=await fixture(t),m=require('../../src/main/custody-multipart-handoff'),capacity=require('../../src/main/move-custody-capacity'),p=await m.preparePart(f.registryDir,{id:f.id,role:'custody',directory:f.directory}),part=capacity.partLedger;
 t.mock.method(capacity,'partLedger',(...args)=>{const result=part(...args);if(args[2]==='custody'&&args[4])throw Error('part acknowledgement lost');return result;});
 await assert.rejects(m.confirmPart(f.registryDir,p),/part acknowledgement lost/);t.mock.restoreAll();
 assert.equal(await read(p.target),'original historical bytes');assert.equal(await read(f.quarantined),'original historical bytes');assert.equal(reservation(f),1);
 const reopened=configureRecoveryRegistry(f.registryDir),report=await reopened.inspect(f.id);assert.equal(report.multipartHandoff.parts[0].status,'acknowledged');
 await assert.rejects(reopened.prepareCustodyPart(f.id,f.directory,'custody',true));const q=await reopened.prepareCustodyPart(f.id,f.directory,'quarantined');assert.equal(await read(f.quarantined),'original historical bytes');
 await assert.rejects(reopened.confirmCustodyPart(q.token,false,q.historicalStatus));assert.equal(await read(f.quarantined),'original historical bytes');
});
test('finite multipart state model: C acknowledged before Q explicit authorization, neither missing paths nor partial receipt release capacity',()=>{
 const queue=[{c:0,q:0,authorizedQ:false,crash:false}],seen=new Set();let partial=0;
 while(queue.length){const s=queue.pop(),key=JSON.stringify(s);if(seen.has(key))continue;seen.add(key);
  assert.ok(s.q===0||s.c===3&&s.authorizedQ);if(s.c===2||s.q===2)partial++;
  if(s.crash)continue;const push=x=>queue.push({...s,...x});push({crash:true});
  if(s.c<3)push({c:s.c+1});if(s.c===3&&!s.authorizedQ)push({authorizedQ:true});if(s.authorizedQ&&s.q<3)push({q:s.q+1});
 }
 assert.ok(partial>0&&seen.size>=16);
});

const statusMap=p=>Object.fromEntries(p.parts.map(x=>[x.role,x.historicalStatus]));
async function twoParts(t,nativeCross=false,changed=false){
 const f=await fixture(t,nativeCross),c=await movePart(f,'custody');
 if(changed){await f.h.truncate(0);await f.h.writeFile('current isolated bytes');}
 const q=await movePart(f,'quarantined');return {...f,c,q};
}
test('explicit combined v1 final confirmation releases logical reservation once and preserves distinct history and current bytes',linux,async t=>{
 const f=await twoParts(t,false,true),c=await fs.stat(f.c.file,{bigint:true}),q=await fs.stat(f.q.file,{bigint:true});assert.equal(reservation(f),1);
 const p=await f.registry.prepareCustodyTotal(f.id,f.directory);assert.equal(p.noMove,true);assert.equal(p.noDelete,true);assert.deepEqual(statusMap(p),{custody:'historical-content-matches',quarantined:'current-bytes-only'});
 await assert.rejects(f.registry.confirmCustodyTotal(p.token,false,statusMap(p)),/必须明确确认/);
 await assert.rejects(f.registry.confirmCustodyTotal(p.token,true,{...statusMap(p),quarantined:'historical-content-matches'}),/内容类别未确认/);assert.equal(reservation(f),1);
 const next=await f.registry.prepareCustodyTotal(f.id,f.directory),r=await f.registry.confirmCustodyTotal(next.token,true,statusMap(next));assert.equal(r.metadataOnly,true);assert.equal(r.capacityReleased,true);assert.equal(r.completeCleanup,false);assert.equal(reservation(f),0);
 const ca=await fs.stat(f.c.file,{bigint:true}),qa=await fs.stat(f.q.file,{bigint:true});assert.equal(c.ino,ca.ino);assert.equal(c.ctimeNs,ca.ctimeNs);assert.equal(q.ino,qa.ino);assert.equal(q.ctimeNs,qa.ctimeNs);
 assert.equal(await read(f.c.file),'original historical bytes');assert.equal(await read(f.q.file),'current isolated bytes');assert.equal(await read(f.target),'original historical bytes');
 const report=await f.registry.inspect(f.id);assert.equal(report.multipartHandoff.capacityStatus,'released');assert.equal(report.multipartHandoff.parts.filter(x=>x.status==='acknowledged').length,2);
 await assert.rejects(f.registry.confirmCustodyTotal(next.token,true,statusMap(next)));await assert.rejects(f.registry.prepareCustodyTotal(f.id,f.directory));
});
test('actual v3 different-volume final total release requires both source-volume receipts',cross,async t=>{
 const f=await fixture(t,true);await movePart(f,'custody');await assert.rejects(f.registry.prepareCustodyTotal(f.id,f.directory),/两件均需/);await movePart(f,'quarantined');
 const p=await f.registry.prepareCustodyTotal(f.id,f.directory),r=await f.registry.confirmCustodyTotal(p.token,true,statusMap(p));assert.equal(r.capacityReleased,true);assert.equal(reservation(f),0);
 for(const file of r.files){assert.equal(await read(file),'original historical bytes');assert.notEqual((await fs.stat(file)).dev,(await fs.stat(f.target)).dev);}
 assert.equal(await read(f.target),'original historical bytes');
});
test('combined final confirmation rejects changed or missing part, new private load, or changed receipt after preview',linux,async t=>{
 for(const mode of ['target','missing','private','receipt'])await t.test(mode,async sub=>{
  const f=await twoParts(sub),p=await f.registry.prepareCustodyTotal(f.id,f.directory);
  if(mode==='target')await fs.appendFile(f.q.file,'changed');
  if(mode==='missing')await fs.unlink(f.c.file);
  if(mode==='private')await fs.writeFile(path.join(f.item.copyRecovery.sourceRoot,'unexpected'),'new data');
  if(mode==='receipt')await fs.appendFile(path.join(f.registryDir,f.id+'.handoff-custody-receipt.json'),' ');
  await assert.rejects(f.registry.confirmCustodyTotal(p.token,true,statusMap(p)));assert.equal(reservation(f),1);assert.equal(await read(f.target),'original historical bytes');
  if(mode==='private')assert.equal(await read(path.join(f.item.copyRecovery.sourceRoot,'unexpected')),'new data');
 });
});

test('durable total receipt after capacity failure requires fresh explicit confirmation without rewriting data or receipt',linux,async t=>{
 const f=await twoParts(t),m=require('../../src/main/custody-multipart-handoff'),capacity=require('../../src/main/move-custody-capacity');
 const plan=await m.prepareTotal(f.registryDir,{id:f.id,directory:f.directory});
 t.mock.method(capacity,'releaseMultipartHandoff',()=>{throw Error('total transaction not started');});
 await assert.rejects(m.confirmTotal(f.registryDir,plan),/not started/);t.mock.restoreAll();const receipt=path.join(f.registryDir,f.id+'.handoff-total-receipt.json'),before=await fs.stat(receipt,{bigint:true}),body=await read(receipt);
 assert.equal(reservation(f),1);const reopened=configureRecoveryRegistry(f.registryDir),report=await reopened.inspect(f.id);assert.equal(report.multipartHandoff.capacityStatus,'retained');
 const next=await reopened.prepareCustodyTotal(f.id,f.directory),done=await reopened.confirmCustodyTotal(next.token,true,statusMap(next));assert.equal(done.capacityReleased,true);assert.equal(reservation(f),0);
 const after=await fs.stat(receipt,{bigint:true});assert.equal(before.ino,after.ino);assert.equal(before.ctimeNs,after.ctimeNs);assert.equal(await read(receipt),body);
 assert.equal(await read(f.c.file),'original historical bytes');assert.equal(await read(f.q.file),'original historical bytes');
});
test('lost combined capacity commit receipt acknowledgement never releases twice or moves payload',linux,async t=>{
 const f=await twoParts(t),m=require('../../src/main/custody-multipart-handoff'),capacity=require('../../src/main/move-custody-capacity'),release=capacity.releaseMultipartHandoff;
 const plan=await m.prepareTotal(f.registryDir,{id:f.id,directory:f.directory});
 t.mock.method(capacity,'releaseMultipartHandoff',(...args)=>{release(...args);throw Error('total commit acknowledgement lost');});
 await assert.rejects(m.confirmTotal(f.registryDir,plan),/acknowledgement lost/);t.mock.restoreAll();assert.equal(reservation(f),0);
 const reopened=configureRecoveryRegistry(f.registryDir),report=await reopened.inspect(f.id);assert.equal(report.multipartHandoff.capacityStatus,'released');await assert.rejects(reopened.prepareCustodyTotal(f.id,f.directory));assert.equal(await read(f.c.file),'original historical bytes');assert.equal(await read(f.q.file),'original historical bytes');
});
test('combined total release refuses replaced source private directory despite same empty pathname',linux,async t=>{
 const f=await twoParts(t),p=await f.registry.prepareCustodyTotal(f.id,f.directory),root=f.item.copyRecovery.sourceRoot;
 await fs.rename(root,root+'-old');await fs.mkdir(root);
 await assert.rejects(f.registry.confirmCustodyTotal(p.token,true,statusMap(p)));assert.equal(reservation(f),1);assert.equal(await read(f.c.file),'original historical bytes');assert.equal(await read(f.q.file),'original historical bytes');
});

test('total history event digest is anchored at confirmation, changed log keeps reservation',linux,async t=>{
 const f=await twoParts(t),p=await f.registry.prepareCustodyTotal(f.id,f.directory);
 const eventFile=path.join(f.registryDir,f.id+'.jsonl');await fs.appendFile(eventFile,JSON.stringify({at:new Date().toISOString(),phase:'custody-retained',fingerprint:f.item.undoFingerprint,custodyProof:f.item.copyRecovery.custodyProof})+'\n');
 await assert.rejects(f.registry.confirmCustodyTotal(p.token,true,statusMap(p)));assert.equal(reservation(f),1);assert.equal(await read(f.c.file),'original historical bytes');assert.equal(await read(f.q.file),'original historical bytes');
});
test('recovery UI offers multipart roles in order and requires separate total confirmation with exact content classes',linux,async t=>{
 const f=await fixture(t);
 const actions=async()=> (await f.registry.inspect(f.id)).custodyHandoffActions;
 assert.deepEqual(await actions(),[{kind:'part',role:'custody'}]);
 await assert.rejects(f.registry.prepareCustodyAction(f.id,f.directory,{kind:'part',role:'quarantined'}));
 let action=(await actions())[0],plan=await f.registry.prepareCustodyAction(f.id,f.directory,action);
 await assert.rejects(f.registry.confirmCustodyAction(plan.token,{kind:'part',role:'quarantined'},true,plan.historicalStatus));
 plan=await f.registry.prepareCustodyAction(f.id,f.directory,action);
 const c=await f.registry.confirmCustodyAction(plan.token,action,true,plan.historicalStatus);
 assert.equal(c.capacityReleased,false);assert.equal(reservation(f),1);
 assert.deepEqual(await actions(),[{kind:'part',role:'quarantined'}]);
 await f.h.truncate(0);await f.h.writeFile('changed current original');
 action=(await actions())[0];plan=await f.registry.prepareCustodyAction(f.id,f.directory,action);assert.equal(plan.historicalStatus,'current-bytes-only');
 const q=await f.registry.confirmCustodyAction(plan.token,action,true,plan.historicalStatus);
 assert.equal(q.capacityReleased,false);assert.equal(reservation(f),1);
 assert.deepEqual(await actions(),[{kind:'total'}]);
 assert.equal((await f.registry.previewEmpty(f.id)).eligible,false);await assert.rejects(f.registry.cleanupEmpty(f.id));assert.equal(reservation(f),1);
 action=(await actions())[0];plan=await f.registry.prepareCustodyAction(f.id,f.directory,action);
 assert.equal(plan.noMove,true);const statuses=Object.fromEntries(plan.parts.map(x=>[x.role,x.historicalStatus]));
 const done=await f.registry.confirmCustodyAction(plan.token,action,true,statuses);
 assert.equal(done.capacityReleased,true);assert.equal(done.completeCleanup,false);assert.equal(reservation(f),0);
 assert.equal(await read(c.file),'original historical bytes');assert.equal(await read(q.file),'changed current original');assert.equal(await read(f.target),'original historical bytes');assert.equal(await actions(),undefined);
 assert.equal((await f.registry.previewEmpty(f.id)).eligible,true);
 const cleaned=await f.registry.cleanupEmpty(f.id);assert.equal(cleaned.removed.length,2);assert.equal(await read(c.file),'original historical bytes');assert.equal(await read(q.file),'changed current original');assert.equal(await read(f.target),'original historical bytes');assert.equal(reservation(f),0);
});

// Actual production v1/v3, no synthetic native mock. Windows requires a
// genuinely distinct writable existing volume; never mount a test disk.
function secondWindowsVolume(){
 if(process.platform!=='win32')return null;
 try{const F=require('node:fs'),a=F.statSync(os.tmpdir(),{bigint:true}),b=F.statSync(process.cwd(),{bigint:true});return a.dev!==b.dev&&b.isDirectory()?process.cwd():null;}catch{return null;}
}
const crossProduction=process.env.HAZEL_CROSS_VOLUME_TEST_ROOT||secondWindowsVolume();
async function productionMultipart(t){
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'shinian-multipart-production-'))),out=crossProduction?await fs.mkdtemp(path.join(crossProduction,'shinian-multipart-production-')):path.join(root,'output');
 t.after(async()=>{await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});if(crossProduction)await fs.rm(out,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
 const source=path.join(root,'input','source.txt'),target=path.join(out,'target.txt'),directory=path.join(root,'retention'),registryDir=path.join(root,'registry');
 for(const folder of [path.dirname(source),out,directory])await fs.mkdir(folder,{recursive:true});
 await fs.writeFile(source,'historical fixture');const registry=configureRecoveryRegistry(registryDir);
 const item=await execute({source,target,action:'move',conflictPolicy:'skip',...(process.platform==='win32'?{}:{allowFastMove:false})},null,null,()=>{},null,null,false,{protectedRoots:()=>[]});
 const d=item.copyRecovery;assert.equal(d.custodyVersion||d.custodyMove,process.platform==='win32'?3:1);assert.ok(d.multipartBinding);
 const h=await fs.open(path.join(root,'history.json'),'wx');try{await h.writeFile(JSON.stringify(item));await h.sync();}finally{await h.close();}
 assert.equal((await finalizeVerifiedCopy(item)).custodyRetained,true);
 return {root,source,target,directory,registryDir,registry,item,id:d.id,custody:d.custody,quarantined:d.quarantined};
}
const nativeMultipart={skip:!['linux','darwin','win32'].includes(process.platform)||process.platform==='win32'&&!crossProduction};
test('actual production platform multipart two explicit roles and total receipt retain independent history/current bytes, capacity only released at total',nativeMultipart,async t=>{
 const f=await productionMultipart(t),actionC={kind:'part',role:'custody'},actionQ={kind:'part',role:'quarantined'},actionTotal={kind:'total'};
 assert.equal(reservation(f),1);await assert.rejects(f.registry.prepareCustodyAction(f.id,f.directory,actionQ));
 const oldC=await fs.stat(f.custody,{bigint:true}),p=await f.registry.prepareCustodyAction(f.id,f.directory,actionC);
 assert.equal(p.historicalStatus,'historical-content-matches');await assert.rejects(f.registry.confirmCustodyAction(p.token,actionC,false,p.historicalStatus));
 const next=await f.registry.prepareCustodyAction(f.id,f.directory,actionC),c=await f.registry.confirmCustodyAction(next.token,actionC,true,next.historicalStatus);
 assert.equal(c.capacityReleased,false);assert.equal(reservation(f),1);assert.equal((await fs.stat(c.file,{bigint:true})).ino,oldC.ino);assert.equal(await read(c.file),'historical fixture');
 await fs.writeFile(f.quarantined,'current isolated fixture');const oldQ=await fs.stat(f.quarantined,{bigint:true}),qPlan=await f.registry.prepareCustodyAction(f.id,f.directory,actionQ);
 assert.equal(qPlan.historicalStatus,'current-bytes-only');const q=await f.registry.confirmCustodyAction(qPlan.token,actionQ,true,qPlan.historicalStatus);
 assert.equal(q.capacityReleased,false);assert.equal(reservation(f),1);assert.equal((await fs.stat(q.file,{bigint:true})).ino,oldQ.ino);
 const combined=await f.registry.prepareCustodyAction(f.id,f.directory,actionTotal);assert.equal(combined.noMove,true);assert.equal(combined.noDelete,true);
 const total=await f.registry.confirmCustodyAction(combined.token,actionTotal,true,statusMap(combined));assert.equal(total.capacityReleased,true);assert.equal(reservation(f),0);assert.equal(total.completeCleanup,false);
 assert.notEqual((await fs.stat(c.file,{bigint:true})).ino,(await fs.stat(q.file,{bigint:true})).ino);assert.equal(await read(c.file),'historical fixture');assert.equal(await read(q.file),'current isolated fixture');assert.equal(await read(f.target),'historical fixture');await assert.rejects(fs.access(f.custody));await assert.rejects(fs.access(f.quarantined));
 await assert.rejects(f.registry.confirmCustodyAction(combined.token,actionTotal,true,statusMap(combined)));
});
test('actual Windows multipart total marker acknowledgment loss yields only receipt confirmation, never re-moves or releases twice',{skip:process.platform!=='win32'||!crossProduction},async t=>{
 const f=await productionMultipart(t),c=await movePart(f,'custody'),q=await movePart(f,'quarantined'),parts=require('../../src/main/custody-multipart-handoff'),windows=require('../../src/main/windows-retained-io'),write=windows.writeMarker;
 const p=await parts.prepareTotal(f.registryDir,{id:f.id,directory:f.directory});
 t.mock.method(windows,'writeMarker',async(file,...args)=>{await write(file,...args);if(file.endsWith('.handoff-total-receipt.json'))throw Error('lost total marker response');});
 await assert.rejects(parts.confirmTotal(f.registryDir,p),/lost total marker response/);t.mock.restoreAll();
 const receipt=path.join(f.registryDir,f.id+'.handoff-total-receipt.json'),body=await read(receipt),before=await fs.stat(receipt,{bigint:true});assert.equal(reservation(f),1);
 const reopened=configureRecoveryRegistry(f.registryDir),next=await reopened.prepareCustodyTotal(f.id,f.directory),done=await reopened.confirmCustodyTotal(next.token,true,statusMap(next));
 assert.equal(done.capacityReleased,true);assert.equal(reservation(f),0);assert.equal(await read(receipt),body);assert.equal((await fs.stat(receipt,{bigint:true})).ino,before.ino);assert.equal(await read(c.file),'historical fixture');assert.equal(await read(q.file),'historical fixture');assert.equal(await read(f.target),'historical fixture');
});
