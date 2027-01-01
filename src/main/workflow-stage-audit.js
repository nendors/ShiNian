'use strict';
const path=require('node:path'),fs=require('./filesystem'),{optionalStat,sameIdentity,sameRevision,hasExactIdentity}=require('./safe-install'),{checkedParent,recheck,matchesProof,assertDirectoryChain}=require('./verified-copy'),chain=require('./workflow-chain'),{UUID}=require('./recovery-format'),{intersectsProtected}=require('./sync-protection');
const assert=(ok,message)=>{if(!ok)throw Error('生成暂存核验：'+message);};
const generated=new Set(['zip','unzip','shortcut','macAlias','linuxLink']);
async function auditStage(item,stage,roots=[]){
 const file=stage.root,rows=item.workflowSteps||[],records=item.workflowRecoveries||[];
 assert(UUID.test(item.workflowRunId)&&typeof file==='string'&&path.isAbsolute(file),'缺少原事务或暂存路径');
 const matches=rows.filter(r=>r.stagingPath===file&&generated.has(r.type)&&r.status==='completed');
 assert(matches.length===1,'暂存目录与原完成步骤不一致');
 const row=matches[0],record=records.find(r=>r.stepIndex===row.index);
 const run=require('./workflow-journal').getWorkflowJournal().get(item.workflowRunId);chain.assertChain(item,run);
 assert(row.stagingProof&&JSON.stringify(row.stagingProof)===JSON.stringify(stage.proof)&&Array.isArray(row.stagingParentChain)&&row.stagingParentChain.length>0,'暂存原始身份或祖先凭据缺失');
 assert(record&&record.target===row.output&&path.dirname(record.source)===file&&file===path.join(path.dirname(row.target),'.shinian-workflow-'+item.workflowRunId+'-'+row.index)&&JSON.stringify(chain.linkOf(record))===JSON.stringify(row.recovery),'原登记映射变化');
 const guard=()=>assert(!intersectsProtected(file,[...roots,...require('./cloud-files').syncRoots()]),'暂存位置受同步保护');
 guard();await assertDirectoryChain(row.stagingParentChain);
 const root=await optionalStat(fs,file);
 if(!root)return {root:file,state:'missing',stepIndex:row.index,recoveryId:row.recovery.id};
 assert(root.isDirectory()&&!root.isSymbolicLink()&&hasExactIdentity(root)&&matchesProof(root,stage.proof),'暂存目录身份变化');
 const parents=await checkedParent(path.join(file,'_')),names=(await fs.readdir(file)).sort();
 if(!names.length){await recheck(parents);guard();await assertDirectoryChain(row.stagingParentChain);assert(sameIdentity(root,await optionalStat(fs,file))&&!(await fs.readdir(file)).length,'空暂存状态变化');return {root:file,state:'empty',stepIndex:row.index,recoveryId:row.recovery.id};}
 const d=record.copyRecovery;
 assert(d?.sourceRoot&&d.quarantined&&path.dirname(d.sourceRoot)===file&&d.quarantined===path.join(d.sourceRoot,'original')&&JSON.stringify(names)===JSON.stringify([path.basename(d.sourceRoot)]),'暂存存在未知负载，保留全部内容');
 const info=await chain.assertRegistration(record);
 assert(info.locations.sourceRecoveryRoot?.file===d.sourceRoot&&info.locations.quarantined?.file===d.quarantined&&info.locations.quarantined.status==='present','来源隔离负载未核验');
 const [parent,payload]=await Promise.all([fs.lstat(d.sourceRoot),fs.lstat(d.quarantined)]);
 assert(parent.isDirectory()&&!parent.isSymbolicLink()&&matchesProof(parent,d.sourceRootProof)&&hasExactIdentity(payload)&&matchesProof(payload,d.quarantinedProof)&&!payload.isSymbolicLink()&&JSON.stringify((await fs.readdir(d.sourceRoot)).sort())===JSON.stringify(['original']),'隔离目录或负载身份变化');
 assert(await fs.fingerprint(d.quarantined)===record.undoFingerprint&&sameRevision(payload,await optionalStat(fs,d.quarantined)),'真实隔离字节变化');
 await recheck(parents);guard();await assertDirectoryChain(row.stagingParentChain);
 assert(sameIdentity(root,await optionalStat(fs,file))&&sameIdentity(parent,await optionalStat(fs,d.sourceRoot))&&sameRevision(payload,await optionalStat(fs,d.quarantined))&&JSON.stringify((await fs.readdir(file)).sort())===JSON.stringify(names),'核验期间暂存变化');
 return {root:file,state:'retained',stepIndex:row.index,recoveryId:row.recovery.id,payload:d.quarantined,kind:payload.isDirectory()?'directory':'file',shared:payload.isFile()&&payload.nlink>1};
}
module.exports={auditStage};
