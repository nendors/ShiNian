'use strict';
// User-approved .workflow package, exact bounded snapshot copied to a
// private directory before loading Automator. No shell, no remote model,
// no link traversal, no quarantine removal, no raw output in history.
const path=require('node:path'),os=require('node:os'),disk=require('node:fs/promises'),{constants}=require('node:fs'),{createHash}=require('node:crypto'),{execFile}=require('node:child_process'),run=require('node:util').promisify(execFile);
const {lstatExact,handleStatExact}=require('./exact-stat'),{sameRevision,sameIdentity,changedError}=require('./safe-install'),{proofOf}=require('./recovery-format'),{checkedParent,recheck}=require('./verified-copy'),attrs=require('./posix-xattrs');
const MAX_ENTRIES=128,MAX_BYTES=16*1024*1024,MAX_TIME=60000,MAX_OUTPUT=256*1024,quarantine=Buffer.from('com.apple.quarantine').toString('hex');
const fail=message=>Object.assign(Error('Automator工作流：'+message),{code:'AUTOMATOR_ACTION'});
function nativeFailure(error){
 if(error?.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER')return '原生输出超过256KiB';
 if(error?.killed&&error?.signal==='SIGKILL')return '原生执行超过60秒';
 if(error?.code===2)return '原生程序输入校验失败';
 if(error?.code===3)return 'Automator框架报告失败';
 if(error?.code===4){
  const lines=String(error.stderr||'').split(/\r?\n/),matches=lines.filter(line=>/^incomplete\|[01]\|\d{1,6}\|\d{1,6}$/.test(line));
  if(matches.length===1){const [,finished,started,completed]=matches[0].split('|');return '原生工作流未返回完整动作完成回执（结束'+finished+'，开始'+started+'，完成'+completed+'）';}
  return '原生工作流未返回完整动作完成回执';
 }
 return '原生调用失败';
}
function parseNativeResult(output){
 const m=/^ok\|(\d+)\|(\d+)$/.exec(output);
 const outputCount=m?Number(m[1]):NaN,actionCount=m?Number(m[2]):NaN;
 if(!Number.isSafeInteger(outputCount)||outputCount<0||!Number.isSafeInteger(actionCount)||actionCount<1)throw fail('未获得原生动作完成证据，保留私有工作流');
 return {outputCount,actionCount};
}
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const validBinding=v=>Boolean(v&&typeof v.path==='string'&&path.isAbsolute(v.path)&&path.resolve(v.path)===v.path&&path.extname(v.path).toLowerCase()==='.workflow'&&v.path.length<=4096&&!/[\x00-\x1f]/.test(v.path)&&typeof v.sha256==='string'&&/^[a-f0-9]{64}$/.test(v.sha256));
async function snapshotWorkflow(root){
 if(typeof root!=='string'||!path.isAbsolute(root)||path.resolve(root)!==root||path.extname(root).toLowerCase()!=='.workflow'||/[\x00-\x1f]/.test(root)||await disk.realpath(root)!==root)throw fail('只接受明确选择的规范本机.workflow路径');
 const parentProof=await checkedParent(root),base=await lstatExact(root),entries=[];let total=0;
 async function visit(file,relative){
  if(entries.length>=MAX_ENTRIES)throw fail('工作流包超过128项限制');
  const parents=await checkedParent(file),st=await lstatExact(file);if(st.isSymbolicLink()||(!st.isDirectory()&&!st.isFile())||st.devExact!==base.devExact||!st.ino||(st.mode&0o7000))throw fail('工作流包包含链接、挂载点、特殊文件或权限');
  const attributes=await attrs.attributeProof(file,st);if(attributes.some(x=>x.name===quarantine))throw fail('工作流含系统隔离属性，不移除、不执行');
  let data=null;if(st.isFile()){total+=st.size;if(total>MAX_BYTES)throw fail('工作流包超过16MiB限制');const fd=await disk.open(file,constants.O_RDONLY|(process.platform==='win32'?0:constants.O_NOFOLLOW));try{if(!sameRevision(st,await handleStatExact(fd)))throw changedError(file);data=Buffer.alloc(st.size+1);let got=0;while(got<data.length){const {bytesRead}=await fd.read(data,got,data.length-got,got);if(!bytesRead)break;got+=bytesRead;}if(got!==st.size||!sameRevision(st,await handleStatExact(fd)))throw changedError(file);data=data.subarray(0,got);}finally{await fd.close();}}
  entries.push({relative,stat:proofOf(st),kind:st.isDirectory()?'directory':'file',mode:st.mode&0o777,attributes,data,digest:data?sha(data):null});
  if(st.isDirectory())for(const name of (await disk.readdir(file)).sort()){if(!name||name==='.'||name==='..'||path.basename(name)!==name||/[\x00-\x1f]/.test(name))throw fail('包内名称无效');await visit(path.join(file,name),path.join(relative,name));}
  if(!sameRevision(st,await lstatExact(file)))throw changedError(file);await recheck(parents);
 }
 await visit(root,'');await recheck(parentProof);
 if(base.isDirectory()&&!entries.some(e=>e.kind==='file'&&e.relative===path.join('Contents','document.wflow')))throw fail('未找到实际Contents/document.wflow');
 const content=entries.map(({relative,kind,mode,attributes,digest})=>({relative,kind,mode,attributes,digest})),identity=entries.map(({relative,stat})=>[relative,stat]);
 return {entries,proof:{sha256:sha(JSON.stringify(content)),identityHash:sha(JSON.stringify(identity)),entries:entries.length,bytes:total,mode:'automator'}};
}
function samePlan(a,b){return Boolean(a&&b&&a.sha256===b.sha256&&a.identityHash===b.identityHash&&a.entries===b.entries&&a.bytes===b.bytes&&a.mode===b.mode);}
async function preflight(binding){
 if(process.platform!=='darwin')throw fail('仅真实macOS Automator可用');
 if(!validBinding(binding))throw fail('本机工作流绑定无效');
 const data=await snapshotWorkflow(binding.path);if(data.proof.sha256!==binding.sha256)throw fail('工作流内容变化，请重新选择并授权');
 return data;
}
function environment(){const allow=new Set(['home','user','logname','path','tmpdir','temp','tmp','lang','lc_all','tz']);return Object.fromEntries(Object.entries(process.env).filter(([k,v])=>allow.has(k.toLowerCase())&&typeof v==='string'));}
async function stagePackage(binding,snap){
 const temp=await disk.realpath(os.tmpdir()),root=await disk.mkdtemp(path.join(temp,'hazel-automator-')),rootStat=await lstatExact(root),staged=path.join(root,'verified.workflow');
 // Known parent, ordinary files, exclusive writes. Recheck original identities
 // and native attributes, not cp/rsync or a shell expansion.
 try{
  for(const e of snap.entries){
   const from=path.join(binding.path,e.relative),to=path.join(staged,e.relative);
   if(!sameRevision(e.stat,await lstatExact(from)))throw changedError(from);
   if(e.kind==='directory')await disk.mkdir(to,{mode:0o700});
   else{const h=await disk.open(to,'wx',0o600);try{await h.writeFile(e.data);await h.sync();}finally{await h.close();}await disk.chmod(to,e.mode);}
  }
  for(const e of [...snap.entries].reverse()){
   const from=path.join(binding.path,e.relative),to=path.join(staged,e.relative),current=await lstatExact(from),target=await lstatExact(to);if(!sameRevision(current,e.stat))throw changedError(from);
   await attrs.copyAttributes(from,to,current,target);if(e.kind==='directory')await disk.chmod(to,e.mode);
  }
  const verified=await snapshotWorkflow(staged),again=await snapshotWorkflow(binding.path);
  if(verified.proof.sha256!==snap.proof.sha256||!samePlan(again.proof,snap.proof)||!sameIdentity(rootStat,await lstatExact(root)))throw fail('工作流私有副本未核实');
  return {root,rootStat,staged,verified};
 }catch(error){error.retainedTarget=root;throw error;}
}
async function cleanupStage(stage){
 // Only remove exact files proven in our private stage, never recursive rm.
 if(!sameIdentity(stage.rootStat,await lstatExact(stage.root))||JSON.stringify(await disk.readdir(stage.root))!==JSON.stringify(['verified.workflow']))throw fail('私有工作流暂存已变化');
 const current=await snapshotWorkflow(stage.staged);if(!samePlan(current.proof,stage.verified.proof))throw fail('私有工作流内容已变化，保留证据');
 for(const e of current.entries.filter(e=>e.kind==='directory')){
  const file=path.join(stage.staged,e.relative),parents=await checkedParent(file),st=await lstatExact(file);
  if(!sameIdentity(st,e.stat)||st.isSymbolicLink())throw changedError(file);
  await recheck(parents);if((st.mode&0o700)!==0o700)await disk.chmod(file,(st.mode&0o777)|0o700);
 }
 for(const e of [...current.entries].reverse()){
  const file=path.join(stage.staged,e.relative),parents=await checkedParent(file),st=await lstatExact(file);
  if(!sameIdentity(st,e.stat)||st.isSymbolicLink())throw changedError(file);await recheck(parents);
  if(e.kind==='directory')await disk.rmdir(file);else await disk.unlink(file);
 }
 if(!sameIdentity(stage.rootStat,await lstatExact(stage.root)))throw fail('私有工作流目录身份变化');
 await disk.rmdir(stage.root);
}
async function runAutomator(binding,expected,file,verifyInput){
 if(typeof file!=='string'||!path.isAbsolute(file)||/[\x00-\x1f]/.test(file)||typeof verifyInput!=='function')throw fail('输入路径或文件证据无效');
 const snap=await preflight(binding);if(!samePlan(snap.proof,expected))throw fail('预检后工作流变化，未运行');
 const helper=path.join(__dirname,'platform/macos/automator-runner'),helperStat=await lstatExact(helper);if(!helperStat.isFile()||helperStat.isSymbolicLink())throw fail('原生辅助程序不可核验');
 const stage=await stagePackage(binding,snap);let output;
 // Staging and native attribute checks may be slow. The caller's current
 // file evidence must still match before invoking the trusted workflow.
 try{await verifyInput(file);}catch(error){
  try{await cleanupStage(stage);}catch{throw Object.assign(fail('输入复核未通过，未调用原生工作流；私有副本清理未确认'),{retainedTarget:stage.root});}
  throw fail('输入复核未通过，未调用原生工作流');
 }
 try{output=(await run(helper,[stage.staged,file],{timeout:MAX_TIME,maxBuffer:MAX_OUTPUT,killSignal:'SIGKILL',env:environment()})).stdout.trim();}
 catch(error){throw Object.assign(fail(nativeFailure(error)+'，外部效果未确认；保留私有工作流，不自动重试'),{retainedTarget:stage.root});}
 let evidence;try{evidence=parseNativeResult(output);}catch(error){throw Object.assign(error,{retainedTarget:stage.root});}
 try{await cleanupStage(stage);}catch(e){throw Object.assign(fail('原生工作流已返回，但清理私有工作流证据未确认，不自动重试'),{retainedTarget:stage.root});}
 return {sha256:snap.proof.sha256,exitCode:0,...evidence,externalEffects:true};
}
module.exports={validBinding,snapshotWorkflow,samePlan,preflight,runAutomator,nativeFailure,parseNativeResult};
