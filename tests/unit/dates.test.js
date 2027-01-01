const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {DateNormalizer,analyze,nameYear,replaceYear}=require('../../src/main/dates');
const {plan,execute}=require('../../src/main/organizer');
test('名称年份优先，仅匹配带「年」字的独立年份及闰年日期修正',()=>{
  assert.equal(nameYear('report-2020年-2021年.pdf'),2020);
  assert.equal(nameYear('2024 年报告.pdf'),2024);
  assert.equal(nameYear('report-2020.pdf'),null);
  assert.equal(nameYear('12020年.txt'),null);
  assert.equal(replaceYear(new Date(2024,1,29,15),2023).getDate(),28);
  const stat={birthtimeMs:new Date(2026,3,5).getTime(),mtimeMs:new Date(2019,3,5).getTime(),mtime:new Date(2019,3,5),isDirectory:()=>false};
  assert.equal(new Date(analyze('report-2020年.pdf',stat).date).getFullYear(),2020);
  assert.equal(new Date(analyze('report-2020.pdf',stat).date).getFullYear(),2019);
  assert.equal(new Date(analyze('report.pdf',stat).date).getFullYear(),2019);
});
test('预览不改时间；实际写回创建日期并在迁移副本中保留，修改日期独立开关',{skip:process.platform!=='win32'},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-dates-')),source=path.join(root,'report-2020年.txt');
  const normalizer=new DateNormalizer();t.after(async()=>{normalizer.close();await fs.rm(root,{recursive:true,force:true});});
  require('../../src/main/recovery-registry').configureRecoveryRegistry(path.join(root,'recovery-registry'));
  await fs.writeFile(source,'date test');const before=await fs.stat(source);
  const preview=await normalizer.prepare([source],{},true);assert.equal(preview.get(source).proposed,1);assert.equal((await fs.stat(source)).birthtimeMs,before.birthtimeMs);
  const reports=await normalizer.prepare([source]);assert.deepEqual(reports.get(source).errors,[]);assert.equal((await fs.stat(source)).birthtime.getFullYear(),2020);assert.equal((await fs.stat(source)).mtimeMs,before.mtimeMs);
  const item=await plan(source,{destination:path.join(root,'archive'),keywords:[]},false,null,reports.get(source).info);
  await execute(item,null,()=>normalizer.restore(reports.get(source),source,item.target),()=>{},null,null,false,{protectedRoots:()=>[]});assert.equal((await fs.stat(item.target)).birthtime.getFullYear(),2020);assert.equal(await fs.readFile(item.target,'utf8'),'date test');
  await normalizer.prepare([item.target],{fixModified:true});assert.equal((await fs.stat(item.target)).mtime.getFullYear(),2020);
});
test('文件夹写入可关闭，内部文件仍梳理；写入错误保留在报告中',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-date-tree-')),folder=path.join(root,'folder-2020年');await fs.mkdir(folder);await fs.writeFile(path.join(folder,'child-2021年.txt'),'data');
  let requested=[];const normalizer=new DateNormalizer(()=>{},async entries=>{requested=entries;return entries.map(e=>({path:e.path,ok:false,error:'locked'}));});
  t.after(async()=>{normalizer.close();await fs.rm(root,{recursive:true,force:true});});
  const report=(await normalizer.prepare([folder],{includeFolders:false})).get(folder);assert.equal(requested.length,1);assert.equal(path.basename(requested[0].path),'child-2021年.txt');assert.equal(report.errors.length,1);assert.equal(report.entries.length,2);
});

test('actual Linux classifies filename year without projecting or pretending to write unavailable creation time',{skip:process.platform!=='linux'},async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-linux-logical-date-')),file=path.join(root,'2018年材料.txt');t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));await fs.writeFile(file,'original bytes');
 const d=new DateNormalizer();t.after(()=>d.close());const before=await fs.stat(file);
 const preview=(await d.prepare([file],{enabled:true,fixModified:false},true)).get(file);assert.equal(preview.info.filenameYear,2018);assert.equal(preview.creationUnsupported,1);assert.equal(preview.proposed,0);assert.equal(preview.metadata.ruleTimeProjected.created,false);
 const actual=(await d.prepare([file],{enabled:true,fixModified:false},false)).get(file);assert.equal(actual.creationUnsupported,1);assert.equal(actual.changed,0);assert.deepEqual(actual.errors,[]);const after=await fs.stat(file);assert.equal(after.birthtimeMs,before.birthtimeMs);assert.equal(after.mtimeMs,before.mtimeMs);
});
