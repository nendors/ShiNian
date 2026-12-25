'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{normalizeInventory,missingApps,safeLeaf,candidatesFor,AppSweepReview}=require('../../src/main/app-sweep-review');
const app=(key,name,publisher='Vendor Example')=>({key,name,publisher});
test('registry identity and same-name upgraded app suppress false residual; incomplete registry fails closed',()=>{
 const previous=normalizeInventory({complete:true,apps:[app('a','App 1.0'),app('b','Another')]}),current=normalizeInventory({complete:true,apps:[app('new-a','App 2.0')]});
 assert.deepEqual(missingApps(previous.apps,current).map(x=>x.name),['Another']);assert.throws(()=>missingApps(previous.apps,{...current,complete:false}),/不完整/);
 assert.equal(normalizeInventory({complete:true,apps:[app('x','Bad\nName')]}).complete,false);assert.equal(safeLeaf('Microsoft'),null);assert.equal(safeLeaf('../escape'),null);
});
test('actual user folder preview only exact directory and vendor child; no symlink or shared vendor root',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-sweep-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));await fs.mkdir(path.join(root,'Vendor Example','App Name'),{recursive:true});await fs.mkdir(path.join(root,'App Name'));await fs.mkdir(path.join(root,'Other'));
 if(process.platform!=='win32')await fs.symlink(path.join(root,'Other'),path.join(root,'Fake App'));
 const rows=await candidatesFor({name:'App Name',publisher:'Vendor Example'},[root]);assert.equal(rows.length,2);assert.ok(rows.every(r=>path.basename(r.file)==='App Name'));
 if(process.platform!=='win32')assert.deepEqual(await candidatesFor({name:'Fake App',publisher:'None'},[root]),[]);
 assert.deepEqual(await candidatesFor({name:'Microsoft',publisher:'None'},[root]),[]);
});
test('explicit baseline persisted, missing app preview only, candidate token refuses replacement identity, no content or delete',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-app-baseline-'));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));const db=path.join(root,'inventory.sqlite'),data=path.join(root,'LocalAppData');await fs.mkdir(path.join(data,'Old App'),{recursive:true});const payload=path.join(data,'Old App','private.txt');await fs.writeFile(payload,'keep');
 let current=normalizeInventory({complete:true,apps:[app('old','Old App'),app('active','Active')]});const probe=async()=>current;
 let review=new AppSweepReview(db,{platform:'win32',probe,roots:[data]});const initial=await review.review();assert.equal(initial.knownCount,0);await assert.rejects(fs.access(db));assert.equal((await review.capture()).knownCount,2);
 current=normalizeInventory({complete:true,apps:[app('active','Active')]});review=new AppSweepReview(db,{platform:'win32',probe,roots:[data]});const result=await review.review();assert.equal(result.candidates.length,1);assert.equal(await review.locate(result.candidates[0].token),await fs.realpath(path.join(data,'Old App')));assert.equal(await fs.readFile(payload,'utf8'),'keep');
 await fs.rename(path.join(data,'Old App'),path.join(data,'Renamed'));await fs.mkdir(path.join(data,'Old App'));await assert.rejects(review.locate(result.candidates[0].token),/身份/);assert.equal(await fs.readFile(path.join(data,'Renamed','private.txt'),'utf8'),'keep');
 current={...current,complete:false};assert.deepEqual((await review.review()).candidates,[]);await assert.rejects(review.capture(),/不完整/);
});
