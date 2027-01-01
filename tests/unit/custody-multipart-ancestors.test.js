'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{DatabaseSync}=require('node:sqlite');
const {execute}=require('../../src/main/organizer'),{finalizeVerifiedCopy}=require('../../src/main/verified-copy'),{configureRecoveryRegistry}=require('../../src/main/recovery-registry'),parts=require('../../src/main/custody-multipart-handoff'),ledger=require('../../src/main/move-custody-capacity');
const linux={skip:process.platform!=='linux'},present=f=>fs.access(f).then(()=>true,()=>false),bytes='multipart historical';
async function fixture(t){
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'shinian-multipart-ancestors-'))),source=path.join(root,'input','source.txt'),target=path.join(root,'output','target.txt'),retentionBase=path.join(root,'retention-base'),directory=path.join(retentionBase,'selected'),registryDir=path.join(root,'registry');
 for(const p of [path.dirname(source),path.dirname(target),directory])await fs.mkdir(p,{recursive:true});await fs.writeFile(source,bytes);const registry=configureRecoveryRegistry(registryDir);
 t.after(()=>fs.rm(root,{recursive:true,force:true}));const item=await execute({source,target,action:'move',allowFastMove:false});assert.equal((await finalizeVerifiedCopy(item)).custodyRetained,true);
 return {root,source,target,retentionBase,directory,registryDir,registry,item,id:item.copyRecovery.id,custody:item.copyRecovery.custody,quarantined:item.copyRecovery.quarantined};
}
async function substitute(f){const before=await fs.stat(f.directory,{bigint:true});await fs.rename(f.retentionBase,f.retentionBase+'-original');await fs.mkdir(f.retentionBase);await fs.rename(path.join(f.retentionBase+'-original','selected'),f.directory);assert.equal((await fs.stat(f.directory,{bigint:true})).ino,before.ino);}
function reservation(f){const db=new DatabaseSync(path.join(f.registryDir,'.move-custody-capacity.sqlite'),{readOnly:true});try{return db.prepare('SELECT count(*) n FROM reservations WHERE id=?').get(f.id).n;}finally{db.close();}}
const prepare=(f,role)=>parts.preparePart(f.registryDir,{id:f.id,directory:f.directory,role});
test('multipart role preview refuses replaced higher retention ancestor before first historical custody movement',linux,async t=>{
 const f=await fixture(t),p=await prepare(f,'custody');await substitute(f);
 await assert.rejects(parts.confirmPart(f.registryDir,p));assert.ok(await present(f.custody));assert.equal(await present(p.target),false);assert.equal(await present(path.join(f.registryDir,f.id+'.handoff-custody-intent.json')),false);assert.equal(reservation(f),1);assert.equal(await fs.readFile(f.custody,'utf8'),bytes);assert.equal(await fs.readFile(f.quarantined,'utf8'),bytes);
});
test('multipart total cannot authorize capacity release after selected retention ancestor replacement while both retained objects remain unchanged',linux,async t=>{
 const f=await fixture(t),c=await parts.confirmPart(f.registryDir,await prepare(f,'custody')),q=await parts.confirmPart(f.registryDir,await prepare(f,'quarantined')),p=await parts.prepareTotal(f.registryDir,{id:f.id,directory:f.directory});let releases=0;
 t.mock.method(ledger,'releaseMultipartHandoff',()=>{releases++;throw Error('test prevents any release');});
 const cis=await fs.stat(c.file,{bigint:true}),qis=await fs.stat(q.file,{bigint:true});await substitute(f);
 await assert.rejects(parts.confirmTotal(f.registryDir,p));assert.equal(releases,0);assert.equal(await present(path.join(f.registryDir,f.id+'.handoff-total-receipt.json')),false);assert.equal(reservation(f),1);assert.equal((await fs.stat(c.file,{bigint:true})).ino,cis.ino);assert.equal((await fs.stat(q.file,{bigint:true})).ino,qis.ino);assert.equal(await fs.readFile(c.file,'utf8'),bytes);assert.equal(await fs.readFile(q.file,'utf8'),bytes);
});
test('multipart historical C receipt cannot authorize Q after higher retention ancestor replacement',linux,async t=>{
 const f=await fixture(t),c=await parts.confirmPart(f.registryDir,await prepare(f,'custody'));await substitute(f);
 await assert.rejects(prepare(f,'quarantined'),/目录身份/);assert.ok(await present(f.quarantined));assert.equal(await fs.readFile(f.quarantined,'utf8'),bytes);assert.equal(await fs.readFile(c.file,'utf8'),bytes);assert.equal(reservation(f),1);
});
test('multipart total receipt persistence followed by original ancestor substitution retains quota and both exact objects',linux,async t=>{
 const f=await fixture(t),c=await parts.confirmPart(f.registryDir,await prepare(f,'custody')),q=await parts.confirmPart(f.registryDir,await prepare(f,'quarantined')),p=await parts.prepareTotal(f.registryDir,{id:f.id,directory:f.directory});let releases=0,changed=false;
 t.mock.method(ledger,'releaseMultipartHandoff',()=>{releases++;throw Error('test prevents any release');});
 const open=fs.open;t.mock.method(fs,'open',async(file,...args)=>{const h=await open(file,...args);if(String(file).endsWith('.handoff-total-receipt.json')&&args[0]==='wx'){const sync=h.sync.bind(h);h.sync=async()=>{await sync();if(!changed){changed=true;await substitute(f);}};}return h;});
 await assert.rejects(parts.confirmTotal(f.registryDir,p),/目录身份/);assert.equal(changed,true);assert.equal(releases,0);assert.equal(reservation(f),1);assert.ok(await present(path.join(f.registryDir,f.id+'.handoff-total-receipt.json')));assert.equal(await fs.readFile(c.file,'utf8'),bytes);assert.equal(await fs.readFile(q.file,'utf8'),bytes);
 await fs.rename(f.directory,path.join(f.retentionBase+'-original','selected'));await fs.rename(f.retentionBase,f.retentionBase+'-replacement');await fs.rename(f.retentionBase+'-original',f.retentionBase);
 const again=await parts.prepareTotal(f.registryDir,{id:f.id,directory:f.directory});assert.ok(again.existingDigest);assert.equal(reservation(f),1);assert.equal(releases,0);
});
test('multipart earlier unbound part intent cannot be adopted for receipt continuation',linux,async t=>{
 const f=await fixture(t),plan=await prepare(f,'custody'),handoff=require('../../src/main/custody-handoff'),old=structuredClone(plan);delete old.sourceAncestorChain;delete old.targetAncestorChain;delete old.sourceProof.birthtimeNsExact;
 const body=JSON.stringify(old),intent=path.join(f.registryDir,f.id+'.handoff-custody-intent.json');await handoff.durable(intent,body);ledger.partLedger(f.registryDir,f.id,'custody',handoff.digest(body),null);await handoff.moveBound(plan);
 await assert.rejects(parts.preparePartResume(f.registryDir,{id:f.id,directory:f.directory,role:'custody'}),/旧多件意图缺原双目录链/);
 assert.equal(reservation(f),1);assert.equal(await fs.readFile(plan.target,'utf8'),bytes);assert.equal(await fs.readFile(f.quarantined,'utf8'),bytes);assert.equal(await present(path.join(f.registryDir,f.id+'.handoff-custody-receipt.json')),false);
});
test('v4 copy-undo multipart historical custody also rejects replaced retention ancestor before role movement',linux,async t=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'shinian-multipart-v4-ancestors-'))),source=path.join(root,'source'),target=path.join(root,'target'),retentionBase=path.join(root,'retention-base'),directory=path.join(retentionBase,'selected'),registryDir=path.join(root,'registry');
 t.after(()=>fs.rm(root,{recursive:true,force:true}));await fs.mkdir(directory,{recursive:true});await fs.writeFile(source,bytes);configureRecoveryRegistry(registryDir);
 const item=await execute({source,target,action:'copy'});await finalizeVerifiedCopy(item);const {undo,persistUndoHistory}=require('../../src/main/undo'),out=await undo(item),d=out.undoRecovery;await persistUndoHistory({save:async()=>{}},[out]);assert.equal(d.custodyVersion,4);
 const f={root,source,target,directory,retentionBase,registryDir,id:d.id,custody:d.custody,quarantined:d.quarantined},plan=await parts.preparePart(registryDir,{id:d.id,directory,role:'custody',custodyVersion:4});await substitute(f);
 await assert.rejects(parts.confirmPart(registryDir,plan));assert.equal(reservation(f),1);assert.equal(await present(plan.target),false);assert.equal(await fs.readFile(d.custody,'utf8'),bytes);assert.equal(await fs.readFile(d.quarantined,'utf8'),bytes);assert.equal(await fs.readFile(source,'utf8'),bytes);
});
