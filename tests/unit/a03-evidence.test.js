'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{validateManifest,inspectLog}=require('../../scripts/audit-a03-evidence.cjs');
test('A03 curated distinct real fault cases resolve to exact test declarations',()=>{
 const rows=validateManifest();assert.ok(rows.length>=50);
 assert.throws(()=>validateManifest([...rows,rows[0]]),/duplicate/);
 assert.throws(()=>validateManifest(rows,()=>''),/absent/);
});
test('A03 report refuses missing, duplicate, skipped, failed and incomplete evidence',()=>{
 const rows=validateManifest(),lines=rows.map(({name})=>'✔ '+name+' (1.23ms)'),suffix=['ℹ fail 0','ℹ cancelled 0'],audit=l=>inspectLog(l.join('\n'),rows);
 assert.equal(audit([...lines,...suffix]).passed,rows.length);assert.ok(audit([...lines,...suffix]).ok);
 assert.equal(audit([...lines.slice(1),...suffix]).unverified[0].status,'missing');
 assert.equal(audit([...lines,lines[0],...suffix]).unverified[0].status,'ambiguous');
 assert.equal(audit(['﹣ '+rows[0].name+' (1ms) # SKIP',...lines.slice(1),...suffix]).unverified[0].status,'not-passed');
 assert.equal(audit(['✖ '+rows[0].name+' (1ms)',...lines.slice(1),...suffix]).ok,false);
 assert.equal(audit([...lines,'ℹ fail 1','ℹ cancelled 0']).ok,false);
 assert.equal(audit(lines).ok,false);
 assert.ok(audit([...lines,...suffix].map(l=>'2026-12-26T18:00:00.123Z '+l)).ok);
});
