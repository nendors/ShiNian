'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),disk=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{createCanvas}=require('@napi-rs/canvas');
const {parseDimensions,readDimensions,MAX_PREFIX}=require('../../src/main/image-dimensions'),{lstatExact}=require('../../src/main/exact-stat'),{ruleMetadata}=require('../../src/main/dates'),{evaluateRuleConditions,evaluateOrderedRules,validateRuleConditions,metadataDecision}=require('../../src/main/rule-sources');
const leaf=(axis='width',op='gte',value=24)=>({type:'condition',key:'imageDimension',value:{axis,op,value}});
const rule=(...children)=>({id:'image-width',enabled:true,name:'image dimensions',action:'copy',conditionVersion:2,conditionTree:{type:'group',op:'all',children}});
const gif=Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7','base64');
function samples(){const c=createCanvas(24,13);c.getContext('2d').fillRect(0,0,24,13);return {png:c.toBuffer('image/png'),jpeg:c.toBuffer('image/jpeg'),webp:c.toBuffer('image/webp'),gif};}
const parse=b=>parseDimensions(b.subarray(0,MAX_PREFIX),b.length,b.subarray(-12));
async function root(t){const d=await disk.realpath(await disk.mkdtemp(path.join(os.tmpdir(),'shinian-dimensions-')));t.after(()=>disk.rm(d,{recursive:true,force:true,maxRetries:4,retryDelay:80}));return d;}
test('actual generated PNG JPEG WebP and GIF have verified encoded dimensions without decoding pixels',async t=>{
 const d=await root(t);
 for(const [ext,bytes] of Object.entries(samples())){
  const f=path.join(d,ext+'.bin');await disk.writeFile(f,bytes);const st=await lstatExact(f),result=await readDimensions(f,st);
  assert.deepEqual(result,{format:ext,width:ext==='gif'?1:24,height:ext==='gif'?1:13,decoded:false});
  assert.deepEqual(await disk.readFile(f),bytes);
 }
});
test('malformed, truncated, over-budget and non-image headers fail closed',()=>{
 const {png,jpeg,webp}=samples(),badPng=Buffer.from(png);badPng[16]^=1;
 const badWebp=Buffer.from(webp);badWebp[4]^=1;
 const badJpeg=Buffer.from(jpeg);badJpeg[badJpeg.length-1]=0;
 const far=Buffer.concat([jpeg.subarray(0,2),...Array.from({length:5},()=>{const seg=Buffer.alloc(65537);seg[0]=0xff;seg[1]=0xe1;seg.writeUInt16BE(65535,2);return seg;}),jpeg.subarray(2)]);
 for(const b of [Buffer.from('not an image'),badPng,png.subarray(0,33),badWebp,badJpeg,far,gif.subarray(0,-1)])assert.throws(()=>parse(b),{code:'RULE_METADATA_UNAVAILABLE'});
});
test('real condition worker accepts axis comparison and original proof even when preview projects dates',async t=>{
 const d=await root(t),f=path.join(d,'sample.png'),bytes=samples().png;await disk.writeFile(f,bytes);
 const actual=await lstatExact(f),stat=ruleMetadata(actual,{modified:'2000-01-01T00:00:00Z'},true);
 assert.equal(stat.ruleTimeProjected.mtime,true);
 const r=rule(leaf(),leaf('height','lte',13));assert.equal(metadataDecision(r,f,stat),'regex');
 const result=await evaluateRuleConditions(r,f,stat);assert.equal(result.matched,true);assert.ok(result.checks.some(x=>x.detail.includes('24 × 13')));
 assert.equal((await evaluateRuleConditions(rule(leaf('width','eq',25)),f,stat)).matched,false);
 assert.throws(()=>validateRuleConditions({...rule(leaf()),action:'trash'}),/不允许直接触发回收站/);
 for(const bad of [leaf('pixels'),leaf('height','gt'),leaf('height','eq',0)])assert.throws(()=>validateRuleConditions(rule(bad)),{code:'RULE_SCHEMA_INVALID'});
 const replacement=path.join(d,'replacement');await disk.writeFile(replacement,bytes);await disk.rename(replacement,f);
 const blocked=await evaluateOrderedRules([r,{id:'fallback',enabled:true,action:'trash'}],f,stat);assert.equal(blocked.winner,null);assert.equal(blocked.evidence.blocked,true);
});
test('unknown image header blocks fallback and negation rather than allowing an unverified destructive route',async t=>{
 const d=await root(t),f=path.join(d,'unknown.png');await disk.writeFile(f,'synthetic not an image');
 const st=await lstatExact(f),meta=ruleMetadata(st,{},false);
 const none={...rule(leaf()),conditionTree:{type:'group',op:'none',children:[leaf()]}};
 const result=await evaluateOrderedRules([none,{id:'fallback',enabled:true,action:'trash'}],f,meta);
 assert.equal(result.winner,null);assert.equal(result.evidence.blocked,true);assert.equal(result.error.code,'RULE_METADATA_UNAVAILABLE');
 assert.equal(await disk.readFile(f,'utf8'),'synthetic not an image');
});

test('actual rule preview and archive use identical image evidence, keep the source and block malformed fallback',async t=>{
 const d=await disk.realpath(await disk.mkdtemp(path.join(os.tmpdir(),'shinian-dimensions-pipeline-'))),source=path.join(d,'incoming'),protectedRoot=path.join(d,'protected'),destination=path.join(d,'archive');
 await disk.mkdir(source);await disk.mkdir(protectedRoot);await disk.mkdir(destination);
 const good=path.join(source,'sample.png'),bad=path.join(source,'bad.png'),protectedFile=path.join(protectedRoot,'protected.png'),bytes=samples().png;
 await disk.writeFile(good,bytes);await disk.writeFile(bad,'not a valid image');await disk.writeFile(protectedFile,bytes);
 const {ConfigStore}=require('../../src/main/config-store'),{DateNormalizer}=require('../../src/main/dates-service'),{DuplicateIndex}=require('../../src/main/duplicate-index-service'),{configureRecoveryRegistry}=require('../../src/main/recovery-registry'),state=require('../../src/main/rule-state');
 const store=new ConfigStore(path.join(d,'settings.json')),dates=new DateNormalizer(),index=new DuplicateIndex(path.join(d,'index.sqlite'));
 await store.load();configureRecoveryRegistry(path.join(d,'recoveries'));state.configureRuleState(path.join(d,'rule-state.sqlite'));
 t.after(async()=>{try{await dates.close();await index.close();await store.closeArchive();}finally{state.closeRuleState();await disk.rm(d,{recursive:true,force:true,maxRetries:5,retryDelay:100});}});
 Object.assign(store.config,{rules:[{...rule(leaf()),sources:[source,protectedRoot],destination,grouping:'year',conflictPolicy:'skip'},{id:'fallback',enabled:true,action:'trash',kind:'file',sources:[source]}],watches:[source,protectedRoot],destination,history:[],syncProtectedRoots:[protectedRoot],datePolicy:{enabled:false}});
 await store.save();
 const run=preview=>require('../../src/main/pipeline').processPathsNow({paths:[good,bad,protectedFile],rules:true,preview,configStore:store,dateNormalizer:dates,duplicateIndex:index,reportProgress:()=>{},currentTask:{id:'image-test',label:'isolated image dimensions'},broadcast:()=>{},trash:async()=>assert.fail('must not invoke fallback trash'),cloudCheck:async()=>new Set()});
 const pre=await run(true);assert.equal((await disk.readdir(destination)).length,0);assert.equal(pre.find(x=>x.source===good).ruleId,'image-width');assert.ok(pre.find(x=>x.source===bad).error);assert.ok(pre.find(x=>x.source===protectedFile).syncProtection);
 const saved=await run(false),goodResult=saved.find(x=>x.source===good);
 assert.ok(goodResult.target&&!goodResult.error);assert.deepEqual(await disk.readFile(goodResult.target),bytes);assert.deepEqual(await disk.readFile(good),bytes);
 assert.equal(await disk.readFile(bad,'utf8'),'not a valid image');assert.ok(saved.find(x=>x.source===bad).error);
 assert.deepEqual(await disk.readFile(protectedFile),bytes);assert.ok(saved.find(x=>x.source===protectedFile).syncProtection);
});

test('actual original BMP and classic single-page TIFF fixtures support dimensions without changing the separate file-kind rule',async t=>{
 const {bmp,tiff}=require('../fixtures/raster-dimensions.cjs'),{identify}=require('../../src/main/file-kind'),d=await root(t);
 const cases=[['bmp',bmp(24,13)],['bmp',bmp(24,13,{topDown:true,depth:32})],['tiff',tiff(24,13)],['tiff',tiff(24,13,{little:false,multiStrip:true})],['tiff',tiff(24,13,{ifd:2048})]];
 for(const [i,[format,bytes]] of cases.entries()){
  const f=path.join(d,i+'.bin');await disk.writeFile(f,bytes);const st=await lstatExact(f);
  assert.equal(identify(bytes.subarray(0,16)),'unknown','separate general signature policy unchanged');
  assert.deepEqual(await readDimensions(f,st),{format,width:24,height:13,decoded:false});
  const result=await evaluateRuleConditions(rule(leaf('height','eq',13)),f,ruleMetadata(st,{},false));
  assert.equal(result.matched,true);assert.ok(result.checks.some(x=>x.detail.includes('24 × 13')));assert.deepEqual(await disk.readFile(f),bytes);
 }
});

test('BMP and TIFF reject ambiguous pages, malformed offsets, duplicate dimensions and oversized header without decoding',()=>{
 const {bmp,tiff}=require('../fixtures/raster-dimensions.cjs');
 const change=(b,fn)=>{fn(b);return b;},end=8+2+9*12+4;
 const bad=[
  change(bmp(),b=>b.writeUInt32LE(0,2)),change(bmp(),b=>b.writeInt32LE(-1,18)),change(bmp(),b=>b.writeUInt32LE(53,10)),
  change(bmp(),b=>b.writeUInt32LE(1,30)),change(bmp(),b=>b.writeUInt32LE(1,34)),bmp().subarray(0,-1),
  change(tiff(),b=>b.writeUInt32LE(7,4)),change(tiff(),b=>b.writeUInt16LE(513,8)),change(tiff(),b=>b.writeUInt32LE(8,end-4)),
  change(tiff(),b=>b.writeUInt16LE(256,22)),change(tiff(),b=>b.writeUInt32LE(2,14)),
  change(tiff(),b=>b.writeUInt32LE(0,18)),change(tiff(),b=>b.writeUInt32LE(8,8+2+5*12+8)),
  change(tiff(),b=>b.writeUInt32LE(1000001,18)),change(tiff(),b=>b.writeUInt16LE(330,8+2+8*12)),
  change(tiff(24,13,{multiStrip:true}),b=>b.writeUInt32LE(end, end)),tiff(24,13,{ifd:MAX_PREFIX}),tiff().subarray(0,-1),
 ];
 for(const bytes of bad)assert.throws(()=>parse(bytes),{code:'RULE_METADATA_UNAVAILABLE'});
});
