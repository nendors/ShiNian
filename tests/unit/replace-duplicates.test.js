const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('../../src/main/exact-stat').fs;const path=require('node:path');const os=require('node:os');
const {plan,execute}=require('../../src/main/organizer');const {DuplicateIndex,signature}=require('../../src/main/duplicate-index');const {fingerprint}=require('../../src/main/undo');const {recycleDuplicates,resolvePending,reconcilePending}=require('../../src/main/replace-duplicates');
async function setup(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-replace-'));const source=path.join(root,'new.txt');await fs.writeFile(source,'same');const item=await plan(source,{destination:path.join(root,'archive'),rules:[]},false);await fs.mkdir(path.dirname(item.target),{recursive:true});const old=path.join(path.dirname(item.target),'old.txt');await fs.writeFile(old,'same');const index=new DuplicateIndex(path.join(root,'index.sqlite'));t.after(async()=>{index.close();await fs.rm(root,{recursive:true,force:true});});const check=await index.check([item]);await execute(item);const verifiedFiles=new Map();await fingerprint(item.target,(file,hash,stat)=>verifiedFiles.set(file,{hash,stamp:signature(stat)}));const recycled=[];const trash=async file=>{await fs.mkdir(path.join(root,'trash'),{recursive:true});await fs.rename(file,path.join(root,'trash',path.basename(file)));recycled.push(file);};return{item,old,index,groups:check.groups,verifiedFiles,recycled,trash};}
test('新副本完成归档及复核后，才回收旧重复副本（支持跨目录回收）',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-replace-cross-'));
  const index=new DuplicateIndex(path.join(root,'index.sqlite'));
  t.after(async()=>{index.close();await fs.rm(root,{recursive:true,force:true});});
  const source=path.join(root,'new.txt');await fs.writeFile(source,'same');
  const item=await plan(source,{destination:path.join(root,'archive'),rules:[]},false);
  await fs.mkdir(path.dirname(item.target),{recursive:true});
  const old=path.join(path.dirname(item.target),'old.txt');await fs.writeFile(old,'same');
  const crossDir=path.join(root,'archive','2024','旧分类');await fs.mkdir(crossDir,{recursive:true});
  const crossOld=path.join(crossDir,'cross-old.txt');await fs.writeFile(crossOld,'same');
  const check=await index.check([item]);
  await execute(item);
  const verifiedFiles=new Map();await fingerprint(item.target,(file,hash,stat)=>verifiedFiles.set(file,{hash,stamp:signature(stat)}));
  const recycled=[];const trash=async file=>{await fs.mkdir(path.join(root,'trash'),{recursive:true});await fs.rename(file,path.join(root,'trash',`${recycled.length}-${path.basename(file)}`));recycled.push(file);};
  const result=await recycleDuplicates(item,check.groups,{verifiedFiles,index,trash});
  assert.equal(result.recycled.includes(old),true);
  assert.equal(result.recycled.includes(crossOld),true);
  assert.equal(await fs.readFile(item.target,'utf8'),'same');
  await assert.rejects(fs.lstat(old),{code:'ENOENT'});
  await assert.rejects(fs.lstat(crossOld),{code:'ENOENT'});
});
test('同批次直接文件内容重复时，保留最后迁入的副本',async t=>{
  const f=await setup(t),root=path.dirname(f.item.source),source=path.join(root,'second.txt');await fs.writeFile(source,'same');const second=await plan(source,{destination:path.join(root,'archive'),rules:[]},false);f.groups[0].files.push({file:source,source,stamp:signature(await fs.stat(source))});const removed=new Set();await recycleDuplicates(f.item,f.groups,{...f,removed});
  const previous=new Map([[f.item.source,{file:f.item.target,stamp:f.verifiedFiles.get(f.item.target).stamp}]]);await execute(second);const verifiedFiles=new Map();await fingerprint(second.target,(file,hash,stat)=>verifiedFiles.set(file,{hash,stamp:signature(stat)}));const result=await recycleDuplicates(second,f.groups,{...f,verifiedFiles,removed,previous,sources:[f.item.source,source]});assert.ok(result.recycled.includes(f.item.target));assert.equal(await fs.readFile(second.target,'utf8'),'same');
});
test('旧文件或新副本变化时不删除旧归档，保留两边并记录原因',async t=>{const f=await setup(t);await fs.writeFile(f.old,'new old contents');const result=await recycleDuplicates(f.item,f.groups,f);assert.equal(result.recycled.length,0);assert.equal(result.warnings.length,1);assert.equal(await fs.readFile(f.old,'utf8'),'new old contents');const g=await setup(t);await fs.writeFile(g.item.target,'new changed');assert.equal((await recycleDuplicates(g.item,g.groups,g)).recycled.length,0);assert.equal(g.recycled.length,0);});
test('未完成或失败的核验不会清空待办，成功后移出待办但保留历史',()=>{const history=[{source:'a',verificationPending:true},{source:'b',duplicates:[{}],skipped:'duplicate'}];resolvePending(history,[{source:'a',error:'failed'}]);assert.equal(history[0].resolvedAt,undefined);resolvePending(history,[{source:'a',target:'archive/a'},{source:'b',target:'archive/b'}]);assert.ok(history.every(h=>h.resolvedAt));assert.equal(history.length,2);});
test('历史修复只用后续成功记录清理旧待办，不误清理较新的失败项目',()=>{const history=[{source:'a',verificationPending:true},{source:'a',target:'archive/a'},{source:'b',target:'archive/b'},{source:'b',verificationPending:true}];reconcilePending(history);assert.equal(history[0].resolvedAt,undefined);assert.ok(history[3].resolvedAt);assert.equal(history.length,4);});

test('回收同名旧副本后恢复原名，原名被抢占时保留两份', async t => {
  for (const occupied of [false, true]) {
    const f = await setup(t);
    const staged = f.item.target;
    f.item.preferredTarget = f.old;
    const result = await recycleDuplicates(f.item, f.groups, {
      ...f, trash: async file => {
        await f.trash(file);
        if (occupied) await fs.writeFile(f.old, 'other');
      },
    });
    assert.equal(f.item.target, occupied ? staged : f.old);
    assert.equal(await fs.readFile(f.item.target, 'utf8'), 'same');
    assert.equal(await fs.readFile(f.old, 'utf8'), occupied ? 'other' : 'same');
    assert.equal(result.warnings.length, Number(occupied));
    assert.ok(f.verifiedFiles.has(f.item.target));
  }
});

test('原名可用时不沿用历史编号', async t => {
  const f = await setup(t);
  const { refreshArchive } = require('../../src/main/replace-duplicates');
  const target = f.item.target;
  const old = { ...f.item, target: f.old, undoFingerprint: await fingerprint(f.old) };
  f.item.undoFingerprint = await fingerprint(target);
  await refreshArchive(f.item, [old], f.verifiedFiles, f.trash);
  assert.equal(f.item.target, target);
  assert.equal(f.recycled.length,1);assert.equal(path.basename(f.recycled[0]),path.basename(f.old));assert.match(f.recycled[0],/\.shinian-retire-copy-/);
});

test('恢复原名时真实链接创建前被另一进程抢占，保留不同内容的竞争文件',async t=>{
  const f=await setup(t), staged=f.item.target;f.item.preferredTarget=f.old;
  const filesystem=require('../../src/main/filesystem'), link=filesystem.link;
  t.mock.method(filesystem,'link',async(from,to)=>{
    if(to===f.old) await fs.writeFile(to,'concurrent distinct content',{flag:'wx'});
    return link(from,to);
  });
  const result=await recycleDuplicates(f.item,f.groups,f);
  assert.equal(await fs.readFile(f.old,'utf8'),'concurrent distinct content');
  assert.equal(await fs.readFile(staged,'utf8'),'same');assert.equal(f.item.target,staged);
  assert.equal(result.warnings.length,1);
});

test('successful later history does not hide an unresolved recovery transaction on the same source',()=>{
 const pending=[{source:'a',verificationPending:true},{source:'a',verificationPending:true,continuationFrom:'partial'}];
 resolvePending(pending,[{source:'a',target:'archive/a'}]);
 assert.ok(pending.every(h=>!h.resolvedAt));
 reconcilePending([{source:'a',target:'archive/a'},...pending]);
 assert.ok(pending.every(h=>!h.resolvedAt));
});
