'use strict';
// Read-only planner for standalone automatic rename. No archival fallback,
// directory creation, duplicate retirement, or implicit conflict numbering.
const path=require('node:path');
const {fs}=require('./exact-stat');
const {optionalStat,hasExactIdentity,sameRevision,sameIdentity,sameContentRevision}=require('./safe-install');
const {pathPolicy}=require('./sync-protection');
const {isTemporaryName,hasRecoveryPath}=require('./temporary-files');
const {cleanNumberSuffix}=require('../shared/rename-candidates');
const {validateFileName}=require('./rename-history'),{proofOf}=require('./recovery-format');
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
function renameBinding(source,target,current,chain){return {version:1,source,target,sourceProof:{...proofOf(current),birthtimeNsExact:current.birthtimeNsExact},parents:chain.map(({dir,stat,st})=>{const original=stat||st;return {dir,st:{...proofOf(original),birthtimeNsExact:original.birthtimeNsExact}};})};}
async function assertRenameBinding(item,after=false){
 const b=item.renameBinding||item.copyRecovery?.renameBinding,{source,target}=item;
 const parent=path.dirname(source),root=path.parse(parent).root,expected=[root];let cursor=root;
 for(const part of path.relative(root,parent).split(path.sep).filter(Boolean)){cursor=path.join(cursor,part);expected.push(cursor);}
 if(b?.version!==1||b.source!==source||b.target!==target||!path.isAbsolute(source)||path.resolve(source)!==source||path.resolve(target)!==target||path.dirname(target)!==parent||nameKey(path.basename(source))===nameKey(path.basename(target))||path.extname(source)!==path.extname(target)||validateFileName(path.basename(target))!==path.basename(target)||[source,target].some(p=>isTemporaryName(path.basename(p))||hasRecoveryPath(p))||!Array.isArray(b.parents)||b.parents.length!==expected.length||b.parents.some((v,i)=>v.dir!==expected[i])||!hasExactIdentity(b.sourceProof)||b.sourceProof.kind!=='file'||!b.sourceProof.birthtimeNsExact)throw Error('原地改名绑定无效，保留原件');
 await require('./verified-copy').assertDirectoryChain(b.parents);
 const current=await optionalStat(fs,after?target:source);
 if(!current?.isFile()||current.isSymbolicLink()||current.nlink!==1||current.birthtimeNsExact!==b.sourceProof.birthtimeNsExact||!(after?sameContentRevision(b.sourceProof,current):sameRevision(b.sourceProof,current)))throw Error('原地改名来源身份或修订变化，保留原件');
 const equivalents=(await fs.readdir(parent)).filter(x=>nameKey(x)===nameKey(path.basename(target)));
 if(after?equivalents.length!==1||equivalents[0]!==path.basename(target):equivalents.length!==0)throw Error('原地改名目标同名或等价名称变化，保留全部文件');
 await require('./verified-copy').assertDirectoryChain(b.parents);
 return current;
}
async function reverseRenameBinding(item,reverseTarget=item.source){
 const current=await assertRenameBinding(item,true),b=item.renameBinding||item.copyRecovery.renameBinding;
 const reversed={source:item.target,target:reverseTarget,renameBinding:{version:1,source:item.target,target:reverseTarget,sourceProof:{...proofOf(current),birthtimeNsExact:current.birthtimeNsExact},parents:b.parents}};
 await assertRenameBinding(reversed);return reversed.renameBinding;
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
 return ['linux','darwin','win32'].includes(process.platform)?{...base,renameBinding:renameBinding(source,target,current,chain)}:base;
}
module.exports={checkedName,validateRenameRule,planInPlaceRename,renameBinding,assertRenameBinding,reverseRenameBinding};
