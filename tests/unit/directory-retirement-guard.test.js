'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const filesystem=require('../../src/main/filesystem'),tree=require('../../src/main/directory-tree'),exact=require('../../src/main/exact-stat').fs;
const {execute}=require('../../src/main/organizer'),{finalizeVerifiedCopy}=require('../../src/main/verified-copy'),{configureRecoveryRegistry,inspectRecoveryTransaction}=require('../../src/main/recovery-registry');
async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'directory-retirement-')),source=path.join(root,'source'),target=path.join(root,'target');
 t.after(()=>fs.rm(root,{recursive:true,force:true}));await fs.mkdir(source);await fs.writeFile(path.join(source,'a.txt'),'original');return {root,source,target,action:'move',directory:true};
}
test('unregistered directory move must reject before source isolation or private staging',async t=>{
 const f=await fixture(t);let result,error;try{result=await execute({...f});}catch(e){error=e;}
 assert.equal(error?.code,'MOVE_RETIREMENT_UNSAFE');assert.equal(await fs.readFile(path.join(f.source,'a.txt'),'utf8'),'original');assert.equal(result,undefined);assert.deepEqual(await fs.readdir(f.root),['source']);
});
test('directory retirement worker cannot delete final original after concurrent public child deletion at unlink',async t=>{
 const f=await fixture(t);configureRecoveryRegistry(path.join(f.root,'registry'));
 const item=await execute({...f}),d=item.copyRecovery,privateFile=path.join(d.quarantined,'a.txt'),publicFile=path.join(f.target,'a.txt');
 const h=await fs.open(path.join(f.root,'history.json'),'wx');try{await h.writeFile(JSON.stringify(item));await h.sync();}finally{await h.close();}
 t.mock.method(filesystem,'cleanupPrivateTree',(...args)=>tree.cleanupPrivateTree(...args));
 const unlink=exact.unlink;let hit=false;t.mock.method(exact,'unlink',async(file,...args)=>{if(file===privateFile){hit=true;await fs.unlink(publicFile);}return unlink(file,...args);});
 const result=await finalizeVerifiedCopy(item);
 console.log('directory retirement evidence',JSON.stringify({complete:result.complete,hit,privatePresent:await fs.access(privateFile).then(()=>true,()=>false),publicPresent:await fs.access(publicFile).then(()=>true,()=>false)}));
 assert.equal(result.complete,false);assert.equal(hit,false);assert.equal(await fs.readFile(privateFile,'utf8'),'original');assert.equal(await fs.readFile(publicFile,'utf8'),'original');
 const tx=await inspectRecoveryTransaction(d.id);assert.equal(tx.phase,'cleanup-pending');assert.equal(tx.locations.quarantined.status,'present');assert.equal(tx.locations.quarantined.kind,'directory');
});
test('directory overwrite preserves source tree and previous target when private worker is blocked',async t=>{
 const f=await fixture(t);configureRecoveryRegistry(path.join(f.root,'registry'));await fs.mkdir(f.target);await fs.writeFile(path.join(f.target,'a.txt'),'previous');
 const item=await execute({...f,conflictPolicy:'overwrite'}),d=item.overwriteRecovery,trash=t.mock.fn(async()=>assert.fail('must not retire previous target'));
 const result=await require('../../src/main/verified-overwrite').finalizeOverwrite(item,trash);
 assert.equal(result.complete,false);assert.equal(trash.mock.calls.length,0);
 assert.equal(await fs.readFile(path.join(d.quarantined,'a.txt'),'utf8'),'original');assert.equal(await fs.readFile(path.join(d.previous,'a.txt'),'utf8'),'previous');
 assert.equal((await inspectRecoveryTransaction(d.id)).phase,'cleanup-pending');
});
test('directory copy undo keeps isolated complete tree and recoverable location',async t=>{
 const f=await fixture(t);configureRecoveryRegistry(path.join(f.root,'registry'));
 const item=await execute({...f,action:'copy'});assert.equal((await finalizeVerifiedCopy(item)).complete,true);
 const {undo,persistUndoHistory}=require('../../src/main/undo'),result=await undo(item),d=result.undoRecovery;
 await persistUndoHistory({save:async()=>{}},[result]);
 assert.equal(await fs.readFile(path.join(d.quarantined,'a.txt'),'utf8'),'original');
 assert.equal(await fs.readFile(path.join(f.source,'a.txt'),'utf8'),'original');await assert.rejects(fs.access(f.target));
 const tx=await inspectRecoveryTransaction(d.id);assert.equal(tx.phase,'cleanup-pending');assert.equal(tx.locations.quarantined.kind,'directory');
});
