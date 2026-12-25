'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),p=require('../../src/main/custom-predicate');
const data={name:'Report 2026.pdf',baseName:'Report 2026',extension:'.pdf',kind:'file',sizeBytes:102400,modifiedAgeDays:5,createdAgeDays:30,depth:2,readonly:false,hour:10,weekday:1};
const evaluate=e=>p.evaluate(e,k=>data[k]);
test('typed user predicates support arithmetic, logical precedence, metadata and safe string transformations',()=>{
 assert.equal(evaluate('kind == "file" && sizeBytes / 1024 >= 100 && startsWith(lower(name), "report")'),true);
 assert.equal(evaluate('modifiedAgeDays < 2 || depth == 2 && !readonly'),true);
 assert.equal(evaluate('extension === ".png" || len(baseName) < 5'),false);
 assert.equal(evaluate('round(sizeBytes/1000)==102 && weekday==1'),true);
 assert.equal(evaluate('contains(name, "2026") && endsWith(name, ".pdf")'),true);
});
test('read-only predicate short circuits unavailable metadata and otherwise refuses unknown or invalid runtime values',()=>{
 let calls=[];assert.equal(p.evaluate('kind == "folder" || sizeBytes>0',k=>{calls.push(k);return k==='kind'?'folder':undefined;}),true);assert.deepEqual(calls,['kind']);
 assert.throws(()=>p.evaluate('createdAgeDays>3',()=>undefined),/证据不可用/);
 assert.throws(()=>evaluate('sizeBytes/0>1'),/算术结果无效/);
 assert.equal(evaluate('false && sizeBytes/0>1'),false);
});
test('typed predicate parser rejects arbitrary script, property access, assignment, type coercion and excessive complexity',()=>{
 for(const e of ['process.exit()','require("fs")','name.constructor','name["length"]','globalThis','name="x"','sizeBytes + "2" > 3','1','readonly < false','contains(name)','name == 1','eval("true")','true; true','true || '+('('.repeat(20))+'true'+')'.repeat(20),'x'.repeat(513)])assert.throws(()=>p.compile(e),{code:'PREDICATE_INVALID'},e);
 assert.equal(p.evaluate('contains("归档\\u901a知","通知")',()=>null),true);
});
test('custom predicate is integrated with real rule-tree validation and actual metadata, unknown errors block later rules',async t=>{
 const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),{evaluateOrderedRules,validateRuleRegex}=require('../../src/main/rule-sources'),{lstatExact}=require('../../src/main/exact-stat');
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-predicate-')),file=path.join(root,'Report_2026.pdf');t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));await fs.writeFile(file,Buffer.alloc(2048,65));const stat=await lstatExact(file);
 const rule={id:'first',name:'predicate',action:'copy',enabled:true,sources:[root],conditionVersion:2,conditionTree:{type:'group',op:'all',children:[{type:'condition',key:'customPredicate',value:'kind == "file" && sizeBytes / 1024 >= 2 && startsWith(lower(name),"report")'}]}};
 assert.equal(validateRuleRegex(rule),rule);const fallback={id:'later',name:'later',action:'move',enabled:true,sources:[root],kind:'file'};
 let r=await evaluateOrderedRules([rule,fallback],file,stat);assert.equal(r.winner.id,'first');assert.equal(r.evidence.rules[0].checks.find(x=>x.key==='customPredicate').passed,true);
 assert.throws(()=>validateRuleRegex({...rule,action:'trash'}),/不允许直接触发回收站/);
 rule.conditionTree.children[0].value='createdAgeDays >= 1';r=await evaluateOrderedRules([rule,fallback],file,{...stat,type:'file',birthtimeMs:0});assert.ok(r.error);assert.equal(r.winner,null);assert.equal(r.evidence.rules[1].status,'not-evaluated');
 rule.conditionTree.children[0].value='process.exit()';assert.throws(()=>validateRuleRegex(rule),{code:'RULE_SCHEMA_INVALID'});
});
