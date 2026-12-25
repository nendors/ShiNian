'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {snapshotScript,runJavaScript,MAX_SCRIPT}=require('../../src/main/javascript-action');
async function fixture(t,ext='.mjs'){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-js-')),script=path.join(root,'local script'+ext),marker=path.join(root,'actual result.json');
 t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:50}));return {root,script,marker};
}
test('explicit ESM automation runs verified bytes, literal arguments, minimal environment and bounded result',async t=>{
 const {script,marker}=await fixture(t);const original=process.env.HAZEL_PRIVATE_SYNTHETIC;
 process.env.HAZEL_PRIVATE_SYNTHETIC='not passed';t.after(()=>{if(original===undefined)delete process.env.HAZEL_PRIVATE_SYNTHETIC;else process.env.HAZEL_PRIVATE_SYNTHETIC=original;});
 await fs.writeFile(script,'import {writeFileSync} from "node:fs"; writeFileSync('+JSON.stringify(marker)+',JSON.stringify({args:process.argv.slice(2),noSecret:process.env.HAZEL_PRIVATE_SYNTHETIC===undefined}));console.log("private script output");');
 const plan=(await snapshotScript(script)).proof;await assert.rejects(fs.access(marker));const result=await runJavaScript(script,plan,'原名 & $(x)','结果; text');
 assert.deepEqual(JSON.parse(await fs.readFile(marker,'utf8')),{args:['原名 & $(x)','结果; text'],noSecret:true});assert.equal(result.sha256,plan.sha256);assert.ok(result.stdoutBytes>0);assert.equal(result.stdout,undefined);assert.equal(result.exitCode,0);
});
test('modified script after proof and oversized/invalid script never executes',async t=>{
 const {script,marker}=await fixture(t,'.cjs');await fs.writeFile(script,'require("node:fs").writeFileSync('+JSON.stringify(marker)+',"original")');const plan=(await snapshotScript(script)).proof;
 await fs.writeFile(script,'require("node:fs").writeFileSync('+JSON.stringify(marker)+',"changed")');await assert.rejects(runJavaScript(script,plan,'a','b'),/修改/);await assert.rejects(fs.access(marker));
 await fs.writeFile(script,Buffer.alloc(MAX_SCRIPT+1,65));await assert.rejects(snapshotScript(script),/1MiB/);await fs.writeFile(script,Buffer.from([0xff,0xfe]));await assert.rejects(snapshotScript(script));
});
test('actual JavaScript timeout and output overflow fail the child and never claim completion',async t=>{
 const {script}=await fixture(t,'.cjs');await fs.writeFile(script,'setInterval(()=>{},1000)');let plan=(await snapshotScript(script)).proof;
 await assert.rejects(runJavaScript(script,plan,'a','b',{timeout:300}),{code:'JAVASCRIPT_TIMEOUT'});
 await fs.writeFile(script,'process.stdout.write("x".repeat(32768));');plan=(await snapshotScript(script)).proof;
 await assert.rejects(runJavaScript(script,plan,'a','b',{maxOutput:1024}),{code:'JAVASCRIPT_OUTPUT_LIMIT'});
});
test('new JavaScript step needs explicit authorization and is removed from shared rule snapshots',async t=>{
 const {root,script}=await fixture(t);const rule={id:'jsrule',name:'本地',enabled:true,sources:[root],destination:root,action:'copy',workflowVersion:1,workflow:[{id:'js',type:'javascript',script,confirmExternal:false}]};
 const {validateWorkflow}=require('../../src/main/workflow-schema');assert.throws(()=>validateWorkflow(rule),/授权/);
 rule.workflow[0].confirmExternal=true;assert.equal(validateWorkflow(rule)[0].type,'javascript');const snapshot=require('../../src/main/rule-sync').makeSnapshot([rule]);assert.equal(snapshot.rules[0].workflow,undefined);assert.ok(!JSON.stringify(snapshot).includes(script));
});
