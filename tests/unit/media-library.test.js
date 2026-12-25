'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const fixture=require('../fixtures/synthetic-media.cjs'),{verifyMedia}=require('../../src/main/media-library');
async function root(t){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-media-'));t.after(()=>fs.rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:80}));return dir;}
test('real synthetic photo, silence audio containers and solid video have distinct verified media formats',async t=>{
 const dir=await root(t),expected={'solid.png':['photo','png'],'solid.mp4':['video','iso-video'],'silence.wav':['music','wav'],'silence.flac':['music','flac'],'silence.mp3':['music','mp3'],'silence.opus':['music','ogg'],'silence.m4a':['music','iso-audio']};
 for(const [name,[kind,format]] of Object.entries(expected)){const f=path.join(dir,name);await fs.writeFile(f,fixture[name]);const result=await verifyMedia(f,kind);assert.equal(result.format,format);assert.equal(result.kind,kind);assert.equal(result.decoded,false);}
});
test('audio renamed to video, video renamed to audio, fake image and malformed media containers are rejected',async t=>{
 const dir=await root(t),spec=[['fake.mp4',fixture['silence.m4a'],'video'],['fake.m4a',fixture['solid.mp4'],'music'],['fake.png',Buffer.from('not a photo'),'photo'],['truncated.png',fixture['solid.png'].subarray(0,8),'photo'],['broken.wav',fixture['silence.wav'].subarray(0,64),'music'],['broken.mp4',fixture['solid.mp4'].subarray(0,40),'video'],['unmatched.mp3',Buffer.from('ID3abcdefghijk'),'music']];
 for(const [name,bytes,kind]of spec){const file=path.join(dir,name);await fs.writeFile(file,bytes);await assert.rejects(verifyMedia(file,kind),{code:'MEDIA_KIND_MISMATCH'});assert.deepEqual(await fs.readFile(file),bytes);}
});
test('media-library rule must preserve source, avoid overwrite, have one explicit authorized step',async t=>{
 const directory=await root(t),{validateWorkflow}=require('../../src/main/workflow-schema');
 const step={id:'media',type:'mediaLibrary',libraryType:'photo',directory,conflictPolicy:'rename',confirmLibrary:true};
 const rule={action:'copy',workflowVersion:1,workflow:[step]};assert.equal(validateWorkflow(rule)[0].libraryType,'photo');
 for(const bad of [{...rule,action:'move'},{...rule,conflictPolicy:'overwrite'},{...rule,workflow:[{...step,confirmLibrary:false}]},{...rule,workflow:[step,{id:'wait',type:'wait',seconds:1}]}])assert.throws(()=>validateWorkflow(bad),/禁止覆盖/);
});
