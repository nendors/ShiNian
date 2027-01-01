'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {processPathsNow}=require('../../src/main/pipeline'),{DateNormalizer}=require('../../src/main/dates-service'),{DuplicateIndex}=require('../../src/main/duplicate-index-service'),{configureRecoveryRegistry}=require('../../src/main/recovery-registry'),{configureWorkflowJournal,closeWorkflowJournal}=require('../../src/main/workflow-journal'),{auditStage}=require('../../src/main/workflow-stage-audit');
const linux={skip:process.platform!=='linux'},data='generated stage source bytes';
async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-workflow-stage-audit-')),source=path.join(root,'source.txt'),destination=path.join(root,'archive'),backup=path.join(root,'backup'),unpacked=path.join(root,'unpacked');
 await fs.writeFile(source,data);for(const d of [destination,backup,unpacked])await fs.mkdir(d);
 const dates=new DateNormalizer(),index=new DuplicateIndex(path.join(root,'index.sqlite'));configureRecoveryRegistry(path.join(root,'registry'));configureWorkflowJournal(path.join(root,'workflow.sqlite'));
 t.after(async()=>{closeWorkflowJournal();await dates.close();await index.close();await fs.rm(root,{recursive:true,force:true});});
 const config={rules:[{id:'zip',name:'zip',enabled:true,kind:'file',sources:[root],destination,grouping:'year',action:'copy',conflictPolicy:'rename',workflowVersion:1,workflow:[{id:'zip',type:'zip',directory:backup,conflictPolicy:'skip'},{id:'unzip',type:'unzip',directory:unpacked,conflictPolicy:'skip'}]}],watches:[root],history:[],destination,datePolicy:{enabled:false}};
 let saves=0;
 const run=()=>processPathsNow({paths:[source],rules:true,configStore:{config,save:async()=>{const h=await fs.open(path.join(root,'history-'+(++saves)+'.json'),'wx');try{await h.writeFile(JSON.stringify(config));await h.sync();}finally{await h.close();}}},dateNormalizer:dates,duplicateIndex:index,reportProgress:()=>{},currentTask:{id:'zip',label:'动作链'},broadcast:()=>{},trash:async()=>assert.fail('unexpected recycle'),cloudCheck:async()=>new Set()});
 return {root,source,run};
}
test('actual ZIP generated stages are either truly absent or classified as registered nested custody, never mistaken for empty',linux,async t=>{
 const f=await fixture(t),[item]=await f.run();assert.equal(item.workflowStatus,'completed',item.error);assert.equal(item.workflowStageRetention.length,2);
 console.log('stage-retention evidence',JSON.stringify(item.workflowStageRetention.map(x=>({state:x.state,kind:x.kind,shared:x.shared,reason:x.reason}))));
 assert.equal(await fs.readFile(f.source,'utf8'),data);assert.equal(await fs.readFile(path.join(item.target,'source.txt'),'utf8'),data);
 for(const [i,stage]of item.workflowStages.entries()){
  const evidence=item.workflowStageRetention[i];
  assert.ok(['missing','empty','retained'].includes(evidence.state),evidence.reason);if(evidence.state==='retained')assert.deepEqual(await auditStage(item,stage),evidence);
 }
 assert.ok(item.workflowStageRetention.some(x=>x.state==='retained'));
});
test('generated stage audit rejects unregistered data, forged root mapping and replaced custody without removing anything',linux,async t=>{
 const f=await fixture(t),[item]=await f.run(),stage=item.workflowStages.find(x=>item.workflowStageRetention.some(y=>y.root===x.root&&y.state==='retained'));assert.ok(stage);
 const evidence=await auditStage(item,stage),competitor=path.join(stage.root,'external-name');await fs.writeFile(competitor,'external');
 await assert.rejects(auditStage(item,stage),/未知负载/);assert.equal(await fs.readFile(competitor,'utf8'),'external');
 const modified=structuredClone(stage);modified.root=path.join(f.root,'other');await fs.mkdir(modified.root);await assert.rejects(auditStage(item,modified),/原完成步骤/);
 await fs.unlink(competitor);const previous=evidence.payload+'-preserved';await fs.rename(evidence.payload,previous);
 if(evidence.kind==='directory')await fs.mkdir(evidence.payload);else await fs.writeFile(evidence.payload,'replacement');
 await assert.rejects(auditStage(item,stage));assert.ok(await fs.stat(previous));assert.ok(await fs.stat(evidence.payload));assert.equal(await fs.readFile(f.source,'utf8'),data);
});
test('generated stage identity is bound to durable journal and protected ancestor, no false empty adoption',linux,async t=>{
 const f=await fixture(t),[item]=await f.run(),stage=item.workflowStages[0],row=item.workflowSteps.find(r=>r.stagingPath===stage.root);
 assert.deepEqual(row.stagingProof,stage.proof);assert.ok(row.stagingParentChain.length>1);
 const forged=structuredClone(stage);forged.proof.inoExact='1';await assert.rejects(auditStage(item,forged),/原始身份/);
 const changed=structuredClone(item);changed.workflowSteps.find(r=>r.index===row.index).stagingProof.inoExact='1';await assert.rejects(auditStage(changed,stage),/独立登记/);
 await assert.rejects(auditStage(item,stage,[path.dirname(stage.root)]),/同步保护/);
 const parent=path.dirname(stage.root),saved=parent+'-external';await fs.rename(parent,saved);await fs.mkdir(parent);await fs.rename(path.join(saved,path.basename(stage.root)),stage.root);
 await assert.rejects(auditStage(item,stage),/目录身份已变化/);
 assert.ok(await fs.stat(stage.root));assert.ok(await fs.stat(saved));assert.equal(await fs.readFile(f.source,'utf8'),data);
});
