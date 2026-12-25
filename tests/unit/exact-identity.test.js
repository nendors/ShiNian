'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{createHash}=require('node:crypto');
const {sameIdentity,sameRevision,sameObjectId}=require('../../src/main/safe-install'),{proofOf,compareProof}=require('../../src/main/recovery-format'),{lstatExact}=require('../../src/main/exact-stat'),{signature,legacySignature,stableSignature}=require('../../src/shared/file-signature'),filesystem=require('../../src/main/filesystem'),{WorkflowJournal}=require('../../src/main/workflow-journal');
test('adjacent 64-bit identities with identical rounded Number IDs cannot authorize mutation or recovery',()=>{
 const mk=ino=>({kind:'file',type:'file',dev:1,ino:Number(ino),devExact:'1',inoExact:String(ino),size:5,sizeExact:'5',mtimeMs:1,mtimeNsExact:'1000001',ctimeMs:1,ctimeNsExact:'1000001'});
 const a=mk(9007199254740992n),b=mk(9007199254740993n);assert.equal(a.ino,b.ino);assert.equal(sameIdentity(a,b),false);assert.equal(compareProof(proofOf(a),proofOf(b)),'identity-different');
 const legacy={...a};delete legacy.devExact;delete legacy.inoExact;assert.equal(sameObjectId(a,legacy),false);assert.equal(compareProof(proofOf(a),proofOf(legacy)),'unverified');
 assert.notEqual(signature(a),signature(b));assert.notEqual(stableSignature(a),stableSignature(b));assert.equal(stableSignature(a),stableSignature({...a,ctimeNsExact:'1000002'}));assert.equal(legacySignature(a),legacySignature(b));
 assert.equal(sameRevision(a,{...a,ctimeNsExact:'1000002'}),false);assert.equal(sameIdentity(a,{...a,ctimeNsExact:'1000002'}),true);
});
test('native exact identity matches BigInt lstat, same object survives real hardlink; worker retains proof strings',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-exact-'));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));const a=path.join(root,'a'),b=path.join(root,'b');await fs.writeFile(a,'data');
 const actual=await fs.lstat(a,{bigint:true}),first=await lstatExact(a);assert.equal(first.inoExact,String(actual.ino));assert.equal(first.devExact,String(actual.dev));assert.equal(first.mtimeNsExact,String(actual.mtimeNs));
 await fs.link(a,b);const one=await filesystem.lstat(a),two=await filesystem.lstat(b);assert.equal(one.inoExact,first.inoExact);assert.equal(sameIdentity(one,two),true);
 assert.equal(compareProof(proofOf(one),proofOf(two)),'identity-and-metadata-same');await fs.unlink(b);await fs.writeFile(b,'data');assert.equal(sameIdentity(await filesystem.lstat(a),await filesystem.lstat(b)),false);
});
test('workflow exact identity migration still blocks a legacy completed or interrupted attempt rather than replaying',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-exact-workflow-')),source=path.join(root,'file.txt');await fs.writeFile(source,'content');
 const db=new WorkflowJournal(path.join(root,'state.sqlite'));t.after(async()=>{db.close();await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
 const stat={...await filesystem.lstat(source),workflowFingerprint:await filesystem.fingerprint(source)},item={source,ruleId:'old',workflowPlan:{ruleVersion:'abc',preview:[]}};
 const keys=db.keys(item,stat),oldIdentity=stat.dev+':'+stat.ino,oldRevision=legacySignature(stat)+':'+stat.workflowFingerprint,oldKey=createHash('sha256').update(JSON.stringify([keys.sourceKey,oldIdentity,oldRevision,'old','abc'])).digest('hex');
 assert.notEqual(keys.key,oldKey);db.db.prepare("INSERT INTO runs VALUES (?,?,?,?,?,?,?,'done',1,?,'[]',?)").run('old-done',oldKey,keys.sourceKey,oldIdentity,oldRevision,'old','abc',JSON.stringify(item.workflowPlan),new Date().toISOString());
 assert.deepEqual(db.begin(item,stat),{id:'old-done',blocked:true,phase:'done'});
 db.db.prepare("UPDATE runs SET phase='failed' WHERE id='old-done'").run();
 assert.deepEqual(db.begin({...item,workflowPlan:{ruleVersion:'new',preview:[]}},stat),{id:'old-done',blocked:true,phase:'failed'});
});
