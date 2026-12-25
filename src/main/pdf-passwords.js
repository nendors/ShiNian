'use strict';
const path=require('node:path'),native=require('node:fs'),{DatabaseSync}=require('node:sqlite'),{createHash}=require('node:crypto');
const {pathKey}=require('../shared/path-key'),{signature}=require('../shared/file-signature'),{lstatExact}=require('./exact-stat'),{hasExactIdentity}=require('./safe-install');
const key=file=>createHash('sha256').update(pathKey(file)).digest('hex');
function validPassword(password){return typeof password==='string'&&password.length>0&&password.length<=256&&!password.includes('\0');}
async function currentRevision(file){const stat=await lstatExact(file);if(path.extname(file).toLowerCase()!=='.pdf'||stat.isSymbolicLink()||!stat.isFile()||!hasExactIdentity(stat))throw Error('仅支持身份可核验的本地普通PDF');return signature(stat);}
class PdfPasswordVault{
 constructor(file,storage,platform=process.platform){this.file=file;this.storage=storage;this.platform=platform;this.memory=new Map();this.db=null;this.closed=false;this.epoch=0;}
 async available(){try{const supported=this.storage?.isAsyncEncryptionAvailable?await this.storage.isAsyncEncryptionAvailable():this.storage?.isEncryptionAvailable();return Boolean(supported&&(this.platform!=='linux'||['gnome_libsecret','kwallet','kwallet5','kwallet6'].includes(this.storage.getSelectedStorageBackend?.())));}catch{return false;}}
 existing(){try{const stat=native.lstatSync(this.file);if(!stat.isFile()||stat.isSymbolicLink())throw Error('本地PDF密码库不安全');return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}}
 open(create=false){
  if(this.db)return this.db;if(!create&&!this.existing())return null;
  native.mkdirSync(path.dirname(this.file),{recursive:true,mode:0o700});this.existing();
  const db=new DatabaseSync(this.file);try{db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS passwords(key TEXT PRIMARY KEY,revision TEXT NOT NULL,encrypted BLOB NOT NULL)");if(this.platform!=='win32')native.chmodSync(this.file,0o600);this.db=db;return db;}catch(e){db.close();throw e;}
 }
 async set(file,password,{remember=false,revision}={}){
  if(this.closed)throw Error('本地PDF密码库已关闭');
  if(!validPassword(password))throw Error('PDF密码不能为空且最多256字符');
  const observed=await currentRevision(file);if(revision&&revision!==observed)throw Error('PDF在密码验证期间发生变化，请重新选择');
  const id=key(file),generation=++this.epoch;
  if(remember){
   if(!await this.available())throw Error('当前系统无可靠密码加密存储；仅可在本次应用会话中使用');
   const encrypted=this.storage.encryptStringAsync?await this.storage.encryptStringAsync(password):this.storage.encryptString(password);if(!Buffer.isBuffer(encrypted)||encrypted.length<1)throw Error('操作系统密码加密失败');if(this.closed||generation!==this.epoch||observed!==await currentRevision(file))throw Error('密码授权期间文件或设置已变化');
   this.open(true).prepare('INSERT INTO passwords VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET revision=excluded.revision,encrypted=excluded.encrypted').run(id,observed,encrypted);
   this.memory.delete(id);
  }else this.memory.set(id,{revision:observed,password});
 }
 async get(file){
  if(this.closed||path.extname(file).toLowerCase()!=='.pdf')return null;
  const generation=this.epoch,id=key(file),memory=this.memory.get(id);
  if(memory){if(memory.revision===await currentRevision(file)&&generation===this.epoch&&!this.closed)return {...memory};if(this.memory.get(id)===memory)this.memory.delete(id);if(generation!==this.epoch||this.closed)return null;}
  if(!this.existing())return null;
  const db=this.open(),row=db.prepare('SELECT revision,encrypted FROM passwords WHERE key=?').get(id);
  if(!row)return null;if(row.revision!==await currentRevision(file))return null;if(!await this.available())throw Error('当前系统无法安全读取已记住的PDF密码');
  try{const old=Buffer.from(row.encrypted),decoded=this.storage.decryptStringAsync?await this.storage.decryptStringAsync(old):{result:this.storage.decryptString(old)};const value=decoded.result;if(!validPassword(value))throw Error('invalid');if(this.closed||generation!==this.epoch)return null;if(decoded.shouldReEncrypt&&this.storage.encryptStringAsync){const renewed=await this.storage.encryptStringAsync(value);db.prepare('UPDATE passwords SET encrypted=? WHERE key=? AND revision=? AND encrypted=?').run(renewed,id,row.revision,old);}return{password:value,revision:row.revision};}catch{throw Error('本地PDF密码无法解密，请重新授权或删除旧记录');}
 }
 forget(file){this.epoch++;const id=key(file);this.memory.delete(id);if(this.existing()){const db=this.open();db.prepare('DELETE FROM passwords WHERE key=?').run(id);db.exec('PRAGMA wal_checkpoint(TRUNCATE)');}return true;}
 clearAll(){this.epoch++;this.memory.clear();if(this.existing()){const db=this.open();db.exec('DELETE FROM passwords; PRAGMA wal_checkpoint(TRUNCATE);');}return true;}
 async status(){const db=this.existing()?this.open():null;return{available:await this.available(),sessionCount:this.memory.size,rememberedCount:db?db.prepare('SELECT count(*) AS n FROM passwords').get().n:0};}
 close(){this.closed=true;this.epoch++;this.memory.clear();this.db?.close();this.db=null;}
}
module.exports={PdfPasswordVault,currentRevision,validPassword};
