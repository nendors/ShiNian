'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {selectedMount,reviewSelectedLocalVolume}=require('../../src/main/linux-volume-trash');
const options={days:30,limitGB:1};
async function fixture(root,where,name,original){
 const folder=path.join(root,where);await fs.mkdir(folder,{mode:0o700});await fs.mkdir(path.join(folder,'files'),{mode:0o700});await fs.mkdir(path.join(folder,'info'),{mode:0o700});
 await fs.writeFile(path.join(folder,'files',name),'private synthetic bytes');await fs.writeFile(path.join(folder,'info',name+'.trashinfo'),'[Trash Info]\nPath='+original+'\nDeletionDate=2001-01-01T12:00:00\n');return folder;
}
function device(n){return (((n>>8n)&0xfffn)|((n>>32n)&0xfffff000n))+':'+((n&0xffn)|((n>>12n)&0xffffff00n));}
test('Linux volume mount parser requires exact local root, rejects network, bind root and ambiguous mounts',()=>{
 const line='7 3 0:42 / /media/Local\\040Disk rw - ext4 /dev/sdb rw\n';
 assert.equal(selectedMount('/media/Local Disk',line).type,'ext4');
 assert.throws(()=>selectedMount('/media/Local Disk/extra',line));
 assert.throws(()=>selectedMount('/media/Local Disk',line.replace('ext4','nfs')));
 assert.throws(()=>selectedMount('/media/Local Disk',line.replace('0:42 / ','0:42 /bound ')));
 assert.throws(()=>selectedMount('/media/Local Disk',line+line));
 assert.throws(()=>selectedMount('/media/Local Disk',line+'8 3 0:42 / /media/alias rw - ext4 /dev/sdb rw\n'));
});
test('isolated actual trash metadata reads both current-user formats separately without following unsafe paths or writing', {skip:process.platform!=='linux'},async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-volume-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const uid=process.getuid(),shared=path.join(root,'.Trash');await fs.mkdir(shared,{mode:0o1777});await fs.chmod(shared,0o1777);
 const a=await fixture(shared,String(uid),'one','folder%2Ffirst.txt'),b=await fixture(root,'.Trash-'+uid,'two','folder%2Fsecond.txt');
 const raw='7 3 '+device((await fs.stat(root,{bigint:true})).dev)+' / '+root+' rw - tmpfs tmpfs rw\n',readMountInfo=async()=>raw;
 const result=await reviewSelectedLocalVolume(root,options,{readMountInfo});
 assert.equal(result.reports.length,2);assert.ok(result.reports.every(x=>x.supported&&x.totalCount===1&&x.complete));
 assert.deepEqual(result.reports.map(x=>x.candidates[0].name),['first.txt','second.txt']);assert.equal(result.reports[0].candidates[0].from,path.join(root,'folder'));
 assert.equal(await fs.readFile(path.join(a,'files','one'),'utf8'),'private synthetic bytes');assert.equal(await fs.readFile(path.join(b,'files','two'),'utf8'),'private synthetic bytes');
 await fs.chmod(shared,0o777);const rejected=await reviewSelectedLocalVolume(root,options,{readMountInfo});assert.equal(rejected.reports[0].supported,false);assert.equal(rejected.reports[1].supported,true);
 await fs.writeFile(path.join(b,'info','two.trashinfo'),'[Trash Info]\nPath=/outside.txt\nDeletionDate=2001-01-01T12:00:00\n');const unsafe=await reviewSelectedLocalVolume(root,options,{readMountInfo});assert.equal(unsafe.reports[1].unknownCount,1);assert.equal(unsafe.reports[1].candidates.length,0);
 await assert.rejects(reviewSelectedLocalVolume(root,options)); // ordinary folder is not actual mount
 await assert.rejects(reviewSelectedLocalVolume(root,options,{readMountInfo:async()=>raw+'8 7 0:99 / '+b+'/files rw - nfs remote rw\n'}));
});
test('actual disposable Linux runner verifies a real local mount and both isolated FreeDesktop formats', {skip:process.platform!=='linux'||process.env.GITHUB_ACTIONS!=='true'},async t=>{
 const root='/dev/shm',uid=process.getuid(),shared=path.join(root,'.Trash'),privatePath=path.join(root,'.Trash-'+uid);
 // Disposable runner only; refuse to touch any existing system or user trash.
 for(const p of [shared,privatePath])await assert.rejects(fs.lstat(p),{code:'ENOENT'});
 await fs.mkdir(shared,{mode:0o1777});t.after(()=>fs.rm(shared,{recursive:true,force:true}));await fs.chmod(shared,0o1777);
 const a=await fixture(shared,String(uid),'one','folder/one.txt');const b=await fixture(root,'.Trash-'+uid,'two','folder/two.txt');t.after(()=>fs.rm(privatePath,{recursive:true,force:true}));
 const result=await reviewSelectedLocalVolume(root,options);assert.equal(result.reports.length,2);assert.ok(result.reports.every(x=>x.complete&&x.totalCount===1));assert.equal(await fs.readFile(path.join(a,'files','one'),'utf8'),'private synthetic bytes');assert.equal(await fs.readFile(path.join(b,'files','two'),'utf8'),'private synthetic bytes');
});
