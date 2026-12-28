'use strict';
const {test}=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{createHash}=require('node:crypto');
const {ReleaseUpdater,installerName,assetURL,manifestHashes}=require('../../src/main/release-update');
const version='2.0.3',current='2.0.2',name=installerName(version,'win32','x64'),payload=Buffer.from('synthetic installer only');
const digest=b=>createHash('sha256').update(b).digest('hex');
const manifest=Buffer.from(digest(payload)+'  '+name+'\n');
const metadata=(n,b)=>({name:n,size:b.length,state:'uploaded',digest:'sha256:'+digest(b),browser_download_url:assetURL(version,n)});
function provider({badPayload=false,evilRedirect=false,omittedAssets=false,delay}={}){
 return {
  releaseChecker:async()=>({status:'update-available',latest:version,assets:omittedAssets?null:[metadata(name,payload),metadata('SHA256SUMS.txt',manifest)]}),
  fetcher:async(url,opts)=>{
   assert.equal(opts.credentials,'omit');assert.equal(opts.redirect,'manual');
   if(url.endsWith('SHA256SUMS.txt'))return new Response(manifest,{headers:{'content-length':String(manifest.length)}});
   if(url===assetURL(version,name))return new Response(null,{status:302,headers:{location:evilRedirect?'https://evil.invalid/payload':'https://release-assets.githubusercontent.com/file'}});
   assert.equal(url,'https://release-assets.githubusercontent.com/file');
   if(delay)await delay;
   const data=badPayload?Buffer.alloc(payload.length,1):payload;
   return new Response(data,{headers:{'content-length':String(data.length)}});
  }
 };
}
async function fixture(t,options={}){
 const workspace=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-updater-test-'));t.after(()=>fs.rm(workspace,{recursive:true,force:true}));
 return {workspace,updater:new ReleaseUpdater({workspace,platform:'win32',arch:'x64',...provider(options)})};
}
test('downloads exact official platform package, verifies API and manifest and rejects local tampering',async t=>{
 const {updater}=await fixture(t);
 const result=await updater.download(current,version);
 assert.equal(result.state,'ready',JSON.stringify(result));assert.equal(result.verification,'api-and-manifest');assert.equal(result.sha256,digest(payload));
 const file=await updater.verifiedFile(result.token);assert.deepEqual(await fs.readFile(file),payload);
 await assert.rejects(updater.verifiedFile('wrong-token'),/失效/);
 assert.equal((await updater.download(current,version)).token,result.token);
 await fs.writeFile(file,'altered');await assert.rejects(updater.verifiedFile(result.token),/变化|核验/);
});
test('never accepts an incorrect installer digest or non-GitHub redirect; failure leaves no staged payload',async t=>{
 for(const options of [{badPayload:true},{evilRedirect:true},{badPayload:true,omittedAssets:true}]){
  const {workspace,updater}=await fixture(t,options);const result=await updater.download(current,version);
  assert.equal(result.state,'failed');assert.deepEqual(await fs.readdir(workspace),[]);
  await assert.rejects(updater.verifiedFile('anything'),/失效/);
 }
});
test('download is single-flight, cancellation never grants an install token',async t=>{
 let finish;const delay=new Promise(r=>finish=r);
 const {updater,workspace}=await fixture(t,{delay});
 const pending=updater.download(current,version);
 await assert.rejects(updater.download(current,version),/正在下载/);
 assert.equal(updater.cancel(),true);finish();
 const aborted=await pending;assert.equal(aborted.state,'cancelled');assert.deepEqual(await fs.readdir(workspace),[]);
});
test('asset selection and manifest parsing refuse ambiguous/unsafe data',()=>{
 assert.equal(installerName(version,'darwin','arm64'),'ShiNian-2.0.3-mac-arm64.dmg');
 assert.equal(installerName(version,'linux','x64'),'ShiNian-2.0.3-linux-x86_64.AppImage');
 assert.throws(()=>installerName(version,'linux','arm64'),/没有适合/);assert.throws(()=>assetURL(version,'../file.exe'),/不支持/);
 assert.throws(()=>manifestHashes(manifest.toString()+manifest.toString()),/重复/);
});
