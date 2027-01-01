'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{DatabaseSync}=require('node:sqlite');
const {execute}=require('../../src/main/organizer'),{finalizeVerifiedCopy}=require('../../src/main/verified-copy'),{configureRecoveryRegistry}=require('../../src/main/recovery-registry'),parts=require('../../src/main/custody-multipart-handoff');
const linux={skip:process.platform!=='linux'},bytes='original ancestor binding';
async function fixture(t){
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'shinian-original-ancestors-'))),sourceBase=path.join(root,'source-base'),source=path.join(sourceBase,'selected','source'),targetBase=path.join(root,'target-base'),target=path.join(targetBase,'selected','target'),directory=path.join(root,'retention'),registryDir=path.join(root,'registry');
 t.after(()=>fs.rm(root,{recursive:true,force:true}));for(const dir of [path.dirname(source),path.dirname(target),directory])await fs.mkdir(dir,{recursive:true});await fs.writeFile(source,bytes);configureRecoveryRegistry(registryDir);
 const item=await execute({source,target,action:'move',allowFastMove:false}),d=item.copyRecovery;assert.equal(d.custodyMove,1);return {root,source,target,sourceBase,targetBase,directory,registryDir,item,d};
}
async function substitute(base){const selected=path.join(base,'selected'),before=await fs.stat(selected,{bigint:true});await fs.rename(base,base+'-original');await fs.mkdir(base);await fs.rename(path.join(base+'-original','selected'),selected);assert.equal((await fs.stat(selected,{bigint:true})).ino,before.ino);}
function reservation(f){const db=new DatabaseSync(path.join(f.registryDir,'.move-custody-capacity.sqlite'),{readOnly:true});try{return db.prepare('SELECT count(*) n FROM reservations WHERE id=?').get(f.d.id).n;}finally{db.close();}}
test('v1 historical custody cannot freshly prepare after original source ancestor replaced',linux,async t=>{
 const f=await fixture(t);assert.equal((await finalizeVerifiedCopy(f.item)).custodyRetained,true);await substitute(f.sourceBase);
 await assert.rejects(parts.preparePart(f.registryDir,{id:f.d.id,directory:f.directory,role:'custody'}));assert.equal(reservation(f),1);assert.equal(await fs.readFile(f.d.custody,'utf8'),bytes);assert.equal(await fs.readFile(f.d.quarantined,'utf8'),bytes);assert.equal(await fs.readFile(f.target,'utf8'),bytes);
});
test('v1 historical custody history finalization cannot adopt substituted target ancestor',linux,async t=>{
 const f=await fixture(t);await substitute(f.targetBase);const result=await finalizeVerifiedCopy(f.item);assert.notEqual(result.custodyRetained,true);assert.equal(reservation(f),1);assert.equal(await fs.readFile(f.d.custody,'utf8'),bytes);assert.equal(await fs.readFile(f.d.quarantined,'utf8'),bytes);assert.equal(await fs.readFile(f.target,'utf8'),bytes);
});
async function crossFixture(t){
 const f=await fixtureBase(t),out=await fs.mkdtemp(path.join(process.env.HAZEL_CROSS_VOLUME_TEST_ROOT,'shinian-original-v3-'));
 t.after(()=>fs.rm(out,{recursive:true,force:true}));f.targetBase=path.join(out,'target-base');f.target=path.join(f.targetBase,'selected','target');await fs.mkdir(path.dirname(f.target),{recursive:true});
 const actual=require('../../src/main/filesystem'),q=require('../../src/main/private-quarantine'),{executeNativeCrossVolumeMove}=require('../../src/main/native-cross-volume');
 assert.notEqual((await fs.stat(f.source)).dev,(await fs.stat(out)).dev);
 f.item=await executeNativeCrossVolumeMove({source:f.source,target:f.target,action:'move',conflictPolicy:'skip'},await actual.lstat(f.source),null,null,()=>{},null,{residentCheck:async()=>{},moveExclusive:q.moveExclusive});f.d=f.item.copyRecovery;assert.equal(f.d.custodyVersion,3);return f;
}
async function fixtureBase(t){
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'shinian-origin-roles-'))),sourceBase=path.join(root,'source-base'),source=path.join(sourceBase,'selected','source'),targetBase=path.join(root,'target-base'),target=path.join(targetBase,'selected','target'),directory=path.join(root,'retention'),registryDir=path.join(root,'registry');
 t.after(()=>fs.rm(root,{recursive:true,force:true}));for(const dir of [path.dirname(source),path.dirname(target),directory])await fs.mkdir(dir,{recursive:true});await fs.writeFile(source,bytes);configureRecoveryRegistry(registryDir);return {root,source,target,sourceBase,targetBase,directory,registryDir};
}
const cross={skip:process.platform!=='linux'||!process.env.HAZEL_CROSS_VOLUME_TEST_ROOT};
test('v3 real second-volume historical custody refuses fresh preflight after original source ancestor replacement',cross,async t=>{
 const f=await crossFixture(t);assert.equal((await finalizeVerifiedCopy(f.item)).custodyRetained,true);await substitute(f.sourceBase);
 await assert.rejects(parts.preparePart(f.registryDir,{id:f.d.id,directory:f.directory,role:'custody'}));assert.equal(reservation(f),1);assert.equal(await fs.readFile(f.d.custody,'utf8'),bytes);assert.equal(await fs.readFile(f.d.quarantined,'utf8'),bytes);assert.equal(await fs.readFile(f.target,'utf8'),bytes);
});
test('v3 real second-volume history finalization refuses original target ancestor replacement',cross,async t=>{
 const f=await crossFixture(t);await substitute(f.targetBase);const result=await finalizeVerifiedCopy(f.item);assert.notEqual(result.custodyRetained,true);assert.equal(reservation(f),1);assert.equal(await fs.readFile(f.d.custody,'utf8'),bytes);assert.equal(await fs.readFile(f.d.quarantined,'utf8'),bytes);assert.equal(await fs.readFile(f.target,'utf8'),bytes);
});
async function undoFixture(t){
 const f=await fixtureBase(t);const item=await execute({source:f.source,target:f.target,action:'copy'});await finalizeVerifiedCopy(item);const {undo}=require('../../src/main/undo');f.item=await undo(item);f.d=f.item.undoRecovery;assert.equal(f.d.custodyVersion,4);return f;
}
test('v4 copy undo history cannot be confirmed after original candidate ancestor replacement',linux,async t=>{
 const f=await undoFixture(t);await substitute(f.targetBase);const result=await require('../../src/main/retire-copy').finalizeRetiredCopy(f.d);assert.notEqual(result.custodyRetained,true);assert.equal(reservation(f),1);assert.equal(await fs.readFile(f.d.custody,'utf8'),bytes);assert.equal(await fs.readFile(f.d.quarantined,'utf8'),bytes);assert.equal(await fs.readFile(f.source,'utf8'),bytes);
});
test('v4 historical candidate cannot freshly prepare after original candidate parent chain replacement',linux,async t=>{
 const f=await undoFixture(t);assert.equal((await require('../../src/main/retire-copy').finalizeRetiredCopy(f.d)).custodyRetained,true);await substitute(f.targetBase);
 await assert.rejects(parts.preparePart(f.registryDir,{id:f.d.id,directory:f.directory,role:'custody',custodyVersion:4}));assert.equal(reservation(f),1);assert.equal(await fs.readFile(f.d.custody,'utf8'),bytes);assert.equal(await fs.readFile(f.d.quarantined,'utf8'),bytes);assert.equal(await fs.readFile(f.source,'utf8'),bytes);
});
