'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {checkedName,planInPlaceRename}=require('../../src/main/in-place-rename-plan');
const rule={id:'r1',action:'rename',cleanNumberSuffix:true,conflictPolicy:'skip'};
test('in-place rename planning is read-only, removes numeric suffix safely and refuses folded conflicts',async t=>{
 const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'shinian-inplace-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const source=path.join(dir,'报告 (2)（3）.txt');await fs.writeFile(source,'original');
 const p=await planInPlaceRename(source,rule);assert.equal(p.target,path.join(dir,'报告.txt'));assert.equal(p.noRetireCopies,true);assert.equal(p.inPlaceRename,true);assert.deepEqual(await fs.readdir(dir),[path.basename(source)]);
 await fs.writeFile(path.join(dir,'报告.TXT'),'occupied');
 assert.match((await planInPlaceRename(source,rule)).skipped,/已存在/);assert.equal(await fs.readFile(source,'utf8'),'original');
 assert.match((await planInPlaceRename(source,{...rule,cleanNumberSuffix:false,renameTemplate:'{name}{ext}'})).skipped,/符合/);
 await assert.rejects(planInPlaceRename(source,rule,{protectedRoots:[dir]}),/保护目录/);
 await assert.rejects(planInPlaceRename(source,{...rule,destination:dir}),/单一命名动作/);
 await assert.rejects(planInPlaceRename(source,{...rule,conflictPolicy:'overwrite'}),/单一命名动作/);
 await fs.link(source,path.join(dir,'alias.txt'));await assert.rejects(planInPlaceRename(source,rule),/硬链接/);
});
test('standalone template preserves extension and refuses unsafe or unavailable variables',()=>{
 const source=path.resolve('example.txt'),tmpl=renameTemplate=>({renameTemplate});
 assert.equal(checkedName(source,tmpl('{year}-{name}{ext}'),{year:'2026'}),'2026-example.txt');
 for(const input of ['../{name}{ext}','{name}.exe','{counter}{ext}','CON.txt','{name}{ext}.','{name}{ext} '])assert.throws(()=>checkedName(source,tmpl(input)));
 assert.throws(()=>checkedName(source,{renameTemplate:'{name}{ext}',cleanNumberSuffix:true}),/仅须/);
});
