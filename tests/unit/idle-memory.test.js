const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {ContentRecognizer}=require('../../src/main/content'),{ProcessService}=require('../../src/main/process-service');
async function until(condition){for(let n=0;n<300;n++){if(condition())return;await new Promise(r=>setTimeout(r,20));}assert.fail('idle process did not exit');}
test('idle recognition exits and reloads cached local text without overlapping workers',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-idle-content-')),reader=new ContentRecognizer(path.join(dir,'cache.sqlite'),()=>{},null,{idleMs:100});t.after(async()=>{await reader.close();await fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
 const file=path.join(dir,'local.txt');await fs.writeFile(file,'本地测试');assert.equal(await reader.text(file),'本地测试');const first=reader.worker;
 await until(()=>reader.worker===null&&!reader.stopping);assert.equal(first._serviceClosed,true);const one=reader.text(file),two=reader.text(file);assert.equal(one,two);assert.equal(await one,'本地测试');assert.notEqual(reader.worker,first);
});
test('idle history service exits and commits prepared durable generation after restart',async t=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-idle-history-')),service=new ProcessService('history-archive',{file:path.join(dir,'history.sqlite')},()=>{},{idleMs:100});t.after(async()=>{await service.close();await fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
 const history=[{id:'example',source:'test-a',target:'test-b',time:new Date().toISOString()}];const prepared=await service.call('prepareText',[JSON.stringify(history),null,null]);const first=service.child;await until(()=>service.child===null);assert.equal(first._serviceClosed,true);
 assert.equal(await service.call('commit',[prepared]),true);assert.notEqual(service.child,first);const [status,page]=await Promise.all([service.call('status',[prepared.archiveId]),service.call('page',[prepared.id,0,prepared.archiveId])]);assert.equal(status.committed.count,1);assert.equal(page.rows[0].id,'example');await until(()=>service.child===null);
});
