// Isolated fixture benchmark; never scans the user's archive.
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {performance}=require('node:perf_hooks');
const {DuplicateIndex}=require('../src/main/duplicate-index');
(async()=>{
  const count=Number(process.argv[2]||2000);if(!Number.isInteger(count)||count<1||count>5000)throw new Error('文件数量需为 1–5000');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-benchmark-')),target=path.join(root,'archive'),source=path.join(root,'incoming');
  const index=new DuplicateIndex(path.join(root,'cache.sqlite'));
  try{
    await fs.mkdir(target);await fs.writeFile(source,'same');await fs.writeFile(path.join(target,'duplicate'),'same');
    for(let start=0;start<count;start+=16)await Promise.all(Array.from({length:Math.min(16,count-start)},(_,offset)=>fs.writeFile(path.join(target,`file-${start+offset}`),'x'.repeat(start+offset+16))));
    let calculated=0,scans=0;const hash=index.hash.bind(index),walk=index.walkTarget.bind(index);
    index.hash=async(file,partial,...args)=>{if(!index.record(file)?.[partial?'partial':'full'])calculated++;return hash(file,partial,...args);};
    index.walkTarget=async(file,...args)=>{if(file===target)scans++;return walk(file,...args);};
    const items=[{source,target:path.join(target,'incoming')}],results=[];
    for(const phase of ['first','repeat']){calculated=0;scans=0;const start=performance.now(),result=await index.check(items);results.push({phase,milliseconds:Number((performance.now()-start).toFixed(1)),targetScans:scans,newHashes:calculated,duplicateGroups:result.groups.length});}
    console.log(JSON.stringify({targetFiles:count+1,results},null,2));
  }finally{index.close();await fs.rm(root,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
