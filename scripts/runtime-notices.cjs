'use strict';
// Bind exact upstream Electron distribution notices to installed packages.
// This is evidence of notice preservation, not a reproducible build or legal certification.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{createHash}=require('node:crypto');
const root=path.resolve(__dirname,'..'),sourceFile=path.join(root,'licenses/electron-45.3.3-runtime-sources.json');
const source=()=>JSON.parse(fs.readFileSync(sourceFile,'utf8'));
const hash=(b,algo='sha256')=>createHash(algo).update(b).digest('hex');
function fileBytes(file,max=64*1024*1024){const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.size<1||st.size>max)throw Error('Unsafe runtime notice: '+path.basename(file));const b=fs.readFileSync(file);if(b.length!==st.size)throw Error('Runtime notice changed size');return b;}
function sourceNotices(project=root,manifest=source()){
 if(manifest.licenses?.length!==3)throw Error('Unexpected upstream runtime notice set');
 const seen=new Set();
 for(const row of manifest.licenses){
  if(!/^electron-(?:node-|chromium-)?[0-9.]+-LICENSE\.txt$/.test(row.file)||seen.has(row.file))throw Error('Unsafe runtime source notice name');
  seen.add(row.file);const b=fileBytes(path.join(project,'licenses',row.file));
  if(b.length!==row.bytes||hash(b)!==row.sha256||createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex')!==row.gitBlob)throw Error('Runtime source notice hash mismatch: '+row.file);
 }
 return manifest;
}
function fromDistribution(dist,{platform=process.platform,arch=process.arch,version,checksums,manifest=source()}={}){
 const target=platform+'-'+arch;
 assert.equal(version,manifest.electronVersion,'Electron package version differs from reviewed source');
 assert.equal(fileBytes(path.join(dist,'version'),100).toString('utf8').trim().replace(/^v/,''),version,'Electron distribution version mismatch');
 const zip='electron-v'+version+'-'+target+'.zip';
 assert.match(manifest.distributionZipSHA256[target]||'',/^[a-f0-9]{64}$/,'Unreviewed runtime target');
 assert.equal(checksums?.[zip],manifest.distributionZipSHA256[target],'Electron npm release checksum changed');
 const mit=fileBytes(path.join(dist,'LICENSE'),1024*1024),html=fileBytes(path.join(dist,'LICENSES.chromium.html'));
 const expected=manifest.licenses.find(r=>r.file==='electron-'+version+'-LICENSE.txt');
 assert.equal(hash(mit),expected.sha256,'Electron binary distribution MIT notice differs from pinned source');
 if(html.length<50000||!/<html(?:\s|>)/i.test(html.subarray(0,65536).toString('utf8'))||!/(?:copyright|license)/i.test(html.subarray(0,65536).toString('utf8')))throw Error('Chromium generated notice is missing or incomplete');
 return {format:'shinian-electron-notice-evidence',version:1,electron:version,node:manifest.nodeVersion,chrome:manifest.chromiumVersion,platform,arch,releaseZip:zip,releaseZipChecksumReference:checksums[zip],files:[
  {name:'LICENSE.electron.txt',bytes:mit.length,sha256:hash(mit)},
  {name:'LICENSES.chromium.html',bytes:html.length,sha256:hash(html)}
 ]};
}
function prepare(project=root){
 const manifest=sourceNotices(project),npmRoot=path.join(project,'node_modules','electron'),pkg=JSON.parse(fs.readFileSync(path.join(npmRoot,'package.json'),'utf8')),locked=JSON.parse(fs.readFileSync(path.join(project,'package-lock.json'),'utf8')).packages['node_modules/electron'];
 assert.equal(pkg.version,locked.version,'Installed Electron differs from lock');
 // Electron >=45 lazily fetches the binary on its first require. Installer-only
 // jobs do not launch the source application first. Resolve the actual pinned
 // package before checking the distribution; do not accept an external override.
 if(process.env.ELECTRON_OVERRIDE_DIST_PATH)throw Error('External Electron distribution override is not allowed for reviewed packages');
 const dist=path.join(npmRoot,'dist'),executable=require(npmRoot);
 const expected=path.join(dist,process.platform==='darwin'?'Electron.app/Contents/MacOS/Electron':process.platform==='win32'?'electron.exe':'electron');
 assert.equal(path.resolve(executable),expected,'Electron executable is outside the reviewed distribution');
 if(!fs.statSync(expected).isFile())throw Error('Electron executable is missing or invalid');
 const checksums=JSON.parse(fs.readFileSync(path.join(npmRoot,'checksums.json'),'utf8')),evidence=fromDistribution(dist,{version:pkg.version,checksums,manifest});
 const out=path.join(project,'artifacts','ELECTRON_RUNTIME_NOTICES.json');fs.mkdirSync(path.dirname(out),{recursive:true});fs.writeFileSync(out,JSON.stringify(evidence,null,2)+'\n');
 console.log('Electron runtime notice evidence',JSON.stringify(evidence));return evidence;
}
function verifyInstalled(directory,resources,generated,{platform=process.platform,arch=process.arch,manifest=source()}={}){
 const b=fileBytes(generated,32768),e=JSON.parse(b.toString('utf8'));
 assert.equal(e.format,'shinian-electron-notice-evidence');assert.equal(e.version,1);assert.equal(e.platform,platform);assert.equal(e.arch,arch);assert.equal(e.electron,manifest.electronVersion);assert.equal(e.node,manifest.nodeVersion);assert.equal(e.chrome,manifest.chromiumVersion);
 assert.equal(e.releaseZip,'electron-v'+e.electron+'-'+platform+'-'+arch+'.zip');assert.equal(e.releaseZipChecksumReference,manifest.distributionZipSHA256[platform+'-'+arch]);
 assert.deepEqual(e.files?.map(x=>x.name),['LICENSE.electron.txt','LICENSES.chromium.html']);
 assert.equal(hash(fileBytes(path.join(resources,'ELECTRON_RUNTIME_NOTICES.json'),32768)),hash(b),'Installed runtime evidence differs from build');
 for(const row of e.files){const actual=fileBytes(path.join(directory,row.name));assert.equal(actual.length,row.bytes,'Installed runtime notice size changed: '+row.name);assert.equal(hash(actual),row.sha256,'Installed runtime notice changed: '+row.name);}
 return e;
}
function verifyVersions(actual,e){assert.deepEqual(actual,{electron:e.electron,node:e.node,chrome:e.chrome,platform:e.platform,arch:e.arch},'Installed runtime versions differ from exact source pins');}
module.exports={sourceNotices,fromDistribution,prepare,verifyInstalled,verifyVersions};
if(require.main===module)prepare();
