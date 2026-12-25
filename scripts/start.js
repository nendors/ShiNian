const { spawn, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const projectRoot=path.resolve(__dirname,'..');
const env = {...process.env}; delete env.ELECTRON_RUN_AS_NODE;
const smoke = process.argv.includes('--smoke');
if(process.argv.includes('--packaged')){
  const output=path.join(projectRoot,'dist',`v${require('../package.json').version}`),arch=process.arch;
  let bundles=[];
  if(process.platform==='win32')bundles=[path.join(output,'win-unpacked','resources','app'),path.join(output,`win-${arch}-unpacked`,'resources','app')];
  else if(process.platform==='darwin')bundles=[path.join(output,`mac-${arch}`,'ShiNian.app','Contents','Resources','app'),path.join(output,'mac','ShiNian.app','Contents','Resources','app')];
  else if(process.platform==='linux')bundles=[path.join(output,`linux-${arch}-unpacked`,'resources','app'),path.join(output,'linux-unpacked','resources','app')];
  const existing=[...new Set(bundles)].filter(p=>fs.existsSync(path.join(p,'package.json')));
  if(existing.length!==1)throw new Error('要求唯一与本机平台架构匹配的已打包应用，找到 '+existing.length+' 个');
  env.SHI_NIAN_TEST_APP=existing[0];
  if(!fs.existsSync(path.join(env.SHI_NIAN_TEST_APP,'package.json')))throw new Error('请先运行 npm run pack 或 pack:dir');
} else {
  execFileSync(process.execPath,[path.join(projectRoot,'scripts','build-native.cjs')],{cwd:projectRoot,stdio:'inherit',windowsHide:true});
  execFileSync(process.execPath, [path.join(projectRoot, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], { cwd: projectRoot, stdio: 'inherit', windowsHide: true });
}
const smokeDirectory = smoke ? fs.mkdtempSync(path.join(os.tmpdir(), 'shinian-smoke-')) : null;
if (smokeDirectory) env.SHI_NIAN_SMOKE_DIR = smokeDirectory;
function cleanup() {
  if (smokeDirectory && path.dirname(path.resolve(smokeDirectory)) === path.resolve(os.tmpdir()) && path.basename(smokeDirectory).startsWith('shinian-smoke-')) {
    fs.rmSync(smokeDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
process.on('exit', cleanup);
const child = spawn(require('electron'), [smoke ? path.join(projectRoot,'tests/desktop/smoke.cjs') : projectRoot], { cwd: projectRoot, env, stdio: 'inherit', windowsHide: true });
child.on('exit', (code, signal)=>process.exit(signal ? 1 : code ?? 0));
child.on('error', error=>{console.error(error);process.exit(1);});
