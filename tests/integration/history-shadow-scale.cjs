'use strict';
// Synthetic isolated-process microbenchmark. No user data and no app-wide
// speed claim. Compare rebuild versus updating existing shadow with exactly
// the same new snapshot. Run: node tests/integration/history-shadow-scale.cjs
const {spawnSync}=require('node:child_process'),path=require('node:path'),fs=require('node:fs'),os=require('node:os'),{performance}=require('node:perf_hooks'),{createHash}=require('node:crypto');
const {HistoryShadowIndex}=require('../../src/main/history-shadow-index');
const id='4ff00ef0-b633-4d68-a7d2-a3a5a2fc1800';
if(process.argv[2]==='worker'){
 const [mode,nText,root]=process.argv.slice(3),n=Number(nText);
 const rows=Array.from({length:n},(_,i)=>({id:'generated-'+i,source:'fixture/source/'+i,target:'fixture/archive/'+i,error:i%10===0?'review':null,pendingTrash:i%25===0,undoneAt:i%13===0?'done':null}));
 const seed=mode==='seed';
 if(!seed)rows.unshift({id:'new-record',source:'fixture/new'});
 const text=JSON.stringify(rows),anchor={archiveId:id,generation:seed?1:2,digest:createHash('sha256').update(text).digest('hex'),count:rows.length},file=path.join(root,mode==='full'?'full.sqlite':'incremental.sqlite');
 const start=performance.now(),result=new HistoryShadowIndex(file).reconcile(text,anchor),ms=performance.now()-start;
 if(!result.verified||result.digest!==anchor.digest||result.count!==rows.length)throw Error('对账无效');
 console.log(JSON.stringify({mode,n,ms:Number(ms.toFixed(2)),peakRSSKiB:process.resourceUsage().maxRSS,bytes:fs.statSync(file).size,...result}));
}else{
 const sizes=process.argv.slice(2).map(Number);if(!sizes.length)sizes.push(10000,100000);
 for(const n of sizes){
  if(!Number.isInteger(n)||n<1||n>1000000)throw Error('规模无效');
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'shinian-shadow-bench-')));
  try{
   const data={};for(const mode of ['seed','full','update']){
    const p=spawnSync(process.execPath,[__filename,'worker',mode,String(n),root],{encoding:'utf8',timeout:120000});
    if(p.error||p.status!==0)throw p.error||Error(p.stderr);data[mode]=JSON.parse(p.stdout);
   }
   if(data.full.digest!==data.update.digest||data.full.written!==n+1||data.update.written!==1||data.update.reused!==n)throw Error('增量计数或摘要不一致');
   console.log(JSON.stringify({fixture:n,full:data.full,incremental:data.update,seed:data.seed,elapsedRatio:Number((data.full.ms/data.update.ms).toFixed(2))}));
  }finally{fs.rmSync(root,{recursive:true,force:true});}
 }
}
