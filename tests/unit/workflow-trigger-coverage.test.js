'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const workflows=path.join(__dirname,'../../.github/workflows');
const sources={
 'candidate-upgrade.yml':['scripts/runtime-notices.cjs','licenses/electron-45.3.3-runtime-sources.json','licenses/electron-*-LICENSE.txt','tests/unit/runtime-notices.test.js','tests/desktop/installed-upgrade.cjs','tests/desktop/platform-install.cjs','src/main/recycle-review.js','src/main/linux-trash-review.js','src/main/mac-trash-review.js','tests/unit/mac-trash-review.test.js','src/main/app-sweep-review.js','src/main/mac-app-sweep.js','src/main/version-review.js','src/renderer/components/VersionReviewTab.jsx','tests/unit/version-review.test.js','src/main/mac-download-origin.js','tests/unit/advanced-conditions.test.js','src/main/mac-finder-metadata.js','src/main/mac-finder-metadata-edit.js','src/main/mac-finder-edit-journal.js','tests/unit/mac-finder-edit-journal.test.js','src/main/platform/posix/xattrs.c','tests/unit/mac-finder-edit.test.js','src/main/condition-tree.js','src/main/filesystem.js','src/main/filesystem-worker.js','src/renderer/components/ConditionTreeEditor.jsx','src/main/content-worker.js','src/main/content.js','tests/unit/content.test.js','scripts/native-license-inventory.cjs','licenses/canvas-1.1.1-license-review.json','licenses/canvas-rust-*.txt','tests/unit/third-party-notices.test.js','src/main/cloud-files.js','src/main/sync-archive.js','tests/unit/sync-protection.test.js'],
 'platform-candidate.yml':['scripts/runtime-notices.cjs','licenses/electron-45.3.3-runtime-sources.json','licenses/electron-*-LICENSE.txt','tests/unit/runtime-notices.test.js','tests/desktop/platform-install.cjs','src/main/linux-trash-review.js','src/main/mac-trash-review.js','tests/unit/mac-trash-review.test.js','src/main/mac-app-sweep.js','src/main/version-review.js','src/renderer/components/VersionReviewTab.jsx','tests/unit/version-review.test.js','src/main/mac-download-origin.js','tests/unit/advanced-conditions.test.js','src/main/mac-finder-metadata.js','src/main/mac-finder-metadata-edit.js','src/main/mac-finder-edit-journal.js','tests/unit/mac-finder-edit-journal.test.js','src/main/platform/posix/xattrs.c','tests/unit/mac-finder-edit.test.js','src/main/condition-tree.js','src/main/filesystem.js','src/main/filesystem-worker.js','src/renderer/components/ConditionTreeEditor.jsx','src/main/content-worker.js','src/main/content.js','tests/unit/content.test.js','scripts/native-license-inventory.cjs','licenses/canvas-1.1.1-license-review.json','licenses/canvas-rust-*.txt','tests/unit/third-party-notices.test.js','tests/unit/linux-trash-review.test.js','tests/unit/mac-app-sweep.test.js','src/main/sync-archive.js','tests/unit/sync-protection.test.js'],
};
test('staged safety modules trigger the existing relevant candidate verification rather than relying on a release-only check',()=>{
 for(const [file,paths] of Object.entries(sources)){
  paths.push('src/main/release-update.js','src/main/pending-maintenance.js','tests/unit/release-update.test.js','tests/unit/pending-maintenance.test.js');
  const yaml=fs.readFileSync(path.join(workflows,file),'utf8');
  const push=yaml.match(/\n  push:\r?\n([\s\S]*?)\n  workflow_dispatch:/)?.[1]||'';
  assert.match(push,/branches:\s*\[develop\]/,file);
  assert.match(push,/\n    paths:/,file);
  for(const source of paths)assert.ok(push.includes("- '"+source+"'"),file+' misses '+source);
  assert.match(yaml,/cancel-in-progress:\s*false/,file);
 }
});

test('Intel native CI runs the unchanged Automator fixture alone and retains every other current test suite',()=>{
 const {isolated,remaining}=require('../../scripts/run-intel-native.cjs').partition();
 assert.deepEqual(isolated,['tests/unit/automator-action.test.js']);
 assert.equal(new Set([...isolated,...remaining]).size,isolated.length+remaining.length);
 const files=fs.readdirSync(__dirname).filter(x=>x.endsWith('.test.js')).map(x=>'tests/unit/'+x).sort();
 assert.deepEqual([...isolated,...remaining].sort(),files);
 const yaml=fs.readFileSync(path.join(workflows,'platform-candidate.yml'),'utf8');
 assert.match(yaml,/node scripts\/run-intel-native\.cjs/);
 assert.match(yaml,/- 'scripts\/run-intel-native\.cjs'/);
});

test('heavy stages are explicit while full main acceptance and official baseline remain guarded',()=>{
 for(const n of ['integrated-soak.yml','performance-compare.yml']){ const y=fs.readFileSync(path.join(workflows,n),'utf8'); assert.doesNotMatch(y,/\n  push:/); assert.match(y,/workflow_dispatch:/); assert.match(y,/workflow_call:/); }
 const y=fs.readFileSync(path.join(workflows,'ci.yml'),'utf8');assert.match(y,/inputs.full_validation == true && needs.final-soak.result == 'success' && needs.final-performance.result == 'success'/);
 for(const n of ['ci.yml','candidate-upgrade.yml']){const y=fs.readFileSync(path.join(workflows,n),'utf8');assert.match(y,/ShiNian-2\.0\.0-Setup-original\.exe/);assert.match(y,/749719849615d25ff9aa9cf7d1bef54c226dddaed467fb2ef1f3bc12ffe78084/);}
});
