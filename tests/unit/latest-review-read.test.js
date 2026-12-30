const {test}=require('node:test'),assert=require('node:assert/strict');
const queue=async()=>(await import('../../src/shared/latest-review-read.mjs')).createLatestReviewReadQueue();
const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('rapid search and switching panels retains only the newest pending metadata read',async()=>{
 const q=await queue(),calls=[];let release;
 const first=q.submit(async()=>{calls.push('old names');await new Promise(r=>release=r);return 'old';});
 await tick();
 const searches=Array.from({length:100},(_,i)=>q.submit(()=>{calls.push('versions '+i);return i;}));
 assert.deepEqual(calls,['old names']);release();
 assert.equal(await first,'old');const results=await Promise.all(searches);
 assert.deepEqual(calls,['old names','versions 99']);assert.deepEqual(results.slice(0,99),Array(99).fill(undefined));assert.equal(results[99],99);
});
test('a pending read invalidated by a tab change never touches filesystem',async()=>{
 const q=await queue();let release,valid=true,called=false;
 const first=q.submit(()=>new Promise(r=>release=r));await tick();
 const pending=q.submit(()=>{called=true;},()=>valid);valid=false;release();
 await first;assert.equal(await pending,undefined);assert.equal(called,false);
});
test('read errors do not block the latest waiting read',async()=>{
 const q=await queue();let reject;
 const first=q.submit(()=>new Promise((_,r)=>reject=r));await tick();
 const second=q.submit(()=>42);const failure=assert.rejects(first,/read failed/);reject(Error('read failed'));
 await failure;assert.equal(await second,42);
});
test('real temporary-file presence checks read only active and latest requests, without caching stale file state',async t=>{
 const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
 const {reviewPresence}=require('../../src/main/review-presence'),q=await queue();
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-review-queue-'));
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const rows=Array.from({length:128},(_,i)=>({id:i,target:path.join(dir,'fixture-'+i+'.txt')}));
 await Promise.all(rows.map(x=>fs.writeFile(x.target,'fixture')));
 let reads=0,release,start;const started=new Promise(r=>start=r),gate=new Promise(r=>release=r);
 const fileSystem={lstat:async file=>{reads++;if(reads===1){start();await gate;}return fs.lstat(file);}};
 const read=()=>reviewPresence(rows,{fileSystem});
 const first=q.submit(read);await started;
 const burst=Array.from({length:20},()=>q.submit(read));
 release();assert.equal((await first).entries.length,128);
 const results=await Promise.all(burst);assert.equal(results[19].entries.length,128);assert.equal(reads,256);
 await fs.unlink(rows[0].target);
 const refreshed=await q.submit(read);assert.equal(refreshed.missingCount,1);assert.equal(refreshed.entries.length,127);
});
