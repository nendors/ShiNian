'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{spawn}=require('node:child_process'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {DirectAttributeReader,parseValues}=require('../../src/main/windows-direct-attributes');
const {readAttributes,isStrictUnknown,isOnlineOnly}=require('../../src/main/cloud-files');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const absolute=name=>path.join(os.tmpdir(),name);
async function idle(worker){const deadline=Date.now()+8000;while(worker.child&&Date.now()<deadline)await delay(30);assert.equal(worker.child,null);}
const code=`
const {createInterface}=require('node:readline'),path=require('node:path');console.log('READY');
createInterface({input:process.stdin}).on('line',line=>{
 const row=JSON.parse(Buffer.from(line,'base64').toString('utf8')),name=path.basename(row.files[0]);
 if(name==='hang')return;
 if(name==='wrong'){console.log((row.id+1)+' OK 128');return;}
 if(name==='malformed'){console.log(row.id+' OK 128,4294967295');return;}
 if(name==='crash'){process.exit(12);}
 if(name==='error'){console.log(row.id+' ERR');return;}
 console.log(row.id+' OK '+row.files.map(f=>path.basename(f)==='missing'?0:path.basename(f)==='目录'?16:128).join(','));
});`;
const mock=()=>spawn(process.execPath,['-e',code],{stdio:['pipe','pipe','ignore'],windowsHide:true});
test('direct attribute transport serializes UTF-8 paths, bounds response and reuses one worker',async()=>{
 const worker=new DirectAttributeReader({spawnWorker:mock,idleMs:30});
 const [a,b,c]=await Promise.all([worker.read([absolute('中文.txt'),absolute('missing')]),worker.read([absolute('目录')]),worker.read([absolute('normal')])]);
 assert.deepEqual([a,b,c],[[128,0],[16],[128]]);assert.equal(worker.starts,1);
 assert.deepEqual(await worker.read([]),[]);await assert.rejects(worker.read(['relative']),/无效/);await assert.rejects(worker.read(Array(4097).fill(absolute('x'))),/限制/);await assert.rejects(worker.read([absolute('x')],{timeoutMs:60001}),/超时配置/);
 for(const bad of ['0x80','1e2','-1','2147483648','32,','32,32'])assert.throws(()=>parseValues(bad,1),/响应无效/);
 await idle(worker);
});
test('timed-out queued and active direct requests are not replayed; independent request gets fresh worker',async()=>{
 const worker=new DirectAttributeReader({spawnWorker:mock,idleMs:1000});
 // Ensure the first test request is actually sent, not merely queued during a slow worker startup.
 assert.deepEqual(await worker.read([absolute('warm')],{timeoutMs:10000}),[128]);
 const first=worker.read([absolute('hang')],{timeoutMs:1200});assert.ok(worker.active);const expired=worker.read([absolute('never-sent')],{timeoutMs:50});const next=worker.read([absolute('normal')],{timeoutMs:10000});
 const observations=await Promise.allSettled([first,expired,next]);
 assert.equal(observations[0].reason.code,'ATTRIBUTE_TIMEOUT');assert.equal(observations[1].reason.code,'ATTRIBUTE_TIMEOUT');assert.deepEqual(observations[2].value,[128]);assert.equal(worker.starts,2);await idle(worker);
});
test('wrong request identity, malformed response and early process exit fail closed and recover for distinct later query',async()=>{
 const worker=new DirectAttributeReader({spawnWorker:mock,idleMs:30});
 await assert.rejects(worker.read([absolute('wrong')]),/编号或格式/);
 await assert.rejects(worker.read([absolute('malformed'),absolute('other')]),/响应无效/);
 await assert.rejects(worker.read([absolute('crash')]),/意外退出/);
 await assert.rejects(worker.read([absolute('error')]),/读取失败/);
 assert.deepEqual(await worker.read([absolute('normal')]),[128]);assert.equal(worker.starts,4);await idle(worker);
});
test('actual Windows direct attribute service fetches current native metadata without content reads or caching, reuses process',{skip:process.platform!=='win32'},async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-attr-native-'));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:100}));
 const file=path.join(root,'测试 文档.txt'),other=path.join(root,'不存在.txt');await fs.writeFile(file,'synthetic bytes');
 const reader=new DirectAttributeReader({idleMs:5000}),warm=await reader.read([file,other,root]);assert.equal(warm[1],0);assert.equal(isStrictUnknown(warm[0]),false);assert.equal(isOnlineOnly(warm[0]),false);assert.equal(isStrictUnknown(warm[2]),false);
 const direct=performance.now();for(let i=0;i<10;i++)assert.deepEqual(await reader.read([file]),[warm[0]]);const directMs=performance.now()-direct;assert.equal(reader.starts,1);
 const oneShot=performance.now();for(let i=0;i<10;i++)assert.deepEqual(await readAttributes([file],{recursiveDirectories:true,timeoutMs:10000}),[warm[0]]);const oneShotMs=performance.now()-oneShot;
 // The old process may idle out while the one-shot comparison runs. Test
 // fresh values through a distinct query, and verify 10 direct requests used
 // only one start before the comparison rather than assuming an idle lifetime.
 assert.ok(reader.starts>=1);await fs.rename(file,other);assert.deepEqual(await reader.read([file,other]),[0,warm[0]]);assert.equal(await fs.readFile(other,'utf8'),'synthetic bytes');
 console.log('REAL_WINDOWS_DIRECT_ATTRIBUTE_LATENCY',JSON.stringify({queries:10,directMs,oneShotMs,workerStarts:reader.starts}));
 await idle(reader);
});
test('a startup timeout belongs to its original request, not a new independent request queued during shutdown',async()=>{
 let starts=0;const delayed=()=>{starts++;return starts===1?spawn(process.execPath,['-e',"setInterval(()=>{},1000)"],{stdio:['pipe','pipe','ignore'],windowsHide:true}):mock();};
 const worker=new DirectAttributeReader({spawnWorker:delayed,idleMs:30,startupTimeoutMs:10000});
 await assert.rejects(worker.read([absolute('first')],{timeoutMs:60}),{code:'ATTRIBUTE_TIMEOUT'});
 assert.deepEqual(await worker.read([absolute('normal')],{timeoutMs:10000}),[128]);assert.equal(worker.starts,2);await idle(worker);
});
