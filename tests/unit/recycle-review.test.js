'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),{normalize,parseOptions,reviewRecycle}=require('../../src/main/recycle-review');
const now=Date.UTC(2026,11,25,12);
const date=days=>new Date(now-days*86400000).toISOString();
const base={totalBytes:'100000000',totalCount:'4',beforeBytes:'100000000',beforeCount:'4',shellCount:4,rows:[{name:'old.txt',from:'C:\\private',deleted:date(60),size:'2000'},{name:'unknown.txt',deleted:'not a date',size:'3000'},{name:'recent',deleted:date(1),size:'4000'},{name:'old-folder',deleted:date(31),size:null,directory:true}]};
test('recycle review uses OS deletion timestamp only, unknown dates not candidates, unknown folder size not false zero',()=>{
 const r=normalize(base,{days:30,limitGB:1},now);assert.equal(r.complete,true);assert.equal(r.overLimit,false);assert.equal(r.unknownCount,1);assert.equal(r.unknownOldSize,1);assert.equal(r.knownOldBytes,2000);assert.deepEqual(r.candidates.map(x=>x.name),['old.txt','old-folder']);assert.equal(r.candidates[1].bytes,null);
});
test('recycle review cannot claim full list if changed or truncated; rejects unknown/bogus totals and threshold',()=>{
 const r=normalize({...base,totalCount:'5000',shellCount:5000,beforeCount:'4999',totalBytes:'10000000000'},{days:30,limitGB:1},now);assert.equal(r.complete,false);assert.equal(r.changed,true);assert.equal(r.overLimit,true);
 assert.throws(()=>normalize({...base,totalBytes:'-1'},{days:30,limitGB:1},now),/无效/);assert.throws(()=>parseOptions({days:0,limitGB:1}),/无效/);assert.throws(()=>parseOptions({days:30,limitGB:Infinity}),/无效/);
 const weird=normalize({...base,rows:[{name:'excess',deleted:date(60),size:'9007199254740991'}]},{days:30,limitGB:1},now);assert.equal(weird.knownOldBytes,null);
});
test('actual Windows or macOS native trash review is read-only; Mac never fabricates deletion dates',{skip:process.platform==='linux'},async()=>{
 const r=await reviewRecycle({days:30,limitGB:5});if(process.platform==='win32'){assert.equal(r.supported,true);assert.ok(Number.isSafeInteger(r.totalCount)&&Number.isSafeInteger(r.totalBytes));assert.ok(r.scanned<=2000);assert.ok(r.candidates.every(x=>x.older&&x.deleted));}else if(r.supported){assert.equal(r.dateEvidence,'unavailable');assert.equal(r.unknownCount,r.scanned);assert.deepEqual(r.candidates,[]);assert.ok(r.totalBytes===null||Number.isSafeInteger(r.totalBytes));}else assert.ok(r.reason);
});
