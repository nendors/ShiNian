'use strict';
const fs=require('node:fs'),path=require('node:path'),{DatabaseSync}=require('node:sqlite'),{randomUUID,createHash}=require('node:crypto');
const MAX_COUNT=32,MAX_BYTES=4*1024*1024*1024;
const fail=message=>Object.assign(Error('移动独立保管：'+message),{code:'MOVE_CUSTODY_CAPACITY'});
function plain(file){
 try{const s=fs.lstatSync(file,{bigint:true});if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1n||s.ino===0n)throw fail('保管容量登记不是独立普通文件');return s;}
 catch(error){if(error.code==='ENOENT')return null;throw error;}
}
function syncFolder(folder){if(process.platform==='win32')return;const fd=fs.openSync(folder,'r');try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function identity(st){return {device:String(st.dev),inode:String(st.ino)};}
function retainedSizeBound(folder,row,requireRegistration){
 const format=require('./recovery-format');if(!format.UUID.test(row.id)||!Number.isSafeInteger(row.bytes)||row.bytes<0||row.digest!=null&&!format.validFingerprint(row.digest))throw fail('保管预约编号或摘要无效，停止新移动');
 const registration=path.join(folder,row.id+'.json'),known=plain(registration);if(!known){if(requireRegistration)throw fail('已预约保管登记缺失，无法确认现存文件，停止新移动');return;}
 if(known.size>2n*1024n*1024n)throw fail('已预约的保管登记异常');
 const body=fs.readFileSync(registration,'utf8'),after=plain(registration);if(!after||known.dev!==after.dev||known.ino!==after.ino||known.size!==after.size||known.ctimeNs!==after.ctimeNs||known.mtimeNs!==after.mtimeNs)throw fail('保管登记在读取期间变化');
 if(row.digest&&createHash('sha256').update(body).digest('hex')!==row.digest)throw fail('已授权保管登记摘要不一致，停止新移动');
 const record=require('./recovery-format').validateRecord(JSON.parse(body),row.id);
 if(!require('./recovery-format').isCustodyRecord(record)||record.custodyBytes!==row.bytes)throw fail('已预约的保管登记与容量不一致');
 for(const file of new Set([record.staged,record.quarantined,record.custody].filter(Boolean))){
  const root=path.parse(file).root;let current=root;
  for(const part of ['',...path.relative(root,file).split(path.sep).filter(Boolean)]){
   if(part)current=path.join(current,part);
   let st;try{st=fs.lstatSync(current,{bigint:true});}catch(error){if(error.code==='ENOENT'){break;}throw fail('现存保管状态未知，停止新移动');}
   if(st.isSymbolicLink()||current!==file&&!st.isDirectory())throw fail('现存保管路径状态未知，停止新移动');
   if(current===file&&(!st.isFile()||st.nlink!==1n||st.size>BigInt(record.sourceProof.size)))throw fail('已有保管文件身份或大小超出预约，停止新移动，原件保留');
  }
 }
}
function checkUninitialized(folder){
 const names=fs.readdirSync(folder).filter(n=>n.endsWith('.json')&&require('./recovery-format').UUID.test(n.slice(0,-5)));
 if(names.length>10000)throw fail('旧登记过多，不能证明初始化容量安全');
 for(const name of names){
  const existing=path.join(folder,name),st=plain(existing);
  if(!st||st.size>2n*1024n*1024n)throw fail('旧登记存在异常，不能初始化容量');
  let record;try{record=require('./recovery-format').validateRecord(JSON.parse(fs.readFileSync(existing,'utf8')),name.slice(0,-5));}catch{throw fail('旧登记无法核验，不能初始化容量');}
  if(require('./recovery-format').isCustodyRecord(record))throw fail('仍存在独立保管登记但容量账本缺失，禁止重新初始化');
 }
}
function assertCapacityAvailable(folder,count,bytes){
 if(!Number.isSafeInteger(count)||count<1||count>MAX_COUNT||!Number.isSafeInteger(bytes)||bytes<0||bytes>MAX_BYTES)throw fail('整链预约超过容量上限，原件保留');
 let dir;try{dir=fs.lstatSync(folder,{bigint:true});}catch(error){if(error.code==='ENOENT')return;throw error;}
 if(!dir.isDirectory()||dir.isSymbolicLink())throw fail('保管登记目录不安全');
 const file=path.join(folder,'.move-custody-capacity.sqlite'),anchor=file+'.identity.json',proof=plain(file),marker=plain(anchor);
 for(const suffix of ['-wal','-shm','-journal'])plain(file+suffix);
 if(Boolean(proof)!==Boolean(marker)||marker&&marker.size>4096n)throw fail('容量登记身份缺失或未确认，禁止新移动');
 if(!proof){checkUninitialized(folder);return;}
 const same=(a,b)=>a&&b&&a.dev===b.dev&&a.ino===b.ino,exact=(a,b)=>same(a,b)&&a.size===b.size&&a.ctimeNs===b.ctimeNs&&a.mtimeNs===b.mtimeNs;
 const db=new DatabaseSync(file,{readOnly:true});
 try{
  db.exec('PRAGMA busy_timeout=5000; BEGIN');
  const saved=JSON.parse(fs.readFileSync(anchor,'utf8')),after=plain(anchor),ledger=db.prepare('SELECT id FROM identity').get();
  if(!exact(marker,after)||!ledger?.id||saved.id!==ledger.id||saved.device!==identity(proof).device||saved.inode!==identity(proof).inode)throw fail('容量登记已被替换');
  const rows=db.prepare('SELECT id,bytes,digest FROM reservations LIMIT ?').all(MAX_COUNT+1),used=rows.reduce((sum,row)=>sum+row.bytes,0),format=require('./recovery-format');
  if(rows.some(row=>!format.UUID.test(row.id)||!Number.isSafeInteger(row.bytes)||row.bytes<0||!format.validFingerprint(row.digest)))throw fail('整链预约含未认证的旧记录或无效摘要，原件保留');
  if(!Number.isSafeInteger(used)||used<0||rows.length+count>MAX_COUNT||used+bytes>MAX_BYTES)throw fail('整链已达保管容量上限（32项/4GiB预约），第一步前停止；现存保管文件不会自动删除');
  for(const row of rows)retainedSizeBound(folder,row,true);
  if(!same(proof,plain(file))||!exact(marker,plain(anchor)))throw fail('容量登记身份变化');
  db.exec('COMMIT');
 }finally{db.close();}
}
function reserveCustody(folder,id,bytes,registrationBody){
 if(!Number.isSafeInteger(bytes)||bytes<0||bytes>MAX_BYTES||!require('./recovery-format').UUID.test(id))throw fail('保管预计占用无效或超过上限，原件保留');
 const dir=fs.lstatSync(folder);if(!dir.isDirectory()||dir.isSymbolicLink())throw fail('保管登记目录不安全');
 const file=path.join(folder,'.move-custody-capacity.sqlite'),anchor=file+'.identity.json';
 let proof=plain(file),marker=plain(anchor),fresh=false;
 for(const suffix of ['-wal','-shm','-journal'])plain(file+suffix);
 if(marker&&marker.size>4096n)throw fail('容量身份登记超限');
 if(Boolean(proof)!==Boolean(marker))throw fail('容量登记身份缺失或未确认，禁止新移动');
 if(!proof){checkUninitialized(folder);const fd=fs.openSync(file,'wx',0o600);try{proof=fs.fstatSync(fd,{bigint:true});fresh=true;}finally{fs.closeSync(fd);}}
 const check=()=>{const current=plain(file);if(!current||current.dev!==proof.dev||current.ino!==proof.ino)throw fail('容量登记身份变化');};
 check();const db=new DatabaseSync(file);
 try{
  check();db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
  try{
   let ledger;
   if(fresh){db.exec('CREATE TABLE identity(id TEXT NOT NULL UNIQUE); CREATE TABLE reservations(id TEXT PRIMARY KEY,bytes INTEGER NOT NULL CHECK(bytes>=0),created TEXT NOT NULL,digest TEXT);');ledger=randomUUID();db.prepare('INSERT INTO identity VALUES(?)').run(ledger);db.exec('COMMIT');const fd=fs.openSync(anchor,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify({id:ledger,...identity(proof)}));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}syncFolder(folder);db.exec('BEGIN IMMEDIATE');check();}
   else{const row=db.prepare('SELECT id FROM identity').get(),saved=JSON.parse(fs.readFileSync(anchor,'utf8'));ledger=row?.id;if(!ledger||saved.id!==ledger||saved.device!==identity(proof).device||saved.inode!==identity(proof).inode)throw fail('容量登记已被替换');}
   if(!db.prepare('PRAGMA table_info(reservations)').all().some(c=>c.name==='digest'))db.exec('ALTER TABLE reservations ADD COLUMN digest TEXT');
   const used=db.prepare('SELECT count(*) AS count,coalesce(sum(bytes),0) AS bytes FROM reservations').get();
   if(used.count>MAX_COUNT||used.bytes>MAX_BYTES)throw fail('容量登记超限，停止新移动');
   for(const row of db.prepare('SELECT id,bytes,digest FROM reservations').all())retainedSizeBound(folder,row,typeof registrationBody==='string');
   if(used.count>=MAX_COUNT||used.bytes+bytes>MAX_BYTES)throw fail('已达保管容量上限（32项/4GiB预约），停止新移动；现存保管文件不会自动删除');
   db.prepare('INSERT INTO reservations(id,bytes,created,digest) VALUES(?,?,?,?)').run(id,bytes,new Date().toISOString(),typeof registrationBody==='string'?createHash('sha256').update(registrationBody).digest('hex'):null);
   if(typeof registrationBody==='string'){const record=require('./recovery-format').validateRecord(JSON.parse(registrationBody),id);if(!require('./recovery-format').isCustodyRecord(record)||record.custodyBytes!==bytes)throw fail('保管登记与预约不一致');const registration=path.join(folder,id+'.json'),fd=fs.openSync(registration,'wx',0o600);let before;try{fs.writeFileSync(fd,registrationBody);fs.fsyncSync(fd);before=fs.fstatSync(fd,{bigint:true});}finally{fs.closeSync(fd);}syncFolder(folder);const after=plain(registration);if(!after||before.dev!==after.dev||before.ino!==after.ino||before.size!==after.size||before.ctimeNs!==after.ctimeNs||before.mtimeNs!==after.mtimeNs)throw fail('保管登记持久化后身份变化');}
   check();db.exec('COMMIT');
   return {count:used.count+1,bytes:used.bytes+bytes,maxCount:MAX_COUNT,maxBytes:MAX_BYTES};
  }catch(error){try{db.exec('ROLLBACK');}catch{}throw error;}
 }finally{db.close();}
}
function bindHandoffIntent(folder,id,intentDigest){
 const format=require('./recovery-format'),file=path.join(folder,'.move-custody-capacity.sqlite'),anchor=file+'.identity.json',p=plain(file),a=plain(anchor);
 if(!format.UUID.test(id)||!p||!a||a.size>4096n||!format.validFingerprint(intentDigest))throw fail('移交意图账本未核验');
 const db=new DatabaseSync(file),hash=s=>createHash('sha256').update(s).digest('hex');
 function exactBody(name,max){const f=path.join(folder,name),before=plain(f);if(!before||before.size>BigInt(max))throw fail('保管意图文件缺失');const b=fs.readFileSync(f,'utf8'),after=plain(f);if(!after||before.dev!==after.dev||before.ino!==after.ino||before.ctimeNs!==after.ctimeNs||before.mtimeNs!==after.mtimeNs||before.size!==after.size)throw fail('保管意图文件已变化');return b;}
 try{
  db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
  const saved=JSON.parse(exactBody('.move-custody-capacity.sqlite.identity.json',4096)),ledger=db.prepare('SELECT id FROM identity').get(),row=db.prepare('SELECT bytes,digest FROM reservations WHERE id=?').get(id);
  const registration=exactBody(id+'.json',2*1024*1024),record=format.validateRecord(JSON.parse(registration),id),intent=exactBody(id+'.handoff-intent.json',64*1024),i=JSON.parse(intent);
  if(!row?.digest||row.digest!==hash(registration)||record.custodyVersion!==2||row.bytes!==record.custodyBytes||ledger?.id!==saved.id||saved.device!==identity(p).device||saved.inode!==identity(p).inode||hash(intent)!==intentDigest||i.id!==id||i.source!==record.custody||i.version!==1)throw fail('保管登记或意图摘要不匹配，禁止授权');
  db.exec('CREATE TABLE IF NOT EXISTS handoff_intents(id TEXT PRIMARY KEY,intent_digest TEXT NOT NULL)');
  db.prepare('INSERT INTO handoff_intents VALUES(?,?)').run(id,intentDigest);
  const current=plain(file);if(!current||current.dev!==p.dev||current.ino!==p.ino)throw fail('容量账本身份变化');
  db.exec('COMMIT');
 }catch(error){try{db.exec('ROLLBACK');}catch{}throw error;}finally{db.close();}
}
function checkHandoffIntent(folder,id,intentDigest){
 const file=path.join(folder,'.move-custody-capacity.sqlite'),anchor=file+'.identity.json',p=plain(file),a=plain(anchor);
 if(!p||!a||a.size>4096n)throw fail('缺少容量账本，禁止续办');
 const saved=JSON.parse(fs.readFileSync(anchor,'utf8')),db=new DatabaseSync(file,{readOnly:true});
 try{
  const ledger=db.prepare('SELECT id FROM identity').get();if(ledger?.id!==saved.id||saved.device!==identity(p).device||saved.inode!==identity(p).inode)throw fail('容量账本身份变化，禁止续办');
  let row;try{row=db.prepare('SELECT intent_digest FROM handoff_intents WHERE id=?').get(id);}catch{}
  if(row?.intent_digest!==intentDigest)throw fail('移交意图缺少持久授权或摘要不匹配，禁止续办');
 }finally{db.close();}
}
function releaseHandoff(folder,id,receiptDigest){
 const failClosed=message=>{throw fail(message);};
 const format=require('./recovery-format'),file=path.join(folder,'.move-custody-capacity.sqlite'),anchor=file+'.identity.json',proof=plain(file),marker=plain(anchor);
 if(!format.UUID.test(id)||!proof||!marker||marker.size>4096n||!/^[a-f0-9]{64}$/.test(receiptDigest))failClosed('移交账本或回执凭据未确认');
 const read=(p,max)=>{const before=plain(p);if(!before||before.size>BigInt(max))failClosed('移交登记不可核验');const body=fs.readFileSync(p,'utf8'),after=plain(p);if(!after||before.dev!==after.dev||before.ino!==after.ino||before.ctimeNs!==after.ctimeNs||before.mtimeNs!==after.mtimeNs||before.size!==after.size)failClosed('移交登记已变化');return body;};
 const hash=s=>createHash('sha256').update(s).digest('hex'),check=()=>{const current=plain(file);if(!current||current.dev!==proof.dev||current.ino!==proof.ino)failClosed('容量账本身份变化');};
 const db=new DatabaseSync(file);
 try{
  check();db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
  const saved=JSON.parse(read(anchor,4096)),ledger=db.prepare('SELECT id FROM identity').get();
  if(!ledger||saved.id!==ledger.id||saved.device!==identity(proof).device||saved.inode!==identity(proof).inode)failClosed('容量账本身份变化');
  const row=db.prepare('SELECT bytes,digest FROM reservations WHERE id=?').get(id);
  if(!row?.digest)failClosed('没有可核验的已授权预约');
  const body=read(path.join(folder,id+'.json'),2*1024*1024),record=format.validateRecord(JSON.parse(body),id);
  if(record.custodyVersion!==2||record.custodyBytes!==row.bytes||hash(body)!==row.digest)failClosed('原登记摘要不匹配');
  const intent=read(path.join(folder,id+'.handoff-intent.json'),64*1024),receipt=read(path.join(folder,id+'.handoff-receipt.json'),64*1024),i=JSON.parse(intent),r=JSON.parse(receipt);
  if(db.prepare('SELECT intent_digest FROM handoff_intents WHERE id=?').get(id)?.intent_digest!==hash(intent)||hash(receipt)!==receiptDigest||r.intentDigest!==hash(intent)||r.id!==id||i.id!==id||r.version!==1||i.version!==1||i.source!==record.custody||r.source!==i.source||r.target!==i.target||i.fingerprint!==r.fingerprint||!format.validFingerprint(r.fingerprint)||!format.absolute(r.target)||path.dirname(r.target)!==i.directory||!format.validProof(r.targetProof)||!format.validProof(i.sourceProof))failClosed('移交回执不匹配');
  const checkDir=(p,b)=>{const s=fs.lstatSync(p,{bigint:true});if(!s.isDirectory()||s.isSymbolicLink()||String(s.dev)!==b.devExact||String(s.ino)!==b.inoExact)failClosed('移交目录身份变化');};
  const verify=()=>{checkDir(path.dirname(r.source),i.sourceParent);checkDir(path.dirname(r.target),i.targetParent);if(plain(r.source))failClosed('保管原路径仍有文件');const t=plain(r.target),p=r.targetProof;if(!t||String(t.dev)!==p.devExact||String(t.ino)!==p.inoExact||String(t.size)!==p.sizeExact||String(t.mtimeNs)!==p.mtimeNsExact||String(t.ctimeNs)!==p.ctimeNsExact||p.devExact!==i.sourceProof.devExact||p.inoExact!==i.sourceProof.inoExact)failClosed('移交目标凭据变化');};
  verify();db.exec('CREATE TABLE IF NOT EXISTS handoffs(id TEXT PRIMARY KEY,bytes INTEGER NOT NULL,receipt_digest TEXT NOT NULL)');
  db.prepare('INSERT INTO handoffs VALUES(?,?,?)').run(id,row.bytes,receiptDigest);
  if(db.prepare('DELETE FROM reservations WHERE id=?').run(id).changes!==1)failClosed('预约状态变化');
  verify();check();db.exec('COMMIT');
 }catch(error){try{db.exec('ROLLBACK');}catch{}throw error;}finally{db.close();}
}
function checkHandoffAdmission(folder,id,record){
 const file=path.join(folder,'.move-custody-capacity.sqlite'),anchor=file+'.identity.json',p=plain(file),a=plain(anchor);
 if(!p||!a||a.size>4096n)throw fail('缺少可核验容量账本，禁止移交');
 const saved=JSON.parse(fs.readFileSync(anchor,'utf8')),db=new DatabaseSync(file,{readOnly:true});
 try{
  const ledger=db.prepare('SELECT id FROM identity').get(),row=db.prepare('SELECT bytes,digest FROM reservations WHERE id=?').get(id),registration=path.join(folder,id+'.json'),before=plain(registration);
  if(!before||before.size>2n*1024n*1024n||!row?.digest||ledger?.id!==saved.id||saved.device!==identity(p).device||saved.inode!==identity(p).inode||row.bytes!==record.custodyBytes)throw fail('保管预约未核验，禁止移交');
  const body=fs.readFileSync(registration,'utf8'),after=plain(registration);
  if(!after||before.ino!==after.ino||before.dev!==after.dev||before.ctimeNs!==after.ctimeNs||before.mtimeNs!==after.mtimeNs||before.size!==after.size||createHash('sha256').update(body).digest('hex')!==row.digest||JSON.stringify(JSON.parse(body))!==JSON.stringify(record))throw fail('保管登记摘要已变化，禁止移交');
 }finally{db.close();}
}
function partLedger(folder,id,role,intentDigest=null,receiptDigest=null,custodyVersion){
 const format=require('./recovery-format'),file=path.join(folder,'.move-custody-capacity.sqlite'),anchor=file+'.identity.json',p=plain(file),a=plain(anchor),hash=s=>createHash('sha256').update(s).digest('hex');
 if(!format.UUID.test(id)||!['custody','quarantined'].includes(role)||!p||!a||a.size>4096n)throw fail('多件保管账本无法核验');
 const read=(name,max)=>{const f=path.join(folder,name),before=plain(f);if(!before||before.size>BigInt(max))throw fail('多件凭据文件缺失');const b=fs.readFileSync(f,'utf8'),after=plain(f);if(!after||before.dev!==after.dev||before.ino!==after.ino||before.ctimeNs!==after.ctimeNs||before.mtimeNs!==after.mtimeNs||before.size!==after.size)throw fail('多件凭据文件变化');return b;};
 const write=intentDigest!==null,db=new DatabaseSync(file,{readOnly:!write});
 try{
  if(write)db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
  const saved=JSON.parse(read('.move-custody-capacity.sqlite.identity.json',4096)),identityRow=db.prepare('SELECT id FROM identity').get(),row=db.prepare('SELECT bytes,digest FROM reservations WHERE id=?').get(id),body=read(id+'.json',2*1024*1024),record=format.validateRecord(JSON.parse(body),id);
  if(!format.multipartCustody(record,custodyVersion)||identityRow?.id!==saved.id||saved.device!==identity(p).device||saved.inode!==identity(p).inode)throw fail('多件保管原登记或预约未核验');
  if(!row){if(write)throw fail('预约已无授权');const handoff=db.prepare('SELECT bytes,receipt_digest FROM handoffs WHERE id=?').get(id),total=read(id+'.handoff-total-receipt.json',64*1024),summary=JSON.parse(total).summary;if(handoff?.bytes!==record.custodyBytes||handoff.receipt_digest!==hash(total)||summary?.registrationDigest!==hash(body)||summary.custodyVersion!==custodyVersion)throw fail('总移交回执未核验');}
  else if(row.bytes!==record.custodyBytes||row.digest!==hash(body))throw fail('多件保管原登记或预约未核验');
  if(write)db.exec('CREATE TABLE IF NOT EXISTS handoff_parts(id TEXT NOT NULL, role TEXT NOT NULL,intent_digest TEXT NOT NULL,receipt_digest TEXT,PRIMARY KEY(id,role))');
  let old;try{old=db.prepare('SELECT intent_digest,receipt_digest FROM handoff_parts WHERE id=? AND role=?').get(id,role);}catch{}
  if(!write)return old||null;
  const intent=read(id+'.handoff-'+role+'-intent.json',64*1024),i=JSON.parse(intent);
  if(hash(intent)!==intentDigest||i.id!==id||i.role!==role||i.custodyVersion!==custodyVersion||i.source!==record[role]||i.version!==1||!format.validProof(i.sourceProof)||!format.validFingerprint(i.fingerprint)||!format.absolute(i.directory)||i.target!==path.join(i.directory,'ShiNian-retained-'+id+'-'+role)||role==='custody'&&i.historicalStatus!=='historical-content-matches'||role==='quarantined'&&!require('./safe-install').sameIdentity(i.sourceProof,format.multipartOriginalProof(record)))throw fail('多件移交意图不匹配');
  if(role==='quarantined'){const prior=db.prepare('SELECT intent_digest,receipt_digest FROM handoff_parts WHERE id=? AND role=?').get(id,'custody'),ci=read(id+'.handoff-custody-intent.json',64*1024),cr=read(id+'.handoff-custody-receipt.json',64*1024),c=JSON.parse(ci);if(prior?.intent_digest!==hash(ci)||prior?.receipt_digest!==hash(cr)||c.directory!==i.directory||c.custodyVersion!==custodyVersion||i.historicalStatus!==(i.fingerprint===c.fingerprint?'historical-content-matches':'current-bytes-only'))throw fail('前一件历史凭据或当前字节标记不匹配');}
  if(receiptDigest===null){
   if(old)throw fail('该项已有持久意图，不重复移动');
   db.prepare('INSERT INTO handoff_parts(id,role,intent_digest) VALUES(?,?,?)').run(id,role,intentDigest);
  }else{
   const receipt=read(id+'.handoff-'+role+'-receipt.json',64*1024),r=JSON.parse(receipt);
   if(!old||old.intent_digest!==intentDigest||old.receipt_digest||hash(receipt)!==receiptDigest||r.intentDigest!==intentDigest||r.id!==id||r.role!==role||r.custodyVersion!==custodyVersion||r.source!==i.source||r.target!==i.target||r.fingerprint!==i.fingerprint||r.historicalStatus!==i.historicalStatus)throw fail('多件移交回执不匹配');
   const verify=()=>{const t=plain(r.target),s=plain(r.source),tp=r.targetProof,sp=fs.lstatSync(path.dirname(r.source),{bigint:true}),dp=fs.lstatSync(path.dirname(r.target),{bigint:true});if(!sp.isDirectory()||sp.isSymbolicLink()||!dp.isDirectory()||dp.isSymbolicLink()||String(sp.dev)!==i.sourceParent.devExact||String(sp.ino)!==i.sourceParent.inoExact||String(dp.dev)!==i.targetParent.devExact||String(dp.ino)!==i.targetParent.inoExact||!format.validProof(tp)||s||!t||String(t.dev)!==tp.devExact||String(t.ino)!==tp.inoExact||String(t.size)!==tp.sizeExact||String(t.mtimeNs)!==tp.mtimeNsExact||String(t.ctimeNs)!==tp.ctimeNsExact||tp.devExact!==i.sourceProof.devExact||tp.inoExact!==i.sourceProof.inoExact)throw fail('多件移交文件或目录身份变化');};
   verify();if(db.prepare('UPDATE handoff_parts SET receipt_digest=? WHERE id=? AND role=? AND receipt_digest IS NULL').run(receiptDigest,id,role).changes!==1)throw fail('多件回执状态变化');verify();
  }
  const cur=plain(file);if(!cur||cur.dev!==p.dev||cur.ino!==p.ino)throw fail('容量账本身份变化');
  db.exec('COMMIT');return {intentDigest,receiptDigest};
 }catch(error){if(write)try{db.exec('ROLLBACK');}catch{}throw error;}finally{db.close();}
}
function releaseMultipartHandoff(folder,id,totalDigest,custodyVersion){
 const format=require('./recovery-format'),file=path.join(folder,'.move-custody-capacity.sqlite'),anchor=file+'.identity.json',p=plain(file),a=plain(anchor),hash=s=>createHash('sha256').update(s).digest('hex');
 if(!format.UUID.test(id)||!format.validFingerprint(totalDigest)||!p||!a||a.size>4096n)throw fail('总回执账本未核验');
 const read=(f,max)=>{const before=plain(f);if(!before||before.size>BigInt(max))throw fail('总回执凭据缺失');const body=fs.readFileSync(f,'utf8'),after=plain(f);if(!after||before.dev!==after.dev||before.ino!==after.ino||before.ctimeNs!==after.ctimeNs||before.mtimeNs!==after.mtimeNs||before.size!==after.size)throw fail('总回执凭据变化');return body;};
 const own=(n,max)=>read(path.join(folder,n),max),db=new DatabaseSync(file);
 try{
  db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
  const saved=JSON.parse(read(anchor,4096)),identityRow=db.prepare('SELECT id FROM identity').get(),row=db.prepare('SELECT bytes,digest FROM reservations WHERE id=?').get(id),body=own(id+'.json',2*1024*1024),record=format.validateRecord(JSON.parse(body),id);
  if(!format.multipartCustody(record,custodyVersion)||!row?.digest||row.bytes!==record.custodyBytes||row.digest!==hash(body)||identityRow?.id!==saved.id||saved.device!==identity(p).device||saved.inode!==identity(p).inode)throw fail('总保管原登记或预约未核验');
  const total=own(id+'.handoff-total-receipt.json',64*1024),r=JSON.parse(total),s=r.summary;
  if(hash(total)!==totalDigest||r.version!==1||s?.version!==1||s.id!==id||s.custodyVersion!==custodyVersion||s.registrationDigest!==row.digest||!format.validFingerprint(s.historyDigest)||s.root!==record.root||s.sourceRoot!==format.multipartRoot(record)||!format.absolute(s.directory)||!Array.isArray(s.parts)||s.parts.length!==2||s.parts[0].role!=='custody'||s.parts[1].role!=='quarantined')throw fail('总回执映射不匹配');
  function checkDir(dir,proof){const st=fs.lstatSync(dir,{bigint:true});if(!st.isDirectory()||st.isSymbolicLink()||String(st.dev)!==proof?.devExact||String(st.ino)!==proof?.inoExact)throw fail('总移交目录身份变化');}
  function targetProof(file,proof){const t=plain(file);if(!t||!format.validProof(proof)||String(t.dev)!==proof.devExact||String(t.ino)!==proof.inoExact||String(t.size)!==proof.sizeExact||String(t.mtimeNs)!==proof.mtimeNsExact||String(t.ctimeNs)!==proof.ctimeNsExact)throw fail('总移交目标身份或内容修订变化');}
  const verify=()=>{
   if(hash(own(id+'.handoff-total-receipt.json',64*1024))!==totalDigest||hash(own(id+'.json',2*1024*1024))!==row.digest||hash(own(id+'.jsonl',256*1024))!==s.historyDigest)throw fail('总回执、原登记或历史凭据变更');
   checkDir(record.root,s.rootProof);checkDir(format.multipartRoot(record),s.sourceRootProof);
   if(record.staged&&plain(record.staged)||plain(record.quarantined)||plain(record.custody)||custodyVersion!==4&&fs.readdirSync(format.multipartRoot(record)).length||JSON.stringify(fs.readdirSync(record.root).sort())!==JSON.stringify(['RECOVERY.json'])||!format.journalMatches(record,JSON.parse(read(record.journal,2*1024*1024))))throw fail('私有目录仍有负载或清单不匹配');
   for(const part of s.parts){
    const lr=db.prepare('SELECT intent_digest,receipt_digest FROM handoff_parts WHERE id=? AND role=?').get(id,part.role),ib=own(id+'.handoff-'+part.role+'-intent.json',64*1024),rb=own(id+'.handoff-'+part.role+'-receipt.json',64*1024),i=JSON.parse(ib),r=JSON.parse(rb);
    if(lr?.intent_digest!==part.intentDigest||lr?.receipt_digest!==part.receiptDigest||hash(ib)!==part.intentDigest||hash(rb)!==part.receiptDigest||i.id!==id||i.role!==part.role||i.custodyVersion!==custodyVersion||r.custodyVersion!==custodyVersion||i.source!==record[part.role]||i.source!==part.source||i.target!==part.target||i.directory!==s.directory||i.target!==path.join(s.directory,'ShiNian-retained-'+id+'-'+part.role)||r.intentDigest!==part.intentDigest||r.id!==id||r.role!==part.role||r.source!==i.source||r.target!==i.target||r.fingerprint!==part.fingerprint||i.fingerprint!==part.fingerprint||r.historicalStatus!==part.historicalStatus||i.historicalStatus!==part.historicalStatus||JSON.stringify(r.targetProof)!==JSON.stringify(part.targetProof)||JSON.stringify(i.sourceProof)!==JSON.stringify(part.sourceProof)||JSON.stringify(i.sourceParent)!==JSON.stringify(part.sourceParent)||JSON.stringify(i.targetParent)!==JSON.stringify(part.targetParent))throw fail('独立回执或意图不匹配');
    if(part.role==='quarantined'&&!require('./safe-install').sameIdentity(part.sourceProof,format.multipartOriginalProof(record))||part.historicalStatus!==(part.fingerprint===s.parts[0].fingerprint?'historical-content-matches':'current-bytes-only')||part.sourceProof.devExact!==part.targetProof.devExact||part.sourceProof.inoExact!==part.targetProof.inoExact||part.sourceParent.devExact!==s.sourceRootProof.devExact||part.sourceParent.inoExact!==s.sourceRootProof.inoExact)throw fail('双件历史分类或身份不匹配');
    checkDir(path.dirname(part.source),part.sourceParent);checkDir(path.dirname(part.target),part.targetParent);targetProof(part.target,part.targetProof);
   }
   if(s.parts[0].targetProof.devExact===s.parts[1].targetProof.devExact&&s.parts[0].targetProof.inoExact===s.parts[1].targetProof.inoExact||s.parts[0].targetParent.devExact!==s.parts[1].targetParent.devExact||s.parts[0].targetParent.inoExact!==s.parts[1].targetParent.inoExact)throw fail('双件不能共享inode或不同保留目录');
   const cur=plain(file);if(!cur||cur.dev!==p.dev||cur.ino!==p.ino)throw fail('容量账本身份变化');
  };
  verify();db.exec('CREATE TABLE IF NOT EXISTS handoffs(id TEXT PRIMARY KEY,bytes INTEGER NOT NULL,receipt_digest TEXT NOT NULL)');
  db.prepare('INSERT INTO handoffs VALUES(?,?,?)').run(id,row.bytes,totalDigest);
  if(db.prepare('DELETE FROM reservations WHERE id=?').run(id).changes!==1)throw fail('总预约状态变化');
  verify();db.exec('COMMIT');
 }catch(error){try{db.exec('ROLLBACK');}catch{}throw error;}finally{db.close();}
}
function handoffStatus(folder,id,digest){
 const file=path.join(folder,'.move-custody-capacity.sqlite'),anchor=file+'.identity.json';let db;
 try{const p=plain(file),a=plain(anchor);if(!p||!a||a.size>4096n)return 'unknown';const saved=JSON.parse(fs.readFileSync(anchor,'utf8'));db=new DatabaseSync(file,{readOnly:true});const ledger=db.prepare('SELECT id FROM identity').get();
  if(ledger?.id!==saved.id||saved.device!==identity(p).device||saved.inode!==identity(p).inode)return 'unknown';
  if(db.prepare('SELECT 1 FROM reservations WHERE id=?').get(id))return 'retained';
  return db.prepare('SELECT receipt_digest FROM handoffs WHERE id=?').get(id)?.receipt_digest===digest?'released':'unknown';
 }catch{return 'unknown';}finally{db?.close();}
}
module.exports={assertCapacityAvailable,reserveCustody,releaseHandoff,checkHandoffAdmission,bindHandoffIntent,checkHandoffIntent,partLedger,releaseMultipartHandoff,handoffStatus,MAX_COUNT,MAX_BYTES};
