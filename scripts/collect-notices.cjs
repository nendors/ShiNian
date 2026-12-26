'use strict';
// Generate distributable notice evidence from the actually installed runtime
// packages; do not scan user folders or copy arbitrary dependency source.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const root=path.resolve(__dirname,'..'),lock=require('../package-lock.json');
const nativeInventory=require('./native-license-inventory.cjs');
const maxFile=12*1024*1024,maxTotal=48*1024*1024;
const supplemental={
 '@nodable/entities':['nodable-entities-MIT.txt'],
 'tr46':['tr46-MIT.txt'],
 '@tesseract.js-data/eng':['tessdata-Apache-2.0.txt'],
 '@tesseract.js-data/chi_sim':['tessdata-Apache-2.0.txt'],
};
const noticeName=/^(?:licen[cs]e|notice|copying|copyright)(?:$|[._-])/i;
function matchSkiaNotices(sbom,manifest){
 if(manifest.upstream!=='@napi-rs/canvas@1.1.1'||manifest.components?.length!==12)throw Error('Invalid pinned Skia notice manifest');
 const catalog=new Map(manifest.components.map(c=>[c.name,c]));if(catalog.size!==12)throw Error('Duplicate Skia notice entry');
 const matched=[];
 function visit(components){
  for(const c of components||[]){
   if(typeof c['bom-ref']==='string'&&c['bom-ref'].startsWith('skia-vendored:')){
    const row=catalog.get(c.name),props=new Map((c.properties||[]).map(p=>[p.name,p.value]));
    if(!row||row.version!==c.version||c['bom-ref']!=='skia-vendored:'+row.name+'@'+row.version||props.get('cdx:skia:depsPath')!==row.depPath||props.get('cdx:skia:repositoryUrl')!==row.repo||matched.includes(row.name))throw Error('Unreviewed Skia vendor SBOM pin: '+c.name);
    matched.push(row.name);
   }
   if(c.components)visit(c.components);
  }
 }
 visit(sbom.components);if(!matched.length)throw Error('Missing actual Skia vendor SBOM pins');return matched.sort();
}
function collect(project=root){
 const depRoot=fs.realpathSync(path.join(project,'node_modules')),blocks=[],summary=[],nativeReviews=[];let total=0;
 function add(label,file,preserve=false){
  const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.size>maxFile)throw Error('Unsafe notice file: '+label);
  const content=fs.readFileSync(file,'utf8');total+=Buffer.byteLength(content);if(total>maxTotal)throw Error('Notice aggregate too large');
  blocks.push('\n===== '+label+' =====\n'+(preserve?content:content.trimEnd())+'\n');
 }
 function visit(dir,prefix,out,depth=0){
  if(depth>12)return;
  for(const e of fs.readdirSync(dir,{withFileTypes:true})){
   if(e.isSymbolicLink()||e.name==='node_modules'||e.name==='.git')continue;
   const target=path.join(dir,e.name),label=prefix+e.name;
   if(e.isDirectory())visit(target,label+'/',out,depth+1);
   else if(e.isFile()&&(noticeName.test(e.name)||e.name==='sbom.cdx.json'))out.push({label,target});
  }
 }
 for(const [key,record]of Object.entries(lock.packages)){
  if(!key||record.dev)continue;
  if(!key.startsWith('node_modules/')||key.includes('..'))throw Error('Unexpected runtime package path');
  const candidate=path.join(project,key);
  if(!fs.existsSync(candidate)){if(record.optional)continue;throw Error('Required runtime package absent: '+key);}
  const canonical=fs.realpathSync(candidate);
  if(!canonical.startsWith(depRoot+path.sep))throw Error('Dependency path escaped package root');
  const pkg=JSON.parse(fs.readFileSync(path.join(canonical,'package.json'),'utf8'));
  if(pkg.version!==record.version)throw Error('Dependency version mismatch: '+key);
  const notices=[];visit(canonical,'',notices);let licenseFiles=0;
  for(const item of notices.sort((a,b)=>a.label.localeCompare(b.label))){add(pkg.name+'@'+pkg.version+'/'+item.label,item.target);if(noticeName.test(path.basename(item.label)))licenseFiles++;if(item.label.endsWith('sbom.cdx.json')){const rows=nativeInventory.inventory(fs.readFileSync(item.target,'utf8'));nativeReviews.push({package:pkg.name,version:pkg.version,rows,...(pkg.name.startsWith('@napi-rs/canvas-')?{skia:JSON.parse(fs.readFileSync(item.target,'utf8')),skiaDigest:createHash('sha256').update(fs.readFileSync(item.target)).digest('hex')}:{})});}}
  const supplement=[...(supplemental[pkg.name]||[])];
  if(pkg.name.startsWith('@napi-rs/canvas-')){supplement.push('skia-BSD-3-Clause.txt');add(pkg.name+' — parent MIT license',path.join(depRoot,'@napi-rs/canvas/LICENSE'));}
  if(pkg.name==='@napi-rs/canvas')supplement.push('skia-BSD-3-Clause.txt');
  for(const name of supplement)add(pkg.name+' — upstream supplemental '+name,path.join(project,'licenses',name));
  // Some older packages embed their license text in the shipped README.
  if(!licenseFiles&&!supplement.length){
   const readme=fs.readdirSync(canonical).find(n=>/^readme(?:\.|$)/i.test(n));
   if(readme){
    const content=fs.readFileSync(path.join(canonical,readme),'utf8');
    const match=/(?:^|\n)#{1,6}\s*license[^\n]*\n([\s\S]*)/i.exec(content);
    if(match&&/copyright|permission is hereby granted/i.test(match[1])){add(pkg.name+' — license in '+readme,path.join(canonical,readme));licenseFiles++;}
   }
  }
  if(!licenseFiles&&!supplement.length)throw Error('Missing distributable notice for '+pkg.name+'@'+pkg.version);
  summary.push({name:pkg.name,version:pkg.version,declared:record.license||pkg.license||'see included LICENSE',notices:licenseFiles,supplement:supplement.length,sbom:notices.some(n=>n.label.endsWith('sbom.cdx.json'))});
 }
 add('ShiNian repository license',path.join(project,'LICENSE.md'));
 add('ShiNian legacy ISC copyright and permission notice',path.join(project,'licenses','ShiNian-1.x-ISC.txt'));
 add('ShiNian third-party attribution',path.join(project,'THIRD_PARTY_NOTICES.md'));
 add('Supplemental license sources',path.join(project,'licenses','README.md'));
 const runtimeManifest=require('./runtime-notices.cjs').sourceNotices(project);
 add('Pinned Electron runtime source evidence',path.join(project,'licenses','electron-45.3.3-runtime-sources.json'));
 for(const row of runtimeManifest.licenses)add('Verified runtime source license '+row.file,path.join(project,'licenses',row.file));
 for(const name of ['canvas-1.1.1-source-manifest.json','MPL-2.0-cssparser.txt','MPL-2.0-dtoa-short.txt'])add('Pinned native source evidence: '+name,path.join(project,'licenses',name));
 // Raw SBOM omissions remain visible; independently matched upstream notices
 // are separate evidence, pinned to the exact canvas version.
 const reviewFile=path.join(project,'licenses','canvas-1.1.1-license-review.json');
 const pinned=JSON.parse(fs.readFileSync(reviewFile,'utf8')),canvasPkg=summary.find(x=>x.name==='@napi-rs/canvas');
 if(canvasPkg?.version==='1.1.1'){
  if(pinned.upstream!=='@napi-rs/canvas@1.1.1'||pinned.registryCrates.length!==6)throw Error('Unexpected native notice review manifest');
  add('Pinned native upstream review evidence',reviewFile);
  const files=new Map();
  for(const row of pinned.registryCrates)for(const item of row.licenseFiles){
   if(!/^canvas-rust-[a-zA-Z0-9_.-]+\.txt$/.test(item.bundled)||!/^[a-f0-9]{64}$/.test(item.sha256))throw Error('Unsafe upstream notice reference');
   if(files.has(item.bundled)&&files.get(item.bundled)!==item.sha256)throw Error('Conflicting native notice hash');
   files.set(item.bundled,item.sha256);
  }
  for(const [name,hash] of files){
   const file=path.join(project,'licenses',name),st=fs.lstatSync(file);
   if(!st.isFile()||st.isSymbolicLink()||st.size>maxFile||createHash('sha256').update(fs.readFileSync(file)).digest('hex')!==hash)throw Error('Native upstream notice checksum mismatch: '+name);
   add('Verified native upstream license '+name,file);
  }
 }
 if(canvasPkg?.version==='1.1.1'){
  const skiaManifestFile=path.join(project,'licenses','canvas-1.1.1-skia-notices.json'),manifest=JSON.parse(fs.readFileSync(skiaManifestFile,'utf8'));
  const vendors=nativeReviews.filter(x=>x.skia);if(!vendors.length)throw Error('Actual installed canvas platform SBOM missing');
  add('Pinned Skia vendor upstream evidence',skiaManifestFile);
  const rust=require('./rust-notices.cjs').verifyRustNotices(project,vendors.map(x=>x.rows));add('Exact upstream Rust registry notice evidence',rust.manifestFile);add('Original Rust registry license and notice bytes',rust.bundleFile,true);
  const files=new Map();
  for(const pkg of vendors){const names=matchSkiaNotices(pkg.skia,manifest),key=pkg.package.replace('@napi-rs/',''),reviewed=manifest.platformTarballs?.[key],locked=lock.packages['node_modules/'+pkg.package];
   if(reviewed&&(reviewed.integrity!==locked?.integrity||reviewed.tarball!==locked?.resolved||reviewed.version!==pkg.version||reviewed.sbomSHA256!==pkg.skiaDigest||JSON.stringify(names)!==JSON.stringify(reviewed.matched)))throw Error('Canvas platform SBOM differs from verified registry archive: '+pkg.package);
   blocks.push('\n===== Matched actual Skia vendor pins: '+pkg.package+' =====\n'+names.join(', ')+'\n');}
  for(const row of manifest.components){
   if(!row.licenseFiles?.length)throw Error('Missing pinned vendor notice');
   for(const f of row.licenseFiles){
    if(!/^canvas-skia-[a-zA-Z0-9_.-]+\.txt$/.test(f.bundled)||!(/^[a-f0-9]{64}$/.test(f.sha256))||!(/^[a-f0-9]{40}$/.test(f.gitBlob))||files.has(f.bundled))throw Error('Unsafe Skia notice reference');
    files.set(f.bundled,f);
   }
  }
  for(const [name,proof] of files){
   const file=path.join(project,'licenses',name),st=fs.lstatSync(file);
   if(!st.isFile()||st.isSymbolicLink()||st.size!==proof.bytes||st.size>maxFile)throw Error('Skia notice size mismatch: '+name);
   const b=fs.readFileSync(file),sha=createHash('sha256').update(b).digest('hex'),blob=createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex');
   if(sha!==proof.sha256||blob!==proof.gitBlob)throw Error('Skia notice checksum mismatch: '+name);
   add('Verified Skia vendor upstream license '+name,file);
  }
 }
 const header='ShiNian — bundled third-party license and notice evidence\nRuntime packages installed for this build: '+summary.length+'\nElectron and Chromium notices are distributed with the standard Electron runtime. Native SBOM records, where provided, supplement these texts; a separate native transitive license review remains necessary before formal distribution.\n'+summary.map(x=>x.name+'@'+x.version+' | '+x.declared+' | '+x.notices+' license/notice files, '+x.supplement+' supplements'+(x.sbom?', SBOM':'')).join('\n')+'\n';
 const review=nativeReviews.map(x=>'\n===== Native source-license review: '+x.package+'@'+x.version+' =====\n'+nativeInventory.render(x.rows)+'\n').join('');
 return {summary,nativeReviews,text:header+review+blocks.join('')};
}
if(require.main===module){const result=collect();const out=path.join(root,'artifacts','THIRD_PARTY_LICENSES.txt');fs.mkdirSync(path.dirname(out),{recursive:true});fs.writeFileSync(out,result.text);console.log('Bundled license notices:',result.summary.length,'packages,',Buffer.byteLength(result.text),'bytes');}
module.exports={collect,matchSkiaNotices};
