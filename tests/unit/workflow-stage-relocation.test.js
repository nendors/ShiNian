'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const actual=require('../../src/main/filesystem'),{checkedParent}=require('../../src/main/verified-copy'),{proofOf}=require('../../src/main/recovery-format'),{moveBound,moveBoundDirectory}=require('../../src/main/custody-handoff');
const linux={skip:process.platform!=='linux'},present=f=>fs.access(f).then(()=>true,()=>false);
async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-stage-relocation-')),from=path.join(root,'from','inside'),to=path.join(root,'to','inside'),source=path.join(from,'generated'),target=path.join(to,'retained');
 t.after(()=>fs.rm(root,{recursive:true,force:true}));await fs.mkdir(source,{recursive:true});await fs.mkdir(to,{recursive:true});
 const nested=path.join(source,'isolated');await fs.mkdir(nested);await fs.writeFile(path.join(nested,'file'),'nested payload');await fs.link(path.join(nested,'file'),path.join(root,'shared'));
 const sourceProof=proofOf(await actual.lstat(source)),sourceAncestorChain=await checkedParent(source),targetAncestorChain=await checkedParent(target),plan={source,target,directory:to,sourceProof,sourceParent:proofOf(sourceAncestorChain.at(-1).st),targetParent:proofOf(targetAncestorChain.at(-1).st),sourceAncestorChain,targetAncestorChain};
 return {root,from,to,source,target,nested,plan};
}
test('actual native whole-directory no-overwrite relocation preserves original root and nested shared inode without unlink',linux,async t=>{
 const f=await fixture(t),rootBefore=await fs.stat(f.source,{bigint:true}),before=await fs.stat(path.join(f.nested,'file'),{bigint:true});
 await assert.rejects(moveBound(f.plan));assert.ok(await present(f.source));assert.equal(await present(f.target),false);
 await moveBoundDirectory(f.plan);
 const after=await fs.stat(path.join(f.target,'isolated','file'),{bigint:true}),rootAfter=await fs.stat(f.target,{bigint:true});
 assert.equal(rootAfter.ino,rootBefore.ino);assert.equal(after.ino,before.ino);assert.equal(after.nlink,before.nlink);assert.equal(after.nlink,2n);assert.equal(await present(f.source),false);assert.equal(await fs.readFile(path.join(f.root,'shared'),'utf8'),'nested payload');
});
test('directory primitive rejects competitor, source substitute, ancestor substitution and malformed binding',linux,async t=>{
 for(const mode of ['target','source','ancestor','binding'])await t.test(mode,async sub=>{
  const f=await fixture(sub);
  if(mode==='target'){await fs.mkdir(f.target);await fs.writeFile(path.join(f.target,'external'),'competitor');}
  if(mode==='source'){await fs.rename(f.source,f.source+'-external');await fs.mkdir(f.source);await fs.writeFile(path.join(f.source,'external'),'replacement');}
  if(mode==='ancestor'){const old=path.dirname(f.to),previous=old+'-external';await fs.rename(old,previous);await fs.mkdir(old);await fs.rename(path.join(previous,path.basename(f.to)),f.to);}
  if(mode==='binding')delete f.plan.targetAncestorChain;
  await assert.rejects(moveBoundDirectory(f.plan));assert.ok(await present(f.source));assert.equal(await fs.readFile(path.join(f.root,'shared'),'utf8'),'nested payload');
  if(mode==='target')assert.equal(await fs.readFile(path.join(f.target,'external'),'utf8'),'competitor');else assert.equal(await present(f.target),false);
  if(mode==='source')assert.equal(await fs.readFile(path.join(f.source,'external'),'utf8'),'replacement');
 });
});
