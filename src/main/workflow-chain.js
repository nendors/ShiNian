'use strict';
const path=require('node:path'),{createHash}=require('node:crypto'),{samePath,pathKey}=require('../shared/path-key'),{UUID,absolute,validFingerprint}=require('./recovery-format');
const fileEffects=new Set(['copy','move','rename','mediaLibrary','zip','unzip','shortcut','macAlias','linuxLink']);
const assert=(ok,message)=>{if(!ok)throw Error('动作链独立登记：'+message);};
function recoveryOf(item,stepIndex){
 if(!item.copyRecovery&&!item.overwriteRecovery)return null;
 const r=structuredClone({stepIndex,source:item.source,target:item.target,undoFingerprint:item.undoFingerprint,...(item.copyRecovery?{copyRecovery:item.copyRecovery}:{}),...(item.overwriteRecovery?{overwriteRecovery:item.overwriteRecovery}:{})});
 linkOf(r);return r;
}
function linkOf(r){
 const kind=r.copyRecovery?'copy':'overwrite',id=r.copyRecovery?.id||r.overwriteRecovery?.id;
 assert(!(r.copyRecovery&&r.overwriteRecovery)&&UUID.test(id)&&Number.isInteger(r.stepIndex)&&r.stepIndex>=0&&absolute(r.source)&&absolute(r.target)&&!samePath(r.source,r.target)&&validFingerprint(r.undoFingerprint),'独立恢复编号、路径或摘要无效');
 const recoveryProofDigest=createHash('sha256').update(JSON.stringify(r.copyRecovery||r.overwriteRecovery)).digest('hex');
 return {id,kind,source:r.source,target:r.target,fingerprint:r.undoFingerprint,recoveryProofDigest};
}
async function assertRegistration(r){
 const id=r.copyRecovery?.id||r.overwriteRecovery?.id;
 assert(UUID.test(id),'缺少持久恢复编号');
 const info=await require('./recovery-registry').inspectRecoveryTransaction(id);
 const data=r.copyRecovery||r.overwriteRecovery,locations=info?.locations;
 assert(info?.eventsValid&&info.journal?.status==='mapping-matches'&&locations?.source?.file===r.source&&locations?.target?.file===r.target&&info.expectedStagedFingerprint===r.undoFingerprint,'历史与原登记路径、摘要或清单不一致；禁止借用后续目标');
 for(const [key,role] of [['root','recoveryRoot'],['sourceRoot','sourceRecoveryRoot'],['staged','staged'],['quarantined','quarantined'],['custody','custody'],['previous','previous']])
  if(data[key])assert(locations[role]?.file===data[key],'私有登记映射与历史凭据不一致');
 return info;
}
function assertChain(item,run){
 const rows=item.workflowSteps,records=item.workflowRecoveries||[];
 assert(item.workflowChainVersion===1&&absolute(item.source)&&UUID.test(item.workflowRunId)&&Array.isArray(rows)&&Array.isArray(records)&&run?.id===item.workflowRunId&&run.source_key===pathKey(item.source)&&run.rule_id===(item.ruleId||null)&&run.rule_version===item.workflowPlan?.ruleVersion&&JSON.stringify(run.plan.steps)===JSON.stringify(item.workflowPlan.steps)&&JSON.stringify(run.evidence)===JSON.stringify(rows),'原动作链历史与持久证据不一致');
 assert(rows.length===item.workflowPlan.steps.length+1&&rows[0]?.type===item.action&&rows[0]?.input===item.source,'原始来源或步骤数量变化');
 const map=new Map(),ids=new Set();for(const r of records){const l=linkOf(r);assert(!map.has(r.stepIndex)&&!ids.has(l.id),'重复恢复编号或步骤');map.set(r.stepIndex,r);ids.add(l.id);}
 let active=item.source,failed=false,count=0;
 for(const [i,row]of rows.entries()){
  assert(row.index===i&&row.type===(i?item.workflowPlan.steps[i-1].type:item.action),'步骤顺序变化');
  if(row.status==='not-run'){assert(failed&&!map.has(i)&&!row.recovery,'未运行步骤不能有恢复证据');continue;}
  assert(!failed&&row.input===active,'步骤输入不等于上一个已核验输出');
  const r=map.get(i);
  if(r){const l=linkOf(r),generated=typeof row.stagingPath==='string'&&path.dirname(r.source)===row.stagingPath;assert(JSON.stringify(l)===JSON.stringify(row.recovery)&&(generated||r.source===row.input),'独立登记不属于该步骤');count++;}
  else assert(!row.recovery,'步骤恢复登记缺失');
  if(row.status==='completed'){
   assert(!fileEffects.has(row.type)||!!r,'已完成文件步骤缺少独立登记');
   assert(absolute(row.output)&&(!r||r.target===row.output&&r.undoFingerprint===row.fingerprint),'步骤公开输出与独立登记不一致');
   active=row.output;
  }else if(row.status==='pending-finalize'){assert(i===rows.length-1&&!r,'待最终化步骤无效');}
  else if(row.status==='failed'){failed=true;}
  else assert(false,'未知或未结束步骤状态');
 }
 assert(count===records.length&&item.workflowLastVerifiedTarget===active,'确认前缀或最后公开目标不一致');
 if(item.workflowStatus==='steps-completed'||item.workflowStatus==='completed')assert(!failed&&item.target===active,'聚合目标不能替代原步骤登记');
 return {lastVerifiedTarget:active,failed,records};
}
module.exports={recoveryOf,linkOf,assertChain,assertRegistration};
