'use strict';
// Read-only planner for standalone automatic rename. No archival fallback,
// directory creation, duplicate retirement, or implicit conflict numbering.
const path=require('node:path');
const {fs}=require('./exact-stat');
const {optionalStat,hasExactIdentity,sameRevision,sameIdentity}=require('./safe-install');
const {pathPolicy}=require('./sync-protection');
const {isTemporaryName,hasRecoveryPath}=require('./temporary-files');
const {cleanNumberSuffix}=require('../shared/rename-candidates');
const {validateFileName}=require('./rename-history');
const nameKey=s=>s.normalize('NFC').toLowerCase();
function checkedName(source,rule,tokens={}){
 const name=path.basename(source),ext=path.extname(name),stem=name.slice(0,name.length-ext.length);
 const template=rule.renameTemplate;
 if((typeof template==='string'&&template.length>0)===(rule.cleanNumberSuffix===true))throw Error('原地重命名须且仅须选择命名模板或清理编号');
 let next;
 if(rule.cleanNumberSuffix===true)next=cleanNumberSuffix(name);
 else{
  if(template.length>512)throw Error('原地命名模板过长');
  const values={name:stem,ext,year:tokens.year,month:tokens.month,day:tokens.day};
  next=template.replace(/\{([^{}]+)\}/g,(_,k)=>{if(!Object.hasOwn(values,k)||typeof values[k]!=='string')throw Error('原地命名模板变量不可用：'+k);return values[k];});
  if(/[{}]/.test(next))throw Error('原地命名模板括号不完整');
 }
 if(next!==validateFileName(next)||Buffer.byteLength(next)>255||isTemporaryName(next)||hasRecoveryPath(next))throw Error('目标名称不安全');
 if(path.extname(next)!==ext)throw Error('原地重命名必须保留原文件扩展名');
 return next;
}
function validateRenameRule(rule){
 if(rule?.action!=='rename'||!rule.id||rule.destination||rule.subfolderTemplate||rule.script||rule.tags?.length||rule.workflowVersion!=null||rule.workflow?.length||rule.counterVersion!=null||rule.captureVersion!=null||rule.continueAfterCopy||rule.pruneEmptyDirs||rule.conflictPolicy!=='skip')throw Error('独立原地重命名只允许安全、单一命名动作');
 checkedName(path.resolve('sample.txt'),rule,{year:'2026',month:'01',day:'01'});
 return rule;
}
async function planInPlaceRename(source,rule,{protectedRoots=[],tokens={}}={}){
 if(typeof source!=='string'||!path.isAbsolute(source))throw Error('原地重命名需要绝对路径');
 source=path.resolve(source);
 validateRenameRule(rule);
 if(pathPolicy(source,protectedRoots)||isTemporaryName(path.basename(source))||hasRecoveryPath(source))throw Error('保护目录或临时文件不可原地自动改名');
 const current=await fs.lstat(source);
 if(!current.isFile()||current.isSymbolicLink()||current.nlink!==1||!hasExactIdentity(current)||BigInt(current.birthtimeNsExact)<=0n)throw Error('仅支持身份可靠、无额外硬链接的普通文件');
 const parent=path.dirname(source),root=path.parse(parent).root,chain=[];
 let cursor=root;
 for(const part of ['',...path.relative(root,parent).split(path.sep).filter(Boolean)]){
  if(part)cursor=path.join(cursor,part);
  const st=await fs.lstat(cursor);
  if(!st.isDirectory()||st.isSymbolicLink()||!hasExactIdentity(st))throw Error('原地改名父目录身份不安全');
  chain.push({dir:cursor,stat:st});
 }
 const next=checkedName(source,rule,tokens),target=path.join(parent,next);
 const base={source,target,preferredTarget:target,action:'move',inPlaceRename:true,conflictPolicy:'skip',directory:false,noRetireCopies:true,ruleId:rule.id,rule:rule.name||'原地重命名',script:'',tags:[]};
 if(next===path.basename(source))return {...base,skipped:'文件名已符合规则'};
 if(nameKey(next)===nameKey(path.basename(source)))return {...base,skipped:'仅大小写或Unicode形式变化，须人工重命名'};
 if(pathPolicy(target,protectedRoots))throw Error('目标位于同步保护目录');
 if((await fs.readdir(parent)).some(x=>nameKey(x)===nameKey(next))||await optionalStat(fs,target))return {...base,skipped:'目标同名或等价名称已存在，原件保持不变'};
 for(const {dir,stat} of chain)if(!sameIdentity(stat,await optionalStat(fs,dir)))throw Error('读取期间父目录身份变化');
 if(!sameRevision(current,await optionalStat(fs,source)))throw Error('读取期间原件变化');
 return base;
}
module.exports={checkedName,validateRenameRule,planInPlaceRename};
