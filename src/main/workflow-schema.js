'use strict';
const path=require('node:path'),{createHash}=require('node:crypto');
const {samePath}=require('../shared/path-key');
const MAX_STEPS=12;
function fail(reason){throw Object.assign(Error(reason),{code:'WORKFLOW_SCHEMA_INVALID'});}
function enabled(rule){return rule?.workflowVersion!==undefined&&rule?.workflowVersion!==null||rule?.workflow!==undefined&&rule?.workflow!==null;}
function checkedPath(value,label){
 if(typeof value!=='string'||!value||value.length>4096||/[\x00-\x1f]/.test(value)||!path.isAbsolute(value)||path.resolve(value)!==value)fail(label+'必须是明确选择的绝对路径');
 return value;
}
function checkedName(value){
 if(typeof value!=='string'||!value||value.length>240||/[<>:"/\\|?*\x00-\x1f]/.test(value)||/^\.+$/.test(value)||/[. ]$/.test(value)||/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(value))fail('重命名必须为合法的完整文件名');
 return value;
}
function validateWorkflow(rule){
 if(!enabled(rule))return null;
 if(rule.workflowVersion!==1||!Array.isArray(rule.workflow)||rule.workflow.length<1||rule.workflow.length>MAX_STEPS)fail('动作链版本无效或需包含1–12个后续动作');
 if(!['move','copy'].includes(rule.action||'move'))fail('首版动作链仅支持移动或复制为主动作');
 if(rule.script||rule.tags?.length)fail('启用动作链后，请把旧脚本和标签放入动作链，避免重复执行');
 const seen=new Set();
 return rule.workflow.map((step,index)=>{
  if(!step||typeof step!=='object'||Array.isArray(step)||typeof step.id!=='string'||!/^[a-zA-Z0-9_-]{1,64}$/.test(step.id)||seen.has(step.id))fail('第'+(index+1)+'个动作编号无效或重复');
  seen.add(step.id);const base={id:step.id,type:step.type};
  if(step.type==='mediaLibrary'){if(rule.action!=='copy'||rule.workflow.length!==1||rule.conflictPolicy==='overwrite'||!['photo','music','video'].includes(step.libraryType)||!['rename','skip'].includes(step.conflictPolicy)||step.confirmLibrary!==true)fail('本地媒体库导入须主动作复制、唯一后续动作、明确授权且禁止覆盖');return {...base,libraryType:step.libraryType,directory:checkedPath(step.directory,'本地媒体库目录'),conflictPolicy:step.conflictPolicy,confirmLibrary:true};}
  if(['copy','move','zip','unzip','shortcut','macAlias','linuxLink'].includes(step.type)){
   if(['shortcut','macAlias','linuxLink'].includes(step.type)&&index!==rule.workflow.length-1)fail('快捷方式必须为最后一个动作，避免后续移动令其失效');
   if(!['rename','skip'].includes(step.conflictPolicy))fail('后续文件输出的同名策略仅支持重命名或跳过');
   return {...base,directory:checkedPath(step.directory,'动作目标'),conflictPolicy:step.conflictPolicy};
  }
  if(step.type==='rename')return {...base,name:checkedName(step.name)};
  if(step.type==='automator'){if(step.confirmExternal!==true||!require('./automator-action').validBinding(step.automator))fail('Automator须选择已核验本机工作流并明确授权');return {...base,automator:{path:step.automator.path,sha256:step.automator.sha256},confirmExternal:true};}
  if(step.type==='macShortcut'){if(step.confirmExternal!==true||step.confirmMutable!==true||!require('./mac-shortcuts-action').validBinding(step.shortcut))fail('系统快捷指令须选择本机真实身份并明确授权可变内容');return {...base,shortcut:{id:step.shortcut.id,name:step.shortcut.name},confirmExternal:true,confirmMutable:true};}
  if(step.type==='appleScript'){if(step.confirmExternal!==true||!require('./apple-script-action').validBinding(step.appleScript))fail('AppleScript须选择已核验的本机文本并明确授权');return {...base,appleScript:{path:step.appleScript.path,sha256:step.appleScript.sha256},confirmExternal:true};}
  if(step.type==='javascript'){const script=checkedPath(step.script,'JavaScript脚本');if(!['.js','.cjs','.mjs'].includes(path.extname(script).toLowerCase())||step.confirmExternal!==true)fail('JavaScript须明确选择脚本及授权本机执行');return {...base,script,confirmExternal:true};}
  if(step.type==='script'){
   const script=checkedPath(step.script,'脚本');
   if(!['.js','.cjs','.ps1','.sh'].includes(path.extname(script).toLowerCase()))fail('脚本类型不受支持');
   return {...base,script};
  }
  if(step.type==='tags'){
   if(!Array.isArray(step.tags)||step.tags.length<1||step.tags.length>20||step.tags.some(t=>typeof t!=='string'||!t.trim()||t.length>80||/[\x00-\x1f]/.test(t)))fail('标签动作需要1–20个有效标签');
   return {...base,tags:[...new Set(step.tags.map(t=>t.trim()))]};
  }
  if(step.type==='finderMetadata'){if(index!==rule.workflow.length-1)fail('原生Finder编辑必须为最后一步');return {...base,...require('./mac-finder-metadata-edit').validateTemplateAction(step)};}
  if(step.type==='hiddenExtension'){if(index!==rule.workflow.length-1||step.confirmNative!==true||typeof step.hidden!=='boolean')fail('Finder扩展名显示必须为最后一步且明确确认');return {...base,hidden:step.hidden,confirmNative:true};}
  if(step.type==='nativeReadonly'){if(index!==rule.workflow.length-1||step.confirmNative!==true||typeof step.readonly!=='boolean'||step.attribute!==undefined&&!['writeBits','macImmutable'].includes(step.attribute))fail('文件只读或macOS锁定属性必须为最后一步且明确确认');return {...base,readonly:step.readonly,confirmNative:true,...(step.attribute?{attribute:step.attribute}:{})};}
  if(step.type==='localMetadata')return {...base,...require('./local-metadata').validateMetadataAction(step)};
  if(step.type==='openWith'){if(index!==rule.workflow.length-1||step.confirmExternal!==true||!require('./open-application').validApplication(step.application))fail('指定应用打开必须为末步、实际本机应用验证及明确授权');return {...base,application:{path:step.application.path,platform:step.application.platform,sha256:step.application.sha256,...(step.application.platform==='darwin'?{infoSha256:step.application.infoSha256}:{})},confirmExternal:true};}
  if(['openDefault','reveal'].includes(step.type)){if(step.confirmExternal!==true)fail('打开或定位动作须明确启用本机桌面调用');return {...base,confirmExternal:true};}
  if(['webdav','sftp','ftps'].includes(step.type)){if(step.confirmExternal!==true||typeof step.profileId!=='string'||!/^[0-9a-f-]{36}$/i.test(step.profileId))fail('远端上传必须明确选择已授权的本机远端目标');return {...base,profileId:step.profileId,confirmExternal:true};}
  if(step.type==='wait'){if(!Number.isInteger(step.seconds)||step.seconds<1||step.seconds>300)fail('等待时间必须为1至300秒');return {...base,seconds:step.seconds};}
  if(step.type==='notify'){
   if(typeof step.message!=='string'||!step.message.trim()||step.message.length>240||/[\x00-\x1f]/.test(step.message))fail('通知文字需为1–240字');
   return {...base,message:step.message.trim()};
  }
  fail('未知或尚未支持的动作：'+String(step.type));
 });
}
function stable(value){if(Array.isArray(value))return value.map(stable);if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(k=>[k,stable(value[k])]));return value;}
function ruleHash(rule){return createHash('sha256').update(JSON.stringify(stable(rule))).digest('hex');}
function resolveStep(step,input,isDirectory){
 if(['copy','move','mediaLibrary'].includes(step.type))return path.join(step.directory,path.basename(input));
 if(['shortcut','macAlias','linuxLink'].includes(step.type))return path.join(step.directory,checkedName(path.basename(input)+({shortcut:'.lnk',macAlias:'.alias',linuxLink:'.desktop'})[step.type]));
 if(step.type==='zip')return path.join(step.directory,checkedName(path.basename(input)+'.zip'));
 if(step.type==='unzip'){if(isDirectory||path.extname(input).toLowerCase()!=='.zip')fail('解压动作输入必须为ZIP文件');return path.join(step.directory,checkedName(path.basename(input,path.extname(input))+'-解压'));}
 if(step.type==='rename'){
  const parsed=isDirectory?{name:path.basename(input),ext:''}:path.parse(input);
  const name=checkedName(step.name.replace(/\{(name|ext)\}/g,(_,key)=>parsed[key]));
  if(/\{[^}]*\}/.test(name))fail('重命名包含未知模板变量');
  if(!isDirectory&&path.extname(name).toLowerCase()!==path.extname(input).toLowerCase())fail('重命名动作必须保留文件原扩展名');
  return path.join(path.dirname(input),name);
 }
 return input;
}
function buildWorkflow(rule,primaryTarget,isDirectory,metadataContext){
 const configured=validateWorkflow(rule);if(!configured)return null;const steps=configured.map(step=>step.type==='localMetadata'?{id:step.id,type:step.type,...require('./local-metadata').expandMetadataAction(step,metadataContext)}:step.type==='finderMetadata'?{id:step.id,type:step.type,...require('./mac-finder-metadata-edit').expandTemplateAction(step,metadataContext)}:step);
 let current=primaryTarget,currentDir=isDirectory;const preview=[];
 for(const step of steps){
  const target=resolveStep(step,current,currentDir);
  if(['copy','move','rename','zip','unzip','shortcut','macAlias','linuxLink','mediaLibrary'].includes(step.type)&&samePath(current,target))fail('动作链的目标与输入相同：'+current);
  preview.push({id:step.id,type:step.type,input:current,target});current=target;if(step.type==='zip')currentDir=false;else if(step.type==='unzip')currentDir=true;
 }
 return {version:1,ruleVersion:ruleHash(rule),steps,preview};
}
module.exports={enabled,validateWorkflow,buildWorkflow,resolveStep,ruleHash,MAX_STEPS};
