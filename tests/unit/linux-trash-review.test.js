'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {decodeInfo,reviewLinuxTrash}=require('../../src/main/linux-trash-review');
const now=new Date(2026,11,25,12).valueOf(),options={days:30,limitGB:1};
const old='2026-10-01T10:00:00',recent='2026-12-24T10:00:00';
const meta=(p,d=old)=>'[Trash Info]\nPath='+p+'\nDeletionDate='+d+'\n';
test('FreeDesktop metadata uses local deletion date and first valid keys; never uses trash file name or an invalid time',()=>{
 const r=decodeInfo(meta('Reports/%E5%90%88%E5%90%8C.pdf')+'Path=wrong\nDeletionDate='+recent,'/data');
 assert.equal(r.name,'合同.pdf');assert.equal(r.from,'/data/Reports');assert.equal(r.deleted,new Date(old).valueOf());
 assert.equal(decodeInfo(meta('../else'),' /data'),null);
 assert.equal(decodeInfo(meta('%ZZ'),'/data'),null);
 assert.deepEqual(decodeInfo(meta('/old/dir\\file.txt'),'/data'),{name:'dir\\file.txt',from:'/old',deleted:new Date(old).valueOf()});
 assert.equal(decodeInfo(meta('relative.txt'),'C:\\data'),null);
 assert.equal(decodeInfo(meta('/private/unknown','2026-02-30T10:00:00'),'/data').deleted,null);
 assert.equal(decodeInfo(meta('/private/unknown','unknown'),'/data').deleted,null);
});
async function fixture(t){
 const base=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-trash-fixture-'));
 t.after(()=>fs.rm(base,{recursive:true,force:true}));
 const files=path.join(base,'Trash/files'),info=path.join(base,'Trash/info');await fs.mkdir(files,{recursive:true});await fs.mkdir(info);
 return {base,files,info,review:()=>reviewLinuxTrash(options,{base,now})};
}
test('Linux actual home-trash metadata is read without reading payload or recursive directories and never changes files',{skip:process.platform!=='linux'},async t=>{
 const f=await fixture(t),payload=Buffer.from('untouched private document');
 await fs.writeFile(path.join(f.files,'random-id'),payload);await fs.writeFile(path.join(f.info,'random-id.trashinfo'),meta('/old/final.pdf'));
 await fs.writeFile(path.join(f.files,'recent'),Buffer.alloc(5));await fs.writeFile(path.join(f.info,'recent.trashinfo'),meta('/new/file',recent));
 await fs.mkdir(path.join(f.files,'folder'));await fs.writeFile(path.join(f.files,'folder','unread'),Buffer.alloc(17));await fs.writeFile(path.join(f.info,'folder.trashinfo'),meta('/old/Folder'));
 const result=await f.review();assert.equal(result.complete,true);assert.equal(result.totalCount,3);assert.equal(result.totalBytes,null);assert.equal(result.overLimit,null);assert.equal(result.knownTotalBytes,payload.length+5);assert.equal(result.unknownTotalSize,1);assert.equal(result.unknownCount,0);
 assert.deepEqual(result.candidates.map(c=>[c.name,c.bytes]).sort(),[['Folder',null],['final.pdf',payload.length]]);assert.equal(result.knownOldBytes,payload.length);assert.equal(result.canOpen,false);
 assert.deepEqual(await fs.readFile(path.join(f.files,'random-id')),payload);assert.equal(await fs.readFile(path.join(f.info,'random-id.trashinfo'),'utf8'),meta('/old/final.pdf'));
 assert.deepEqual((await fs.readdir(path.join(f.files,'folder'))),['unread']);
});
test('Linux actual missing, symlink, hardlink and malformed trash metadata are not deemed candidates and unsafe root rejects',{skip:process.platform!=='linux'},async t=>{
 const f=await fixture(t),outside=path.join(f.base,'outside'),outsideBody=meta('/outside/secret');await fs.writeFile(outside,outsideBody);
 for(const name of ['missing','symlink','hardlink','invalid'])await fs.writeFile(path.join(f.files,name),'x');
 await fs.symlink(outside,path.join(f.info,'symlink.trashinfo'));await fs.link(outside,path.join(f.info,'hardlink.trashinfo'));await fs.writeFile(path.join(f.info,'invalid.trashinfo'),'garbage');
 await fs.writeFile(path.join(f.info,'extra.trashinfo'),meta('/old/orphan'));
 const r=await f.review();assert.equal(r.complete,false);assert.equal(r.candidates.length,0);assert.equal(r.unknownCount,4);assert.equal(r.orphanCount,2);assert.equal(r.totalCount,null);assert.equal(r.totalBytes,null);assert.equal(await fs.readFile(outside,'utf8'),outsideBody);
 await fs.rename(path.join(f.base,'Trash'),path.join(f.base,'other'));await fs.symlink(path.join(f.base,'other'),path.join(f.base,'Trash'));
 await assert.rejects(f.review(),/不能安全读取/);
});
test('Linux actual complete regular-file trash gives exact scoped total and nonexistent trash is unknown',{skip:process.platform!=='linux'},async t=>{
 const f=await fixture(t);await fs.writeFile(path.join(f.files,'one'),'abc');await fs.writeFile(path.join(f.info,'one.trashinfo'),meta('/old/one'));
 const r=await f.review();assert.equal(r.totalCount,1);assert.equal(r.totalBytes,3);assert.equal(r.overLimit,false);assert.equal(r.complete,true);
 await fs.rename(path.join(f.base,'Trash'),path.join(f.base,'other'));assert.equal((await f.review()).supported,false);
});

test('FreeDesktop directory-size cache rejects duplicate, unsafe, malformed and oversize values',()=>{
 const {parseDirectorySizes}=require('../../src/main/linux-trash-review');
 const cache=parseDirectorySizes('1024 100 A%20B\n4096 100 duplicate\n9 100 duplicate\n0 101 empty\n9999999999999999999999 101 overflow\n1 101 %2Fetc\n1 101 ..\n1 101 bad%ZZ\n1 101 a/b\n');
 assert.deepEqual([...cache],[['A B',{bytes:1024,seconds:'100'}],['empty',{bytes:0,seconds:'101'}]]);
});
test('Linux actual directory cache is separate from verified bytes; stale, ambiguous, linked and unrelated records never authorize a size',{skip:process.platform!=='linux'},async t=>{
 const f=await fixture(t),cacheFile=path.join(f.base,'Trash','directorysizes');
 const entries=['old folder','stale','duplicate','recent'];
 for(const name of entries){await fs.mkdir(path.join(f.files,name));await fs.writeFile(path.join(f.files,name,'unread'),'unchanged');await fs.writeFile(path.join(f.info,name+'.trashinfo'),meta('/old/'+encodeURIComponent(name),name==='recent'?recent:old));}
 const seconds=async name=>String((await fs.stat(path.join(f.info,name+'.trashinfo'),{bigint:true})).mtimeNs/1000000000n);
 const content='8192 '+await seconds('old folder')+' old%20folder\n16384 1 stale\n8 '+await seconds('duplicate')+' duplicate\n9 '+await seconds('duplicate')+' duplicate\n4096 '+await seconds('recent')+' recent\n999 1 unrelated\n';
 await fs.writeFile(cacheFile,content);let r=await f.review();assert.equal(r.cachedDirectoryBytes,12288);assert.equal(r.cachedOldDirectoryBytes,8192);assert.equal(r.cachedDirectoryCount,2);assert.equal(r.totalBytes,null);assert.equal(r.overLimit,null);assert.equal(r.unknownTotalSize,4);
 const rows=Object.fromEntries(r.candidates.map(x=>[x.name,x]));assert.equal(rows['old folder'].directoryCachedBytes,8192);assert.equal(rows['old folder'].bytes,null);assert.equal(rows.stale.directoryCachedBytes,null);assert.equal(rows.duplicate.directoryCachedBytes,null);assert.equal(await fs.readFile(cacheFile,'utf8'),content);assert.equal(await fs.readFile(path.join(f.files,'old folder','unread'),'utf8'),'unchanged');
 const outside=path.join(f.base,'unrelated-cache');await fs.rename(cacheFile,outside);await fs.symlink(outside,cacheFile);r=await f.review();assert.equal(r.cachedDirectoryCount,0);assert.equal(r.cachedDirectoryBytes,null);assert.equal(await fs.readFile(outside,'utf8'),content);
 await fs.unlink(cacheFile);await fs.link(outside,cacheFile);r=await f.review();assert.equal(r.cachedDirectoryCount,0);assert.equal(r.totalBytes,null);
});
