const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {EventEmitter}=require('node:events');
const {DatabaseSync}=require('node:sqlite');
const {DuplicateIndex,signature}=require('../../src/main/duplicate-index');
const {inspectDirectory}=require('../../src/main/filesystem-worker');
const {SourceMonitor}=require('../../src/main/source-monitor');
const {pathKey}=require('../../src/shared/path-key');
const {hasRecoveryPath}=require('../../src/main/temporary-files');
const cleanupTasks=new Map();
async function fixture(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'hazel-perf-test-'));const tasks=[];cleanupTasks.set(root,tasks);t.after(async()=>{try{for(const task of tasks)await task();}finally{cleanupTasks.delete(root);await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});}});return root;}
function cleanup(root,task){cleanupTasks.get(root).push(task);}

test('索引迁移旧表后只读取目标根范围内同大小行（不把同前缀的其他根当成同一根）',async t=>{
 const root=await fixture(t),archive=path.join(root,'archive'),other=path.join(root,'archive-other'),source=path.join(root,'source'),dbFile=path.join(root,'index.sqlite');
 const db=new DatabaseSync(dbFile);db.exec("CREATE TABLE files(file TEXT PRIMARY KEY,size INTEGER NOT NULL,stamp TEXT NOT NULL,partial TEXT,full TEXT,directory TEXT NOT NULL DEFAULT '')");
 const insert=db.prepare('INSERT INTO files VALUES(?,?,?,?,?,?)');
 for(let n=0;n<150;n++)insert.run(path.join(other,'x'+n),4,'old',null,null,other);db.close();
 await fs.mkdir(archive);await fs.mkdir(other);await fs.writeFile(source,'same');await fs.writeFile(path.join(archive,'copy'),'same');
 const index=new DuplicateIndex(dbFile);cleanup(root,()=>index.close());await index.load();
 assert.ok(index.db.prepare('PRAGMA table_info(files)').all().some(c=>c.name==='scope_key'));
 assert.equal(index.db.prepare('SELECT count(*) AS n FROM files WHERE scope_key<>?').get('').n,150);
 let rows=0;const statement=index.selectScopedBySize;index.selectScopedBySize={iterate:function*(...args){for(const row of statement.iterate(...args)){rows++;yield row;}}};
 const result=await index.check([{source,target:path.join(archive,'incoming'),archiveRoot:archive}]);
 assert.equal(result.issues.length,0);assert.equal(result.groups.length,1);assert.equal(rows,1);
 assert.equal(index.db.prepare('SELECT count(*) AS n FROM files WHERE directory=?').get(other).n,150);
 const prefix=pathKey(archive)+path.sep, upper=prefix.slice(0,-1)+String.fromCharCode(path.sep.charCodeAt(0)+1);
 assert.ok(index.db.prepare('EXPLAIN QUERY PLAN SELECT * FROM files WHERE size=? AND scope_key>=? AND scope_key<?').all(4,prefix,upper).some(x=>x.detail.includes('files_size_scope')));
});

test('4096字节内头部即全量哈希，4097字节仍需两段核验',async t=>{
 const root=await fixture(t),index=new DuplicateIndex(path.join(root,'index.sqlite'));cleanup(root,()=>index.close());await index.load();
 const small=path.join(root,'small'),large=path.join(root,'large');
 await fs.writeFile(small,Buffer.alloc(4096,1));await fs.writeFile(large,Buffer.alloc(4097,1));
 const head=await index.hash(small,true);assert.equal(index.record(small).full,head);assert.equal(await index.hash(small,false),head);
 const largeHead=await index.hash(large,true);assert.equal(index.record(large).full,undefined);assert.notEqual(await index.hash(large,false),largeHead);
});

test('目录删除事件立即清除整棵旧索引子树，保留兄弟目录的同大小文件',async t=>{
 const root=await fixture(t),archive=path.join(root,'archive'),dir=path.join(archive,'old'),sibling=path.join(archive,'old-keep'),source=path.join(root,'source'),index=new DuplicateIndex(path.join(root,'index.sqlite'));cleanup(root,()=>index.close());
 await fs.mkdir(dir,{recursive:true});await fs.mkdir(sibling);const old=path.join(dir,'copy'),keep=path.join(sibling,'copy');
 await fs.writeFile(old,'same');await fs.writeFile(keep,'same');await fs.writeFile(source,'same');
 const item={source,target:path.join(archive,'incoming')};assert.equal((await index.check([item])).groups[0].files.length,3);
 await fs.rm(dir,{recursive:true});index.roots.get(archive).pending.add(dir);
 const result=await index.check([item]);assert.equal(result.issues.length,0);assert.equal(result.groups[0].files.length,2);assert.ok(!index.record(old));assert.ok(index.record(keep));
});

test('旧缓存、深层事件和全量扫描都不会把内部恢复暂存文件加入标记重复',async t=>{
 const root=await fixture(t),archive=path.join(root,'archive'),hidden=path.join(archive,'.shinian-overwrite-test'),source=path.join(root,'source'),old=path.join(hidden,'copy');
 const index=new DuplicateIndex(path.join(root,'index.sqlite'));cleanup(root,()=>index.close());await fs.mkdir(hidden,{recursive:true});await fs.writeFile(old,'same');await fs.writeFile(source,'same');
 const item={source,target:path.join(archive,'incoming')};
 assert.equal((await index.check([item])).groups.length,0);assert.equal(index.record(old),undefined);assert.equal(hasRecoveryPath(old),true);
 // Simulate a stale persisted index record produced by a previous release.
 const stat=await fs.stat(old);index.db.prepare('INSERT INTO files(file,size,stamp,partial,full,directory,scope_key) VALUES(?,?,?,?,?,?,?)').run(old,stat.size,signature(stat),null,null,hidden,pathKey(old));
 assert.equal((await index.check([item])).groups.length,0);await assert.rejects(index.hash(old,false),{code:'FILE_CHANGED'});
 index.roots.get(archive).pending.add(hidden);assert.equal((await index.check([item])).groups.length,0);assert.equal(index.record(old),undefined);
 const rename=path.join(archive,'.shinian-rename-x');await fs.mkdir(rename);await fs.writeFile(path.join(rename,'copy'),'same');
 assert.equal((await inspectDirectory(archive,null,{}, {recursive:true})).items.length,0);
 assert.equal((await inspectDirectory(archive,null,{})).items.length,0);
 const manual=await index.check([{source:old,target:path.join(archive,'outside')}]);assert.equal(manual.issues.length,1);
 // Even when the entire parent folder is selected, the recovery data is protected.
 const snapshot=await index.check([{source:archive,target:path.join(root,'other','archive')}]);assert.ok(snapshot.issues.some(x=>x.code==='FILE_CHANGED'));
});

test('递归扫描全树最多16并行元数据读取；单项事件不枚举根且防目录穿越',async t=>{
 const root=await fixture(t),folder=path.join(root,'inbox'),outside=path.join(root,'outside.txt');await fs.mkdir(folder);await fs.writeFile(outside,'outside');
 for(let i=0;i<5;i++){const dir=path.join(folder,'group-'+i);await fs.mkdir(dir);for(let j=0;j<20;j++)await fs.writeFile(path.join(dir,'item-'+j+'.txt'),'x');}
 let active=0,peak=0,reads=0;const lstat=fs.lstat,readdir=fs.readdir;
 t.mock.method(fs,'lstat',async(...args)=>{active++;peak=Math.max(peak,active);try{return await lstat(...args);}finally{active--;}});
 t.mock.method(fs,'readdir',async(...args)=>{reads++;return readdir(...args);});
 const opt={recursive:true,maxDepth:3};
 assert.equal((await inspectDirectory(folder,null,{},opt)).items.length,100);assert.ok(peak<=16);
 reads=0;
 const event=path.join('group-0','item-0.txt');
 assert.deepEqual((await inspectDirectory(folder,[event,'../outside.txt'],{},opt)).items.map(i=>i.file),[path.join(folder,event)]);assert.equal(reads,0);
 const branch=await inspectDirectory(folder,['group-0',event],{},opt);assert.equal(branch.items.length,20);assert.equal(new Set(branch.items.map(i=>i.file)).size,20);
 const shallow={recursive:true,maxDepth:1};const deeper=path.join(folder,'group-0','level-2');await fs.mkdir(deeper);
 const increment=await inspectDirectory(folder,[path.join('group-0','level-2')],{},shallow);
 assert.equal(increment.items[0].stat.type,'directory');
});

test('递归增量事件不穿越中间符号链接，候选排除祖先',async t=>{
 const root=await fixture(t),folder=path.join(root,'inbox'),other=path.join(root,'other');await fs.mkdir(folder);await fs.mkdir(other);await fs.writeFile(path.join(other,'private'),'outside');
 try{await fs.symlink(other,path.join(folder,'link'),'junction');}catch(error){if(['EPERM','EACCES','ENOSYS'].includes(error.code))return t.skip('当前平台无符号链接权限');throw error;}
 assert.equal((await inspectDirectory(folder,[path.join('link','private')],{}, {recursive:true})).items.length,0);
});

test('SourceMonitor收到目录删除事件立即移除所有已知子文件',async t=>{
 const root=await fixture(t),dir=path.join(root,'nested'),files=[path.join(dir,'a'),path.join(dir,'b')];await fs.mkdir(dir);for(const file of files)await fs.writeFile(file,'x');
 let callback;const monitor=new SourceMonitor({inspect:inspectDirectory,watchDirectory:(_,opt,cb)=>{callback=cb;const watcher=new EventEmitter();watcher.close=()=>{};return watcher;}});
 cleanup(root,()=>monitor.close());const options={[root]:{recursive:true}};
 assert.equal((await monitor.poll([root],{},[],options)).updates.length,2);
 await fs.rm(dir,{recursive:true});callback('rename','nested');
 const result=await monitor.poll([root],{},[],options);for(const file of files)assert.ok(result.removed.includes(file));
 assert.equal(monitor.roots.get(root).known.size,0);
});

test('漏掉监听事件时，旧同体积目标先刷新实际尺寸；已resize不应误判核验失败',async t=>{
 const root=await fixture(t),archive=path.join(root,'archive'),index=new DuplicateIndex(path.join(root,'index.sqlite'));cleanup(root,()=>index.close());await fs.mkdir(archive);
 const source=path.join(root,'incoming'),old=path.join(archive,'previous');await fs.writeFile(source,'same');await fs.writeFile(old,'same');
 const item={source,target:path.join(archive,'incoming')};assert.equal((await index.check([item])).groups.length,1);
 // A watcher can miss an event; simulate exactly that without changing candidate data.
 const watch=index.roots.get(archive);watch.watcher.close();watch.watcher={close(){}};watch.pending.clear();watch.dirty=false;watch.lastScan=Date.now();
 await fs.writeFile(old,'independently edited archive');
 const result=await index.check([item]);assert.equal(result.groups.length,0);assert.equal(result.issues.length,0);
 assert.equal(index.record(old).size,Buffer.byteLength('independently edited archive'));
 assert.equal(await fs.readFile(old,'utf8'),'independently edited archive');
 assert.equal(await fs.readFile(source,'utf8'),'same');
});

test('文本超限在读取前拒绝，Office输出超限提前终止并保留后续识别能力',async t=>{
 const root=await fixture(t),{ContentRecognizer}=require('../../src/main/content'),reader=new ContentRecognizer(path.join(root,'content.sqlite'));cleanup(root,()=>reader.close());
 const huge=path.join(root,'huge.txt');await fs.writeFile(huge,Buffer.alloc(2097153,65));await assert.rejects(reader.text(huge),/文本超过 2 MB/);
 const small=path.join(root,'small.txt');await fs.writeFile(small,'still works');assert.equal(await reader.text(small),'still works');
 const JSZip=require('jszip'),zip=new JSZip();zip.file('word/document.xml','<w:document><w:t>'+('A'.repeat(2097153))+'</w:t></w:document>');
 const file=path.join(root,'oversized.docx');await fs.writeFile(file,await zip.generateAsync({type:'nodebuffer',compression:'DEFLATE'}));
 await assert.rejects(reader.text(file),/提取文字超过 2 MB/);
 assert.equal(await reader.text(small),'still works');
});

test('compact monitoring metadata matches full exact filesystem identity and nanosecond evidence for recursive, event and shallow scans',async t=>{
 const root=await fixture(t),dir=path.join(root,'dir');await fs.mkdir(dir);const file=path.join(dir,'file.txt');await fs.writeFile(file,'actual metadata');
 const {lstatExact}=require('../../src/main/exact-stat'),fields=['size','mode','birthtimeMs','mtimeMs','dev','ino','devExact','inoExact','sizeExact','mtimeNsExact','ctimeNsExact','birthtimeNsExact'];
 const samples=[(await inspectDirectory(root,null,{}, {recursive:true,maxDepth:3})).items[0],(await inspectDirectory(root,[path.join('dir','file.txt')],{}, {recursive:true})).items[0],(await inspectDirectory(dir,null,{})).items[0],(await inspectDirectory(root,null,{})).items[0]];
 for(const item of samples){const exact=await lstatExact(item.file);for(const key of fields)assert.equal(item.stat[key],exact[key],key+' differs for '+item.file);assert.equal(item.stat.type,exact.isDirectory()?'directory':'file');}
});
