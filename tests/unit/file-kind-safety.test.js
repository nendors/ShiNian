'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),disk=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {gzipSync}=require('node:zlib'),{sniffKind,identify}=require('../../src/main/file-kind'),{lstatExact}=require('../../src/main/exact-stat'),{ruleMetadata}=require('../../src/main/dates'),{evaluateRuleConditions,evaluateOrderedRules,validateRuleConditions}=require('../../src/main/rule-sources');
const leaf=value=>({type:'condition',key:'fileKind',value});
const rule=(value,op='all')=>({id:'kind-proof',name:'kind proof',action:'copy',enabled:true,conditionVersion:2,conditionTree:{type:'group',op,children:[leaf(value)]}});
async function root(t){const dir=await disk.realpath(await disk.mkdtemp(path.join(os.tmpdir(),'shinian-kind-proof-')));t.after(()=>disk.rm(dir,{recursive:true,force:true,maxRetries:4,retryDelay:80}));return dir;}
const samples={wav:Buffer.from('524946462400000057415645','hex'),flac:Buffer.from('664c614300000022','hex'),'7z':Buffer.from('377abcaf271c0004','hex'),rar:Buffer.from('526172211a070100','hex'),gzip:gzipSync(Buffer.from('synthetic ordinary text')),xz:Buffer.from('fd377a585a000004','hex')};
test('bounded file kind recognizes archive and audio signatures without extensions or decoding',async t=>{
 const d=await root(t);for(const [kind,bytes] of Object.entries(samples)){const file=path.join(d,kind+'.bin');await disk.writeFile(file,bytes);const stat=await lstatExact(file);assert.equal(identify(bytes),kind);assert.equal(await sniffKind(file,stat),kind);assert.equal((await evaluateRuleConditions(rule(kind),file,ruleMetadata(stat,{},false))).matched,true);assert.deepEqual(await disk.readFile(file),bytes);}
 assert.equal(identify(Buffer.from('526172211a0700','hex')),'rar');assert.equal(identify(Buffer.from('526172211a0701','hex')),'unknown');assert.equal(identify(Buffer.from('1f8b07','hex')),'unknown');assert.equal(identify(Buffer.from('524946460000000041564920','hex')),'unknown');
});
test('unknown file header is not a negative proof and cannot fall through to a trash rule',async t=>{
 const d=await root(t),file=path.join(d,'unrecognized.pdf');await disk.writeFile(file,'ordinary unrecognized bytes');const stat=ruleMetadata(await lstatExact(file),{},false);
 for(const op of ['all','none']){const result=await evaluateOrderedRules([rule('pdf',op),{id:'fallback',enabled:true,action:'trash',kind:'file'}],file,stat);assert.equal(result.winner,null);assert.equal(result.evidence.blocked,true);assert.equal(result.error.code,'RULE_METADATA_UNAVAILABLE');}
 assert.throws(()=>validateRuleConditions({...rule('pdf'),action:'trash'}),/不允许直接触发回收站/);assert.equal(await disk.readFile(file,'utf8'),'ordinary unrecognized bytes');
});
test('file type rule binds exact source revision across time projection and refuses replaced source',async t=>{
 const d=await root(t),file=path.join(d,'original.bin'),replacement=path.join(d,'replacement.bin');await disk.writeFile(file,samples.gzip);const stat=await lstatExact(file),meta=ruleMetadata(stat,{modified:'2000-01-01T00:00:00Z'},true);assert.equal((await evaluateRuleConditions(rule('gzip'),file,meta)).matched,true);assert.equal((await evaluateRuleConditions(rule('rar'),file,meta)).matched,false);
 await disk.writeFile(replacement,samples.gzip);await disk.rename(file,path.join(d,'kept-original.bin'));await disk.rename(replacement,file);await assert.rejects(sniffKind(file,stat));const blocked=await evaluateOrderedRules([rule('gzip'),{id:'fallback',enabled:true,action:'trash'}],file,meta);assert.equal(blocked.winner,null);assert.equal(blocked.evidence.blocked,true);assert.deepEqual(await disk.readFile(file),samples.gzip);
});
