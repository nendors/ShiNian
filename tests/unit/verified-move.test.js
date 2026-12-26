'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const filesystem=require('../../src/main/filesystem'),quarantine=require('../../src/main/private-quarantine'),{execute}=require('../../src/main/organizer'),{finalizeVerifiedCopy}=require('../../src/main/verified-copy');
const {configureRecoveryRegistry,inspectRecoveryTransaction,prepareRecoveryCopy,confirmRecoveryCopy}=require('../../src/main/recovery-registry');
async function fixture(t,cross=false){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'verified-move-')),cleanups=[];
 // Windows cannot unlink live SQLite WAL/SHM files or locked source handles.
 // Close resources in LIFO order before removing the isolated test directory.
 const cleanup=fn=>cleanups.push(fn);
 t.after(async()=>{try{for(const fn of cleanups.reverse())await fn();}finally{await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});}});
 const registry=configureRecoveryRegistry(path.join(root,'registry'));
 let output=path.join(root,'out');
 if(cross){output=await fs.mkdtemp(path.join(process.env.HAZEL_CROSS_VOLUME_TEST_ROOT,'move-cross-'));cleanup(()=>fs.rm(output,{recursive:true,force:true,maxRetries:5,retryDelay:100}));assert.notEqual((await fs.stat(root)).dev,(await fs.stat(output)).dev,'test must genuinely cross volumes');}
 const source=path.join(root,'source.txt'),target=path.join(output,'target.txt');await fs.writeFile(source,'verified original');
 return {root,registry,source,target,cleanup,item:{source,target,action:'move',allowFastMove:false}};
}
async function read(file){return fs.readFile(file,'utf8')}
test('verified move isolates original instead of deleting source path; history completion cleans exact private artifacts',async t=>{
 const f=await fixture(t),originalUnlink=filesystem.unlink;
 t.mock.method(filesystem,'unlink',async(file,...args)=>{assert.notEqual(file,f.source,'public source pathname must not be unlinked');return originalUnlink(file,...args);});
 const original=await fs.stat(f.source,{bigint:true});
 const result=await execute(f.item);assert.equal(await read(f.target),'verified original');await assert.rejects(fs.lstat(f.source),{code:'ENOENT'});
 const info=result.copyRecovery;assert.ok(info.id);assert.equal(await read(info.quarantined),'verified original');
 const publicCopy=await fs.stat(f.target,{bigint:true}), quarantined=await fs.stat(info.quarantined,{bigint:true});
 assert.equal(info.stagedProof.inoExact,String(publicCopy.ino));assert.equal(info.stagedProof.devExact,String(publicCopy.dev));
 assert.equal(info.quarantinedProof.inoExact,String(quarantined.ino));assert.equal(info.quarantinedProof.devExact,String(quarantined.dev));
 assert.equal(quarantined.ino,original.ino);assert.equal(quarantined.dev,original.dev);
 assert.notDeepEqual([publicCopy.dev,publicCopy.ino],[quarantined.dev,quarantined.ino]);
 const tx=await inspectRecoveryTransaction(info.id);assert.equal(tx.operation,'verified-move');assert.equal(tx.phase,'source-cleanup-finished');assert.equal(tx.locations.quarantined.status,'present');
 await finalizeVerifiedCopy(result);await assert.rejects(fs.access(info.root));await assert.rejects(fs.access(info.sourceRoot));assert.equal(await read(f.target),'verified original');assert.equal((await inspectRecoveryTransaction(info.id)).phase,'completed');
});
test('destination competitor causes no source isolation and survives without overwrite',async t=>{
 const f=await fixture(t),link=filesystem.link;
 t.mock.method(filesystem,'link',async(from,to)=>{if(to===f.target)await fs.writeFile(to,'rival',{flag:'wx'});return link(from,to);});
 const spy=t.mock.method(quarantine,'moveExclusive',async()=>assert.fail('must not isolate source'));
 await assert.rejects(execute(f.item),{code:'EEXIST'});assert.equal(spy.mock.calls.length,0);
 assert.equal(await read(f.source),'verified original');assert.equal(await read(f.target),'rival');
});
test('source path replaced during isolation: original copied, unexpected new source preserved and transaction not completed',async t=>{
 const f=await fixture(t),move=quarantine.moveExclusive;let stash;
 t.mock.method(quarantine,'moveExclusive',async(from,to)=>{stash=to;await fs.rename(from,path.join(f.root,'prior-original.txt'));await fs.writeFile(from,'rival revision');await move(from,to);});
 let retained;await assert.rejects(execute(f.item),e=>{retained=e.retainedTarget;return e.code==='SOURCE_CLEANUP_FAILED';});
 assert.equal(await read(f.target),'verified original');assert.equal(await read(f.source),'rival revision');assert.equal(await read(stash),'rival revision');
 assert.equal(await read(path.join(f.root,'prior-original.txt')),'verified original');assert.ok(retained);
});
test('private quarantine name conflict preserves competitor and source; no blind retry or deletion',async t=>{
 const f=await fixture(t),move=quarantine.moveExclusive;let stash;
 t.mock.method(quarantine,'moveExclusive',async(from,to)=>{stash=to;await fs.writeFile(to,'private rival',{flag:'wx'});await move(from,to);});
 await assert.rejects(execute(f.item),{code:'SOURCE_CLEANUP_FAILED'});
 assert.equal(await read(stash),'private rival');assert.equal(await read(f.source),'verified original');assert.equal(await read(f.target),'verified original');
});
test('existing hard link in quarantine is not evidence the source was moved',async t=>{
 const f=await fixture(t),move=quarantine.moveExclusive;let stash;
 t.mock.method(quarantine,'moveExclusive',async(from,to)=>{stash=to;await fs.link(from,to);await move(from,to);});
 await assert.rejects(execute(f.item),{code:'SOURCE_CLEANUP_FAILED'});
 assert.equal(await read(f.source),'verified original');assert.equal(await read(f.target),'verified original');assert.equal(await read(stash),'verified original');
});
test('history persisted but destination edited: source isolation and original exact bytes remain recoverable',async t=>{
 const f=await fixture(t),result=await execute(f.item),info=result.copyRecovery;await fs.writeFile(f.target,'external edit');
 await finalizeVerifiedCopy(result);assert.equal(await read(f.target),'external edit');assert.equal(await read(info.quarantined),'verified original');
 const tx=await inspectRecoveryTransaction(info.id);assert.equal(tx.phase,'cleanup-pending');assert.ok(tx.copyCandidates.some(x=>x.key==='quarantined'));
 const out=path.join(f.root,'safe-export');await fs.mkdir(out);const plan=await prepareRecoveryCopy(info.id,'quarantined',out);const saved=await confirmRecoveryCopy(plan.token);assert.equal(await read(saved.file),'verified original');
});
test('new source name arrives after isolated original: preserve new file and remove only old private artifact',async t=>{
 const f=await fixture(t),move=quarantine.moveExclusive;
 t.mock.method(quarantine,'moveExclusive',async(from,to)=>{await move(from,to);await fs.writeFile(from,'new arrival',{flag:'wx'});});
 const result=await execute(f.item);assert.match(result.cleanupWarning,/新文件/);assert.equal(await read(f.source),'new arrival');
 await finalizeVerifiedCopy(result);assert.equal(await read(f.source),'new arrival');assert.equal(await read(f.target),'verified original');
});
test('real cross-volume move from source to archive device and recovery', {skip:!process.env.HAZEL_CROSS_VOLUME_TEST_ROOT},async t=>{
 const f=await fixture(t,true),result=await execute({...f.item,allowFastMove:true});assert.equal(result.fastMove,undefined);assert.equal(await read(f.target),'verified original');
 const info=result.copyRecovery;assert.notEqual(info.quarantinedProof.dev,info.stagedProof.dev);await finalizeVerifiedCopy(result);await assert.rejects(fs.access(f.source));assert.equal(await read(f.target),'verified original');
});
test('Windows actual source handle sharing Read denies rename/delete; source and verified copy are preserved',{skip:process.platform!=='win32'},async t=>{
 const f=await fixture(t),{spawn}=require('node:child_process'),script="$ErrorActionPreference='Stop';$p=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine()));$f=[IO.File]::Open($p,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read);try{[Console]::WriteLine('READY');[void][Console]::ReadLine()}finally{$f.Dispose()}";
 const exe=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 const child=spawn(exe,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{windowsHide:true,stdio:['pipe','pipe','pipe']});
 const closed=new Promise(resolve=>child.once('close',resolve));f.cleanup(async()=>{if(child.exitCode===null){child.stdin.end('\n');await closed;}});
 await new Promise((resolve,reject)=>{let data='',err='';const timer=setTimeout(()=>{child.kill();reject(new Error('file lock helper did not become ready: '+err));},12000);
  child.stdout.on('data',b=>{data+=b;if(data.includes('READY')){clearTimeout(timer);resolve();}});child.stderr.on('data',b=>err+=b);child.once('error',e=>{clearTimeout(timer);reject(e)});child.once('close',()=>{clearTimeout(timer);if(!data.includes('READY'))reject(Error('file lock helper ended: '+err))});
  child.stdin.write(Buffer.from(f.source,'utf8').toString('base64')+'\n');
 });
 await assert.rejects(execute(f.item),e=>e.code==='SOURCE_CLEANUP_FAILED'&&!!e.retainedTarget);
 assert.equal(await read(f.source),'verified original');assert.equal(await read(f.target),'verified original');
 child.stdin.end('\n');await closed;
});
test('real cross-volume pipeline failed durable history write preserves target and privately isolated original',{skip:!process.env.HAZEL_CROSS_VOLUME_TEST_ROOT},async t=>{
 const f=await fixture(t,true),{processPathsNow}=require('../../src/main/pipeline'),{DateNormalizer}=require('../../src/main/dates-service'),{DuplicateIndex}=require('../../src/main/duplicate-index-service');
 const dates=new DateNormalizer(),index=new DuplicateIndex(path.join(f.root,'index.sqlite'));f.cleanup(async()=>{try{await dates.close();}finally{await index.close();}});
 const config={destination:path.dirname(f.target),rules:[],watches:[],history:[],datePolicy:{enabled:false}};
 let historyFile;
 await assert.rejects(processPathsNow({paths:[f.source],rules:false,configStore:{config,save:async()=>{
  historyFile=config.history[0];assert.ok(historyFile.copyRecovery?.quarantined);
  assert.equal(await read(historyFile.copyRecovery.quarantined),'verified original');
  assert.equal(await read(historyFile.target),'verified original');
  throw Error('synthetic disk full history write');
 }},dateNormalizer:dates,duplicateIndex:index,reportProgress:()=>{},currentTask:{id:'cross-move',label:'整理'},broadcast:()=>{},trash:async()=>assert.fail('must not trash'),cloudCheck:async()=>new Set()}),/synthetic disk full/);
 assert.equal(await read(historyFile.copyRecovery.quarantined),'verified original');assert.equal(await read(historyFile.target),'verified original');
 await assert.rejects(fs.lstat(f.source),{code:'ENOENT'});
 const report=await inspectRecoveryTransaction(historyFile.copyRecovery.id);assert.equal(report.phase,'source-cleanup-finished');assert.equal(report.locations.quarantined.status,'present');
});
test('same-volume fast move keeps its original inode and durable recovery until history is saved',async t=>{
 const f=await fixture(t),original=await fs.stat(f.source,{bigint:true}),unlink=filesystem.unlink;
 t.mock.method(filesystem,'unlink',async(file,...args)=>{assert.notEqual(file,f.source);assert.notEqual(file,f.target);return unlink(file,...args);});
 const result=await execute({...f.item,allowFastMove:true}),info=result.copyRecovery;
 assert.equal(result.fastMove,true);assert.ok(info.id);assert.equal((await fs.stat(f.target,{bigint:true})).ino,original.ino);
 assert.equal(info.quarantinedProof.inoExact,String(original.ino));assert.equal(info.stagedProof.inoExact,String(original.ino));
 assert.equal(info.quarantinedProof.devExact,String(original.dev));assert.equal(info.stagedProof.devExact,String(original.dev));
 assert.equal(await read(info.quarantined),'verified original');await assert.rejects(fs.access(f.source));
 assert.equal((await inspectRecoveryTransaction(info.id)).phase,'source-cleanup-finished');
 await finalizeVerifiedCopy(result);assert.equal(await read(f.target),'verified original');assert.equal((await fs.stat(f.target)).nlink,1);
 assert.equal((await inspectRecoveryTransaction(info.id)).phase,'completed');
});
test('same-volume stage must retain original bytes when public source is replaced before final publication',async t=>{
 const f=await fixture(t),fingerprint=filesystem.fingerprint;let staged;
 t.mock.method(filesystem,'fingerprint',async(file,...args)=>{
  if(path.basename(file)==='incoming'&&!staged){staged=file;await fs.unlink(f.source);await fs.writeFile(f.source,'replacement');}
  return fingerprint(file,...args);
 });
 await assert.rejects(execute({...f.item,allowFastMove:true}),e=>e.code==='SOURCE_CLEANUP_FAILED'&&!!e.retainedTarget);
 assert.equal(await read(f.source),'replacement');assert.equal(await read(staged),'verified original');await assert.rejects(fs.access(f.target));
});
test('same-volume fast move with real index snapshot and failed history write retains durable private original',async t=>{
 const f=await fixture(t),{processPathsNow}=require('../../src/main/pipeline'),{DateNormalizer}=require('../../src/main/dates-service'),{DuplicateIndex}=require('../../src/main/duplicate-index-service');
 const dates=new DateNormalizer(),index=new DuplicateIndex(path.join(f.root,'index.sqlite'));f.cleanup(async()=>{try{await dates.close();}finally{await index.close();}});
 const config={destination:path.dirname(f.target),rules:[],watches:[],history:[],datePolicy:{enabled:false}};
 let historyFile;
 await assert.rejects(processPathsNow({paths:[f.source],rules:false,configStore:{config,save:async()=>{
  historyFile=config.history[0];assert.equal(historyFile.fastMove,true);assert.ok(historyFile.copyRecovery?.quarantined);
  assert.equal(await read(historyFile.copyRecovery.quarantined),'verified original');assert.equal(await read(historyFile.target),'verified original');
  throw Error('synthetic disk full history write');
 }},dateNormalizer:dates,duplicateIndex:index,reportProgress:()=>{},currentTask:{id:'same-move',label:'整理'},broadcast:()=>{},trash:async()=>assert.fail('must not trash'),cloudCheck:async()=>new Set()}),/synthetic disk full/);
 assert.equal(await read(historyFile.copyRecovery.quarantined),'verified original');assert.equal(await read(historyFile.target),'verified original');await assert.rejects(fs.access(f.source));
 assert.equal((await inspectRecoveryTransaction(historyFile.copyRecovery.id)).phase,'source-cleanup-finished');
});
