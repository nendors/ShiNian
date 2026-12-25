const {DatabaseSync}=require('node:sqlite');
const {signature}=require('../shared/file-signature');
function encode(entry){const stat=entry.stat;return JSON.stringify({path:entry.path,isDirectory:entry.isDirectory,write:entry.write,stat:{dev:stat.dev,ino:stat.ino,devExact:stat.devExact,inoExact:stat.inoExact,sizeExact:stat.sizeExact,mtimeNsExact:stat.mtimeNsExact,ctimeNsExact:stat.ctimeNsExact,birthtimeNsExact:stat.birthtimeNsExact,size:stat.size,mode:stat.mode,mtimeMs:stat.mtimeMs,ctimeMs:stat.ctimeMs,birthtimeMs:stat.birthtimeMs,atimeMs:stat.atimeMs,fileType:stat.isDirectory()?'directory':'file'}});}
function decode(value){const entry=JSON.parse(value);for(const key of ['atime','mtime','ctime','birthtime'])entry.stat[key]=new Date(Math.round(entry.stat[key+'Ms']));entry.stat.isDirectory=()=>entry.stat.fileType==='directory';entry.stat.isFile=()=>entry.stat.fileType==='file';return entry;}
class EntryStore{
  constructor(file){this.file=file;this.db=null;this.pending=[];this.length=0;}
  ensure(){if(this.db)return;this.db=new DatabaseSync(this.file);this.db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS entries(position INTEGER PRIMARY KEY,file TEXT UNIQUE,stamp TEXT,data TEXT)');this.insert=this.db.prepare('INSERT INTO entries VALUES(?,?,?,?)');this.update=this.db.prepare('UPDATE entries SET stamp=?,data=? WHERE file=?');}
  push(entry){this.pending.push({position:this.length++,entry});if(this.pending.length>=256)this.flush();}
  flush(){if(!this.pending.length)return;this.ensure();this.db.exec('BEGIN');try{for(const {position,entry}of this.pending)this.insert.run(position,entry.path,signature(entry.stat),encode(entry));this.db.exec('COMMIT');this.pending=[];}catch(error){this.db.exec('ROLLBACK');throw error;}}
  replace(entry){this.flush();this.ensure();this.update.run(signature(entry.stat),encode(entry),entry.path);}
  replaceBatch(entries){if(!entries.length)return;this.flush();this.ensure();this.db.exec('BEGIN');try{for(const entry of entries)this.update.run(signature(entry.stat),encode(entry),entry.path);this.db.exec('COMMIT');}catch(error){this.db.exec('ROLLBACK');throw error;}}
  *iterate(reverse=false){this.flush();this.ensure();try{for(const row of this.db.prepare(`SELECT data FROM entries ORDER BY position ${reverse?'DESC':'ASC'}`).iterate())yield decode(row.data);}finally{this.deactivate();}}
  [Symbol.iterator](){return this.iterate();}
  get token(){this.flush();return{manifest:this.file,size:this.length};}
  deactivate(){this.flush();this.db?.close();this.db=null;this.insert=null;this.update=null;}
  close(){this.deactivate();}
}
class DiskSnapshot{
  constructor(token){this.token=token;this.size=token.size;this.db=null;}
  get(file){if(!this.db){this.db=new DatabaseSync(this.token.manifest,{readOnly:true});this.select=this.db.prepare('SELECT stamp FROM entries WHERE file=?');}return this.select.get(file)?.stamp;}
  close(){this.db?.close();this.db=null;this.select=null;}
}
module.exports={EntryStore,DiskSnapshot};
