'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{validate}=require('../../scripts/validate-release-evidence.cjs');
const expected={commit:'1'.repeat(40),runId:'12345',version:'2.0.0',node:'26.15.1'};
function fixture(){
 const identity={commit:expected.commit,runId:expected.runId,node:'v'+expected.node,platform:'win32'},digest='2'.repeat(64);
 const soak={...identity,mode:'acceptance',result:'PASS_INTEGRATED_TWO_HOUR',elapsedSeconds:7201,initialFiles:10000,initialMs:500,errors:0,rounds:120,restarts:11,polls:2380,actions:480,duplicates:120,mutations:120,registeredTypeProvider:'windowsDeclaredMime',registeredTypeRounds:120,history:480,outputs:960,monitored:10120,ruleState:{present:10120,successes:480}};
 const metrics=['1.4.0',expected.version].map(version=>{const row={groups:1,issues:0,sqlRows:1};return {version,fullScanDigest:digest,fullItems:10000,incrementalItems:1,peakLstat:16,full:{samples:[400,410,420,430,440],p95Ms:440},incremental:{samples:[2,3,4,5,6]},scopedIndex:{unrelatedCachedRecords:30000,first:{...row},repeats:Array.from({length:4},()=>({...row}))}};});
 const raw={full:metrics.flatMap(m=>m.full.samples.map(ms=>({version:m.version,ms,items:10000,peak:16,digest}))),incremental:metrics.flatMap(m=>m.incremental.samples.map(ms=>({version:m.version,ms,items:1})))};
 return {soak,perf:{...identity,arch:'x64',seed:20261225,metrics,raw}};
}
test('release evidence validator accepts only complete same-commit report structure (synthetic validator fixture, not actual approval)',()=>{const {soak,perf}=fixture();assert.equal(validate(soak,perf,expected).transactions,480);});
test('bad release evidence is fail-closed: previous commit/run, rehearsal, short run, data mismatch and performance budget',()=>{
 const cases=[s=>s.soak.commit='3'.repeat(40),s=>s.perf.runId='9',s=>s.soak.mode='rehearsal',s=>s.soak.elapsedSeconds=7199,s=>s.soak.registeredTypeRounds=119,s=>s.soak.registeredTypeProvider='linuxDeclaredMime',s=>s.soak.outputs=959,s=>s.soak.ruleState.present=10,s=>s.perf.metrics[1].fullScanDigest='3'.repeat(64),s=>s.perf.metrics[1].peakLstat=17,s=>s.perf.metrics[1].scopedIndex.repeats[0].sqlRows=11,s=>s.perf.raw.full.pop(),s=>s.perf.metrics[1].full.p95Ms=10000,s=>s.soak.errors=1];
 for(const change of cases){const s=fixture();change(s);assert.throws(()=>validate(s.soak,s.perf,expected));}
});
