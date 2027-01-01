'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url');
const {sameLocalFile,isTrustedIpcSender,trustedHandler}=require('../../src/main/ipc-sender');
test('trusted handler accepts only exact main renderer document and still passes normal arguments',()=>{
 const file=path.resolve('renderer dist','index.html'),url=pathToFileURL(file).href;
 const frame={processId:12,routingId:14,parent:null,url},contents={isDestroyed:()=>false,mainFrame:frame};
 assert.ok(sameLocalFile(url,file));assert.ok(isTrustedIpcSender({sender:contents,senderFrame:frame},contents,file));
 const handler=trustedHandler(ev=>isTrustedIpcSender(ev,contents,file),(_,arg)=>arg+1);
 assert.equal(handler({sender:contents,senderFrame:frame},4),5);
 assert.throws(()=>handler({sender:{...contents},senderFrame:frame},4),{code:'UNTRUSTED_IPC_SENDER'});
});
test('IPC rejects embedded, stale, remote, alternate local file, missing and destroyed frame identities',()=>{
 const file=path.resolve('renderer dist','index.html'),url=pathToFileURL(file).href;
 const main={processId:2,routingId:3,parent:null,url},contents={isDestroyed:()=>false,mainFrame:main};
 for(const frame of [null,{...main,parent:{}},{...main,routingId:7},{...main,processId:7},{...main,url:'https://example.invalid/index.html'},{...main,url:pathToFileURL(path.resolve('other','index.html')).href},{...main,url:url+'?x=1'},{...main,url:url+'#x'}]){
  assert.equal(isTrustedIpcSender({sender:contents,senderFrame:frame},contents,file),false);
 }
 assert.equal(isTrustedIpcSender({sender:contents,senderFrame:main},null,file),false);
 assert.equal(isTrustedIpcSender({sender:contents,senderFrame:main},{...contents,isDestroyed:()=>true},file),false);
});
