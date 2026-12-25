const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { DuplicateIndex } = require('../../src/main/duplicate-index');
async function setup(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-index-'));const target=path.join(root,'archive','2026'),input=path.join(root,'input');await fs.mkdir(target,{recursive:true});await fs.mkdir(input);const index=new DuplicateIndex(path.join(root,'cache.json'));t.after(async()=>{index.close();await fs.rm(root,{recursive:true,force:true});});return{root,target,input,index};}
const item=(source,target)=>({source,target:path.join(target,path.basename(source))});
test('目标目录索引限制监控数量，淘汰后重新进入仍能重新校准',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-scopes-')),index=new DuplicateIndex(path.join(root,'cache.sqlite'),()=>{},{maxRoots:2});t.after(async()=>{index.close();await fs.rm(root,{recursive:true,force:true});});await index.load();
 for(const name of ['one','two','three']){const folder=path.join(root,name);await fs.mkdir(folder);await fs.writeFile(path.join(folder,'file'),'x');await index.targetFiles(folder);}
 assert.equal(index.roots.size,2);assert.equal(index.roots.has(path.join(root,'one')),false);assert.equal((await index.targetFiles(path.join(root,'one'))).length,1);assert.equal(index.roots.size,2);
});
test('小容量内存缓存仍准确查重，SQL 仅筛选同目录同大小，旧表自动升级',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-index-small-')),target=path.join(root,'archive'),input=path.join(root,'input'),file=path.join(root,'small.sqlite');await fs.mkdir(target);await fs.mkdir(input);
  const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(file);db.exec('CREATE TABLE files(file TEXT PRIMARY KEY,size INTEGER NOT NULL,stamp TEXT NOT NULL,partial TEXT,full TEXT)');db.close();
  const index=new DuplicateIndex(file,()=>{},{cacheLimit:2});t.after(async()=>{index.close();await fs.rm(root,{recursive:true,force:true});});
  const source=path.join(input,'source');await fs.writeFile(source,'same');await fs.writeFile(path.join(target,'duplicate'),'same');
  for(let n=0;n<40;n++)await fs.writeFile(path.join(target,'other'+n),'unrelated'.repeat(n+1));
  const hashes=[];const hash=index.hash.bind(index);index.hash=(file,...args)=>{hashes.push(file);return hash(file,...args);};
  assert.equal((await index.find([item(source,target)])).length,1);assert.ok(index.records.size<=2);assert.equal(new Set(hashes).size,2);
  assert.ok(index.db.prepare('PRAGMA table_info(files)').all().some(c=>c.name==='directory'));
  assert.ok(index.db.prepare('EXPLAIN QUERY PLAN SELECT * FROM files WHERE directory=? AND size=?').all(target,4).some(row=>row.detail.includes('files_directory_size')));
  assert.equal((await index.find([item(source,target)])).length,1);
});
test('全量读取完成前文件发生变化会使哈希失效',async t=>{
  const {input,index}=await setup(t),source=path.join(input,'file');await fs.writeFile(source,'before');const original=fs.lstat;let reads=0;
  t.mock.method(fs,'lstat',async(file,...args)=>{if(file===source&&++reads===2)await fs.appendFile(source,' changed');return original(file,...args);});
  await assert.rejects(index.hash(source,false),{code:'FILE_CHANGED'});assert.equal(index.records.has(source),false);
});
test('源文件核验时变化，只暂缓所属项目，其他项目继续且后续核验可恢复',async t=>{
  const {target,input,index}=await setup(t),source=path.join(input,'changing'),good=path.join(input,'good');await fs.writeFile(source,'same');await fs.writeFile(path.join(target,'copy'),'same');await fs.writeFile(good,'unique longer content');
  const realHash=index.hash.bind(index);let mutated=false;
  index.hash=async(file,partial,stamp)=>{if(file===source&&!partial&&!mutated){mutated=true;await fs.writeFile(source,'changed');}return realHash(file,partial,stamp);};
  const checked=await index.check([item(source,target),item(good,target)]);assert.ok(checked.issues.some(i=>i.source===source&&i.code==='FILE_CHANGED'));assert.ok(!checked.issues.some(i=>i.source===good));assert.equal(index.records.has(source),false);await index.verifySource(good,checked.snapshots.get(good));
  await assert.rejects(index.verifySource(source,checked.snapshots.get(source)),{code:'FILE_CHANGED'});const next=await index.check([item(source,target),item(good,target)]);assert.equal(next.issues.length,0);
});
test('目标候选文件消失时，不把未完成核验当成无重复，只暂缓相关大小的来源',async t=>{
  const {target,input,index}=await setup(t),source=path.join(input,'candidate'),good=path.join(input,'good'),existing=path.join(target,'existing');await fs.writeFile(source,'same');await fs.writeFile(existing,'same');await fs.writeFile(good,'another size');
  const realHash=index.hash.bind(index);let deleted=false;index.hash=async(file,partial,stamp)=>{if(file===existing&&!deleted){deleted=true;await fs.rm(existing);}return realHash(file,partial,stamp);};
  const checked=await index.check([item(source,target),item(good,target)]);assert.ok(checked.issues.some(i=>i.source===source&&i.file===existing));assert.ok(!checked.issues.some(i=>i.source===good));
});
test('目标暂不可读后会重新校准索引，恢复后仍能识别重复',async t=>{
  const {target,input,index}=await setup(t),source=path.join(input,'source'),existing=path.join(target,'existing');await fs.writeFile(source,'same');await fs.writeFile(existing,'same');const original=index.hash.bind(index);let failed=false;
  index.hash=async(file,...args)=>{if(file===existing&&!failed){failed=true;const error=new Error('locked');error.code='EBUSY';error.path=file;throw error;}return original(file,...args);};
  assert.equal((await index.check([item(source,target)])).issues.length,1);const recovered=await index.check([item(source,target)]);assert.equal(recovered.issues.length,0);assert.equal(recovered.groups.length,1);
});
test('文件夹内部变化会暂缓整个文件夹，不改变源内容',async t=>{
  const {target,input,index}=await setup(t),folder=path.join(input,'project');await fs.mkdir(folder);await fs.writeFile(path.join(folder,'a'),'before');const checked=await index.check([item(folder,target)]);await fs.writeFile(path.join(folder,'new'),'added');await assert.rejects(index.verifySource(folder,checked.snapshots.get(folder)),{code:'FILE_CHANGED'});assert.equal(await fs.readFile(path.join(folder,'a'),'utf8'),'before');
});
test('SQLite 从旧 JSON 导入，重复持久化不重写未变化记录',async t=>{
  const{root,index}=await setup(t);const legacy=path.join(root,'cache.json');await fs.writeFile(legacy,JSON.stringify({version:1,records:[['legacy.txt',{file:'legacy.txt',size:4,stamp:'old',partial:'head',full:'hash'}]]}));
  await index.load();assert.equal(index.records.get('legacy.txt').full,'hash');assert.equal(index.db.prepare('SELECT full FROM files WHERE file=?').get('legacy.txt').full,'hash');
  const changes=index.db.prepare('SELECT total_changes() AS n').get().n;await index.persist();assert.equal(index.db.prepare('SELECT total_changes() AS n').get().n,changes);assert.equal((await fs.readFile(index.file)).subarray(0,15).toString(),'SQLite format 3');
});
test('跨年份、跨分类及目标子文件夹均可识别重复文件',async t=>{
  const {target,input,index}=await setup(t),source=path.join(input,'发票.txt');await fs.writeFile(source,'identical');const other=path.join(path.dirname(target),'2024','旧资料');await fs.mkdir(other,{recursive:true});const crossYear=path.join(other,'old.txt');await fs.writeFile(crossYear,'identical');
  const destination=path.join(target,'发票');const plan={source,target:path.join(destination,'发票.txt'),archiveRoot:path.dirname(target)};
  const crossGroups=await index.find([plan]);
  assert.equal(crossGroups.length,1);
  assert.equal(crossGroups[0].files.some(f=>f.file===crossYear),true);
  await fs.rm(crossYear);
  const nested=path.join(destination,'子文件夹','nested.txt');
  await fs.mkdir(path.dirname(nested),{recursive:true});await fs.writeFile(nested,'identical');
  index.roots.get(path.dirname(target)).dirty=true;
  const nestedGroups=await index.find([plan]);
  assert.equal(nestedGroups.length,1);
  assert.equal(nestedGroups[0].files.some(f=>f.file===nested),true);
});
test('异名同内容识别，头部相同尾部不同不会误判，支持空文件',async t=>{
  const {target,input,index}=await setup(t),source=path.join(input,'a.txt');
  await fs.writeFile(source,'same');await fs.writeFile(path.join(target,'renamed.txt'),'same');
  let groups=await index.find([item(source,target)]);assert.equal(groups.length,1);assert.equal(groups[0].files.length,2);
  const big=path.join(input,'big.bin');await fs.writeFile(big,Buffer.concat([Buffer.alloc(8192),Buffer.from('A')]));await fs.writeFile(path.join(target,'different.bin'),Buffer.concat([Buffer.alloc(8192),Buffer.from('B')]));
  index.roots.get(target).pending.add(path.join(target,'different.bin'));assert.equal((await index.find([item(big,target)])).length,0);
  const empty=path.join(input,'empty');await fs.writeFile(empty,'');await fs.writeFile(path.join(target,'empty-copy'),'');index.roots.get(target).pending.add(path.join(target,'empty-copy'));assert.equal((await index.find([item(empty,target)])).length,1);
});
test('重复拖放复用哈希与目录索引，重启后复用未变化哈希',async t=>{
  const {root,target,input,index}=await setup(t),source=path.join(input,'a');await fs.writeFile(source,'data');await fs.writeFile(path.join(target,'b'),'data');
  await index.find([item(source,target)]);const originalWalk=index.walkTarget.bind(index);let targetScans=0;
  index.walkTarget=async(p,visit,root)=>{if(p===target)targetScans++;return originalWalk(p,visit,root);};
  let hashMisses=0;const originalHash=index.hash.bind(index);index.hash=async(file,partial)=>{if(!index.records.get(file)?.[partial?'partial':'full'])hashMisses++;return originalHash(file,partial);};
  assert.equal((await index.find([item(source,target)])).length,1);assert.equal(targetScans,0);assert.equal(hashMisses,0);
  const restarted=new DuplicateIndex(path.join(root,'cache.json'));try{await restarted.load();assert.equal(restarted.records.size,0);assert.ok((await restarted.inspect(source)).full);assert.equal((await restarted.find([item(source,target)])).length,1);}finally{restarted.close();}
});
test('增量添加、修改（同大小）、删除使结果更新',async t=>{
  const {target,input,index}=await setup(t),source=path.join(input,'a'),other=path.join(target,'b');await fs.writeFile(source,'1234');assert.equal((await index.find([item(source,target)])).length,0);
  await fs.writeFile(other,'1234');index.roots.get(target).pending.add(other);assert.equal((await index.find([item(source,target)])).length,1);
  await fs.writeFile(other,'5678');index.roots.get(target).pending.add(other);assert.equal((await index.find([item(source,target)])).length,0);
  await fs.rm(other);index.roots.get(target).pending.add(other);assert.equal((await index.find([item(source,target)])).length,0);assert.equal(index.records.has(other),false);
});
test('同批次指向不同归档根目录的文件互不跨根误判重复',async t=>{
  const {root,input,index}=await setup(t);
  const archiveA=path.join(root,'archive-a'),archiveB=path.join(root,'archive-b');
  await fs.mkdir(archiveA,{recursive:true});await fs.mkdir(archiveB,{recursive:true});
  const srcA=path.join(input,'a.txt'),srcB=path.join(input,'b.txt'),existingB=path.join(archiveB,'old.txt');
  await fs.writeFile(srcA,'same-content');await fs.writeFile(srcB,'other-content');await fs.writeFile(existingB,'same-content');
  const groups=await index.find([
    {source:srcA,target:path.join(archiveA,'2026','a.txt'),archiveRoot:archiveA},
    {source:srcB,target:path.join(archiveB,'2026','b.txt'),archiveRoot:archiveB},
  ]);
  assert.equal(groups.length,0);
});
test('拖入的文件夹内部不参与查重或哈希匹配',async t=>{
  const {target,input,index}=await setup(t),folder=path.join(input,'folder'),file=path.join(input,'single');await fs.mkdir(folder);await fs.writeFile(path.join(folder,'nested'),'same');await fs.writeFile(file,'same');
  let hashes=0;const hash=index.hash.bind(index);index.hash=(...args)=>{hashes++;return hash(...args);};
  const groups=await index.find([item(folder,target),item(file,target)]);assert.equal(groups.length,0);assert.equal(hashes,0);
});
