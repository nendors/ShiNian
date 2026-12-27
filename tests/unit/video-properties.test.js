'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {parseVideo,readProperties}=require('../../src/main/video-properties'),{lstatExact}=require('../../src/main/exact-stat'),{ruleMetadata}=require('../../src/main/dates'),{evaluateRuleConditions,evaluateOrderedRules,validateRuleConditions,metadataDecision}=require('../../src/main/rule-sources');
const fixture=require('../fixtures/synthetic-media.cjs'),solid=fixture['solid.mp4'];
const find=(b,s)=>b.indexOf(Buffer.from(s,'latin1'))-4;
const leaf=(axis='durationMs',op='eq',value=200)=>({type:'condition',key:'videoProperty',value:{axis,op,value}});
const rule=(...children)=>({id:'video-props',name:'video props',enabled:true,action:'copy',conditionVersion:2,conditionTree:{type:'group',op:'all',children}});
async function root(t){const d=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'shinian-video-properties-')));t.after(()=>fs.rm(d,{recursive:true,force:true,maxRetries:5,retryDelay:100}));return d;}
test('independently encoded original video reports declared movie duration and single track size without reading mdat data',async t=>{
 const expected={format:'iso-video',durationMs:200,width:16,height:16,decoded:false};
 const d=await root(t),file=path.join(d,'video.bin');await fs.writeFile(file,solid);
 assert.deepEqual(await readProperties(file,await lstatExact(file)),expected);assert.deepEqual(await fs.readFile(file),solid);
 const reads=[];assert.deepEqual(await parseVideo(async(o,n)=>{reads.push([o,n]);return solid.subarray(o,o+n)},solid.length),expected);
 const mdat=find(solid,'mdat'),end=mdat+solid.readUInt32BE(mdat);assert.ok(reads.every(([o,n])=>o+n<=mdat+8||o>=end),'never reads media payload');
});
test('ISO audio-only, fragmented, duplicate or conflicting track metadata and corrupt lengths are unknown',async()=>{
 const change=(f)=>{const c=Buffer.from(solid);f(c);return c},moov=find(solid,'moov'),trak=find(solid,'trak'),tkhd=find(solid,'tkhd'),mvhd=find(solid,'mvhd'),mdat=find(solid,'mdat'),trackLen=solid.readUInt32BE(trak);
 const extraTrack=Buffer.from(solid.subarray(trak,trak+trackLen));extraTrack.writeUInt32BE(2,find(extraTrack,'tkhd')+8+12);
 const second=Buffer.concat([solid.subarray(0,moov+solid.readUInt32BE(moov)),extraTrack,solid.subarray(moov+solid.readUInt32BE(moov))]);second.writeUInt32BE(solid.readUInt32BE(moov)+trackLen,moov);
 const bad=[fixture['silence.m4a'],solid.subarray(0,-1),second,change(b=>b.write('moof',mdat+4,'latin1')),change(b=>b.writeUInt32BE(0,mvhd+8+12)),change(b=>b.writeUInt32BE(0xffffffff,mvhd+8+16)),change(b=>b.writeUInt32BE(0,tkhd+8+76)),change(b=>b.writeUInt32BE(0x100001,tkhd+8+76)),change(b=>b.writeUInt32BE(1000000,moov)),change(b=>b.write('free',find(b,'ftyp')+4,'latin1'))];
 for(const bytes of bad)await assert.rejects(parseVideo(async(o,n)=>bytes.subarray(o,o+n),bytes.length),{code:'RULE_METADATA_UNAVAILABLE'});
});
test('real video worker uses original proof and bounds; audio-only or replacement blocks later rules rather than acting on unknown',async t=>{
 const d=await root(t),file=path.join(d,'sample.mp4');await fs.writeFile(file,solid);
 const actual=await lstatExact(file),meta=ruleMetadata(actual,{modified:'2000-01-01T00:00:00Z'},true);
 const r=rule(leaf(),leaf('width','gte',16),leaf('height','lte',16));
 assert.equal(metadataDecision(r,file,meta),'regex');assert.equal((await evaluateRuleConditions(r,file,meta)).matched,true);
 assert.equal((await evaluateRuleConditions(rule(leaf('width','eq',17)),file,meta)).matched,false);
 assert.throws(()=>validateRuleConditions({...r,action:'trash'}),/不允许直接触发回收站/);
 for(const bad of [leaf('notAnAxis'),leaf('height','gt'),leaf('width','eq',0),leaf('height','eq',65536)])assert.throws(()=>validateRuleConditions(rule(bad)),{code:'RULE_SCHEMA_INVALID'});
 await fs.writeFile(file,fixture['silence.m4a']);
 await assert.rejects(readProperties(file,actual),{code:'RULE_METADATA_UNAVAILABLE'});
 const none={...r,conditionTree:{type:'group',op:'none',children:[leaf()]}};
 for(const stat of [meta,ruleMetadata(await lstatExact(file),{},false)]){const blocked=await evaluateOrderedRules([none,{id:'fallback',enabled:true,action:'trash'}],file,stat);assert.equal(blocked.winner,null);assert.equal(blocked.evidence.blocked,true);}
});
