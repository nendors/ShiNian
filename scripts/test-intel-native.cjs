'use strict';
// Keep the real Automator assertion and deadline, but isolate its framework
// initialization from concurrent filesystem/framework suites on Intel CI.
const path=require('node:path'),fs=require('node:fs'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),only='tests/unit/automator-action.test.js';
function partition(){
 const found=[];
 function walk(dir){
  for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
   if(entry.isSymbolicLink()||['node_modules','.git','dist','artifacts','renderer-dist'].includes(entry.name))continue;
   const file=path.join(dir,entry.name);
   if(entry.isDirectory())walk(file);
   else if(entry.isFile()&&/(?:^test\.[cm]?js$|(?:^|[.-])test\.[cm]?js$|(?:^|[.-])spec\.[cm]?js$)/.test(entry.name))found.push(path.relative(root,file).split(path.sep).join('/'));
  }
 }
 walk(path.join(root,'tests'));
 if(!found.includes(only)||found.length<2)throw Error('Missing native Automator or remaining tests');
 return {isolated:[only],remaining:found.filter(f=>f!==only).sort()};
}
function run(args){const result=spawnSync(process.execPath,args,{cwd:root,env:process.env,stdio:'inherit'});if(result.error)throw result.error;if(result.status!==0)process.exit(result.status??1);}
if(require.main===module){
 const {isolated,remaining}=partition();
 console.log('Intel test partition:',isolated.length,'isolated native suite,',remaining.length,'remaining suites');
 run(['scripts/build-native.cjs']);
 run(['--test','--test-concurrency=1',...isolated]);
 run(['--test','--test-concurrency=2',...remaining]);
}
module.exports={partition};
