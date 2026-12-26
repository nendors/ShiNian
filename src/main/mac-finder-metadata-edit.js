'use strict';
// Dedicated native metadata edit primitive, invoked only through the private journal.
// The journal must durably record the exact bounded before/after bytes
// before applying. Never route changes through the create-only copy helper.
const path=require('node:path'),{spawnSync}=require('node:child_process');
const {ATTRS,COLORS,decodeBinary}=require('./mac-finder-metadata');
const {lstatExact}=require('./exact-stat'),{sameRevision,sameIdentity,hasExactIdentity}=require('./safe-install');
const {checkedParent,recheck}=require('./verified-copy'),attrs=require('./posix-xattrs');
const MAX=65536,tagAttr=ATTRS.macFinderTag,commentAttr=ATTRS.macFinderCommentContains;
const fail=message=>Object.assign(Error('Finder本地编辑：'+message),{code:'FINDER_EDIT_UNAVAILABLE'});
function stringValue(value,limit){
 if(typeof value!=='string'||value.length>limit||value.includes('\0')||!value.isWellFormed())throw fail('字符串格式无效');
 return value;
}
function tagName(value){stringValue(value,128);if(!value.trim()||/[\x00-\x1f\x7f]/.test(value))throw fail('标签名称无效');return value.normalize('NFC');}
function parseTags(raw){
 if(!Array.isArray(raw)||raw.length>128)throw fail('标签记录无效');
 const seen=new Set();return raw.map(value=>{if(typeof value!=='string')throw fail('标签记录无效');const m=/^([^\x00-\x1f\x7f]+)(?:\n([0-7]))?$/.exec(value);if(!m||m[0]!==value)throw fail('标签记录无效');const name=tagName(m[1]);if(seen.has(name))throw fail('同名标签不明确');seen.add(name);return{raw:value,name,label:m[1],color:m[2]===undefined?null:Number(m[2])};});
}
function uint(value,width){const b=Buffer.alloc(width);b.writeUIntBE(value,0,width);return b;}
function prefix(kind,n){if(n<15)return Buffer.from([(kind<<4)|n]);const width=n<256?1:2;return Buffer.concat([Buffer.from([(kind<<4)|15,width===1?0x10:0x11]),uint(n,width)]);}
function encodeBinary(value){
 const array=Array.isArray(value),values=array?value:[value];if(values.length>128)throw fail('标签超限');
 const strings=values.map(v=>{stringValue(v,16384);const ascii=/^[\x00-\x7f]*$/.test(v);const b=Buffer.from(v,ascii?'ascii':'utf16le');if(!ascii)b.swap16();return Buffer.concat([prefix(ascii?5:6,v.length),b]);});
 const objects=array?[Buffer.concat([prefix(10,strings.length),Buffer.from(strings.map((_,i)=>i+1))]),...strings]:strings;
 let off=8;const offsets=objects.map(o=>{const x=off;off+=o.length;return x;});if(off>MAX-32-objects.length*2)throw fail('清单超限');
 const width=off<256?1:2,trailer=Buffer.alloc(32);trailer[6]=width;trailer[7]=1;trailer.writeBigUInt64BE(BigInt(objects.length),8);trailer.writeBigUInt64BE(BigInt(off),24);
 const b=Buffer.concat([Buffer.from('bplist00'),...objects,...offsets.map(x=>uint(x,width)),trailer]);if(b.length>MAX)throw fail('清单超限');
 if(JSON.stringify(decodeBinary(b))!==JSON.stringify(value))throw fail('清单回读验证失败');return b;
}
function validateAction(action){
 if(action?.confirmNative!==true)throw fail('需要明确确认原生元数据编辑');
 if(action.template===true)throw fail('原生动态命令必须先由规则预检解析');
 const mode=action.mode,confirmed={mode,confirmNative:true};
 if(['clearTags','clearComment'].includes(mode))return confirmed;
 if(['setComment','appendComment'].includes(mode)){const comment=stringValue(action.comment,1024);if(!comment.trim())throw fail('请提供明确的非空注释');return {...confirmed,comment};}
 if(!['addTag','removeTag','setTagColor'].includes(mode))throw fail('不支持的编辑方式');
 const tag=tagName(action.tag);
 if(mode==='removeTag')return {...confirmed,tag};
 const color=action.color??(mode==='addTag'?'none':null);
 if(color!=='none'&&!Object.hasOwn(COLORS,color))throw fail('颜色无效');
 return {...confirmed,tag,color};
}
// Dynamic input is opt-in; literals containing braces remain literal. Resolve
// each token exactly once from the original filename/context before moving.
const finderToken=/\{(?:capture\.[A-Za-z][A-Za-z0-9_]{0,31}(?::[A-Za-z0-9-]+)?|(year|month|day|name|ext|keyword|rule))\}/g;
function validateTemplateAction(action){
 const command=validateAction({...action,template:false});
 if(action.template!==true)return command;
 if(!command.tag&&!command.comment)throw fail('清除原生属性不支持动态变量');
 const value=command.tag??command.comment;
 if(/[{}]/.test(value.replace(finderToken,'')))throw fail('未知动态Finder变量或模板格式无效');
 return {...command,template:true};
}
function expandTemplateAction(action,context){
 const command=validateTemplateAction(action);if(!command.template)return command;
 if(!context)throw fail('动态Finder命令须由当前规则预检解析');
 const field=command.tag!==undefined?'tag':'comment',value=command[field];
 const resolved=value.replace(finderToken,(token,builtIn)=>{
  if(builtIn){const v=context[builtIn];if(typeof v!=='string'||!v)throw fail('动态Finder变量无值：'+builtIn);return v;}
  if(!context.captures)throw fail('动态Finder捕获必须显式启用命名捕获');
  return require('./capture-variables').expandCaptures(token,context.captures);
 });
 return validateAction({...command,[field]:resolved,template:false});
}
function planEdit(before,action){
 if(before!==null&&(!Buffer.isBuffer(before)||before.length>MAX))throw fail('旧属性无效');
 if(!action||action.confirmNative!==true)throw fail('需要明确确认原生元数据编辑');
 if(action.template===true)throw fail('未解析的动态Finder操作不可执行');
 const mode=action.mode,isComment=['setComment','appendComment','clearComment'].includes(mode),attr=isComment?commentAttr:tagAttr;
 if(['clearTags','clearComment'].includes(mode)){
  if(before===null)return {attr,before,after:null,changed:false};
  const decoded=decodeBinary(before);if(isComment)stringValue(decoded,16384);else parseTags(decoded);
  return {attr,before,after:null,changed:true};
 }
 let after;
 if(isComment){
  const old=before===null?'':stringValue(decodeBinary(before),16384),value=stringValue(action.comment,16384);
  if(!value.trim())throw fail('请提供明确的非空注释');
  after=mode==='appendComment'&&old?old+'\n'+value:value;stringValue(after,16384);
  if(after===old&&before!==null)return{attr,before,after:before,changed:false};
 }else{
  if(!['addTag','removeTag','setTagColor'].includes(mode))throw fail('不支持的编辑方式');
  const tags=parseTags(before===null?[]:decodeBinary(before)),name=tagName(action.tag),i=tags.findIndex(t=>t.name===name);
  const color=action.color==='none'?0:COLORS[action.color];
  if(mode==='setTagColor'&&(!Number.isInteger(color)||i<0))throw fail('需选择一个已存在标签及明确颜色');
  if(mode==='addTag'&&action.color!==undefined&&!Number.isInteger(color))throw fail('颜色无效');
  if(mode==='addTag'&&i<0)tags.push({raw:name+'\n'+(color??0)});
  else if(mode==='removeTag'&&i>=0)tags.splice(i,1);
  else if(mode==='setTagColor'&&tags[i].color!==color)tags[i].raw=tags[i].label+'\n'+color;
  else return{attr,before,after:before,changed:false};
  after=tags.map(t=>t.raw);
 }
 return{attr,before,after:encodeBinary(after),changed:true};
}
function readRaw(file,attr){const names=attrs.list(file);return names.includes(attr)?attrs.get(file,attr):null;}
function equal(a,b){return a===null?b===null:Buffer.isBuffer(b)&&a.equals(b);}
async function inspect(file,action){
 if(process.platform!=='darwin')throw fail('当前平台不支持原生Finder写入');
 const parents=await checkedParent(file),st=await lstatExact(file);
 if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.uid!==process.getuid()||!hasExactIdentity(st))throw fail('仅所有者普通单链接文件');
 const attr=['setComment','appendComment','clearComment'].includes(action?.mode)?commentAttr:tagAttr,before=readRaw(file,attr),plan=planEdit(before,action);
 await recheck(parents);if(!sameRevision(st,await lstatExact(file))||!equal(before,readRaw(file,attr)))throw fail('属性在核验期间变化');
 return{file,st,parents,...plan};
}
// Called only after a durable owner-authorized before/after record exists.
// The fd-based native operation checks old raw bytes and revision; advisory
// lock cannot exclude every third-party writer. Uncertain results must not
// be replayed automatically or silently claimed as success.
async function applyRecorded(file,st,attr,before,after){
 if(process.platform!=='darwin'||![tagAttr,commentAttr].includes(attr)||!hasExactIdentity(st))throw fail('原生路径或身份不支持');
 for(const v of [before,after])if(v!==null&&(!Buffer.isBuffer(v)||v.length>MAX))throw fail('记录无效');
 for(const v of [before,after])if(v!==null){const value=decodeBinary(v);if(attr===tagAttr)parseTags(value);else stringValue(value,16384);}
 const parents=await checkedParent(file);if(!sameRevision(st,await lstatExact(file)))throw fail('文件修订已变化');
 if(equal(before,after))throw fail('无变更无需提交');
 const helper=path.join(__dirname,'platform','posix','xattr-helper'),args=['finder-cas',file,attr,st.devExact,st.inoExact,st.sizeExact,st.mtimeNsExact,st.ctimeNsExact,String(st.mode),String(before===null?-1:before.length),String(after===null?-1:after.length)];
 const r=spawnSync(helper,args,{input:Buffer.concat([before||Buffer.alloc(0),after||Buffer.alloc(0)]),timeout:15000,maxBuffer:1024,encoding:null});
 if(r.error||r.status!==0||r.stdout?.toString()!=='OK\n')throw fail('原生编辑未确认，保留事务证据，禁止自动重试');
 await recheck(parents);const actual=await lstatExact(file);if(!sameIdentity(st,actual)||actual.sizeExact!==st.sizeExact||actual.mtimeNsExact!==st.mtimeNsExact||!equal(after,readRaw(file,attr)))throw fail('编辑后证据不一致，需人工复核');
 await recheck(parents);if(!sameRevision(actual,await lstatExact(file)))throw fail('核验期间文件变化');
 return actual;
}
module.exports={encodeBinary,planEdit,inspect,applyRecorded,validateAction,validateTemplateAction,expandTemplateAction};
