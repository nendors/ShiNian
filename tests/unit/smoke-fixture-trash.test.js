'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {fixtureTrash}=require('../desktop/fixture-trash.cjs');
test('fixture recycle accepts canonical file beneath an aliased root, preserves old bytes and rejects external data',async t=>{
 const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'smoke-trash-alias-'));t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const root=path.join(tmp,'fixture'),alias=path.join(tmp,'root-alias');await fs.mkdir(root);await fs.symlink(root,alias,process.platform==='win32'?'junction':'dir');
 const file=path.join(await fs.realpath(root),'old.html'),outside=path.join(tmp,'outside.txt'),retired=[];
 await fs.writeFile(file,'old graph');await fs.writeFile(outside,'outside');
 const trash=fixtureTrash(alias,retired);await assert.rejects(trash(outside),/outside/);assert.equal(await fs.readFile(outside,'utf8'),'outside');
 await trash(file);assert.deepEqual(retired,[file]);assert.equal(await fs.readFile(path.join(root,'test-trash','0-old.html'),'utf8'),'old graph');assert.equal(await fs.stat(file).then(()=>true,()=>false),false);
});
test('fixture recycle refuses a substituted sink without touching source or external bytes',async t=>{
 const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'smoke-trash-sink-'));t.after(()=>fs.rm(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const root=path.join(tmp,'fixture'),outside=path.join(tmp,'outside');await fs.mkdir(root);await fs.mkdir(outside);await fs.symlink(outside,path.join(root,'test-trash'),process.platform==='win32'?'junction':'dir');
 const file=path.join(root,'old.html');await fs.writeFile(file,'old graph');const retired=[];
 await assert.rejects(fixtureTrash(root,retired)(file),/unsafe/);assert.equal(await fs.readFile(file,'utf8'),'old graph');assert.deepEqual(retired,[]);assert.deepEqual(await fs.readdir(outside),[]);
});
