// Recursive metadata benchmark using synthetic, empty-affinity files. Never opens user data.
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {performance}=require('node:perf_hooks');
const {inspectDirectory}=require('../src/main/filesystem-worker');
(async()=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-monitor-benchmark-'));
  try{
    const fill=async(dir,level)=>{for(let i=0;i<8;i++)await fs.writeFile(path.join(dir,'file-'+i+'.txt'),'synthetic');if(level<3)for(let i=0;i<4;i++){const sub=path.join(dir,'dir-'+i);await fs.mkdir(sub);await fill(sub,level+1);}};
    await fill(root,0);
    let active=0,peak=0,lstats=0,reads=0;const realLstat=fs.lstat,realReaddir=fs.readdir;
    fs.lstat=async(...args)=>{active++;lstats++;peak=Math.max(peak,active);try{return await realLstat(...args);}finally{active--;}};
    fs.readdir=async(...args)=>{reads++;return realReaddir(...args);};
    const rel=path.join('dir-0','dir-0','dir-0','file-0.txt'),results=[];
    try{for(const [phase,names]of [['full',null],['incremental',[rel]],['incremental',[rel]],['incremental',[rel]]]){peak=lstats=reads=0;const start=performance.now();const result=await inspectDirectory(root,names,{}, {recursive:true,maxDepth:10});results.push({phase,ms:Number((performance.now()-start).toFixed(2)),peakLstat:peak,lstats,readdirCalls:reads,items:result.items.length});}}finally{fs.lstat=realLstat;fs.readdir=realReaddir;}
    console.log(JSON.stringify(results,null,2));
  }finally{await fs.rm(root,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
