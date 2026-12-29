'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{spawn}=require('node:child_process'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {ExclusiveMover,strictProof}=require('../../src/main/windows-exclusive-mover');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function idle(worker){const deadline=Date.now()+5000;while(worker.child&&Date.now()<deadline)await delay(50);assert.equal(worker.child,null);}
const workerCode=`
const readline=require('node:readline');console.log('READY');
readline.createInterface({input:process.stdin}).on('line',line=>{
 const r=JSON.parse(Buffer.from(line,'base64').toString('utf8'));
 if(r.source==='hang')return;
 if(r.source==='wrong'){console.log((r.id+1)+' OK');return;}
 if(r.source==='crash'){process.exit(12);}
 if(r.target==='exists'){console.log(r.id+' ERR 183');return;}
 if(r.source.includes('中文')&&!r.directory){console.log(r.id+' OK');return;}
 if(r.source==='directory'&&r.directory){console.log(r.id+' OK');return;}
 console.log(r.id+' ERR 5');
});`;
const mock=()=>spawn(process.execPath,['-e',workerCode],{stdio:['pipe','pipe','pipe'],windowsHide:true});
test('exclusive helper serializes distinct requests in one worker and retains native error codes',async()=>{
 const worker=new ExclusiveMover({spawnWorker:mock,idleMs:30,timeoutMs:5000});
 const outcomes=await Promise.allSettled([worker.move('中文 file','target',false),worker.move('directory','target2',true),worker.move('other','exists',false),worker.move('other','unknown',false)]);
 assert.deepEqual(outcomes.map(x=>x.status==='fulfilled'?'ok':x.reason.code),['ok','ok','EEXIST','EACCES']);
 assert.equal(worker.starts,1);await idle(worker);
});
test('uncertain request is not replayed after timeout; next independent request uses a fresh worker',async()=>{
 const worker=new ExclusiveMover({spawnWorker:mock,idleMs:30,timeoutMs:350});
 const first=worker.move('hang','target',false),next=worker.move('中文','independent',false);
 await assert.rejects(first,{code:'FILE_TIMEOUT'});await next;assert.equal(worker.starts,2);await idle(worker);
});
test('out of sequence response and early worker exit reject rather than accepting a false success',async()=>{
 const worker=new ExclusiveMover({spawnWorker:mock,idleMs:30,timeoutMs:5000});
 await assert.rejects(worker.move('wrong','target',false),{code:'QUARANTINE_FAILED'});
 await assert.rejects(worker.move('crash','target',false),{code:'QUARANTINE_FAILED'});
 await worker.move('中文','safe',false);assert.equal(worker.starts,3);await idle(worker);
});
test('actual Windows .NET exclusive helper preserves existing files and directories and reuses a single process',{skip:process.platform!=='win32'},async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'hazel-native-mover-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const worker=new ExclusiveMover({idleMs:5000,timeoutMs:15000}),started=performance.now();
 for(let i=0;i<10;i++){const a=path.join(root,'测试 '+i+'.txt'),b=path.join(root,'目标 '+i+'.txt');await fs.writeFile(a,'bytes-'+i);await worker.move(a,b,false);assert.equal(await fs.readFile(b,'utf8'),'bytes-'+i);await assert.rejects(fs.access(a));}
 const original=path.join(root,'origin'),target=path.join(root,'existing');await fs.writeFile(original,'first');await fs.writeFile(target,'competitor');await assert.rejects(worker.move(original,target,false),{code:'EEXIST'});assert.equal(await fs.readFile(original,'utf8'),'first');assert.equal(await fs.readFile(target,'utf8'),'competitor');
 const d=path.join(root,'目录'),e=path.join(root,'现有目录');await fs.mkdir(d);await fs.mkdir(e);await fs.writeFile(path.join(d,'contents'),'directory');await assert.rejects(worker.move(d,e,true),{code:'EEXIST'});await worker.move(d,path.join(root,'新目录'),true);assert.equal(await fs.readFile(path.join(root,'新目录','contents'),'utf8'),'directory');
 assert.equal(worker.starts,1);console.log('REAL_WINDOWS_EXCLUSIVE_MOVES',JSON.stringify({operations:13,workerStarts:worker.starts,elapsedMs:Math.round(performance.now()-started)}));
});
test('strict native request is explicit and does not send a hidden fallback',async()=>{
 const code=workerCode.replace("if(r.source==='hang')return;","if(r.strict){console.log(r.id+' ERR 17');return;} if(r.source==='hang')return;");
 const worker=new ExclusiveMover({spawnWorker:()=>spawn(process.execPath,['-e',code],{stdio:['pipe','pipe','pipe'],windowsHide:true}),idleMs:30,timeoutMs:5000});
 const proof={dev:'1',ino:'2',birth:'130000000000000000',size:'3',modified:'130000000000000000'};await assert.rejects(worker.move('中文','target',false,true,false,proof),{code:'EXDEV'});
 await assert.rejects(worker.move('中文','target',false,true),{code:'INVALID_PATH'});
 await assert.rejects(worker.move('directory','target',true,true),{code:'INVALID_PATH'});
 await worker.move('中文','other',false);assert.equal(worker.starts,1);await idle(worker);
});
test('actual Windows strict MoveFileExW on NTFS keeps the sole inode, ADS and competing file',{skip:process.platform!=='win32'},async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-strict-native-'));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:6,retryDelay:100}));
 const actual=require('../../src/main/filesystem'),worker=new ExclusiveMover({idleMs:100,timeoutMs:15000});
 const from=path.join(root,'来源 # % 中文.txt'),to=path.join(root,'目标 # %.txt');await fs.writeFile(from,'native bytes');await fs.writeFile(from+':shinian-test','named stream');
 const before=await actual.lstat(from),fingerprint=await actual.fingerprint(from);
 await fs.writeFile(to,'competitor');await worker.move(from,to,false,true,true);assert.equal(await fs.readFile(to,'utf8'),'competitor');assert.equal(await fs.readFile(from,'utf8'),'native bytes');await assert.rejects(worker.move(from,to,false,true,false,strictProof(before)),{code:'EEXIST'});assert.equal(await fs.readFile(to,'utf8'),'competitor');await fs.unlink(to);
 await worker.move(from,to,false,true,false,strictProof(before));const after=await actual.lstat(to);
 assert.equal(after.inoExact,before.inoExact);assert.equal(after.devExact,before.devExact);assert.equal(after.nlink,1);assert.equal(await actual.fingerprint(to),fingerprint);assert.equal(await fs.readFile(to+':shinian-test','utf8'),'named stream');await assert.rejects(fs.access(from));await idle(worker);
 console.log('REAL WINDOWS STRICT NATIVE NO LINK RENAME PASS');
});

test('actual Windows recently deleted destination preserves exact source creation date via identity-bound native handle',{skip:process.platform!=='win32'},async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-native-tunnel-'));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:6,retryDelay:100}));
 const a=path.join(root,'report (1).txt'),b=path.join(root,'report.txt');await fs.writeFile(a,'original');await fs.writeFile(a+':shinian-tunnel','extra');await fs.writeFile(b,'competitor');
 const script="$ErrorActionPreference='Stop';$j=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine()))|ConvertFrom-Json;[IO.File]::SetCreationTimeUtc([string]$j.a,[DateTime]::Parse('2012-05-05T03:04:05.1234567Z').ToUniversalTime());[IO.File]::SetCreationTimeUtc([string]$j.b,[DateTime]::Parse('2017-06-07T12:34:56.7654321Z').ToUniversalTime())";
 const exe=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 await new Promise((resolve,reject)=>{const p=spawn(exe,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{windowsHide:true,stdio:['pipe','ignore','pipe']});let error='';p.stderr.on('data',x=>error+=x);p.once('error',reject);p.once('close',n=>n===0?resolve():reject(Error(error)));p.stdin.end(Buffer.from(JSON.stringify({a,b}),'utf8').toString('base64')+'\n');});
 const actual=require('../../src/main/filesystem'),before=await actual.lstat(a),other=await actual.lstat(b),fp=await actual.fingerprint(a);assert.notEqual(before.birthtimeNsExact,other.birthtimeNsExact);await fs.unlink(b);
 const {moveWindowsSameVolumeExclusive}=require('../../src/main/windows-exclusive-mover');await moveWindowsSameVolumeExclusive(a,b,before);const after=await actual.lstat(b);
 assert.equal(after.inoExact,before.inoExact);assert.equal(after.devExact,before.devExact);assert.equal(after.birthtimeNsExact,before.birthtimeNsExact);assert.equal(after.mtimeNsExact,before.mtimeNsExact);assert.equal(after.nlink,1);assert.equal(await actual.fingerprint(b),fp);assert.equal(await fs.readFile(b+':shinian-tunnel','utf8'),'extra');await assert.rejects(fs.stat(a));console.log('REAL WINDOWS NATIVE RENAME CREATION TIME PRESERVED PASS');
});

test('actual Windows identity-bound native move refuses replacement before moving or editing its dates',{skip:process.platform!=='win32'},async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-strict-native-identity-'));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:6,retryDelay:100}));
 const a=path.join(root,'original.txt'),old=path.join(root,'prior.txt'),target=path.join(root,'target.txt'),actual=require('../../src/main/filesystem');
 await fs.writeFile(a,'original');const before=await actual.lstat(a);await fs.rename(a,old);await fs.writeFile(a,'replacement');const replacement=await actual.lstat(a);
 const {moveWindowsSameVolumeExclusive}=require('../../src/main/windows-exclusive-mover');await assert.rejects(moveWindowsSameVolumeExclusive(a,target,before),{code:'FILE_CHANGED'});
 assert.equal(await fs.readFile(a,'utf8'),'replacement');assert.equal(await fs.readFile(old,'utf8'),'original');assert.equal((await actual.lstat(a)).birthtimeNsExact,replacement.birthtimeNsExact);await assert.rejects(fs.stat(target));
});

test('strict native proof retains 64-bit inode and exact FILETIME without float rounding',()=>{
 const stat={devExact:'4294967291',inoExact:'9007199254740999',sizeExact:'12345',birthtimeNsExact:'123456700',mtimeNsExact:'987654300'};
 assert.deepEqual(strictProof(stat),{dev:'4294967291',ino:'9007199254740999',birth:'116444736001234567',size:'12345',modified:'116444736009876543'});
 assert.throws(()=>strictProof({...stat,birthtimeNsExact:'123456701'}),{code:'INVALID_PATH'});
 assert.throws(()=>strictProof({...stat,inoExact:9007199254740999}),{code:'INVALID_PATH'});
});
