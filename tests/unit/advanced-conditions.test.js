'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {evaluateRuleConditions:evaluate,validateRuleConditions,evaluateOrderedRules,metadataDecision}=require('../../src/main/rule-sources');
const leaf=(key,value)=>({type:'condition',key,value});
const rule=(...children)=>({id:'advanced',enabled:true,name:'advanced',conditionVersion:2,conditionTree:{type:'group',op:'all',children}});
const timestamp=(y,m,d,h=12,n=0)=>new Date(y,m-1,d,h,n).getTime();
const stat={type:'file',mode:0o644,size:18,mtimeMs:timestamp(2026,12,25,18),birthtimeMs:timestamp(2026,12,21,8)};
test('exact name, start, end and negative extension use actual filename, not path or substring',async()=>{
 const r=rule(leaf('nameEquals','Invoice.TXT'),leaf('nameStarts','inv'),leaf('nameEnds','.txt'),leaf('extensionNot','exe,bat'));
 assert.equal((await evaluate(r,'/tmp/INVOICE.txt',stat)).matched,true);
 assert.equal((await evaluate(r,'/tmp/invoice2.txt',stat)).matched,false);
 assert.equal((await evaluate(rule(leaf('extensionNot','txt')),'invoice.txt',stat)).matched,false);
});
test('date intervals include the entire last local day; true birthtime missing fails closed',async()=>{
 assert.equal((await evaluate(rule(leaf('dateRange',{basis:'modified',from:'2026-12-25',to:'2026-12-25'})),'a.txt',stat)).matched,true);
 assert.equal((await evaluate(rule(leaf('dateRange',{basis:'modified',to:'2026-12-24'})),'a.txt',stat)).matched,false);
 assert.equal((await evaluate(rule(leaf('ageMax',{basis:'modified',days:1})),'a.txt',stat,{now:timestamp(2026,12,26,10)})).matched,true);
 assert.equal((await evaluate(rule(leaf('ageMax',{basis:'modified',days:1})),'a.txt',stat,{now:timestamp(2026,12,24,10)})).matched,false);
 assert.throws(()=>validateRuleConditions(rule(leaf('dateRange',{basis:'modified',from:'2026-02-30'}))),{code:'RULE_SCHEMA_INVALID'});
 const result=await evaluateOrderedRules([rule(leaf('dateRange',{basis:'created',from:'2026-12-01'})),{id:'later',enabled:true,action:'trash'}],'a.txt',{...stat,birthtimeMs:null});
 assert.equal(result.winner,null);assert.equal(result.evidence.blocked,true);assert.equal(result.error.code,'RULE_METADATA_UNAVAILABLE');
});
test('local weekday and overnight current window are evaluated by window start day',async()=>{
 const r=rule(leaf('currentWindow',{days:[1],start:'22:00',end:'02:00'}));
 assert.equal((await evaluate(r,'a.txt',stat,{now:timestamp(2026,12,21,22,0)})).matched,true);
 assert.equal((await evaluate(r,'a.txt',stat,{now:timestamp(2026,12,22,1,59)})).matched,true);
 assert.equal((await evaluate(r,'a.txt',stat,{now:timestamp(2026,12,22,2,0)})).matched,false);
 assert.equal((await evaluate(r,'a.txt',stat,{now:timestamp(2026,12,21,21,59)})).matched,false);
 assert.equal((await evaluate(rule(leaf('weekday',{basis:'created',days:[1]})),'a.txt',stat)).matched,true);
 assert.throws(()=>validateRuleConditions(rule(leaf('currentWindow',{days:[1],start:'09:00',end:'09:00'}))),{code:'RULE_SCHEMA_INVALID'});
});
test('current calendar date range uses evaluation clock instead of file date and fails closed on invalid clock',async()=>{
 const current=rule(leaf('dateRange',{basis:'current',from:'2026-12-24',to:'2026-12-26'}));
 validateRuleConditions(current);
 for(const [day,hour,expected] of [[23,23,false],[24,0,true],[26,23,true],[27,0,false]]) {
  const result=await evaluate(current,'a.txt',{...stat,mtimeMs:null,birthtimeMs:null},{now:timestamp(2026,12,day,hour,59)});
  assert.equal(result.matched,expected);
  assert.ok(result.checks.some(c=>c.detail.includes('当前本地时钟')));
 }
 assert.equal((await evaluate(rule(leaf('dateRange',{basis:'current',from:'2026-12-27'})),'a.txt',stat,{now:timestamp(2026,12,28)})).matched,true);
 assert.equal((await evaluate(rule(leaf('dateRange',{basis:'current',to:'2026-12-24'})),'a.txt',stat,{now:timestamp(2026,12,24,23,59)})).matched,true);
 assert.throws(()=>validateRuleConditions(rule(leaf('dateRange',{basis:'current',from:'2026-12-27',to:'2026-12-24'}))),{code:'RULE_SCHEMA_INVALID'});
 assert.throws(()=>validateRuleConditions(rule(leaf('ageMax',{basis:'current',days:1}))),{code:'RULE_SCHEMA_INVALID'});
 for(const leafNode of [current.conditionTree.children[0],leaf('weekday',{basis:'current',days:[1]}),leaf('currentWindow',{days:[1],start:'09:00',end:'18:00'})]){
  const result=await evaluateOrderedRules([rule(leafNode),{id:'later',enabled:true,action:'trash'}],'a.txt',stat,{now:NaN});
  assert.equal(result.winner,null);assert.equal(result.evidence.blocked,true);assert.equal(result.error.code,'RULE_METADATA_UNAVAILABLE');
 }
});
test('real relative depth chooses closest configured source; readonly bits do not claim lock detection',async()=>{
 const base=path.resolve('source'),nested=path.join(base,'inside'),file=path.join(nested,'deep','x.txt');
 const r={...rule(leaf('depth',{op:'eq',value:1}),leaf('readonly',true)),sources:[base,nested]};
 assert.equal((await evaluate(r,file,{...stat,mode:0o444})).matched,true);
 assert.equal((await evaluate(r,file,stat)).matched,false);
 await assert.rejects(evaluate({...r,sources:[path.resolve('other')]},file,{...stat,mode:0o444}),{code:'RULE_METADATA_UNAVAILABLE'});
 await assert.rejects(evaluate(rule(leaf('readonly',true)),file,{...stat,mode:null}),{code:'RULE_METADATA_UNAVAILABLE'});
});
test('direct child count uses actual file, directory and link types, hidden preference and no recursion',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'condition-count-'));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 await fs.writeFile(path.join(root,'a.txt'),'a');await fs.writeFile(path.join(root,'.hidden'),'h');await fs.mkdir(path.join(root,'nested'));await fs.writeFile(path.join(root,'nested','not-direct'),'n');await fs.symlink(path.join(root,'nested'),path.join(root,'linked'),process.platform==='win32'?'junction':'dir');
 const condition=(kind,value,hidden)=>leaf('childCount',{op:'eq',kind,value,includeHidden:hidden});
 assert.equal((await evaluate(rule(condition('all',4,true),condition('file',1,false),condition('folder',1,true)),root,{type:'directory'})).matched,true);
 const skipped=await evaluate(rule(leaf('nameEquals','not-this'),condition('all',3,true)),path.join(root,'missing'),{type:'directory'});
 assert.equal(skipped.matched,false);assert.equal(skipped.checks.find(c=>c.key==='childCount').status,'not-evaluated');
 await assert.rejects(evaluate(rule(condition('all',1,true)),path.join(root,'linked'),{type:'directory'}),{code:'RULE_METADATA_UNAVAILABLE'});
});
test('negative and empty text require complete plain-text evidence, never infer absence from OCR or encoding failure',async()=>{
 let calls=0;const read=async()=>{calls++;return 'Approved report';};
 const negative=rule(leaf('contentNotContains','draft'));
 assert.equal((await evaluate(negative,'report.txt',stat,{extractText:read})).matched,true);
 assert.equal((await evaluate(rule(leaf('contentNotContains','approved')),'report.txt',stat,{extractText:read})).matched,false);
 assert.equal((await evaluate(rule(leaf('contentEmpty',true)),'report.txt',stat,{extractText:async()=> ' \n\t '})).matched,true);
 await assert.rejects(evaluate(negative,'scan.png',stat,{extractText:read}),{code:'RULE_METADATA_UNAVAILABLE'});assert.equal(calls,2);
 await assert.rejects(evaluate(negative,'binary.txt',stat,{extractText:async()=> 'bad\uFFFD'}),{code:'RULE_METADATA_UNAVAILABLE'});
 assert.equal(metadataDecision(negative,'report.txt',stat),'content');
});
test('actual pipeline evaluates advanced text and prevents fallback trash for unverified negative OCR',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'advanced-pipeline-')),dates=new (require('../../src/main/dates-service').DateNormalizer)(),index=new (require('../../src/main/duplicate-index-service').DuplicateIndex)(path.join(root,'index.sqlite'));
 t.after(async()=>{try{await dates.close();}finally{try{await index.close();}finally{await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});}}});
 const good=path.join(root,'keep.txt'),unknown=path.join(root,'keep.png'),destination=path.join(root,'archive');await fs.writeFile(good,'approved');await fs.writeFile(unknown,'fixture image not decoded');
 const config={rules:[{...rule(leaf('nameStarts','keep'),leaf('contentNotContains','draft')),sources:[root],destination,action:'copy',grouping:'year'},{id:'fallback',enabled:true,name:'trash',action:'trash',kind:'file',sources:[root]}],history:[],watches:[root],destination,datePolicy:{enabled:false}};
 let extracted=0;
 const result=await require('../../src/main/pipeline').processPathsNow({paths:[good,unknown],rules:true,configStore:{config,save:async()=>{}},dateNormalizer:dates,duplicateIndex:index,contentRecognizer:{text:async file=>{extracted++;assert.equal(file,good);return fs.readFile(file,'utf8');}},reportProgress:()=>{},currentTask:{id:'advanced-test',label:'整理'},broadcast:()=>{},trash:async()=>assert.fail('unknown content must block fallback'),cloudCheck:async()=>new Set()});
 const copied=result.find(x=>x.source===good),blocked=result.find(x=>x.source===unknown);
 assert.equal(await fs.readFile(copied.target,'utf8'),'approved');assert.equal(await fs.readFile(good,'utf8'),'approved');assert.match(blocked.error,/不能|否定/);assert.equal(await fs.readFile(unknown,'utf8'),'fixture image not decoded');assert.equal(extracted,1);
});

test('basename and no-extension are distinct from entire name, true header does not trust extension',async t=>{
 const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),{evaluateRuleConditions}=require('../../src/main/rule-sources'),filesystem=require('../../src/main/filesystem');
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'shinian-file-kind-')));t.after(()=>fs.rm(root,{recursive:true,force:true}));const file=path.join(root,'报告.txt'),dot=path.join(root,'.env'),dir=path.join(root,'folder.txt');
 await fs.writeFile(file,Buffer.from('%PDF-1.7\nbody'));await fs.writeFile(dot,'value');await fs.mkdir(dir);
 const r=(key,value)=>({id:'advanced-kind',kind:'any',conditionVersion:2,conditionTree:{type:'group',op:'all',children:[{type:'condition',key,value}]}});
 assert.equal((await evaluateRuleConditions(r('baseNameEquals','报告'),file,await filesystem.lstat(file))).matched,true);
 assert.equal((await evaluateRuleConditions(r('baseNameRegex','^报告$'),file,await filesystem.lstat(file))).matched,true);
 assert.equal((await evaluateRuleConditions(r('baseNameRegex','txt$'),file,await filesystem.lstat(file))).matched,false);
 assert.equal((await evaluateRuleConditions(r('nameEquals','报告'),file,await filesystem.lstat(file))).matched,false);
 assert.equal((await evaluateRuleConditions(r('baseNameNotContains','报告'),file,await filesystem.lstat(file))).matched,false);
 assert.equal((await evaluateRuleConditions(r('fileKind','pdf'),file,await filesystem.lstat(file))).matched,true);
 assert.equal((await evaluateRuleConditions(r('fileKind','png'),file,await filesystem.lstat(file))).matched,false);
 assert.equal((await evaluateRuleConditions(r('extensionNone',true),dot,await filesystem.lstat(dot))).matched,true);
 assert.equal((await evaluateRuleConditions(r('extensionNone',true),dir,await filesystem.lstat(dir))).matched,false);
 assert.equal((await evaluateRuleConditions(r('baseNameEquals','folder.txt'),dir,await filesystem.lstat(dir))).matched,true);
});

test('local download origin extracts only host, matches true subdomains and ignores token, credentials or malformed values',()=>{
 const {parseZone,matchesHost,normalizeHost}=require('../../src/main/download-origin');
 const info=parseZone('[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://docs.example.com/download?secret=123\r\nReferrerUrl=https://example.net/path#token');
 assert.deepEqual(info,{hosturl:'docs.example.com',referrerurl:'example.net'});
 assert.equal(matchesHost(info.hosturl,{host:'example.com',includeSubdomains:true}),true);
 assert.equal(matchesHost(info.hosturl,{host:'evil-example.com',includeSubdomains:true}),false);
 assert.equal(matchesHost('example.com.evil.test',{host:'example.com',includeSubdomains:true}),false);
 assert.equal(matchesHost(info.hosturl,{host:'example.com',includeSubdomains:false}),false);
 assert.equal(normalizeHost('https://example.com'),null);
 assert.deepEqual(parseZone('[ZoneTransfer]\nHostUrl=https://user:pass@example.com/a'),{});
 assert.throws(()=>parseZone('[ZoneTransfer]\nHostUrl=https://example.com\nHostUrl=https://evil.test'),/重复/);
});
test('actual Windows alternate download stream gives local positive match, missing source is unknown', {skip:process.platform!=='win32'}, async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-zone-')),file=path.join(root,'a.txt');
 t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));await fs.writeFile(file,'download');
 const metadata=await require('../../src/main/filesystem').lstat(file);
 const r=rule(leaf('downloadHost',{field:'hosturl',host:'example.com',includeSubdomains:true}));
 await assert.rejects(evaluate(r,file,metadata),{code:'RULE_METADATA_UNAVAILABLE'});
 await fs.writeFile(file+':Zone.Identifier','[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://docs.example.com/path?token=hide\r\n');
 const updated=await require('../../src/main/filesystem').lstat(file);
 assert.equal((await evaluate(r,file,updated)).matched,true);assert.equal((await evaluate(rule(leaf('downloadHost',{field:'hosturl',host:'evil.test',includeSubdomains:true})),file,updated)).matched,false);
});
test('recursive child count is explicit, uses actual nested identity snapshots, excludes entire dot subtrees and preserves legacy direct count',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'condition-recursive-count-'));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 await fs.mkdir(path.join(root,'nested','deeper'),{recursive:true});await fs.mkdir(path.join(root,'.hidden','inside'),{recursive:true});
 for(const name of ['a.txt','nested/b.txt','nested/deeper/c.txt','.hidden/inside/d.txt','.dot'])await fs.writeFile(path.join(root,name),'data');
 const cond=(kind,value,includeHidden,scope)=>leaf('childCount',{op:'eq',kind,value,includeHidden,...(scope?{scope}:{})}),meta={type:'directory'};
 assert.equal((await evaluate(rule(cond('all',4,true)),root,meta)).matched,true);
 assert.equal((await evaluate(rule(cond('all',9,true,'recursive'),cond('file',5,true,'recursive'),cond('folder',4,true,'recursive')),root,meta)).matched,true);
 assert.equal((await evaluate(rule(cond('all',5,false,'recursive'),cond('file',3,false,'recursive'),cond('folder',2,false,'recursive')),root,meta)).matched,true);
 assert.throws(()=>validateRuleConditions({...rule(cond('all',5,false,'recursive')),action:'trash'}),/不允许直接触发回收站/);
 assert.throws(()=>validateRuleConditions(rule(cond('all',1,true,'anything'))),{code:'RULE_SCHEMA_INVALID'});
 await fs.symlink(path.join(root,'nested'),path.join(root,'linked'),process.platform==='win32'?'junction':'dir');
 await assert.rejects(evaluate(rule(cond('all',10,true,'recursive')),root,meta),/链接|特殊文件/);
});
test('real nested addition between two recursive count snapshots causes unknown and no decision',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'condition-recursion-race-'));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 await fs.mkdir(path.join(root,'nested'));await fs.writeFile(path.join(root,'nested','before.txt'),'old');
 const tree=require('../../src/main/directory-tree'),worker=require('../../src/main/filesystem-worker'),snapshot=tree.snapshotTree;
 let calls=0;t.mock.method(tree,'snapshotTree',async(...args)=>{const result=await snapshot(...args);if(++calls===1)await fs.writeFile(path.join(root,'nested','new.txt'),'competing change');return result;});
 await assert.rejects(worker.countDescendants(root,true,()=>{}),{code:'FILE_CHANGED'});assert.equal(calls,2);assert.equal(await fs.readFile(path.join(root,'nested','new.txt'),'utf8'),'competing change');
});
test('download source path matches actual origin fields on segment boundaries without query, fragments or URL credentials',()=>{
 const origin=require('../../src/main/download-origin'),value={field:'hosturl',host:'example.com',includeSubdomains:true,scheme:'https',pathname:'/reports/2026',match:'segmentPrefix'};
 const zone=url=>'[ZoneTransfer]\r\nHostUrl='+url+'\r\n';
 assert.equal(origin.matchZonePath(zone('https://docs.example.com/reports/2026/score.pdf?token=secret#secret'),value),true);
 assert.equal(origin.matchZonePath(zone('https://example.com/reports/2026'),value),true);
 assert.equal(origin.matchZonePath(zone('https://example.com/reports/20260/file'),value),false);
 assert.equal(origin.matchZonePath(zone('http://example.com/reports/2026'),value),false);
 assert.equal(origin.matchZonePath(zone('https://example.com.evil.test/reports/2026'),value),false);
 assert.equal(origin.matchZonePath(zone('https://example.com/reports/2026/more'),{...value,match:'exact'}),false);
 assert.throws(()=>origin.matchZonePath(zone('https://user:password@example.com/reports/2026'),value),{code:'RULE_METADATA_UNAVAILABLE'});
 for(const pathname of ['/reports?token=abc','/reports#id','//evil.test','/a/../b','/x%zz','/a\\b'])assert.equal(origin.validPathRule({...value,pathname}),false);
 assert.throws(()=>validateRuleConditions({...rule(leaf('downloadPath',value)),action:'trash'}),/不允许直接用来源路径/);
 assert.throws(()=>validateRuleConditions(rule(leaf('downloadPath',{...value,pathname:'/x?q=secret'}))),{code:'RULE_SCHEMA_INVALID'});
});
test('actual Windows source path rule returns only boolean and evidence never includes raw query or pathname',{skip:process.platform!=='win32'},async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-zone-path-')),file=path.join(root,'fixture.txt');t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));await fs.writeFile(file,'content');
 const value={field:'hosturl',host:'example.com',includeSubdomains:false,scheme:'https',pathname:'/reports',match:'segmentPrefix'},r=rule(leaf('downloadPath',value)),system=require('../../src/main/filesystem');
 await assert.rejects(evaluate(r,file,await system.lstat(file)),{code:'RULE_METADATA_UNAVAILABLE'});
 await fs.writeFile(file+':Zone.Identifier','[ZoneTransfer]\r\nHostUrl=https://example.com/reports/private-file?token=secret-token#secret-fragment\r\n');
 const result=await evaluate(r,file,await system.lstat(file));assert.equal(result.matched,true);assert.deepEqual(await system.downloadOrigin(file,value),{matched:true});
 for(const secret of ['private-file','secret-token','secret-fragment'])assert.equal(JSON.stringify(result).includes(secret),false);
 assert.equal((await evaluate(rule(leaf('downloadPath',{...value,pathname:'/other'})),file,await system.lstat(file))).matched,false);
});

test('macOS source matches only valid local HTTP(S) metadata, ignores query and fragments and blocks direct recycle',()=>{
 const {matchList,validRule,decodeBinary}=require('../../src/main/mac-download-origin');
 const v={host:'example.com',includeSubdomains:true,scheme:'https',pathname:'/reports/2026',match:'segmentPrefix'};
 assert.equal(matchList(['https://docs.example.com/reports/2026/a.pdf?secret=private#fragment'],v,true),true);
 assert.equal(matchList(['https://docs.example.com/reports/20260/a.pdf'],v,true),false);
 assert.equal(matchList(['https://example.com.evil.test/reports/2026'],v,true),false);
 for(const list of [[],['file:///private'],['https://user:pass@example.com/reports/2026'],['https://example.com/reports/2026',{}]])assert.throws(()=>matchList(list,v,true),{code:'RULE_METADATA_UNAVAILABLE'});
 assert.equal(validRule({...v,pathname:'/reports?secret'},true),false);
 assert.throws(()=>decodeBinary(Buffer.from('<?xml version="1.0"?><plist/>')),{code:'RULE_METADATA_UNAVAILABLE'});
 assert.throws(()=>validateRuleConditions({...rule(leaf('macDownloadHost',v)),action:'trash'}),{code:'RULE_SCHEMA_INVALID'});
 assert.throws(()=>validateRuleConditions({...rule(leaf('macDownloadPath',v)),action:'trash'}),{code:'RULE_SCHEMA_INVALID'});
});
test('actual macOS binary where-from attribute is evaluated through filesystem worker without returning URLs',{skip:process.platform!=='darwin'},async t=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'shinian-where-from-'))),file=path.join(root,'plain.txt');
 t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));await fs.writeFile(file,'local fixture');
 const backend=require('../../src/main/filesystem'),attrs=require('../../src/main/posix-xattrs'),origin=require('../../src/main/mac-download-origin');
 const v={host:'example.com',includeSubdomains:true,scheme:'https',pathname:'/reports/2026',match:'segmentPrefix'};
 await assert.rejects(evaluate(rule(leaf('macDownloadPath',v)),file,await backend.lstat(file)),{code:'RULE_METADATA_UNAVAILABLE'});
 const bytes=Buffer.from('YnBsaXN0MDCiAQJfEEpodHRwczovL2RvY3MuZXhhbXBsZS5jb20vcmVwb3J0cy8yMDI2L2EucGRmP3Rva2VuPXByaXZhdGUtZml4dHVyZSNmcmFnbWVudF8QG2h0dHBzOi8vZXhhbXBsZS5uZXQvbGFuZGluZwgLWAAAAAAAAAEBAAAAAAAAAAMAAAAAAAAAAAAAAAAAAAB2','base64');
 attrs.set(file,origin.ATTR,bytes);
 const u=await evaluate(rule(leaf('macDownloadPath',v)),file,await backend.lstat(file));
 assert.equal(u.matched,true);assert.ok(!JSON.stringify(u).includes('private-fixture'));assert.ok(!JSON.stringify(u).includes('docs.example.com'));
 assert.deepEqual(await backend.macDownloadOrigin(file,{...v,pathname:'/reports/20260'},true),{matched:false});
 assert.deepEqual(await backend.macDownloadOrigin(file,{host:'example.net',includeSubdomains:false},false),{matched:true});
 assert.equal(await fs.readFile(file,'utf8'),'local fixture');assert.deepEqual(attrs.get(file,origin.ATTR),bytes);
 const link=path.join(root,'linked.txt');await fs.symlink(file,link);await assert.rejects(backend.macDownloadOrigin(link,v,true),{code:'RULE_METADATA_UNAVAILABLE'});
});

test('Finder tag, color and comment conditions are bounded, fail closed, separate from local tags and reject direct recycle',async()=>{
 const finder=require('../../src/main/mac-finder-metadata');
 const tags=['Archive\n6','合同\n4','private-label\n0','No color'];
 assert.equal(finder.matches('macFinderTag','Archive',tags),true);
 assert.equal(finder.matches('macFinderTag','archive',tags),false);
 assert.equal(finder.matches('macFinderTag','合同',tags),true);
 assert.equal(finder.matches('macFinderColor','red',tags),true);
 assert.equal(finder.matches('macFinderColor','blue',tags),true);
 assert.equal(finder.matches('macFinderColor','green',tags),false);
 assert.equal(finder.matches('macFinderCommentContains','合同','Private comment: 合同 2026'),true);
 assert.equal(finder.matches('macFinderCommentContains','private','Private comment'),true);
 for(const data of [['Archive\n9'],['Archive\n'],['Archive\n6',{}],['\0bad'],Array(129).fill('x'),{}])assert.throws(()=>finder.matches('macFinderTag','Archive',data),{code:'RULE_METADATA_UNAVAILABLE'});
 assert.throws(()=>finder.matches('macFinderCommentContains','hello','binary\0comment'),{code:'RULE_METADATA_UNAVAILABLE'});
 assert.equal(finder.validRule('macFinderColor','none'),false);
 assert.equal(finder.validRule('macFinderTag','bad\n6'),false);
 for(const [key,value] of [['macFinderTag','Archive'],['macFinderColor','red'],['macFinderCommentContains','合同']]){
  assert.throws(()=>validateRuleConditions({...rule(leaf(key,value)),action:'trash'}),{code:'RULE_SCHEMA_INVALID'});
  assert.equal(metadataDecision(rule(leaf(key,value)),'report.txt',stat),'regex');
 }
 if(process.platform!=='darwin')await assert.rejects(finder.matchFinder(path.resolve('nonexistent.txt'),'macFinderTag','Archive'),{code:'RULE_METADATA_UNAVAILABLE'});
});
test('Finder binary plist scalar/array decoder validates object bounds and rejects unsupported types on every platform',()=>{
 const {decodeBinary}=require('../../src/main/mac-finder-metadata');
 const tags=Buffer.from('YnBsaXN0MDCjAQIDWUFyY2hpdmUKNmRUCFQMAAoANF8QD3ByaXZhdGUtbGFiZWwKMAgMFh8AAAAAAAABAQAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAMQ==','base64');
 const comment=Buffer.from('YnBsaXN0MDBvEBgAUAByAGkAdgBhAHQAZQAgAGMAbwBtAG0AZQBuAHQAOgAgVAhUDAAgADIAMAAyADYIAAAAAAAAAQEAAAAAAAAAAQAAAAAAAAAAAAAAAAAAADs=','base64');
 assert.deepEqual(decodeBinary(tags),['Archive\n6','合同\n4','private-label\n0']);
 assert.equal(decodeBinary(comment),'Private comment: 合同 2026');
 for(const [source,position,value] of [[tags,8,0xd3],[tags,9,0],[tags,10,255],[tags,tags.length-26,0],[tags,tags.length-25,0],[tags,49,9],[comment,8,0x4f],[comment,10,255],[comment,11,0xd8]]){
  const bad=Buffer.from(source);bad[position]=value;assert.throws(()=>decodeBinary(bad),{code:'RULE_METADATA_UNAVAILABLE'});
 }
 for(const bad of [Buffer.alloc(0),Buffer.alloc(65537),tags.subarray(0,-1),Buffer.from('not a plist')])assert.throws(()=>decodeBinary(bad),{code:'RULE_METADATA_UNAVAILABLE'});
});
test('real macOS Finder tag and comment xattrs through worker, no raw values in rule evidence',{skip:process.platform!=='darwin'},async t=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'shinian-finder-metadata-'))),file=path.join(root,'plain.txt');
 t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));await fs.writeFile(file,'local fixture');
 const backend=require('../../src/main/filesystem'),attrs=require('../../src/main/posix-xattrs'),finder=require('../../src/main/mac-finder-metadata');
 await assert.rejects(evaluate(rule(leaf('macFinderTag','Archive')),file,await backend.lstat(file)),{code:'RULE_METADATA_UNAVAILABLE'});
 const tags=Buffer.from('YnBsaXN0MDCjAQIDWUFyY2hpdmUKNmRUCFQMAAoANF8QD3ByaXZhdGUtbGFiZWwKMAgMFh8AAAAAAAABAQAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAMQ==','base64');
 const comment=Buffer.from('YnBsaXN0MDBvEBgAUAByAGkAdgBhAHQAZQAgAGMAbwBtAG0AZQBuAHQAOgAgVAhUDAAgADIAMAAyADYIAAAAAAAAAQEAAAAAAAAAAQAAAAAAAAAAAAAAAAAAADs=','base64');
 attrs.set(file,finder.ATTRS.macFinderTag,tags);attrs.set(file,finder.ATTRS.macFinderCommentContains,comment);
 for(const [key,value,expected]of [['macFinderTag','Archive',true],['macFinderTag','absent',false],['macFinderColor','red',true],['macFinderColor','green',false],['macFinderCommentContains','合同',true],['macFinderCommentContains','absent',false]]){
  const result=await evaluate(rule(leaf(key,value)),file,await backend.lstat(file));assert.equal(result.matched,expected);assert.equal(JSON.stringify(result).includes('private-label'),false);assert.equal(JSON.stringify(result).includes('Private comment'),false);
  assert.deepEqual(await backend.macFinderMetadata(file,key,value),{matched:expected});
 }
 const link=path.join(root,'linked.txt');await fs.symlink(file,link);await assert.rejects(backend.macFinderMetadata(link,'macFinderTag','Archive'),{code:'RULE_METADATA_UNAVAILABLE'});
 assert.deepEqual(attrs.get(file,finder.ATTRS.macFinderTag),tags);assert.deepEqual(attrs.get(file,finder.ATTRS.macFinderCommentContains),comment);assert.equal(await fs.readFile(file,'utf8'),'local fixture');
 const malformed=Buffer.from('YnBsaXN0MDChAVViYWQKOQgKAAAAAAAAAQEAAAAAAAAAAgAAAAAAAAAAAAAAAAAAABA=','base64');
 // The copy helper deliberately creates only; an existing attribute must be preserved.
 assert.throws(()=>attrs.set(file,finder.ATTRS.macFinderTag,malformed),{code:'POSIX_XATTR_UNAVAILABLE'});
 assert.deepEqual(attrs.get(file,finder.ATTRS.macFinderTag),tags);
 const bad=path.join(root,'malformed.txt');await fs.writeFile(bad,'malformed fixture');attrs.set(bad,finder.ATTRS.macFinderTag,malformed);
 await assert.rejects(backend.macFinderMetadata(bad,'macFinderTag','bad'),{code:'RULE_METADATA_UNAVAILABLE'});
 assert.deepEqual(attrs.get(bad,finder.ATTRS.macFinderTag),malformed);assert.equal(await fs.readFile(bad,'utf8'),'malformed fixture');
});
