'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {reviewMacTrash}=require('../../src/main/mac-trash-review');
async function tmp(t){const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'shinian-mac-trash-')));t.after(()=>fs.rm(root,{recursive:true,force:true}));return root;}
const options={days:30,limitGB:1};
test('home Trash metadata never equates old file modification time to deletion date, never reads or deletes payload',{skip:process.platform==='win32'},async t=>{
 const r=await tmp(t),root=path.join(r,'.Trash');await fs.mkdir(root);const p=path.join(root,'private.txt'),secret=Buffer.from('synthetic file');await fs.writeFile(p,secret);await fs.utimes(p,new Date(0),new Date(0));let result=await reviewMacTrash(options,{root});assert.equal(result.supported,true);assert.equal(result.complete,true);assert.equal(result.totalCount,1);assert.equal(result.totalBytes,secret.length);assert.equal(result.unknownCount,1);assert.equal(result.dateEvidence,'unavailable');assert.deepEqual(result.candidates,[]);
 await fs.mkdir(path.join(root,'Folder'));await fs.writeFile(path.join(root,'Folder','nested'),'never enumerate');await fs.symlink(p,path.join(root,'Link'));result=await reviewMacTrash(options,{root});assert.equal(result.totalCount,3);assert.equal(result.totalBytes,null);assert.equal(result.knownTotalBytes,secret.length);assert.equal(result.unknownTotalSize,2);assert.deepEqual(await fs.readFile(p),secret);assert.deepEqual(await fs.readdir(path.join(root,'Folder')),['nested']);assert.deepEqual(result.candidates,[]);
});
test('unavailable, symbolic link or unrelated directory leaves Mac Trash unsupported',{skip:process.platform==='win32'},async t=>{
 const r=await tmp(t),root=path.join(r,'.Trash'),outside=path.join(r,'private');await fs.mkdir(outside);await fs.writeFile(path.join(outside,'private.txt'),'keep');
 assert.equal((await reviewMacTrash(options,{root})).supported,false);assert.equal((await reviewMacTrash(options,{root:outside})).supported,false);
 await fs.symlink(outside,root);assert.equal((await reviewMacTrash(options,{root})).supported,false);assert.equal(await fs.readFile(path.join(outside,'private.txt'),'utf8'),'keep');
});
