const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {NameReview,candidates}=require('../../src/main/name-review');
const {NameLearning}=require('../../src/main/name-learning');
const {ContentRecognizer}=require('../../src/main/content');
const {configureRecoveryRegistry,inspectRecoveryTransaction}=require('../../src/main/recovery-registry');
const {undo,persistUndoHistory}=require('../../src/main/undo');
async function fixture(t){const dir=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-name-review-')),db=path.join(dir,'content.sqlite'),reader=new ContentRecognizer(db),history=[],settings={nameLearning:true};let saved=0;
 t.after(async()=>{await reader.close();await fs.rm(dir,{recursive:true,force:true});});
 configureRecoveryRegistry(path.join(dir,'recovery'));
 const review=new NameReview({history:()=>history,settings:()=>settings,recognizer:reader,dataDirectory:path.join(dir,'app-data'),saveHistory:async()=>{saved++}});
 async function add(id,name,text){const target=path.join(dir,name);await fs.writeFile(target,text);history.push({id,target,source:'original-'+id,action:'move'});return target;}
 return{dir,db,reader,history,settings,review,add,saved:()=>saved};}
test('offline name suggestions use explicit label/heading and verified date, preserve extension, no arbitrary paragraph guesses or personal numbers',()=>{
 const x=candidates('标题：项目验收通知\n日期：2026年12月25日\n正文内容','untitled.pdf');
 assert.equal(x.options[0].name,'项目验收通知.pdf');assert.equal(x.options[1].name,'2026-12-25_项目验收通知.pdf');
 assert.equal(candidates('正文随意描述一个很长的过程','x.pdf').options.length,0);
 assert.equal(candidates('标题：证件编号1234567890','x.pdf').options.length,0);
 assert.equal(candidates('标题：办公通知\n2026年2月31日','x.pdf').date,null);
});
test('real local text preview does not create cache, list candidate and rename only on confirmation',async t=>{
 const f=await fixture(t),file=await f.add('x','未命名.txt','标题：项目归档通知\n2026年12月25日\n内容证据');
 assert.equal(f.review.list().items[0].id,'x');
 const preview=await f.review.prepare('x');assert.equal(preview.offline,true);assert.match(preview.excerpt,/内容证据/);
 assert.ok(preview.options.some(x=>x.name==='项目归档通知.txt'));
 await assert.rejects(fs.access(f.db));assert.equal(await fs.readFile(file,'utf8'),'标题：项目归档通知\n2026年12月25日\n内容证据');assert.equal(f.saved(),0);
 const r=await f.review.confirm(preview.token,'项目归档通知.txt',true);assert.equal(r.learned,true);assert.equal(f.saved(),1);
 assert.equal(await fs.readFile(r.updated.target,'utf8'),'标题：项目归档通知\n2026年12月25日\n内容证据');await assert.rejects(fs.access(file));await assert.rejects(f.review.confirm(preview.token,'other.txt',false));
 const model=await fs.readFile(path.join(f.dir,'app-data','name-learning.json'),'utf8');assert.ok(!model.includes('内容证据')&&!model.includes('项目归档通知'));
});
test('changed file and occupied destination after preview both refuse rename, preserve originals',async t=>{
 const f=await fixture(t),source=await f.add('x','未命名.txt','标题：部门会议通知');
 let p=await f.review.prepare('x');await fs.writeFile(source,'modified');await assert.rejects(f.review.confirm(p.token,'新名.txt',false),/变更/);assert.equal(await fs.readFile(source,'utf8'),'modified');
 p=await f.review.prepare('x');const target=path.join(f.dir,'新名.txt');await fs.writeFile(target,'existing');await assert.rejects(f.review.confirm(p.token,'新名.txt',false),/同名/);assert.equal(await fs.readFile(source,'utf8'),'modified');assert.equal(await fs.readFile(target,'utf8'),'existing');
 p=await f.review.prepare('x');await assert.rejects(f.review.confirm(p.token,'新名.exe',false),/扩展名/);
 f.settings.nameReviewEnabled=false;await assert.rejects(f.review.prepare('x'),/关闭/);
});
test('real PDF first page and local Office paragraph preview, no persistence of extracted text',async t=>{
 const f=await fixture(t),{PDFDocument,StandardFonts}=require('pdf-lib'),pdf=await PDFDocument.create(),page=pdf.addPage();page.drawText('Contract Report',{x:50,y:700,font:await pdf.embedFont(StandardFonts.Helvetica),size:24});const file=path.join(f.dir,'unknown.pdf');await fs.writeFile(file,await pdf.save());
 const v=await f.reader.text(file,{preview:true});assert.match(v.text,/Contract Report/);assert.match(v.image,/^data:image\/png;base64,/);
 const zip=new(require('jszip'))();zip.file('word/document.xml','<w:document xmlns:w="test"><w:p><w:r><w:t>项目归档通知</w:t></w:r></w:p><w:p><w:r><w:t>正文内容很多很多</w:t></w:r></w:p></w:document>');const office=path.join(f.dir,'unknown.docx');await fs.writeFile(office,await zip.generateAsync({type:'nodebuffer'}));
 const read=await f.reader.text(office,{preview:true});assert.match(read.text,/项目归档通知\n正文/);assert.equal(candidates(read.text,'unknown.docx').options[0].name,'项目归档通知.docx');await assert.rejects(fs.access(f.db));
});
test('local increment: three independent confirmed examples, no false preference for unrelated content, reset without file information',async t=>{
 const f=await fixture(t),model=new NameLearning(path.join(f.dir,'model.json')),text='项目采购归档通知 资格审核 组织会议';
 for(let i=0;i<3;i++){const p=await model.prepare(text,{},'i'+i);assert.equal(p.prediction,null);await model.add(p.vector,'date-title',p.exampleId,p.generation);}
 let p=await model.prepare(text,{},'new');assert.equal(p.prediction.style,'date-title');assert.equal(p.prediction.examples,3);
 assert.equal((await model.prepare('汽车维修驾驶交通新能源',{},'other')).prediction,null);
 const raw=await fs.readFile(path.join(f.dir,'model.json'),'utf8');assert.ok(!raw.includes('办公')&&!raw.includes('i0'));
 await model.reset();assert.equal((await model.status()).examples,0);assert.equal((await model.prepare(text,{},'new')).prediction,null);
});

test('explicit metadata scan includes unrecorded files, skips private and protected roots, then creates real undoable local history on confirmation',async t=>{
 const f=await fixture(t),root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-selected-names-'));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const sub=path.join(root,'sub'),protectedDir=path.join(root,'sync'),hidden=path.join(root,'.shinian-verified-copy-test');await fs.mkdir(sub);await fs.mkdir(protectedDir);await fs.mkdir(hidden);
 const source=path.join(sub,'未命名.txt'),direct=path.join(root,'untitled.txt');await fs.writeFile(source,'标题：项目采购审批通知');await fs.writeFile(direct,'标题：项目采购计划方案');await fs.writeFile(path.join(protectedDir,'未命名.txt'),'private');await fs.writeFile(path.join(hidden,'untitled.txt'),'recovery');
 f.settings.syncProtectedRoots=[protectedDir];
 const outside=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-outside-names-'));t.after(()=>fs.rm(outside,{recursive:true,force:true}));await fs.writeFile(path.join(outside,'untitled.txt'),'outside');await fs.symlink(outside,path.join(root,'outside-link'),process.platform==='win32'?'junction':'dir');
 const shallow=await f.review.scan(root,false);assert.equal(shallow.count,1);const deep=await f.review.scan(root,true);assert.equal(deep.count,2);
 assert.equal(f.review.list({scope:'history'}).total,0);const candidates=f.review.list({scope:'selected'});assert.equal(candidates.total,2);const candidate=candidates.items.find(x=>x.file===source);assert.equal(candidate.scan,true);
 const preview=await f.review.prepare(candidate.id);assert.equal(f.saved(),0);assert.match(preview.excerpt,/项目采购审批通知/);
 const result=await f.review.confirm(preview.token,'项目采购审批通知.txt',false);assert.equal(f.saved(),1);assert.equal(f.history.length,1);assert.equal(result.updated.manualNameReview,true);assert.ok(result.updated.undoFingerprint);
 const retained=result.updated.copyRecovery;assert.equal((await inspectRecoveryTransaction(retained.id)).phase,'custody-retained');assert.equal(await fs.readFile(retained.quarantined,'utf8'),'标题：项目采购审批通知');assert.equal(await fs.readFile(result.updated.target,'utf8'),'标题：项目采购审批通知');await assert.rejects(fs.access(source));
 const reversed=await undo(result.updated);f.history[0]=reversed;await persistUndoHistory({save:async()=>{}},[reversed]);assert.equal(await fs.readFile(source,'utf8'),'标题：项目采购审批通知');
 assert.equal(await fs.readFile(path.join(protectedDir,'未命名.txt'),'utf8'),'private');
});
test('metadata-scanned identity changes fail before content preview; reselecting invalidates detached preview tokens',async t=>{
 const f=await fixture(t),root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-stale-names-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const file=path.join(root,'untitled.txt');await fs.writeFile(file,'first');await f.review.scan(root,true);let item=f.review.list({scope:'selected'}).items[0];await fs.writeFile(file,'changed contents');await assert.rejects(f.review.prepare(item.id),/变化/);
 await f.review.rescan();item=f.review.list({scope:'selected'}).items[0];const p=await f.review.prepare(item.id);await f.review.rescan();await assert.rejects(f.review.confirm(p.token,'new.txt',false),/过期/);assert.equal(await fs.readFile(file,'utf8'),'changed contents');
});

test('unrecorded-file rename retains recovery data when durable history save fails, not a silent unrecorded move',async t=>{
 const f=await fixture(t),root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-name-save-fault-'));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const file=path.join(root,'untitled.txt');await fs.writeFile(file,'标题：保存失败测试通知');
 await f.review.scan(root,true);const p=await f.review.prepare(f.review.list({scope:'selected'}).items[0].id);
 f.review.saveHistory=async()=>{throw Error('synthetic history write failure');};
 await assert.rejects(f.review.confirm(p.token,'保存失败测试通知.txt',false),/history write failure/);const h=f.history[0];assert.ok(h.copyRecovery.id);
 assert.notEqual((await inspectRecoveryTransaction(h.copyRecovery.id)).phase,'completed');assert.equal(await fs.readFile(h.copyRecovery.quarantined,'utf8'),'标题：保存失败测试通知');assert.equal(await fs.readFile(h.target,'utf8'),'标题：保存失败测试通知');
});
test('concurrent initial previews share one local generation; reset invalidates every pending feedback token',async t=>{
 const f=await fixture(t),model=new NameLearning(path.join(f.dir,'generation.json')),text='项目归档安排通知';
 const initial=await Promise.all(Array.from({length:5},(_,i)=>model.prepare(text,{},'initial-'+i)));
 assert.equal(new Set(initial.map(x=>x.generation)).size,1);
 assert.equal(await model.add(initial[0].vector,'title',initial[0].exampleId,initial[0].generation),true);
 await model.reset();
 assert.equal(await model.add(initial[1].vector,'title',initial[1].exampleId,initial[1].generation),false);
 assert.equal((await model.status()).examples,0);
 const fresh=await model.prepare(text,{},'after-reset');assert.notEqual(fresh.generation,initial[0].generation);
 assert.equal(await model.add(['invalid',...fresh.vector.slice(1)],'title',fresh.exampleId,fresh.generation),false);
 assert.equal(await model.add(fresh.vector,'title',fresh.exampleId,fresh.generation),true);
 assert.equal((await new NameLearning(path.join(f.dir,'generation.json')).status()).examples,1);
});
test('local model refuses linked records and external replacements rather than overwriting their bytes',async t=>{
 const f=await fixture(t),file=path.join(f.dir,'protected-model.json'),model=new NameLearning(file),text='项目采购审批通知与数据审核';
 const p=await model.prepare(text,{},'one');assert.equal(await model.add(p.vector,'title',p.exampleId,p.generation),true);
 const original=await fs.readFile(file);const sibling=path.join(f.dir,'another-model.json');await fs.link(file,sibling);
 await assert.rejects(new NameLearning(file).status(),/不安全/);
 await fs.unlink(sibling);
 const replacement=path.join(f.dir,'replacement.json');await fs.writeFile(replacement,original);await fs.rename(file,sibling);await fs.rename(replacement,file);
 await assert.rejects(model.reset(),/外部变化/);assert.deepEqual(await fs.readFile(file),original);assert.deepEqual(await fs.readFile(sibling),original);
 const linkedDir=path.join(f.dir,'linked-parent');await fs.symlink(f.dir,linkedDir,process.platform==='win32'?'junction':'dir');
 await assert.rejects(new NameLearning(path.join(linkedDir,'protected-model.json')).status());
});
test('reset while a real file preview is open permits the confirmed rename without relearning erased patterns',async t=>{
 const f=await fixture(t),source=await f.add('pending','未命名.txt','标题：项目采购审批通知\n正文：办公项目合同审核');
 const p=await f.review.prepare('pending');assert.ok(p.options.some(x=>x.name==='项目采购审批通知.txt'));
 await f.review.learner.reset();
 const done=await f.review.confirm(p.token,'项目采购审批通知.txt',true);
 assert.equal(done.learned,false);assert.equal((await f.review.learner.status()).examples,0);
 assert.equal(await fs.readFile(done.updated.target,'utf8'),'标题：项目采购审批通知\n正文：办公项目合同审核');await assert.rejects(fs.access(source));
});
test('metadata-only status page reports real identity history and unsettled transactions without reading file contents or creating a state database',async t=>{
 const f=await fixture(t),file=await f.add('known','unknown.txt','private body, never preview'),rs=require('../../src/main/rule-state'),{lstatExact}=require('../../src/main/exact-stat'),stateFile=path.join(f.dir,'rule-state.sqlite'),rule={id:'fixture-rule',name:'Recorded rule',action:'copy',destination:path.join(f.dir,'archive')};
 rs.configureRuleState(stateFile);const st=await lstatExact(file);
 f.review.recognizer={text:async()=>assert.fail('status page must not read content')};
 try{
  await assert.rejects(f.review.statusPage([]),/30/);await assert.rejects(f.review.statusPage(['known','known']),/30/);await assert.rejects(f.review.statusPage([file]),/候选/);
  let page=await f.review.statusPage(['known']);assert.equal(page.readOnly,true);assert.equal(page.rows[0].status,'no-record');await assert.rejects(fs.access(stateFile));await assert.rejects(fs.access(f.db));
  await rs.observeBatch([{file,stat:st}],[],1000);page=await f.review.statusPage(['known']);assert.equal(page.rows[0].status,'observed');assert.equal(page.rows[0].observed.first_seen,1000);
  rs.recordSuccess([{id:'historical',target:file,ruleStateEvidence:rs.makeSuccessEvidence(rule,st)}],2000);
  page=await f.review.statusPage(['known']);assert.equal(page.rows[0].status,'historical-success');assert.equal(page.rows[0].successes[0].last_success,2000);
  const target=path.join(f.dir,'unused.txt'),attempt=rs.beginCopy({source:file,target},rule,st,'a'.repeat(64));
  rs.recordCopyHistory([{copyAttemptId:attempt.id,id:'failed',target,error:'synthetic failure'}]);
  page=await f.review.statusPage(['known']);assert.equal(page.rows[0].status,'blocked');assert.equal(page.rows[0].pending[0].phase,'failed');assert.equal(page.rows[0].successes.length,1);await assert.rejects(fs.access(target));
  f.settings.syncProtectedRoots=[f.dir];page=await f.review.statusPage(['known']);assert.equal(page.rows[0].status,'unknown');assert.match(page.rows[0].reason,/保护/);assert.equal(page.rows[0].successes,undefined);f.settings.syncProtectedRoots=[];
  const provider=path.join(f.dir,'.synologyworkingdirectory');await fs.mkdir(provider);const providerFile=path.join(provider,'private.txt');await fs.writeFile(providerFile,'private');f.history.push({id:'provider',target:providerFile});
  const alias=path.join(f.dir,'APP-DATA');await fs.mkdir(alias);const aliasFile=path.join(alias,'private.txt');await fs.writeFile(aliasFile,'private');f.history.push({id:'private-alias',target:aliasFile});
  page=await f.review.statusPage(['provider','private-alias']);assert.equal(page.rows.length,2);for(const row of page.rows){assert.equal(row.status,'unknown');assert.match(row.reason,/保护/);}
  f.history.length=0;await f.review.scan(f.dir,false);const scanned=f.review.list({scope:'selected',mode:'all'}).items.find(x=>x.file===file);assert.ok(scanned);await fs.writeFile(file,'different bytes');page=await f.review.statusPage([scanned.id]);assert.equal(page.rows[0].status,'unknown');assert.match(page.rows[0].reason,/变化/);
  assert.equal(await fs.readFile(file,'utf8'),'different bytes');assert.equal(f.saved(),0);await assert.rejects(fs.access(f.db));
 }finally{rs.closeRuleState();}
});

test('local learning distinguishes adjacent 64-bit file identities and retains ambiguous legacy samples without double counting',async t=>{
 const f=await fixture(t),{learningIdentity}=require('../../src/main/name-review'),{lstatExact}=require('../../src/main/exact-stat');
 const a={dev:1,ino:Number(9007199254740992n),devExact:'1',inoExact:'9007199254740992',birthtimeNsExact:'1700000000000000000'};
 const b={...a,ino:Number(9007199254740993n),inoExact:'9007199254740993'};
 assert.equal(a.ino,b.ino);const x=learningIdentity(a),y=learningIdentity(b);assert.notEqual(x.id,y.id);assert.equal(x.legacyId,y.legacyId);
 assert.deepEqual(learningIdentity({...a,ino:42,inoExact:'42'}),{id:'file:1:42',legacyId:null});
 assert.equal(learningIdentity({dev:1,ino:42}),null);assert.equal(learningIdentity({...a,birthtimeNsExact:'0'}),null);
 const text='项目采购归档通知 资格审核 组织会议',model=new NameLearning(path.join(f.dir,'exact-samples.json'));
 const px=await model.prepare(text,{},x.id,x.legacyId),py=await model.prepare(text,{},y.id,y.legacyId);
 assert.notEqual(px.exampleId,py.exampleId);assert.equal(px.legacyExampleId,py.legacyExampleId);
 assert.equal(await model.add(px.vector,'title',px.exampleId,px.generation,px.legacyExampleId),true);
 assert.equal(await model.add(py.vector,'title',py.exampleId,py.generation,py.legacyExampleId),true);
 assert.equal(await model.add(px.vector,'title-date',px.exampleId,px.generation,px.legacyExampleId),true);
 assert.equal((await model.status()).examples,2);
 const priorModel=new NameLearning(path.join(f.dir,'legacy-samples.json')),prior=await priorModel.prepare(text,{},x.legacyId);
 assert.equal(await priorModel.add(prior.vector,'title',prior.exampleId,prior.generation),true);
 const ambiguous=await priorModel.prepare(text,{},x.id,x.legacyId);assert.equal(ambiguous.legacyAmbiguous,true);
 const old=await fs.readFile(priorModel.file);
 assert.equal(await priorModel.add(ambiguous.vector,'title-date',ambiguous.exampleId,ambiguous.generation,ambiguous.legacyExampleId),false);
 assert.equal((await priorModel.status()).examples,1);assert.deepEqual(await fs.readFile(priorModel.file),old);
 const sf=await f.add('actual','unknown.txt',text),link=path.join(f.dir,'hardlink.txt');await fs.link(sf,link);
 assert.deepEqual(learningIdentity(await lstatExact(sf)),learningIdentity(await lstatExact(link)));
 const stored=await fs.readFile(model.file,'utf8');assert.ok(!stored.includes(a.inoExact)&&!stored.includes(b.inoExact)&&!stored.includes(text));
});

test('unsupported hardlink UNKNOWN uses native exclusive same-directory rename, persists journal and can undo',async t=>{
 const f=await fixture(t),root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-exclusive-name-'));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const file=path.join(root,'untitled.txt');await fs.writeFile(file,'标题：独占改名测试通知');
 await f.review.scan(root,true);const p=await f.review.prepare(f.review.list({scope:'selected'}).items[0].id);
 const service=require('../../src/main/filesystem');let calls=0;t.mock.method(service,'link',async()=>{calls++;throw Object.assign(Error("UNKNOWN: unknown error, link 'synthetic'"),{code:'UNKNOWN',syscall:'link'});});
 const before=await fs.stat(file,{bigint:true}),done=await f.review.confirm(p.token,'独占改名测试通知.txt',false);assert.equal(await fs.readFile(done.updated.target,'utf8'),'标题：独占改名测试通知');await assert.rejects(fs.access(file));
 if(['linux','darwin','win32'].includes(process.platform)){assert.equal(calls,0);const d=done.updated.copyRecovery;assert.ok(d.nativeMove&&d.custodyVersion===2);assert.equal((await fs.stat(done.updated.target,{bigint:true})).ino,before.ino);assert.equal(await fs.readFile(d.quarantined,'utf8'),'标题：独占改名测试通知');assert.notEqual((await fs.stat(d.quarantined,{bigint:true})).ino,before.ino);}
 else{assert.equal(calls,1);assert.equal(done.updated.nativeNameRename,true);}
 const reversed=await undo(done.updated);await persistUndoHistory({save:async()=>{}},[reversed]);assert.equal(await fs.readFile(file,'utf8'),'标题：独占改名测试通知');await assert.rejects(fs.access(done.updated.target));
 if(['linux','darwin','win32'].includes(process.platform)){assert.equal(reversed.undoRecovery.kind,'move');const d=reversed.undoRecovery.copyRecovery;assert.equal((await inspectRecoveryTransaction(d.id)).phase,'custody-retained');assert.equal(await fs.readFile(d.quarantined,'utf8'),'标题：独占改名测试通知');}
 else{assert.equal(reversed.undoRecovery.kind,'rename');assert.equal((await inspectRecoveryTransaction(reversed.undoRecovery.id)).phase,'completed');}
});
test('unsupported link fallback does not execute if a competing target arrives',async t=>{
 const f=await fixture(t),file=await f.add('x','untitled.txt','original bytes'),target=path.join(f.dir,'existing.txt');const p=await f.review.prepare('x');
 const service=require('../../src/main/filesystem');let calls=0,recovery;
 if(['linux','darwin','win32'].includes(process.platform)){const win=process.platform==='win32',handoff=win?require('../../src/main/windows-retained-io'):require('../../src/main/custody-handoff'),method=win?'moveFile':'moveBound',move=handoff[method];t.mock.method(handoff,method,async plan=>{calls++;await fs.writeFile(target,'competing',{flag:'wx'});return move(plan);});}
 else t.mock.method(service,'link',async()=>{calls++;await fs.writeFile(target,'competing',{flag:'wx'});throw Object.assign(Error("UNKNOWN: unknown error, link 'synthetic'"),{code:'UNKNOWN',syscall:'link'});});
 await assert.rejects(f.review.confirm(p.token,'existing.txt',false),e=>{recovery=e.retainedTarget;return true;});assert.equal(calls,1);assert.equal(await fs.readFile(file,'utf8'),'original bytes');assert.equal(await fs.readFile(target,'utf8'),'competing');
 if(['linux','darwin','win32'].includes(process.platform)){assert.ok(recovery);assert.equal(await fs.readFile(path.join(recovery,'original'),'utf8'),'original bytes');}
});
test('unsupported link fallback retains durable rename recovery journal when history storage fails',async t=>{
 const f=await fixture(t),root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-exclusive-fault-'));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const file=path.join(root,'untitled.txt');await fs.writeFile(file,'original bytes');await f.review.scan(root,true);const p=await f.review.prepare(f.review.list({scope:'selected'}).items[0].id);
 const service=require('../../src/main/filesystem');t.mock.method(service,'link',async()=>{throw Object.assign(Error("UNKNOWN: unknown error, link 'fixture'"),{code:'UNKNOWN',syscall:'link'});});
 f.review.saveHistory=async()=>{throw Error('synthetic history failure');};
 await assert.rejects(f.review.confirm(p.token,'renamed.txt',false),/history failure/);
 assert.equal(await fs.readFile(path.join(root,'renamed.txt'),'utf8'),'original bytes');
 const names=await fs.readdir(root);
 if(['linux','darwin','win32'].includes(process.platform)){const retained=names.find(n=>n.startsWith('.shinian-verified-move-native-'));assert.ok(retained);assert.equal(await fs.readFile(path.join(root,retained,'original'),'utf8'),'original bytes');assert.equal((await inspectRecoveryTransaction(retained.slice('.shinian-verified-move-native-'.length))).phase,'source-cleanup-finished');}
 else assert.ok(names.some(n=>n.startsWith('.shinian-rename-recovery-')));
});

test('number suffix cleanup previews existing name without overwrite; safe alternate retains both files',async t=>{
 const f=await fixture(t),source=await f.add('left','报告(1).txt','标题：不同内容通知'),target=await f.add('right','报告.txt','已有原版');
 const p=await f.review.prepare('left');assert.ok(p.options.some(o=>o.name==='报告.txt'));
 const check=await f.review.checkTarget(p.token,'报告.txt');
 assert.equal(check.status,'collision');assert.equal(check.target,target);assert.equal(check.currentId,'left');assert.ok(check.existingId);assert.ok(check.alternate.includes('保留副本'));
 await assert.rejects(f.review.confirm(p.token,'报告.txt',false),/同名/);
 assert.equal(await fs.readFile(source,'utf8'),'标题：不同内容通知');assert.equal(await fs.readFile(target,'utf8'),'已有原版');
 await f.review.confirm(p.token,check.alternate,false);
 assert.equal(await fs.readFile(target,'utf8'),'已有原版');assert.equal(await fs.readFile(path.join(f.dir,check.alternate),'utf8'),'标题：不同内容通知');
});
test('when the normalized collision is a directory no destructive comparison is offered',async t=>{
 const f=await fixture(t),source=await f.add('left','报告(1).txt','标题：项目方案'),target=path.join(f.dir,'报告.txt');
 await fs.mkdir(target);
 const p=await f.review.prepare('left'),check=await f.review.checkTarget(p.token,'报告.txt');
 assert.equal(check.status,'collision');assert.equal(check.existingId,undefined);assert.equal(check.currentId,undefined);
 assert.match(check.reason,/不是独立/);assert.equal(await fs.readFile(source,'utf8'),'标题：项目方案');assert.equal((await fs.stat(target)).isDirectory(),true);
});

test('learning evidence excludes the current file and ambiguous legacy identity from independent votes',async t=>{
 const f=await fixture(t),m=new NameLearning(path.join(f.dir,'independent.json')),content='项目采购归档通知 资格审核 组织会议';
 for(const id of ['first','second','third']){
  const p=await m.prepare(content,{},id);assert.equal(await m.add(p.vector,'title',p.exampleId,p.generation),true);
 }
 const self=await m.prepare(content,{},'first');
 assert.equal(self.count,3);assert.equal(self.independentCount,2);assert.equal(self.prediction,null);
 const other=await m.prepare(content,{},'new');
 assert.equal(other.independentCount,3);assert.equal(other.prediction.examples,3);
 const legacy=await m.prepare(content,{},'exact','first');
 assert.equal(legacy.legacyAmbiguous,true);assert.equal(legacy.independentCount,2);assert.equal(legacy.prediction,null);
});

test('preview only labels a recommendation if its actual template exists; abstains on no title and disabled learning',async t=>{
 const f=await fixture(t),content='标题：项目采购归档通知\n资格审核 组织会议';
 for(let i=0;i<3;i++){
  const p=await f.review.learner.prepare(content+'\n2026年12月25日',{},'other-'+i);
  assert.equal(await f.review.learner.add(p.vector,'date-title',p.exampleId,p.generation),true);
 }
 const dated=await f.add('dated','未命名日期.txt',content+'\n2026年12月25日');
 const p=await f.review.prepare('dated');assert.equal(p.learning.state,'recommended');assert.equal(p.learning.canLearn,true);
 assert.equal(p.learned.style,'date-title');assert.equal(p.options[0].name,'2026-12-25_项目采购归档通知.txt');assert.equal(p.learned.examples,3);
 const nodate=await f.add('nodate','未命名无日期.txt',content);
 const q=await f.review.prepare('nodate');assert.equal(q.learned,null);assert.equal(q.learning.state,'style-unavailable');assert.equal(q.options[0].style,'title');assert.equal(q.learning.canLearn,true);
 assert.equal(await fs.readFile(nodate,'utf8'),content);assert.equal(f.saved(),0);
 const unknown=await f.add('unknown','图片(1).txt','随意的正文内容无法生成标题');
 const r=await f.review.prepare('unknown');assert.equal(r.learning.state,'no-template');assert.equal(r.learning.canLearn,false);assert.equal(r.learned,null);
 assert.ok(r.options.some(x=>x.style==='clean-number-suffix'));
 const before=await f.review.learner.status();
 const done=await f.review.confirm(r.token,'图片.txt',true);assert.equal(done.learned,false);
 assert.deepEqual(await f.review.learner.status(),before);
 f.settings.nameLearning=false;
 const off=await f.review.prepare('dated');assert.equal(off.learning.state,'disabled');assert.equal(off.learned,null);assert.equal(off.learning.canLearn,false);
 assert.equal(off.options[0].style,'title');assert.equal(await fs.readFile(dated,'utf8'),content+'\n2026年12月25日');
});

test('explicit opt-out and non-template name never add feedback, even with enough text',async t=>{
 const f=await fixture(t),content='标题：项目采购归档通知\n资格审核 组织会议';
 await f.add('custom','未命名自定义.txt',content);
 let p=await f.review.prepare('custom');assert.equal(p.learning.canLearn,true);assert.equal(p.learning.state,'insufficient-samples');
 assert.equal((await f.review.confirm(p.token,'手工编辑名称.txt',true)).learned,false);
 await f.add('optout','未命名拒绝.txt',content);
 p=await f.review.prepare('optout');assert.equal(p.learning.canLearn,true);
 assert.equal((await f.review.confirm(p.token,'项目采购归档通知.txt',false)).learned,false);
 assert.equal((await f.review.learner.status()).examples,0);
});

test('rescan accepts the current recursive scope and invalidates stale review tokens',async t=>{
 const f=await fixture(t),root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-rescan-scope-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const dir=path.join(root,'sub');await fs.mkdir(dir);await fs.writeFile(path.join(root,'untitled.txt'),'direct');await fs.writeFile(path.join(dir,'untitled.txt'),'child');
 assert.equal((await f.review.scan(root,false)).count,1);
 const first=await f.review.prepare(f.review.list({scope:'selected'}).items[0].id);
 const deep=await f.review.rescan(true);assert.equal(deep.count,2);assert.equal(deep.recursive,true);
 await assert.rejects(f.review.confirm(first.token,'new.txt',false),/过期/);
 const shallow=await f.review.rescan(false);assert.equal(shallow.count,1);assert.equal(shallow.recursive,false);
 assert.equal((await f.review.rescan()).count,1);await assert.rejects(f.review.rescan('invalid'),/范围无效/);
 assert.equal(await fs.readFile(path.join(dir,'untitled.txt'),'utf8'),'child');
});

async function boundPreviewFixture(t){
 const f=await fixture(t),selected=path.join(f.dir,'selected'),inner=path.join(selected,'inside'),old=path.join(f.dir,'old-selected');
 await fs.mkdir(inner,{recursive:true});const source=await f.add('bound','selected/inside/untitled.txt','same original bytes'),target=path.join(inner,'report.txt'),system=require('../../src/main/filesystem'),{signature}=require('../../src/shared/file-signature');
 const preview=await f.review.prepare('bound'),before=signature(await system.lstat(source)),parent=await system.lstat(selected);
 async function replaceAncestor(file=source){
  const revision=file===source?before:signature(await system.lstat(file));
  await fs.rename(selected,old);await fs.mkdir(selected);await fs.rename(path.join(old,'inside'),inner);
  assert.equal(signature(await system.lstat(file)),revision);assert.notEqual((await system.lstat(selected)).inoExact,parent.inoExact);
 }
 async function unchanged(){assert.equal(await fs.readFile(source,'utf8'),'same original bytes');await assert.rejects(fs.lstat(target),{code:'ENOENT'});assert.equal(f.saved(),0);assert.equal(f.history[0].target,source);}
 async function restoreAncestor(){
  await fs.rename(inner,path.join(old,'inside'));await fs.rmdir(selected);await fs.rename(old,selected);
  assert.equal(signature(await system.lstat(source)),before);assert.equal((await system.lstat(selected)).inoExact,parent.inoExact);
 }
 return {...f,source,target,preview,system,replaceAncestor,restoreAncestor,unchanged};
}
test('old name preview rejects replaced ancestor even when file inode and revision are unchanged',async t=>{
 const f=await boundPreviewFixture(t);assert.equal((await f.review.checkTarget(f.preview.token,'report.txt')).status,'available');
 await f.replaceAncestor();await assert.rejects(f.review.confirm(f.preview.token,'report.txt',false),/目录身份已变化/);await f.unchanged();
 await f.restoreAncestor();await assert.rejects(f.review.confirm(f.preview.token,'report.txt',false),/过期/);await f.unchanged();
});
test('target availability response cannot refresh the original preview directory authorization',async t=>{
 const f=await boundPreviewFixture(t),lstat=f.system.lstat;let replaced=false;
 t.mock.method(f.system,'lstat',async(file,...args)=>{if(file===f.target&&!replaced){replaced=true;await f.replaceAncestor();}return lstat(file,...args);});
 await assert.rejects(f.review.checkTarget(f.preview.token,'report.txt'),/目录身份已变化/);assert.equal(replaced,true);await f.unchanged();
});
test('directory replacement during final confirmation after target check is rejected before any rename or history',async t=>{
 const f=await boundPreviewFixture(t),lstat=f.system.lstat;let replaced=false;
 t.mock.method(f.system,'lstat',async(file,...args)=>{if(file===f.target&&!replaced){replaced=true;await f.replaceAncestor();}return lstat(file,...args);});
 await assert.rejects(f.review.confirm(f.preview.token,'report.txt',false),/目录身份已变化/);assert.equal(replaced,true);await f.unchanged();
});
test('exclusive name fallback keeps original ancestor evidence even if replaced after final source proof',async t=>{
 const f=await boundPreviewFixture(t),native=require('../../src/main/rename-history'),rename=native.renameHistoryEntries;
 t.mock.method(f.system,'link',async()=>{throw Object.assign(Error('link unsupported'),{code:'ENOTSUP',syscall:'link'});});
 let called=0,recovery;
 if(['linux','darwin','win32'].includes(process.platform)){const win=process.platform==='win32',handoff=win?require('../../src/main/windows-retained-io'):require('../../src/main/custody-handoff'),method=win?'moveFile':'moveBound',move=handoff[method];t.mock.method(handoff,method,async plan=>{called++;await f.replaceAncestor();return move(plan);});}
 else t.mock.method(native,'renameHistoryEntries',async(...args)=>{called++;await f.replaceAncestor();return rename(...args);});
 await assert.rejects(f.review.confirm(f.preview.token,'report.txt',false),e=>{recovery=e.retainedTarget;return ['linux','darwin','win32'].includes(process.platform)?e.code==='SOURCE_CLEANUP_FAILED'&&!!recovery:/目录身份已变化/.test(e.message);});assert.equal(called,1);await f.unchanged();
 if(['linux','darwin','win32'].includes(process.platform)){assert.equal(await fs.readFile(path.join(recovery,'original'),'utf8'),'same original bytes');const id=path.basename(recovery).slice('.shinian-verified-move-native-'.length);assert.equal((await inspectRecoveryTransaction(id)).phase,'recovery-required');}
 else assert.deepEqual((await fs.readdir(path.dirname(f.source))).sort(),['untitled.txt']);
});
test('safe native same-directory exclusive fallback still works for failed ENOTSUP hardlink, not independent-copy retirement',async t=>{
 const f=await boundPreviewFixture(t);let links=0;t.mock.method(f.system,'link',async()=>{links++;throw Object.assign(Error('link unsupported'),{code:'ENOTSUP',syscall:'link'});});
 const result=await f.review.confirm(f.preview.token,'report.txt',false);
 if(['linux','darwin','win32'].includes(process.platform)){assert.equal(links,0);const d=result.updated.nameReviewRecovery.copyRecovery;assert.ok(d.nativeMove&&d.custodyVersion===2);assert.equal(await fs.readFile(d.quarantined,'utf8'),'same original bytes');assert.notEqual((await fs.stat(d.quarantined)).ino,(await fs.stat(f.target)).ino);}
 else{assert.equal(links,1);assert.equal(result.updated.nativeNameRename,true);}
 assert.equal(await fs.readFile(f.target,'utf8'),'same original bytes');await assert.rejects(fs.access(f.source));assert.equal(f.saved(),1);
});
test('unrelated directory contents can change without rebinding or invalidating a valid preview',async t=>{
 const f=await boundPreviewFixture(t),sibling=path.join(path.dirname(f.source),'unrelated.txt');await fs.writeFile(sibling,'preserve sibling');
 const result=await f.review.confirm(f.preview.token,'report.txt',false);
 assert.equal(result.updated.target,f.target);assert.equal(await fs.readFile(f.target,'utf8'),'same original bytes');assert.equal(await fs.readFile(sibling,'utf8'),'preserve sibling');assert.equal(f.saved(),1);
});

test('directory replacement during durable rename history save retains transaction recovery instead of cleaning its private artifacts',async t=>{
 const f=await boundPreviewFixture(t),save=f.review.saveHistory;
 f.review.saveHistory=async()=>{await save();await f.replaceAncestor(f.target);};
 const done=await f.review.confirm(f.preview.token,'report.txt',false);
 assert.equal(f.saved(),1);assert.match(done.cleanupWarning,/目录身份已变化/);assert.equal(await fs.readFile(f.target,'utf8'),'same original bytes');
 const recovery=done.updated.nameReviewRecovery.copyRecovery;
 assert.equal(await fs.readFile(recovery.quarantined,'utf8'),'same original bytes');
 assert.equal((await inspectRecoveryTransaction(recovery.id)).phase,'cleanup-pending');
});
