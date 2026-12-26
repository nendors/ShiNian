'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {fromHeader,normalizeAddress}=require('../../src/main/mail-header'),{validateConditionTree,evaluateConditionTree}=require('../../src/main/condition-tree'),advanced=require('../../src/main/advanced-conditions'),filesystem=require('../../src/main/filesystem');
const fixture=(header,body='body secret')=>Buffer.from(header+'\r\n\r\n'+body);
const rule=value=>({action:'copy',conditionVersion:2,conditionTree:{type:'group',op:'all',children:[{type:'condition',key:'mailHeaderFrom',value}]}});
test('bounded local EML From parsing matches a single declared sender, not body, Reply-To, or spoofed multiple fields',()=>{
 assert.equal(fromHeader(fixture('From: Display Name <sender@Example.COM>\r\nSubject: Test'),'sender@example.com'),true);
 assert.equal(fromHeader(fixture('From: other@example.com\r\nReply-To: sender@example.com','From: sender@example.com'),'sender@example.com'),false);
 assert.equal(fromHeader(fixture('From: "Name, Given"\r\n <sender@example.com>'),'sender@example.com'),true);
 assert.equal(fromHeader(fixture('From: Sender@example.com'),'sender@example.com'),false);
 for(const h of ['Reply-To: sender@example.com','From: sender@example.com\r\nFrom: other@example.com','From: sender@example.com,other@example.com','From: a@evil.example <sender@example.com>','From: user@example.com\x00','From: sender@example.com\rBroken','Subject: '+'x'.repeat(1000)])assert.throws(()=>fromHeader(fixture(h),'sender@example.com'),/缺失|歧义/);
 assert.throws(()=>fromHeader(Buffer.from('From: sender@example.com\n'), 'sender@example.com'),/缺失/);
 assert.equal(normalizeAddress('user@example.com?token=secret'),null);
 assert.throws(()=>validateConditionTree({...rule('sender@example.com'),action:'trash'}),/回收站/);
});
test('real filesystem worker evaluates exported EML header, returns boolean evidence only, refuses missing/non-EML and links',async t=>{
 const d=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'shinian-mail-'));t.after(async()=>{await filesystem.close();await fs.rm(d,{recursive:true,force:true,maxRetries:5,retryDelay:100});});
 const file=path.join(d,'mail.eml');await fs.writeFile(file,fixture('From: private-local-address@example.com\r\nSubject: never disclose','private body'));
 const r=rule('private-local-address@example.com'),st=await filesystem.lstat(file);
 const out=await evaluateConditionTree(r,{metadata:()=>assert.fail('not metadata-only'),structure:n=>advanced.evaluateStructure(n,file,st,r)});
 assert.equal(out.matched,true);assert.doesNotMatch(JSON.stringify(out),/private-local-address|private body|never disclose/);
 const bad=path.join(d,'missing.eml');await fs.writeFile(bad,fixture('Subject: private only'));
 await assert.rejects(filesystem.mailHeaderFrom(bad,'private-local-address@example.com'),/歧义|缺失/);
 await fs.writeFile(path.join(d,'fake.txt'),fixture('From: private-local-address@example.com'));
 await assert.rejects(filesystem.mailHeaderFrom(path.join(d,'fake.txt'),'private-local-address@example.com'),/歧义|缺失/);
 if(process.platform!=='win32'){await fs.symlink(file,path.join(d,'link.eml'));await assert.rejects(filesystem.mailHeaderFrom(path.join(d,'link.eml'),'private-local-address@example.com'));}
});
