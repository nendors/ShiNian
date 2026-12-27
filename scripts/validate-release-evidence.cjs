'use strict';
// This checks the artifact contracts produced by two successful jobs of the
// same main workflow. It is an additional release guard, not a substitute for
// the actual tests, the parity review, or mounted-provider validation.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
function integer(v,min,max=Number.MAX_SAFE_INTEGER){return Number.isSafeInteger(v)&&v>=min&&v<=max;}
function elapsed(v,max){return typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=max;}
function validate(soak,perf,expected){
 assert.match(expected.commit,/^[0-9a-f]{40}$/);assert.match(expected.runId,/^\d+$/);assert.match(expected.version,/^\d+\.\d+\.\d+$/);
 for(const report of [soak,perf]){
  assert.equal(report.commit,expected.commit,'evidence from another commit');
  assert.equal(report.runId,expected.runId,'evidence from another workflow run');
  assert.equal(report.node,'v'+expected.node,'wrong Node version');
  assert.equal(report.platform,'win32','wrong test operating system');
 }
 assert.equal(soak.mode,'acceptance');assert.equal(soak.result,'PASS_INTEGRATED_TWO_HOUR');
 assert.ok(integer(soak.elapsedSeconds,7200));assert.equal(soak.initialFiles,10000);
 assert.ok(elapsed(soak.initialMs,30000));assert.equal(soak.errors,0);
 assert.ok(integer(soak.rounds,110));assert.ok(integer(soak.restarts,10));assert.ok(integer(soak.polls,1));
 assert.equal(soak.actions,soak.rounds*4);assert.equal(soak.duplicates,soak.rounds);
 assert.equal(soak.registeredTypeProvider,'windowsDeclaredMime');assert.equal(soak.registeredTypeRounds,soak.rounds);
 assert.equal(soak.mutations,soak.rounds);assert.equal(soak.history,soak.actions);
 assert.equal(soak.outputs,soak.actions*2);assert.equal(soak.monitored,10000+soak.rounds);
 assert.equal(soak.ruleState?.present,soak.monitored);assert.equal(soak.ruleState?.successes,soak.actions);
 assert.equal(perf.arch,'x64');assert.equal(perf.seed,20261225);
 assert.equal(perf.metrics?.length,2);const [baseline,candidate]=perf.metrics;
 assert.equal(baseline.version,'1.4.0');assert.equal(candidate.version,expected.version);
 assert.match(baseline.fullScanDigest,/^[0-9a-f]{64}$/);assert.equal(candidate.fullScanDigest,baseline.fullScanDigest);
 for(const m of [baseline,candidate]){
  assert.equal(m.fullItems,10000);assert.equal(m.incrementalItems,1);
  assert.equal(m.full.samples.length,5);assert.equal(m.incremental.samples.length,5);
  assert.ok(m.full.samples.every(x=>elapsed(x,Number.MAX_SAFE_INTEGER)));
  assert.equal(m.full.p95Ms,Math.max(...m.full.samples));
  assert.ok(integer(m.peakLstat,1));assert.equal(m.scopedIndex.unrelatedCachedRecords,30000);
  assert.equal(m.scopedIndex.repeats.length,4);
  for(const row of [m.scopedIndex.first,...m.scopedIndex.repeats]){
   assert.equal(row.groups,1);assert.equal(row.issues,0);assert.ok(integer(row.sqlRows,0));
  }
 }
 assert.ok(elapsed(candidate.full.p95Ms,30000));assert.ok(integer(candidate.peakLstat,1,16));
 assert.ok(candidate.scopedIndex.repeats.every(r=>integer(r.sqlRows,0,10)));
 assert.equal(perf.raw.full.length,10);assert.equal(perf.raw.incremental.length,10);
 for(const m of [baseline,candidate]){
  const raw=perf.raw.full.filter(x=>x.version===m.version),inc=perf.raw.incremental.filter(x=>x.version===m.version);
  assert.equal(raw.length,5);assert.equal(inc.length,5);
  assert.ok(raw.every(x=>x.items===10000&&x.digest===m.fullScanDigest&&integer(x.peak,1)));
  assert.ok(inc.every(x=>x.items===1));
  assert.deepEqual(raw.map(x=>x.ms),m.full.samples);
  assert.deepEqual(inc.map(x=>x.ms),m.incremental.samples);
 }
 return {commit:expected.commit,runId:expected.runId,seconds:soak.elapsedSeconds,transactions:soak.actions,scanP95Ms:candidate.full.p95Ms};
}
module.exports={validate};
if(require.main===module){
 const dir=path.resolve(process.argv[2]||'release-evidence');
 const root=path.resolve(__dirname,'..'),read=name=>JSON.parse(fs.readFileSync(path.join(dir,name),'utf8'));
 const result=validate(read('integrated-soak-report.json'),read('performance-compare.json'),{commit:process.env.GITHUB_SHA,runId:process.env.GITHUB_RUN_ID,version:JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')).version,node:fs.readFileSync(path.join(root,'.nvmrc'),'utf8').trim()});
 console.log('SAME RUN RELEASE EVIDENCE',JSON.stringify(result));
}
