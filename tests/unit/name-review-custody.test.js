'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {NameReview}=require('../../src/main/name-review'),{configureRecoveryRegistry,inspectRecoveryTransaction}=require('../../src/main/recovery-registry'),{execute}=require('../../src/main/organizer'),{finalizeVerifiedCopy}=require('../../src/main/verified-copy'),{undo,persistUndoHistory}=require('../../src/main/undo'),handoff=require('../../src/main/custody-handoff'),filesystem=require('../../src/main/filesystem');
const linux={skip:process.platform!=='linux'},present=file=>fs.access(file).then(()=>true,()=>false);
async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'manual-bound-')),outer=path.join(root,'outer'),parent=path.join(outer,'inner'),source=path.join(parent,'untitled.txt'),folder=path.join(root,'registry'),history=[],settings={nameLearning:false};
 t.after(()=>fs.rm(root,{recursive:true,force:true}));await fs.mkdir(parent,{recursive:true});await fs.writeFile(source,'original bytes');
 const registry=configureRecoveryRegistry(folder);let saved=0;
 const review=new NameReview({history:()=>history,settings:()=>settings,dataDirectory:path.join(root,'app-data'),recognizer:{text:async()=>({text:'标题：项目管理通知'})},saveHistory:async()=>{const h=await fs.open(path.join(root,'history-'+(++saved)+'.json'),'wx');try{await h.writeFile(JSON.stringify(history));await h.sync();}finally{await h.close();}}});
 const scan=async()=>{await review.scan(parent,true);return review.prepare(review.list({scope:'selected',mode:'all'}).items.find(x=>x.file===source).id);};
 return {root,outer,parent,source,folder,registry,review,history,settings,scan,saved:()=>saved};
}
async function oldAncestor(f){await fs.rename(f.outer,f.outer+'-old');await fs.mkdir(f.outer);await fs.rename(path.join(f.outer+'-old','inner'),f.parent);}
test('manual preview bound v2 rename and reverse preserve public inode and independent backup, no legacy link',linux,async t=>{
 const f=await fixture(t),before=await fs.stat(f.source,{bigint:true}),preview=await f.scan(),link=t.mock.method(filesystem,'link',async()=>assert.fail('no legacy hardlink'));
 const result=await f.review.confirm(preview.token,'report.txt',false),item=result.updated,d=item.copyRecovery;
 assert.equal(d.custodyVersion,2);assert.equal(item.manualNameReview,true);assert.equal(item.inPlaceRename,true);assert.equal(f.saved(),1);
 assert.equal((await fs.stat(item.target,{bigint:true})).ino,before.ino);assert.notEqual((await fs.stat(d.quarantined,{bigint:true})).ino,before.ino);assert.equal(await fs.readFile(d.quarantined,'utf8'),'original bytes');assert.equal(await present(f.source),false);
 assert.equal((await inspectRecoveryTransaction(d.id)).phase,'custody-retained');assert.equal(link.mock.calls.length,0);await assert.rejects(f.review.confirm(preview.token,'other.txt',false),/过期/);
 const reversed=await undo(item);await persistUndoHistory({save:async()=>{}},[reversed]);assert.equal(reversed.undoRecovery.copyRecovery.custodyVersion,2);assert.equal((await fs.stat(f.source,{bigint:true})).ino,before.ino);assert.equal(await fs.readFile(f.source,'utf8'),'original bytes');
 const dir=path.join(f.root,'retention');await fs.mkdir(dir);const p=await f.registry.prepareCustodyHandoff(d.id,dir),transfer=await f.registry.confirmCustodyHandoff(p.token,true);assert.equal(transfer.capacityReleased,true);assert.equal(await fs.readFile(transfer.file,'utf8'),'original bytes');
});
test('repeated manual naming of existing copied history keeps original operation and all recovery IDs; undo remains copy undo',linux,async t=>{
 const f=await fixture(t),witness=path.join(f.root,'witness.txt');await fs.writeFile(witness,'original bytes');await fs.unlink(f.source);
 const original=await execute({source:witness,target:f.source,action:'copy'});await finalizeVerifiedCopy(original);original.id='copy-history';f.history.push(original);
 const p1=await f.review.prepare(original.id),one=(await f.review.confirm(p1.token,'first.txt',false)).updated,d1=one.nameReviewRecovery.copyRecovery;
 const p2=await f.review.prepare(original.id),two=(await f.review.confirm(p2.token,'second.txt',false)).updated,d2=two.nameReviewRecovery.copyRecovery;
 assert.equal(two.id,original.id);assert.equal(two.source,witness);assert.equal(two.action,'copy');assert.equal(two.undoFingerprint,original.undoFingerprint);assert.deepEqual(two.nameReviewRecoveries.map(x=>x.copyRecovery.id),[d1.id,d2.id]);
 for(const d of [d1,d2])assert.equal(await fs.readFile(d.quarantined,'utf8'),'original bytes');
 const result=await undo(two),d=result.undoRecovery;assert.equal(d.kind,'copy');assert.equal(d.custodyVersion,4);await persistUndoHistory({save:async()=>{}},[result]);assert.equal(await fs.readFile(witness,'utf8'),'original bytes');assert.equal(await present(two.target),false);assert.equal(await fs.readFile(d.custody,'utf8'),'original bytes');
});
test('manual naming existing move keeps original source; undo restores original (not intermediate rename) with same inode',linux,async t=>{
 const f=await fixture(t),witness=path.join(f.root,'original.txt');await fs.rename(f.source,witness);const before=await fs.stat(witness,{bigint:true});
 const original=await execute({source:witness,target:f.source,action:'move'});await finalizeVerifiedCopy(original);original.id='move-history';f.history.push(original);
 const p=await f.review.prepare(original.id),renamed=(await f.review.confirm(p.token,'report.txt',false)).updated;assert.equal(renamed.source,witness);assert.equal(renamed.action,'move');assert.equal(renamed.copyRecovery.id,original.copyRecovery.id);assert.notEqual(renamed.nameReviewRecovery.copyRecovery.id,original.copyRecovery.id);
 const result=await undo(renamed);await persistUndoHistory({save:async()=>{}},[result]);assert.equal(await fs.readFile(witness,'utf8'),'original bytes');assert.equal((await fs.stat(witness,{bigint:true})).ino,before.ino);assert.equal(await present(f.source),false);assert.equal(await present(renamed.target),false);
});
test('manual bound ancestor changed at kernel helper entry refuses rename, retains C, no history or fallback',linux,async t=>{
 const f=await fixture(t),preview=await f.scan(),move=handoff.moveBound,link=t.mock.method(filesystem,'link',async()=>assert.fail('no fallback'));let hit=false;
 t.mock.method(handoff,'moveBound',async p=>{hit=true;await oldAncestor(f);return move(p);});
 await assert.rejects(f.review.confirm(preview.token,'report.txt',false),{code:'SOURCE_CLEANUP_FAILED'});assert.ok(hit);assert.equal(link.mock.calls.length,0);assert.equal(f.saved(),0);assert.equal(await fs.readFile(f.source,'utf8'),'original bytes');assert.equal(await present(path.join(f.parent,'report.txt')),false);
 const r=(await f.registry.list()).transactions[0];assert.equal(r.phase,'recovery-required');assert.equal(await fs.readFile(r.locations.quarantined.file,'utf8'),'original bytes');await assert.rejects(f.review.confirm(preview.token,'report.txt',false),/过期/);
});
test('folded alias preview never authorizes comparison or recycle and exact kernel competitor stays intact',linux,async t=>{
 const f=await fixture(t),preview=await f.scan(),folded=path.join(f.parent,'REPORT.TXT'),target=path.join(f.parent,'report.txt');await fs.writeFile(folded,'competing');
 const info=await f.review.checkTarget(preview.token,'report.txt');assert.equal(info.status,'collision');assert.equal(info.existingId,undefined);assert.ok(info.alternate);
 await assert.rejects(f.review.confirm(preview.token,'report.txt',false),/同名|等价名称/);assert.equal(await fs.readFile(folded,'utf8'),'competing');await fs.unlink(folded);
 const next=await f.scan(),move=handoff.moveBound;
 t.mock.method(handoff,'moveBound',async p=>{await fs.writeFile(target,'exact competitor',{flag:'wx'});return move(p);});
 await assert.rejects(f.review.confirm(next.token,'report.txt',false),{code:'SOURCE_CLEANUP_FAILED'});assert.equal(await fs.readFile(target,'utf8'),'exact competitor');assert.equal(await fs.readFile(f.source,'utf8'),'original bytes');assert.equal(f.saved(),0);
});
test('preview history contract changes before and during kernel move never rebind to another history operation',linux,async t=>{
 for(const during of [false,true])await t.test(String(during),async sub=>{
  const f=await fixture(sub);f.history.push({id:'id',source:path.join(f.root,'source-before.txt'),target:f.source,action:'move',undoFingerprint:await filesystem.fingerprint(f.source)});
  const preview=await f.review.prepare('id'),target=path.join(f.parent,'report.txt'),modify=()=>{f.history[0].source=path.join(f.root,'changed-origin.txt');};
  if(!during)modify();else{const move=handoff.moveBound;sub.mock.method(handoff,'moveBound',async p=>{const x=await move(p);modify();return x;});}
  await assert.rejects(f.review.confirm(preview.token,'report.txt',false),/历史关联/);assert.equal(f.saved(),0);
  if(!during){assert.equal(await fs.readFile(f.source,'utf8'),'original bytes');assert.equal(await present(target),false);}
  else{assert.equal(await fs.readFile(target,'utf8'),'original bytes');const r=(await f.registry.list()).transactions[0];assert.equal(r.phase,'recovery-required');assert.equal(await fs.readFile(r.locations.quarantined.file,'utf8'),'original bytes');assert.equal(f.history[0].target,f.source);}
 });
});
test('history persistence failure retains independent manual custody and no false completed state',linux,async t=>{
 const f=await fixture(t),preview=await f.scan();f.review.saveHistory=async()=>{throw Error('synthetic history fsync failure');};
 await assert.rejects(f.review.confirm(preview.token,'report.txt',false),/history fsync/);const item=f.history[0],d=item.copyRecovery;
 assert.equal(await fs.readFile(item.target,'utf8'),'original bytes');assert.equal(await fs.readFile(d.quarantined,'utf8'),'original bytes');assert.equal((await inspectRecoveryTransaction(d.id)).phase,'source-cleanup-finished');assert.equal(await present(f.source),false);
});
test('Linux manual confirmation refuses unavailable custody capacity and hardlinked candidates without falling back to old paths',linux,async t=>{
 for(const kind of ['capacity','hardlink'])await t.test(kind,async sub=>{
  const f=await fixture(sub),preview=await f.scan(),link=sub.mock.method(filesystem,'link',async()=>assert.fail('legacy link forbidden')),batch=require('../../src/main/rename-history'),fallback=sub.mock.method(batch,'renameHistoryEntries',async()=>assert.fail('unbound fallback forbidden'));
  if(kind==='capacity'){const capacity=require('../../src/main/move-custody-capacity'),reserve=capacity.reserveCustody;sub.mock.method(capacity,'reserveCustody',(...args)=>reserve(args[0],args[1],capacity.MAX_BYTES+1,args[3]));}
  else await fs.link(f.source,path.join(f.parent,'alias.txt'));
  await assert.rejects(f.review.confirm(preview.token,'report.txt',false));assert.equal(await fs.readFile(f.source,'utf8'),'original bytes');assert.equal(await present(path.join(f.parent,'report.txt')),false);assert.equal(f.saved(),0);assert.equal(link.mock.calls.length,0);assert.equal(fallback.mock.calls.length,0);
 });
});
