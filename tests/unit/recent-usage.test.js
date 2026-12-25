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
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-recent-'));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));await fs.writeFile(path.join(root,'one.lnk'),link('C:\\test\\a.txt'));await fs.writeFile(path.join(root,'other.lnk'),link('Z:\\remote\\b.txt',{drive:4}));await fs.writeFile(path.join(root,'bad.lnk'),Buffer.alloc(90));
 const provider=new RecentUsage({platform:'win32',recentRoot:root});const records=await provider.scanWindows();assert.equal(records.size,1);assert.ok(records.has(winKey('C:\\test\\a.txt')));
});
test('condition reads actual selected file metadata through configured provider; missing or unsupported evidence blocks and Windows path record cannot authorize trash',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-last-used-')),file=path.join(root,'file.txt');t.after(async()=>{configureRecentUsage({platform:process.platform});await fs.rm(root,{recursive:true,force:true});});await fs.writeFile(file,'unchanged');const {evaluateRuleConditions,validateRuleConditions}=require('../../src/main/rule-sources'),{lstatExact}=require('../../src/main/exact-stat');
 const rule={id:'recent',name:'recent',enabled:true,action:'copy',kind:'any',conditionVersion:2,conditionTree:{type:'group',op:'all',children:[{type:'condition',key:'macLastUsedWithinDays',value:7}]}};
 const known=(await lstatExact(file)).birthtimeMs;configureRecentUsage({platform:'darwin',macProvider:async()=>known});assert.equal((await evaluateRuleConditions(rule,file,await lstatExact(file))).matched,true);
 configureRecentUsage({platform:'darwin',macProvider:async()=>null});await assert.rejects(evaluateRuleConditions(rule,file,await lstatExact(file)),/不存在可核验/);
 const weak={...rule,action:'trash',conditionTree:{type:'group',op:'all',children:[{type:'condition',key:'windowsRecentRecordWithinDays',value:7}]}};assert.throws(()=>validateRuleConditions(weak),/不允许直接/);
});
