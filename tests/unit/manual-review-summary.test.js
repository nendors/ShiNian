const test=require('node:test'),assert=require('node:assert/strict');
const {mkdtemp,writeFile,stat,rm}=require('node:fs/promises');
const os=require('node:os'),path=require('node:path');
const {performance}=require('node:perf_hooks');
const load=()=>import('../../src/shared/manual-review-summary.mjs');
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return{promise,resolve};};
test('manual overview creates no implicit reads, optional counts run sequentially',async()=>{
 const {createManualReviewSummaryReader,manualReviewSummaryCalls}=await load();
 let active=0,max=0;const calls=[],updates=[];
 const read=(key,value)=>async options=>{calls.push([key,options]);active++;max=Math.max(max,active);await Promise.resolve();active--;return value;};
 const reader=createManualReviewSummaryReader(),requests=manualReviewSummaryCalls({
  nameReviewList:read('names',{total:34}),versionReviewList:read('versions',{total:12}),recoveryList:read('recovery',{transactions:[{id:'r'}],invalid:[{id:'bad'}],nextCursor:'next'})
 });
 assert.deepEqual(calls,[]);assert.equal(reader.busy,false);
 assert.equal(await reader.read(requests,{publish:(k,v)=>updates.push([k,v])}),true);
 assert.equal(max,1);assert.deepEqual(calls.map(x=>x[0]),['names','versions','recovery']);
 assert.deepEqual(updates,[['names',{count:34,more:false}],['versions',{count:12,more:false}],['recovery',{count:2,more:true}]]);
});
test('leave summary during actual read: no later scan, no stale totals, no competing refresh',async()=>{
 const {createManualReviewSummaryReader,manualReviewSummaryCalls}=await load();
 const reader=createManualReviewSummaryReader(),gate=deferred(),started=deferred();let current=true;const calls=[],published=[];
 const backend={nameReviewList:async()=>{calls.push('names');started.resolve();await gate.promise;return{total:2};},versionReviewList:async()=>{calls.push('versions');return{total:1};},recoveryList:async()=>{calls.push('recovery');return{transactions:[],invalid:[]};}};
 const req=manualReviewSummaryCalls(backend);
 const first=reader.read(req,{current:()=>current,publish:(...x)=>published.push(x)});await started.promise;assert.equal(reader.busy,true);
 current=false;assert.equal(await reader.read(req),false);gate.resolve();assert.equal(await first,false);assert.equal(reader.busy,false);
 assert.deepEqual(calls,['names']);assert.deepEqual(published,[]);
 const fresh=[];assert.equal(await reader.read(req,{publish:(...x)=>fresh.push(x)}),true);assert.deepEqual(calls,['names','names','versions','recovery']);assert.equal(fresh.length,3);
});
test('disabled features do not read files, failed read becomes unknown but recovery still runs',async()=>{
 const {createManualReviewSummaryReader,manualReviewSummaryCalls}=await load();
 const reader=createManualReviewSummaryReader(),calls=[],snap=[];
 const backend={nameReviewList:async()=>{throw Error('unexpected disabled names');},versionReviewList:async()=>{calls.push('versions');throw Error('read unavailable');},recoveryList:async()=>{calls.push('recovery');return{transactions:[{},{}],invalid:[]};}};
 assert.equal(await reader.read(manualReviewSummaryCalls(backend,{names:false}),{publish:(...x)=>snap.push(x)}),true);
 assert.deepEqual(calls,['versions','recovery']);assert.deepEqual(snap,[['versions',{count:null,more:false}],['recovery',{count:2,more:false}]]);
});
test('real metadata fixture: landing page schedules no scans; navigating away after one optional scan omits remaining full scan',async()=>{
 const {createManualReviewSummaryReader,manualReviewSummaryCalls}=await load();
 const root=await mkdtemp(path.join(os.tmpdir(),'shinian-manual-summary-'));
 try{
  const files=Array.from({length:128},(_,i)=>path.join(root,i+'.txt'));await Promise.all(files.map(f=>writeFile(f,'synthetic')));
  let reads=0,current=true;const reader=createManualReviewSummaryReader();
  const scan=async()=>{for(const file of files){await stat(file);reads++;}return {total:files.length};};
  const calls=manualReviewSummaryCalls({nameReviewList:async()=>{const r=await scan();current=false;return r;},versionReviewList:scan,recoveryList:async()=>({transactions:[],invalid:[]})});
  assert.equal(reads,0);const started=performance.now();assert.equal(await reader.read(calls,{current:()=>current}),false);assert.equal(reads,128);
  console.log('Manual summary synthetic fixture: one requested scan, 128 stats, subsequent scan skipped; '+(performance.now()-started).toFixed(2)+' ms');
 }finally{await rm(root,{recursive:true,force:true});}
});
