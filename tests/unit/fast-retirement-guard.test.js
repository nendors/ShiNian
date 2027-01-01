'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const filesystem=require('../../src/main/filesystem'),{execute}=require('../../src/main/organizer'),{finalizeVerifiedCopy}=require('../../src/main/verified-copy'),{configureRecoveryRegistry,inspectRecoveryTransaction}=require('../../src/main/recovery-registry');
async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'fast-retirement-')),source=path.join(root,'source.txt'),target=path.join(root,'target.txt');
 t.after(()=>fs.rm(root,{recursive:true,force:true}));await fs.writeFile(source,'original');return {root,source,target,action:'move',allowFastMove:true};
}
test('unregistered fast move is rejected before creating aliases or removing source',async t=>{
 const f=await fixture(t),unlink=filesystem.unlink;let hit=false;
 t.mock.method(filesystem,'unlink',async(file,...args)=>{if(path.basename(file)==='incoming'){hit=true;await fs.unlink(f.target);}return unlink(file,...args);});
 let result,error;try{result=await execute({...f});}catch(e){error=e;}
 console.log('unregistered evidence',JSON.stringify({returned:!!result,hit,source:await fs.access(f.source).then(()=>true,()=>false),target:await fs.access(f.target).then(()=>true,()=>false)}));
 assert.equal(error?.code,'MOVE_RETIREMENT_UNSAFE');assert.equal(hit,false);assert.equal(await fs.readFile(f.source,'utf8'),'original');assert.deepEqual(await fs.readdir(f.root),['source.txt']);
});
test('registered fast workflow and rename must preserve private aliases after history',async t=>{
 for(const mode of [{allowCustodyMove:false},{inPlaceRename:true,conflictPolicy:'skip'},{workflowPlan:{}}])await t.test(JSON.stringify(mode),async sub=>{
  const f=await fixture(sub),registry=configureRecoveryRegistry(path.join(f.root,'registry')),item=await execute({...f,...mode}),d=item.copyRecovery,stage=path.join(d.root,'incoming');
  const h=await fs.open(path.join(f.root,'history.json'),'wx');try{await h.writeFile(JSON.stringify(item));await h.sync();}finally{await h.close();}
  const unlink=filesystem.unlink;let hit=false;sub.mock.method(filesystem,'unlink',async(file,...args)=>{if(file===stage){hit=true;await fs.unlink(f.target);}return unlink(file,...args);});
  const result=await finalizeVerifiedCopy(item);
  console.log('registered evidence',JSON.stringify({mode,complete:result.complete,hit,stage:await fs.access(stage).then(()=>true,()=>false),quarantine:await fs.access(d.quarantined).then(()=>true,()=>false)}));
  assert.equal(result.complete,false);assert.equal(hit,false);assert.equal(await fs.readFile(d.quarantined,'utf8'),'original');assert.equal(await fs.readFile(stage,'utf8'),'original');assert.equal((await inspectRecoveryTransaction(d.id)).phase,'cleanup-pending');
 });
});
