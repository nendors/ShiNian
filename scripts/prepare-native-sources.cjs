'use strict';
// Copies exact registry archives, never extracts/executes them. Online mode
// is only an explicit release-build step, not desktop application behavior.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto'),{execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),manifest=require('../licenses/canvas-1.1.1-source-manifest.json'),limit=2*1024*1024;
function fileFor(c){
 if(!c||!/^[a-zA-Z0-9_-]{1,100}$/.test(c.name)||!/^\d+\.\d+\.\d+(?:[a-zA-Z0-9.+-]*)$/.test(c.version)||!/^[a-f0-9]{64}$/.test(c.sha256))throw Error('Invalid pinned source row');
 return c.name+'-'+c.version+'.crate';
}
function checked(file,sha){
 const st=fs.lstatSync(file);
 if(!st.isFile()||st.isSymbolicLink()||st.size<=0||st.size>limit)throw Error('Invalid source archive');
 const b=fs.readFileSync(file);
 if(createHash('sha256').update(b).digest('hex')!==sha)throw Error('Pinned native source checksum mismatch');
 return b;
}
function prepare(output,offline){
 const out=path.resolve(output);fs.mkdirSync(out,{mode:0o700});
 for(const c of manifest.crates){
  const name=fileFor(c),target=path.join(out,name);
  if(offline){fs.writeFileSync(target,checked(path.join(path.resolve(offline),name),c.sha256),{flag:'wx'});}
  else{
   const temp=target+'.download';
   execFileSync('curl',['--fail','--show-error','--silent','--proto','=https','--max-time','30','--max-filesize',String(limit),'--output',temp,'https://static.crates.io/crates/'+c.name+'/'+name],{stdio:'inherit',timeout:35000});
   checked(temp,c.sha256);fs.renameSync(temp,target);
  }
  checked(target,c.sha256);
 }
 for(const name of ['canvas-1.1.1-source-manifest.json','MPL-2.0-cssparser.txt','MPL-2.0-dtoa-short.txt'])fs.copyFileSync(path.join(root,'licenses',name),path.join(out,name),fs.constants.COPYFILE_EXCL);
 fs.writeFileSync(path.join(out,'SOURCE-NOTICE.txt'),'Pinned upstream source archive checksums match the tagged canvas Cargo.lock and crates.io registry index. These are the four MPL-2.0 crates identified in the inspected native SBOM. The selectors archive contains MPL notices in source headers; the MPL text is supplied alongside. Other native and runtime licensing obligations remain subject to separate review.\n',{flag:'wx'});
}
if(require.main===module){
 const [output,mode,offline]=process.argv.slice(2);
 if(!output||!['--online','--offline'].includes(mode)||mode==='--offline'&&!offline||mode==='--online'&&offline)throw Error('Usage: prepare-native-sources.cjs OUTPUT --online | --offline SOURCE_DIRECTORY');
 prepare(output,mode==='--offline'?offline:null);
}
module.exports={fileFor,checked,prepare};
