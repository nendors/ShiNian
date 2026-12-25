'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {normalizePaused,isPaused,insidePaused,setPausedRoot}=require('../../src/main/watch-pause');
const {monitoredPaths,processPathsNow}=require('../../src/main/pipeline'),retry=require('../../src/main/retry-policy');
const {ConfigStore}=require('../../src/main/config-store');
test('scoped pause uses real path boundaries and protects parent directory moves',()=>{
 const base=path.resolve('watch'),child=path.join(base,'child'),other=path.join(base,'child-two');
 assert.equal(isPaused(base,[child]),true);assert.equal(isPaused(path.join(child,'item'),[child]),true);assert.equal(isPaused(other,[child]),false);
 assert.equal(insidePaused(base,[child]),false);assert.equal(insidePaused(child,[child]),true);
 assert.deepEqual(setPausedRoot([],child,true,[base,child]),[child]);assert.deepEqual(setPausedRoot([child],child,false,[child]),[]);
 assert.throws(()=>setPausedRoot([],other,true,[base]),/不属于/);assert.throws(()=>normalizePaused(['relative']),/绝对/);
});
test('real monitored scan and direct rule processing do not access paused descendants or mutate a containing folder',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-pause-')),paused=path.join(root,'paused'),other=path.join(root,'other'),a=path.join(paused,'a.txt'),b=path.join(other,'b.txt');t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 await fs.mkdir(paused);await fs.mkdir(other);await fs.writeFile(a,'paused source');await fs.writeFile(b,'active source');
 const r={id:'rule',name:'rule',enabled:true,kind:'file',sources:[root,paused],destination:path.join(root,'archive'),recursive:true,action:'move'},cfg={rules:[r],history:[],watches:[root,paused],pausedWatchRoots:[paused]};
 const found=await monitoredPaths(cfg,()=>false);assert.ok(found.includes(b));assert.ok(!found.includes(a));assert.ok(!found.includes(paused));
 const [one,two]=await processPathsNow({paths:[a,root],rules:true,configStore:{config:cfg,save:async()=>assert.fail('paused does not record history')},dateNormalizer:{prepare:async()=>assert.fail('paused does not read or normalize dates')},reportProgress:()=>{},broadcast:()=>{}});
 assert.equal(one.pauseBlocked,true);assert.equal(two.pauseBlocked,true);assert.equal(cfg.history.length,0);assert.equal(await fs.readFile(a,'utf8'),'paused source');
});
test('paused pending item does not starve later eligible automatic retry',()=>{
 const root=path.resolve('watch'),blocked=path.join(root,'paused','1.txt'),active=path.join(root,'active.txt');const items=[blocked,active].map(source=>({source,verificationPending:true,retryAfter:0,rules:true}));
 assert.deepEqual(retry.due(items,100,1,row=>!isPaused(row.source,[path.join(root,'paused')])),[{source:active,rules:true}]);
});
test('scoped pause persists across settings reload and old settings default to empty',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-pause-settings-')),file=path.join(root,'settings.json'),folder=path.join(root,'source');t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 await fs.writeFile(file,JSON.stringify({watches:[folder],rules:[{id:'r',name:'r',enabled:true,sources:[folder]}],history:[]}));let store=new ConfigStore(file);const cfg=await store.load();assert.deepEqual(cfg.pausedWatchRoots,[]);cfg.pausedWatchRoots=setPausedRoot([],folder,true,cfg.watches);await store.save();
 store=new ConfigStore(file);assert.deepEqual((await store.load()).pausedWatchRoots,[folder]);
});
test('generated ZIP and shortcut directories are excluded from monitored recursive intake',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-output-exclusion-')),configFile=path.join(root,'settings.json'),source=path.join(root,'source'),zip=path.join(source,'zip-out'),shortcut=path.join(source,'links');
 t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const store=new ConfigStore(configFile);await store.load();store.applyRuleUpdate({rules:[{id:'r',name:'workflow',enabled:true,sources:[source],destination:path.join(root,'main'),action:'copy',workflowVersion:1,workflow:[{id:'z',type:'zip',directory:zip,conflictPolicy:'rename'},{id:'s',type:'shortcut',directory:shortcut,conflictPolicy:'rename'}]}]});
 assert.equal(store.excluded(path.join(zip,'archive.zip')),true);assert.equal(store.excluded(path.join(shortcut,'archive.zip.lnk')),true);assert.equal(store.excluded(path.join(source,'new.txt')),false);
});

test('explicit local media library output is excluded from recursive watch intake',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-media-exclusion-')),configFile=path.join(root,'settings.json'),source=path.join(root,'source'),library=path.join(source,'pictures');
 t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const store=new ConfigStore(configFile);await store.load();store.applyRuleUpdate({rules:[{id:'media',name:'Media',enabled:true,sources:[source],destination:path.join(root,'main'),action:'copy',workflowVersion:1,workflow:[{id:'library',type:'mediaLibrary',libraryType:'photo',directory:library,conflictPolicy:'rename',confirmLibrary:true}]}]});
 assert.equal(store.excluded(path.join(library,'photo.png')),true);assert.equal(store.excluded(path.join(source,'new.png')),false);
});
