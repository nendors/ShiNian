'use strict';
// Actual SourceMonitor + filesystem worker, isolated synthetic files only.
// This is a baseline monitoring workload, not the complete 2.0 A04 gate:
// it checks event reconciliation, not the full Electron execution lifecycle.
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {SourceMonitor}=require('../src/main/source-monitor');const filesystem=require('../src/main/filesystem');
const {performance}=require('node:perf_hooks');
const pause=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-soak-2-'));const monitor=new SourceMonitor({interval:300000}),expected=new Map(),known=new Map(),start=Date.now(),duration=2*60*60*1000;
 const criteria={ [dir]:{recursive:true,maxDepth:0} };
 let polls=0,edits=0,calibrations=0,corrections=0,errors=0,lastLog=Date.now(),maxPoll=0,peak=0;
 async function write(file,value){await fs.writeFile(file,value);const st=await fs.stat(file);expected.set(file,st.size);}
 async function poll(recheck=[]){const begin=performance.now();const update=await monitor.poll([dir],{},recheck,criteria);const ms=performance.now()-begin;maxPoll=Math.max(maxPoll,ms);polls++;errors+=update.errors.length;if(update.errors.length)console.log('monitor-error',JSON.stringify(update.errors));for(const file of update.removed)known.delete(file);for(const {file,stat} of update.updates)if(stat.type==='file')known.set(file,stat.size);peak=Math.max(peak,known.size);}
 function verify(){let mismatches=0;for(const [f,s]of expected)if(known.get(f)!==s)mismatches++;for(const f of known.keys())if(!expected.has(f))mismatches++;return mismatches;}
 try{
  for(let b=0;b<100;b++){const batch=path.join(dir,'batch-'+String(b).padStart(3,'0'));await fs.mkdir(batch);for(let i=0;i<100;i+=16)await Promise.all(Array.from({length:Math.min(16,100-i)},(_,j)=>write(path.join(batch,'file-'+String(i+j).padStart(3,'0')+'.txt'),'initial-'+b+'-'+(i+j))));}
  const s=performance.now();await poll();const initialMs=performance.now()-s;assert.equal(expected.size,10000);assert.equal(verify(),0);console.log('INITIAL',JSON.stringify({files:expected.size,ms:initialMs.toFixed(2),seed:'fixed-v2',actualStart:new Date().toISOString()}));
  const runStart=Date.now();let nextMutation=runStart+20000,nextCalibration=runStart+300000,round=0;
  while(Date.now()-runStart<duration){
   if(Date.now()>=nextMutation){round++;nextMutation+=60000;const all=[...expected.keys()];const changed=[];for(let i=0;i<8;i++){const file=all[(round*97+i*13)%all.length];await write(file,'changed-'+round+'-'+i+'-'+'.'.repeat(round%24));changed.push(file);edits++;}
    const old=all[(round*17+5)%all.length],replacement=path.join(path.dirname(old),'new-'+round+'.txt');if(old&&!changed.includes(old)){await fs.rename(old,replacement);expected.delete(old);expected.set(replacement,(await fs.stat(replacement)).size);edits++;}
    await pause(1500);await poll();if(verify()){await pause(1500);await poll();if(verify()){corrections++;monitor.invalidate();await poll();}}
    assert.equal(verify(),0,'directory reconciliation mismatch');
   }else await poll();
   if(Date.now()>=nextCalibration){monitor.invalidate();await poll();calibrations++;assert.equal(verify(),0);nextCalibration+=300000;}
   if(Date.now()-lastLog>=60000){lastLog=Date.now();console.log('SOAK',JSON.stringify({elapsedSeconds:Math.floor((Date.now()-runStart)/1000),polls,edits,calibrations,corrections,errors,files:known.size,peak,maxPoll:Math.round(maxPoll),mismatch:verify()}));}
   await pause(3000);
  }
  monitor.invalidate();await poll();assert.equal(verify(),0);console.log('PASS_MONITOR_BASELINE',JSON.stringify({elapsedSeconds:Math.floor((Date.now()-runStart)/1000),polls,edits,calibrations,corrections,errors,files:known.size,peak,maxPoll:Math.round(maxPoll)}));
 }finally{monitor.close();await filesystem.close();await fs.rm(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1});
