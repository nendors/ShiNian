'use strict';
// Read-only release evidence check; supplies no fault results by itself.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'..'),cases=require('./a03-fault-cases.json');
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function validateManifest(rows=cases,read=p=>fs.readFileSync(path.join(root,p),'utf8')){
 const unique=new Set();
 if(!Array.isArray(rows)||rows.length<50||rows.length>250)throw Error('A03 requires at least 50 independently named cases');
 for(const {file,name} of rows){
  if(!/^tests\/unit\/[a-z0-9-]+\.test\.js$/.test(file)||typeof name!=='string'||!name||/[\r\n]/.test(name)||unique.has(name))throw Error('Invalid or duplicate A03 case');
  unique.add(name);
  if(read(file).split('\n').filter(line=>line.startsWith("test('"+name+"',")).length!==1)throw Error('A03 case absent or ambiguous: '+name);
 }
 return rows;
}
function inspectLog(raw,rows=cases){
 // GitHub logs may prefix ISO timestamps; Node spec reporter may color output.
 const lines=String(raw).replace(/\x1b\[[0-9;]*m/g,'').split(/\r?\n/).map(l=>l.replace(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z\s+/,'').trim());
 const summary=lines.filter(l=>/^ℹ (fail|cancelled) \d+$/.test(l));
 const badSummary=summary.some(l=>!l.endsWith(' 0'))||!summary.some(l=>l.startsWith('ℹ fail '))||!summary.some(l=>l.startsWith('ℹ cancelled '));
 const results=rows.map(({file,name})=>{
  const matches=lines.filter(l=>['✔ ','✖ ','﹣ '].some(prefix=>l.startsWith(prefix+name+' ('))&&/\([\d.]+ms\)(?:\s+#.*)?$/.test(l));
  const status=matches.length===1&&matches[0].startsWith('✔ ')&&!/#\s*(SKIP|TODO)\b/i.test(matches[0])?'passed':matches.length===0?'missing':matches.length>1?'ambiguous':'not-passed';
  return {file,name,status};
 });
 return {selected:results.length,passed:results.filter(x=>x.status==='passed').length,unverified:results.filter(x=>x.status!=='passed'),summaryValid:!badSummary,ok:!badSummary&&results.every(x=>x.status==='passed')};
}
function main(args){
 if(args.length!==2||!/^([0-9a-f]{40})$/.test(args[0]))throw Error('Usage: node scripts/audit-a03-evidence.cjs <exact-tested-commit> <spec-log-file>');
 const rows=validateManifest(),raw=fs.readFileSync(args[1]);
 const result=inspectLog(raw.toString('utf8'),rows);
 const report={claimedTestedCommit:args[0],manifestSHA256:sha(fs.readFileSync(path.join(__dirname,'a03-fault-cases.json'))),logSHA256:sha(raw),...result,limitation:'Commit must be independently matched to actual runner/head; validates named test log only, not real power-loss, remote clients, or all release gates.'};
 console.log(JSON.stringify(report,null,2));if(!result.ok)process.exitCode=1;
}
if(require.main===module)try{main(process.argv.slice(2));}catch(e){console.error(e.message);process.exitCode=1;}
module.exports={validateManifest,inspectLog};
