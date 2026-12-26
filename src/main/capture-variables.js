'use strict';
// Explicit named captures from the filename only; no regular expression
// evaluation on the main thread and no arbitrary JS in format expressions.
const path=require('node:path'),{defaultService}=require('./rule-regex-service');
const TYPES=['text','integer','date'];
const fail=message=>Object.assign(Error('规则命名捕获：'+message),{code:'RULE_CAPTURE_INVALID'});
const tokenPattern=/\{capture\.([A-Za-z][A-Za-z0-9_]{0,31})(?::([A-Za-z0-9-]+))?\}/g;
const formats={text:['raw','upper','lower'],integer:['raw','pad2','pad3','pad4','pad6'],date:['raw','yyyy','yyyy-MM','yyyy-MM-dd','yyyyMMdd']};
function captureConfig(rule,validateRegex){
 const pathTemplates=[rule?.subfolderTemplate||'',rule?.renameTemplate||''],metadataTemplates=(rule?.workflowVersion===1&&Array.isArray(rule.workflow)?rule.workflow:[]).filter(s=>['localMetadata','finderMetadata'].includes(s?.type)&&s.template===true).flatMap(s=>['addTags','removeTags'].includes(s.mode)&&Array.isArray(s.tags)?s.tags:['addTag','removeTag','setTagColor'].includes(s.mode)&&typeof s.tag==='string'?[s.tag]:['setComment','appendComment'].includes(s.mode)&&typeof s.comment==='string'?[s.comment]:[]),templates=[...pathTemplates,...metadataTemplates],used=templates.some(t=>String(t).includes('{capture.'));
 if(rule?.captureVersion==null){if(rule?.action==='trash')return null;if(used)throw fail('使用捕获变量需要显式启用命名捕获');return null;}
 if(rule.captureVersion!==1||rule.action==='trash'||typeof rule.capturePattern!=='string'||!rule.capturePattern||rule.capturePattern.length>256||!Array.isArray(rule.captureDefinitions)||!rule.captureDefinitions.length||rule.captureDefinitions.length>16)throw fail('配置无效；需要1–16个命名捕获、表达式及合法类型');
 if(validateRegex)validateRegex(rule.capturePattern);
 else try{new RegExp(rule.capturePattern,'i');}catch{throw fail('正则语法无效');}
 const names=new Set([...rule.capturePattern.matchAll(/\(\?<([A-Za-z][A-Za-z0-9_]{0,31})>/g)].map(m=>m[1])),defs=new Map();
 for(const d of rule.captureDefinitions){if(!d||!names.has(d.name)||defs.has(d.name)||!TYPES.includes(d.type))throw fail('命名捕获定义必须唯一、与表达式组名一致且类型有效');defs.set(d.name,d.type);}
 const folderTemplate=String(pathTemplates[0]).replaceAll(String.fromCharCode(92),'/'),fileTemplate=String(pathTemplates[1]);
 if(folderTemplate.startsWith('/')||/^[A-Za-z]:/.test(folderTemplate)||folderTemplate.split('/').some(p=>p==='.'||p==='..')||fileTemplate.includes('/')||fileTemplate.includes(String.fromCharCode(92)))throw fail('捕获路径模板必须为安全相对目录；文件名模板不能含路径分隔符');
 for(const template of templates){
  if(typeof template!=='string'||template.length>1024)throw fail('模板长度超限');
  const tokens=[...template.matchAll(tokenPattern)];for(const [,name,fmt='raw']of tokens)if(!defs.has(name)||!formats[defs.get(name)].includes(fmt))throw fail('未知变量或格式：'+name+':'+fmt);
  let remainder=template.replace(tokenPattern,'').replace(/\{(?:year|month|day|name|ext|keyword|rule)\}/g,'');if(rule.counterVersion===1)remainder=remainder.replace(/\{counter\}/g,'');if(/[{}]/.test(remainder))throw fail('捕获模板语法错误或未知变量');
 }
 return{pattern:rule.capturePattern,defs};
}
function safePart(value){if(typeof value!=='string'||!value||value.length>180||value!==value.trim()||/[<>:"/\\|?*{}\x00-\x1f]/.test(value)||/^\.+$/.test(value)||/[. ]$/.test(value)||/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(value))throw fail('捕获值不能安全作为单个文件名片段');return value;}
function typed(value,type){
 if(type==='text')return safePart(value);
 if(type==='integer'){if(!/^\d{1,12}$/.test(value))throw fail('整数捕获必须为1–12位非负数字');return BigInt(value).toString();}
 if(type==='date'){if(!/^(?:\d{8}|\d{4}-\d{2}-\d{2})$/.test(value))throw fail('日期捕获必须为YYYYMMDD或YYYY-MM-DD');const m=/^(\d{4})-?(\d{2})-?(\d{2})$/.exec(value);if(!m)throw fail('日期捕获必须为YYYYMMDD或YYYY-MM-DD');const [y,mo,d]=m.slice(1).map(Number),date=new Date(Date.UTC(y,mo-1,d));if(y<1900||y>9998||date.getUTCFullYear()!==y||date.getUTCMonth()+1!==mo||date.getUTCDate()!==d)throw fail('日期捕获不是有效日期');return m.slice(1).join('-');}
 throw fail('未知捕获类型');
}
async function extractCaptures(rule,file,service=defaultService){
 const config=captureConfig(rule);if(!config)return null;
 const result=await service.capture(config.pattern,path.basename(file));
 if(!result.matched)throw fail('已匹配规则但文件名不符合必需的捕获表达式，原件保留');
 const raw=new Map(result.captures),values={};
 for(const [name,type]of config.defs){if(!raw.has(name))throw fail('缺少必须捕获的变量：'+name);values[name]={type,value:typed(raw.get(name),type)};}
 return values;
}
function formatValue(item,fmt){
 if(!item||!formats[item.type]?.includes(fmt))throw fail('变量类型或格式不可用');
 const {value,type}=item;if(fmt==='raw')return safePart(value);
 if(type==='text')return safePart(fmt==='upper'?value.toUpperCase():value.toLowerCase());
 if(type==='integer')return safePart(value.padStart(Number(fmt.slice(3)), '0'));
 if(type==='date')return safePart(fmt==='yyyy'?value.slice(0,4):fmt==='yyyy-MM'?value.slice(0,7):fmt==='yyyyMMdd'?value.replace(/-/g,''):value);
 throw fail('变量格式无效');
}
function expandCaptures(template,values){if(!values)return template;const result=String(template||'').replace(tokenPattern,(_,name,fmt='raw')=>formatValue(Object.hasOwn(values,name)?values[name]:null,fmt));if(result.includes('{capture.'))throw fail('模板变量未完整解析');return result;}
function checkExpandedTarget(root,folder,filename){
 const relative=path.relative(root,folder),parts=relative?relative.split(path.sep):[];if(path.isAbsolute(relative)||parts.includes('..')||[...parts,filename].some(p=>!p||p.length>240||/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(p))||folder.length+filename.length>4096)throw fail('展开后的路径过长或不兼容');
}
module.exports={captureConfig,extractCaptures,expandCaptures,checkExpandedTarget};
