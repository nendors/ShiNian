'use strict';
// Synthetic, isolated benchmark. No real settings or history is read/written.
// Run with Node supporting node:sqlite; do not treat timings as user hardware.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),{performance}=require('node:perf_hooks'),{spawnSync}=require('node:child_process');
const {HistoryArchive}=require('../../src/main/history-archive');
function row(index){return {id:'id-'+index,taskId:'group-'+Math.floor(index/25),source:'fixture/input/'+index+'.txt',target:'fixture/archive/'+index+'.txt',time:'2026-12-31T00:00:00Z',action:'copy',...(index%10===0?{error:'fixture-error'}:{}),metadata:'x'.repeat(120)};}
async function main(){
 const [mode,file,generation,identity]=process.argv.slice(2);
 if(mode==='page'||mode==='full'){
  const archive=new HistoryArchive(file);global.gc?.();const base=process.memoryUsage().rss,start=performance.now();
  let result=mode==='page'?archive.pageCommitted(Number(generation),50000,identity,{filter:'all'}):archive.latestCommitted(Number(generation));
  const timeMs=performance.now()-start,peakRssKiB=process.resourceUsage().maxRSS,after=process.memoryUsage().rss;
  if(mode==='page'){assert.equal(result.rows.length,20);assert.equal(result.rows[0].id,'id-50000');}else assert.equal(result.history.length,100000);
  console.log(JSON.stringify({mode,timeMs:Math.round(timeMs*10)/10,baseRss:base,afterRss:after,peakRssKiB,count:result.count,returned:mode==='page'?result.rows.length:result.history.length}));
  return;
 }
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-history-scale-'));
 try{
  const archiveFile=path.join(root,'synthetic.sqlite'),archive=new HistoryArchive(archiveFile),records=Array.from({length:100000},(_,i)=>row(i)),start=performance.now();
  const generation=archive.observeDurable(records);console.log(JSON.stringify({fixture:100000,generation:generation.id,digest:generation.digest,setupMs:Math.round(performance.now()-start)}));
  for(const kind of ['full','page']){const child=spawnSync(process.execPath,['--expose-gc',__filename,kind,archiveFile,String(generation.id),generation.archiveId],{encoding:'utf8',timeout:120000});assert.equal(child.status,0,child.stderr);console.log(child.stdout.trim());}
  const filtered=archive.pageCommitted(generation.id,5000,generation.archiveId,{filter:'error',query:'fixture-error'});assert.equal(filtered.matched,10000);assert.equal(filtered.rows[0].id,'id-50000');console.log(JSON.stringify({filtered:filtered.matched,rows:filtered.rows.length,index:filtered.rows[0].index}));
 }finally{await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
