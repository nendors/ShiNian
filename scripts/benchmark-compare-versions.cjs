// Reproducible same-machine, same synthetic dataset comparison. No files
// outside the isolated temporary directory are scanned or indexed.
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{performance}=require('node:perf_hooks'),{createHash}=require('node:crypto'),assert=require('node:assert/strict');
const summary=values=>{const sorted=[...values].sort((a,b)=>a-b);return {medianMs:sorted.length%2?sorted[Math.floor(sorted.length/2)]:(sorted[sorted.length/2-1]+sorted[sorted.length/2])/2,p95Ms:sorted[Math.ceil(sorted.length*.95)-1],samples:values};};
const digest=rows=>createHash('sha256').update(rows.sort().join('\n')).digest('hex');
(async()=>{
 const candidate=path.resolve(__dirname,'..'),baseline=path.resolve(process.argv[2]||'baseline-1.4');
 const versions=[{name:'1.4.0',root:baseline},{name:require(path.join(candidate,'package.json')).version,root:candidate}];
 assert.equal(require(path.join(baseline,'package.json')).version,'1.4.0');
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-compare-')),tree=path.join(root,'tree'),expected=[],N=10000;
 try{
  await fs.mkdir(tree);
  for(let d=0;d<100;d++){const dirname='dir-'+String(d).padStart(3,'0'),folder=path.join(tree,dirname);await fs.mkdir(folder);
   for(let s=0;s<100;s+=16)await Promise.all(Array.from({length:Math.min(16,100-s)},async(_,i)=>{const n=s+i,name='file-'+String(n).padStart(3,'0')+'.txt',bytes=Buffer.from('seed-20261225:'+d+':'+n);expected.push([path.join(dirname,name),bytes.length,'file'].join('|'));await fs.writeFile(path.join(folder,name),bytes);}));
  }
  const want=digest(expected),full=[],incremental=[];
  const scan=async(v,names)=>{
   const worker=require(path.join(v.root,'src/main/filesystem-worker.js')),real=fs.lstat;let pending=0,peak=0,calls=0;
   fs.lstat=async(...args)=>{pending++;peak=Math.max(peak,pending);calls++;try{return await real(...args);}finally{pending--;}};
   try{const start=performance.now(),out=await worker.inspectDirectory(tree,names,{}, {recursive:true,maxDepth:10}),ms=performance.now()-start;
    const actual=digest(out.items.map(r=>[path.relative(tree,r.file),r.stat.size,r.stat.type].join('|')));
    if(!names){assert.equal(out.items.length,N);assert.equal(actual,want);}else{assert.equal(out.items.length,1);assert.equal(path.relative(tree,out.items[0].file),names[0]);}
    return {version:v.name,ms,peak,calls,items:out.items.length,digest:actual};
   }finally{fs.lstat=real;}
  };
  // Same files and warm cache; alternate visit ordering to reduce bias.
  for(const v of versions)await scan(v,null);
  for(let trial=0;trial<5;trial++){
   const order=trial%2?[...versions].reverse():versions;
   for(const v of order){full.push(await scan(v,null));incremental.push(await scan(v,[path.join('dir-004','file-003.txt')]));}
  }
  const indices=[];
  for(const [n,v] of versions.entries()){
   const folder=path.join(root,'index-'+n),target=path.join(folder,'archive'),source=path.join(folder,'incoming'),other=path.join(folder,'unrelated');await fs.mkdir(target,{recursive:true});await fs.writeFile(source,'same');await fs.writeFile(path.join(target,'duplicate'),'same');
   const {DuplicateIndex}=require(path.join(v.root,'src/main/duplicate-index.js')),index=new DuplicateIndex(path.join(folder,'cache.sqlite'));
   try{
    await index.load();index.db.exec('BEGIN');const fields=index.db.prepare('PRAGMA table_info(files)').all().map(x=>x.name),scoped=fields.includes('scope_key'),put=index.db.prepare('INSERT INTO files(file,size,stamp,partial,full,directory'+(scoped?',scope_key':'')+') VALUES(?,?,?,?,?,?'+(scoped?',?':'')+')');
    for(let i=0;i<30000;i++){const f=path.join(other,'row-'+i);put.run(f,4,'old',null,null,other,...(scoped?[f]:[]));}index.db.exec('COMMIT');
    let sqlRows=0;for(const key of ['selectBySize','selectAllFiles','selectScopedBySize','selectScopedFiles'])if(index[key]){const old=index[key],iterate=old.iterate.bind(old);index[key]={iterate:function*(...args){for(const row of iterate(...args)){sqlRows++;yield row;}}};}
    const samples=[];for(let r=0;r<5;r++){sqlRows=0;const start=performance.now(),result=await index.check([{source,target:path.join(target,'incoming')}]);const ms=performance.now()-start;assert.equal(result.groups.length,1);assert.equal(result.issues.length,0);samples.push({ms,sqlRows,groups:result.groups.length,issues:result.issues.length});}
    indices.push({version:v.name,unrelatedCachedRecords:30000,first:samples[0],repeats:samples.slice(1),repeat:summary(samples.slice(1).map(x=>x.ms))});
   }finally{await index.close();}
  }
  const metrics=versions.map(v=>{const f=full.filter(x=>x.version===v.name),i=incremental.filter(x=>x.version===v.name);return{version:v.name,full:summary(f.map(x=>x.ms)),incremental:summary(i.map(x=>x.ms)),peakLstat:Math.max(...f.map(x=>x.peak)),fullItems:N,incrementalItems:1,fullScanDigest:want,scopedIndex:indices.find(x=>x.version===v.name)};});
  const candidateMetrics=metrics[1];assert.ok(candidateMetrics.full.p95Ms<=30000,'recursive scan over 30 seconds');assert.ok(candidateMetrics.peakLstat>0&&candidateMetrics.peakLstat<=16,'recursive lstat concurrency outside gate');assert.ok(candidateMetrics.scopedIndex.repeats.every(x=>x.sqlRows<=10),'unrelated cache rows leaked into scoped result');
  const report={commit:process.env.GITHUB_SHA||null,runId:process.env.GITHUB_RUN_ID||null,seed:20261225,node:process.version,platform:process.platform,arch:process.arch,cpu:os.cpus()[0]?.model,logicalCpu:os.cpus().length,cache:'same warm local disk; no forced eviction',raw:{full,incremental},metrics};
  await fs.mkdir(path.join(candidate,'artifacts'),{recursive:true});await fs.writeFile(path.join(candidate,'artifacts','performance-compare.json'),JSON.stringify(report,null,2));
  console.log('PERF COMPARE',JSON.stringify(report));
 }finally{await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
})().catch(error=>{console.error(error);process.exitCode=1;});
