// Synthetic cache load, isolated from the user's archive. Run: node scripts/benchmark-index-scope.cjs [unrelated records]
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {performance}=require('node:perf_hooks');
const {DuplicateIndex}=require('../src/main/duplicate-index');
(async()=>{
 const count=Number(process.argv[2]??30000);if(!Number.isInteger(count)||count<1||count>100000)throw new Error('记录数量需为 1–100000');
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-scope-benchmark-')),target=path.join(root,'archive'),source=path.join(root,'incoming'),index=new DuplicateIndex(path.join(root,'cache.sqlite'));
 try{
  await fs.mkdir(target);await fs.writeFile(source,'same');await fs.writeFile(path.join(target,'duplicate'),'same');
  await index.load();index.db.exec('BEGIN');
  const columns=index.db.prepare('PRAGMA table_info(files)').all().map(x=>x.name);
  const withScope=columns.includes('scope_key');const insert=index.db.prepare('INSERT INTO files(file,size,stamp,partial,full,directory'+(withScope?',scope_key':'')+') VALUES(?,?,?,?,?,?'+(withScope?',?':'')+')');
  // Unrelated cache records mimic previous runs in other archive roots; no fake records are used as actual candidates.
  const other=path.join(root,'archive-unrelated');
  for(let i=0;i<count;i++){const file=path.join(other,'file-'+i);insert.run(file,4,'old',null,null,other,...(withScope?[file]:[]));}index.db.exec('COMMIT');
  let sqlRows=0;const wrapped=[];
  for(const key of ['selectBySize','selectAllFiles','selectScopedBySize','selectScopedFiles']) if(index[key]){
   const old=index[key], iterate=old.iterate.bind(old);
   index[key]={iterate:function*(...args){for(const row of iterate(...args)){sqlRows++;yield row;}}};wrapped.push(key);
  }
  const items=[{source,target:path.join(target,'incoming')}],results=[];
  for(const phase of ['first','repeat','repeat','repeat']){sqlRows=0;const start=performance.now(),result=await index.check(items);results.push({phase,milliseconds:Number((performance.now()-start).toFixed(2)),sqlRows,duplicateGroups:result.groups.length,issues:result.issues.length});}
  console.log(JSON.stringify({unrelatedCachedRecords:count,wrapped,results},null,2));
 }finally{index.close();await fs.rm(root,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
