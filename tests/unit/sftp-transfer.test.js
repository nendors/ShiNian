'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),{Server,utils}=require('ssh2');
const {uploadSftp,baseUrl,targetUrls,fingerprintValue}=require('../../src/main/sftp-transfer');
const {STATUS_CODE:S,OPEN_MODE:M}=utils.sftp;
const key=crypto.generateKeyPairSync('rsa',{modulusLength:2048,privateKeyEncoding:{type:'pkcs1',format:'pem'},publicKeyEncoding:{type:'pkcs1',format:'pem'}}).privateKey;
const pin='SHA256:'+crypto.createHash('sha256').update(utils.parseKey(key).getPublicSSH()).digest('base64').replace(/=+$/,'');
async function fixture(t,{race=false,corrupt=false,competingTemp=false}={}){
 const root=await fs.realpath(await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'shinian-sftp-'))),remote=path.join(root,'remote');await fs.mkdir(remote);const file=path.join(root,'示例.txt'),bytes=Buffer.alloc(100321,93);await fs.writeFile(file,bytes);
 const cleanup=[],clients=new Set(),handles=new Set(),state={connections:0,auth:0,opens:0,renames:0,exclusive:false,corrupt,race};
 const server=new Server({hostKeys:[key]},client=>{
  state.connections++;clients.add(client);client.on('error',()=>{});client.on('close',()=>clients.delete(client));client.on('authentication',ctx=>{state.auth++;if(ctx.method==='password'&&ctx.username==='test'&&ctx.password==='synthetic-key')ctx.accept();else ctx.reject();});
  client.on('ready',()=>client.on('session',accept=>accept().on('sftp',accept=>{
   const s=accept(),map=new Map();let seq=0;
   const full=name=>{const parsed=path.posix.parse(name);if(parsed.dir!=='/archive'||!parsed.base||parsed.base==='.'||parsed.base==='..'||/[\\/\x00-\x1f]/.test(parsed.base))throw Error('wrong remote path');return path.join(remote,parsed.base);};
   const get=h=>{const f=map.get(h.toString('hex'));if(!f)throw Error('invalid handle');return f;};
   const attrs=st=>({size:st.size,mode:st.mode,mtime:Math.floor(st.mtimeMs/1000),atime:Math.floor(st.atimeMs/1000)});
   const guard=fn=>(id,...args)=>Promise.resolve().then(()=>fn(id,...args)).catch(e=>{try{s.status(id,e.code==='ENOENT'?S.NO_SUCH_FILE:S.FAILURE);}catch{}});
   s.on('LSTAT',guard(async(id,name)=>s.attrs(id,attrs(await fs.lstat(full(name))))));
   s.on('FSTAT',guard(async(id,h)=>s.attrs(id,attrs(await get(h).stat()))));
   s.on('OPEN',guard(async(id,name,flags)=>{const write=Boolean(flags&M.WRITE);if(write){state.opens++;state.exclusive=Boolean(flags&M.EXCL);if(competingTemp)await fs.writeFile(full(name),'competitor',{flag:'wx'});}
    const fh=await fs.open(full(name),write?(state.exclusive?'wx':'w'):'r');handles.add(fh);const buf=Buffer.alloc(4);buf.writeUInt32BE(++seq);map.set(buf.toString('hex'),fh);s.handle(id,buf);}));
   s.on('WRITE',guard(async(id,h,offset,data)=>{const {bytesWritten}=await get(h).write(data,0,data.length,offset);if(bytesWritten!==data.length)throw Error('short write');s.status(id,S.OK);}));
   s.on('READ',guard(async(id,h,offset,len)=>{const b=Buffer.alloc(len),{bytesRead}=await get(h).read(b,0,len,offset);if(!bytesRead)return s.status(id,S.EOF);if(state.corrupt)b[0]^=1;s.data(id,b.subarray(0,bytesRead));}));
   s.on('CLOSE',guard(async(id,h)=>{const fh=get(h);map.delete(h.toString('hex'));handles.delete(fh);await fh.close();s.status(id,S.OK);}));
   s.on('RENAME',guard(async(id,from,to)=>{state.renames++;if(state.race)await fs.writeFile(full(to),'competing final',{flag:'wx'});await fs.link(full(from),full(to));await fs.unlink(full(from));s.status(id,S.OK);}));
  })));
 });
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 t.after(async()=>{for(const fn of cleanup)await fn();for(const c of clients)c.end();await new Promise(resolve=>server.close(resolve));for(const h of handles)await h.close().catch(()=>{});await fs.rm(root,{recursive:true,force:true});});
 return{root,file,bytes,remote,state,cleanup,profile:{url:'sftp://127.0.0.1:'+server.address().port+'/archive/',username:'test',password:'synthetic-key',hostFingerprint:pin}};
}
test('actual pinned SSH and SFTP v3 exclusive upload, remote full bytes and source preserved',async t=>{
 const f=await fixture(t);let intent;const result=await uploadSftp(f.file,f.profile,{prepare:async x=>{intent=x;assert.equal(f.state.opens,0);}});
 assert.equal(result.remoteVerified,true);assert.equal(result.sha256,crypto.createHash('sha256').update(f.bytes).digest('hex'));assert.equal(intent.destination,result.destination);assert.match(intent.hostBinding,/^[0-9a-f]{64}$/);assert.doesNotMatch(JSON.stringify(intent),/SHA256:|synthetic-key/);assert.equal(f.state.exclusive,true);assert.equal(f.state.renames,1);
 assert.deepEqual(await fs.readFile(path.join(f.remote,'示例.txt')),f.bytes);assert.deepEqual(await fs.readFile(f.file),f.bytes);assert.deepEqual(await fs.readdir(f.remote),['示例.txt']);
 await assert.rejects(uploadSftp(f.file,f.profile),/已存在/);assert.equal(f.state.opens,1);
});
test('actual SSH wrong host pin fails before credentials and remote file effects',async t=>{
 const f=await fixture(t);let prepared=false;await assert.rejects(uploadSftp(f.file,{...f.profile,hostFingerprint:'SHA256:'+Buffer.alloc(32).toString('base64').replace(/=+$/,'')},{prepare:()=>{prepared=true;}}),/指纹/);
 assert.equal(f.state.auth,0);assert.equal(prepared,false);assert.deepEqual(await fs.readdir(f.remote),[]);
});
test('actual SFTP final race, temporary path conflict and corrupt read preserve competing and local bytes',async t=>{
 for(const opts of [{race:true},{corrupt:true},{competingTemp:true}]){
  const f=await fixture(t,opts);let intent;await assert.rejects(uploadSftp(f.file,f.profile,{prepare:async x=>intent=x}),/失败/);assert.ok(intent);assert.deepEqual(await fs.readFile(f.file),f.bytes);
  const temp=decodeURIComponent(new URL(intent.temporary).pathname.split('/').at(-1));const output=await fs.readFile(path.join(f.remote,temp));assert.deepEqual(output,opts.competingTemp?Buffer.from('competitor'):f.bytes);
  if(opts.race)assert.equal(await fs.readFile(path.join(f.remote,'示例.txt'),'utf8'),'competing final');
  else await assert.rejects(fs.access(path.join(f.remote,'示例.txt')));
 }
});
test('SFTP validation refuses missing host pin, plaintext and credential-bearing source addresses',()=>{
 assert.throws(()=>fingerprintValue(''),/指纹/);assert.throws(()=>baseUrl('ftp://host/'),/SFTP/);assert.throws(()=>baseUrl('sftp://user:password@host/'),/凭据/);assert.throws(()=>baseUrl('sftp://host/path%2fother/'),/无效/);assert.throws(()=>targetUrls('sftp://host/','bad/name'),/无效/);
});

test('actual SFTP workflow preview is offline, durable journal precedes first upload and no replay',async t=>{
 const f=await fixture(t),sourceDir=path.join(f.root,'source'),archive=path.join(f.root,'archive'),profileId='b3610e9d-5c56-4c22-bab9-dba4481201bf';await fs.mkdir(sourceDir);const source=path.join(sourceDir,path.basename(f.file));await fs.copyFile(f.file,source);
 const {processPathsNow}=require('../../src/main/pipeline'),{DateNormalizer}=require('../../src/main/dates-service'),{DuplicateIndex}=require('../../src/main/duplicate-index-service'),{configureRecoveryRegistry}=require('../../src/main/recovery-registry'),{configureWorkflowJournal,getWorkflowJournal,closeWorkflowJournal}=require('../../src/main/workflow-journal');
 const dates=new DateNormalizer(),idx=new DuplicateIndex(path.join(f.root,'index.sqlite'));configureRecoveryRegistry(path.join(f.root,'recovery'));configureWorkflowJournal(path.join(f.root,'workflow.sqlite'));
 f.cleanup.push(async()=>{closeWorkflowJournal();await dates.close();await idx.close();});
 const rule={id:'sftp-workflow',name:'SFTP',enabled:true,kind:'file',sources:[sourceDir],destination:archive,grouping:'year',action:'copy',workflowVersion:1,workflow:[{id:'remote',type:'sftp',profileId,confirmExternal:true}]},cfg={rules:[rule],history:[],watches:[sourceDir],datePolicy:{enabled:false}};
 const run=preview=>processPathsNow({paths:[source],rules:true,preview,configStore:{config:cfg,save:async()=>{}},dateNormalizer:dates,duplicateIndex:idx,reportProgress:()=>{},currentTask:{id:'sftp',label:'SFTP'},broadcast:()=>{},trash:async()=>assert.fail('unexpected recycle'),cloudCheck:async()=>new Set(),webdavWorkflow:async(type,id,file,prepare,progress,protocol)=>{assert.equal(protocol,'sftp');assert.equal(id,profileId);if(type==='preview')return{destination:targetUrls(f.profile.url,path.basename(file)).final.href};return uploadSftp(file,f.profile,{prepare:async value=>{await prepare(value);assert.ok(getWorkflowJournal().list().rows[0].evidence.at(-1).remoteIntent);assert.equal(f.state.opens,0);},progress});}});
 const [planned]=await run(true);assert.ok(planned.workflowPlan.preview[0].remoteDestination.startsWith('sftp:'));assert.equal(f.state.auth,0);await assert.rejects(fs.access(archive));
 const [done]=await run(false);assert.equal(done.workflowStatus,'completed',JSON.stringify(done.workflowSteps));assert.equal(done.workflowSteps.at(-1).remoteEvidence.remoteVerified,true);assert.deepEqual(await fs.readFile(source),f.bytes);assert.deepEqual(await fs.readFile(done.target),f.bytes);
 const [again]=await run(false);assert.equal(again.workflowStatus,'already-done');assert.equal(f.state.opens,1);
});
test('SFTP credentials and host pin are in the encrypted local vault, profile listing does not expose either',async t=>{
 const f=await fixture(t),file=path.join(f.root,'vault.sqlite'),{WebDavProfiles}=require('../../src/main/webdav-profiles'),key=crypto.randomBytes(32);
 const storage={isEncryptionAvailable:()=>true,encryptString:text=>{const iv=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key,iv);return Buffer.concat([iv,cipher.update(text),cipher.final(),cipher.getAuthTag()]);},decryptString:bytes=>{const d=crypto.createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));d.setAuthTag(bytes.subarray(-16));return Buffer.concat([d.update(bytes.subarray(12,-16)),d.final()]).toString();}};
 let vault=new WebDavProfiles(file,storage,'win32');await assert.rejects(vault.add({name:'missing pin',...f.profile,hostFingerprint:''}),/指纹/);let row=(await vault.add({name:'SFTP fixture',...f.profile})).profiles[0];assert.ok(row.url.startsWith('sftp:'));assert.doesNotMatch(JSON.stringify(row),/synthetic-key|SHA256:/);vault.close();
 vault=new WebDavProfiles(file,storage,'win32');assert.equal((await vault.credentials(row.id)).hostFingerprint,pin);assert.equal((await vault.credentials(row.id)).password,'synthetic-key');vault.close();assert.equal((await fs.readFile(file)).includes(Buffer.from('synthetic-key')),false);assert.equal(f.state.auth,0);
});

test('actual SFTP recovery independently verifies recorded final and reports partial temporary without remote writes',async t=>{
 const f=await fixture(t),{inspectSftpIntent}=require('../../src/main/sftp-transfer');let intent;await uploadSftp(f.file,f.profile,{prepare:async x=>intent=x});
 const temp=decodeURIComponent(new URL(intent.temporary).pathname.split('/').at(-1)),final=path.join(f.remote,path.basename(f.file)),partial=path.join(f.remote,temp);
 await fs.writeFile(partial,f.bytes.subarray(0,100));let r=await inspectSftpIntent(f.file,f.profile,intent);
 assert.deepEqual(r.final,{status:'verified',bytes:f.bytes.length});assert.deepEqual(r.temporary,{status:'partial',bytes:100});assert.equal(r.readOnly,true);
 assert.equal(f.state.opens,1);assert.equal(f.state.renames,1);assert.deepEqual(await fs.readFile(final),f.bytes);assert.deepEqual(await fs.readFile(partial),f.bytes.subarray(0,100));
 await fs.writeFile(final,Buffer.alloc(f.bytes.length,1));await fs.writeFile(partial,f.bytes);
 r=await inspectSftpIntent(f.file,f.profile,intent);assert.equal(r.final.status,'same-size-unverified');assert.equal(r.temporary.status,'verified');assert.deepEqual(await fs.readFile(final),Buffer.alloc(f.bytes.length,1));assert.equal(f.state.renames,1);
 await fs.unlink(final);await fs.unlink(partial);r=await inspectSftpIntent(f.file,f.profile,intent);assert.equal(r.final.status,'absent');assert.equal(r.temporary.status,'absent');
});
test('SFTP recovery uses only historical authorized profile, rejects tampered URL before credentials or connections',async t=>{
 const f=await fixture(t),{inspectRecovery}=require('../../src/main/sftp-recovery');let intent;await uploadSftp(f.file,f.profile,{prepare:async x=>intent=x});
 let credentials=0;const profiles={info:id=>{assert.equal(id,'fixture-profile');return {url:f.profile.url};},credentials:async id=>{assert.equal(id,'fixture-profile');credentials++;return f.profile;}},run={phase:'failed',plan:{steps:[{type:'sftp',profileId:'fixture-profile',confirmExternal:true}]},evidence:[{index:1,type:'sftp',input:f.file,remoteIntent:intent}]};
 const r=await inspectRecovery(run,1,profiles);assert.equal(r.final.status,'verified');assert.equal(credentials,1);
 const before=f.state.auth;
 for(const variant of [{...run,evidence:[{...run.evidence[0],remoteIntent:{...intent,destination:'sftp://different.invalid/archive/x'}}]},{...run,plan:{steps:[{...run.plan.steps[0],confirmExternal:false}]}},{...run,phase:'done'}])await assert.rejects(inspectRecovery(variant,1,profiles));
 assert.equal(f.state.auth,before);assert.equal(credentials,1);assert.equal(f.state.opens,1);
});
test('interrupted SFTP workflow durable intent can be independently read-checked without replaying the upload',async t=>{
 const f=await fixture(t,{race:true}),sourceDir=path.join(f.root,'source'),archive=path.join(f.root,'archive'),profileId='b3610e9d-5c56-4c22-bab9-dba4481201bf';await fs.mkdir(sourceDir);const source=path.join(sourceDir,path.basename(f.file));await fs.copyFile(f.file,source);
 const {processPathsNow}=require('../../src/main/pipeline'),{DateNormalizer}=require('../../src/main/dates-service'),{DuplicateIndex}=require('../../src/main/duplicate-index-service'),{configureRecoveryRegistry}=require('../../src/main/recovery-registry'),{configureWorkflowJournal,getWorkflowJournal,closeWorkflowJournal}=require('../../src/main/workflow-journal');
 const dates=new DateNormalizer(),idx=new DuplicateIndex(path.join(f.root,'index.sqlite'));configureRecoveryRegistry(path.join(f.root,'recovery'));configureWorkflowJournal(path.join(f.root,'workflow.sqlite'));
 f.cleanup.push(async()=>{closeWorkflowJournal();await dates.close();await idx.close();});
 const rule={id:'sftp-recovery-workflow',name:'SFTP recovery',enabled:true,kind:'file',sources:[sourceDir],destination:archive,grouping:'year',action:'copy',workflowVersion:1,workflow:[{id:'remote',type:'sftp',profileId,confirmExternal:true}]},cfg={rules:[rule],history:[],watches:[sourceDir],datePolicy:{enabled:false}};
 const [done]=await processPathsNow({paths:[source],rules:true,preview:false,configStore:{config:cfg,save:async()=>{}},dateNormalizer:dates,duplicateIndex:idx,reportProgress:()=>{},currentTask:{id:'sftp',label:'SFTP'},broadcast:()=>{},trash:async()=>assert.fail('unexpected recycle'),cloudCheck:async()=>new Set(),webdavWorkflow:async(type,id,file,prepare,progress)=>type==='preview'?{destination:targetUrls(f.profile.url,path.basename(file)).final.href}:uploadSftp(file,f.profile,{prepare,progress})});
 assert.equal(done.workflowStatus,'partial');const journal=getWorkflowJournal(),run=journal.get(done.workflowRunId),before=JSON.stringify(run);assert.equal(run.phase,'failed');assert.ok(run.evidence[1].remoteIntent);
 const result=await require('../../src/main/sftp-recovery').inspectRecovery(run,1,{info:id=>({url:f.profile.url}),credentials:async id=>{assert.equal(id,profileId);return f.profile;}});
 assert.equal(result.temporary.status,'verified');assert.equal(result.final.status,'partial');assert.equal(JSON.stringify(journal.get(run.id)),before);assert.equal(f.state.opens,1);assert.equal(f.state.renames,1);assert.deepEqual(await fs.readFile(source),f.bytes);
});

test('SFTP historical host binding fails closed on same URL with changed pin or legacy unbound intent, before any SSH connection',async t=>{
 const f=await fixture(t),{inspectRecovery}=require('../../src/main/sftp-recovery'),{inspectSftpIntent}=require('../../src/main/sftp-transfer');let intent;await uploadSftp(f.file,f.profile,{prepare:async x=>intent=x});
 const before={...f.state},badPin='SHA256:'+Buffer.alloc(32).toString('base64').replace(/=+$/,'');
 const run={phase:'failed',plan:{steps:[{type:'sftp',profileId:'fixture-profile',confirmExternal:true}]},evidence:[{index:1,type:'sftp',input:f.file,remoteIntent:intent}]};
 let creds=0;const profile={info:()=>({url:f.profile.url}),credentials:async()=>{creds++;return {...f.profile,hostFingerprint:badPin};}};
 await assert.rejects(inspectRecovery(run,1,profile),/历史登记不一致/);assert.equal(creds,1);
 const legacy={...intent};delete legacy.hostBinding;
 await assert.rejects(inspectRecovery({...run,evidence:[{...run.evidence[0],remoteIntent:legacy}]},1,profile),/缺少原主机身份/);assert.equal(creds,1);
 await assert.rejects(inspectSftpIntent(f.file,f.profile,{...intent,hostBinding:'0'.repeat(64)}),/历史登记不一致/);
 assert.deepEqual(f.state,before);assert.deepEqual(await fs.readFile(f.file),f.bytes);assert.deepEqual(await fs.readFile(path.join(f.remote,path.basename(f.file))),f.bytes);
});


test('explicit SFTP recovery creates one durably recorded fresh upload, preserves prior remote stage and does not replay workflow',async t=>{
 const f=await fixture(t,{corrupt:true}),sourceDir=path.join(f.root,'source'),archive=path.join(f.root,'archive'),profileId='b3610e9d-5c56-4c22-bab9-dba4481201bf';await fs.mkdir(sourceDir);const source=path.join(sourceDir,path.basename(f.file));await fs.copyFile(f.file,source);
 const {processPathsNow}=require('../../src/main/pipeline'),{DateNormalizer}=require('../../src/main/dates-service'),{DuplicateIndex}=require('../../src/main/duplicate-index-service'),{configureRecoveryRegistry}=require('../../src/main/recovery-registry'),{configureWorkflowJournal,getWorkflowJournal,closeWorkflowJournal}=require('../../src/main/workflow-journal'),{retryRecovery,inspectRecovery}=require('../../src/main/sftp-recovery');
 const dates=new DateNormalizer(),idx=new DuplicateIndex(path.join(f.root,'index.sqlite')),db=path.join(f.root,'workflow.sqlite');configureRecoveryRegistry(path.join(f.root,'recovery'));configureWorkflowJournal(db);
 f.cleanup.push(async()=>{closeWorkflowJournal();await dates.close();await idx.close();});
 const rule={id:'sftp-retry',name:'SFTP retry',enabled:true,kind:'file',sources:[sourceDir],destination:archive,grouping:'year',action:'copy',workflowVersion:1,workflow:[{id:'remote',type:'sftp',profileId,confirmExternal:true},{id:'notify',type:'notify',message:'must not replay'}]},cfg={rules:[rule],history:[],watches:[sourceDir],datePolicy:{enabled:false}};
 let notices=0;const [done]=await processPathsNow({paths:[source],rules:true,preview:false,configStore:{config:cfg,save:async()=>{}},dateNormalizer:dates,duplicateIndex:idx,reportProgress:()=>{},currentTask:{id:'sftp',label:'SFTP'},broadcast:()=>{},trash:async()=>assert.fail('unexpected recycle'),cloudCheck:async()=>new Set(),notifyWorkflow:async()=>{notices++;},webdavWorkflow:async(type,id,file,prepare,progress)=>type==='preview'?{destination:targetUrls(f.profile.url,path.basename(file)).final.href}:uploadSftp(file,f.profile,{prepare,progress})});
 assert.equal(done.workflowStatus,'partial');const journal=getWorkflowJournal(),run=journal.get(done.workflowRunId),before=JSON.stringify(run),row=run.evidence[1],oldTemp=path.join(f.remote,decodeURIComponent(new URL(row.remoteIntent.temporary).pathname.split('/').at(-1)));
 assert.equal(run.phase,'failed');assert.equal(row.status,'failed');assert.equal(run.evidence[2].status,'not-run');assert.equal(f.state.opens,1);assert.deepEqual(await fs.readFile(oldTemp),f.bytes);
 const profiles={info:id=>{assert.equal(id,profileId);return {url:f.profile.url};},credentials:async id=>{assert.equal(id,profileId);return f.profile;}},options={confirmed:true,residency:async()=>true};
 const prior=f.state.connections;
 // Refuse unapproved, protected, altered bytes and wrong host, without any SSH connection or durable attempt.
 await assert.rejects(retryRecovery(journal,run.id,1,profiles,{...options,confirmed:false}),/授权/);
 await assert.rejects(retryRecovery(journal,run.id,1,profiles,{...options,protectedRoots:()=>[path.dirname(row.input)]}),/保护/);
 await fs.writeFile(row.input,Buffer.alloc(f.bytes.length,2));await assert.rejects(retryRecovery(journal,run.id,1,profiles,options),/历史登记/);await fs.writeFile(row.input,f.bytes);
 await assert.rejects(retryRecovery(journal,run.id,1,{...profiles,credentials:async()=>({...f.profile,hostFingerprint:'SHA256:'+Buffer.alloc(32).toString('base64').replace(/=+$/,'')})},options),/主机指纹/);
 assert.equal(f.state.connections,prior);assert.equal(journal.sftpRetry(run.id,1),null);
 f.state.corrupt=false;
 // Fixture records every write open; observe durable new intention before the write.
 const originalPrepare=journal.prepareSftpRetry.bind(journal);
 journal.prepareSftpRetry=(...args)=>{assert.equal(f.state.opens,1);originalPrepare(...args);assert.equal(journal.sftpRetry(run.id,1).state,'running');assert.ok(journal.sftpRetry(run.id,1).intent);};
 const result=await retryRecovery(journal,run.id,1,profiles,options);assert.equal(result.state,'verified');assert.notEqual(result.intent.temporary,row.remoteIntent.temporary);assert.equal(result.evidence.remoteVerified,true);
 const snapshot=await inspectRecovery(run,1,profiles,undefined,result.intent);assert.equal(snapshot.final.status,'verified');assert.equal(snapshot.temporary.status,'absent');assert.equal(f.state.opens,2);assert.equal(f.state.renames,1);
 assert.deepEqual(await fs.readFile(oldTemp),f.bytes);assert.deepEqual(await fs.readFile(path.join(f.remote,path.basename(f.file))),f.bytes);assert.deepEqual(await fs.readFile(row.input),f.bytes);assert.deepEqual(await fs.readFile(source),f.bytes);assert.equal(notices,0);assert.equal(JSON.stringify(journal.get(run.id)),before);
 closeWorkflowJournal();configureWorkflowJournal(db);const reopened=getWorkflowJournal();assert.equal(reopened.sftpRetry(run.id,1).state,'verified');assert.equal(reopened.list().rows[0].sftpRetries[0].state,'verified');
 const count=f.state.connections;await assert.rejects(retryRecovery(reopened,run.id,1,profiles,options),/重复/);assert.equal(f.state.connections,count);
});

test('failed SFTP fresh retry against occupied final makes no new remote write and durable attempt refuses replay',async t=>{
 const f=await fixture(t,{race:true}),{WorkflowJournal}=require('../../src/main/workflow-journal'),{lstatExact}=require('../../src/main/exact-stat'),{retryRecovery}=require('../../src/main/sftp-recovery');let intent;
 await assert.rejects(uploadSftp(f.file,f.profile,{prepare:async x=>intent=x}));const db=path.join(f.root,'retry.sqlite'),journal=new WorkflowJournal(db);
 // The fixture removes its directory in its first after-hook. Close SQLite before that removal, including on Windows.
 f.cleanup.push(()=>journal.close());const item={source:f.file,ruleId:'test-rule',workflowPlan:{ruleVersion:'v1',steps:[{type:'sftp',profileId:'fixture',confirmExternal:true}]}},stat=await lstatExact(f.file);stat.workflowFingerprint='0'.repeat(64);
 const begun=journal.begin(item,stat),run=begun.id;const rows=[{index:0,type:'primary',status:'completed'},{index:1,type:'sftp',status:'failed',input:f.file,remoteIntent:intent}];journal.update(run,'running',0,rows);journal.update(run,'failed',1,rows);
 const profiles={info:()=>({url:f.profile.url}),credentials:async()=>f.profile},opts={confirmed:true,residency:async()=>true};
 await assert.rejects(retryRecovery(journal,run,1,profiles,opts),/已存在/);const retry=journal.sftpRetry(run,1);assert.equal(retry.state,'failed');assert.equal(retry.intent,null);assert.equal(f.state.opens,1);assert.equal(f.state.renames,1);
 const count=f.state.connections;await assert.rejects(retryRecovery(journal,run,1,profiles,opts),/重复/);assert.equal(f.state.connections,count);assert.equal(await fs.readFile(path.join(f.remote,path.basename(f.file)),'utf8'),'competing final');assert.deepEqual(await fs.readFile(f.file),f.bytes);
});
