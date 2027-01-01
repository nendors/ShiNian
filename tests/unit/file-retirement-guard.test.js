'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const filesystem=require('../../src/main/filesystem'),{execute}=require('../../src/main/organizer'),{finalizeOverwrite}=require('../../src/main/verified-overwrite'),{finalizeVerifiedCopy}=require('../../src/main/verified-copy'),{undo,persistUndoHistory}=require('../../src/main/undo'),{configureRecoveryRegistry,inspectRecoveryTransaction}=require('../../src/main/recovery-registry');
async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'file-retirement-')),source=path.join(root,'source'),target=path.join(root,'target');
 t.after(()=>fs.rm(root,{recursive:true,force:true}));await fs.writeFile(source,'original');return {root,source,target,action:'move'};
}
async function present(file){return fs.access(file).then(()=>true,()=>false);}
async function durable(root,item){const h=await fs.open(path.join(root,'history.json'),'wx');try{await h.writeFile(JSON.stringify(item));await h.sync();}finally{await h.close();}}
test('unregistered overwrite move and copy undo refuse before any private directory or source retirement',async t=>{
 const f=await fixture(t);await fs.writeFile(f.target,'previous');
 await assert.rejects(execute({...f,conflictPolicy:'overwrite'}),{code:'MOVE_RETIREMENT_UNSAFE'});
 assert.equal(await fs.readFile(f.source,'utf8'),'original');assert.equal(await fs.readFile(f.target,'utf8'),'previous');
 await fs.writeFile(f.target,'original');const {fingerprint}=require('../../src/main/undo');
 await assert.rejects(undo({...f,action:'copy',undoFingerprint:await fingerprint(f.source)}),{code:'MOVE_RETIREMENT_UNSAFE'});
 assert.equal(await fs.readFile(f.target,'utf8'),'original');assert.deepEqual((await fs.readdir(f.root)).sort(),['source','target']);
});
test('regular overwrite source original must survive public unlink at private stage retirement',async t=>{
 const f=await fixture(t);configureRecoveryRegistry(path.join(f.root,'registry'));await fs.writeFile(f.target,'previous');
 const item=await execute({...f,conflictPolicy:'overwrite'}),d=item.overwriteRecovery;await durable(f.root,item);
 const unlink=filesystem.unlink;let hit=false;t.mock.method(filesystem,'unlink',async(file,...args)=>{if(file===d.quarantined){hit=true;await fs.unlink(f.target);}return unlink(file,...args);});
 const trash=t.mock.fn(async file=>fs.rename(file,path.join(f.root,'recycled')));
 const result=await finalizeOverwrite(item,trash);
 console.log('overwrite evidence',JSON.stringify({complete:result.complete,hit,custody:await present(d.quarantined),staged:await present(d.staged),target:await present(f.target)}));
 assert.equal(result.complete,false);assert.equal(hit,false);assert.equal(await fs.readFile(d.quarantined,'utf8'),'original');assert.equal(await fs.readFile(d.previous,'utf8'),'previous');assert.equal(trash.mock.calls.length,0);assert.equal((await inspectRecoveryTransaction(d.id)).phase,'cleanup-pending');
});
test('copy undo must retain private original when external process removes its public witness at unlink',async t=>{
 const f=await fixture(t);configureRecoveryRegistry(path.join(f.root,'registry'));const item=await execute({...f,action:'copy'});await finalizeVerifiedCopy(item);
 const result=await undo(item),d=result.undoRecovery;await durable(f.root,result);
 const unlink=filesystem.unlink;let hit=false;t.mock.method(filesystem,'unlink',async(file,...args)=>{if(file===d.quarantined){hit=true;await fs.unlink(f.source);}return unlink(file,...args);});
 await persistUndoHistory({save:async()=>{}},[result]);const tx=await inspectRecoveryTransaction(d.id);
 console.log('undo retirement evidence',JSON.stringify({phase:tx.phase,hit,private:await present(d.quarantined),witness:await present(f.source)}));
 assert.equal(hit,false);assert.equal(await fs.readFile(d.quarantined,'utf8'),'original');assert.equal(tx.phase,'cleanup-pending');
});
