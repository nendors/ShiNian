'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const type=require('../../src/main/mac-registered-type'),{lstatExact}=require('../../src/main/exact-stat'),{proofOf}=require('../../src/main/recovery-format'),{evaluateRuleConditions:evaluate,validateRuleConditions,evaluateOrderedRules}=require('../../src/main/rule-sources');
const value={identifier:'public.image',match:'conforms'},rule=(v=value,op='all',action='copy')=>({id:'registered',name:'registered type',enabled:true,action,conditionVersion:2,conditionTree:{type:'group',op,children:[{type:'condition',key:'macDeclaredType',value:v}]}});
async function fixture(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-registered-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));return root;}
test('registered type syntax, exact/hierarchy semantics and no direct deletion',()=>{
 assert.ok(type.validRule(value));assert.ok(type.validRule({identifier:'com.adobe.pdf',match:'exact'}));
 for(const v of [{identifier:'dyn.adb',match:'exact'},{identifier:'../foo',match:'exact'},{identifier:'public.image',match:'contains'},{identifier:'public..image',match:'exact'},{identifier:'public.image\n',match:'exact'}]){assert.equal(!!type.validRule(v),false);assert.throws(()=>validateRuleConditions(rule(v)),/高级条件参数无效/);}
 assert.throws(()=>validateRuleConditions(rule(value,'all','trash')),/不允许直接触发回收站/);
 assert.equal(type.extension('/tmp/fixture.JPG'),'jpg');assert.throws(()=>type.extension('/tmp/README'),/没有可判定/);assert.throws(()=>type.extension('/tmp/.hidden'),/没有可判定/);
 assert.deepEqual(type.parseReceipt('public.jpeg|1\n'),{identifier:'public.jpeg',matches:true});assert.deepEqual(type.parseReceipt('public.jpeg|0'),{identifier:'public.jpeg',matches:false});assert.throws(()=>type.parseReceipt('dyn.private|1'),/回执/);assert.throws(()=>type.parseReceipt('public.image|1\nleak'),/回执/);
});
test('unsupported platform makes registered type UNKNOWN even under NONE and blocks later rules', {skip:process.platform==='darwin'},async t=>{
 const root=await fixture(t),file=path.join(root,'registered.jpg');await fs.writeFile(file,'not actual image');
 const st=await lstatExact(file);await assert.rejects(type.read(file,value,proofOf(st)),/真实macOS/);
 const result=await evaluateOrderedRules([rule(value,'none'),{id:'later',name:'later',enabled:true,action:'copy'}],file,st);assert.equal(result.winner,null);assert.equal(result.evidence.blocked,true);assert.equal(result.error.code,'RULE_METADATA_UNAVAILABLE');assert.equal(await fs.readFile(file,'utf8'),'not actual image');
});
test('native macOS declared JPEG matches image hierarchy and exact type, not real content; dynamic, wrong and stale refuse', {skip:process.platform!=='darwin'},async t=>{
 const root=await fixture(t),file=path.join(root,'fixture.JPG'),other=path.join(root,'fixture.txt'),unknown=path.join(root,'file.shinian-unregistered-9f7a2');
 await fs.writeFile(file,'not an actual jpeg');await fs.writeFile(other,'other');await fs.writeFile(unknown,'unknown');
 let st=await lstatExact(file),proof=proofOf(st);
 assert.deepEqual(await type.read(file,value,proof),{identifier:'public.jpeg',matches:true});
 assert.deepEqual(await type.read(file,{identifier:'public.image',match:'exact'},proof),{identifier:'public.jpeg',matches:false});
 assert.deepEqual(await type.read(file,{identifier:'public.jpeg',match:'exact'},proof),{identifier:'public.jpeg',matches:true});
 assert.equal((await evaluate(rule(),file,st)).matched,true);assert.equal((await evaluate(rule(),other,await lstatExact(other))).matched,false);
 const rawRule={...rule(),conditionTree:{type:'group',op:'all',children:[...rule().conditionTree.children,{type:'condition',key:'fileKind',value:'jpeg'}]}};
 const blocked=await evaluateOrderedRules([rawRule,{id:'later',enabled:true,action:'copy'}],file,st);assert.equal(blocked.winner,null);assert.equal(blocked.evidence.blocked,true);
 await assert.rejects(type.read(file,{identifier:'com.shinian.unregisteredtype.9f7a2',match:'exact'},proof),/未登记/);
 await assert.rejects(type.read(unknown,value,proofOf(await lstatExact(unknown))),/未登记/);
 const none=await evaluateOrderedRules([rule(value,'none'),{id:'later',enabled:true,action:'copy'}],unknown,await lstatExact(unknown));assert.equal(none.winner,null);assert.equal(none.evidence.blocked,true);
 const same=await fs.readFile(file);await fs.rename(file,file+'.old');await fs.writeFile(file,same);await assert.rejects(type.read(file,value,proof),/原修订已变化/);assert.equal(await fs.readFile(file,'utf8'),'not an actual jpeg');
});
