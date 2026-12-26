'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{DatabaseSync}=require('node:sqlite'),{AutoSyncJobs}=require('../../src/main/auto-sync-jobs'),{FileTasks}=require('../../src/main/file-tasks'),{configureRecoveryRegistry}=require('../../src/main/recovery-registry');
async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-auto-sync-')),source=path.join(root,'source'),target=path.join(root,'target'),file=path.join(root,'jobs.sqlite');
 await fs.mkdir(source);await fs.mkdir(target);configureRecoveryRegistry(path.join(root,'recovery'));const cfg={paused:false,pausedWatchRoots:[],watches:[],syncProtectedRoots:[]},history=[],state={now:Date.now(),quitting:false,blocked:false,progress:null,saves:0};const tasks=new FileTasks();
 const deps={file,settings:()=>cfg,history:()=>history,save:async()=>{state.saves++;},trash:async()=>assert.fail('automatic job must not recycle'),cloudCheck:async()=>new Set(),progress:(...args)=>state.progress?.(...args),fileTasks:tasks,isQuitting:()=>state.quitting,isRecoveryBlocked:()=>state.blocked,now:()=>state.now};
 let service=new AutoSyncJobs(deps);t.after(async()=>{service.close();await fs.rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:100});});
 return{root,source,target,file,cfg,history,state,tasks,get svc(){return service;},restart(){service.close();service=new AutoSyncJobs(deps);return service;}};
}
test('scheduled only-add sync: explicit authorization, no defaults, actual copy, no overwrite/delete, persistent next check and history',async t=>{
 const f=await fixture(t);assert.deepEqual(f.svc.list(),[]);await assert.rejects(fs.access(f.file));await assert.rejects(f.svc.add(f.source,f.target,15,false),/明确确认/);
 await fs.writeFile(path.join(f.source,'new.txt'),'new file');await fs.writeFile(path.join(f.source,'conflict.txt'),'source differs');await fs.writeFile(path.join(f.target,'conflict.txt'),'already here');await fs.writeFile(path.join(f.target,'extra.txt'),'keep extra');
 const [job]=await f.svc.add(f.source,f.target,15,true);assert.equal(await f.svc.tick(),null);assert.equal(job.nextRun,f.state.now+15*60000);await assert.rejects(fs.access(path.join(f.target,'new.txt')));
 f.state.now=job.nextRun;const result=await f.svc.tick();assert.equal(result.copied,1);assert.equal(result.counts.conflict,1);assert.equal(result.counts.extra,1);assert.equal(result.updated,0);assert.equal(await fs.readFile(path.join(f.source,'new.txt'),'utf8'),'new file');assert.equal(await fs.readFile(path.join(f.target,'new.txt'),'utf8'),'new file');assert.equal(await fs.readFile(path.join(f.target,'conflict.txt'),'utf8'),'already here');assert.equal(await fs.readFile(path.join(f.target,'extra.txt'),'utf8'),'keep extra');assert.equal(f.history.length,1);
 f.restart();const [persisted]=f.svc.list();assert.equal(persisted.id,job.id);assert.equal(persisted.status,'conflicts');assert.equal(persisted.lastResult.copied,1);
 await fs.writeFile(path.join(f.source,'new.txt'),'changed source');await fs.unlink(path.join(f.source,'conflict.txt'));f.state.now=persisted.nextRun;const next=await f.svc.tick();assert.equal(next.copied,0);assert.equal(await fs.readFile(path.join(f.target,'new.txt'),'utf8'),'new file');assert.equal(await fs.readFile(path.join(f.target,'conflict.txt'),'utf8'),'already here');
});
test('global/scope pause, exit, recovery blocked, busy queue and target identity replacement block background writes',async t=>{
 const f=await fixture(t);await fs.writeFile(path.join(f.source,'item.txt'),'x');const [job]=await f.svc.add(f.source,f.target,15,true);
 f.svc.runSoon(job.id);f.cfg.paused=true;assert.equal(await f.svc.tick(),null);f.cfg.paused=false;f.cfg.pausedWatchRoots=[f.source];assert.equal(await f.svc.tick(),null);assert.equal(f.svc.list()[0].status,'paused-scope');f.cfg.pausedWatchRoots=[];
 f.svc.runSoon(job.id);f.state.quitting=true;assert.equal(await f.svc.tick(),null);f.state.quitting=false;f.state.blocked=true;assert.equal(await f.svc.tick(),null);f.state.blocked=false;
 let release;const busy=f.tasks.run(()=>new Promise(r=>release=r),'other');await new Promise(r=>setImmediate(r));assert.equal(await f.svc.tick(),null);release();await busy;await assert.rejects(fs.access(path.join(f.target,'item.txt')));
 await fs.rename(f.target,path.join(f.root,'old-target'));await fs.mkdir(f.target);assert.equal(await f.svc.tick(),null);assert.equal(f.svc.list()[0].enabled,false);assert.equal(f.svc.list()[0].status,'blocked');await assert.rejects(f.svc.toggle(job.id,true),/替换/);await assert.rejects(fs.access(path.join(f.target,'item.txt')));
});
test('persistent interrupted background job is disabled until explicitly reviewed and re-enabled; no automatic repeat',async t=>{
 const f=await fixture(t);const [job]=await f.svc.add(f.source,f.target,15,true);f.svc.close();const db=new DatabaseSync(f.file);db.prepare("UPDATE jobs SET status='running',next_run=0 WHERE id=?").run(job.id);db.close();
 f.restart();const [current]=f.svc.list();assert.equal(current.status,'interrupted');assert.equal(current.enabled,false);await fs.writeFile(path.join(f.source,'new.txt'),'x');assert.equal(await f.svc.tick(),null);await assert.rejects(fs.access(path.join(f.target,'new.txt')));
 await f.svc.toggle(job.id,true);f.svc.runSoon(job.id);assert.equal((await f.svc.tick()).copied,1);
});
test('pause while processing a batch stops later file, persists earlier copy and no automatic retry on uncertain execution',async t=>{
 const f=await fixture(t);await fs.writeFile(path.join(f.source,'a.txt'),'a');await fs.writeFile(path.join(f.source,'b.txt'),'b');const [job]=await f.svc.add(f.source,f.target,15,true);
 f.state.progress=(_message,details)=>{if(details.phase==='copying'&&details.processed===1)f.cfg.paused=true;};
 f.svc.runSoon(job.id);const r=await f.svc.tick();assert.equal(r.copied,1);assert.equal(r.paused,true);assert.equal(r.blocked,1);assert.equal(f.svc.list()[0].enabled,false);assert.equal(await fs.readFile(path.join(f.target,'a.txt'),'utf8'),'a');await assert.rejects(fs.access(path.join(f.target,'b.txt')));assert.ok(f.history.some(x=>!x.error&&x.target.endsWith('a.txt')));
 f.cfg.paused=false;assert.equal(await f.svc.tick(),null);
});
test('reject overlapping authorization, watched output, protected roots and interval settings',async t=>{
 const f=await fixture(t);await assert.rejects(f.svc.add(f.source,f.target,1,true),/间隔/);f.cfg.syncProtectedRoots=[f.target];await assert.rejects(f.svc.add(f.source,f.target,15,true),/同步保护/);f.cfg.syncProtectedRoots=[];f.cfg.watches=[f.target];await assert.rejects(f.svc.add(f.source,f.target,15,true),/自动整理来源/);f.cfg.watches=[];
 const [job]=await f.svc.add(f.source,f.target,15,true);const another=path.join(f.root,'another');await fs.mkdir(another);await assert.rejects(f.svc.add(f.target,another,30,true),/重叠/);await f.svc.toggle(job.id,false);assert.equal(f.svc.list()[0].enabled,false);assert.deepEqual(f.svc.remove(job.id),[]);assert.equal((await fs.stat(f.target)).isDirectory(),true);
});

test('opt-in empty folder job persists setting and creates only new empty leaf directories, never copies partial downloads',async t=>{
 const f=await fixture(t);await fs.mkdir(path.join(f.source,'a','empty'),{recursive:true});await fs.writeFile(path.join(f.source,'in-progress.part'),'partial');
 const [job]=await f.svc.add(f.source,f.target,15,true,true);assert.equal(job.includeEmptyFolders,true);f.restart();assert.equal(f.svc.list()[0].includeEmptyFolders,true);f.svc.runSoon(job.id);const r=await f.svc.tick();assert.equal(r.copiedFolders,1);assert.equal(r.counts.ignored,1);assert.deepEqual(await fs.readdir(path.join(f.target,'a','empty')),[]);await assert.rejects(fs.access(path.join(f.target,'in-progress.part')));assert.equal(await fs.readFile(path.join(f.source,'in-progress.part'),'utf8'),'partial');
});

test('legacy auto-sync root proof without exact birth marker stops and retains job and history for explicit re-selection',async t=>{
 const f=await fixture(t);await fs.writeFile(path.join(f.source,'future.txt'),'safe');const [job]=await f.svc.add(f.source,f.target,15,true);
 f.svc.close();const db=new DatabaseSync(f.file),r=db.prepare('SELECT source_proof FROM jobs WHERE id=?').get(job.id),proof=JSON.parse(r.source_proof);assert.ok(proof.birthtimeNsExact);delete proof.birthtimeNsExact;db.prepare('UPDATE jobs SET source_proof=?,next_run=0 WHERE id=?').run(JSON.stringify(proof),job.id);db.close();
 f.restart();assert.equal(await f.svc.tick(),null);const saved=f.svc.list()[0];assert.equal(saved.id,job.id);assert.equal(saved.enabled,false);assert.equal(saved.status,'blocked');assert.match(saved.lastResult.reason,/创建标记/);
 await assert.rejects(f.svc.toggle(job.id,true),/创建标记/);assert.equal(f.history.length,0);await assert.rejects(fs.access(path.join(f.target,'future.txt')));assert.equal(await fs.readFile(path.join(f.source,'future.txt'),'utf8'),'safe');
});
