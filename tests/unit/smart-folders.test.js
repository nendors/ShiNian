'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {SmartFolders,normalizeQuery}=require('../../src/main/smart-folders');
async function fixture(t){const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'shinian-smart-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));const root=path.join(dir,'source');await fs.mkdir(root);return{dir,root,db:path.join(dir,'queries.sqlite')};}
test('saved metadata query survives restart, matches actual files and never moves or reads contents',async t=>{
 const {root,db}=await fixture(t),nested=path.join(root,'nested');await fs.mkdir(nested);const a=path.join(root,'REPORT.pdf'),b=path.join(nested,'report2.PDF'),c=path.join(root,'report.txt'),old=path.join(root,'report-old.pdf');
 for(const p of [a,b,c,old])await fs.writeFile(p,'original');await fs.utimes(old,new Date('2020-01-01'),new Date('2020-01-01'));
 const s=new SmartFolders(db);assert.deepEqual(s.list(),[]);assert.equal(await fs.stat(db).then(()=>true,()=>false),false);
 const list=await s.add(root,{name:'报告',contains:'report',extension:'.PDF',days:2,recursive:true});assert.equal(list.length,1);
 const r=await new SmartFolders(db).run(list[0].id);assert.equal(r.total,2);assert.deepEqual(new Set(r.items.map(x=>x.file)),new Set(['REPORT.pdf',path.join('nested','report2.PDF')]));
 for(const p of [a,b,c,old])assert.equal(await fs.readFile(p,'utf8'),'original');assert.equal((await fs.stat(old)).mtime.toISOString(),'2020-01-01T00:00:00.000Z');
 const second=new SmartFolders(db);assert.equal((await second.remove(list[0].id)).length,0);assert.equal(await fs.readFile(a,'utf8'),'original');
});
test('replaced root, protected root, symlink and malformed filters are rejected',async t=>{
 const {dir,root,db}=await fixture(t),s=new SmartFolders(db),q={name:'pdf',extension:'pdf'};
 const [{id}]=await s.add(root,q);await fs.rename(root,path.join(dir,'old'));await fs.mkdir(root);await fs.writeFile(path.join(root,'private.pdf'),'new');
 await assert.rejects(s.run(id),/身份|替换/);await assert.rejects(new SmartFolders(db,{protectedRoots:()=>[root]}).run(id),/不支持/);
 if(process.platform!=='win32'){const link=path.join(dir,'link');await fs.symlink(root,link,'dir');await assert.rejects(s.add(link,q));}
 for(const q of [{name:'bad'},{name:'bad',extension:'../pdf'},{name:'bad',minMB:2,maxMB:1},{name:'bad',days:1.5}])assert.throws(()=>normalizeQuery(q));
});
test('pagination, hidden, protected nested and temporary files remain excluded',async t=>{
 const {root,db}=await fixture(t);for(let i=0;i<35;i++)await fs.writeFile(path.join(root,'item-'+i+'.txt'),'x');await fs.writeFile(path.join(root,'.hidden.txt'),'x');await fs.writeFile(path.join(root,'item.tmp'),'x');const nested=path.join(root,'protected');await fs.mkdir(nested);await fs.writeFile(path.join(nested,'secret.txt'),'x');
 const s=new SmartFolders(db,{protectedRoots:()=>[nested]});const [{id}]=await s.add(root,{name:'文本',extension:'txt',recursive:true,minMB:0,maxMB:1});const p=await s.run(id);assert.equal(p.total,35);assert.equal(p.items.length,30);assert.equal(s.page(p.token,p.nextOffset).items.length,5);assert.throws(()=>s.page('wrong',0),/过期/);assert.throws(()=>s.page(p.token,-1),/分页/);
});
test('actual filesystem worker returns scoped smart folder metadata, with identity proof',async t=>{
 const {root,db}=await fixture(t),filesystem=require('../../src/main/filesystem');
 t.after(()=>filesystem.close());
 await fs.writeFile(path.join(root,'worker.pdf'),'worker bytes');
 const s=new SmartFolders(db,{scan:(r,recursive,protectedRoots,privateRoots,_progress,id)=>filesystem.scanSmartFolder(r,recursive,protectedRoots,privateRoots,id)});
 const [{id}]=await s.add(root,{name:'worker',extension:'pdf'}),r=await s.run(id);assert.equal(r.total,1);assert.equal(r.items[0].size,12);assert.equal(r.items[0].file,'worker.pdf');
});
