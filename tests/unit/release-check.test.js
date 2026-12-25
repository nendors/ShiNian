'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {API,RELEASES,checkRelease,classify,interpret}=require('../../src/main/release-check');
const metadata=(v='2.0.0')=>({tag_name:'v'+v,html_url:RELEASES+'/tag/v'+v,draft:false,prerelease:false});
const reply=raw=>new Response(JSON.stringify(raw),{headers:{'content-type':'application/json'}});
test('release comparison is numeric, recognizes same-base development and refuses malformed versions',()=>{
 assert.equal(classify('1.9.9','1.10.0'),'update-available');
 assert.equal(classify('2.0.0-dev.1','2.0.0'),'update-available');
 assert.equal(classify('2.0.0-dev.1','1.4.0'),'ahead-of-stable');
 assert.equal(classify('2.0.0','2.0.0'),'up-to-date');
 assert.throws(()=>classify('2.00.0','2.0.0'),/版本号/);
 for(const obj of [{...metadata(),prerelease:true},{...metadata(),draft:true},{...metadata(),html_url:'https://example.test/payload'},{...metadata(),tag_name:'v2.0.0-rc.1'}])assert.throws(()=>interpret(obj,'1.4.0'),/核验|无效/);
});
test('manual release request uses one fixed credential-free GET with no installed version or user metadata',async()=>{
 let count=0;const value=await checkRelease('2.0.0-dev.1',{fetcher:async(url,opts)=>{count++;assert.equal(url,API);assert.equal(opts.method,'GET');assert.equal(opts.credentials,'omit');assert.equal(opts.redirect,'error');assert.equal(opts.body,undefined);assert.ok(!JSON.stringify(opts.headers).includes('2.0.0'));return reply(metadata());}});
 assert.equal(count,1);assert.equal(value.status,'update-available');assert.equal(value.releasePage,RELEASES);
});
test('network, unavailable releases, oversized or malicious response fails closed without any install action',async()=>{
 assert.equal((await checkRelease('1.4.0',{fetcher:async()=>new Response('',{status:404})})).status,'no-stable-release');
 await assert.rejects(checkRelease('1.4.0',{fetcher:async()=>new Response('',{status:429})}),/受限/);
 await assert.rejects(checkRelease('1.4.0',{fetcher:async()=>{throw Error('private route');}}),/无法连接/);
 await assert.rejects(checkRelease('1.4.0',{fetcher:async()=>new Response('x'.repeat(1048577),{headers:{'content-type':'application/json'}})}),/过大/);
 await assert.rejects(checkRelease('1.4.0',{fetcher:async()=>reply({...metadata(),html_url:'https://evil.invalid'})}),/无效/);
});
