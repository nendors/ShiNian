'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{parseLocalLink,parsePathDate,winKey,RecentUsage,configureRecentUsage}=require('../../src/main/recent-usage');
function link(target,{unicode=true,suffix='',flags=2,network=false,drive=3}={}){
 const header=Buffer.alloc(76);header.writeUInt32LE(76);Buffer.from('0114020000000000c000000000000046','hex').copy(header,4);header.writeUInt32LE(flags,20);
 const hdr=unicode?36:28,volume=Buffer.alloc(17);volume.writeUInt32LE(17);volume.writeUInt32LE(drive,4);volume.writeUInt32LE(16,12);
 const ansiBase=Buffer.from(target+'\0','ascii'),ansiSuffix=Buffer.from(suffix+'\0','ascii'),ub=unicode?Buffer.from(target+'\0','utf16le'):Buffer.alloc(0),us=unicode?Buffer.from(suffix+'\0','utf16le'):Buffer.alloc(0);
 const info=Buffer.alloc(hdr);info.writeUInt32LE(hdr+volume.length+ansiBase.length+ansiSuffix.length+ub.length+us.length,0);info.writeUInt32LE(hdr,4);info.writeUInt32LE(network?3:1,8);info.writeUInt32LE(hdr,12);info.writeUInt32LE(hdr+volume.length,16);info.writeUInt32LE(hdr+volume.length+ansiBase.length,24);if(unicode){info.writeUInt32LE(hdr+volume.length+ansiBase.length+ansiSuffix.length,28);info.writeUInt32LE(hdr+volume.length+ansiBase.length+ansiSuffix.length+ub.length,32);}
 return Buffer.concat([header,info,volume,ansiBase,ansiSuffix,ub,us]);
}
test('binary Shell Link parser reads direct local ANSI/Unicode path without launching, refuses network/arguments/traversal or invalid size',()=>{
 assert.equal(parseLocalLink(link('C:\\test\\a.txt',{unicode:false})),'C:\\test\\a.txt');
 assert.equal(parseLocalLink(link('C:\\资料\\测试.txt')),'C:\\资料\\测试.txt');
 assert.equal(parseLocalLink(link('C:\\folder\\',{suffix:'a.txt'})),'C:\\folder\\a.txt');
 assert.equal(parseLocalLink(link('C:\\test\\a.txt',{network:true})),null);assert.equal(parseLocalLink(link('C:\\test\\a.txt',{flags:2|32})),null);assert.equal(parseLocalLink(link('Z:\\test\\a.txt',{drive:4})),null);assert.equal(parseLocalLink(link('C:\\folder\\',{suffix:'..\\escape.txt'})),null);assert.equal(parseLocalLink(Buffer.alloc(100)),null);
});
test('macOS date parser uses strict Spotlight timestamp, no access-time fallback or unknown false negative',()=>{
 assert.equal(parsePathDate('2026-12-25 12:00:00 +0000'),Date.UTC(2026,11,25,12));
 assert.equal(parsePathDate('(null)'),null);assert.equal(parsePathDate('2026-02-30 12:00:00 +0000'),null);assert.equal(parsePathDate('bad'),null);
});
test('actual local Recent link files are read and hashed only; malformed and network links excluded',async t=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'shinian-recent-')));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));await fs.writeFile(path.join(root,'one.lnk'),link('C:\\test\\a.txt'));await fs.writeFile(path.join(root,'other.lnk'),link('Z:\\remote\\b.txt',{drive:4}));await fs.writeFile(path.join(root,'bad.lnk'),Buffer.alloc(90));
 const provider=new RecentUsage({platform:'win32',recentRoot:root});const records=await provider.scanWindows();assert.equal(records.size,1);assert.ok(records.has(winKey('C:\\test\\a.txt')));
});
test('condition reads actual selected file metadata through configured provider; missing or unsupported evidence blocks and Windows path record cannot authorize trash',async t=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'shinian-last-used-'))),file=path.join(root,'file.txt');t.after(async()=>{configureRecentUsage({platform:process.platform});await fs.rm(root,{recursive:true,force:true});});await fs.writeFile(file,'unchanged');const {evaluateRuleConditions,validateRuleConditions}=require('../../src/main/rule-sources'),{lstatExact}=require('../../src/main/exact-stat');
 const rule={id:'recent',name:'recent',enabled:true,action:'copy',kind:'any',conditionVersion:2,conditionTree:{type:'group',op:'all',children:[{type:'condition',key:'macLastUsedWithinDays',value:7}]}};
 const known=(await lstatExact(file)).birthtimeMs;configureRecentUsage({platform:'darwin',macProvider:async()=>known});assert.equal((await evaluateRuleConditions(rule,file,await lstatExact(file))).matched,true);
 configureRecentUsage({platform:'darwin',macProvider:async()=>null});await assert.rejects(evaluateRuleConditions(rule,file,await lstatExact(file)),/不存在可核验/);
 const before=await lstatExact(file);await fs.writeFile(file,'new bytes');let reads=0;configureRecentUsage({platform:'darwin',macProvider:async()=>{reads++;return known;}});
 await assert.rejects(evaluateRuleConditions(rule,file,before),/身份或版本变化/);assert.equal(reads,0);
 const oldRoot=process.env.OneDrive;try{process.env.OneDrive=root;await assert.rejects(evaluateRuleConditions(rule,file,await lstatExact(file)),/同步保护/);assert.equal(reads,0);}finally{if(oldRoot===undefined)delete process.env.OneDrive;else process.env.OneDrive=oldRoot;}
 const weak={...rule,action:'trash',conditionTree:{type:'group',op:'all',children:[{type:'condition',key:'windowsRecentRecordWithinDays',value:7}]}};assert.throws(()=>validateRuleConditions(weak),/不允许直接/);
});
test('recent metadata rejects linked or replaced parent with unchanged leaf identity and stale exact revision',async t=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'shinian-recent-parent-'))),dir=path.join(root,'folder'),moved=path.join(root,'old-folder'),file=path.join(dir,'file.txt');
 t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));await fs.mkdir(dir);await fs.writeFile(file,'original');
 const {lstatExact}=require('../../src/main/exact-stat'),{sameObjectId}=require('../../src/main/safe-install');const before=await lstatExact(file);let calls=0;
 // Synthetic Spotlight metadata uses the fixture's exact (possibly fractional) NTFS birthtime.
 // Anchor the injected clock to that same fixture instead of an unrelated wall-clock tick.
 const fixtureNow=Math.ceil(before.birthtimeMs)+1000;
 const provider=new RecentUsage({platform:'darwin',now:()=>fixtureNow,macProvider:async()=>{calls++;return before.birthtimeMs;}});
 assert.equal((await provider.lookup(file,'mac',before)).time,before.birthtimeMs);
 const future=new RecentUsage({platform:'darwin',now:()=>fixtureNow,macProvider:async()=>fixtureNow+1});
 await assert.rejects(future.lookup(file,'mac',before),/不存在可核验/);
 const older=new RecentUsage({platform:'darwin',now:()=>fixtureNow,macProvider:async()=>before.birthtimeMs-1});
 await assert.rejects(older.lookup(file,'mac',before),/不存在可核验/);
 await fs.writeFile(file,'modified');await assert.rejects(provider.lookup(file,'mac',before),/未变化/);assert.equal(calls,1);
 const revision=await lstatExact(file);provider.macProvider=async()=>{await fs.rename(dir,moved);await fs.symlink(moved,dir,process.platform==='win32'?'junction':'dir');return revision.birthtimeMs;};
 await assert.rejects(provider.lookup(file,'mac',revision));assert.ok(sameObjectId(revision,await lstatExact(file)));assert.equal(await fs.readFile(file,'utf8'),'modified');
 provider.macProvider=async()=>{throw Error('linked parent must block before native read');};await assert.rejects(provider.lookup(file,'mac'),/文件发生变化/);
});
test('Recent cache never reuses old path evidence through a replaced or linked directory',async t=>{
 const base=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'shinian-recent-cache-'))),root=path.join(base,'recent'),old=path.join(base,'old');t.after(()=>fs.rm(base,{recursive:true,force:true,maxRetries:5,retryDelay:100}));await fs.mkdir(root);await fs.writeFile(path.join(root,'one.lnk'),link('C:\\test\\a.txt'));
 const provider=new RecentUsage({platform:'win32',recentRoot:root});assert.ok((await provider.windowsRecords()).has(winKey('C:\\test\\a.txt')));
 await fs.rename(root,old);await fs.mkdir(root);await fs.writeFile(path.join(root,'two.lnk'),link('C:\\test\\b.txt'));
 const records=await provider.windowsRecords();assert.ok(!records.has(winKey('C:\\test\\a.txt')));assert.ok(records.has(winKey('C:\\test\\b.txt')));
 await fs.rename(root,path.join(base,'new'));await fs.symlink(old,root,process.platform==='win32'?'junction':'dir');await assert.rejects(provider.windowsRecords(),/文件发生变化/);
 assert.ok(await fs.stat(path.join(old,'one.lnk')));
});
