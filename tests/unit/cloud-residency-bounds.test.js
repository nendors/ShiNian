'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {readAttributes,parseAttributes,isStrictUnknown,isOnlineOnly,findOnlineOnly}=require('../../src/main/cloud-files');
test('native metadata output is bounded exact integer attributes, malformed and count mismatch reject',()=>{
 assert.deepEqual(parseAttributes('32\r\n4194304\r\n0\r\n',3),[32,4194304,0]);
 for(const str of ['32\nzero\n','32\n-1\n','32\n4294967295\n','32\n0x20\n','32\n1e2\n','32\n32\n32\n','32\n'])assert.throws(()=>parseAttributes(str,2),/无效/);
 assert.equal(isStrictUnknown(0x400|0x80000),true);assert.equal(isStrictUnknown(32),false);
});
test('explicit sync root refuses unknown, reparse, pinned-reparse and short result; ordinary verified metadata allowed',async()=>{
 const root=path.resolve('sync-protected'),files=['a','b','c','d','e'].map(n=>path.join(root,n));
 const r=await findOnlineOnly(files,{platform:'win32',roots:[],strictRoots:[root],read:async()=>[1024,0x80000|1024,0,32]});
 assert.deepEqual([...r],[files[0],files[1],files[2],files[4]]);
 assert.equal((await findOnlineOnly(files,{platform:'win32',roots:[],strictRoots:[root],read:async()=>null})).size,5);
});
test('native probe does not spawn on empty or excessive/invalid requests',async()=>{
 assert.deepEqual(await readAttributes([]),[]);
 await assert.rejects(readAttributes(['relative']),/无效/);
 await assert.rejects(readAttributes(Array(4097).fill(path.resolve('a'))),/限制/);
 await assert.rejects(readAttributes([path.resolve('a')],{timeoutMs:60001}),/超时配置/);
});
test('Windows actual metadata check flags a directory containing a junction without traversing the link',{skip:process.platform!=='win32'},async t=>{
 const base=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-residency-'));
 t.after(()=>fs.rm(base,{recursive:true,force:true}));
 const root=path.join(base,'source'),outside=path.join(base,'outside');
 await fs.mkdir(root);await fs.mkdir(outside);await fs.writeFile(path.join(outside,'keep.txt'),'unchanged');
 await fs.symlink(outside,path.join(root,'linked'),'junction');
 const [parent,link,regular]=await readAttributes([root,path.join(root,'linked'),path.join(outside,'keep.txt')]);
 assert.equal(isOnlineOnly(parent),true);assert.equal(isStrictUnknown(link),true);assert.equal(isOnlineOnly(regular),false);assert.equal(await fs.readFile(path.join(outside,'keep.txt'),'utf8'),'unchanged');
});
