const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {familyHint,groupsFromHistory,VersionReview,textDifferences}=require('../../src/main/version-review');
const {ContentRecognizer}=require('../../src/main/content');
test('version hints are conservative, do not strip business year or bare number',()=>{
 for(const [name,base] of [['方案(1).docx','方案'],['方案_最终版.docx','方案'],['方案_v2.1.docx','方案'],['采购2026.pdf','采购2026'],['房间号1234.xlsx','房间号1234'],['归档 (2026).pdf','归档 (2026)']])assert.equal(familyHint(name).base,base);
 const rows=['方案.docx','方案(1).docx','方案_最终版.docx','采购2026.pdf','采购2025.pdf'].map((name,i)=>({id:'x'+i,target:path.resolve('/tmp',name)}));const result=groupsFromHistory(rows);assert.equal(result.total,1);assert.equal(result.groups[0].items.length,3);
 assert.ok(textDifferences('a\na\na','a').similarity<=100);
});
test('actual version compare distinguishes same contents from different versions and preserves every file',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-version-')),reader=new ContentRecognizer(path.join(dir,'content.sqlite'));t.after(async()=>{await reader.close();await fs.rm(dir,{recursive:true,force:true});});
 const data=[['方案.txt','标题：归档方案\n第一条安排'],['方案(1).txt','标题：归档方案\n第一条安排'],['方案_修订版.txt','标题：归档方案\n第二条新安排']];
 const history=[];for(const [name,content]of data){const file=path.join(dir,name);await fs.writeFile(file,content);history.push({id:name,target:file,time:new Date().toISOString()});}
 const review=new VersionReview({history:()=>history,recognizer:reader});
 assert.equal(review.list().groups[0].items.length,3);
 const equal=await review.compare(data[0][0],data[1][0]);assert.equal(equal.exactDuplicate,true);
 const diff=await review.compare(data[0][0],data[2][0]);assert.equal(diff.identical,false);assert.equal(diff.differences.available,true);assert.match(diff.differences.added.join(' '),/第二条/);
 for(const [name,content]of data)assert.equal(await fs.readFile(path.join(dir,name),'utf8'),content);
 await assert.rejects(fs.access(path.join(dir,'content.sqlite'))); // review is not cached
});
const {NameReview}=require('../../src/main/name-review');
const {configureRecoveryRegistry,inspectRecoveryTransaction}=require('../../src/main/recovery-registry');
const {undo,persistUndoHistory}=require('../../src/main/undo');
test('cross-directory grouping is explicit and conservative, with paths and candidate count',()=>{
 const rows=[['a','方案_v1.txt'],['b','方案第2版.txt'],['c','方案_终稿.txt'],['a','采购2025.txt'],['b','采购2026.txt'],['a','相同.txt'],['b','相同.txt']].map(([d,n],i)=>({id:String(i),target:path.resolve('synthetic',d,n)}));
 assert.equal(groupsFromHistory(rows).total,0);
 const r=groupsFromHistory(rows,{crossDirectory:true});assert.equal(r.total,1);assert.equal(r.groups[0].folderCount,3);assert.equal(r.groups[0].candidateCount,3);assert.equal(r.groups[0].baseName,'方案.txt');assert.equal(familyHint('采购2026.txt').base,'采购2026');
});
async function archiveFixture(t){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-version-archive-')),source=path.join(dir,'source'),a=path.join(source,'a'),b=path.join(source,'b'),archive=path.join(dir,'archive'),data=path.join(dir,'app-data');
 await fs.mkdir(a,{recursive:true});await fs.mkdir(b);await fs.mkdir(archive);await fs.mkdir(data);configureRecoveryRegistry(path.join(data,'recovery'));
 const reader=new ContentRecognizer(path.join(data,'content.sqlite')),history=[],settings={};let saves=0;
 t.after(async()=>{await reader.close();await fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
 const old=path.join(a,'归档方案_v1.txt'),latest=path.join(b,'归档方案_v2.txt');await fs.writeFile(old,'标题：归档方案\n第一版');await fs.writeFile(latest,'标题：归档方案\n第二版');
 const names=new NameReview({history:()=>history,recognizer:reader,dataDirectory:data,settings:()=>settings});
 await names.scan(source,true);
 const review=new VersionReview({history:()=>history,recognizer:reader,nameReview:names,settings:()=>settings,saveHistory:async()=>{saves++;}});
 const ids=review.list({scope:'selected',crossDirectory:true}).groups[0].items;const oldId=ids.find(h=>h.file===old).id,newId=ids.find(h=>h.file===latest).id;
 return{dir,source,archive,old,latest,oldId,newId,names,review,history,settings,saves:()=>saves};
}
test('real unrecorded versions across folders: collision-safe explicit preview, old archive, durable history and undo; newer never moved',async t=>{
 const f=await archiveFixture(t),occupied=path.join(f.archive,path.basename(f.old));await fs.writeFile(occupied,'existing independent');
 const c=await f.review.compare(f.oldId,f.newId);assert.equal(c.identical,false);const plan=await f.review.prepareArchive(c.comparisonId,'left',f.archive);
 assert.ok(plan.collisionRenamed);assert.notEqual(plan.target,occupied);assert.equal(f.saves(),0);assert.equal(await fs.readFile(f.old,'utf8'),'标题：归档方案\n第一版');assert.equal(await fs.readFile(f.latest,'utf8'),'标题：归档方案\n第二版');
 const result=await f.review.confirmArchive(plan.planId);assert.ok(result.record.versionArchive);assert.equal(f.saves(),1);assert.equal((await inspectRecoveryTransaction(result.record.copyRecovery.id)).phase,'custody-retained');assert.equal(await fs.readFile(result.record.copyRecovery.quarantined,'utf8'),'标题：归档方案\n第一版');
 await assert.rejects(fs.access(f.old));assert.equal(await fs.readFile(plan.target,'utf8'),'标题：归档方案\n第一版');assert.equal(await fs.readFile(f.latest,'utf8'),'标题：归档方案\n第二版');assert.equal(await fs.readFile(occupied,'utf8'),'existing independent');
 const reversed=await undo(result.record);f.history[0]=reversed;await persistUndoHistory({save:async()=>{}},[reversed]);assert.equal(await fs.readFile(f.old,'utf8'),'标题：归档方案\n第一版');assert.equal(await fs.readFile(f.latest,'utf8'),'标题：归档方案\n第二版');
});
test('version archive refuses newly occupied target, changed candidate and protected/monitored destinations without writes',async t=>{
 const f=await archiveFixture(t);let c=await f.review.compare(f.oldId,f.newId);
 f.settings.syncProtectedRoots=[f.archive];await assert.rejects(f.review.prepareArchive(c.comparisonId,'left',f.archive),/同步保护/);
 f.settings.syncProtectedRoots=[];f.settings.watches=[f.archive];await assert.rejects(f.review.prepareArchive(c.comparisonId,'left',f.archive),/监控目录/);f.settings.watches=[];
 let p=await f.review.prepareArchive(c.comparisonId,'left',f.archive);await fs.writeFile(p.target,'competitor');await assert.rejects(f.review.confirmArchive(p.planId),/占用/);assert.equal(await fs.readFile(p.target,'utf8'),'competitor');assert.equal(await fs.readFile(f.old,'utf8'),'标题：归档方案\n第一版');
 p=await f.review.prepareArchive(c.comparisonId,'left',f.archive);await fs.writeFile(f.latest,'external changed');await assert.rejects(f.review.confirmArchive(p.planId),/变化/);assert.equal(await fs.readFile(f.old,'utf8'),'标题：归档方案\n第一版');assert.equal(f.saves(),0);
});
test('version archive refuses replacement of the previewed destination directory even when the target filename is still vacant',async t=>{
 const f=await archiveFixture(t),c=await f.review.compare(f.oldId,f.newId),p=await f.review.prepareArchive(c.comparisonId,'left',f.archive),relocated=path.join(f.dir,'old-archive');
 await fs.rename(f.archive,relocated);await fs.mkdir(f.archive);await fs.writeFile(path.join(f.archive,'unrelated.txt'),'other user file');
 await assert.rejects(f.review.confirmArchive(p.planId),/目录身份已变化/);
 assert.equal(await fs.readFile(f.old,'utf8'),'标题：归档方案\n第一版');assert.equal(await fs.readFile(f.latest,'utf8'),'标题：归档方案\n第二版');
 assert.deepEqual(await fs.readdir(f.archive),['unrelated.txt']);assert.deepEqual(await fs.readdir(relocated),[]);assert.equal(f.saves(),0);
});
test('version comparison binds original ancestor identities even if both files keep their inode, bytes and revision',async t=>{
 const f=await archiveFixture(t),c=await f.review.compare(f.oldId,f.newId),p=await f.review.prepareArchive(c.comparisonId,'left',f.archive),oldRoot=path.join(f.dir,'old-source');
 const system=require('../../src/main/filesystem'),{signature}=require('../../src/shared/file-signature'),before=[signature(await system.lstat(f.old)),signature(await system.lstat(f.latest))];
 await fs.rename(f.source,oldRoot);await fs.mkdir(f.source);await fs.rename(path.join(oldRoot,'a'),path.join(f.source,'a'));await fs.rename(path.join(oldRoot,'b'),path.join(f.source,'b'));
 assert.deepEqual([signature(await system.lstat(f.old)),signature(await system.lstat(f.latest))],before);
 await assert.rejects(f.review.confirmArchive(p.planId),/目录身份已变化/);
 await assert.rejects(f.review.prepareArchive(c.comparisonId,'left',f.archive),/目录身份已变化/);
 assert.equal(await fs.readFile(f.old,'utf8'),'标题：归档方案\n第一版');assert.equal(await fs.readFile(f.latest,'utf8'),'标题：归档方案\n第二版');assert.deepEqual(await fs.readdir(f.archive),[]);assert.equal(f.saves(),0);
});
test('same-object hardlinks are not treated as independent old versions for archiving',async t=>{
 const f=await archiveFixture(t);await fs.unlink(f.latest);await fs.link(f.old,f.latest);await f.names.rescan();
 const ids=f.review.list({scope:'selected',crossDirectory:true}).groups[0].items,c=await f.review.compare(ids.find(i=>i.file===f.old).id,ids.find(i=>i.file===f.latest).id);assert.equal(c.sameObject,true);await assert.rejects(f.review.prepareArchive(c.comparisonId,'left',f.archive),/同一文件对象/);
});


test('bounded ordered text comparison preserves duplicate lines and exposes truncation without implying byte equality',()=>{
 const reordered=textDifferences('one\ntwo\nthree','two\none\nthree');assert.equal(reordered.similarity,67);assert.equal(reordered.removedCount,1);assert.equal(reordered.addedCount,1);assert.equal(reordered.matched,2);
 const duplicate=textDifferences('same\nsame\nlast','same\nlast');assert.equal(duplicate.removedCount,1);assert.equal(duplicate.removedEntries[0].line,2);assert.equal(duplicate.similarity,80);
 const sample=textDifferences(Array.from({length:100},(_,i)=>'a'+i).join('\n'),Array.from({length:100},(_,i)=>'b'+i).join('\n'));
 assert.equal(sample.leftCount,80);assert.equal(sample.removedCount,80);assert.equal(sample.removedEntries.length,8);assert.equal(sample.sampleTruncated,true);
 const huge=textDifferences('same\n'+'x'.repeat(70000),'same\nsecond');assert.equal(huge.sampleTruncated,true);assert.equal(huge.leftCount,1);
 assert.equal(textDifferences('  line\n\nend','line\nend').similarity,100);assert.equal(textDifferences('', 'line').available,true);
});


test('actual version preview signals upstream clipping, compares true empty text and refuses unavailable text',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-version-clip-')),reader=new ContentRecognizer(path.join(dir,'content.sqlite'));
 t.after(async()=>{await reader.close();await fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
 const source=[['base.txt','header\n'+'x'.repeat(25000)],['new.txt','header\n'+'x'.repeat(23993)+'z'],['empty.txt',''],['invalid.txt',Buffer.from([0xff,0xfe,0x61,0,0x62])],['one.txt','one']];
 const rows=[];for(const [name,data] of source){const target=path.join(dir,name);await fs.writeFile(target,data);rows.push({id:name,target});}
 const review=new VersionReview({history:()=>rows,recognizer:reader});
 const raw=await reader.text(rows[0].target,{preview:true,previewTextOnly:true});assert.equal(raw.textTruncated,true);assert.equal(raw.text.length,24000);assert.equal(raw.image,null);
 const c=await review.compare('base.txt','new.txt');assert.equal(c.identical,false);assert.equal(c.differences.sampleTruncated,true);assert.equal(c.differences.leftCount,1);
 const e=await review.compare('empty.txt','one.txt');assert.equal(e.differences.available,true);assert.equal(e.differences.leftCount,0);assert.equal(e.differences.addedCount,1);assert.equal(e.differences.similarity,0);
 const invalid=await review.compare('invalid.txt','one.txt');assert.equal(invalid.differences,null);assert.ok(invalid.issues.length);await assert.rejects(fs.access(path.join(dir,'content.sqlite')));
});

test('keep one selected version and explicitly recycle all other independent versions, including differing contents',async t=>{
 const f=await archiveFixture(t),third=path.join(path.dirname(f.old),'归档方案_v3.txt');await fs.writeFile(third,'third version contents');await f.names.rescan();
 const group=f.review.list({scope:'selected',crossDirectory:true}).groups[0],keep=group.items.find(x=>x.file===f.latest),recycled=[];
 const trashRoot=path.join(f.dir,'synthetic-bin');await fs.mkdir(trashRoot);
 f.review.trash=async file=>{assert.ok(file.includes('.shinian-retire-copy-'));assert.ok(f.saves()>0,'persist history before trash');const dest=path.join(trashRoot,path.basename(file));await fs.rename(file,dest);recycled.push(dest);};
 const plan=await f.review.prepareKeep(group.key,keep.id,'selected',true);
 assert.equal(plan.count,2);assert.equal(plan.byteIdenticalCount,0);assert.equal(recycled.length,0);assert.equal(f.saves(),0);
 for(const file of [f.old,f.latest,third])await fs.access(file);
 const result=await f.review.confirmKeep(plan.planId);
 assert.equal(result.complete,true,JSON.stringify(result));assert.equal(result.recycled.length,2);assert.deepEqual(result.pending,[]);assert.deepEqual(result.remaining,[]);assert.equal(await fs.readFile(f.latest,'utf8'),'标题：归档方案\n第二版');
 await assert.rejects(fs.access(f.old));await assert.rejects(fs.access(third));assert.equal(recycled.length,2);assert.equal(f.history.filter(r=>r.manualVersionRetirement&&r.trashed).length,2);
 assert.equal(f.review.list({scope:'both',crossDirectory:true}).total,0);await assert.rejects(f.review.confirmKeep(plan.planId),/过期/);
});
test('keep selection stops before any recycle when retained file changes or a new candidate is present',async t=>{
 const f=await archiveFixture(t),group=f.review.list({scope:'selected',crossDirectory:true}).groups[0];f.review.trash=async()=>assert.fail('should not trash');
 let plan=await f.review.prepareKeep(group.key,f.newId,'selected',true);await fs.writeFile(f.latest,'different keep revision');
 await assert.rejects(f.review.confirmKeep(plan.planId),/变化/);await fs.access(f.old);await f.names.rescan();
 const g=f.review.list({scope:'selected',crossDirectory:true}).groups[0],keep=g.items.find(x=>x.file===f.latest);
 plan=await f.review.prepareKeep(g.key,keep.id,'selected',true);await fs.writeFile(path.join(path.dirname(f.old),'归档方案_v3.txt'),'new third version');await f.names.rescan();
 await assert.rejects(f.review.confirmKeep(plan.planId),/变化/);await fs.access(f.old);await fs.access(f.latest);
});
test('recycle failure preserves private original in recovery, stops without claiming it was recycled',async t=>{
 const f=await archiveFixture(t),group=f.review.list({scope:'selected',crossDirectory:true}).groups[0];
 f.review.trash=async()=>{throw Error('synthetic system recycle failure')};
 const plan=await f.review.prepareKeep(group.key,f.newId,'selected',true),r=await f.review.confirmKeep(plan.planId);
 assert.equal(r.complete,false);assert.deepEqual(r.recycled,[]);assert.deepEqual(r.pending,[f.old]);assert.match(r.warning,/保留/);assert.equal(await fs.readFile(f.latest,'utf8'),'标题：归档方案\n第二版');
 const record=f.history.find(x=>x.manualVersionRetirement);assert.ok(record.retireRecoveries[0].id);assert.equal(await fs.readFile(record.retireRecoveries[0].quarantined,'utf8'),'标题：归档方案\n第一版');assert.equal((await inspectRecoveryTransaction(record.retireRecoveries[0].id)).phase,'cleanup-pending');
});
test('keep preview rejects protected roots and same-inode aliases before mutating any version',async t=>{
 const f=await archiveFixture(t),g=f.review.list({scope:'selected',crossDirectory:true}).groups[0];f.review.trash=async()=>assert.fail('should not trash');
 f.settings.syncProtectedRoots=[path.dirname(f.old)];
 await assert.rejects(f.review.prepareKeep(g.key,f.newId,'selected',true),/同步保护/);delete f.settings.syncProtectedRoots;
 const alias=path.join(path.dirname(f.latest),'归档方案_v3.txt');await fs.link(f.latest,alias);await f.names.rescan();
 const next=f.review.list({scope:'selected',crossDirectory:true}).groups[0],keep=next.items.find(x=>x.file===f.latest);
 await assert.rejects(f.review.prepareKeep(next.key,keep.id,'selected',true),/独立普通文件|同一文件对象/);await fs.access(f.old);await fs.access(f.latest);await fs.access(alias);
});
test('version keep history failure never invokes system recycle and preserves isolated original',async t=>{
 const f=await archiveFixture(t),g=f.review.list({scope:'selected',crossDirectory:true}).groups[0];f.review.trash=async()=>assert.fail('no recycle before history');
 const plan=await f.review.prepareKeep(g.key,f.newId,'selected',true);f.review.saveHistory=async()=>{throw Error('synthetic history failure');};
 const r=await f.review.confirmKeep(plan.planId);assert.equal(r.complete,false);assert.deepEqual(r.recycled,[]);assert.match(r.warning,/history failure/);const h=f.history.find(x=>x.manualVersionRetirement);assert.equal(await fs.readFile(h.retireRecoveries[0].quarantined,'utf8'),'标题：归档方案\n第一版');assert.equal(await fs.readFile(f.latest,'utf8'),'标题：归档方案\n第二版');assert.notEqual((await inspectRecoveryTransaction(h.retireRecoveries[0].id)).phase,'completed');
});
test('direct pair keep recycles only explicitly compared other version, not a third candidate',async t=>{
 const f=await archiveFixture(t),third=path.join(path.dirname(f.old),'归档方案_v3.txt');await fs.writeFile(third,'third independent version');await f.names.rescan();
 const group=f.review.list({scope:'selected',crossDirectory:true}).groups[0],oldId=group.items.find(i=>i.file===f.old).id,newId=group.items.find(i=>i.file===f.latest).id,bin=path.join(f.dir,'pair-bin');await fs.mkdir(bin);
 const moved=[];f.review.trash=async p=>{assert.ok(f.saves()>0);const target=path.join(bin,path.basename(p));await fs.rename(p,target);moved.push(target);};
 const comparison=await f.review.compare(oldId,newId),result=await f.review.keepCompared(comparison.comparisonId,'right');
 assert.equal(result.complete,true,JSON.stringify(result));assert.deepEqual(result.recycled,[f.old]);await assert.rejects(fs.access(f.old));assert.equal(await fs.readFile(f.latest,'utf8'),'标题：归档方案\n第二版');assert.equal(await fs.readFile(third,'utf8'),'third independent version');assert.equal(moved.length,1);
 await assert.rejects(f.review.keepCompared(comparison.comparisonId,'left'),/过期/);
});
test('direct pair keep refuses changed comparison evidence even if path still exists',async t=>{
 const f=await archiveFixture(t);f.review.trash=async()=>assert.fail('must not recycle changed comparison');
 const c=await f.review.compare(f.oldId,f.newId);await fs.writeFile(f.latest,'different new content');
 await assert.rejects(f.review.keepCompared(c.comparisonId,'left'),/变化|变更|重新比较/);await fs.access(f.old);assert.equal(await fs.readFile(f.latest,'utf8'),'different new content');
});

test('fast comparison returns full verified equality result without waiting for expensive text extraction, and details are bound to the comparison',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-fast-compare-'));
 t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const rows=[];for(const [id,text] of [['left','old text'],['right','new text']]){const target=path.join(dir,id+'.txt');await fs.writeFile(target,text);rows.push({id,target});}
 let reads=0;
 const review=new VersionReview({history:()=>rows,recognizer:{text:async file=>{reads++;return {text:await fs.readFile(file,'utf8')};}}});
 const quick=await review.compare('left','right',{deferDetails:true});
 assert.equal(quick.identical,false);assert.equal(quick.detailsDeferred,true);assert.equal(quick.differences,null);assert.equal(reads,0);
 const detail=await review.compareDetails(quick.comparisonId);assert.equal(detail.detailsDeferred,false);assert.equal(detail.differences.available,true);assert.equal(reads,2);
 await fs.writeFile(rows[1].target,'external change');
 await assert.rejects(review.compareDetails(quick.comparisonId),/变化/);assert.equal(reads,2);
 await assert.rejects(review.compareDetails('invalid'),/过期/);
 assert.equal(await fs.readFile(rows[0].target,'utf8'),'old text');assert.equal(await fs.readFile(rows[1].target,'utf8'),'external change');
});

test('fast and detailed comparison do not authorize a changed file to be recycled',async t=>{
 const f=await archiveFixture(t);f.review.trash=async()=>assert.fail('changed version must not be recycled');
 const quick=await f.review.compare(f.oldId,f.newId,{deferDetails:true});assert.equal(quick.detailsDeferred,true);
 await fs.writeFile(f.latest,'changed since quick');
 await assert.rejects(f.review.keepCompared(quick.comparisonId,'left'),/变化|变更|重新比较/);
 await fs.access(f.old);await fs.access(f.latest);
});
