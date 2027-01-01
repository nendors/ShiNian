'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const native=require('../../src/main/windows-retained-io'),handoff=require('../../src/main/custody-handoff'),{fullProof}=require('../../src/main/retained-tree-handoff'),{lstatExact}=require('../../src/main/exact-stat');
const onlyWindows={skip:process.platform!=='win32'},win=path.win32;
function fixturePayload(i){
 const st={kind:'directory',devExact:'42',inoExact:String(100+i),birthtimeNsExact:String(1780000000000000000n+100n*BigInt(i))},source='C:\\fixture\\a'+i+'\\private',directory='C:\\fixture\\retained'+i,target=win.join(directory,'新目录'+i);
 const mk=p=>[{dir:'C:\\',st:{...st,inoExact:'10'}},{dir:'C:\\fixture',st:{...st,inoExact:'11'}},{dir:p,st:{...st,inoExact:'12'}}];
 return {source,target,directory,sourceAncestorChain:mk(win.dirname(source)),targetAncestorChain:mk(directory),rootProof:st};
}
test('Windows native transport binds full parent chains, exact birthtime, local volume and marker bytes before any mutation',()=>{
 for(let i=0;i<24;i++){
  const p=fixturePayload(i),valid=native.movePayload(p,true);
  assert.equal(valid.type,'preview');assert.equal(valid.object.ino,p.rootProof.inoExact);assert.equal(valid.object.birth,String(BigInt(p.rootProof.birthtimeNsExact)/100n+116444736000000000n));
  assert.equal(valid.target,p.target);assert.equal(valid.targetChain.length,3);
  const file={...p,rootProof:{...p.rootProof,kind:'file',sizeExact:String(i),mtimeNsExact:p.rootProof.birthtimeNsExact}},fp=native.movePayload(file,false,'file');
  assert.equal(fp.object.kind,'file');assert.equal(fp.object.size,String(i));assert.equal(fp.object.modified,fp.object.birth);
  assert.throws(()=>native.movePayload({...file,rootProof:{...file.rootProof,mtimeNsExact:'1'}},false,'file'));assert.throws(()=>native.movePayload({...file,rootProof:{...file.rootProof,sizeExact:'-1'}},false,'file'));
  const body=JSON.stringify({source:p.source,unicode:'恢复原件',i}),marker=native.markerPayload(win.join(p.directory,'receipt.json'),body,p.targetAncestorChain);
  assert.equal(Buffer.from(marker.body,'base64').toString(),body);
  assert.throws(()=>native.movePayload({...p,source:'\\\\server\\share\\private'}));
  assert.throws(()=>native.movePayload({...p,source:'C:\\fixture\\a'+i+'\\private:stream'}));
  assert.throws(()=>native.movePayload({...p,target:'D:\\fixture\\new'}));
  assert.throws(()=>native.movePayload({...p,target:win.join(p.source,'inside'),directory:p.source}));
  assert.throws(()=>native.movePayload({...p,sourceAncestorChain:p.sourceAncestorChain.slice(1)}));
  assert.throws(()=>native.movePayload({...p,targetAncestorChain:p.targetAncestorChain.map((a,j)=>j===1?{...a,dir:'C:\\other'}:a)}));
  assert.throws(()=>native.movePayload({...p,rootProof:{...p.rootProof,birthtimeNsExact:'1'}}));
  assert.throws(()=>native.movePayload({...p,rootProof:{...p.rootProof,devExact:'12'}}));
  assert.throws(()=>native.markerPayload(win.join(p.directory,'bad.json'),'x'.repeat(2*1024*1024+1),p.targetAncestorChain));
 }
});
async function fixture(t){
 const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'shinian-native-retained-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const from=path.join(root,'from'),directory=path.join(root,'to'),source=path.join(from,'private'),target=path.join(directory,'retained');
 await fs.mkdir(path.join(source,'nested','empty'),{recursive:true});await fs.mkdir(directory);await fs.writeFile(path.join(source,'nested','value.txt'),'synthetic tree');
 const plan={source,target,directory,rootProof:fullProof(await lstatExact(source)),sourceAncestorChain:await handoff.captureChain(source),targetAncestorChain:await handoff.captureChain(target)};
 return {root,from,directory,source,target,plan};
}
test('actual Windows handle-bound no-clobber directory handoff retains exact root and all children',onlyWindows,async t=>{
 const f=await fixture(t);
 await native.previewDirectory(f.plan);await fs.access(f.source);await assert.rejects(fs.access(f.target));
 await native.moveDirectory(f.plan);await assert.rejects(fs.access(f.source));
 await native.verifyDirectory(f.target,fullProof(await lstatExact(f.target)),f.plan.targetAncestorChain);
 const result=fullProof(await lstatExact(f.target));assert.equal(result.inoExact,f.plan.rootProof.inoExact);assert.equal(result.devExact,f.plan.rootProof.devExact);assert.equal(result.birthtimeNsExact,f.plan.rootProof.birthtimeNsExact);
 assert.equal(await fs.readFile(path.join(f.target,'nested','value.txt'),'utf8'),'synthetic tree');assert.deepEqual(await fs.readdir(path.join(f.target,'nested','empty')),[]);
});
test('actual Windows native target collision never overwrites or merges a directory',onlyWindows,async t=>{
 const f=await fixture(t);await native.previewDirectory(f.plan);await fs.mkdir(f.target);await fs.writeFile(path.join(f.target,'rival.txt'),'competitor');
 await assert.rejects(native.moveDirectory(f.plan));assert.equal(await fs.readFile(path.join(f.target,'rival.txt'),'utf8'),'competitor');assert.equal(await fs.readFile(path.join(f.source,'nested','value.txt'),'utf8'),'synthetic tree');
});
test('actual Windows original parent swap and target parent swap reject without moving either object',onlyWindows,async t=>{
 for(const role of ['source','target']){
  const f=await fixture(t),parent=role==='source'?f.from:f.directory,displaced=path.join(f.root,'displaced');
  await native.previewDirectory(f.plan);await fs.rename(parent,displaced);await fs.mkdir(parent);
  if(role==='source'){await fs.mkdir(f.source);await fs.writeFile(path.join(f.source,'rival.txt'),'competitor');}
  await assert.rejects(native.moveDirectory(f.plan));
  if(role==='source'){assert.equal(await fs.readFile(path.join(f.source,'rival.txt'),'utf8'),'competitor');assert.equal(await fs.readFile(path.join(displaced,'private','nested','value.txt'),'utf8'),'synthetic tree');}
  else assert.equal(await fs.readFile(path.join(f.source,'nested','value.txt'),'utf8'),'synthetic tree');
  await assert.rejects(fs.access(f.target));
 }
});
test('actual Windows marker create uses an exclusive write-through file and original parent identity; no overwrite',onlyWindows,async t=>{
 const f=await fixture(t),file=path.join(f.directory,'receipt.json'),chain=await handoff.captureChain(file),body=JSON.stringify({id:'fixture',content:'测试'});
 await native.writeMarker(file,body,chain);assert.equal(await fs.readFile(file,'utf8'),body);
 await assert.rejects(native.writeMarker(file,'different',chain));assert.equal(await fs.readFile(file,'utf8'),body);
 const displaced=path.join(f.root,'displaced');await fs.rename(f.directory,displaced);await fs.mkdir(f.directory);
 await assert.rejects(native.writeMarker(path.join(f.directory,'new-receipt.json'),body,chain));await assert.rejects(fs.access(path.join(f.directory,'new-receipt.json')));
 assert.equal(await fs.readFile(path.join(displaced,'receipt.json'),'utf8'),body);
});

test('actual Windows source-handle-bound regular-file move preserves inode, creation, mtime, ADS and collision contents',onlyWindows,async t=>{
 const f=await fixture(t),source=path.join(f.from,'bound.txt'),target=path.join(f.directory,'bound.txt');
 await fs.writeFile(source,'ordinary synthetic bytes');await fs.writeFile(source+':shinian-test','alternate stream');
 const before=fullProof(await lstatExact(source)),plan={source,target,directory:f.directory,sourceProof:before,sourceAncestorChain:await handoff.captureChain(source),targetAncestorChain:await handoff.captureChain(target)};
 await fs.writeFile(target,'existing competitor');await assert.rejects(native.moveFile(plan));assert.equal(await fs.readFile(target,'utf8'),'existing competitor');assert.equal(await fs.readFile(source,'utf8'),'ordinary synthetic bytes');await fs.unlink(target);
 await native.moveFile(plan);await assert.rejects(fs.access(source));const after=fullProof(await lstatExact(target));
 for(const key of ['devExact','inoExact','birthtimeNsExact','mtimeNsExact','sizeExact'])assert.equal(after[key],before[key],key);
 assert.equal(after.nlink,1);assert.equal(await fs.readFile(target,'utf8'),'ordinary synthetic bytes');assert.equal(await fs.readFile(target+':shinian-test','utf8'),'alternate stream');
});
test('actual Windows regular-file handoff refuses replaced source and target parent with no mutation and refuses stale revision',onlyWindows,async t=>{
 for(const role of ['source','target','revision']){
  const f=await fixture(t),source=path.join(f.from,'bound.txt'),target=path.join(f.directory,'bound.txt');await fs.writeFile(source,'original');
  const plan={source,target,directory:f.directory,sourceProof:fullProof(await lstatExact(source)),sourceAncestorChain:await handoff.captureChain(source),targetAncestorChain:await handoff.captureChain(target)};
  if(role==='revision'){await fs.appendFile(source,' changed');await assert.rejects(native.moveFile(plan));assert.equal(await fs.readFile(source,'utf8'),'original changed');}
  else{const parent=role==='source'?f.from:f.directory,old=path.join(f.root,'displaced');await fs.rename(parent,old);await fs.mkdir(parent);if(role==='source')await fs.writeFile(source,'competitor');await assert.rejects(native.moveFile(plan));if(role==='source'){assert.equal(await fs.readFile(source,'utf8'),'competitor');assert.equal(await fs.readFile(path.join(old,'bound.txt'),'utf8'),'original');}else assert.equal(await fs.readFile(source,'utf8'),'original');}
  await assert.rejects(fs.access(target));
 }
});

test('production Windows native organizer adapter converts exact checkedParent stats without replacing the original ancestor identity',()=>{
 const {windowsBoundPlan}=require('../../src/main/native-move');
 for(let i=0;i<24;i++){
  const f=fixturePayload(i),raw=(p,kind)=>({dev:Number(p.devExact),ino:Number(p.inoExact),size:12,mtimeMs:123,ctimeMs:123,devExact:p.devExact,inoExact:p.inoExact,sizeExact:'12',mtimeNsExact:p.birthtimeNsExact,ctimeNsExact:p.birthtimeNsExact,birthtimeNsExact:p.birthtimeNsExact,isDirectory:()=>kind==='directory',isFile:()=>kind==='file',isSymbolicLink:()=>false});
  const a=f.sourceAncestorChain.map(x=>({dir:x.dir,st:raw(x.st,'directory')})),b=f.targetAncestorChain.map(x=>({dir:x.dir,st:raw(x.st,'directory')})),source=raw(f.rootProof,'file');
  const plan=windowsBoundPlan(f.source,f.target,a,b,source),payload=native.movePayload(plan,false,'file');
  assert.equal(payload.object.kind,'file');assert.equal(payload.object.ino,source.inoExact);
  assert.deepEqual(payload.sourceChain.map(x=>x.ino),a.map(x=>x.st.inoExact));assert.deepEqual(payload.targetChain.map(x=>x.ino),b.map(x=>x.st.inoExact));
  assert.equal(plan.sourceAncestorChain.at(-1).st.birthtimeNsExact,a.at(-1).st.birthtimeNsExact);
 }
});
