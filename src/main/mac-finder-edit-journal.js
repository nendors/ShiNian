'use strict';
// Private append-only Finder edit records. Only opaque results leave the journal; record an
// exact durable intent BEFORE the native mutation. A partial/uncertain
// operation is never replayed, even if the current bytes appear correct.
const fs=require('node:fs/promises'),path=require('node:path'),{constants}=require('node:fs'),{createHash}=require('node:crypto');
const E=require('./mac-finder-metadata-edit'),F=require('./mac-finder-metadata'),attrs=require('./posix-xattrs');
const {lstatExact,handleStatExact}=require('./exact-stat'),{sameIdentity,sameRevision,sameContentRevision,hasExactIdentity}=require('./safe-install');
const {checkedParent,recheck}=require('./verified-copy');
const MAX=512*1024,UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,HEX=/^[0-9a-f]{64}$/;
const PHASES=new Set(['intent','committed','undo-intent','undone']);
const fail=message=>Object.assign(Error('Finder编辑登记：'+message),{code:'FINDER_JOURNAL_UNAVAILABLE'});
const b64=b=>b===null?null:b.toString('base64');
function unbase64(v){if(v===null)return null;if(typeof v!=='string'||v.length>87384||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(v))throw fail('原值登记无效');const b=Buffer.from(v,'base64');if(b.length>65536||b.toString('base64')!==v)throw fail('原值登记无效');return b;}
function proof(st){
 if(!hasExactIdentity(st)||st.kind!=='file'&&!st.isFile?.()||st.nlink!==1||!Number.isInteger(st.mode)||!Number.isInteger(st.uid)||!/^\d+$/.test(st.sizeExact)||!(/^-?\d+$/.test(st.mtimeNsExact))||!(/^-?\d+$/.test(st.ctimeNsExact))||!(/^-?\d+$/.test(st.birthtimeNsExact)))throw fail('身份登记无效');
 return{kind:'file',devExact:st.devExact,inoExact:st.inoExact,sizeExact:st.sizeExact,mtimeNsExact:st.mtimeNsExact,ctimeNsExact:st.ctimeNsExact,birthtimeNsExact:st.birthtimeNsExact,mode:st.mode,uid:st.uid,nlink:1};
}
function sameProof(a,b,exact=true){return (exact?sameRevision(a,b):sameContentRevision(a,b))&&a.birthtimeNsExact===b.birthtimeNsExact&&a.mode===b.mode&&a.uid===b.uid&&a.nlink===b.nlink;}
function validIdentity(st){const p=proof(st);if(JSON.stringify(p)!==JSON.stringify(st))throw fail('身份登记字段无效');return p;}
function digest(s){return createHash('sha256').update(s).digest('hex');}
function privateStat(st,directory=false){
 if((directory?!st.isDirectory():!st.isFile())||st.isSymbolicLink()||!directory&&st.nlink!==1||process.platform!=='win32'&&(st.uid!==process.getuid()||(st.mode&0o077)!==0))throw fail('登记目录或文件非私有普通对象');
}
function validIntent(r){
 if(typeof r.file!=='string'||r.file!==path.resolve(r.file)||!path.isAbsolute(r.file)||/[\x00-\x1f]/.test(r.file)||r.file.length>4096||![F.ATTRS.macFinderTag,F.ATTRS.macFinderCommentContains].includes(r.attr)||!HEX.test(r.content)||!HEX.test(r.otherAttrs))throw fail('旧值登记无效');
 validIdentity(r.pre);for(const v of [r.before,r.after])if(v!==null)F.decodeBinary(unbase64(v));
 if(r.before===r.after)throw fail('空变更登记无效');
}
class FinderEditJournal {
 constructor(root){if(!path.isAbsolute(root)||root!==path.resolve(root))throw fail('登记路径不安全');this.root=root;this.rootStat=null;this.parents=null;}
 async ensure(){
  const parents=await checkedParent(this.root);try{await fs.mkdir(this.root,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
  const st=await lstatExact(this.root);privateStat(st,true);
  await recheck(parents);if(this.rootStat&&!sameIdentity(this.rootStat,st))throw fail('登记目录已经替换');if(this.parents)await recheck(this.parents);
  {const parent=parents.at(-1),h=await fs.open(parent.dir,constants.O_RDONLY|(constants.O_DIRECTORY||0)|(constants.O_NOFOLLOW||0));try{if(!sameIdentity(parent.st,await handleStatExact(h)))throw fail('登记父目录已经替换');await h.sync();}finally{await h.close();}await recheck(parents);}
  this.rootStat=st;this.parents=parents;
 }
 async guard(){if(!this.rootStat)throw fail('登记尚未初始化');await recheck(this.parents);const st=await lstatExact(this.root);privateStat(st,true);if(!sameIdentity(this.rootStat,st))throw fail('登记目录已经替换');}
 filename(id,phase){if(!UUID.test(id)||!PHASES.has(phase))throw fail('编号或阶段无效');return path.join(this.root,id+'.'+phase+'.json');}
 async write(id,phase,data){
  const file=this.filename(id,phase),body=JSON.stringify({...data,version:1,id,phase});if(Buffer.byteLength(body)>MAX)throw fail('登记超过限额');
  await this.guard();const h=await fs.open(file,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|(constants.O_NOFOLLOW||0),0o600);let st;
  try{st=await handleStatExact(h);privateStat(st);await h.writeFile(body,'utf8');await h.sync();st=await handleStatExact(h);privateStat(st);}finally{await h.close();}
  await this.guard();if(!sameRevision(st,await lstatExact(file)))throw fail('登记被替换');
  const dir=await fs.open(this.root,constants.O_RDONLY|(constants.O_DIRECTORY||0)|(constants.O_NOFOLLOW||0));
  try{if(!sameIdentity(this.rootStat,await handleStatExact(dir)))throw fail('登记目录已经替换');await dir.sync();}finally{await dir.close();}
  await this.guard();
 }
 async read(id,phase){
  const file=this.filename(id,phase);await this.guard();let h;
  try{h=await fs.open(file,constants.O_RDONLY|(constants.O_NOFOLLOW||0));}catch(e){if(e.code==='ENOENT')return null;throw e;}
  try{const st=await handleStatExact(h);privateStat(st);if(st.size<2||st.size>MAX)throw fail('登记大小无效');
   const bytes=Buffer.alloc(st.size+1);let offset=0;while(offset<bytes.length){const {bytesRead}=await h.read(bytes,offset,bytes.length-offset,offset);if(!bytesRead)break;offset+=bytesRead;}
   if(offset!==st.size||!sameRevision(st,await handleStatExact(h))||!sameRevision(st,await lstatExact(file)))throw fail('读取时登记被替换');
   await this.guard();const r=JSON.parse(bytes.subarray(0,offset).toString('utf8'));if(r.version!==1||r.id!==id||r.phase!==phase)throw fail('登记格式不匹配');return r;
  }finally{await h.close();}
 }
 async status(id){
  await this.ensure();const i=await this.read(id,'intent');if(!i)return{eventId:id,status:'absent'};validIntent(i);
  const c=await this.read(id,'committed'),u=await this.read(id,'undo-intent'),d=await this.read(id,'undone');
  if(c&&(!sameProof(i.pre,validIdentity(c.post),false)||!HEX.test(c.fingerprint)))throw fail('成功登记不一致');if(u&&(!c||!sameProof(validIdentity(u.pre),c.post)))throw fail('撤销登记不一致');if(d&&(!u||!HEX.test(d.fingerprint)||!sameProof(validIdentity(d.post),i.pre,false)))throw fail('撤销结果不一致');
  return{eventId:id,status:!c?'uncertain':d?'undone':u?'undo-uncertain':'committed'};
 }
 async evidence(file,st,attr){
  let fileHash;const hash=await require('./undo').fingerprint(file,(_name,h)=>{fileHash=h;});
  const other=(await attrs.attributeProof(file,st)).filter(x=>x.name!==attr);
  if(!HEX.test(fileHash)||!sameRevision(st,await lstatExact(file)))throw fail('核验期间文件变化');
  return{hash,content:fileHash,otherAttrs:digest(JSON.stringify(other))};
 }
 async apply(id,file,expected,action){
  if(process.platform!=='darwin')throw fail('当前平台不支持原生Finder编辑');
  await this.ensure();if(await this.read(id,'intent'))throw fail('此操作已经登记，禁止自动重试');
  const plan=await E.inspect(file,action);if(!sameProof(proof(expected),proof(plan.st)))throw fail('文件已经变化');
  if(!plan.changed)return{eventId:null,status:'unchanged'};
  const before=await this.evidence(file,plan.st,plan.attr),intent={file,attr:plan.attr,pre:proof(plan.st),before:b64(plan.before),after:b64(plan.after),content:before.content,otherAttrs:before.otherAttrs};
  validIntent(intent);await this.write(id,'intent',intent);await this.guard();
  const st=await E.applyRecorded(file,plan.st,plan.attr,plan.before,plan.after),after=await this.evidence(file,st,plan.attr);
  if(!sameProof(intent.pre,proof(st),false)||before.content!==after.content||before.otherAttrs!==after.otherAttrs)throw fail('非目标属性或内容发生变化，登记待人工核实');
  await this.write(id,'committed',{post:proof(st),fingerprint:after.hash});
  return{eventId:id,status:'committed',fingerprint:after.hash};
 }
 async undo(id,{confirmNative=false,expectedFile=null,expectedFingerprint=null}={}){
  if(process.platform!=='darwin'||confirmNative!==true)throw fail('需要明确原生撤销授权');
  await this.ensure();const i=await this.read(id,'intent'),c=await this.read(id,'committed');if(!i||!c)throw fail('没有完整成功证据，禁止自动恢复');
  validIntent(i);if(expectedFile!==null&&i.file!==expectedFile||expectedFingerprint!==null&&c.fingerprint!==expectedFingerprint||!sameProof(i.pre,validIdentity(c.post),false)||!HEX.test(c.fingerprint))throw fail('成功指纹或历史文件无效');
  if(await this.read(id,'undo-intent'))throw fail('撤销已经登记，禁止自动重试');
  const st=await lstatExact(i.file);if(!sameProof(c.post,proof(st)))throw fail('文件或元数据已经变化，不覆盖');
  const before=await this.evidence(i.file,st,i.attr);if(before.content!==i.content||before.otherAttrs!==i.otherAttrs||before.hash!==c.fingerprint)throw fail('文件或元数据已经变化，不覆盖');
  await this.write(id,'undo-intent',{pre:proof(st)});await this.guard();
  const restored=await E.applyRecorded(i.file,st,i.attr,unbase64(i.after),unbase64(i.before)),after=await this.evidence(i.file,restored,i.attr);
  if(!sameProof(i.pre,proof(restored),false)||after.content!==i.content||after.otherAttrs!==i.otherAttrs)throw fail('撤销后证据不一致，保留登记人工核实');
  await this.write(id,'undone',{post:proof(restored),fingerprint:after.hash});
  return{eventId:id,status:'undone',fingerprint:after.hash};
 }
}
let instance=null;
function configureFinderEditJournal(root){instance=new FinderEditJournal(root);}
function getFinderEditJournal(){if(!instance)throw fail('私有登记尚未配置');return instance;}
module.exports={FinderEditJournal,configureFinderEditJournal,getFinderEditJournal};
