'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {scanGraphRoot,diffInventory}=require('../../src/main/graph-index.cjs');
const {fs:exact}=require('../../src/main/exact-stat');
async function setup(t){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-graph-fixture-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));const root=path.join(dir,'root');await fs.mkdir(root);return{dir,root};}
test('actual metadata-only scan excludes hidden, generated, private, protected and external links',async t=>{
 const {dir,root}=await setup(t),inside=path.join(root,'project'),outside=path.join(dir,'outside'),priv=path.join(root,'private'),protectedDir=path.join(root,'cloud');
 for(const d of [inside,outside,priv,protectedDir])await fs.mkdir(d);
 for(const [d,n]of [[inside,'资料 #1%.txt'],[outside,'external.txt'],[priv,'secret.txt'],[protectedDir,'placeholder.txt'],[root,'.hidden'],[root,'文件关系图.html']])await fs.writeFile(path.join(d,n),'fixture');
 if(process.platform!=='win32')await fs.symlink(outside,path.join(root,'external-link'),'dir');
 let reads=0;const io=Object.create(exact);Object.defineProperty(io,'readFile',{value:async()=>{reads++;throw Error('no content reading allowed');}});
 const result=await scanGraphRoot(root,{io,privateRoots:[priv],protectedRoots:[protectedDir]});
 assert.equal(result.complete,true);assert.deepEqual(result.entries.map(x=>x.relative),['project/资料 #1%.txt']);assert.equal(reads,0);
 assert.ok(result.entries[0].revision.startsWith('v2:'));assert.ok(!JSON.stringify(result.entries).includes(dir));
});
test('actual incremental inventory identifies rename, revised file, addition and missing without hashing',async t=>{
 const {root}=await setup(t);const a=path.join(root,'a.txt'),b=path.join(root,'b.txt'),c=path.join(root,'c.txt');await Promise.all([fs.writeFile(a,'A'),fs.writeFile(b,'B'),fs.writeFile(c,'C')]);
 const before=await scanGraphRoot(root);assert.equal(before.complete,true);
 const id=n=>before.entries.find(x=>x.relative===n).id;
 await fs.rename(a,path.join(root,'a-new.txt'));await fs.writeFile(b,'B revised');await fs.unlink(c);await fs.writeFile(path.join(root,'d.txt'),'D');
 const after=await scanGraphRoot(root,{expectedRoot:before.rootProof});const diff=diffInventory(before,after);assert.equal(diff.complete,true);
 assert.deepEqual(diff.moved,[{id:id('a.txt'),from:'a.txt',to:'a-new.txt'}]);assert.ok(diff.changed.includes(id('b.txt')));assert.deepEqual(diff.removed,[id('c.txt')]);assert.equal(diff.added.length,1);
});
test('truncated or cancelled scans cannot claim removed entries',async t=>{
 const {root}=await setup(t);await Promise.all(Array.from({length:5},(_,i)=>fs.writeFile(path.join(root,'file'+i+'.txt'),'x')));
 const before=await scanGraphRoot(root),after=await scanGraphRoot(root,{limits:{maxEntries:2}});
 assert.equal(after.complete,false);assert.equal(after.truncated,true);assert.equal(diffInventory(before,after).complete,false);assert.deepEqual(diffInventory(before,after).removed,[]);
 const ctrl=new AbortController();ctrl.abort();assert.equal((await scanGraphRoot(root,{signal:ctrl.signal})).complete,false);
});
test('root replacement and UNC/protected root are refused',async t=>{
 const {root}=await setup(t);const before=await scanGraphRoot(root);await fs.rename(root,root+'-old');await fs.mkdir(root);
 await assert.rejects(scanGraphRoot(root,{expectedRoot:before.rootProof}),/身份变化/);
 await assert.rejects(scanGraphRoot(root,{protectedRoots:[root]}),/请选择/);
});
test('Windows attributes gate unknown or offline paths before metadata read; no unsafe removal claims',async t=>{
 const {root}=await setup(t);const ok=path.join(root,'ok.txt'),offline=path.join(root,'offline.txt'),unknown=path.join(root,'unknown.txt');await Promise.all([fs.writeFile(ok,'a'),fs.writeFile(offline,'b'),fs.writeFile(unknown,'c')]);
 const lstatCalls=[];const io=Object.create(exact);Object.defineProperty(io,'lstat',{value:async name=>{lstatCalls.push(name);return exact.lstat(name);}});
 const readWindows=async names=>names.map(n=>n===unknown?0:n===offline?0x400000:16);
 const snap=await scanGraphRoot(root,{platform:'win32',io,readWindows});assert.equal(snap.complete,false);assert.equal(snap.uncertain,2);assert.deepEqual(snap.entries.map(x=>x.relative),['ok.txt']);assert.ok(!lstatCalls.includes(offline));assert.ok(!lstatCalls.includes(unknown));
 await assert.rejects(scanGraphRoot(root,{platform:'win32',readWindows:async()=>{throw Error('offline');}}),/驻留/);
});
test('same inode aliases are excluded; preserve scope on nested directory replacement',async t=>{
 const {root}=await setup(t),file=path.join(root,'a.txt'),alias=path.join(root,'b.txt'),sub=path.join(root,'sub');await fs.writeFile(file,'a');
 try{await fs.link(file,alias);}catch{t.skip('hardlinks unavailable');return;}
 await fs.mkdir(sub);await fs.writeFile(path.join(sub,'old.txt'),'old');
 const io=Object.create(exact);let changed=false;Object.defineProperty(io,'opendir',{value:async dir=>{if(dir===sub&&!changed){changed=true;await fs.rename(sub,path.join(root,'moved-sub'));await fs.mkdir(sub);await fs.writeFile(path.join(sub,'new.txt'),'new');}return exact.opendir(dir);}});
 const result=await scanGraphRoot(root,{io});assert.equal(result.complete,false);assert.equal(result.uncertain,1);assert.equal(result.entries.length,0);
});
