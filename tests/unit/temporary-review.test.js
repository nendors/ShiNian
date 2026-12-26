'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {TemporaryReview,candidateName,daysOf}=require('../../src/main/temporary-review');
const DAY=86400000;
async function fixture(t){const base=await fs.realpath(os.tmpdir()),root=await fs.mkdtemp(path.join(base,'shinian-downloads-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));return root;}
test('unfinished-download names do not include office locks, editor swaps or private recovery paths',()=>{
 for(const s of ['a.CRDOWNLOAD','b.part','c.partial','d.download','e.opdownload','f.filepart'])assert.equal(candidateName(s),true,s);
 for(const s of ['~$x.part','.shinian-recovery-copy-x.part','.hidden.part','a.tmp','a.swp','a.pdf','a.part.pdf','bad\n.part'])assert.equal(candidateName(s),false,s);
 for(const v of [0,6,3651,7.2,'30',NaN])assert.throws(()=>daysOf(v));assert.equal(daysOf(7),7);
});
test('actual aged download review is metadata-only, paginated, nonrecursive, identity-bound and never deletes',async t=>{
 const root=await fixture(t),now=Date.now()+40*DAY;
 const original=Buffer.from('fixture download pending');const a=path.join(root,'alpha.crdownload');await fs.writeFile(a,original);
 for(let i=0;i<35;i++)await fs.writeFile(path.join(root,'old-'+String(i).padStart(2,'0')+'.part'),original);
 for(const file of ['old.tmp','report.pdf','~$locked.part','.shinian-recovery-copy-x.part'])await fs.writeFile(path.join(root,file),original);
 await fs.mkdir(path.join(root,'bundle.download'));await fs.mkdir(path.join(root,'sub'));await fs.writeFile(path.join(root,'sub','ignored.part'),original);
 const symlink=path.join(root,'linked.part');if(process.platform!=='win32')await fs.symlink(a,symlink);
 const linked=path.join(root,'hardlinked.part');await fs.link(path.join(root,'old-00.part'),linked);
 const listing=(await fs.readdir(root)).sort();
 const review=new TemporaryReview({now:()=>now,residency:async files=>files.map(file=>!file.endsWith('old-01.part'))});
 const first=await review.scan(root,30);assert.equal(first.count,34);assert.equal(first.rows.length,30);assert.equal(first.nextOffset,30);const next=review.page(first.token,30);assert.equal(next.rows.length,4);assert.equal(next.nextOffset,null);
 const all=[...first.rows,...next.rows],record=all.find(x=>x.name==='alpha.crdownload');assert.ok(record);assert.equal(all.some(x=>/old-00|old-01|hardlinked|linked|bundle|sub|locked|hidden|recovery|tmp|pdf/.test(x.name)),false);
 assert.equal(await review.locate(first.token,record.token),a);assert.deepEqual(await fs.readFile(a),original);assert.deepEqual((await fs.readdir(root)).sort(),listing);
 await fs.writeFile(a,'new content changes identity revision');await assert.rejects(review.locate(first.token,record.token),/变化|改变/);assert.equal(await fs.readFile(a,'utf8'),'new content changes identity revision');
});
test('actual stale snapshot, protected/private aliases, invalid token, and replaced directory fail closed',async t=>{
 const root=await fixture(t),dir=path.join(root,'Local');await fs.mkdir(dir);const file=path.join(dir,'sample.part');await fs.writeFile(file,'old');
 let now=Date.now()+40*DAY,privateRoots=[],protectedRoots=[];const review=new TemporaryReview({now:()=>now,privateRoots:()=>privateRoots,protectedRoots:()=>protectedRoots,residency:async files=>files.map(()=>true)});
 privateRoots=[path.join(root,'local')];await assert.rejects(review.scan(dir,7),/私有/);privateRoots=[];protectedRoots=[path.join(root,'local')];await assert.rejects(review.scan(dir,7),/保护/);protectedRoots=[];
 let r=await review.scan(dir,7);assert.equal(r.count,1);await assert.rejects(review.locate(r.token,'unknown'),/候选/);protectedRoots=[path.join(root,'local')];await assert.rejects(review.locate(r.token,r.rows[0].token),/保护/);protectedRoots=[];
 now+=301000;assert.throws(()=>review.page(r.token,0),/过期/);r=await review.scan(dir,7);
 await fs.rename(dir,path.join(root,'original'));await fs.mkdir(dir);await fs.writeFile(path.join(dir,'sample.part'),'other');await assert.rejects(review.locate(r.token,r.rows[0].token),/替换/);assert.equal(await fs.readFile(path.join(root,'original','sample.part'),'utf8'),'old');assert.equal(await fs.readFile(path.join(dir,'sample.part'),'utf8'),'other');
});
test('Windows direct attribute probe never enumerates directory descendants; malformed flags reject',async t=>{
 const {readAttributes,isStrictUnknown,isOnlineOnly}=require('../../src/main/cloud-files');
 await assert.rejects(readAttributes([],{recursiveDirectories:'false'}),/参数/);
 if(process.platform!=='win32')return t.skip('Windows native attribute probe');
 const root=await fixture(t);const local=await readAttributes([root],{recursiveDirectories:false,timeoutMs:5000});assert.equal(local.length,1);assert.equal(isStrictUnknown(local[0]),false);assert.equal(isOnlineOnly(local[0]),false);
 // Actual unlinked local work directory; direct query does not descend
 // even if a junction inside would make a recursive query ambiguous.
 const nested=path.join(root,'nested');await fs.mkdir(nested);await fs.symlink(nested,path.join(root,'junction'),'junction');
 const direct=await readAttributes([root],{recursiveDirectories:false,timeoutMs:5000});assert.equal(isOnlineOnly(direct[0]),false);
 const recursive=await readAttributes([root],{recursiveDirectories:true,timeoutMs:5000});assert.equal(isOnlineOnly(recursive[0]),true);
});
