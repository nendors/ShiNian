'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const m=require('../../src/main/linux-registered-mime'),{lstatExact}=require('../../src/main/exact-stat'),{proofOf}=require('../../src/main/recovery-format'),{evaluateRuleConditions:evaluate,validateRuleConditions,evaluateOrderedRules}=require('../../src/main/rule-sources');
const value={mime:'text/*'},rule=(v=value,op='all',action='copy')=>({id:'linux-reg-mime',name:'linux MIME',enabled:true,action,conditionVersion:2,conditionTree:{type:'group',op,children:[{type:'condition',key:'linuxDeclaredMime',value:v}]}});
async function fixture(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-linux-regmime-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));return root;}
const db=lines=>m.parseGlobs(Buffer.from(lines.join('\n')+'\n'));
test('Linux globs2 simple suffix weights, case-sensitive rows and same-MIME duplicates; tied different MIME and malformed rows unknown',()=>{
 const d=db(['# system fixture','10:text/plain:*.txt','80:text/plain:*.TXT','80:text/plain:*.txt','20:application/x-low:*.txt','50:text/x-c:*.c','90:text/x-upper:*.C:cs','80:application/x-one:*.amb','80:application/x-two:*.amb','50:text/plain:*.flag:future','99:text/plain:*.bad','101:text/html:*.bad','50:application/x-compressed:*.tar.gz','50:application/gzip:*.gz']);
 assert.deepEqual(m.select(d,'TXT'),{mime:'text/plain',weight:80});assert.deepEqual(m.select(d,'C'),{mime:'text/x-upper',weight:90});assert.deepEqual(m.select(d,'c'),{mime:'text/x-c',weight:50});assert.deepEqual(m.select(d,'gz'),{mime:'application/gzip',weight:50});
 for(const raw of ['amb','flag','bad','neverregistered','tar.gz','',123])assert.throws(()=>m.select(d,raw),/Linux系统登记MIME/);
 assert.throws(()=>m.parseGlobs(Buffer.from([255,254])),/编码错误/);assert.throws(()=>m.parseGlobs(Buffer.alloc(2*1024*1024+1)),/超过限制/);
 assert.throws(()=>validateRuleConditions(rule(value,'all','trash')),/不允许直接触发回收站/);assert.throws(()=>validateRuleConditions(rule({mime:'*/*'})),/高级条件参数无效/);
});
test('Linux registration on another platform fails closed under NONE and cannot cascade to later rule',{skip:process.platform==='linux'},async t=>{
 const root=await fixture(t),file=path.join(root,'fixture.txt');await fs.writeFile(file,'synthetic');
 const st=await lstatExact(file);await assert.rejects(m.read(file,value,proofOf(st)),/真实Linux/);
 const v=await evaluateOrderedRules([rule(value,'none'),{id:'later',enabled:true,action:'copy'}],file,st);assert.equal(v.winner,null);assert.equal(v.evidence.blocked,true);assert.equal(v.error.code,'RULE_METADATA_UNAVAILABLE');
});
test('real Linux system globs2 registration exact/family, unknown and stale refuse without opening source body',{skip:process.platform!=='linux'},async t=>{
 const root=await fixture(t),file=path.join(root,'synthetic.TXT'),unknown=path.join(root,'unknown.shinian-unregistered-9f7a2'),bytes=Buffer.from('%PDF-1.4 synthetic not a real PDF');
 await fs.writeFile(file,bytes);await fs.writeFile(unknown,'unknown');
 const st=await lstatExact(file),proof=proofOf(st),got=await m.read(file,value,proof);
 assert.equal(got.mime,'text/plain');assert.equal(got.matches,true);assert.ok(Number.isInteger(got.weight));
 assert.equal((await m.read(file,{mime:'text/plain'},proof)).matches,true);assert.equal((await m.read(file,{mime:'image/*'},proof)).matches,false);
 assert.equal((await evaluate(rule(),file,st)).matched,true);
 await assert.rejects(m.read(unknown,value,proofOf(await lstatExact(unknown))),/缺少简单扩展名/);
 const v=await evaluateOrderedRules([rule(value,'none'),{id:'later',enabled:true,action:'copy'}],unknown,await lstatExact(unknown));assert.equal(v.winner,null);assert.equal(v.evidence.blocked,true);
 await fs.rename(file,file+'.prior');await fs.writeFile(file,bytes);await assert.rejects(m.read(file,value,proof),/原修订已变化/);assert.deepEqual(await fs.readFile(file),bytes);assert.deepEqual(await fs.readFile(file+'.prior'),bytes);
});
