'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),JSZip=require('jszip');
const {inspectZip,createZip,extractZip}=require('../../src/main/secure-zip');
async function fixture(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-zip-'));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));return root;}
async function buffer(entries,options={}){const zip=new JSZip();for(const [name,bytes,opts]of entries)zip.file(name,bytes,{createFolders:false,...opts});return zip.generateAsync({type:'nodebuffer',platform:'UNIX',compression:'STORE',...options});}
test('actual ZIP compression and extraction preserves UTF-8 names, directory tree and exact binary bytes',async t=>{
 const root=await fixture(t),input=path.join(root,'办公资料'),archive=path.join(root,'archive.zip'),out=path.join(root,'out');
 await fs.mkdir(path.join(input,'空目录'),{recursive:true});await fs.mkdir(path.join(input,'子目录'));const bytes=Buffer.from([0,1,2,255,4,5]);await fs.writeFile(path.join(input,'子目录','图片.bin'),bytes);await fs.writeFile(path.join(input,'通知.txt'),'归档通知');
 const generated=await createZip(input,archive);assert.equal(generated.entries,5);const unpacked=await extractZip(archive,out);assert.equal(unpacked.entries,5);
 assert.deepEqual(await fs.readFile(path.join(out,'办公资料','子目录','图片.bin')),bytes);assert.equal(await fs.readFile(path.join(out,'办公资料','通知.txt'),'utf8'),'归档通知');assert.deepEqual(await fs.readdir(path.join(out,'办公资料','空目录')),[]);assert.deepEqual(await fs.readFile(path.join(input,'子目录','图片.bin')),bytes);
});
test('unsafe paths, duplicate case, directory parent collisions, symlinks and recovery names fail before extraction',async t=>{
 const root=await fixture(t),cases=[
  [['../escape.txt','x']], [['/outside.txt','x']], [['C:/escape.txt','x']], [['dir\\escape.txt','x']],
  [['A.txt','x'],['a.txt','y']], [['d','x'],['d/child.txt','y']], [['alias','target',{unixPermissions:0o120777}]],
  [['.shinian-workflow-evil/a.txt','x']], [['.synologyworkingdirectory/x','x']]
 ];
 for(let i=0;i<cases.length;i++){const b=await buffer(cases[i]),file=path.join(root,'bad-'+i+'.zip'),out=path.join(root,'out-'+i);await fs.writeFile(file,b);assert.throws(()=>inspectZip(b),/ZIP 安全检查/);await assert.rejects(extractZip(file,out),/ZIP 安全检查/);await assert.rejects(fs.access(out));}
 await assert.rejects(fs.access(path.join(root,'escape.txt')));
});
test('compression-ratio and false central/local declared sizes or CRC fail closed; no unsafe public output',async t=>{
 const root=await fixture(t),bomb=await buffer([['bomb.txt','x'.repeat(500000)]],{compression:'DEFLATE'});assert.throws(()=>inspectZip(bomb),/压缩比/);
 const good=await buffer([['safe.txt','good content']]),central=good.indexOf(Buffer.from([0x50,0x4b,0x01,0x02]));
 const wrong=Buffer.from(good);wrong.writeUInt32LE(1,central+24);assert.throws(()=>inspectZip(wrong),/大小|记录/);
 const corrupt=Buffer.from(good),start=30+corrupt.readUInt16LE(26)+corrupt.readUInt16LE(28);corrupt[start]^=1;const input=path.join(root,'corrupt.zip'),out=path.join(root,'private-test-output');await fs.writeFile(input,corrupt);
 await assert.rejects(extractZip(input,out),/CRC/);assert.equal(await fs.readFile(input).then(b=>b.equals(corrupt)),true);
});
test('source link and prior destination are not overwritten; high-ratio genuine input can use safe STORE',async t=>{
 const root=await fixture(t),source=path.join(root,'source.txt'),target=path.join(root,'output.zip');await fs.writeFile(source,'z'.repeat(400000));await fs.writeFile(target,'competitor');
 await assert.rejects(createZip(source,target),{code:'EEXIST'});assert.equal(await fs.readFile(target,'utf8'),'competitor');
 const good=path.join(root,'good.zip');await createZip(source,good);assert.equal(inspectZip(await fs.readFile(good)).entries.length,1);const out=path.join(root,'out');await extractZip(good,out);assert.equal((await fs.stat(path.join(out,'source.txt'))).size,400000);
 const dir=path.join(root,'directory');await fs.mkdir(dir);await fs.symlink(dir,path.join(dir,'junction'),process.platform==='win32'?'junction':'dir');await assert.rejects(createZip(dir,path.join(root,'link.zip')),/链接/);
});
