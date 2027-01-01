const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {DateNormalizer}=require('../../src/main/dates-service');
const {DuplicateIndex}=require('../../src/main/duplicate-index-service');
const {ProcessService}=require('../../src/main/process-service');
test('真实监控在后台注册，文件事件增量返回，空闲轮询不重复扫描',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-watch-process-')),file=path.join(root,'a.txt');await fs.writeFile(file,'one');const filesystem=require('../../src/main/filesystem'),{SourceMonitor}=require('../../src/main/source-monitor');const calls=[];
 const monitor=new SourceMonitor({inspect:async(...args)=>{calls.push(args[1]);return filesystem.inspectDirectory(...args);}});t.after(async()=>{monitor.close();await filesystem.close();await fs.rm(root,{recursive:true,force:true});});
 await monitor.poll([root]);await monitor.poll([root]);assert.equal(calls.length,1);await fs.appendFile(file,'two');for(let n=0;n<100&&!monitor.roots.get(root).pending.size;n++)await new Promise(r=>setTimeout(r,10));const update=await monitor.poll([root]);assert.ok(update.updates.some(item=>item.file===file&&item.stat.size===6));assert.deepEqual(calls[1],['a.txt']);
});
test('元数据进程超时后确认退出，下次请求恢复且主线程定时器仍运行',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-service-timeout-')),file=path.join(root,'file');await fs.writeFile(file,'safe');const service=new ProcessService('filesystem');t.after(async()=>{await service.close();await fs.rm(root,{recursive:true,force:true});});
 let responsive=false;setTimeout(()=>{responsive=true;},0);await assert.rejects(service.call('lstat',[file],{timeout:1}),{code:'FILE_TIMEOUT'});assert.equal(responsive,true);assert.equal((await service.call('lstat',[file])).size,4);
});
test('日期清单落盘后跨进程核验，主进程不接收逐项 Stat；变化仍被发现',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-services-')),source=path.join(root,'input'),cache=path.join(root,'cache');await fs.mkdir(source);for(let n=0;n<300;n++)await fs.writeFile(path.join(source,`file-${n}.txt`),'bytes');
 const dates=new DateNormalizer(()=>{},cache),index=new DuplicateIndex(path.join(root,'index.sqlite'));t.after(async()=>{await Promise.all([dates.close(),index.close()]);await fs.rm(root,{recursive:true,force:true});});
 const reports=await dates.prepare([source],{},true),report=reports.get(source);assert.equal(report.entries,undefined);assert.equal(report.snapshot.size,301);assert.ok(report.snapshot.manifest.endsWith('.sqlite'));
 const checked=await index.check([{source,target:path.join(root,'archive','input')}],new Map([[source,report.snapshot]]));assert.equal(checked.issues.length,0);await index.verifySource(source,checked.snapshots.get(source));
 await fs.appendFile(path.join(source,'file-1.txt'),'changed');await assert.rejects(index.verifySource(source,checked.snapshots.get(source)),{code:'FILE_CHANGED'});
 if(process.platform==='win32'){
   require('../../src/main/recovery-registry').configureRecoveryRegistry(path.join(root,'recovery-registry'));
   const named=path.join(source,'document-2020年.txt');await fs.writeFile(named,'dated');const report=(await dates.prepare([source],{},false)).get(source);assert.deepEqual(report.errors,[]);
   const {plan,execute}=require('../../src/main/organizer');const item=await plan(source,{destination:path.join(root,'archive'),keywords:[]},false,null,report.info);
   await execute(item,()=>index.verifySource(source,report.snapshot),()=>dates.restore(report,source,item.target));assert.equal((await fs.stat(path.join(item.target,'document-2020年.txt'))).birthtime.getFullYear(),2020);assert.ok(item.undoFingerprint);
 }
});

test('bounded process service refuses excess queued requests and expires waiting operations without executing them',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-service-queue-')),file=path.join(root,'fixture');await fs.writeFile(file,'safe');
 const service=new ProcessService('filesystem',{},()=>{},{maxPending:2,queueTimeoutMs:25});
 t.after(async()=>{await service.close();await fs.rm(root,{recursive:true,force:true});});
 let release;service.tail=new Promise(r=>release=r);
 const first=service.call('lstat',[file]);const second=service.call('unlink',[file]);
 await assert.rejects(service.call('unlink',[file]),{code:'SERVICE_QUEUE_FULL'});
 await new Promise(r=>setTimeout(r,40));await assert.rejects(first,{code:'SERVICE_QUEUE_TIMEOUT'});await assert.rejects(second,{code:'SERVICE_QUEUE_TIMEOUT'});assert.equal(await fs.readFile(file,'utf8'),'safe');
 release();await service.tail;assert.equal(service.pending,0);
 // Restore normal timeout for the worker handshake; no expired mutation ran.
 service.queueTimeoutMs=5000;assert.equal((await service.call('lstat',[file])).size,4);
});
