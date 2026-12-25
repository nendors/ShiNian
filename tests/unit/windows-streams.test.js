'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),{createHash}=require('node:crypto');
const streams=require('../../src/main/windows-streams');
test('Windows native stream response permits bounded metadata, rejects unknown names, duplicates and excessive data without exposing raw values',()=>{
 assert.deepEqual(streams.validateRows([{name:'::$DATA',length:'1000000000'},{name:':Zone.Identifier:$DATA',length:'25'},{name:':custom:$DATA',length:'0'}]),[{name:'Zone.Identifier',size:25},{name:'custom',size:0}]);
 for(const rows of [[{name:':x:y:$DATA',length:'1'}],[{name:':..:$DATA',length:'1'}],[{name:':x:$DATA',length:'999999999'}],[{name:':x:$DATA',length:'1'},{name:':X:$DATA',length:'1'}]])assert.throws(()=>streams.validateRows(rows),{code:'WINDOWS_STREAM_UNAVAILABLE'});
 const a=createHash('sha256').update('old'),b=createHash('sha256').update('old');streams.addProof(a,[]);assert.equal(a.digest('hex'),b.digest('hex'));
});
test('actual Windows verified copy retains Zone.Identifier and custom named data stream and hashes their bytes; changed ADS is not same duplicate',{skip:process.platform!=='win32'},async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-win-streams-')),source=path.join(root,'source.txt'),target=path.join(root,'target.txt'),other=path.join(root,'other.txt');
 t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));const payload='actual ordinary data',zone='[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://example.invalid/path?secret=fixture\r\n';
 await fs.writeFile(source,payload);await fs.writeFile(source+':Zone.Identifier',zone);await fs.writeFile(source+':Metadata',Buffer.from([0,1,255,2]));
 const before=await require('../../src/main/filesystem').fingerprint(source),copy=require('../../src/main/io-watchdog');const result=await copy.copy(source,target,{exclusive:true});
 assert.equal(result.fingerprint,before);assert.equal(await require('../../src/main/filesystem').fingerprint(target),before);assert.equal(await fs.readFile(target,'utf8'),payload);assert.equal(await fs.readFile(target+':Zone.Identifier','utf8'),zone);assert.deepEqual(await fs.readFile(target+':Metadata'),Buffer.from([0,1,255,2]));
 const zip=path.join(root,'archive.zip');await assert.rejects(require('../../src/main/secure-zip').createZip(source,zip),/ZIP格式不保留/);await assert.rejects(fs.access(zip));
 await fs.writeFile(other,payload);assert.notEqual(await require('../../src/main/filesystem').fingerprint(other),before);
 await fs.writeFile(target+':Metadata',Buffer.from([0,2,255,2]));assert.notEqual(await require('../../src/main/filesystem').fingerprint(target),before);assert.deepEqual(await fs.readFile(source+':Metadata'),Buffer.from([0,1,255,2]));
});
