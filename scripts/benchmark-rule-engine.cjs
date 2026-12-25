const {performance}=require('node:perf_hooks');
const {evaluateRuleConditions}=require('../src/main/rule-sources');
const {RuleRegexService}=require('../src/main/rule-regex-service');
(async()=>{
 const svc=new RuleRegexService();
 const n=2000,rule={enabled:true,extension:'pdf',nameRegex:'^IMG_\\d{8}\\.pdf$',matchMode:'all'},stat={type:'file',size:50,mtimeMs:Date.now()};
 const names=Array.from({length:n},(_,i)=>'IMG_20261225.'+(i%200===0?'pdf':'txt'));
 try{
  // Synthetic reference for 1.4's unconditional regex-before-extension evaluation.
  let t=performance.now(),oldCalls=0,oldHits=0;
  for(const name of names){oldCalls++;const regex=new RegExp(rule.nameRegex,'i').test(name);const ext=name.endsWith('.pdf');if(regex&&ext)oldHits++;}
  const oldMs=performance.now()-t;
  await svc.test('warm','warm');
  t=performance.now();let newCalls=0,newHits=0;
  for(const name of names){const result=await evaluateRuleConditions(rule,name,stat,{matchRegex:async(...args)=>{newCalls++;return svc.test(...args);}});if(result.matched)newHits++;}
  const newMs=performance.now()-t;
  console.log(JSON.stringify({n,oldCalls,newCalls,oldHits,newHits,oldMs:+oldMs.toFixed(2),newMs:+newMs.toFixed(2),callReductionPct:100*(1-newCalls/oldCalls)}));
 }finally{await svc.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
