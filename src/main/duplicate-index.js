const fs = require('./exact-stat').fs;
const { watch } = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { inside } = require('./organizer');
const {signature}=require('../shared/file-signature');
const {pathKey}=require('../shared/path-key');
const {hasRecoveryPath,isRecoveryName,isGraphPath,isGraphName}=require('./temporary-files');
const {syncPrivateName}=require('./sync-protection');
// A separator-terminated, binary-sortable prefix isolates one archive subtree.
// Normalize case exactly as the platform path comparison does (Windows).
function scopeBounds(root){const key=pathKey(root),prefix=key.endsWith(path.sep)?key:key+path.sep;return[key,prefix,prefix.slice(0,-1)+String.fromCharCode(path.sep.charCodeAt(0)+1)];}
const {readStream}=require('./io-watchdog');
function changed(file){const error=new Error(`文件在核验期间发生变化：${file}`);error.code='FILE_CHANGED';error.path=file;return error;}
const fileError=error=>['FILE_CHANGED','FILE_TIMEOUT','ENOENT','ENOTDIR','EBUSY','EPERM','EACCES','EAGAIN','ETIMEDOUT'].includes(error.code);
class DuplicateIndex {
  constructor(file, progress = () => {}, {cacheLimit=10000,maxRoots=64} = {}) {
    this.file = file.replace(/\.json$/,'.sqlite'); this.legacyFile=this.file.replace(/\.sqlite$/,'.json'); this.progress = progress; this.records = new Map(); this.roots = new Map(); this.closed = false; this.dirtyRecords=new Set();this.db=null;
    this.cacheLimit=cacheLimit;
    this.maxRoots=Math.max(1,maxRoots);
  }
  async load() {
    if(this.db)return;
    this.db=new DatabaseSync(this.file);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS files (file TEXT PRIMARY KEY, size INTEGER NOT NULL, stamp TEXT NOT NULL, partial TEXT, full TEXT,directory TEXT NOT NULL DEFAULT '', scope_key TEXT NOT NULL DEFAULT ''); CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY,value TEXT);");
    const columns=this.db.prepare('PRAGMA table_info(files)').all().map(column=>column.name);
    if(!columns.includes('directory'))this.db.exec("ALTER TABLE files ADD COLUMN directory TEXT NOT NULL DEFAULT ''");
    if(!columns.includes('scope_key'))this.db.exec("ALTER TABLE files ADD COLUMN scope_key TEXT NOT NULL DEFAULT ''");
    this.db.function('parent_directory',file=>path.dirname(file));this.db.function('scope_path',file=>pathKey(file));
    this.db.exec("UPDATE files SET directory=parent_directory(file) WHERE directory=''; UPDATE files SET scope_key=scope_path(file) WHERE scope_key=''; CREATE INDEX IF NOT EXISTS files_directory_size ON files(directory,size); CREATE INDEX IF NOT EXISTS files_scope ON files(scope_key); CREATE INDEX IF NOT EXISTS files_size_scope ON files(size,scope_key);");
    this.upsert=this.db.prepare('INSERT INTO files(file,size,stamp,partial,full,directory,scope_key) VALUES(?,?,?,?,?,?,?) ON CONFLICT(file) DO UPDATE SET size=excluded.size,stamp=excluded.stamp,partial=excluded.partial,full=excluded.full,directory=excluded.directory,scope_key=excluded.scope_key');
    this.remove=this.db.prepare('DELETE FROM files WHERE file=?');
    this.selectRecord=this.db.prepare('SELECT * FROM files WHERE file=?');
    this.selectScopedFiles=this.db.prepare('SELECT file FROM files WHERE scope_key>=? AND scope_key<? UNION ALL SELECT file FROM files WHERE scope_key=? AND scope_key<?');
    this.selectScopedBySize=this.db.prepare('SELECT * FROM files WHERE size=? AND scope_key>=? AND scope_key<? UNION ALL SELECT * FROM files WHERE size=? AND scope_key=? AND scope_key<?');
    this.db.exec('PRAGMA temp_store=FILE; CREATE TEMP TABLE scan_seen(file TEXT PRIMARY KEY)');this.seenInsert=this.db.prepare('INSERT OR IGNORE INTO scan_seen VALUES(?)');this.seenGet=this.db.prepare('SELECT 1 FROM scan_seen WHERE file=?');
    // Reconciliation is an indexed anti-join, not a JS array of every stale cache row.
    this.deleteUnseen=this.db.prepare('DELETE FROM files WHERE (scope_key>=? AND scope_key<? OR scope_key=?) AND NOT EXISTS(SELECT 1 FROM scan_seen WHERE scan_seen.file=files.file)');
    this.deleteSubtree=this.db.prepare('DELETE FROM files WHERE scope_key>=? AND scope_key<? OR scope_key=?');
    this.deleteDescendants=this.db.prepare('DELETE FROM files WHERE scope_key>=? AND scope_key<? AND scope_key<>?');
    if(!this.db.prepare('SELECT value FROM metadata WHERE key=?').get('json-imported')){
      try{const data=JSON.parse(await fs.readFile(this.legacyFile,'utf8'));if(data.version===1)for(const [file,record]of data.records){if(!this.selectRecord.get(file)){this.records.set(file,record);this.dirtyRecords.add(file);}}}
      catch(e){if(e.code!=='ENOENT')this.progress('旧索引缓存无法导入，将按需重新建立');}
      await this.persist();this.db.prepare('INSERT OR REPLACE INTO metadata VALUES(?,?)').run('json-imported','1');
    }
  }
  async persist() {
    if(!this.db)await this.load();
    if(!this.dirtyRecords.size){this.trimCache();return;}
    this.db.exec('BEGIN IMMEDIATE');
    try{for(const file of this.dirtyRecords){const r=this.records.get(file);if(r)this.upsert.run(file,r.size,r.stamp,r.partial||null,r.full||null,path.dirname(file),pathKey(file));else this.remove.run(file);}this.db.exec('COMMIT');this.dirtyRecords.clear();this.trimCache();}
    catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  trimCache(){if(this.records.size<=this.cacheLimit)return;for(const file of this.records.keys()){if(!this.dirtyRecords.has(file))this.records.delete(file);if(this.records.size<=this.cacheLimit)break;}}
  record(file){let record=this.records.get(file);if(!record&&!this.dirtyRecords.has(file))record=this.selectRecord?.get(file);if(record){this.records.delete(file);this.records.set(file,record);this.trimCache();}return record;}
  async inspect(file,knownStat=null) {
    if(hasRecoveryPath(file)||isGraphPath(file))return null;
    const s = knownStat||await fs.lstat(file);
    if (!s.isFile()) return null;
    const stamp = signature(s), old = this.record(file);
    const record = old?.stamp === stamp ? old : { file, size: s.size, stamp };
    if(record!==old)this.dirtyRecords.add(file);
    this.records.set(file, record); return record;
  }
  invalidate(file){this.records.delete(file);this.dirtyRecords.add(file);for(const [root,state]of this.roots)if(inside(root,file))state.dirty=true;}
  async walk(root, visit, visitDirectory = null) {
    if(isGraphPath(root)){const error=changed(root);error.message='目录含图谱，保留整个来源';throw error;}
    if(hasRecoveryPath(root)){const error=changed(root);error.message='文件夹含未恢复的拾年内部暂存文件，请先检查恢复记录';throw error;}
    const s = await fs.lstat(root);
    if (s.isSymbolicLink()) return;
    if (s.isFile()) { await visit(root,s); return; }
    if (!s.isDirectory()) return;
    if(visitDirectory)await visitDirectory(root,s);
    const dir = await fs.opendir(root);
    for await (const entry of dir) {
      const child=path.join(root,entry.name);
      if(isRecoveryName(entry.name)||syncPrivateName(entry.name)){const error=changed(child);error.message='文件夹含未恢复的拾年内部暂存文件，请先检查恢复记录';throw error;}
      if(!entry.isSymbolicLink())await this.walk(child,visit,visitDirectory);
    }
  }
  forgetCached(root,onlyDescendants=false,unseen=false){
    const [key,lower]=scopeBounds(root);
    for(const file of this.records.keys()){
      const current=pathKey(file);
      if((current===key?!onlyDescendants:current.startsWith(lower))&&(!unseen||!this.seenGet.get(file))){this.records.delete(file);this.dirtyRecords.delete(file);}
    }
  }
  async scanScope(scope, root){
    this.db.exec('DELETE FROM scan_seen');let scanned=0;
    try { await this.walkTarget(scope, async file=>{await this.inspect(file);this.seenInsert.run(file);scanned++;if(scanned%1000===0){await this.persist();this.progress(`目标目录已校准 ${scanned} 个文件`,{phase:'indexing',source:scope,processed:scanned,total:null});}},root); }
    catch(e) { if(e.code!=='ENOENT'||pathKey(e.path||'')!==pathKey(scope))throw e; }
    await this.persist();
    const [key,lower,upper]=scopeBounds(scope);
    this.deleteUnseen.run(lower,upper,key);
    this.forgetCached(scope,false,true);
  }
  async reconcile(root, state) {
    this.progress('正在校准当前目标目录索引…',{phase:'indexing',source:root,processed:0,total:null});
    const overflow=state.overflow||0;
    await this.scanScope(root,root);
    state.lastScan=Date.now();state.dirty=(state.overflow||0)!==overflow;
  }
  removeScope(scope,onlyDescendants=false){
    const [key,lower,upper]=scopeBounds(scope);
    // Read only affected persisted keys; do not sweep the entire memory cache
    // or flush all unrelated dirty records once for every single watcher event.
    const discard=file=>{if(!onlyDescendants||pathKey(file)!==key){this.records.delete(file);this.dirtyRecords.delete(file);}};
    for(const row of this.selectScopedFiles.iterate(lower,upper,key,lower))discard(row.file);
    for(const file of this.dirtyRecords){const current=pathKey(file);if(current===key||current.startsWith(lower))discard(file);}
    if(onlyDescendants)this.deleteDescendants.run(lower,upper,key);
    else this.deleteSubtree.run(lower,upper,key);
  }
  async update(root, state, changed) {
    // A watcher may report a child after its parent has been deleted, replaced by
    // a non-directory or become a symlink. Never walk through such an ancestor.
    if(!inside(root,changed))return;
    if(hasRecoveryPath(changed)||isGraphPath(changed)){this.removeScope(changed);return;}
    const parents=[];let parent=path.dirname(changed);
    while(pathKey(parent)!==pathKey(changed)&&inside(root,parent)){parents.push(parent);if(pathKey(parent)===pathKey(root))break;parent=path.dirname(parent);}
    try {
      for(const ancestor of parents.reverse()){
        try{const stat=await fs.lstat(ancestor);if(!stat.isDirectory()){if(stat.isFile()){await this.inspect(ancestor,stat);this.removeScope(ancestor,true);}else this.removeScope(ancestor);return;}}
        catch(e){if(e.code==='ENOENT'||e.code==='ENOTDIR'){await this.removeScope(ancestor);return;}throw e;}
      }
      let stat;
      try{stat=await fs.lstat(changed);}catch(e){if(e.code==='ENOENT'||e.code==='ENOTDIR'){await this.removeScope(changed);return;}throw e;}
      if(stat.isDirectory())await this.scanScope(changed,root);
      else if(stat.isFile()){await this.inspect(changed,stat);await this.removeScope(changed,true);}
      else await this.removeScope(changed);
    } catch(e) {state.dirty=true;throw e;}
  }
  async targetFiles(root,returnFiles=true) {
    root=path.resolve(root);let state=this.roots.get(root);
    if(!state){
      while(this.roots.size>=this.maxRoots){const oldest=this.roots.keys().next().value;this.roots.get(oldest).watcher?.close();this.roots.delete(oldest);}
      state={pending:new Set(),dirty:true,lastScan:0,watcher:null};this.roots.set(root,state);
    }
    this.roots.delete(root);this.roots.set(root,state);
    if(!state.watcher){
      try {
        const recursiveWatch=process.platform==='win32'||process.platform==='darwin'||process.platform==='linux';
        state.watcher=watch(root,{recursive:recursiveWatch},(_,name)=>{if(!name||state.pending.size>=1000){state.dirty=true;state.overflow=(state.overflow||0)+1;state.pending.clear();return;}const changed=path.resolve(root,String(name));if(inside(root,changed))state.pending.add(changed);});
        state.dirty=true;
        state.watcher.on('error',()=>{state.dirty=true;state.watcher?.close();state.watcher=null;});
        state.watcher.unref();
      } catch(e) { if(e.code!=='ENOENT')state.dirty=true; }
    }
    // Reconcile once per session (including changes made while the app was closed),
    // then occasionally reconcile metadata to recover from lost watcher events.
    if(state.dirty||!state.watcher||Date.now()-state.lastScan>300000)await this.reconcile(root,state);
    const pending=[...state.pending];state.pending.clear();
    const keys=new Set(pending.map(pathKey));
    for(const changed of pending){
      let ancestor=path.dirname(changed),covered=false;
      while(inside(root,ancestor)&&pathKey(ancestor)!==pathKey(changed)){
        if(keys.has(pathKey(ancestor))){covered=true;break;}if(pathKey(ancestor)===pathKey(root))break;ancestor=path.dirname(ancestor);
      }
      if(!covered)await this.update(root,state,changed);
    }
    await this.persist();
    if(!returnFiles)return null;
    const [key,lower,upper]=scopeBounds(root),files=[];for(const row of this.selectScopedFiles.iterate(lower,upper,key,lower))if(inside(root,row.file)&&!hasRecoveryPath(row.file)&&!isGraphPath(row.file))files.push(row.file);
    return files;
  }
  async walkTarget(file,visit,root){
    if(hasRecoveryPath(file)||isGraphPath(file))return;
    const stat=await fs.lstat(file);if(stat.isSymbolicLink())return;if(stat.isFile()){await visit(file);return;}
    if(!stat.isDirectory()||!inside(root,file))return;
    let batch=[];const flush=async()=>{const results=await Promise.allSettled(batch.map(visit));batch=[];const failed=results.find(result=>result.status==='rejected');if(failed)throw failed.reason;};
    for await(const entry of await fs.opendir(file)){
      if(entry.isSymbolicLink()||isRecoveryName(entry.name)||isGraphName(entry.name)||syncPrivateName(entry.name))continue;
      const child=path.join(file,entry.name);
      if(entry.isDirectory()){await flush();await this.walkTarget(child,visit,root);}
      else if(entry.isFile()){batch.push(child);if(batch.length>=16)await flush();}
    }
    if(batch.length)await flush();
  }
  async hash(file, partial, expectedStamp) {
    const record=await this.inspect(file);if(!record||expectedStamp&&record.stamp!==expectedStamp){this.invalidate(file);throw changed(file);}
    const key=partial?'partial':'full';if(record[key])return record[key];
    // For files up to the head limit, the head already is the full content.
    // Still inspect the current file stamp above before reusing.
    const other=partial?'full':'partial';if(record.size<=4096&&record[other]){record[key]=record[other];this.dirtyRecords.add(file);return record[key];}
    this.progress(`正在${partial?'头部':'全量'}核验：${path.basename(file)}`,{phase:'verification',source:file,bytesRead:0,bytesTotal:partial?Math.min(record.size,4096):record.size});
    const h=createHash('sha256');
    let bytesRead=0;for await(const chunk of readStream(file,partial?{start:0,end:4095}:{})){h.update(chunk);bytesRead+=chunk.length;if(!partial)this.progress(`正在全量核验：${path.basename(file)}`,{phase:'verification',source:file,bytesRead,bytesTotal:record.size});}
    if(signature(await fs.lstat(file))!==record.stamp){this.invalidate(file);throw changed(file);}
    record[key]=h.digest('hex');if(record.size<=4096)record[other]=record[key];this.dirtyRecords.add(file);return record[key];
  }
  async check(items,prepared=new Map()){const issues=[],snapshots=new Map(prepared);const groups=await this.find(items,(source,file,error)=>issues.push({source,file,reason:error.message,code:error.code}),snapshots);return{groups,issues,snapshots};}
  async verifySource(source,snapshot){
    if(!snapshot)throw changed(source);let seen=0;
    const report=file=>{if(++seen%100===0)this.progress('正在复核来源元数据…',{phase:'verification',source:file,processed:seen,total:snapshot.size});};
    await this.walk(source,async(file,stat)=>{report(file);if(signature(stat)!==snapshot.get(file))throw changed(file);},async(dir,stat)=>{report(dir);if(signature(stat)!==snapshot.get(dir))throw changed(dir);});
    if(seen!==snapshot.size)throw changed(source);
  }
  async find(items, onIssue = null, snapshots = new Map()) {
    await this.load();
    const incoming=new Map(),incomingScopes=new Map(), all=new Set(), roots=new Set(),sizesByRoot=new Map(),ownersByScopeSize=new Map();let inspected=0;
    const report=(source,file,error)=>{if(!fileError(error))throw error;this.invalidate(file);if(!onIssue)throw error;onIssue(source,file,error);};
    for(const item of items.filter(x=>x.target&&!x.error&&!x.skipped)){
      if(++inspected%100===0)this.progress('正在核对本批来源…',{phase:'verification',source:item.source,processed:inspected,total:items.length});
      const prepared=snapshots.has(item.source),snapshot=snapshots.get(item.source)||new Map();snapshots.set(item.source,snapshot);
      let directory=false,sourceStat;
      try{if(hasRecoveryPath(item.source))throw changed(item.source);sourceStat=await fs.lstat(item.source);directory=sourceStat.isDirectory();}catch(error){report(item.source,error.path||item.source,error);continue;}
      if(directory){
        // Directory metadata is only used to protect whole-folder migration;
        // child contents never enter duplicate matching or content hashing here.
        if(!prepared)try{await this.walk(item.source,async(file,stat)=>snapshot.set(file,signature(stat)),async(dir,stat)=>snapshot.set(dir,signature(stat)));}catch(error){report(item.source,error.path||item.source,error);}
        continue;
      }
      try{const file=item.source,record=await this.inspect(file,sourceStat);if(!record)throw changed(file);if(!prepared)snapshot.set(file,record.stamp);incoming.set(file,item.source);const root=path.resolve(item.archiveRoot||path.dirname(item.target));incomingScopes.set(file,root);if(!sizesByRoot.has(root))sizesByRoot.set(root,new Set());sizesByRoot.get(root).add(record.size);const sizeKey=root+'\0'+record.size;if(!ownersByScopeSize.has(sizeKey))ownersByScopeSize.set(sizeKey,new Set());ownersByScopeSize.get(sizeKey).add(item.source);all.add(file);roots.add(root);}
      catch(error){report(item.source,error.path||item.source,error);}
    }
    const activeRoots=[...roots];
    for(const root of activeRoots){try{
      await this.targetFiles(root,false);await this.persist();
    }catch(error){for(const item of items.filter(item=>item.target&&path.resolve(item.archiveRoot||path.dirname(item.target))===root))report(item.source,error.path||root,error);}}
    const scopedCandidates=new Map(),fresh=new Map(),parents=new Map();
    for(const [root,scopeSizes]of sizesByRoot){
      const [key,lower,upper]=scopeBounds(root),candidates=new Set(),indexed=new Map();scopedCandidates.set(root,candidates);
      for(const size of scopeSizes)for(const row of this.selectScopedBySize.iterate(size,lower,upper,size,key,lower)){
        if(!inside(root,row.file)||incoming.has(row.file)||hasRecoveryPath(row.file)||isGraphPath(row.file))continue;
        indexed.set(row.file,row.size);
      }
      for(const [file,indexedSize]of indexed){
        try{
          // A watcher event is an optimization, not a current-file proof. Take
          // a fresh target metadata observation *before* forming hash groups.
          // A previous resize is not a failed verification: if now a different
          // size, update the index and skip that group; if later changed while
          // hashing, expectedStamp still fails closed as before.
          const chain=[];let parent=path.dirname(file);
          while(inside(root,parent)){chain.push(parent);if(pathKey(parent)===pathKey(root))break;parent=path.dirname(parent);}
          for(const ancestor of chain.reverse()){
            const ancestorKey=pathKey(ancestor);
            if(!parents.has(ancestorKey))parents.set(ancestorKey,(await fs.lstat(ancestor)).isDirectory());
            if(!parents.get(ancestorKey))throw changed(file);
          }
          let record=fresh.get(file);
          if(!record){record=await this.inspect(file);if(!record)throw changed(file);fresh.set(file,record);}
          if(scopeSizes.has(record.size)){all.add(file);candidates.add(file);}
          if(this.dirtyRecords.size>=1000)await this.persist();
        }catch(error){
          // Missing or unreadable candidate is still a failed verification.
          // Only defer the sources whose original candidate group is affected.
          for(const owner of ownersByScopeSize.get(root+'\0'+indexedSize)||[])report(owner,file,error);
        }
      }
    }
    const expected=new Map([...all].map(file=>[file,this.record(file)?.stamp]));for(const [file,source]of incoming)expected.set(file,snapshots.get(source)?.get(file)||expected.get(file));
    const hashCandidate=async(file,partial,candidates)=>{
      try{const result=await this.hash(file,partial,expected.get(file));if(this.dirtyRecords.size>=1000)await this.persist();return result;}
      catch(error){const owners=incoming.has(file)?[incoming.get(file)]:[...new Set(candidates.filter(f=>incoming.has(f)).map(f=>incoming.get(f)))];for(const owner of owners)report(owner,file,error);return null;}
    };
    const sizes=new Map();
    const addToSizeGroup=(root,file)=>{
      const r=this.record(file);if(!r)return;
      const key=`${root}\0${r.size}`;
      const group=sizes.get(key)||{size:r.size,files:new Set()};
      group.files.add(file);sizes.set(key,group);
    };
    for(const [file,root]of incomingScopes)addToSizeGroup(root,file);
    for(const [root,candidates]of scopedCandidates)for(const file of candidates)addToSizeGroup(root,file);
    const groups=[];let hits=0,computed=0;
    for(const {size,files:fileSet}of sizes.values()){
      const files=[...fileSet];
      if(files.length<2||!files.some(f=>incoming.has(f)))continue;
      const partials=new Map();
      for(const file of files){if(this.record(file)?.partial)hits++;else computed++;const key=await hashCandidate(file,true,files);if(key===null)continue;const group=partials.get(key)||[];group.push(file);partials.set(key,group);}
      for(const candidates of partials.values()){
        if(candidates.length<2||!candidates.some(f=>incoming.has(f)))continue;
        this.progress(`正在全量核验 ${candidates.length} 个候选文件…`);
        const hashes=new Map();for(const file of candidates){if(this.record(file)?.full)hits++;else computed++;const hash=await hashCandidate(file,false,candidates);if(hash===null)continue;const group=hashes.get(hash)||[];group.push(file);hashes.set(hash,group);}
        for(const [hash,duplicates]of hashes)if(duplicates.length>1&&duplicates.some(f=>incoming.has(f)))groups.push({hash,size,files:duplicates.map(file=>({file,source:incoming.get(file)||null,stamp:expected.get(file)}))});
      }
    }
    await this.persist();this.progress(`重复核验完成：${groups.length} 组，复用 ${hits} 次哈希，新算 ${computed} 次`);
    return groups;
  }
  close(){this.closed=true;for(const state of this.roots.values())state.watcher?.close();if(this.db){this.db.close();this.db=null;}}
}
module.exports={DuplicateIndex,signature};
