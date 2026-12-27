const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {execute}=require('../../src/main/organizer');
const {fingerprint,undo}=require('../../src/main/undo');
async function setup(t,action='move',directory=false){const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-undo-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));const source=path.join(root,'source'),target=path.join(root,'archive','target');if(directory){await fs.mkdir(source);await fs.writeFile(path.join(source,'a.txt'),'original');}else await fs.writeFile(source,'original');const item={source,target,action};await execute(item);item.undoFingerprint=await fingerprint(target);return item;}
test('移动文件撤销恢复原位置，重复撤销被拒绝',async t=>{const item=await setup(t);const result=await undo(item);assert.ok(result.undoneAt);assert.equal(await fs.readFile(item.source,'utf8'),'original');await assert.rejects(fs.stat(item.target));await assert.rejects(undo(result),/已经撤销/);});
test('复制文件夹撤销仅移除副本，源不变',async t=>{const item=await setup(t,'copy',true);await undo(item);assert.equal(await fs.readFile(path.join(item.source,'a.txt'),'utf8'),'original');await assert.rejects(fs.stat(item.target));});
test('内容变化、目录新增文件、原路径占用均阻止撤销',async t=>{const file=await setup(t);await fs.writeFile(file.target,'modified');await assert.rejects(undo(file),/已被修改/);assert.equal(await fs.readFile(file.target,'utf8'),'modified');const dir=await setup(t,'move',true);await fs.writeFile(path.join(dir.target,'extra'),'added');await assert.rejects(undo(dir),/已被修改/);const occupied=await setup(t);await fs.writeFile(occupied.source,'keep');await assert.rejects(undo(occupied),/已有同名/);assert.equal(await fs.readFile(occupied.source,'utf8'),'keep');assert.equal(await fs.readFile(occupied.target,'utf8'),'original');});

test('retiring a restored copy refuses a byte-identical replacement against the prior exact revision',async t=>{const item=await setup(t,'copy');const exact=await require('../../src/main/exact-stat').lstatExact(item.target),proof=require('../../src/main/recovery-format').proofOf(exact);await fs.rename(item.target,item.target+'.old');await fs.writeFile(item.target,'original');await assert.rejects(require('../../src/main/retire-copy').retireCopy(item,{candidateProof:proof}),/发生变化/);assert.equal(await fs.readFile(item.source,'utf8'),'original');assert.equal(await fs.readFile(item.target,'utf8'),'original');assert.equal(await fs.readFile(item.target+'.old','utf8'),'original');});
