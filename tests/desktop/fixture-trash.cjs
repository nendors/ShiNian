'use strict';
// Synthetic smoke sink only, never packaged app's real system recycle API.
// A Windows TEMP may be an 8.3 alias while native-picker paths are canonical.
// Compare actual filesystem paths, not textual aliases; reject external files,
// symlinks and a substituted destination directory.
const fs=require('node:fs/promises'),path=require('node:path');
function inside(root,file){const rel=path.relative(root,file);return !!rel&&!rel.startsWith('..')&&!path.isAbsolute(rel);}
function fixtureTrash(folder,retired){
 return async file=>{
  const root=await fs.realpath(folder),actual=await fs.realpath(file),source=await fs.lstat(file);
  if(!inside(root,actual)||source.isSymbolicLink()||(!source.isFile()&&!source.isDirectory()))throw Error('Smoke test cannot recycle files outside its fixture');
  const sink=path.join(root,'test-trash');await fs.mkdir(sink,{recursive:true});
  const stat=await fs.lstat(sink),realSink=await fs.realpath(sink);
  if(!stat.isDirectory()||stat.isSymbolicLink()||path.relative(sink,realSink))throw Error('Smoke test trash fixture is unsafe');
  const destination=path.join(sink,`${retired.length}-${path.basename(file)}`);
  if(await fs.lstat(destination).then(()=>true,e=>{if(e.code==='ENOENT')return false;throw e;}))throw Error('Smoke test trash fixture is already occupied');
  await fs.rename(file,destination);retired.push(file);
 };
}
module.exports={fixtureTrash};
