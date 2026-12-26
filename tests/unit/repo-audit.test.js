'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {audit,stagedPaths,trackedPaths,forbidden}=require('../../scripts/audit-repo.cjs');
test('public repository audit rejects actual forbidden tracked paths, missing Markdown targets and unsafe source paths without exposing text',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'shinian-audit-fixture-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 fs.mkdirSync(path.join(root,'docs'));fs.writeFileSync(path.join(root,'README.md'),'[local](docs/guide.md) [missing](docs/missing.md) [external](https://example.com)');fs.writeFileSync(path.join(root,'docs/guide.md'),'safe guide');
 fs.writeFileSync(path.join(root,'docs/private.pem'),'fixture, not actual secret');fs.writeFileSync(path.join(root,'docs/content.js'),'-----BEGIN '+'PRIVATE KEY-----\n'+'A'.repeat(40));
 const r=audit(root,['README.md','docs/guide.md','docs/private.pem','docs/content.js','../outside'],'fixture');
 assert.equal(r.localLinks,2);assert.deepEqual(r.errors.map(e=>e.issue).sort(),['generated or private path tracked','missing local Markdown link','possible private key material','unsafe path'].sort());assert.ok(!JSON.stringify(r).includes('A'.repeat(40)));
 assert.ok(forbidden('src/main/platform/posix/xattr-helper'));assert.ok(!forbidden('src/main/platform/posix/xattr-helper.c'));assert.ok(forbidden('src/renderer-dist/index.html'));assert.ok(!forbidden('licenses/canvas-1.1.1-Cargo.lock'));
});
test('actual source inventory has no forbidden tracked artifacts or broken local Markdown target',()=>{
 const root=path.resolve(__dirname,'../..');let files,mode;
 // A staged cloud workspace is not an actual Git index. Hosted runners must
 // not silently substitute its weaker source-only audit.
 if(process.env.GITHUB_ACTIONS==='true'){files=trackedPaths(root);mode='actual-git-index';}
 else if(fs.existsSync(path.join(root,'.git'))){files=trackedPaths(root);mode='actual-git-index';}
 else{files=stagedPaths(root);mode='staged-source-not-git-index';}
 const result=audit(root,files,mode);assert.ok(result.fileCount>100&&result.markdownCount>20&&result.localLinks>20);
 assert.deepEqual(result.errors,[]);console.log('REPOSITORY AUDIT',JSON.stringify(result));
});
