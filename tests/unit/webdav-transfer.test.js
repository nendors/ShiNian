'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),https=require('node:https');
const {uploadWebDav,baseUrl,targetUrls}=require('../../src/main/webdav-transfer'),tls=require('../fixtures/webdav-loopback.cjs');
async function fixture(t,{collision=false,redirect=false,corrupt=false}={}){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-webdav-')),file=path.join(root,'示例.txt'),stageDirectory=path.join(root,'stage');await fs.writeFile(file,'authorized local content');
 const files=new Map(),requests=[],expectedAuth='Basic '+Buffer.from('loopback:synthetic-pass').toString('base64');
 const server=https.createServer(tls,(req,res)=>{
  requests.push({url:req.url,method:req.method,auth:req.headers.authorization});
  if(redirect&&req.method==='HEAD'){res.writeHead(302,{Location:'https://example.invalid/'});res.end();return;}
  if(req.headers.authorization!==expectedAuth){res.writeHead(401);res.end();return;}
  if(req.method==='HEAD'){res.writeHead(files.has(req.url)?200:404);res.end();return;}
  if(req.method==='GET'){if(!files.has(req.url)){res.writeHead(404);res.end();return;}res.writeHead(200);res.end(corrupt?Buffer.from('corrupt'):files.get(req.url));return;}
  if(req.method==='PUT'){if(files.has(req.url)||req.headers['if-none-match']!=='*'){res.writeHead(412);res.end();return;}const parts=[];req.on('data',x=>parts.push(x));req.on('end',()=>{files.set(req.url,Buffer.concat(parts));res.writeHead(201);res.end();});return;}
  if(req.method==='MOVE'){const destination=new URL(req.headers.destination).pathname;if(collision)files.set(destination,Buffer.from('competition'));if(req.headers.overwrite!=='F'||files.has(destination)){res.writeHead(412);res.end();return;}files.set(destination,files.get(req.url));files.delete(req.url);res.writeHead(201);res.end();return;}
  res.writeHead(405);res.end();
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const agent=new https.Agent({ca:tls.cert,rejectUnauthorized:true});
 t.after(async()=>{agent.destroy();await new Promise(resolve=>server.close(resolve));await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
 return{file,stageDirectory,files,requests,agent,profile:{url:'https://127.0.0.1:'+server.address().port+'/dav/',username:'loopback',password:'synthetic-pass'}};
}
test('actual TLS WebDAV staged PUT, full GET verification, no-overwrite MOVE and actual final byte check preserve source',async t=>{
 const f=await fixture(t),evidence=[];const result=await uploadWebDav(f.file,f.profile,{agent:f.agent,stageDirectory:f.stageDirectory,prepare:async row=>evidence.push(row)});
 assert.equal(evidence.length,1);assert.equal(result.remoteVerified,true);assert.equal(f.files.size,1);assert.equal([...f.files.values()][0].toString(),'authorized local content');assert.equal(await fs.readFile(f.file,'utf8'),'authorized local content');assert.deepEqual(await fs.readdir(f.stageDirectory),[]);
 assert.deepEqual(f.requests.map(x=>x.method),['HEAD','PUT','GET','HEAD','MOVE','GET']);assert.doesNotMatch(JSON.stringify(evidence),/synthetic-pass/);
 await assert.rejects(uploadWebDav(f.file,f.profile,{agent:f.agent,stageDirectory:f.stageDirectory}),/目标已存在/);
});
test('remote race refuses overwrite and leaves uniquely named temporary resource and original source',async t=>{
 const f=await fixture(t,{collision:true});await assert.rejects(uploadWebDav(f.file,f.profile,{agent:f.agent,stageDirectory:f.stageDirectory}),/无覆盖安装失败/);
 assert.equal(f.files.size,2);assert.ok([...f.files.values()].some(x=>x.toString()==='competition'));assert.ok([...f.files.values()].some(x=>x.toString()==='authorized local content'));assert.equal(await fs.readFile(f.file,'utf8'),'authorized local content');
});
test('redirect is not followed, corrupt remote content is never promoted, untrusted TLS rejected',async t=>{
 const f=await fixture(t,{redirect:true});await assert.rejects(uploadWebDav(f.file,f.profile,{agent:f.agent,stageDirectory:f.stageDirectory}),/拒绝转发/);assert.equal(f.requests.length,1);assert.equal(f.files.size,0);
 const g=await fixture(t,{corrupt:true});await assert.rejects(uploadWebDav(g.file,g.profile,{agent:g.agent,stageDirectory:g.stageDirectory}),/内容不匹配/);assert.equal(g.requests.some(x=>x.method==='MOVE'),false);assert.equal(g.files.size,1);
 await assert.rejects(uploadWebDav(g.file,g.profile,{stageDirectory:g.stageDirectory}),/证书不可信/);
});
test('HTTPS endpoints reject credentials in URLs and unexpected paths; final filename is encoded',()=>{
 for(const v of ['http://example.com/dav','https://user:pass@example.com/','https://example.com/dav?token=secret','https://example.com/#fragment'])assert.throws(()=>baseUrl(v),/HTTPS/);
 assert.throws(()=>targetUrls('https://example.com/dav/','../x'),/名称/);assert.equal(targetUrls('https://example.com/dav/','文件 1.txt').final.pathname,'/dav/%E6%96%87%E4%BB%B6%201.txt');
});
test('workflow preview remains entirely offline and actual explicit upload records remote intent before transfer',async t=>{
 const f=await fixture(t),root=path.dirname(f.file),archive=path.join(root,'archive'),profileId='b3610e9d-5c56-4c22-bab9-dba4481201bf';
 const {processPathsNow}=require('../../src/main/pipeline'),{DateNormalizer}=require('../../src/main/dates-service'),{DuplicateIndex}=require('../../src/main/duplicate-index-service'),{configureWorkflowJournal,getWorkflowJournal,closeWorkflowJournal}=require('../../src/main/workflow-journal'),{configureRecoveryRegistry}=require('../../src/main/recovery-registry');
 const dates=new DateNormalizer(),index=new DuplicateIndex(path.join(root,'index.sqlite'));
 configureRecoveryRegistry(path.join(root,'recovery'));configureWorkflowJournal(path.join(root,'workflow.sqlite'));
 const rule={id:'webdav-workflow',name:'webdav',enabled:true,kind:'file',sources:[root],destination:archive,grouping:'year',action:'copy',workflowVersion:1,workflow:[{id:'remote',type:'webdav',profileId,confirmExternal:true}]},cfg={rules:[rule],history:[],watches:[root],datePolicy:{enabled:false}};
 const callback=async(type,id,file,prepare,progress)=>{
  assert.equal(id,profileId);
  if(type==='preview')return {destination:targetUrls(f.profile.url,path.basename(file)).final.href};
  return uploadWebDav(file,f.profile,{agent:f.agent,stageDirectory:f.stageDirectory,prepare:async row=>{await prepare(row);assert.ok(getWorkflowJournal().list().rows[0].evidence.at(-1).remoteIntent);assert.equal(f.requests.some(x=>x.method==='PUT'),false);},progress});
 };
 const run=preview=>processPathsNow({paths:[f.file],preview,rules:true,configStore:{config:cfg,save:async()=>{}},dateNormalizer:dates,duplicateIndex:index,reportProgress:()=>{},currentTask:{id:'upload',label:'upload'},broadcast:()=>{},trash:async()=>assert.fail('no recycle'),cloudCheck:async()=>new Set(),webdavWorkflow:callback});
 try{
  const [p]=await run(true);assert.ok(p.workflowPlan.preview[0].remoteDestination);assert.equal(f.requests.length,0);
  const [r]=await run(false);assert.equal(r.workflowStatus,'completed');assert.equal(r.workflowSteps[1].remoteEvidence.remoteVerified,true);assert.equal(await fs.readFile(r.target,'utf8'),'authorized local content');assert.equal(await fs.readFile(f.file,'utf8'),'authorized local content');
  const count=f.requests.length;assert.equal((await run(false))[0].workflowStatus,'already-done');assert.equal(f.requests.length,count);
 }finally{closeWorkflowJournal();await dates.close();await index.close();}
});
test('local remote target profiles use OS encryptor, expose no password in list, and refuse weak storage',async t=>{
 const f=await fixture(t),root=path.dirname(f.file),db=path.join(root,'remote.sqlite'),{WebDavProfiles}=require('../../src/main/webdav-profiles'),crypto=require('node:crypto'),key=crypto.randomBytes(32);
 const storage={isAsyncEncryptionAvailable:async()=>true,getSelectedStorageBackend:()=> 'gnome_libsecret',encryptStringAsync:async value=>{const nonce=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',key,nonce);return Buffer.concat([nonce,c.update(value),c.final(),c.getAuthTag()]);},decryptStringAsync:async value=>{const d=crypto.createDecipheriv('aes-256-gcm',key,value.subarray(0,12));d.setAuthTag(value.subarray(-16));return{result:Buffer.concat([d.update(value.subarray(12,-16)),d.final()]).toString(),shouldReEncrypt:false};}};
 let profiles=new WebDavProfiles(db,storage,'linux');const added=await profiles.add({name:'test remote',...f.profile});const id=added.profiles[0].id;assert.doesNotMatch(JSON.stringify(added),/synthetic-pass|loopback/);profiles.close();
 assert.equal((await fs.readFile(db)).includes(Buffer.from(f.profile.password)),false);
 profiles=new WebDavProfiles(db,storage,'linux');assert.equal((await profiles.credentials(id)).password,f.profile.password);await profiles.delete(id);assert.equal((await profiles.list()).profiles.length,0);profiles.close();
 const weak=new WebDavProfiles(path.join(root,'weak.sqlite'),{...storage,getSelectedStorageBackend:()=> 'basic_text'},'linux');await assert.rejects(weak.add({name:'blocked',...f.profile}),/无可靠/);weak.close();assert.equal(f.requests.length,0);
});
