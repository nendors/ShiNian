'use strict';
// Local, read-only saved metadata searches. No rules, content reads, links,
// native Finder Saved Search execution, external destinations or auto actions.
const fs=require('node:fs'),path=require('node:path'),{DatabaseSync}=require('node:sqlite'),{randomUUID}=require('node:crypto');
const {lstatExact}=require('./exact-stat'),{hasExactIdentity}=require('./safe-install'),{checkedParent,recheck}=require('./verified-copy');
const {contains,pathPolicy}=require('./sync-protection'),{hasRecoveryPath}=require('./temporary-files');
const {scanNameReview}=require('./name-scan');
const fail=message=>Error('智能文件夹：'+message);
function text(raw,max,required=false){if(typeof raw!=='string'||raw.length>max||/[\x00-\x1f\x7f]/.test(raw))throw fail('文字条件无效');const v=raw.normalize('NFC').trim();if(required&&!v)throw fail('请填写名称');return v;}
function number(v,max){if(v===null||v===''||v===undefined)return null;if(typeof v!=='number'||!Number.isFinite(v)||v<0||v>max)throw fail('数值条件无效');return v;}
function normalizeQuery(raw){
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw fail('查询无效');
 const name=text(raw.name,80,true),containsText=text(raw.contains??'',200),extension=text(raw.extension??'',20).replace(/^\./,'').toLowerCase(),minMB=number(raw.minMB,1048576),maxMB=number(raw.maxMB,1048576),days=number(raw.days,36500);
 if(extension&&!/^[a-z0-9_+-]{1,20}$/.test(extension)||minMB!==null&&maxMB!==null&&minMB>maxMB||days!==null&&(!Number.isInteger(days)||days<1))throw fail('扩展名、大小或日期范围无效');
 if(!containsText&&!extension&&minMB===null&&maxMB===null&&days===null)throw fail('至少设置一项筛选条件');
 return {name,contains:containsText,extension,minMB,maxMB,days,recursive:raw.recursive===true};
}
function matches(row,q,now){return(!q.contains||path.basename(row.file).normalize('NFC').toLowerCase().includes(q.contains.toLowerCase()))&&(!q.extension||path.extname(row.file).slice(1).toLowerCase()===q.extension)&&(q.minMB===null||row.size>=q.minMB*1048576)&&(q.maxMB===null||row.size<=q.maxMB*1048576)&&(q.days===null||row.modified>=now-q.days*86400000&&row.modified<=now);}
async function rootIdentity(root,protectedRoots,privateRoots){
 if(typeof root!=='string'||!path.isAbsolute(root)||path.resolve(root)!==root||root===path.parse(root).root||pathPolicy(root,protectedRoots)||hasRecoveryPath(root)||privateRoots.some(p=>contains(p,root)))throw fail('不支持该目录');
 const parents=await checkedParent(path.join(root,'_')),st=await lstatExact(root);
 if(!st.isDirectory()||st.isSymbolicLink()||!hasExactIdentity(st)||!st.birthtimeNsExact)throw fail('目录身份无法核验');
 await recheck(parents);return {kind:'directory',devExact:st.devExact,inoExact:st.inoExact,birthtimeNsExact:st.birthtimeNsExact};
}
class SmartFolders{
 constructor(file,{protectedRoots=()=>[],privateRoots=()=>[],scan=scanNameReview}={}){Object.assign(this,{file,protectedRoots,privateRoots,scan});this.results=null;}
 db(write=false){let exists=false;try{const st=fs.lstatSync(this.file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)throw fail('本机记录路径不安全');exists=true;}catch(e){if(e.code!=='ENOENT')throw e;}if(!exists&&!write)return null;
  const db=new DatabaseSync(this.file,{readOnly:!write});if(write){db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS smart_folders(id TEXT PRIMARY KEY, spec TEXT NOT NULL)');if(process.platform!=='win32')fs.chmodSync(this.file,0o600);}return db;
 }
 list(){const db=this.db();if(!db)return[];try{return db.prepare('SELECT id,spec FROM smart_folders ORDER BY rowid DESC LIMIT 50').all().map(v=>({id:v.id,...JSON.parse(v.spec)}));}finally{db.close();}}
 async add(root,raw){const query=normalizeQuery(raw),identity=await rootIdentity(root,this.protectedRoots(),this.privateRoots()),db=this.db(true);try{if(db.prepare('SELECT count(*) AS n FROM smart_folders').get().n>=50)throw fail('最多保存50个查询');const id=randomUUID();db.prepare('INSERT INTO smart_folders VALUES(?,?)').run(id,JSON.stringify({root,query,identity}));return this.list();}finally{db.close();}}
 remove(id){const db=this.db();if(!db)throw fail('查询不存在');db.close();const write=this.db(true);try{write.prepare('DELETE FROM smart_folders WHERE id=?').run(String(id));this.results=null;return this.list();}finally{write.close();}}
 async run(id){this.results=null;const row=this.list().find(x=>x.id===id);if(!row)throw fail('查询不存在');const roots=this.protectedRoots(),privateRoots=this.privateRoots(),q=normalizeQuery(row.query),identity=await rootIdentity(row.root,roots,privateRoots);
  if(JSON.stringify(identity)!==JSON.stringify(row.identity))throw fail('目录已被替换，请重新选择');
  const now=Date.now(),snapshot=await this.scan(row.root,q.recursive,roots,privateRoots,()=>{},identity);
  const after=await rootIdentity(row.root,this.protectedRoots(),this.privateRoots());if(JSON.stringify(after)!==JSON.stringify(identity))throw fail('目录身份变化');
  const rows=snapshot.rows.filter(r=>matches(r,q,now)).map(r=>({file:path.relative(row.root,r.file),size:r.size,modified:r.modified})).sort((a,b)=>a.file.localeCompare(b.file,'zh-CN'));
  const token=randomUUID();this.results={token,rows,visited:snapshot.visited,skipped:snapshot.skipped,truncated:snapshot.truncated,expires:Date.now()+300000};return this.page(token,0);
 }
 page(token,offset=0){const r=this.results;if(!r||r.token!==token||Date.now()>r.expires)throw fail('查询快照已过期，请刷新');if(!Number.isSafeInteger(offset)||offset<0||offset>10000)throw fail('分页无效');return {token,total:r.rows.length,visited:r.visited,skipped:r.skipped,truncated:r.truncated,items:r.rows.slice(offset,offset+30),offset,nextOffset:offset+30<r.rows.length?offset+30:null};}
}
module.exports={normalizeQuery,matches,rootIdentity,SmartFolders};
