const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {cleanNumberSuffix,plan,diagnose,execute}=require('../../src/main/organizer');
async function fixture(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-suffix-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));const inbox=path.join(root,'inbox'),out=path.join(root,'out');await fs.mkdir(inbox);await fs.mkdir(out);const rule={id:'suffix',enabled:true,name:'编号清理',sources:[inbox],kind:'file',action:'copy',grouping:'custom',destination:out,cleanNumberSuffix:true};return{inbox,out,rule,config:{rules:[rule]}};}
test('only positive short parenthesized suffixes; years, IDs, meaningful and bare numbers remain',()=>{
 for(const [name,want] of [['报告 (1).pdf','报告.pdf'],['报告（2）.pdf','报告.pdf'],['报告 (1)（3）.pdf','报告.pdf'],['办公2026.pdf','办公2026.pdf'],['采购(2026).pdf','采购(2026).pdf'],['身份证12345678.pdf','身份证12345678.pdf'],['第1册.pdf','第1册.pdf'],['(1).txt','(1).txt'],['foo(0).txt','foo(0).txt']])assert.equal(cleanNumberSuffix(name),want);
 assert.equal(cleanNumberSuffix('归档(2)',true),'归档');
});
test('real planned destination restores suffix only if canonical free; diagnosis agrees; explicit template wins',async t=>{
 const f=await fixture(t),source=path.join(f.inbox,'report（2）.pdf');await fs.writeFile(source,'content');
 const item=await plan(source,f.config);assert.equal(path.basename(item.target),'report.pdf');assert.equal(item.suffixCleanup.status,'planned-clean');
 const report=await diagnose(source,f.config);assert.equal(report.rules[0].previewTarget,item.target);
 await execute(item);assert.equal(await fs.readFile(item.target,'utf8'),'content');assert.equal(await fs.readFile(source,'utf8'),'content');
 f.rule.renameTemplate='{name}{ext}';const templated=await plan(source,f.config);assert.equal(templated.suffixCleanup,undefined);
});
test('existing different canonical content is never overwritten even under explicit overwrite rule',async t=>{
 const f=await fixture(t),source=path.join(f.inbox,'report (2).pdf');await fs.writeFile(source,'new');
 const first=await plan(source,f.config);await fs.mkdir(path.dirname(first.target),{recursive:true});await fs.writeFile(first.target,'other');
 f.rule.conflictPolicy='overwrite';const item=await plan(source,f.config);
 assert.equal(path.basename(item.target),'report (2).pdf');assert.equal(item.conflictPolicy,'rename');assert.equal(item.suffixCleanup.status,'conflict-kept');
 await execute(item);assert.equal(await fs.readFile(first.target,'utf8'),'other');assert.equal(await fs.readFile(item.target,'utf8'),'new');
});
test('old rules unchanged until opt-in',async t=>{const f=await fixture(t),source=path.join(f.inbox,'a(1).pdf');await fs.writeFile(source,'test');delete f.rule.cleanNumberSuffix;const item=await plan(source,f.config);assert.equal(path.basename(item.target),'a(1).pdf');assert.equal(item.suffixCleanup,undefined);});
