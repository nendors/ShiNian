'use strict';
const root=require('node:path').resolve(__dirname,'../..'),fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict'),{prepare,verify,expected}=require(root+'/scripts/sync-fixture.cjs');
const {processPathsNow}=require(root+'/src/main/pipeline'),{DateNormalizer}=require(root+'/src/main/dates-service'),{DuplicateIndex}=require(root+'/src/main/duplicate-index-service'),{configureRecoveryRegistry}=require(root+'/src/main/recovery-registry'),{pathPolicy}=require(root+'/src/main/sync-protection');
const parent=process.argv[2],op=process.argv[3];
async function run(){
 if(op==='prepare'){let p=await prepare(parent,{confirmed:true});await fs.writeFile(path.join(parent,'fixture.json'),JSON.stringify(p),{flag:'wx'});console.log(JSON.stringify(p));return}
 const p=JSON.parse(await fs.readFile(path.join(parent,'fixture.json'),'utf8')),target=path.join(parent,'peerA',p.suggestedTargetFolder),sub=path.join(target,p.suggestedArchiveSubfolder),peerB=path.join(parent,'peerB',p.suggestedTargetFolder,p.suggestedArchiveSubfolder);
 if(op==='verify'){for(const folder of [p.source,sub,peerB]){const r=await verify(folder,p.manifest,{confirmed:true});assert.equal(r.verified,true,JSON.stringify(r))}console.log('PASS actual source, peerA and peerB three-file independent SHA256');return}
 const files=expected(p.id).files.map(x=>path.join(p.source,x.name)),dates=new DateNormalizer(),index=new DuplicateIndex(path.join(parent,'index.sqlite'));configureRecoveryRegistry(path.join(parent,'recovery'));
 const rule={id:'isolated-sync-fixture',name:'synthetic independent sync verification',enabled:true,kind:'file',sources:[p.source],destination:target,action:'copy',grouping:'custom',subfolderTemplate:'shinian-fixture',conflictPolicy:'skip',keywords:[]};
 const config={destination:target,syncProtectedRoots:[target],rules:[rule],history:[],watches:[],keywords:[],datePolicy:{enabled:false}};
 const execute=(list,preview)=>processPathsNow({paths:list,preview,rules:true,configStore:{config,save:async()=>{}},dateNormalizer:dates,duplicateIndex:index,reportProgress:()=>{},currentTask:{id:'fixture-sync-client',label:'synthetic test'},broadcast:()=>{},trash:async()=>assert.fail('no recycling'),cloudCheck:async()=>new Set()});
 try{
  if(op==='archive'){
   const planned=await execute(files,true);assert.equal(planned.length,3);assert.ok(planned.every(x=>x.action==='copy'&&x.syncProtection?.remoteStatus==='unverified'&&path.dirname(x.target)===sub),JSON.stringify(planned));await assert.rejects(fs.access(sub));
   const results=await execute(files,false);assert.ok(results.every(x=>!x.error&&!x.skipped&&x.syncProtection?.sourceRetained&&x.syncProtection.remoteStatus==='unverified'),JSON.stringify(results));
   const repeat=await execute(files,false);assert.ok(repeat.every(x=>x.skipped),JSON.stringify(repeat));
   for(const folder of [p.source,sub])assert.equal((await verify(folder,p.manifest,{confirmed:true})).verified,true);
   console.log('PASS actual protected copy, originals retained, remote unverified, repeat skipped');
  }else if(op==='conflict'){
   const name=process.argv[4],file=path.join(target,name),before=await fs.readFile(file);
   assert.equal(pathPolicy(file,[target]).kind,'conflict');
   const outside=path.join(parent,'outside');await fs.mkdir(outside,{recursive:true});rule.sources=[target];rule.destination=outside;config.destination=outside;rule.action='move';
   const result=await execute([file],false);assert.ok(result.every(x=>x.skipped||x.error),JSON.stringify(result));assert.deepEqual(await fs.readFile(file),before);assert.deepEqual(await fs.readdir(outside),[]);console.log('PASS actual sync conflict retained and blocked from auto organization');
  }else throw Error('op');
 }finally{await dates.close();await index.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1});
