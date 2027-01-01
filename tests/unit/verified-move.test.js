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
 return {root,registry,source,target,cleanup,item:{source,target,action:'move',allowFastMove:true}};
}
async function read(file){return fs.readFile(file,'utf8')}
async function legacyIndependent(t){
 const f=await fixture(t),id=require('node:crypto').randomUUID(),root=path.join(path.dirname(f.target),'.shinian-verified-move-'+id),sourceRoot=path.join(path.dirname(f.source),'.shinian-verified-move-source-'+id),staged=path.join(root,'incoming'),journal=path.join(root,'RECOVERY.json'),quarantined=path.join(sourceRoot,'original');
 const {proofOf}=require('../../src/main/recovery-format'),proof=async file=>proofOf(await filesystem.lstat(file));
 await fs.mkdir(root,{recursive:true});await fs.mkdir(sourceRoot);const sourceProof=await proof(f.source);
 await f.registry.register({id,operation:'verified-move',root,journal,source:f.source,target:f.target,staged,sourceRoot,quarantined,sourceProof});
 await fs.writeFile(journal,JSON.stringify({version:2,transactionId:id,operation:'verified-move',root,source:f.source,target:f.target,staged,sourceRoot,quarantined}));
 await fs.copyFile(f.source,staged);await fs.link(staged,f.target);await quarantine.moveExclusive(f.source,quarantined);
 const undoFingerprint=await filesystem.fingerprint(quarantined);
 for(const phase of ['stage-verified','target-installed','source-cleanup-started','source-cleanup-finished'])await f.registry.mark(id,phase,{fingerprint:undoFingerprint});
 const data={id,root,rootProof:await proof(root),stagedProof:await proof(staged),journalProof:await proof(journal),sourceRoot,quarantined,sourceRootProof:await proof(sourceRoot),quarantinedProof:await proof(quarantined)};
 const item={...f.item,allowFastMove:false,undoFingerprint,copyRecovery:data};
 const history=await fs.open(path.join(f.root,'legacy-history.json'),'wx');try{await history.writeFile(JSON.stringify([item]));await history.sync();}finally{await history.close();}
 assert.notDeepEqual([data.quarantinedProof.devExact,data.quarantinedProof.inoExact],[data.stagedProof.devExact,data.stagedProof.inoExact]);
 return {...f,item,data,staged};
}
test('new non-fast moves fail closed before copying or isolating original and never accumulate recovery stages',async t=>{
 const f=await fixture(t),unlink=t.mock.method(filesystem,'unlink',async()=>assert.fail('must not unlink'));
 for(let i=0;i<4;i++)await assert.rejects(execute({...f.item,allowFastMove:false,allowCustodyMove:false}),{code:'MOVE_RETIREMENT_UNSAFE'});
 assert.equal(await read(f.source),'verified original');await assert.rejects(fs.access(path.dirname(f.target)));assert.equal(unlink.mock.calls.length,0);
 assert.deepEqual((await fs.readdir(f.root)).sort(),['source.txt']);
});
test('unsupported fast hardlink never falls through to independent-copy deletion and preserves original error for a safe rename caller',async t=>{
 const f=await fixture(t);const link=t.mock.method(filesystem,'link',async()=>{throw Object.assign(Error('link unsupported'),{code:'ENOTSUP',syscall:'link'});});
 await assert.rejects(execute({...f.item,allowCustodyMove:false}),error=>error.code==='MOVE_RETIREMENT_UNSAFE'&&error.cause?.code==='ENOTSUP');
 assert.equal(await read(f.source),'verified original');await assert.rejects(fs.access(f.target));
 assert.equal(link.mock.calls.length,1);assert.deepEqual(await fs.readdir(path.dirname(f.target)),[]);
});
test('preexisting independent move retains exact original and recovery after history instead of authorizing unsafe retirement',async t=>{
 const f=await legacyIndependent(t),unlink=t.mock.method(filesystem,'unlink',async()=>assert.fail('must not retire independent original'));
 const result=await finalizeVerifiedCopy(f.item);assert.equal(result.complete,false);
 assert.equal(await read(f.target),'verified original');assert.equal(await read(f.data.quarantined),'verified original');assert.equal(await read(f.staged),'verified original');
 assert.equal(f.item.retainedTarget,f.data.sourceRoot);assert.equal(unlink.mock.calls.length,0);
 const tx=await inspectRecoveryTransaction(f.data.id);assert.equal(tx.phase,'cleanup-pending');assert.ok(tx.copyCandidates.some(x=>x.key==='quarantined'));
});
test('legacy independent original survives concurrent external edit, removal and replacement at durable history boundary',async t=>{
 for(const action of ['edit','remove','replace']){
  await t.test(action,async sub=>{
   const f=await legacyIndependent(sub),mark=f.registry.mark.bind(f.registry);let triggered=0;
   sub.mock.method(f.registry,'mark',async(id,phase,detail)=>{await mark(id,phase,detail);if(id===f.data.id&&phase==='history-saved'){
    triggered++;
    if(action==='edit')await fs.writeFile(f.target,'external edit');
    else{await fs.unlink(f.target);if(action==='replace')await fs.writeFile(f.target,'external replacement');}
   }});
   const unlink=sub.mock.method(filesystem,'unlink',async()=>assert.fail('must not delete any private recovery bytes'));
   const outcome=await finalizeVerifiedCopy(f.item);
   assert.equal(triggered,1);assert.equal(outcome.complete,false);assert.equal(unlink.mock.calls.length,0);assert.equal(await read(f.data.quarantined),'verified original');
   if(action==='remove')await assert.rejects(fs.access(f.target));else assert.equal(await read(f.target),action==='edit'?'external edit':'external replacement');
   const report=await inspectRecoveryTransaction(f.data.id);assert.equal(report.phase,'cleanup-pending');assert.ok(report.copyCandidates.some(x=>x.key==='quarantined'));
  });
 }
});
test('destination competitor causes no source isolation and survives without overwrite',async t=>{
 const f=await fixture(t),link=filesystem.link,move=quarantine.moveExclusive;let attempts=0,isolations=0;
 if(process.platform==='darwin'){
  const handoff=require('../../src/main/custody-handoff'),bound=handoff.moveBound;let retained;
  t.mock.method(handoff,'moveBound',async plan=>{assert.equal(plan.source,f.source);assert.equal(plan.target,f.target);attempts++;await fs.writeFile(f.target,'rival',{flag:'wx'});return bound(plan);});
  await assert.rejects(execute({...f.item,allowFastMove:true}),e=>{retained=e.retainedTarget;return e.code==='SOURCE_CLEANUP_FAILED'&&!!retained;});
  assert.equal(attempts,1);assert.equal(await read(f.source),'verified original');assert.equal(await read(f.target),'rival');assert.equal(await read(path.join(retained,'original')),'verified original');assert.notEqual((await fs.stat(path.join(retained,'original'))).ino,(await fs.stat(f.source)).ino);return;
 }
 if(process.platform==='linux')t.mock.method(quarantine,'moveExclusive',async(from,to)=>{
  if(from===f.source){isolations++;assert.fail('must not isolate source');}
  if(to===f.target){attempts++;await fs.writeFile(to,'rival',{flag:'wx'});}
  return move(from,to);
 });
 else{
  t.mock.method(filesystem,'link',async(from,to)=>{if(to===f.target){attempts++;await fs.writeFile(to,'rival',{flag:'wx'});}return link(from,to);});
  t.mock.method(quarantine,'moveExclusive',async()=>{isolations++;assert.fail('must not isolate source');});
 }
 await assert.rejects(execute({...f.item,allowFastMove:process.platform!=='linux'}),e=>process.platform==='linux'?e.code==='SOURCE_CLEANUP_FAILED'&&!!e.retainedTarget:e.code==='EEXIST');
 assert.equal(isolations,0);assert.equal(attempts,1);
 assert.equal(await read(f.source),'verified original');assert.equal(await read(f.target),'rival');
 if(process.platform==='linux'){const row=(await f.registry.list()).transactions[0];assert.equal(await read(row.locations.custody.file),'verified original');assert.equal(row.phase,'recovery-required');}
});
test('source path replaced during isolation: original copied, unexpected new source preserved and transaction not completed',async t=>{
 const f=await fixture(t),move=quarantine.moveExclusive;let stash;
 if(process.platform==='darwin'){
  const handoff=require('../../src/main/custody-handoff'),bound=handoff.moveBound,prior=path.join(f.root,'prior-original.txt');let calls=0,retained;
  t.mock.method(handoff,'moveBound',async plan=>{calls++;await fs.rename(f.source,prior);await fs.writeFile(f.source,'rival revision');return bound(plan);});
  await assert.rejects(execute({...f.item,allowFastMove:true}),e=>{retained=e.retainedTarget;return e.code==='SOURCE_CLEANUP_FAILED'&&!!retained;});
  assert.equal(calls,1);assert.equal(await read(f.source),'rival revision');assert.equal(await read(prior),'verified original');await assert.rejects(fs.access(f.target));assert.equal(await read(path.join(retained,'original')),'verified original');return;
 }
 t.mock.method(quarantine,'moveExclusive',async(from,to)=>{if(from===f.source){stash=to;await fs.rename(from,path.join(f.root,'prior-original.txt'));await fs.writeFile(from,'rival revision');}await move(from,to);});
 let retained;await assert.rejects(execute({...f.item,allowFastMove:process.platform!=='linux'}),e=>{retained=e.retainedTarget;return e.code==='SOURCE_CLEANUP_FAILED';});
 assert.equal(await read(f.target),'verified original');assert.equal(await read(f.source),'rival revision');assert.equal(await read(stash),'rival revision');
 assert.equal(await read(path.join(f.root,'prior-original.txt')),'verified original');assert.ok(retained);
 if(process.platform==='linux')assert.equal(await read((await f.registry.list()).transactions[0].locations.custody.file),'verified original');
});
test('private quarantine name conflict preserves competitor and source; no blind retry or deletion',async t=>{
 const f=await fixture(t),move=quarantine.moveExclusive;let stash;
 if(process.platform==='darwin'){
  const mkdir=filesystem.mkdir;let calls=0;
  t.mock.method(filesystem,'mkdir',async(dir,...args)=>{const result=await mkdir(dir,...args);if(path.basename(dir).startsWith('.shinian-verified-move-native-')){calls++;stash=path.join(dir,'original');await fs.writeFile(stash,'private rival',{flag:'wx'});}return result;});
  await assert.rejects(execute({...f.item,allowFastMove:true}),{code:'SOURCE_CLEANUP_FAILED'});assert.equal(calls,1);assert.equal(await read(stash),'private rival');assert.equal(await read(f.source),'verified original');await assert.rejects(fs.access(f.target));return;
 }
 t.mock.method(quarantine,'moveExclusive',async(from,to)=>{if(from===f.source){stash=to;await fs.writeFile(to,'private rival',{flag:'wx'});}await move(from,to);});
 await assert.rejects(execute({...f.item,allowFastMove:process.platform!=='linux'}),{code:'SOURCE_CLEANUP_FAILED'});
 assert.equal(await read(stash),'private rival');assert.equal(await read(f.source),'verified original');assert.equal(await read(f.target),'verified original');
});
test('existing hard link in quarantine is not evidence the source was moved',async t=>{
 const f=await fixture(t),move=quarantine.moveExclusive;let stash;
 if(process.platform==='darwin'){
  const mkdir=filesystem.mkdir;let calls=0;
  t.mock.method(filesystem,'mkdir',async(dir,...args)=>{const result=await mkdir(dir,...args);if(path.basename(dir).startsWith('.shinian-verified-move-native-')){calls++;stash=path.join(dir,'original');await fs.link(f.source,stash);}return result;});
  await assert.rejects(execute({...f.item,allowFastMove:true}),{code:'SOURCE_CLEANUP_FAILED'});assert.equal(calls,1);assert.equal(await read(stash),'verified original');assert.equal(await read(f.source),'verified original');assert.equal((await fs.stat(stash)).ino,(await fs.stat(f.source)).ino);await assert.rejects(fs.access(f.target));return;
 }
 t.mock.method(quarantine,'moveExclusive',async(from,to)=>{if(from===f.source){stash=to;await fs.link(from,to);}await move(from,to);});
 await assert.rejects(execute({...f.item,allowFastMove:process.platform!=='linux'}),{code:'SOURCE_CLEANUP_FAILED'});
 assert.equal(await read(f.source),'verified original');assert.equal(await read(f.target),'verified original');assert.equal(await read(stash),'verified original');
});
test('history persisted but destination edited: source isolation and original exact bytes remain recoverable',async t=>{
 const f=await legacyIndependent(t),result=f.item,info=f.data;await fs.writeFile(f.target,'external edit');
 await finalizeVerifiedCopy(result);assert.equal(await read(f.target),'external edit');assert.equal(await read(info.quarantined),'verified original');
 const tx=await inspectRecoveryTransaction(info.id);assert.equal(tx.phase,'cleanup-pending');assert.ok(tx.copyCandidates.some(x=>x.key==='quarantined'));
 const out=path.join(f.root,'safe-export');await fs.mkdir(out);const plan=await prepareRecoveryCopy(info.id,'quarantined',out);const saved=await confirmRecoveryCopy(plan.token);assert.equal(await read(saved.file),'verified original');
});
test('new source name arrives after isolated original: preserve new file and retained old private original',async t=>{
 const f=await fixture(t),move=quarantine.moveExclusive;
 let injected=0;if(process.platform==='darwin'){const handoff=require('../../src/main/custody-handoff'),bound=handoff.moveBound;t.mock.method(handoff,'moveBound',async plan=>{await bound(plan);if(plan.source===f.source){injected++;await fs.writeFile(f.source,'new arrival',{flag:'wx'});}});}
 else t.mock.method(quarantine,'moveExclusive',async(from,to)=>{await move(from,to);if(from===f.source){injected++;await fs.writeFile(from,'new arrival',{flag:'wx'});}});
 const result=await execute({...f.item,allowFastMove:process.platform!=='linux'});assert.equal(injected,1);assert.match(result.cleanupWarning,/新文件/);assert.equal(await read(f.source),'new arrival');
 const final=await finalizeVerifiedCopy(result);assert.equal(final.complete,false);assert.equal(await read(f.source),'new arrival');assert.equal(await read(f.target),'verified original');
 assert.equal(await read(result.copyRecovery.quarantined),'verified original');
 if(process.platform==='linux'){assert.equal(final.custodyRetained,true);assert.equal(await read(result.copyRecovery.custody),'verified original');}
 if(process.platform==='darwin'){assert.equal(final.custodyRetained,true);assert.notEqual((await fs.stat(result.copyRecovery.quarantined)).ino,(await fs.stat(f.target)).ino);}
});
test('real POSIX cross-volume fallback move restores source-path movement with independent custody retained',{skip:!['linux','darwin'].includes(process.platform)||!process.env.HAZEL_CROSS_VOLUME_TEST_ROOT},async t=>{
 const f=await fixture(t,true),result=await execute(f.item),d=result.copyRecovery;await assert.rejects(fs.access(f.source));assert.equal(await read(f.target),'verified original');
 assert.notEqual(d.custodyProof.devExact,d.targetProof.devExact);
 const history=await fs.open(path.join(f.root,'history.json'),'wx');try{await history.writeFile(JSON.stringify([result]));await history.sync();}finally{await history.close();}
 const state=await finalizeVerifiedCopy(result);assert.equal(state.custodyRetained,true);assert.equal(state.complete,false);assert.equal(await read(d.custody),'verified original');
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
test('real Linux cross-volume pipeline failed durable history save retains target, isolated original and independent custody',{skip:process.platform!=='linux'||!process.env.HAZEL_CROSS_VOLUME_TEST_ROOT},async t=>{
 const f=await fixture(t,true),{processPathsNow}=require('../../src/main/pipeline'),{DateNormalizer}=require('../../src/main/dates-service'),{DuplicateIndex}=require('../../src/main/duplicate-index-service');
 const dates=new DateNormalizer(),index=new DuplicateIndex(path.join(f.root,'index.sqlite'));f.cleanup(async()=>{try{await dates.close();}finally{await index.close();}});
 const config={destination:path.dirname(f.target),rules:[],watches:[],history:[],datePolicy:{enabled:false}};let row;
 await assert.rejects(processPathsNow({paths:[f.source],rules:false,configStore:{config,save:async()=>{
  row=config.history[0];assert.ok(row.copyRecovery?.custodyMove);assert.equal(await read(row.target),'verified original');assert.equal(await read(row.copyRecovery.quarantined),'verified original');assert.equal(await read(row.copyRecovery.custody),'verified original');throw Error('synthetic disk full history write');
 }},dateNormalizer:dates,duplicateIndex:index,reportProgress:()=>{},currentTask:{id:'cross-move',label:'整理'},broadcast:()=>{},trash:async()=>assert.fail('must not trash'),cloudCheck:async()=>new Set()}),/synthetic disk full/);
 await assert.rejects(fs.access(f.source));assert.equal(await read(row.copyRecovery.custody),'verified original');assert.equal((await inspectRecoveryTransaction(row.copyRecovery.id)).phase,'source-cleanup-finished');
});
test('same-volume fast move keeps its original inode and durable recovery until history is saved',async t=>{
 const f=await fixture(t),original=await fs.stat(f.source,{bigint:true}),unlink=filesystem.unlink;
 t.mock.method(filesystem,'unlink',async(file,...args)=>{assert.notEqual(file,f.source);assert.notEqual(file,f.target);return unlink(file,...args);});
 const result=await execute({...f.item,allowFastMove:true}),info=result.copyRecovery;
 assert.equal(result.fastMove,true);assert.ok(info.id);assert.equal((await fs.stat(f.target,{bigint:true})).ino,original.ino);
 if(['linux','darwin'].includes(process.platform)){assert.ok(info.nativeMove&&info.custodyVersion===2);assert.notEqual(info.quarantinedProof.inoExact,String(original.ino));assert.equal(info.targetProof.inoExact,String(original.ino));}
 else{assert.equal(info.quarantinedProof.inoExact,String(original.ino));assert.equal(info.stagedProof.inoExact,String(original.ino));assert.equal(info.stagedProof.devExact,String(original.dev));}
 assert.equal(info.quarantinedProof.devExact,String(original.dev));
 assert.equal(await read(info.quarantined),'verified original');await assert.rejects(fs.access(f.source));
 assert.equal((await inspectRecoveryTransaction(info.id)).phase,'source-cleanup-finished');
 const history=await fs.open(path.join(f.root,'fast-history.json'),'wx');try{await history.writeFile(JSON.stringify(result));await history.sync();}finally{await history.close();}
 const final=await finalizeVerifiedCopy(result);assert.equal(final.complete,false);assert.equal(await read(f.target),'verified original');assert.equal(await read(info.quarantined),'verified original');
 if(['linux','darwin'].includes(process.platform)){assert.equal(final.custodyRetained,true);assert.equal((await fs.stat(f.target)).nlink,1);assert.equal((await inspectRecoveryTransaction(info.id)).phase,'custody-retained');}
 else{assert.equal((await fs.stat(f.target)).nlink,3);assert.equal((await inspectRecoveryTransaction(info.id)).phase,'cleanup-pending');}
});
test('same-volume recovery stage must retain original bytes when public source is replaced before final publication',async t=>{
 const f=await fixture(t),fingerprint=filesystem.fingerprint;let staged;
 t.mock.method(filesystem,'fingerprint',async(file,...args)=>{
  if((['linux','darwin'].includes(process.platform)?path.basename(file)==='original'&&file.includes('.shinian-verified-move-native-'):path.basename(file)==='incoming')&&!staged){staged=file;await fs.unlink(f.source);await fs.writeFile(f.source,'replacement');}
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

test('fast shared-inode last private stage retirement cannot lose original when public link removed at unlink',{skip:process.platform!=='linux'},async t=>{
 const f=await fixture(t),item=await execute({...f.item,allowFastMove:true}),d=item.copyRecovery,staged=path.join(d.root,'incoming');
 const h=await fs.open(path.join(f.root,'durable-history.json'),'wx');try{await h.writeFile(JSON.stringify(item));await h.sync();}finally{await h.close();}
 const unlink=filesystem.unlink;let hit=false;t.mock.method(filesystem,'unlink',async(file,...args)=>{if(file===staged){hit=true;await fs.unlink(f.target);}return unlink(file,...args);});
 const result=await finalizeVerifiedCopy(item);console.log('fast retirement evidence',JSON.stringify({complete:result.complete,hit,targetPresent:await fs.access(f.target).then(()=>true,()=>false),stagePresent:await fs.access(staged).then(()=>true,()=>false),quarantinePresent:await fs.access(d.quarantined).then(()=>true,()=>false)}));
 assert.equal(result.complete,false);assert.equal(hit,false);assert.equal(await read(d.quarantined),'verified original');
});

test('registered ordinary fast move reuses native independent custody and retains original public inode', {skip:process.platform!=='linux'},async t=>{
 const f=await fixture(t),before=await fs.stat(f.source,{bigint:true}),link=t.mock.method(filesystem,'link',async()=>assert.fail('ordinary independent custody must not hardlink'));
 const item=await execute({...f.item,allowFastMove:true}),d=item.copyRecovery;
 assert.ok(item.fastMove&&d.nativeMove&&d.custodyVersion===2);const target=await fs.stat(f.target,{bigint:true}),backup=await fs.stat(d.quarantined,{bigint:true});
 assert.equal(before.ino,target.ino);assert.equal(before.dev,target.dev);assert.notEqual(backup.ino,target.ino);assert.equal(target.nlink,1n);assert.equal(await read(d.quarantined),'verified original');assert.equal(link.mock.calls.length,0);
 await fs.unlink(f.target);assert.equal((await finalizeVerifiedCopy(item)).complete,false);assert.equal(await read(d.quarantined),'verified original');
 const report=await inspectRecoveryTransaction(d.id);assert.ok(report.copyCandidates.some(c=>c.key==='quarantined'));
});
test('legacy ordinary fast hardlink transaction does not unlink any last private alias',{skip:process.platform!=='linux'},async t=>{
 const f=await fixture(t),id=require('node:crypto').randomUUID(),root=path.join(path.dirname(f.target),'.shinian-verified-move-'+id),sourceRoot=path.join(path.dirname(f.source),'.shinian-verified-move-source-'+id),staged=path.join(root,'incoming'),journal=path.join(root,'RECOVERY.json'),quarantined=path.join(sourceRoot,'original');
 const {proofOf}=require('../../src/main/recovery-format'),proof=async file=>proofOf(await filesystem.lstat(file));
 await fs.mkdir(root,{recursive:true});await fs.mkdir(sourceRoot);const sourceProof=await proof(f.source);
 await f.registry.register({id,operation:'verified-move',root,journal,source:f.source,target:f.target,staged,sourceRoot,quarantined,sourceProof});
 await fs.writeFile(journal,JSON.stringify({version:2,transactionId:id,operation:'verified-move',root,source:f.source,target:f.target,staged,sourceRoot,quarantined}));
 await fs.link(f.source,staged);await fs.link(staged,f.target);await quarantine.moveExclusive(f.source,quarantined);
 const undoFingerprint=await filesystem.fingerprint(quarantined);for(const phase of ['stage-verified','target-installed','source-cleanup-started','source-cleanup-finished'])await f.registry.mark(id,phase,{fingerprint:undoFingerprint});
 const data={id,root,rootProof:await proof(root),stagedProof:await proof(staged),journalProof:await proof(journal),sourceRoot,quarantined,sourceRootProof:await proof(sourceRoot),quarantinedProof:await proof(quarantined)},item={...f.item,fastMove:true,undoFingerprint,copyRecovery:data};
 const h=await fs.open(path.join(f.root,'history.json'),'wx');try{await h.writeFile(JSON.stringify(item));await h.sync();}finally{await h.close();}
 const unlink=t.mock.method(filesystem,'unlink',async()=>assert.fail('legacy cleanup must not unlink private alias'));
 const result=await finalizeVerifiedCopy(item);assert.equal(result.complete,false);assert.match(result.reason,/最后原件/);await fs.unlink(f.target);assert.equal(await read(staged),'verified original');assert.equal(await read(quarantined),'verified original');assert.equal(unlink.mock.calls.length,0);
 assert.equal((await inspectRecoveryTransaction(id)).phase,'cleanup-pending');
});

test('shared ordinary backup detects concurrent source replacement before native publication',{skip:process.platform!=='linux'},async t=>{
 const f=await fixture(t),fp=filesystem.fingerprint;let backup;
 t.mock.method(filesystem,'fingerprint',async(file,...args)=>{if(path.basename(file)==='original'&&file.includes('.shinian-verified-move-native-')&&!backup){backup=file;await fs.rename(f.source,path.join(f.root,'outside-original'));await fs.writeFile(f.source,'replacement');}return fp(file,...args);});
 await assert.rejects(execute({...f.item,allowFastMove:true}),{code:'SOURCE_CLEANUP_FAILED'});assert.equal(await read(f.source),'replacement');assert.equal(await read(backup),'verified original');await assert.rejects(fs.access(f.target));
});
test('shared ordinary primitive does not overwrite a competing public destination at native kernel entry',{skip:process.platform!=='linux'},async t=>{
 const f=await fixture(t),module=require('../../src/main/custody-handoff'),move=module.moveBound;let hit=false;
 t.mock.method(module,'moveBound',async plan=>{hit=true;await fs.writeFile(plan.target,'competitor',{flag:'wx'});return move(plan);});
 await assert.rejects(execute({...f.item,allowFastMove:true}),{code:'SOURCE_CLEANUP_FAILED'});assert.ok(hit);assert.equal(await read(f.source),'verified original');assert.equal(await read(f.target),'competitor');
 const records=await f.registry.list();assert.ok(records.transactions[0].copyCandidates.some(c=>c.key==='quarantined'));
});

test('shared native source replacement immediately before kernel move preserves replacement, previous inode and independent custody',{skip:process.platform!=='linux'},async t=>{
 const f=await fixture(t),module=require('../../src/main/custody-handoff'),move=module.moveBound;
 t.mock.method(module,'moveBound',async plan=>{await fs.rename(plan.source,path.join(f.root,'previous-source'));await fs.writeFile(plan.source,'replacement',{flag:'wx'});return move(plan);});
 await assert.rejects(execute(f.item),{code:'SOURCE_CLEANUP_FAILED'});assert.equal(await read(f.source),'replacement');assert.equal(await read(path.join(f.root,'previous-source')),'verified original');await assert.rejects(fs.access(f.target));
 const row=(await f.registry.list()).transactions[0];assert.equal(await read(row.locations.quarantined.file),'verified original');
});
test('shared native protected private root collision refuses original movement without deleting competitor',{skip:process.platform!=='linux'},async t=>{
 const f=await fixture(t),register=f.registry.register.bind(f.registry);let competitor;
 t.mock.method(f.registry,'register',async data=>{const id=await register(data);await fs.mkdir(data.root);competitor=path.join(data.root,'original');await fs.writeFile(competitor,'private competitor',{flag:'wx'});return id;});
 await assert.rejects(execute(f.item),{code:'SOURCE_CLEANUP_FAILED'});assert.equal(await read(f.source),'verified original');assert.equal(await read(competitor),'private competitor');await assert.rejects(fs.access(f.target));
});
test('shared native competing same-inode public alias is not evidence of movement',{skip:process.platform!=='linux'},async t=>{
 const f=await fixture(t),module=require('../../src/main/custody-handoff'),move=module.moveBound;
 t.mock.method(module,'moveBound',async plan=>{await fs.link(plan.source,plan.target);return move(plan);});
 await assert.rejects(execute(f.item),{code:'SOURCE_CLEANUP_FAILED'});assert.equal(await read(f.source),'verified original');assert.equal(await read(f.target),'verified original');const row=(await f.registry.list()).transactions[0];assert.equal(await read(row.locations.quarantined.file),'verified original');
});
test('shared native new source arrival after kernel move remains intact alongside original target and custody',{skip:process.platform!=='linux'},async t=>{
 const f=await fixture(t),module=require('../../src/main/custody-handoff'),move=module.moveBound;
 t.mock.method(module,'moveBound',async plan=>{await move(plan);await fs.writeFile(plan.source,'new arrival',{flag:'wx'});});
 const result=await execute(f.item);assert.match(result.cleanupWarning,/新文件/);assert.equal(await read(f.source),'new arrival');
 assert.equal((await finalizeVerifiedCopy(result)).custodyRetained,true);assert.equal(await read(f.source),'new arrival');assert.equal(await read(f.target),'verified original');assert.equal(await read(result.copyRecovery.quarantined),'verified original');
});

test('actual macOS cross-volume native publication refuses competing destination and retains both independent original and public source',{skip:process.platform!=='darwin'||!process.env.HAZEL_CROSS_VOLUME_TEST_ROOT},async t=>{
 const f=await fixture(t,true),handoff=require('../../src/main/custody-handoff'),bound=handoff.moveBound;let calls=0,retained;
 t.mock.method(handoff,'moveBound',async plan=>{calls++;assert.equal(plan.target,f.target);await fs.writeFile(f.target,'competing content',{flag:'wx'});return bound(plan);});
 await assert.rejects(execute(f.item),e=>{retained=e.retainedTarget;return e.code==='SOURCE_CLEANUP_FAILED'&&!!retained;});
 assert.equal(calls,1);assert.equal(await read(f.source),'verified original');assert.equal(await read(f.target),'competing content');
 const tx=(await f.registry.list()).transactions[0];assert.equal(await read(tx.locations.custody.file),'verified original');assert.equal(tx.phase,'recovery-required');assert.notDeepEqual([(await fs.stat(tx.locations.custody.file)).dev,(await fs.stat(tx.locations.custody.file)).ino],[(await fs.stat(f.source)).dev,(await fs.stat(f.source)).ino]);
});
