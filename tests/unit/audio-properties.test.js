'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {readProperties,parseWave,parseFlac}=require('../../src/main/audio-properties'),{lstatExact}=require('../../src/main/exact-stat'),{ruleMetadata}=require('../../src/main/dates'),{evaluateRuleConditions,evaluateOrderedRules,validateRuleConditions,metadataDecision}=require('../../src/main/rule-sources');
const fixture=require('../fixtures/synthetic-media.cjs'),expected=format=>({format,sampleRate:8000,channels:1,bitDepth:16,durationMs:150,decoded:false});
const leaf=(axis='durationMs',op='eq',value=150)=>({type:'condition',key:'audioProperty',value:{axis,op,value}});
const rule=(...children)=>({id:'audio-props',name:'audio props',enabled:true,action:'copy',conditionVersion:2,conditionTree:{type:'group',op:'all',children}});
const parse=(b,fn)=>fn(async(o,n)=>{if(o+n>b.length)throw Error('out of range');return b.subarray(o,o+n)},b.length);
async function root(t){const d=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'shinian-audio-properties-')));t.after(()=>fs.rm(d,{recursive:true,force:true,maxRetries:5,retryDelay:100}));return d;}
test('independently encoded synthetic WAV and FLAC silence have the stated duration, sample rate, channels and depth without reading sample data',async t=>{
 const d=await root(t);
 for(const format of ['wav','flac']){
  const bytes=fixture['silence.'+format],file=path.join(d,format+'.bin');await fs.writeFile(file,bytes);
  assert.deepEqual(await readProperties(file,await lstatExact(file)),expected(format));assert.deepEqual(await fs.readFile(file),bytes);
  const data=bytes.indexOf(Buffer.from('data'),12)+8;
  const reads=[];await (format==='wav'?parseWave:parseFlac)(async(o,n)=>{reads.push([o,n]);return bytes.subarray(o,o+n)},bytes.length);
  assert.ok(reads.reduce((n,r)=>n+r[1],0)<256);
  if(format==='wav')assert.ok(reads.every(([o,n])=>o+n<=data),'no PCM data read');
 }
});
test('unknown, truncated, ambiguous or inconsistent audio container evidence cannot resolve a condition',async t=>{
 const wav=fixture['silence.wav'],flac=fixture['silence.flac'],change=(b,f)=>{const c=Buffer.from(b);f(c);return c};
 const badWave=[wav.subarray(0,-1),change(wav,b=>b.writeUInt32LE(0,4)),change(wav,b=>b.writeUInt16LE(6,32)),change(wav,b=>b.writeUInt32LE(0,28)),change(wav,b=>b.writeUInt16LE(0,22)),change(wav,b=>b.writeUInt32LE(3,b.indexOf(Buffer.from('data'),12)+4)),change(wav,b=>b[0]|=128)];
 const badFlac=[flac.subarray(0,42),change(flac,b=>b[4]=1),change(flac,b=>b[7]=33),change(flac,b=>{b[21]&=0xf0;b.fill(0,22,26)}),change(flac,b=>b.writeUInt16BE(0,8)),change(flac,b=>b[0]|=128)];
 for(const b of badWave)await assert.rejects(parse(b,parseWave),{code:'RULE_METADATA_UNAVAILABLE'});
 for(const b of badFlac)await assert.rejects(parse(b,parseFlac),{code:'RULE_METADATA_UNAVAILABLE'});
 const d=await root(t),file=path.join(d,'unknown.wav');await fs.writeFile(file,fixture['silence.mp3']);
 const st=ruleMetadata(await lstatExact(file),{},false),none={...rule(leaf()),conditionTree:{type:'group',op:'none',children:[leaf()]}};
 const result=await evaluateOrderedRules([none,{id:'fallback',enabled:true,action:'trash'}],file,st);assert.equal(result.winner,null);assert.equal(result.evidence.blocked,true);assert.deepEqual(await fs.readFile(file),fixture['silence.mp3']);
});
test('real worker uses original exact revision and all four numeric comparisons; no destructive rule or fallback on replacement',async t=>{
 const d=await root(t),file=path.join(d,'sample.wav');await fs.writeFile(file,fixture['silence.wav']);
 const original=await lstatExact(file),meta=ruleMetadata(original,{modified:'2000-01-01T00:00:00Z'},true);
 const r=rule(leaf(),leaf('sampleRate','gte',8000),leaf('channels','lte',1),leaf('bitDepth','eq',16));
 assert.equal(meta.ruleTimeProjected.mtime,true);assert.equal(metadataDecision(r,file,meta),'regex');
 const result=await evaluateRuleConditions(r,file,meta);assert.equal(result.matched,true);assert.ok(result.checks.some(x=>x.detail.includes('150ms')));
 assert.equal((await evaluateRuleConditions(rule(leaf('durationMs','gte',151)),file,meta)).matched,false);
 assert.throws(()=>validateRuleConditions({...r,action:'trash'}),/不允许直接触发回收站/);
 for(const bad of [leaf('notAnAxis'),leaf('durationMs','gt'),leaf('channels','eq',0),leaf('sampleRate','eq',1e10),leaf('bitDepth','eq',16.5)])assert.throws(()=>validateRuleConditions(rule(bad)),{code:'RULE_SCHEMA_INVALID'});
 await fs.writeFile(file,fixture['silence.flac']);
 await assert.rejects(readProperties(file,original),{code:'RULE_METADATA_UNAVAILABLE'});
 const blocked=await evaluateOrderedRules([r,{id:'fallback',enabled:true,action:'trash'}],file,meta);assert.equal(blocked.winner,null);assert.equal(blocked.evidence.blocked,true);
});
