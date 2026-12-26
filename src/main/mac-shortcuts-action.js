'use strict';
// Apple's installed Shortcuts CLI, local explicit selection. The OS does
// not expose an authenticated content revision via this interface;
// the user intentionally trusts the selected mutable shortcut, not its code.
const path=require('node:path'),{execFile}=require('node:child_process'),run=require('node:util').promisify(execFile);
const MAX_OUTPUT=256*1024,MAX_TIME=30000,UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fail=message=>Object.assign(Error('系统快捷指令：'+message),{code:'MAC_SHORTCUT_ACTION'});
const validBinding=v=>Boolean(v&&typeof v.id==='string'&&UUID.test(v.id)&&typeof v.name==='string'&&v.name.trim()===v.name&&v.name.length>=1&&v.name.length<=160&&!/[\x00-\x1f]/.test(v.name));
function parseList(text){
 if(typeof text!=='string'||Buffer.byteLength(text)>MAX_OUTPUT)throw fail('清单超过限制');
 if(!text.trim())return [];
 const rows=text.trimEnd().split(/\r?\n/),seen=new Set(),out=[];
 if(rows.length>1000)throw fail('清单数量超过限制');
 for(const line of rows){const m=/^(.+) \(([0-9A-Fa-f-]{36})\)$/.exec(line);
  if(!m)throw fail('当前系统未返回可验证标识的清单，不使用模糊名称');
  const row={name:m[1],id:m[2]},key=row.id.toLowerCase();if(!validBinding(row)||seen.has(key))throw fail('清单身份重复或无效');seen.add(key);out.push(row);}
 return out;
}
function environment(){const allow=new Set(['home','user','logname','path','tmpdir','temp','tmp','lang','lc_all','tz']);return Object.fromEntries(Object.entries(process.env).filter(([k,v])=>allow.has(k.toLowerCase())&&typeof v==='string'));}
async function listShortcuts(){
 if(process.platform!=='darwin')throw fail('当前系统不支持Apple Shortcuts');
 let output;try{output=(await run('/usr/bin/shortcuts',['list','--show-identifiers'],{timeout:10000,maxBuffer:MAX_OUTPUT,killSignal:'SIGKILL',env:environment()})).stdout;}catch{throw fail('本机快捷指令清单不可用，不创建或修改系统快捷指令');}
 return parseList(output);
}
async function preflight(binding){
 if(!validBinding(binding))throw fail('本机快捷指令身份无效');
 const list=await listShortcuts(),match=list.find(x=>x.id===binding.id&&x.name===binding.name);
 if(!match)throw fail('本机快捷指令已移除、改名或身份变化，请重新选择授权');return match;
}
function samePlan(a,b){return validBinding(a)&&validBinding(b)&&a.id===b.id&&a.name===b.name;}
// The registry lookup can wait several seconds. Recheck the caller's exact
// file identity and bytes *after* the lookup, directly before the OS call.
// This narrows a race but does not lock an arbitrary external Shortcuts process.
async function preflightForSubmission(binding,expected,file,verifyInput,lookup=preflight){
 if(typeof file!=='string'||!path.isAbsolute(file)||file.includes('\0')||typeof verifyInput!=='function')throw fail('输入须为明确的本机绝对路径及有效文件证据');
 const match=await lookup(binding);if(!samePlan(match,expected))throw fail('预检后身份变化，未调用');
 await verifyInput(file);
 return match;
}
async function runShortcut(binding,expected,file,verifyInput){
 const match=await preflightForSubmission(binding,expected,file,verifyInput);
 try{const value=await run('/usr/bin/shortcuts',['run',match.id,'--input-path',file],{timeout:MAX_TIME,maxBuffer:MAX_OUTPUT,killSignal:'SIGKILL',env:environment()});return {shortcutId:match.id,shortcutName:match.name,exitCode:0,stdoutBytes:Buffer.byteLength(value.stdout),stderrBytes:Buffer.byteLength(value.stderr),contentRevision:'unavailable',externalEffects:true};}
 catch{throw fail('系统调用失败、超时或输出超限；外部效果未确认，不自动重试');}
}
module.exports={validBinding,parseList,listShortcuts,preflight,samePlan,preflightForSubmission,runShortcut};
