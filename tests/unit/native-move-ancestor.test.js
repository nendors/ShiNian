'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {execute}=require('../../src/main/organizer'),{configureRecoveryRegistry,listRecoveryTransactions}=require('../../src/main/recovery-registry'),handoff=require('../../src/main/custody-handoff');
const linux={skip:process.platform!=='linux'},present=f=>fs.access(f).then(()=>true,()=>false),data='original ordinary move bytes';
async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-native-ordinary-ancestor-')),fromBase=path.join(root,'from-base'),toBase=path.join(root,'to-base'),from=path.join(fromBase,'selected'),to=path.join(toBase,'selected'),source=path.join(from,'source.txt'),target=path.join(to,'target.txt'),registry=path.join(root,'registry');
 await fs.mkdir(from,{recursive:true});await fs.mkdir(to,{recursive:true});await fs.writeFile(source,data);configureRecoveryRegistry(registry);t.after(()=>fs.rm(root,{recursive:true,force:true}));
 return {root,fromBase,toBase,from,to,source,target,registry};
}
test('actual ordinary native move must reject either replaced ancestor at native boundary even if selected immediate directory inode remains',linux,async t=>{
 for(const side of ['target','source'])await t.test(side,async sub=>{
  const f=await fixture(sub),base=side==='target'?f.toBase:f.fromBase,selected=side==='target'?f.to:f.from,original=await fs.stat(selected,{bigint:true}),move=handoff.moveBound;let calls=0;
  sub.mock.method(handoff,'moveBound',async plan=>{calls++;await fs.rename(base,base+'-original');await fs.mkdir(base);await fs.rename(path.join(base+'-original','selected'),selected);assert.equal((await fs.stat(selected,{bigint:true})).ino,original.ino);return move(plan);});
  await assert.rejects(execute({source:f.source,target:f.target,action:'move',conflictPolicy:'skip'}));assert.equal(calls,1);assert.equal(await present(f.source),true);assert.equal(await present(f.target),false);assert.equal(await fs.readFile(f.source,'utf8'),data);
  const record=(await listRecoveryTransactions()).transactions.find(x=>x.operation==='native-move');assert.ok(record);assert.equal(await fs.readFile(record.locations.quarantined.file,'utf8'),data);assert.ok(await present(base+'-original'));
 });
});
test('ordinary native move durable evidence binds original full parents and history finalization cannot adopt replacement ancestor',linux,async t=>{
 const f=await fixture(t),item=await execute({source:f.source,target:f.target,action:'move',conflictPolicy:'skip'}),d=item.copyRecovery,{nativeChainRegistration}=require('../../src/main/recovery-registry'),{finalizeVerifiedCopy}=require('../../src/main/verified-copy'),reg=await nativeChainRegistration(d.id);
 assert.equal(item.nativeIndexCompatibleMove,true);assert.equal(d.custodyVersion,2);assert.deepEqual(reg.record.workflowBinding,d.workflowBinding);assert.ok(d.workflowBinding.sourceParents.length>2);assert.ok(d.workflowBinding.targetParents.length>2);
 const before=await fs.stat(f.target,{bigint:true});await fs.rename(f.toBase,f.toBase+'-original');await fs.mkdir(f.toBase);await fs.rename(path.join(f.toBase+'-original','selected'),f.to);
 assert.equal((await fs.stat(f.target,{bigint:true})).ino,before.ino);const outcome=await finalizeVerifiedCopy(item);assert.equal(outcome.complete,false);assert.equal(outcome.custodyRetained,undefined);assert.match(outcome.reason,/目录身份/);assert.equal((await nativeChainRegistration(d.id)).phase,'cleanup-pending');assert.equal(await fs.readFile(d.quarantined,'utf8'),data);assert.equal(await fs.readFile(f.target,'utf8'),data);
});
