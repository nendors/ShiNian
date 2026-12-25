'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {captureConfig,extractCaptures,expandCaptures}=require('../../src/main/capture-variables');
const {RuleRegexService}=require('../../src/main/rule-regex-service');
const {plan,diagnose}=require('../../src/main/organizer'),{processPathsNow}=require('../../src/main/pipeline'),{DateNormalizer}=require('../../src/main/dates-service'),{DuplicateIndex}=require('../../src/main/duplicate-index-service'),{configureRecoveryRegistry}=require('../../src/main/recovery-registry');
function ruleFor(root){return{id:'capture',name:'办公文件捕获',enabled:true,kind:'file',sources:[root],destination:path.join(root,'archive'),grouping:'custom',action:'copy',captureVersion:1,capturePattern:'^(?<school>[^_]+)_(?<seq>\\d+)_(?<date>\\d{8})\\.txt$',captureDefinitions:[{name:'school',type:'text'},{name:'seq',type:'integer'},{name:'date',type:'date'}],subfolderTemplate:'{capture.school}/{capture.date:yyyy-MM}',renameTemplate:'{capture.date:yyyyMMdd}_{capture.seq:pad4}{ext}',conflictPolicy:'rename'};}
test('typed captures render stable names; invalid dates, unknown formats, traversal and undefined optional groups fail closed',async()=>{
 const rule=ruleFor('/tmp');const v=await extractCaptures(rule,'学校_007_20261225.txt');assert.equal(expandCaptures('{capture.school}/{capture.date:yyyy-MM}/{capture.seq:pad4}',v),'学校/2026-12/0007');
 await assert.rejects(extractCaptures(rule,'学校_007_20260230.txt'),/日期/);await assert.rejects(extractCaptures(rule,'unmatched.txt'),/不符合/);
 assert.throws(()=>captureConfig({...rule,subfolderTemplate:'a/../{capture.school}'}),/相对目录/);
 assert.throws(()=>captureConfig({...rule,subfolderTemplate:'a\\..\\{capture.school}'}),/相对目录/);
 assert.throws(()=>captureConfig({...rule,renameTemplate:'{capture.seq:upper}{ext}'}),/格式/);
 assert.throws(()=>captureConfig({...rule,captureVersion:null}),/显式启用/);
 const opt={...rule,capturePattern:'^(?<school>[^_]+)(?:_(?<seq>\\d+))?_(?<date>\\d{8})\\.txt$'};
 await assert.rejects(extractCaptures(opt,'学校_20261225.txt'),/缺少/);
});
test('actual named capture regex uses worker timeout and remains usable afterward',async t=>{
 const service=new RuleRegexService({timeoutMs:40,startTimeoutMs:10000});t.after(()=>service.close());
 await assert.rejects(service.capture('^(?<x>(a|aa)+)$','a'.repeat(4000)+'!'),{code:'RULE_REGEX_TIMEOUT'});
 // Rate-limit the intentionally pathological pattern to 40 ms, then use
 // the real production execution budget for the healthy post-restart test.
 service.timeoutMs=1000;
 assert.deepEqual(await service.capture('^(?<ok>[^.]+)\\.txt$','中文.txt'),{matched:true,captures:[['ok','中文']]});
});
test('real planning, diagnostic and pipeline produce same typed capture directory, with source kept',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-capture-')),source=path.join(root,'中学_007_20261225.txt'),rule=ruleFor(root);await fs.writeFile(source,'actual capture bytes');configureRecoveryRegistry(path.join(root,'recovery'));
 const config={rules:[rule],watches:[root],destination:rule.destination,datePolicy:{enabled:false},history:[]},dates=new DateNormalizer(),index=new DuplicateIndex(path.join(root,'index.sqlite'));
 t.after(async()=>{await dates.close();await index.close();await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
 const p=await plan(source,config,true);assert.equal(p.target,path.join(rule.destination,'中学','2026-12','20261225_0007.txt'));assert.equal(p.ruleEvidence.capture.status,'matched');
 const d=await diagnose(source,config);assert.equal(d.rules[0].previewTarget,p.target);assert.equal(d.blocked,false);
 const [r]=await processPathsNow({paths:[source],rules:true,configStore:{config,save:async()=>{}},dateNormalizer:dates,duplicateIndex:index,reportProgress:()=>{},currentTask:{id:'capture',label:'capture'},broadcast:()=>{},trash:async()=>assert.fail('no recycle')});
 assert.equal(r.target,p.target);assert.equal(await fs.readFile(r.target,'utf8'),'actual capture bytes');assert.equal(await fs.readFile(source,'utf8'),'actual capture bytes');
});
test('capture mismatch on the first matching rule blocks rather than falling through to later trash',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-capture-fail-')),source=path.join(root,'unmatched.txt');await fs.writeFile(source,'keep');t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const first=ruleFor(root),config={rules:[first,{id:'trash',enabled:true,kind:'file',sources:[root],action:'trash'}],watches:[root],datePolicy:{enabled:false}};
 await assert.rejects(plan(source,config,true),e=>e.ruleEvidence?.blocked&&e.ruleEvidence.blockedByRuleId==='capture');const d=await diagnose(source,config);assert.equal(d.blocked,true);assert.equal(await fs.readFile(source,'utf8'),'keep');
});
