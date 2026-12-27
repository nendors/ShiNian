'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const mime=require('../../src/main/windows-registered-mime'),{lstatExact}=require('../../src/main/exact-stat'),{proofOf}=require('../../src/main/recovery-format'),{evaluateRuleConditions:evaluate,validateRuleConditions,evaluateOrderedRules}=require('../../src/main/rule-sources');
const value={mime:'text/*'},rule=(v=value,op='all',action='copy')=>({id:'mime-registered',name:'registered MIME',enabled:true,action,conditionVersion:2,conditionTree:{type:'group',op,children:[{type:'condition',key:'windowsDeclaredMime',value:v}]}});
const output='\r\nHKEY_CLASSES_ROOT\\.txt\r\n    Content Type    REG_SZ    text/plain\r\n';
async function fixture(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-registered-mime-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));return root;}
test('MIME registration parser accepts only named single REG_SZ from exact key; family matching and trash refusal',()=>{
 assert.equal(mime.parseReceipt(output,'txt'),'text/plain');assert.equal(mime.parseReceipt(output.replace('text/plain','TEXT/PLAIN'),'txt'),'text/plain');
 assert.equal(mime.matches('text/plain',value),true);assert.equal(mime.matches('text/plain',{mime:'text/plain'}),true);assert.equal(mime.matches('text/plain',{mime:'image/*'}),false);
 for(const x of [output.replace('REG_SZ','REG_EXPAND_SZ'),output.replace('text/plain','text/plain; charset=utf-8'),output.replace('text/plain','text/*'),output+'\r\n    Content Type    REG_SZ    text/html',output.replace('.txt','.pdf'),''])assert.throws(()=>mime.parseReceipt(x,'txt'),/登记/);
 for(const v of [{mime:'*/*'},{mime:'text/*abc'},{mime:'text/plain; charset=x'},{mime:'../foo'},{mime:'image/jpeg\n'},{mime:12}]){assert.equal(!!mime.validRule(v),false);assert.throws(()=>validateRuleConditions(rule(v)),/高级条件参数无效/);}
 assert.throws(()=>validateRuleConditions(rule(value,'all','trash')),/不允许直接触发回收站/);
});
test('unsupported Windows registry provider is unknown, even with NONE; later matching does not override', {skip:process.platform==='win32'},async t=>{
 const root=await fixture(t),file=path.join(root,'fixture.txt');await fs.writeFile(file,'synthetic fixture');
 const st=await lstatExact(file);await assert.rejects(mime.read(file,value,proofOf(st)),/真实Windows/);
 const result=await evaluateOrderedRules([rule(value,'none'),{id:'later',name:'later',enabled:true,action:'copy'}],file,st);assert.equal(result.winner,null);assert.equal(result.evidence.blocked,true);assert.equal(result.error.code,'RULE_METADATA_UNAVAILABLE');
});
test('native Windows stock txt MIME registry exact and family query, unknown and stale revision refusal without registry writes',{skip:process.platform!=='win32'},async t=>{
 const root=await fixture(t),file=path.join(root,'synthetic.txt'),unknown=path.join(root,'fixture.shinian-unregistered-9f7a2');await fs.writeFile(file,'synthetic data only');await fs.writeFile(unknown,'unknown');
 const st=await lstatExact(file),proof=proofOf(st);
 assert.deepEqual(await mime.read(file,value,proof),{mime:'text/plain',matches:true});assert.deepEqual(await mime.read(file,{mime:'text/plain'},proof),{mime:'text/plain',matches:true});assert.deepEqual(await mime.read(file,{mime:'image/*'},proof),{mime:'text/plain',matches:false});
 assert.equal((await evaluate(rule(),file,st)).matched,true);
 await assert.rejects(mime.read(unknown,value,proofOf(await lstatExact(unknown))),/登记MIME/);
 const none=await evaluateOrderedRules([rule(value,'none'),{id:'later',enabled:true,action:'copy'}],unknown,await lstatExact(unknown));assert.equal(none.winner,null);assert.equal(none.evidence.blocked,true);
 const b=await fs.readFile(file);await fs.rename(file,file+'.prior');await fs.writeFile(file,b);await assert.rejects(mime.read(file,value,proof),/原修订已变化/);
 assert.deepEqual(await fs.readFile(file),b);assert.deepEqual(await fs.readFile(file+'.prior'),b);
});
