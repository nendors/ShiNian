'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
test('published parity matrix contains each of its 72 promised acceptance IDs exactly once',()=>{
  const md=fs.readFileSync(path.join(__dirname,'../../docs/HAZEL_FULL_PARITY_2_0.md'),'utf8');
  const actual=[...md.matchAll(/^\| ([CXM]\d{2}) \| ([^|\n]+) \| ([^|\n]+) \| ([^|\n]+) \|$/gm)].map(m=>m[1]);
  const expected=[['C',21],['X',31],['M',20]].flatMap(([prefix,count])=>Array.from({length:count},(_,i)=>prefix+String(i+1).padStart(2,'0')));
  assert.equal(new Set(actual).size,actual.length,'duplicate acceptance ID');
  assert.deepEqual(actual,expected,'the checklist may not silently lose rows during a documentation cleanup');
});
