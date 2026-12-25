'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),net=require('node:net'),tls=require('node:tls');
const {key,cert}=require('../fixtures/webdav-loopback.cjs'),{uploadFtps,uniqueName,baseUrl}=require('../../src/main/ftps-transfer');
const secureContext=tls.createSecureContext({key,cert,minVersion:'TLSv1.2'});
async function fixture(t,opts={}){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-ftps-')),remote=path.join(root,'remote');await fs.mkdir(remote);const file=path.join(root,'资料.txt'),bytes=Buffer.alloc(80017,42);await fs.writeFile(file,bytes);await fs.writeFile(path.join(remote,'existing.txt'),'old');
 const cleanup=[],sockets=new Set(),servers=new Set(),state={commands:[],auth:0,uploads:0,bytes:0,seq:0};
 const track=s=>{sockets.add(s);s.on('error',()=>{});s.on('close',()=>sockets.delete(s));return s;};
 const server=net.createServer(raw=>{
  track(raw);let commandSocket=raw,partial='',data=null,dataServer=null,protectedData=false;
  const send=line=>{if(!commandSocket.destroyed)commandSocket.write(line+'\r\n');};
  const cleanupData=()=>{data?.destroy();data=null;dataServer?.close();dataServer=null;};
  const passive=async()=>{cleanupData();dataServer=tls.createServer({key,cert,minVersion:'TLSv1.2'},socket=>{data=track(socket);});servers.add(dataServer);dataServer.on('tlsClientError',()=>{});await new Promise((resolve,reject)=>{dataServer.once('error',reject);dataServer.listen(0,'127.0.0.1',resolve);});return dataServer.address().port;};
  const waitData=async()=>{for(let i=0;i<250;i++){if(data)return data;await new Promise(r=>setTimeout(r,4));}throw Error('missing data TLS connection');};
  const valid=name=>{if(!name||/[\\/\r\n]/.test(name)||name==='.'||name==='..')throw Error('bad filename');return path.join(remote,name);};
  const handle=async line=>{
   const space=line.indexOf(' '),cmd=(space<0?line:line.slice(0,space)).toUpperCase(),arg=space<0?'':line.slice(space+1).trim();state.commands.push(cmd);
   if(cmd==='AUTH'){if(arg!=='TLS')return send('502 unavailable');raw.write('234 TLS accepted\r\n',()=>{raw.off('data',read);commandSocket=track(new tls.TLSSocket(raw,{isServer:true,secureContext}));commandSocket.on('data',read);});return;}
   if(!(commandSocket instanceof tls.TLSSocket)){return send('530 TLS required');}
   if(cmd==='USER'){state.auth++;return send('331 password');}if(cmd==='PASS')return send(arg==='synthetic'?'230 logged in':'530 login failed');
   if(cmd==='FEAT')return send('211-Features\r\n UTF8\r\n EPSV\r\n STOU\r\n211 End');
   if(cmd==='OPTS'||cmd==='TYPE'||cmd==='STRU'||cmd==='PBSZ')return send('200 okay');
   if(cmd==='PROT'){protectedData=arg==='P'&&!opts.rejectProt;return send(protectedData?'200 private':'534 refused');}
   if(cmd==='CWD')return send(arg==='/archive/'?'250 directory':'550 wrong directory');
   if(cmd==='PWD')return send('257 "/archive/"');
   if(cmd==='EPSV'||cmd==='PASV'){const port=await passive();return send(cmd==='EPSV'?'229 Entering Extended Passive Mode (|||'+port+'|)':'227 Entering Passive Mode (127,0,0,1,'+(port>>8)+','+(port&255)+')');}
   if(cmd==='STOU'){
    if(!protectedData||opts.rejectStou)return send('502 unsupported');
    const name='unique-'+(++state.seq)+'.txt';await fs.writeFile(valid(name),Buffer.alloc(0),{flag:'wx'});state.uploads++;send(opts.malformed?'150 Opening data connection':'150 FILE: '+name);
    const socket=await waitData(),chunks=[];socket.on('data',chunk=>{state.bytes+=chunk.length;chunks.push(chunk);});socket.on('end',async()=>{await fs.writeFile(valid(name),Buffer.concat(chunks));send('226 done');cleanupData();});return;
   }
   if(cmd==='RETR'){let dataBytes=await fs.readFile(valid(arg));if(opts.corrupt&&dataBytes.length){dataBytes=Buffer.from(dataBytes);dataBytes[0]^=1;}send('150 opening data');const socket=await waitData();socket.end(dataBytes,()=>{send('226 done');cleanupData();});return;}
   if(cmd==='QUIT'){send('221 done');commandSocket.end();return;}send('502 unsupported');
  };
  function read(chunk){partial+=chunk.toString('utf8');let k;while((k=partial.indexOf('\r\n'))>=0){const line=partial.slice(0,k);partial=partial.slice(k+2);handle(line).catch(()=>send('451 fixture error'));}}
  raw.on('data',read);raw.on('close',cleanupData);send('220 test FTPS');
 });
 servers.add(server);await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 t.after(async()=>{for(const fn of cleanup)await fn();for(const s of sockets)s.destroy();for(const s of servers)await new Promise(resolve=>{if(!s.listening)return resolve();s.close(resolve);});await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
 return{root,file,remote,bytes,state,cleanup,profile:{url:'ftps://127.0.0.1:'+server.address().port+'/archive/',username:'fixture',password:'synthetic'}};
}
test('actual explicit TLS STOU two durable intents before upload; server assigns unique object, full bytes re-read, source retained',async t=>{
 const f=await fixture(t),intents=[];const result=await uploadFtps(f.file,f.profile,{testCA:cert,prepare:async x=>{intents.push(x);assert.equal(f.state.bytes,0);}});
 assert.equal(intents.length,2);assert.equal(intents[0].filenamePending,true);assert.equal(intents[1].filenamePending,false);assert.equal(result.destination,intents[1].destination);assert.equal(result.remoteVerified,true);assert.equal(result.sha256,crypto.createHash('sha256').update(f.bytes).digest('hex'));assert.deepEqual(await fs.readFile(path.join(f.remote,'unique-1.txt')),f.bytes);assert.deepEqual(await fs.readFile(f.file),f.bytes);assert.equal(await fs.readFile(path.join(f.remote,'existing.txt'),'utf8'),'old');assert.ok(!f.state.commands.includes('STOR'));assert.ok(!f.state.commands.includes('RNTO'));
});
test('untrusted FTPS certificates and rejected PROT P block bytes; malformed STOU never sends bytes',async t=>{
 const f=await fixture(t);await assert.rejects(uploadFtps(f.file,f.profile),/失败/);assert.equal(f.state.auth,0);assert.equal(f.state.uploads,0);
 const p=await fixture(t,{rejectProt:true});await assert.rejects(uploadFtps(p.file,p.profile,{testCA:cert}),/失败/);assert.equal(p.state.uploads,0);
 const m=await fixture(t,{malformed:true});await assert.rejects(uploadFtps(m.file,m.profile,{testCA:cert}),/唯一文件名/);assert.equal(m.state.bytes,0);
});
test('actual FTPS corrupt retrieval cannot report verification; keeps original and unique remote object',async t=>{
 const f=await fixture(t,{corrupt:true});await assert.rejects(uploadFtps(f.file,f.profile,{testCA:cert}),/完整字节/);assert.deepEqual(await fs.readFile(f.file),f.bytes);assert.deepEqual(await fs.readFile(path.join(f.remote,'unique-1.txt')),f.bytes);
});
test('FTPS rejects plaintext, URL credentials, malformed or traversing STOU replies',()=>{
 assert.throws(()=>baseUrl('ftp://localhost/a/'),/FTPS/);assert.throws(()=>baseUrl('ftps://u:p@localhost/a/'),/凭据/);assert.throws(()=>baseUrl('ftps://localhost/a%2fb/'),/无效/);assert.throws(()=>uniqueName({code:150,message:'150 FILE: ../escape'}),/无效/);assert.throws(()=>uniqueName({code:150,message:'150 FILE: /other'}),/无效/);
});

test('source revision changes after remote unique name reservation, before bytes; remote reservation remains and no repeat',async t=>{
 const f=await fixture(t);await assert.rejects(uploadFtps(f.file,f.profile,{testCA:cert,prepare:async row=>{if(!row.filenamePending)await fs.writeFile(f.file,'changed data');}}),/来源/);
 assert.equal(f.state.bytes,0);assert.equal(f.state.uploads,1);assert.equal(await fs.readFile(f.file,'utf8'),'changed data');
});
test('real FTPS workflow has offline preview, registered unique destination, and prevents duplicate transmission',async t=>{
 const f=await fixture(t),sourceDir=path.join(f.root,'source'),archive=path.join(f.root,'archive'),profileId='b3610e9d-5c56-4c22-bab9-dba4481201bf';await fs.mkdir(sourceDir);const source=path.join(sourceDir,path.basename(f.file));await fs.copyFile(f.file,source);
 const {processPathsNow}=require('../../src/main/pipeline'),{DateNormalizer}=require('../../src/main/dates-service'),{DuplicateIndex}=require('../../src/main/duplicate-index-service'),{configureRecoveryRegistry}=require('../../src/main/recovery-registry'),{configureWorkflowJournal,getWorkflowJournal,closeWorkflowJournal}=require('../../src/main/workflow-journal');
 const dates=new DateNormalizer(),idx=new DuplicateIndex(path.join(f.root,'index.sqlite'));configureRecoveryRegistry(path.join(f.root,'recovery'));configureWorkflowJournal(path.join(f.root,'workflow.sqlite'));f.cleanup.push(async()=>{closeWorkflowJournal();await dates.close();await idx.close();});
 const rule={id:'ftps-workflow',name:'FTPS',enabled:true,kind:'file',sources:[sourceDir],destination:archive,grouping:'year',action:'copy',workflowVersion:1,workflow:[{id:'remote',type:'ftps',profileId,confirmExternal:true}]},cfg={rules:[rule],history:[],watches:[sourceDir],datePolicy:{enabled:false}};
 const run=preview=>processPathsNow({paths:[source],rules:true,preview,configStore:{config:cfg,save:async()=>{}},dateNormalizer:dates,duplicateIndex:idx,reportProgress:()=>{},currentTask:{id:'ftps',label:'FTPS'},broadcast:()=>{},trash:async()=>assert.fail('unexpected recycle'),cloudCheck:async()=>new Set(),webdavWorkflow:async(type,id,file,prepare,progress,protocol)=>{assert.equal(protocol,'ftps');assert.equal(id,profileId);if(type==='preview')return{destination:f.profile.url+'（服务器生成唯一文件名）'};return uploadFtps(file,f.profile,{testCA:cert,prepare:async value=>{await prepare(value);const recorded=getWorkflowJournal().list().rows[0].evidence.at(-1).remoteIntent;assert.deepEqual(recorded,value);assert.equal(f.state.bytes,0);},progress});}});
 const [planned]=await run(true);assert.match(planned.workflowPlan.preview[0].remoteDestination,/唯一文件名/);assert.equal(f.state.auth,0);await assert.rejects(fs.access(archive));
 const [done]=await run(false);assert.equal(done.workflowStatus,'completed',JSON.stringify(done.workflowSteps));assert.equal(done.workflowSteps.at(-1).remoteEvidence.remoteVerified,true);assert.deepEqual(await fs.readFile(source),f.bytes);assert.deepEqual(await fs.readFile(done.target),f.bytes);
 const [again]=await run(false);assert.equal(again.workflowStatus,'already-done');assert.equal(f.state.uploads,1);
});
