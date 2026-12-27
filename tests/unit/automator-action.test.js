'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{execFile}=require('node:child_process'),run=require('node:util').promisify(execFile);
const A=require('../../src/main/automator-action'),{validateWorkflow}=require('../../src/main/workflow-schema');
async function fixture(t){const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'hazel-automator-test-')));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:2}));return root;}
test('bounded Automator package proof is deterministic, detected content change, cannot contain symlinks or unsafe bindings',async t=>{
 const root=await fixture(t),workflow=path.join(root,'local.workflow'),contents=path.join(workflow,'Contents');await fs.mkdir(contents,{recursive:true});const file=path.join(contents,'document.wflow');await fs.writeFile(file,'synthetic bundle');
 const first=await A.snapshotWorkflow(workflow),second=await A.snapshotWorkflow(workflow);assert.ok(A.samePlan(first.proof,second.proof));assert.equal(first.proof.entries,3);assert.ok(A.validBinding({path:workflow,sha256:first.proof.sha256}));
 const step={id:'auto',type:'automator',automator:{path:workflow,sha256:first.proof.sha256,hidden:'not retained'},confirmExternal:true},rule={action:'copy',workflowVersion:1,workflow:[step]};assert.deepEqual(validateWorkflow(rule)[0].automator,{path:workflow,sha256:first.proof.sha256});
 assert.throws(()=>validateWorkflow({...rule,workflow:[{...step,confirmExternal:false}]}),/明确授权/);
 if(process.platform!=='darwin')await assert.rejects(A.preflight(step.automator),/真实macOS/);
 await fs.writeFile(file,'changed bundle');assert.equal(A.samePlan(first.proof,(await A.snapshotWorkflow(workflow)).proof),false);
 if(process.platform!=='win32'){await fs.symlink(file,path.join(contents,'link'));await assert.rejects(A.snapshotWorkflow(workflow),/链接/);}
});
test('real native macOS Automator framework executes a genuine synthetic pass-through workflow from a verified private package',{skip:process.platform!=='darwin'},async t=>{
 const root=await fixture(t),fixtureTool=path.join(root,'create-fixture'),workflow=path.join(root,'local.workflow'),target=path.join(root,'archive.txt');
 await run('/usr/bin/xcrun',['clang','-fobjc-arc','-Wno-deprecated-declarations','-framework','Foundation','-framework','Automator',path.resolve(__dirname,'../fixtures/automator-fixture.m'),'-o',fixtureTool],{timeout:30000,maxBuffer:16384});
 await run(fixtureTool,[workflow],{timeout:30000,maxBuffer:16384});await fs.writeFile(target,'synthetic');
 const snap=await A.snapshotWorkflow(workflow),binding={path:workflow,sha256:snap.proof.sha256},input=await fs.stat(target,{bigint:true});let checked=0;
 const guard=async file=>{checked++;assert.equal(file,target);const now=await fs.lstat(file,{bigint:true});assert.equal(now.ino,input.ino);assert.equal(now.dev,input.dev);assert.equal(await fs.readFile(file,'utf8'),'synthetic');};
 const result=await A.runAutomator(binding,snap.proof,target,guard);assert.equal(checked,1);
 assert.equal(result.exitCode,0);assert.equal(result.actionCount,1);assert.equal(result.outputCount,1);assert.equal(result.sha256,binding.sha256);assert.equal(result.output,undefined);assert.equal(await fs.readFile(target,'utf8'),'synthetic');assert.ok(A.samePlan(snap.proof,(await A.snapshotWorkflow(workflow)).proof));
 // A real staged package must not be handed to the native framework if
 // the exact caller evidence fails after staging, even for a trusted bundle.
 await assert.rejects(A.runAutomator(binding,snap.proof,target,async file=>{await fs.writeFile(file,'changed synthetic');await guard(file);}),/输入复核未通过，未调用原生工作流/);
 assert.equal(await fs.readFile(target,'utf8'),'changed synthetic');

});

test('Automator failure diagnostics are bounded categories and never expose workflow output',()=>{
 assert.match(A.nativeFailure({killed:true,signal:'SIGKILL',stderr:'private'}),/60秒/);
 assert.match(A.nativeFailure({code:'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',message:'private'}),/256KiB/);
 assert.match(A.nativeFailure({code:3,stderr:'private'}),/框架报告失败/);
 assert.match(A.nativeFailure({code:4,stderr:'private'}),/完整动作完成回执/);
 const incomplete=A.nativeFailure({code:4,stderr:'private\nincomplete|1|1|0\nother private'});assert.match(incomplete,/结束1，开始1，完成0/);assert.ok(!incomplete.includes('private'));
 assert.ok(!A.nativeFailure({message:'private'}).includes('private'));
});

test('Automator rejects absent exact input guard or control characters before accessing native workflow',async t=>{
 const root=await fixture(t),target=path.join(root,'archive.txt');
 await assert.rejects(A.runAutomator(null,null,target),/文件证据无效/);
 await assert.rejects(A.runAutomator(null,null,target+'\0',async()=>{}),/文件证据无效/);
});

test('Automator receipt requires completed native actions, supports genuine zero output but rejects incomplete or legacy success lines',()=>{
 assert.deepEqual(A.parseNativeResult('ok|0|1'),{outputCount:0,actionCount:1});
 assert.deepEqual(A.parseNativeResult('ok|2|3'),{outputCount:2,actionCount:3});
 for(const line of ['ok|0','ok|1|0','ok|0|99999999999999999999','incomplete|1|1|0','ok|1|1\nprivate data','ok|-1|1'])assert.throws(()=>A.parseNativeResult(line),/动作完成证据/);
});
