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
 assert.ok(Buffer.byteLength(out.text)<48*1024*1024);
});
