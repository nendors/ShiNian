'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {PdfPasswordVault,currentRevision}=require('../../src/main/pdf-passwords'),{ContentRecognizer}=require('../../src/main/content'),fixture=require('../fixtures/encrypted-pdf.cjs');
function fakeStorage(){
 const key=crypto.randomBytes(32);
 return {isAsyncEncryptionAvailable:async()=>true,getSelectedStorageBackend:()=> 'gnome_libsecret',encryptStringAsync:async value=>{const nonce=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key,nonce),body=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);return Buffer.concat([nonce,cipher.getAuthTag(),body]);},decryptStringAsync:async data=>{const decipher=crypto.createDecipheriv('aes-256-gcm',key,data.subarray(0,12));decipher.setAuthTag(data.subarray(12,28));return{result:Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]).toString('utf8'),shouldReEncrypt:false};}};
}
async function setup(t){const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-pdf-password-')),file=path.join(root,'test.pdf'),db=path.join(root,'passwords.sqlite'),cache=path.join(root,'content.sqlite');await fs.writeFile(file,fixture.bytes);t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));return{root,file,db,cache};}
test('OS-storage interface receives only explicit password, ciphertext persists across reopen, paths and versions are local and exact',async t=>{
 const f=await setup(t),storage=fakeStorage();let vault=new PdfPasswordVault(f.db,storage,'linux');const revision=await currentRevision(f.file);
 await vault.set(f.file,fixture.password,{remember:true,revision});assert.deepEqual(await vault.get(f.file),{password:fixture.password,revision});vault.close();
 const disk=await fs.readFile(f.db);assert.equal(disk.includes(Buffer.from(fixture.password)),false);assert.equal(disk.includes(Buffer.from(f.file)),false);
 vault=new PdfPasswordVault(f.db,storage,'linux');assert.deepEqual(await vault.get(f.file),{password:fixture.password,revision});
 const other=path.join(f.root,'different.pdf');await fs.writeFile(other,fixture.bytes);assert.equal(await vault.get(other),null);
 await fs.rename(f.file,f.file+'.old');await fs.writeFile(f.file,fixture.bytes);assert.equal(await vault.get(f.file),null);assert.equal(vault.forget(other),true);assert.equal((await vault.status()).rememberedCount,1);vault.clearAll();assert.equal((await vault.status()).rememberedCount,0);
 vault.close();
});
test('basic Linux fallback cannot persist, session-only permission is erased on close',async t=>{
 const f=await setup(t),storage={...fakeStorage(),getSelectedStorageBackend:()=> 'basic_text'},vault=new PdfPasswordVault(f.db,storage,'linux');
 assert.equal(await vault.available(),false);await assert.rejects(vault.set(f.file,fixture.password,{remember:true}),/无可靠/);await fs.access(f.db).then(()=>assert.fail('no database should be created'),()=>{});
 await vault.set(f.file,fixture.password,{remember:false});assert.equal((await vault.get(f.file)).password,fixture.password);vault.close();assert.equal(await vault.get(f.file),null);
});
test('actual encrypted PDF requires supplied correct password, does not write decrypted OCR cache, and rejects changed version',async t=>{
 const f=await setup(t),vault=new PdfPasswordVault(f.db,fakeStorage(),'linux'),reader=new ContentRecognizer(f.cache,()=>{},file=>vault.get(file));
 try{
  await assert.rejects(reader.text(f.file,{password:'wrong'}),/受保护PDF/);
  const revision=await currentRevision(f.file);await vault.set(f.file,fixture.password,{remember:false,revision});
  assert.match(await reader.text(f.file),/PRIVATE SYNTHETIC PDF 2026/);
  assert.match((await reader.text(f.file,{preview:true})).text,/PRIVATE SYNTHETIC PDF 2026/);
  await fs.access(f.cache).then(()=>assert.fail('protected text cache should not exist'),()=>{});
  await fs.utimes(f.file,new Date(),new Date());assert.equal(await vault.get(f.file),null);await assert.rejects(reader.text(f.file,{password:fixture.password,expectedRevision:revision}),/版本已变化/);
  vault.forget(f.file);assert.equal(await vault.get(f.file),null);
 }finally{await reader.close();vault.close();}
});
