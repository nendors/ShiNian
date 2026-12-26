'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),disk=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {macSystemCloudRoots,macCloudProtected,findOnlineOnly,syncRoots}=require('../../src/main/cloud-files');
test('system cloud path recognition is bounded, case conservative and does not browse providers',async()=>{
 const home=path.resolve('isolated-home'),root=path.join(home,'Library','CloudStorage'),ordinary=path.join(home,'Downloads','fixture.txt'),file=path.join(root,'Provider','fixture.txt'),other=path.join(home,'Library','CloudStorage-old','fixture.txt'),alias=path.join(home,'library','CLOUDSTORAGE','Provider','fixture.txt');
 const roots=macSystemCloudRoots('darwin',home);assert.deepEqual(roots,[root]);assert.deepEqual(macSystemCloudRoots('win32',home),[]);assert.deepEqual(macSystemCloudRoots('darwin',path.parse(home).root),[]);assert.deepEqual(macSystemCloudRoots('darwin','relative'),[]);
 assert.deepEqual(syncRoots({},'darwin',home),[root]);assert.equal(macCloudProtected(file,roots),true);assert.equal(macCloudProtected(alias,roots),true);assert.equal(macCloudProtected(home,roots),true);assert.equal(macCloudProtected(other,roots),false);assert.equal(macCloudProtected(ordinary,roots),false);
 const result=await findOnlineOnly([file,home,alias,other,ordinary],{platform:'darwin',macRoots:roots,roots,read:async()=>assert.fail('must not inspect provider')});assert.deepEqual([...result],[file,home,alias]);
});
test('internal protected list includes system roots without relaxing the 32 user root limit',()=>{
 const home=path.resolve('isolated-home'),{normalizeRoots,protectedRoot,intersectsProtected}=require('../../src/main/sync-protection');const roots=Array.from({length:32},(_,i)=>path.join(home,'manual'+i)),mac=macSystemCloudRoots('darwin',home)[0];assert.equal(normalizeRoots(roots).length,32);assert.throws(()=>normalizeRoots([...roots,mac]),/最多32项/);assert.equal(protectedRoot(path.join(mac,'fixture'),[...roots,mac]),mac);assert.equal(intersectsProtected(path.join(mac,'fixture'),[...roots,mac]),mac);
});
test('actual macOS synthetic File Provider folder is blocked before scanning, copying, fingerprinting or trashing',{skip:process.platform!=='darwin'},async t=>{
 const home=await disk.realpath(await disk.mkdtemp(path.join(os.tmpdir(),'shinian-mac-system-cloud-')));t.after(()=>disk.rm(home,{recursive:true,force:true,maxRetries:4,retryDelay:80}));t.mock.method(os,'homedir',()=>home);
 const root=macSystemCloudRoots()[0],provider=path.join(root,'SyntheticProvider'),local=path.join(home,'Local'),source=path.join(provider,'keep.txt'),ordinary=path.join(local,'ordinary.txt'),target=path.join(provider,'new.txt');await disk.mkdir(provider,{recursive:true});await disk.mkdir(local);await disk.writeFile(source,'synthetic provider fixture');await disk.writeFile(ordinary,'synthetic local fixture');
 const {plan,execute}=require('../../src/main/organizer'),{monitoredPaths}=require('../../src/main/pipeline'),{undo,fingerprint}=require('../../src/main/undo'),{prepareRuleTrash}=require('../../src/main/rule-trash'),{executeSyncArchive}=require('../../src/main/sync-archive');
 const cfg={destination:provider,rules:[{id:'cloud',name:'isolated',enabled:true,sources:[provider],action:'copy',destination:local}],watches:[provider],history:[],keywords:[],datePolicy:{enabled:false}};
 assert.deepEqual(await monitoredPaths(cfg),[]);assert.match((await plan(source,cfg,false)).skipped,/系统云目录/);assert.match((await plan(ordinary,cfg,false)).skipped,/CloudStorage/);
 assert.equal((await findOnlineOnly([source,ordinary])).has(source),true);assert.equal((await findOnlineOnly([source,ordinary])).has(ordinary),false);
 await assert.rejects(execute({source:ordinary,target,action:'copy'}),/系统云目录/);await assert.rejects(execute({source,target:path.join(local,'moved.txt'),action:'move'}),/系统云目录/);
 await assert.rejects(fingerprint(source),/CloudStorage/);await assert.rejects(prepareRuleTrash(source,()=>assert.fail('must not trash')),/系统云目录/);await assert.rejects(undo({source:ordinary,target:source,undoFingerprint:'synthetic'}),/系统云目录/);
 await assert.rejects(executeSyncArchive({source:ordinary,target,syncProtection:{root:provider}}),/系统云目录/);
 assert.deepEqual(await disk.readdir(provider),['keep.txt']);assert.equal(await disk.readFile(source,'utf8'),'synthetic provider fixture');assert.equal(await disk.readFile(ordinary,'utf8'),'synthetic local fixture');
});
