'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {configureLocalMetadata,closeLocalMetadata,readLocalMetadata,applyLocalMetadata}=require('../../src/main/local-metadata');
const {evaluateRuleConditions}=require('../../src/main/rule-sources'),filesystem=require('../../src/main/filesystem');
async function fixture(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-local-metadata-')),db=path.join(root,'meta.sqlite'),file=path.join(root,'source.txt');await fs.writeFile(file,'unchanged bytes');configureLocalMetadata(db);t.after(async()=>{closeLocalMetadata();await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});});return{root,db,file};}
test('read-only empty metadata does not create database; actual tags, color and comments persist across reopen and same-identity rename',async t=>{
 const f=await fixture(t),st=await filesystem.lstat(f.file);assert.deepEqual(await readLocalMetadata(f.file,st),{tags:[],color:'none',comment:''});await assert.rejects(fs.access(f.db));
 await applyLocalMetadata(f.file,st,{mode:'addTags',tags:['合同','通知']});await applyLocalMetadata(f.file,st,{mode:'addTags',tags:['合同','归档']});
 await applyLocalMetadata(f.file,st,{mode:'removeTags',tags:['通知']});await applyLocalMetadata(f.file,st,{mode:'setColor',color:'blue'});await applyLocalMetadata(f.file,st,{mode:'setComment',comment:'内部备注'});await applyLocalMetadata(f.file,st,{mode:'appendComment',comment:'待核验'});
 closeLocalMetadata();configureLocalMetadata(f.db);const renamed=path.join(f.root,'new.txt');await fs.rename(f.file,renamed);
 const renamedStat=await filesystem.lstat(renamed);assert.deepEqual(await readLocalMetadata(renamed,renamedStat),{tags:['合同','归档'],color:'blue',comment:'内部备注\n待核验'});
 assert.equal(await fs.readFile(renamed,'utf8'),'unchanged bytes');const replacement=f.file;await fs.writeFile(replacement,'replacement');assert.deepEqual(await readLocalMetadata(replacement,await filesystem.lstat(replacement)),{tags:[],color:'none',comment:''});
});
test('real local metadata conditions match only application data and fail closed for unavailable database or revision',async t=>{
 const f=await fixture(t),st=await filesystem.lstat(f.file);await applyLocalMetadata(f.file,st,{mode:'addTags',tags:['归档']});await applyLocalMetadata(f.file,st,{mode:'setColor',color:'red'});
 const rule={id:'labels',kind:'any',conditionVersion:2,conditionTree:{type:'group',op:'all',children:[{type:'condition',key:'localTag',value:'归档'},{type:'condition',key:'localTagMissing',value:'未处理'},{type:'condition',key:'localColor',value:'red'}]}};
 assert.equal((await evaluateRuleConditions(rule,f.file,st)).matched,true);
 await fs.writeFile(f.file,'changed revision');await assert.rejects(applyLocalMetadata(f.file,st,{mode:'clearTags'}),/变化/);
 closeLocalMetadata();await assert.rejects(evaluateRuleConditions(rule,f.file,st),/初始化/);
});

test('file identity uses exact native BigInt strings even when Windows Number file IDs are imprecise',async t=>{
 const f=await fixture(t),actual=await fs.lstat(f.file,{bigint:true}),worker=await filesystem.identityStat(f.file),key=JSON.parse(worker.identity);
 assert.deepEqual(key,[String(actual.dev),String(actual.ino),String(actual.birthtimeNs)]);
 assert.ok(key.every(x=>typeof x==='string'));assert.equal(typeof worker.revision,'string');
});

test('metadata-only recovery reverses exact operations through restart and rejects out-of-order or replaced identities',async t=>{
 const f=await fixture(t),st=await filesystem.lstat(f.file),{revertLocalMetadata}=require('../../src/main/local-metadata');
 const first=await applyLocalMetadata(f.file,st,{mode:'setComment',comment:'private original'}),next=await applyLocalMetadata(f.file,st,{mode:'appendComment',comment:'private add'});
 assert.equal(JSON.stringify(first).includes('private original'),false);
 await assert.rejects(revertLocalMetadata(f.file,first.eventId),/已有更新/);
 closeLocalMetadata();configureLocalMetadata(f.db);
 const undone=await revertLocalMetadata(f.file,next.eventId);assert.ok(undone.revertedAt);assert.equal((await readLocalMetadata(f.file)).comment,'private original');
 assert.deepEqual(await revertLocalMetadata(f.file,next.eventId),undone);
 await revertLocalMetadata(f.file,first.eventId);assert.deepEqual(await readLocalMetadata(f.file),{tags:[],color:'none',comment:''});
 const later=await applyLocalMetadata(f.file,st,{mode:'setColor',color:'red'});await fs.rename(f.file,path.join(f.root,'old.txt'));await fs.writeFile(f.file,'replacement');
 await assert.rejects(revertLocalMetadata(f.file,later.eventId),/替换/);assert.equal((await readLocalMetadata(f.file)).color,'none');assert.equal(await fs.readFile(f.file,'utf8'),'replacement');
});
test('metadata recovery rejects ABA same-value update and preserves prior legacy database schema',async t=>{
 const f=await fixture(t),st=await filesystem.lstat(f.file),{DatabaseSync}=require('node:sqlite'),{revertLocalMetadata}=require('../../src/main/local-metadata');
 closeLocalMetadata();const db=new DatabaseSync(f.db);const key=(await filesystem.identityStat(f.file)).identity,old=JSON.stringify({tags:['original'],color:'none',comment:'old note'});
 db.exec('CREATE TABLE file_metadata(identity TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at TEXT NOT NULL)');db.prepare('INSERT INTO file_metadata VALUES(?,?,?)').run(key,old,'old-token');db.close();configureLocalMetadata(f.db);
 const a=await applyLocalMetadata(f.file,st,{mode:'setColor',color:'red'}),b=await applyLocalMetadata(f.file,st,{mode:'setColor',color:'blue'}),c=await applyLocalMetadata(f.file,st,{mode:'setColor',color:'red'});
 await assert.rejects(revertLocalMetadata(f.file,a.eventId),/已有更新/);await revertLocalMetadata(f.file,c.eventId);await revertLocalMetadata(f.file,b.eventId);await revertLocalMetadata(f.file,a.eventId);
 assert.deepEqual(await readLocalMetadata(f.file),JSON.parse(old));
});
