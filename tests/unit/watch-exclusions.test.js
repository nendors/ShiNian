const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {normalize,matchedNames,preview}=require('../../src/main/watch-exclusions');

test('排除支持精确名称和正则、大小写切换，非法表达式明确报错',async()=>{
  assert.deepEqual([...await matchedNames(['keep.txt','skip.txt','BACKUP.zip','skip.txt.old'],{names:['skip.txt'],patterns:['^backup\\.']} )],['skip.txt','BACKUP.zip']);
  assert.deepEqual([...await matchedNames(['skip.txt','SKIP.txt'],{names:['skip.txt'],caseSensitive:true})],['skip.txt']);
  assert.throws(()=>normalize({patterns:['[']}),/第 1 条正则无效/);
  await assert.rejects(matchedNames(['a'.repeat(50)+'!'],{patterns:['(a+)+$']},200),/匹配超时/);
});
test('预览展示命中的第一层文件和目录，不递归也不修改文件',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-exclusions-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await fs.mkdir(path.join(root,'备份'));await fs.writeFile(path.join(root,'备份','nested.txt'),'nested');await fs.writeFile(path.join(root,'ignore.bak'),'bytes');await fs.writeFile(path.join(root,'keep.txt'),'keep');
  const result=await preview(root,{names:['备份'],patterns:['\\.bak$']});assert.equal(result.scanned,3);assert.equal(result.total,2);assert.equal(result.items.find(item=>item.name==='备份').kind,'folder');assert.ok(!result.items.some(item=>item.name==='nested.txt'));assert.equal(await fs.readFile(path.join(root,'ignore.bak'),'utf8'),'bytes');
});
