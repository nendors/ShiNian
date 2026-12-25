'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const A=require('../../src/main/apple-script-action'),{validateWorkflow}=require('../../src/main/workflow-schema');
async function fixture(t){const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'hazel-apple-script-')));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:2}));const file=path.join(root,'local.applescript');return {root,file};}
const base=step=>({action:'copy',workflowVersion:1,workflow:[step]});
test('explicit UTF-8 AppleScript binding pins bytes, excludes hidden fields and rejects nonlocal or invalid text',async t=>{
 const {root,file}=await fixture(t);await fs.writeFile(file,'on run argv\nreturn "verified"\nend run\n');const snap=await A.snapshotScript(file),binding={path:file,sha256:snap.proof.sha256};
 assert.ok(A.validBinding(binding));assert.equal(snap.proof.mode,'applescript');assert.equal(snap.proof.bytes,snap.code.length);
 const step={id:'apple',type:'appleScript',appleScript:{...binding,unknown:'not retained'},confirmExternal:true};assert.deepEqual(validateWorkflow(base(step))[0].appleScript,binding);
 assert.throws(()=>validateWorkflow(base({...step,confirmExternal:false})),/明确授权/);
 assert.throws(()=>validateWorkflow(base({...step,appleScript:{...binding,path:path.join(root,'fake.scpt')}})),/明确授权/);
 await fs.writeFile(file,Buffer.from([0x00,0x01]));await assert.rejects(A.snapshotScript(file),/空字节/);
 await fs.writeFile(file,Buffer.from([0xff,0xff]));await assert.rejects(A.snapshotScript(file),/UTF-8/);
 if(process.platform!=='darwin')await assert.rejects(A.preflight(binding),/真实macOS/);
});
test('actual native macOS osascript receives exact verified text and two unescaped path argv, rejects changed authorization and timeout',{skip:process.platform!=='darwin'},async t=>{
 const {root,file}=await fixture(t),source=path.join(root,'source with space.txt'),target=path.join(root,'archived with space.txt');
 await fs.writeFile(source,'source');await fs.writeFile(target,'archive');
 const quote=s=>'"'+s.replace(/\\/g,'\\\\').replace(/"/g,'\\"')+'"';
 const script='on run argv\nif (count of argv) is not 2 then error "argument count"\nif item 1 of argv is not '+quote(source)+' then error "source"\nif item 2 of argv is not '+quote(target)+' then error "target"\nreturn "verified"\nend run\n';
 await fs.writeFile(file,script);const snap=await A.snapshotScript(file),binding={path:file,sha256:snap.proof.sha256},result=await A.runAppleScript(binding,snap.proof,source,target);
 assert.equal(result.exitCode,0);assert.equal(result.sha256,binding.sha256);assert.equal(result.stdoutBytes,9);assert.equal(result.stderrBytes,0);assert.equal(result.stdout,undefined);assert.equal(await fs.readFile(source,'utf8'),'source');assert.equal(await fs.readFile(target,'utf8'),'archive');
 const replacement=path.join(root,'replacement.applescript');await fs.writeFile(replacement,script);await fs.rename(replacement,file);await assert.rejects(A.runAppleScript(binding,snap.proof,source,target),/预检后变化/);
 await fs.writeFile(file,'on run argv\ndelay 10\nreturn "late"\nend run\n');const delayed=await A.snapshotScript(file);await assert.rejects(A.preflight(binding),/重新选择/);
 await assert.rejects(A.runAppleScript({path:file,sha256:delayed.proof.sha256},delayed.proof,source,target,{timeout:100}),/超时/);
});
