const { execFileSync } = require('node:child_process');
const path=require('node:path');
const {build,Platform}=require('electron-builder');
const projectRoot=path.resolve(__dirname,'..');
execFileSync(process.execPath,[path.join(projectRoot,'scripts','runtime-notices.cjs')],{cwd:projectRoot,stdio:'inherit',windowsHide:true});
execFileSync(process.execPath,[path.join(projectRoot,'scripts','collect-notices.cjs')],{cwd:projectRoot,stdio:'inherit',windowsHide:true});
execFileSync(process.execPath,[path.join(projectRoot,'scripts','build-native.cjs')],{cwd:projectRoot,stdio:'inherit',windowsHide:true});
execFileSync(process.execPath, [path.join(projectRoot, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], { cwd: projectRoot, stdio: 'inherit', windowsHide: true });
build({projectDir:projectRoot,config:path.join(projectRoot,'electron-builder.config.cjs'),publish:'never',...(process.argv.includes('--dir')?{targets:Platform.current().createTarget('dir')}:{})})
  .then(files=>console.log('Built:',files.join('\n')))
  .catch(error=>{console.error(error);process.exitCode=1;});
