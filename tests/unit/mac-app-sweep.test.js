'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {validBundleId,bundleId,probeMac}=require('../../src/main/mac-app-sweep'),{normalizeInventory,candidatesForMac,AppSweepReview}=require('../../src/main/app-sweep-review');
const plist=id=>'<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>'+id+'</string></dict></plist>';
const extract=async bytes=>bytes.toString().match(/<string>([^<]+)<\/string>/)?.[1];
async function root(t){const r=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'shinian-mac-app-')));t.after(()=>fs.rm(r,{recursive:true,force:true,maxRetries:5,retryDelay:100}));return r;}
async function app(root,name,id){const dir=path.join(root,name+'.app'),p=path.join(dir,'Contents','Info.plist');await fs.mkdir(path.dirname(p),{recursive:true});await fs.writeFile(p,plist(id));return dir;}
test('bundle scan uses bounded metadata only, excludes system IDs and duplicate bundle identities',async t=>{
 const r=await root(t),a=path.join(r,'Applications'),b=path.join(r,'UserApplications');await fs.mkdir(a);await fs.mkdir(b);
 await app(a,'Photo Archive','org.example.photo');await app(b,'Other name','org.example.photo');await app(a,'System Fake','com.apple.system');await fs.mkdir(path.join(a,'not-an-app'));
 const inventory=await probeMac({roots:[a,b],extract});assert.equal(inventory.complete,true);assert.deepEqual(inventory.apps,[{key:'mac-bundle|org.example.photo',name:'Photo Archive',publisher:'org.example.photo'}]);
 if(process.platform!=='win32'){await fs.symlink('/System/Applications/Example.app',path.join(a,'System Alias.app'));assert.equal((await probeMac({roots:[a,b],extract})).complete,true);await fs.symlink(path.join(r,'external'),path.join(a,'Unknown Alias.app'));assert.equal((await probeMac({roots:[a,b],extract})).complete,false);}
 assert.equal(validBundleId('org.example'),false);assert.equal(validBundleId('../unsafe'),false);
});
test('linked or untrusted plist makes inventory incomplete and never reads target contents',async t=>{
 const r=await root(t),a=path.join(r,'Applications');await fs.mkdir(a);const dir=await app(a,'Bad','org.example.bad'),p=path.join(dir,'Contents','Info.plist'),outside=path.join(r,'private');await fs.writeFile(outside,'private');
 if(process.platform!=='win32'){await fs.unlink(p);await fs.symlink(outside,p);let called=false;const v=await probeMac({roots:[a],extract:async()=>{called=true;return 'org.example.bad';}});assert.equal(v.complete,false);assert.equal(called,false);await fs.unlink(p);}
 else await fs.unlink(p);
 await fs.writeFile(p,'<?xml version="1.0"?><!DOCTYPE plist [<!ENTITY x SYSTEM "file:///secret">]><plist/>');let called=false;await assert.rejects(bundleId(dir,async()=>{called=true;return 'org.example.bad';}),/清单格式/);assert.equal(called,false);await fs.writeFile(p,'<?xml version="1.0"?><!DOCTYPE plist SYSTEM "file:///secret"><plist/>');await assert.rejects(bundleId(dir,extract),/清单格式/);assert.equal(await fs.readFile(outside,'utf8'),'private');
});
test('macOS candidate scan matches only exact bundle ID directories, preserves source data and invalidates replacement tokens',async t=>{
 const r=await root(t),a=path.join(r,'Applications'),data=path.join(r,'Caches');await fs.mkdir(a);const installed=await app(a,'Photo Archive','org.example.photo');
 await fs.mkdir(path.join(data,'org.example.photo'),{recursive:true});await fs.writeFile(path.join(data,'org.example.photo','private.txt'),'keep');await fs.mkdir(path.join(data,'org.example'));
 const probe=async()=>normalizeInventory(await probeMac({roots:[a],extract})),review=new AppSweepReview(path.join(r,'baseline.sqlite'),{platform:'darwin',roots:[data],probe});assert.equal((await review.capture()).knownCount,1);await fs.rename(installed,path.join(r,'Archived.app'));
 const report=await review.review();assert.equal(report.candidates.length,1);assert.match(report.candidates[0].file,/org\.example\.photo$/);assert.equal(await review.locate(report.candidates[0].token),await fs.realpath(path.join(data,'org.example.photo')));
 assert.deepEqual(await candidatesForMac({publisher:'org.example'},[data]),[]);await fs.rename(path.join(data,'org.example.photo'),path.join(data,'moved'));await fs.mkdir(path.join(data,'org.example.photo'));await assert.rejects(review.locate(report.candidates[0].token),/身份/);assert.equal(await fs.readFile(path.join(data,'moved','private.txt'),'utf8'),'keep');
});
test('actual macOS plutil parses isolated synthetic application Info.plist without launching bundle',{skip:process.platform!=='darwin'},async t=>{
 const r=await root(t),a=path.join(r,'Applications');await fs.mkdir(a);await app(a,'Photo Archive','org.example.photo');const real=await probeMac({roots:[a]});assert.equal(real.complete,true);assert.equal(real.apps[0].publisher,'org.example.photo');
});

test('incomplete Mac inventory keeps bounded reason counts, never derives residual candidates or exposes app names in diagnostics',async t=>{
 const r=await root(t),a=path.join(r,'Applications');await fs.mkdir(a);await app(a,'Sensitive name','org.example.valid');
 await fs.writeFile(path.join(a,'malformed.app'),'not a bundle directory');const broken=await app(a,'Private broken','org.example.broken');await fs.writeFile(path.join(broken,'Contents','Info.plist'),'malformed');
 const raw=await probeMac({roots:[a],extract});assert.equal(raw.complete,false);
 assert.equal(raw.diagnostics.nonDirectoryBundles,1);assert.equal(raw.diagnostics.unreadableBundles,1);assert.equal(raw.apps.length,1);
 assert.ok(!JSON.stringify(raw.diagnostics).includes('Private'));
 const inventory=normalizeInventory({...raw,diagnostics:{...raw.diagnostics,path:'no',unknownAliases:'bad',budgetExceeded:500000}});
 assert.equal(inventory.diagnostics.unreadableBundles,1);assert.equal(inventory.diagnostics.path,undefined);assert.equal(inventory.diagnostics.budgetExceeded,undefined);
 const file=path.join(r,'baseline.sqlite'),review=new AppSweepReview(file,{platform:'darwin',probe:async()=>inventory,roots:[]});
 assert.equal((await review.review()).diagnostics.nonDirectoryBundles,1);await assert.rejects(review.capture(),/不完整/);await assert.rejects(fs.stat(file),{code:'ENOENT'});
});

test('only direct aliases to independently verified same-root bundles are deduplicated; chains and outside targets fail closed',{skip:process.platform==='win32'},async t=>{
 const r=await root(t),a=path.join(r,'Applications');await fs.mkdir(a);const actual=await app(a,'Original','org.example.local');
 await fs.symlink('Original.app',path.join(a,'Relative.app'));await fs.symlink(actual,path.join(a,'Absolute.app'));await fs.symlink('./Original.app',path.join(a,'DotRelative.app'));
 const verified=await probeMac({roots:[a],extract});assert.equal(verified.complete,true);assert.equal(verified.apps.length,1);assert.equal(verified.diagnostics.localAliases,3);
 let calls=0;await fs.symlink('Relative.app',path.join(a,'Chain.app'));await fs.symlink(path.join(r,'Outside.app'),path.join(a,'External.app'));await app(r,'Outside','org.example.outside');await fs.symlink('../Outside.app',path.join(a,'Nested.app'));await fs.symlink('Missing.app',path.join(a,'Missing Alias.app'));
 const incomplete=await probeMac({roots:[a],extract:async bytes=>{calls++;return extract(bytes);}});assert.equal(incomplete.complete,false);assert.equal(incomplete.diagnostics.localAliases,3);assert.equal(incomplete.diagnostics.unknownAliases,4);assert.equal(incomplete.diagnostics.aliasOutsideRoot,1);assert.equal(incomplete.diagnostics.aliasNested,1);assert.equal(incomplete.diagnostics.aliasUnverifiedTarget,2);assert.equal(calls,1);
 assert.equal(incomplete.apps[0].publisher,'org.example.local');
});
