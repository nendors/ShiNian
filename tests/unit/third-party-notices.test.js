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
