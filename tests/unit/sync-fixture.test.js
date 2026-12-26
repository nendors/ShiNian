'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{spawnSync}=require('node:child_process'),{prepare,verify,expected}=require('../../scripts/sync-fixture.cjs');
async function fixture(t){const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'shinian-sync-fixture-test-')));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:8,retryDelay:200}));return root;}
test('explicit fixture prepare and independent read-only compare, no unrelated reads, no overwrite or cleanup',async t=>{
 const parent=await fixture(t);await assert.rejects(prepare(parent),/确认/);assert.deepEqual(await fs.readdir(parent),[]);
 const p=await prepare(parent,{confirmed:true}),m=expected(p.id),source=p.source,target=path.join(parent,p.suggestedTargetFolder);assert.equal(m.files.length,3);assert.equal(m.files[0].sha256,m.files[2].sha256);assert.notEqual(m.files[0].sha256,m.files[1].sha256);
 await fs.mkdir(target);await assert.rejects(verify(target,p.manifest),/确认/);let r=await verify(target,p.manifest,{confirmed:true});assert.equal(r.verified,false);assert.ok(r.rows.every(x=>x.status==='missing'));assert.equal(r.readOnly,true);
 const unrelated=path.join(target,'unrelated.txt');await fs.writeFile(unrelated,'private unrelated bytes');for(const item of m.files)await fs.copyFile(path.join(source,item.name),path.join(target,item.name),fs.constants?.COPYFILE_EXCL||0);
 r=await verify(target,p.manifest,{confirmed:true});assert.equal(r.verified,true);assert.equal(r.rows.length,3);assert.match(r.remoteStatus,/not inferred/);assert.equal(await fs.readFile(unrelated,'utf8'),'private unrelated bytes');
 await fs.writeFile(path.join(target,m.files[0].name),'competing edit');await fs.unlink(path.join(target,m.files[1].name));r=await verify(target,p.manifest,{confirmed:true});assert.deepEqual(r.rows.map(x=>x.status),['differs','missing','verified']);assert.equal(await fs.readFile(path.join(target,m.files[0].name),'utf8'),'competing edit');assert.equal(await fs.readFile(unrelated,'utf8'),'private unrelated bytes');
 assert.equal((await verify(source,p.manifest,{confirmed:true})).verified,true);const second=await prepare(parent,{confirmed:true});assert.notEqual(second.id,p.id);assert.equal((await verify(source,p.manifest,{confirmed:true})).verified,true);
});
test('fixture verifier refuses altered manifest arbitrary paths, linked ancestor, and only reads exact small synthetic names',async t=>{
 const parent=await fixture(t),p=await prepare(parent,{confirmed:true}),m=expected(p.id),target=path.join(parent,p.suggestedTargetFolder);await fs.mkdir(target);
 const outside=path.join(parent,'outside');await fs.mkdir(outside);const privateFile=path.join(outside,'private.txt');await fs.writeFile(privateFile,'keep private');
 const fake=path.join(outside,'shinian-sync-fixture-'+p.id);await fs.mkdir(fake);const badManifest=path.join(fake,'manifest.json');m.files[0].name='../../outside/private.txt';await fs.writeFile(badManifest,JSON.stringify(m));await assert.rejects(verify(target,badManifest,{confirmed:true}),/清单/);
 const manifest=expected(p.id),link=path.join(target,manifest.files[0].name);await fs.symlink(privateFile,link,process.platform==='win32'?'file':undefined).catch(async e=>{if(process.platform!=='win32'||!['EPERM','EACCES'].includes(e.code))throw e;await fs.mkdir(link);});
 const r=await verify(target,p.manifest,{confirmed:true});assert.equal(r.rows[0].status,'unverified');assert.equal(await fs.readFile(privateFile,'utf8'),'keep private');
 const alias=path.join(parent,'alias');await fs.symlink(target,alias,process.platform==='win32'?'junction':'dir');await assert.rejects(verify(alias,p.manifest,{confirmed:true}),/链接/);
 await assert.rejects(verify('relative',p.manifest,{confirmed:true}),/绝对路径/);assert.equal(await fs.readFile(privateFile,'utf8'),'keep private');
 const another=path.join(parent,'not-a-fixture');await fs.mkdir(another);await assert.rejects(verify(another,p.manifest,{confirmed:true}),/隔离目录/);
 const hidden=path.join(parent,'.SynologyWorkingDirectory');await fs.mkdir(hidden);await assert.rejects(prepare(hidden,{confirmed:true}),/内部工作目录/);
 const hard=path.join(target,manifest.files[1].name);await fs.link(privateFile,hard);const checked=await verify(target,p.manifest,{confirmed:true});assert.equal(checked.rows[1].status,'unverified');assert.equal(await fs.readFile(privateFile,'utf8'),'keep private');
});
test('CLI reports real success or missing fixtures as distinct exit codes without invoking network',async t=>{
 const parent=await fixture(t),program=path.resolve(__dirname,'../../scripts/sync-fixture.cjs'),p=await prepare(parent,{confirmed:true}),target=path.join(parent,p.suggestedTargetFolder);await fs.mkdir(target);
 const run=dir=>spawnSync(process.execPath,[program,'verify','--folder',dir,'--manifest',p.manifest,'--confirm-local'],{encoding:'utf8',timeout:30000});
 let r=run(target);assert.equal(r.status,2,r.stderr);assert.equal(JSON.parse(r.stdout).verified,false);
 r=run(p.source);assert.equal(r.status,0,r.stderr);assert.equal(JSON.parse(r.stdout).verified,true);
});
test('independent verifier detects real local sync output from engine, not merely manually copied fixture',async t=>{
 const {IncrementalSync}=require('../../src/main/incremental-sync'),{configureRecoveryRegistry}=require('../../src/main/recovery-registry');
 const parent=await fixture(t),p=await prepare(parent,{confirmed:true}),target=path.join(parent,p.suggestedTargetFolder);await fs.mkdir(target);
 configureRecoveryRegistry(path.join(parent,'recovery'));
 const cfg={history:[],syncProtectedRoots:[],watches:[]};
 const sync=new IncrementalSync({settings:()=>cfg,history:()=>cfg.history,save:async()=>{},trash:async()=>{throw Error('no recycling is allowed in this test')},cloudCheck:async()=>new Set()});
 const preview=await sync.preview(p.source,target);
 assert.deepEqual(preview.counts,{add:3,update:0,same:0,conflict:0,extra:0});
 assert.equal((await verify(target,p.manifest,{confirmed:true})).verified,false);
 const result=await sync.confirm(preview.token,{id:'fixture-check',label:'isolated test'});
 assert.equal(result.copied,3);assert.equal(result.blocked,0);
 assert.equal((await verify(p.source,p.manifest,{confirmed:true})).verified,true);
 assert.equal((await verify(target,p.manifest,{confirmed:true})).verified,true);
 assert.deepEqual((await sync.preview(p.source,target)).counts,{add:0,update:0,same:3,conflict:0,extra:0});
});
test('synthetic fixture verifies output of the actual protected archive custom rule, preserves all originals and does not replay',async t=>{
 const {processPathsNow}=require('../../src/main/pipeline'),{DateNormalizer}=require('../../src/main/dates-service'),{DuplicateIndex}=require('../../src/main/duplicate-index-service'),{configureRecoveryRegistry}=require('../../src/main/recovery-registry');
 const parent=await fixture(t),p=await prepare(parent,{confirmed:true}),target=path.join(parent,p.suggestedTargetFolder),sub=path.join(target,p.suggestedArchiveSubfolder),files=expected(p.id).files.map(x=>path.join(p.source,x.name));await fs.mkdir(target);
 const dates=new DateNormalizer(),index=new DuplicateIndex(path.join(parent,'index.sqlite'));configureRecoveryRegistry(path.join(parent,'recovery'));
 t.after(async()=>{await dates.close();await index.close();});
 const rule={id:'isolated-sync-fixture',name:'synthetic independent sync verification',enabled:true,kind:'file',sources:[p.source],destination:target,action:'copy',grouping:'custom',subfolderTemplate:'shinian-fixture',conflictPolicy:'skip',keywords:[]};
 const config={destination:target,syncProtectedRoots:[target],rules:[rule],history:[],watches:[],keywords:[],datePolicy:{enabled:false}};
 const run=preview=>processPathsNow({paths:files,preview,rules:true,configStore:{config,save:async()=>{}},dateNormalizer:dates,duplicateIndex:index,reportProgress:()=>{},currentTask:{id:'fixture-sync-archive',label:'synthetic test'},broadcast:()=>{},trash:async()=>assert.fail('no recycling'),cloudCheck:async()=>new Set()});
 const planned=await run(true);assert.equal(planned.length,3);assert.ok(planned.every(x=>x.action==='copy'&&x.syncProtection?.remoteStatus==='unverified'&&path.dirname(x.target)===sub));await assert.rejects(fs.access(sub));
 const result=await run(false);assert.equal(result.length,3);assert.ok(result.every(x=>!x.error&&!x.skipped&&x.syncProtection?.sourceRetained&&x.syncProtection.remoteStatus==='unverified'));
 assert.equal((await verify(p.source,p.manifest,{confirmed:true})).verified,true);assert.equal((await verify(sub,p.manifest,{confirmed:true})).verified,true);
 assert.deepEqual((await fs.readdir(sub)).sort(),expected(p.id).files.map(x=>x.name).sort());
 const ancestor=path.join(target,'other');await fs.mkdir(ancestor);await assert.rejects(verify(ancestor,p.manifest,{confirmed:true}),/隔离目录/);
 const repeat=await run(false);assert.ok(repeat.every(x=>x.skipped));assert.equal((await verify(sub,p.manifest,{confirmed:true})).verified,true);
});
