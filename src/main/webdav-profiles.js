'use strict';
const native=require('node:fs'),path=require('node:path'),{DatabaseSync}=require('node:sqlite'),{randomUUID}=require('node:crypto');
const {baseUrl}=require('./webdav-transfer');
function remoteConfig(data){const protocol=String(data?.url||'').startsWith('sftp:')?'sftp':String(data?.url||'').startsWith('ftps:')?'ftps':'webdav';if(protocol==='ftps')return{url:require('./ftps-transfer').baseUrl(data.url).href};if(protocol==='sftp'){const s=require('./sftp-transfer');return{url:s.baseUrl(data.url).href,hostFingerprint:s.fingerprintValue(data.hostFingerprint)};}return{url:baseUrl(data?.url).href};}
const fail=message=>Error('WebDAV配置：'+message);
class WebDavProfiles{
 constructor(file,storage,platform=process.platform){this.file=file;this.storage=storage;this.platform=platform;this.db=null;this.closed=false;}
 async available(){try{const supported=this.storage?.isAsyncEncryptionAvailable?await this.storage.isAsyncEncryptionAvailable():this.storage?.isEncryptionAvailable();return Boolean(supported&&(this.platform!=='linux'||['gnome_libsecret','kwallet','kwallet5','kwallet6'].includes(this.storage.getSelectedStorageBackend?.())));}catch{return false;}}
 existing(){try{const st=native.lstatSync(this.file);if(!st.isFile()||st.isSymbolicLink())throw fail('本地凭据库不安全');return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}}
 open(create=false){
  if(this.closed)throw fail('凭据库已关闭');if(this.db)return this.db;if(!create&&!this.existing())return null;
  native.mkdirSync(path.dirname(this.file),{recursive:true,mode:0o700});this.existing();const db=new DatabaseSync(this.file);
  try{db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS profiles(id TEXT PRIMARY KEY,name TEXT NOT NULL,url TEXT NOT NULL,encrypted BLOB NOT NULL)");if(this.platform!=='win32')native.chmodSync(this.file,0o600);this.db=db;return db;}catch(e){db.close();throw e;}
 }
 async list(){const db=this.open();return{available:await this.available(),profiles:db?.prepare('SELECT id,name,url FROM profiles ORDER BY name,id').all()||[]};}
 async add(data){
  if(!await this.available())throw fail('无可靠的操作系统加密服务，不能保存远端凭据');
  const {name,username,password}=data||{},{url,hostFingerprint}=remoteConfig(data);
  if(typeof name!=='string'||!name.trim()||name.length>80||/[\x00-\x1f]/.test(name)||typeof username!=='string'||username.length>256||username.includes(':')||typeof password!=='string'||!password||password.length>1024||/[\r\n\0]/.test(username+password))throw fail('名称或凭据格式无效');
  if((hostFingerprint||url.startsWith('ftps:'))&&(!username||/[\x00-\x1f\x7f\xff]/.test(username+password)))throw fail('远端用户名或凭据格式无效');
  const id=randomUUID(),payload=JSON.stringify({username,password,...(hostFingerprint?{hostFingerprint}:{})}),encrypted=this.storage.encryptStringAsync?await this.storage.encryptStringAsync(payload):this.storage.encryptString(payload);
  if(!Buffer.isBuffer(encrypted)||!encrypted.length)throw fail('操作系统加密失败');const db=this.open(true);if(db.prepare('SELECT count(*) AS n FROM profiles').get().n>=32)throw fail('最多保存32个本地目标配置');
  db.prepare('INSERT INTO profiles VALUES(?,?,?,?)').run(id,name.trim(),url,encrypted);return this.list();
 }
 info(id){const row=this.open()?.prepare('SELECT id,name,url FROM profiles WHERE id=?').get(String(id));if(!row)throw fail('未选择或本机缺少对应目标，请重新配置');return row;}
 async credentials(id){
  if(!await this.available())throw fail('无法安全读取远端凭据');const db=this.open(),row=db?.prepare('SELECT * FROM profiles WHERE id=?').get(String(id));
  if(!row)throw fail('本机缺少对应远端目标');
  try{const old=Buffer.from(row.encrypted),decoded=this.storage.decryptStringAsync?await this.storage.decryptStringAsync(old):{result:this.storage.decryptString(old)},values=JSON.parse(decoded.result);
   if(decoded.shouldReEncrypt&&this.storage.encryptStringAsync){const next=await this.storage.encryptStringAsync(decoded.result);db.prepare('UPDATE profiles SET encrypted=? WHERE id=? AND encrypted=?').run(next,row.id,old);}
   return{id:row.id,name:row.name,url:row.url,username:values.username,password:values.password,...(values.hostFingerprint?{hostFingerprint:values.hostFingerprint}:{})};
  }catch{throw fail('无法解密本机远端凭据，请重新配置');}
 }
 delete(id){const db=this.open();if(db){db.prepare('DELETE FROM profiles WHERE id=?').run(String(id));db.exec('PRAGMA wal_checkpoint(TRUNCATE)');}return this.list();}
 close(){this.closed=true;this.db?.close();this.db=null;}
}
module.exports={WebDavProfiles};
