'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {snapshotApplication,preflightApplication,runApplication,samePlan}=require('../../src/main/open-application');
const {validateWorkflow}=require('../../src/main/workflow-schema');
const media=require('../fixtures/synthetic-media.cjs');
async function actualApp(){return fs.realpath(process.platform==='darwin'?'/System/Applications/Preview.app':process.platform==='win32'?path.join(process.env.SystemRoot,'System32','notepad.exe'):'/usr/bin/true');}
test('actual native executable is pinned by SHA, rejects changed approval and unapproved or nonterminal action',async()=>{
 const app=await actualApp(),proof=await snapshotApplication(app),fresh=await preflightApplication(proof.application);
 assert.match(proof.application.sha256,/^[a-f0-9]{64}$/);assert.ok(samePlan(proof,fresh));
 if(process.platform==='darwin')assert.match(proof.application.infoSha256,/^[a-f0-9]{64}$/);
 await assert.rejects(preflightApplication({...proof.application,sha256:'0'.repeat(64)}),/重新选择/);
 const step={id:'app',type:'openWith',application:{...proof.application,untrusted:'discard'},confirmExternal:true};
 const rule={action:'copy',workflowVersion:1,workflow:[step]};assert.equal(validateWorkflow(rule)[0].application.untrusted,undefined);
 assert.throws(()=>validateWorkflow({...rule,workflow:[{...step,confirmExternal:false}]}),/明确授权/);
 assert.throws(()=>validateWorkflow({...rule,workflow:[step,{id:'later',type:'notify',message:'hi'}]}),/末步/);
});
test('Linux actual executable invocation is submitted, never claims file opened; changed inode and fake content fail', {skip:process.platform!=='linux'},async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'hazel-app-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const app=path.join(root,'viewer'),file=path.join(root,'document.png');await fs.copyFile(await actualApp(),app);await fs.chmod(app,0o700);
 await fs.writeFile(file,media['solid.png']);const proof=await snapshotApplication(app),result=await runApplication(proof.application,proof,file);
 assert.equal(result.desktopRequest,'submitted');assert.equal(result.applicationOpened,'unverified');assert.deepEqual(await fs.readFile(file),media['solid.png']);
 const replacement=path.join(root,'replacement');await fs.copyFile(app,replacement);await fs.chmod(replacement,0o700);await fs.rename(replacement,app);
 await assert.rejects(runApplication(proof.application,proof,file),/预检与执行间变化/);
 const updated=await snapshotApplication(app);await fs.writeFile(file,'synthetic invalid');await assert.rejects(runApplication(updated.application,updated,file),/已核验/);
 const fake=path.join(root,'script');await fs.writeFile(fake,'#!/bin/sh\nexit 0\n',{mode:0o700});await assert.rejects(snapshotApplication(fake),/实际ELF/);
});
test('selected application document rejects changed or linked parent even when the leaf resolves to the same bytes and inode',async t=>{
 const {snapshotDocument,verifyDocument}=require('../../src/main/open-application');
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'hazel-open-parent-')));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const parent=path.join(root,'document-root'),moved=path.join(root,'original-root');await fs.mkdir(parent);const file=path.join(parent,'synthetic.png');await fs.writeFile(file,media['solid.png']);
 const proof=await snapshotDocument(file);await verifyDocument(proof);
 const original=await fs.stat(file,{bigint:true});await fs.rename(parent,moved);await fs.symlink(moved,parent,process.platform==='win32'?'junction':'dir');
 assert.equal((await fs.stat(file,{bigint:true})).ino,original.ino,'same leaf inode through replaced parent');
 assert.deepEqual(await fs.readFile(file),media['solid.png']);
 await assert.rejects(verifyDocument(proof),e=>e.code==='FILE_CHANGED'||/变化|改变/.test(e.message));
 await assert.rejects(snapshotDocument(file),e=>e.code==='FILE_CHANGED'||/变化|改变/.test(e.message));
 assert.deepEqual(await fs.readFile(path.join(moved,'synthetic.png')),media['solid.png']);
});
