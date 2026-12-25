'use strict';const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),attrs=require('../../src/main/posix-xattrs'),filesystem=require('../../src/main/filesystem'),copy=require('../../src/main/io-watchdog');
const enabled=['linux','darwin'].includes(process.platform),name=Buffer.from(process.platform==='linux'?'user.shinian.meta':'com.hinto.shinian.meta').toString('hex'),dirName=Buffer.from(process.platform==='linux'?'user.shinian.dir':'com.hinto.shinian.dir').toString('hex');
test('actual POSIX file and directory extended attributes are preserved and included in independent fingerprints',{skip:!enabled},async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-xattr-'));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const source=path.join(root,'source'),target=path.join(root,'target');await fs.mkdir(source);const child=path.join(source,'file.txt');await fs.writeFile(child,'ordinary bytes');
 attrs.set(child,name,Buffer.from([0,1,255,0]));attrs.set(source,dirName,Buffer.from('dir value'));
 const before=await filesystem.fingerprint(source),result=await copy.copy(source,target,{exclusive:true});assert.equal(result.fingerprint,before);assert.equal(await filesystem.fingerprint(target),before);
 assert.deepEqual(attrs.get(path.join(target,'file.txt'),name),Buffer.from([0,1,255,0]));assert.equal(attrs.get(target,dirName).toString(),'dir value');assert.equal(await fs.readFile(path.join(target,'file.txt'),'utf8'),'ordinary bytes');
 assert.throws(()=>attrs.set(path.join(target,'file.txt'),name,Buffer.from('overwrite')),{code:'POSIX_XATTR_UNAVAILABLE'});
 const extra=Buffer.from(process.platform==='linux'?'user.shinian.extra':'com.hinto.shinian.extra').toString('hex');attrs.set(path.join(target,'file.txt'),extra,Buffer.from('new attr'));assert.notEqual(await filesystem.fingerprint(target),before);
 const zip=path.join(root,'no-loss.zip');await assert.rejects(require('../../src/main/secure-zip').createZip(source,zip),/ZIP格式不保留/);await assert.rejects(fs.access(zip));
});
