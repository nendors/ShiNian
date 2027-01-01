'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{DatabaseSync}=require('node:sqlite');
const {execute}=require('../../src/main/organizer'),{finalizeVerifiedCopy}=require('../../src/main/verified-copy'),{configureRecoveryRegistry}=require('../../src/main/recovery-registry'),handoff=require('../../src/main/custody-handoff'),capacity=require('../../src/main/move-custody-capacity');
const linux={skip:process.platform!=='linux'},present=f=>fs.access(f).then(()=>true,()=>false),data='historical custody bytes';
async function fixture(t){
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'shinian-custody-ancestors-'))),sourceBase=path.join(root,'source-base'),sourceDir=path.join(sourceBase,'selected'),targetDir=path.join(root,'target'),retentionBase=path.join(root,'retention-base'),directory=path.join(retentionBase,'selected'),registryDir=path.join(root,'registry'),source=path.join(sourceDir,'source.txt'),target=path.join(targetDir,'target.txt');
 for(const p of [sourceDir,targetDir,directory])await fs.mkdir(p,{recursive:true});await fs.writeFile(source,data);const registry=configureRecoveryRegistry(registryDir);
 const item=await execute({source,target,action:'move',conflictPolicy:'skip'});assert.equal((await finalizeVerifiedCopy(item)).custodyRetained,true);
 t.after(()=>fs.rm(root,{recursive:true,force:true}));return {root,sourceBase,sourceDir,source,target,retentionBase,directory,registryDir,registry,item,id:item.copyRecovery.id,custody:item.copyRecovery.quarantined};
}
async function substitute(base,selected){const before=await fs.stat(selected,{bigint:true});await fs.rename(base,base+'-old');await fs.mkdir(base);await fs.rename(path.join(base+'-old',path.basename(selected)),selected);assert.equal((await fs.stat(selected,{bigint:true})).ino,before.ino);}
function reserved(f){const db=new DatabaseSync(path.join(f.registryDir,'.move-custody-capacity.sqlite'),{readOnly:true});try{return db.prepare('SELECT count(*) n FROM reservations WHERE id=?').get(f.id).n;}finally{db.close();}}
test('explicit single custody handoff refuses substituted higher target ancestor before any move, intent or capacity release',linux,async t=>{
 const f=await fixture(t),plan=await handoff.prepareHandoff(f.registryDir,{id:f.id,directory:f.directory});let releaseCalls=0;t.mock.method(capacity,'releaseHandoff',()=>{releaseCalls++;throw Error('test blocks any release');});
 await substitute(f.retentionBase,f.directory);
 await assert.rejects(handoff.confirmHandoff(f.registryDir,plan));assert.equal(await present(f.custody),true);assert.equal(await present(plan.target),false);assert.equal(await present(path.join(f.registryDir,f.id+'.handoff-intent.json')),false);assert.equal(releaseCalls,0);assert.equal(reserved(f),1);assert.equal(await fs.readFile(f.custody,'utf8'),data);
});
test('single custody preview refuses lost original source ancestor even when original independent payload remains same inode',linux,async t=>{
 const f=await fixture(t),before=await fs.stat(f.custody,{bigint:true});await substitute(f.sourceBase,f.sourceDir);assert.equal((await fs.stat(f.custody,{bigint:true})).ino,before.ino);
 await assert.rejects(handoff.prepareHandoff(f.registryDir,{id:f.id,directory:f.directory}),/目录身份/);assert.equal(await fs.readFile(f.custody,'utf8'),data);assert.equal(reserved(f),1);assert.equal(await present(path.join(f.registryDir,f.id+'.handoff-intent.json')),false);
});
test('single custody handoff rejects ancestor replacement after durable intent without native movement or release',linux,async t=>{
 const f=await fixture(t),plan=await handoff.prepareHandoff(f.registryDir,{id:f.id,directory:f.directory}),bind=capacity.bindHandoffIntent;let bound=0,releaseCalls=0;
 t.mock.method(capacity,'bindHandoffIntent',(root,id,digest)=>{bound++;return bind(root,id,digest);});
 const open=fs.open;t.mock.method(fs,'open',async(file,...args)=>{const h=await open(file,...args);if(String(file).endsWith('.handoff-intent.json')){const sync=h.sync.bind(h);h.sync=async()=>{await sync();await substitute(f.retentionBase,f.directory);};}return h;});
 t.mock.method(capacity,'releaseHandoff',()=>{releaseCalls++;throw Error('test blocks any release');});
 await assert.rejects(handoff.confirmHandoff(f.registryDir,plan),/目录身份/);assert.equal(bound,1);assert.equal(releaseCalls,0);assert.equal(await present(f.custody),true);assert.equal(await present(plan.target),false);assert.equal(reserved(f),1);
 assert.ok(await present(path.join(f.registryDir,f.id+'.handoff-intent.json')));assert.equal(await present(path.join(f.registryDir,f.id+'.handoff-receipt.json')),false);assert.equal(await fs.readFile(f.custody,'utf8'),data);
});
test('single custody receipt persistence followed by substituted ancestor cannot release capacity; only exact restored chain permits read-only continuation',linux,async t=>{
 const f=await fixture(t),plan=await handoff.prepareHandoff(f.registryDir,{id:f.id,directory:f.directory}),before=await fs.stat(f.custody,{bigint:true});let released=0,replaced=false;
 const open=fs.open;t.mock.method(fs,'open',async(file,...args)=>{const h=await open(file,...args);if(String(file).endsWith('.handoff-receipt.json')&&args[0]==='wx'){const sync=h.sync.bind(h);h.sync=async()=>{await sync();if(!replaced){replaced=true;await substitute(f.retentionBase,f.directory);}};}return h;});
 t.mock.method(capacity,'releaseHandoff',()=>{released++;throw Error('test blocks any release');});
 await assert.rejects(handoff.confirmHandoff(f.registryDir,plan),/目录身份/);assert.equal(replaced,true);assert.equal(released,0);assert.equal(reserved(f),1);assert.equal(await present(f.custody),false);assert.equal((await fs.stat(plan.target,{bigint:true})).ino,before.ino);assert.equal(await fs.readFile(plan.target,'utf8'),data);assert.ok(await present(path.join(f.registryDir,f.id+'.handoff-receipt.json')));
 await assert.rejects(handoff.prepareHandoffResume(f.registryDir,{id:f.id,directory:f.directory}),/目录身份/);
 await fs.rename(f.directory,path.join(f.retentionBase+'-old','selected'));await fs.rename(f.retentionBase,f.retentionBase+'-replacement');await fs.rename(f.retentionBase+'-old',f.retentionBase);
 const resumed=await handoff.prepareHandoffResume(f.registryDir,{id:f.id,directory:f.directory});assert.equal(resumed.target,plan.target);assert.ok(resumed.receiptDigest);assert.equal(reserved(f),1);assert.equal(released,0);assert.equal(await fs.readFile(f.target,'utf8'),data);
});
test('legacy single handoff intent lacking original dual ancestor binding cannot authorize capacity continuation',linux,async t=>{
 const f=await fixture(t),plan=await handoff.prepareHandoff(f.registryDir,{id:f.id,directory:f.directory}),old=structuredClone(plan);delete old.sourceAncestorChain;delete old.targetAncestorChain;
 const body=JSON.stringify(old),intent=path.join(f.registryDir,f.id+'.handoff-intent.json');await handoff.durable(intent,body);capacity.bindHandoffIntent(f.registryDir,f.id,handoff.digest(body));await handoff.moveBound(plan);
 let released=0;t.mock.method(capacity,'releaseHandoff',()=>{released++;throw Error('test blocks any release');});
 await assert.rejects(handoff.prepareHandoffResume(f.registryDir,{id:f.id,directory:f.directory}),/旧移交意图缺原双目录链/);
 assert.equal(reserved(f),1);assert.equal(released,0);assert.equal(await present(f.custody),false);assert.equal(await fs.readFile(plan.target,'utf8'),data);assert.equal(await fs.readFile(f.target,'utf8'),data);
});
