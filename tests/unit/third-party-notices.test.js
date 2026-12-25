'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {collect}=require('../../scripts/collect-notices.cjs');
test('installed runtime dependencies have distributable notice evidence, native SBOM and font/WASM notices',()=>{
 const out=collect(),p=out.summary;
 for(const name of ['react','pdfjs-dist','tesseract.js','@tesseract.js-data/eng','ssh2','jszip'])assert.ok(p.some(x=>x.name===name),name);
 assert.ok(p.every(x=>x.notices>0||x.supplement>0));
 assert.match(out.text,/pdfjs-dist[^\n]*\/standard_fonts\/LICENSE/);
 assert.match(out.text,/tessdata-Apache-2.0.txt/);
 assert.ok(p.some(x=>x.name.startsWith('@napi-rs/canvas-')&&x.sbom));
 assert.match(out.text,/ShiNian repository license/);
 assert.match(out.text,/GNU GENERAL PUBLIC LICENSE/);
 assert.match(out.text,/Version 3, 29 June 2007/);
 assert.match(out.text,/ShiNian legacy ISC copyright and permission notice/);
 assert.match(out.text,/Copyright \(c\) 2026 ShiNian contributors/);
 assert.ok(Buffer.byteLength(out.text)<48*1024*1024);
});

test('2.0 source and package declare GPL v3 only and retain prior ISC notice without relicensing dependencies',()=>{
 const fs=require('node:fs'),path=require('node:path');
 const root=path.resolve(__dirname,'../..');
 const read=file=>fs.readFileSync(path.join(root,file),'utf8');
 const pkg=JSON.parse(read('package.json')),lock=JSON.parse(read('package-lock.json'));
 assert.equal(pkg.license,'GPL-3.0-only');assert.equal(lock.packages[''].license,pkg.license);
 assert.match(read('LICENSE.md'),/GNU GENERAL PUBLIC LICENSE[\s\S]*Version 3, 29 June 2007/);
 assert.match(read('LICENSE.md'),/END OF TERMS AND CONDITIONS/);
 assert.match(read('licenses/ShiNian-1.x-ISC.txt'),/ISC License[\s\S]*Copyright \(c\) 2026 ShiNian contributors[\s\S]*Permission to use, copy, modify/);
 const config=require('../../electron-builder.config.cjs');
 for(const f of ['LICENSE.md','licenses/ShiNian-1.x-ISC.txt','THIRD_PARTY_NOTICES.md'])assert.ok(config.files.includes(f),f);
 const workflow=read('.github/workflows/ci.yml');
 assert.match(workflow,/git archive --format=tar\.gz/);
 assert.match(workflow,/sha256sum "\$\{files\[@\]\}" "\$source_archive"/);
 assert.match(workflow,/gh release create[^\n]*"release-output\/\$source_archive"/);
 assert.equal(lock.packages['node_modules/jszip'].license,'(MIT OR GPL-3.0-or-later)');
});

test('native SBOM inventory distinguishes missing, possible source-review alternatives and exact version source hints',()=>{
 const {inventory,render}=require('../../scripts/native-license-inventory.cjs');
 const rows=inventory(JSON.stringify({bomFormat:'CycloneDX',components:[
  {name:'lib',version:'1.2.3',purl:'pkg:cargo/lib@1.2.3',licenses:[{expression:'MPL-2.0'}]},
  {name:'alt',version:'2.0.0',licenses:[{expression:'MIT OR GPL-3.0-or-later'}]},
  {name:'missing',version:'1.0.0',purl:'pkg:cargo/missing@9.0.0'},
  {name:'permissive',licenses:[{license:{id:'MIT'}}]}
 ]}));
 assert.equal(rows.find(x=>x.name==='alt').flag,'source-license-review');
 assert.equal(rows.find(x=>x.name==='missing').flag,'missing-license-review');
 assert.equal(rows.find(x=>x.name==='missing').sourceHint,null);
 assert.equal(rows.find(x=>x.name==='lib').sourceHint,'https://crates.io/crates/lib/1.2.3');
 assert.match(render(rows),/4 components; 1 missing declarations; 2 possible source-license review entries/);
 assert.throws(()=>inventory('{"bomFormat":"CycloneDX","components":[{"name":"bad\\nname"}]}'),/safe name/);
 const actual=collect();assert.ok(actual.nativeReviews.length>0);assert.match(actual.text,/Native source-license review:/);assert.match(actual.text,/not verified matching source/);
});

test('pinned native source review uses exact versions, rejects changed archives, and publishes a separate source asset',t=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{createHash}=require('node:crypto');
 const {checked,fileFor}=require('../../scripts/prepare-native-sources.cjs'),manifest=require('../../licenses/canvas-1.1.1-source-manifest.json');
 assert.equal(manifest.crates.length,4);assert.equal(manifest.upstream,'@napi-rs/canvas@1.1.1');
 for(const c of manifest.crates)assert.match(fileFor(c),/\.crate$/);
 assert.throws(()=>fileFor({name:'../escape',version:'1.0.0',sha256:'0'.repeat(64)}),/Invalid/);
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shinian-source-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const f=path.join(dir,'sample.crate');fs.writeFileSync(f,'source');
 const hash=createHash('sha256').update('source').digest('hex');assert.equal(checked(f,hash).toString(),'source');fs.writeFileSync(f,'modified');assert.throws(()=>checked(f,hash),/checksum mismatch/);
 const workflow=fs.readFileSync(path.join(__dirname,'../../.github/workflows/ci.yml'),'utf8');
 assert.match(workflow,/prepare-native-sources\.cjs native-source-staging --online/);
 assert.match(workflow,/sha256sum[^\n]*"\$native_source_archive"/);
 assert.match(workflow,/gh release create[^\n]*"release-output\/\$native_source_archive"/);
});

test('verified upstream notice texts for six previously undeclared native crates are independently shipped without rewriting raw SBOM',()=>{
 const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
 const root=path.resolve(__dirname,'../../licenses'),m=require('../../licenses/canvas-1.1.1-license-review.json');
 assert.equal(m.registryCrates.length,6);assert.equal(m.workspaceEvidence.length,2);
 for(const r of m.registryCrates){assert.match(r.sha256,/^[a-f0-9]{64}$/);assert.match(r.license,/^MIT(?: OR Apache-2\.0)?$/);for(const n of r.licenseFiles)assert.equal(createHash('sha256').update(fs.readFileSync(path.join(root,n.bundled))).digest('hex'),n.sha256);}
 const out=collect();assert.match(out.text,/Pinned native upstream review evidence/);assert.match(out.text,/Verified native upstream license canvas-rust-/);assert.match(out.text,/composite artifact/);assert.ok(out.nativeReviews.length>0);
});
