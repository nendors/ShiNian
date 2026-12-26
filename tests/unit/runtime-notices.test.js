'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {sourceNotices,fromDistribution,prepare,verifyInstalled,verifyVersions}=require('../../scripts/runtime-notices.cjs');
const root=path.resolve(__dirname,'../..');
test('Electron exact source umbrella notices and npm release checksum references match source and dependency lock',()=>{
 const m=sourceNotices(),lock=require('../../package-lock.json').packages['node_modules/electron'],checksums=require('../../node_modules/electron/checksums.json');
 assert.equal(lock.version,m.electronVersion);assert.match(m.electronCommit,/^[0-9a-f]{40}$/);assert.match(m.depsBlob,/^[0-9a-f]{40}$/);assert.equal(m.licenses.length,3);
 for(const [target,sha] of Object.entries(m.distributionZipSHA256))assert.equal(checksums['electron-v'+m.electronVersion+'-'+target+'.zip'],sha);
 const out=require('../../scripts/collect-notices.cjs').collect();assert.match(out.text,/Verified runtime source license electron-node-24.22.3-LICENSE.txt/);assert.match(out.text,/Verified runtime source license electron-chromium-156.0.8078.100-LICENSE.txt/);
});
test('runtime notice contract rejects mismatched distribution, missing and modified installed notices or version identity',t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'shinian-runtime-notices-'));t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const m=sourceNotices(),dist=path.join(base,'dist'),installed=path.join(base,'installed'),resources=path.join(installed,'resources');fs.mkdirSync(dist);fs.mkdirSync(resources,{recursive:true});
 fs.copyFileSync(path.join(root,'licenses','electron-45.3.3-LICENSE.txt'),path.join(dist,'LICENSE'));
 const html='<!doctype html><html><head><title>Licenses</title></head><body>'+('synthetic license notice '.repeat(3000))+'</body></html>';
 fs.writeFileSync(path.join(dist,'LICENSES.chromium.html'),html);fs.writeFileSync(path.join(dist,'version'),'v'+m.electronVersion+'\n');
 const checksums=require('../../node_modules/electron/checksums.json'),options={platform:'linux',arch:'x64',version:m.electronVersion,checksums,manifest:m};
 const e=fromDistribution(dist,options),generated=path.join(base,'evidence.json');fs.writeFileSync(generated,JSON.stringify(e));
 assert.equal(e.files.length,2);fs.copyFileSync(path.join(dist,'LICENSE'),path.join(installed,'LICENSE.electron.txt'));fs.copyFileSync(path.join(dist,'LICENSES.chromium.html'),path.join(installed,'LICENSES.chromium.html'));fs.copyFileSync(generated,path.join(resources,'ELECTRON_RUNTIME_NOTICES.json'));
 const verify=()=>verifyInstalled(installed,resources,generated,{platform:'linux',arch:'x64',manifest:m});assert.deepEqual(verify(),e);
 verifyVersions({electron:e.electron,node:e.node,chrome:e.chrome,platform:'linux',arch:'x64'},e);
 assert.throws(()=>verifyVersions({electron:e.electron,node:'invalid',chrome:e.chrome,platform:'linux',arch:'x64'},e),/versions differ/);
 fs.appendFileSync(path.join(installed,'LICENSES.chromium.html'),'changed');assert.throws(verify,/size changed/);
 fs.unlinkSync(path.join(dist,'LICENSES.chromium.html'));assert.throws(()=>fromDistribution(dist,options),/ENOENT/);
 fs.writeFileSync(path.join(dist,'LICENSES.chromium.html'),'incomplete');assert.throws(()=>fromDistribution(dist,options),/incomplete/);
 assert.throws(()=>fromDistribution(dist,{...options,version:'0.0.0'}),/version differs/);
});

test('installer-only preparation resolves the lazy Electron entry before reading pinned runtime notices',t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'shinian-lazy-runtime-'));t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const m=sourceNotices(),npmRoot=path.join(base,'node_modules/electron');
 fs.mkdirSync(npmRoot,{recursive:true});fs.cpSync(path.join(root,'licenses'),path.join(base,'licenses'),{recursive:true});
 fs.copyFileSync(path.join(root,'package-lock.json'),path.join(base,'package-lock.json'));
 fs.copyFileSync(path.join(root,'node_modules/electron/checksums.json'),path.join(npmRoot,'checksums.json'));
 fs.writeFileSync(path.join(npmRoot,'package.json'),JSON.stringify({version:m.electronVersion,main:'index.js'}));
 fs.writeFileSync(path.join(npmRoot,'index.js'),`const fs=require('fs'),path=require('path'),dist=path.join(__dirname,'dist'),exe=path.join(dist,process.platform==='darwin'?'Electron.app/Contents/MacOS/Electron':process.platform==='win32'?'electron.exe':'electron');fs.mkdirSync(path.dirname(exe),{recursive:true});fs.writeFileSync(exe,'fixture only');fs.writeFileSync(path.join(dist,'version'),'v${m.electronVersion}');fs.copyFileSync(path.resolve(__dirname,'../../licenses/electron-${m.electronVersion}-LICENSE.txt'),path.join(dist,'LICENSE'));fs.writeFileSync(path.join(dist,'LICENSES.chromium.html'),'<html><body>'+('license fixture '.repeat(5000))+'</body></html>');module.exports=exe;`);
 assert.equal(fs.existsSync(path.join(npmRoot,'dist')),false);
 const e=prepare(base);assert.equal(e.electron,m.electronVersion);assert.equal(e.platform,process.platform);
 assert.equal(JSON.parse(fs.readFileSync(path.join(base,'artifacts/ELECTRON_RUNTIME_NOTICES.json'),'utf8')).files.length,2);
});
