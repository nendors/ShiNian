'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const H=require('../../src/main/native-hidden-extension'),{validateWorkflow}=require('../../src/main/workflow-schema'),{lstatExact}=require('../../src/main/exact-stat'),{fingerprint}=require('../../src/main/undo');
const rule=step=>({action:'copy',workflowVersion:1,workflow:[step]});
test('Finder extension visibility is terminal, explicit and strictly platform-bound',async()=>{
 const step={id:'hidden',type:'hiddenExtension',hidden:true,confirmNative:true};
 assert.deepEqual(validateWorkflow(rule(step))[0],step);
 assert.throws(()=>validateWorkflow(rule({...step,confirmNative:false})),/明确确认/);
 assert.throws(()=>validateWorkflow({...rule(step),workflow:[step,{id:'later',type:'notify',message:'later'}]}),/最后一步/);
 if(process.platform!=='darwin')await assert.rejects(H.applyHiddenExtension('/tmp/test.txt',{}),/不支持原生Finder/);
});
test('real macOS native extension hiding and exact undo preserve content and other xattr evidence, changed file refuses',{skip:process.platform!=='darwin'},async t=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'hazel-hidden-ext-')));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:2}));const file=path.join(root,'name.pdf');await fs.writeFile(file,'%PDF-1.4\nsynthetic');
 const x=require('../../src/main/posix-xattrs'),attribute=Buffer.from('com.hazel.synthetic').toString('hex');x.set(file,attribute,Buffer.from('keep-other-metadata'));
 const initial=await lstatExact(file),hash=await fingerprint(file),intent=H.intentOf(initial,hash,true),hidden=await H.applyHiddenExtension(file,intent);
 assert.equal(hidden.before,false);assert.equal(hidden.after,true);assert.equal(hidden.contentVerified,true);assert.equal(x.get(file,attribute).toString(),'keep-other-metadata');assert.equal(await fs.readFile(file,'utf8'),'%PDF-1.4\nsynthetic');assert.notEqual(hidden.postProof.fingerprint,hash);
 const undo=await H.applyHiddenExtension(file,{...hidden.postProof,desired:false},{requireExactRevision:true,restoreAbsent:!hidden.beforePresent,expectedFingerprint:hash});
 assert.equal(undo.after,false);assert.equal(await fingerprint(file),hash);assert.equal(x.get(file,attribute).toString(),'keep-other-metadata');
 await fs.appendFile(file,'changed');await assert.rejects(H.applyHiddenExtension(file,{...undo.postProof,desired:true},{requireExactRevision:true}),/变化/);
});
