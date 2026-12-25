'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),{spawnSync}=require('node:child_process');
test('actual native macOS renamex_np refuses competing same-inode files and empty directory targets, and performs exclusive same-volume transfer',{skip:process.platform!=='darwin'},async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-native-mac-')),helper=path.resolve(__dirname,'../../src/main/platform/macos/rename-exclusive');t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 await fs.access(helper);const source=path.join(root,'source'),target=path.join(root,'target');await fs.writeFile(source,'original');await fs.link(source,target);
 const invoke=(a,b)=>spawnSync(helper,[a,b],{encoding:'utf8',timeout:10000});
 let r=invoke(source,target);assert.notEqual(r.status,0);assert.equal(Number(r.stdout.trim()),17);assert.equal(await fs.readFile(source,'utf8'),'original');assert.equal(await fs.readFile(target,'utf8'),'original');
 await fs.unlink(target);r=invoke(source,target);assert.equal(r.status,0,r.stderr);await assert.rejects(fs.access(source));assert.equal(await fs.readFile(target,'utf8'),'original');
 const fromDir=path.join(root,'a'),toDir=path.join(root,'b');await fs.mkdir(fromDir);await fs.writeFile(path.join(fromDir,'test'),'bytes');await fs.mkdir(toDir);
 r=invoke(fromDir,toDir);assert.notEqual(r.status,0);assert.equal(await fs.readFile(path.join(fromDir,'test'),'utf8'),'bytes');assert.deepEqual(await fs.readdir(toDir),[]);
 await fs.rmdir(toDir);r=invoke(fromDir,toDir);assert.equal(r.status,0,r.stderr);assert.equal(await fs.readFile(path.join(toDir,'test'),'utf8'),'bytes');
});
