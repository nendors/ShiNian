'use strict';
// Conservative read-only Windows app residual review. No uninstall commands,
// service/process changes, shared ProgramData, recursion or automatic deletion.
const native=require('node:fs'),fs=require('node:fs/promises'),path=require('node:path'),{DatabaseSync}=require('node:sqlite'),{createHash,randomUUID}=require('node:crypto'),{spawn}=require('node:child_process'),{lstatExact}=require('./exact-stat'),{sameIdentity,hasExactIdentity}=require('./safe-install'),{samePath}=require('../shared/path-key'),{checkedParent,recheck}=require('./verified-copy');
const {validBundleId,probeMac}=require('./mac-app-sweep'),os=require('node:os');
const LIMIT=2000,MAX_OUTPUT=4*1024*1024;
const fail=message=>Object.assign(Error('应用残留检查：'+message),{code:'APP_SWEEP_UNAVAILABLE'});
const SCRIPT=String.raw`
$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.Encoding]::UTF8
$paths=@(
 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'
)
$rows=New-Object System.Collections.ArrayList;$complete=$true
foreach($root in $paths){
 if(-not (Test-Path -LiteralPath $root)){continue}
 try{
  foreach($key in Get-ChildItem -LiteralPath $root -ErrorAction Stop){
   if($rows.Count -ge 2000){$complete=$false;break}
   try{
    $p=Get-ItemProperty -LiteralPath $key.PSPath -ErrorAction Stop
    if(-not $p.DisplayName -or $p.SystemComponent -eq 1 -or $p.ParentKeyName -or $p.ReleaseType -in @('Security Update','Update','Hotfix','Update Rollup')){continue}
    $name=[string]$p.DisplayName;$pub=[string]$p.Publisher;$entry=[string]$key.PSChildName
    if($name.Length -gt 256 -or $pub.Length -gt 256 -or $entry.Length -gt 512){$complete=$false;continue}
    [void]$rows.Add(@{key=$root+'|'+$entry;name=$name;publisher=$pub})
   }catch{$complete=$false}
  }
 }catch{$complete=$false}
}
@{complete=$complete;apps=@($rows)}|ConvertTo-Json -Depth 4 -Compress
`;
const hash=s=>createHash('sha256').update(s).digest('hex');
const text=s=>typeof s==='string'?s.normalize('NFC').trim():'';
function normalizeInventory(raw){
 if(!raw||typeof raw.complete!=='boolean'||!Array.isArray(raw.apps)||raw.apps.length>LIMIT)throw fail('注册表清单格式无效');
 let complete=raw.complete;const byId=new Map();
 for(const row of raw.apps){
  const name=text(row?.name),publisher=text(row?.publisher),key=text(row?.key);
  if(!name||name.length>256||publisher.length>256||!key||key.length>1024||/[\x00-\x1f\x7f]/.test(name+publisher+key)){complete=false;continue;}
  const id=hash(key.toLowerCase());const prior=byId.get(id);if(prior&&(prior.name!==name||prior.publisher!==publisher)){complete=false;continue;}
  byId.set(id,{id,name,publisher});
 }
 const diagnostics={};for(const key of ['rootsUnavailable','unsafeRoot','systemAliases','localAliases','unknownAliases','aliasChanged','aliasOutsideRoot','aliasNested','aliasUnverifiedTarget','nonDirectoryBundles','unreadableBundles','changedRoots','budgetExceeded','ignoredIds','duplicateIds']){
  const v=raw.diagnostics?.[key];if(Number.isSafeInteger(v)&&v>=0&&v<=LIMIT+1)diagnostics[key]=v;
 }
 return{complete,apps:[...byId.values()],...(Object.keys(diagnostics).length?{diagnostics}:{})};
}
function canonicalName(value){return text(value).toLocaleLowerCase().replace(/\s+v?\d+(?:\.\d+){1,5}(?:\s*\([^)]*\))?$/,'').trim();}
function missingApps(previous,current){if(!current.complete)throw fail('当前注册表清单不完整，禁止推断卸载');const ids=new Set(current.apps.map(a=>a.id)),names=new Set(current.apps.map(a=>canonicalName(a.name)));return previous.filter(a=>!ids.has(a.id)&&!names.has(canonicalName(a.name)));}
const BLOCK=new Set(['windows','microsoft','programs','packages','system','system32','programdata','temp','cache','local','roaming','appdata','common files','shared','default','users','google','mozilla','adobe']);
function safeLeaf(s){const v=text(s);if(!v||v.length>120||v==='.'||v==='..'||/[<>:"/\\|?*\x00-\x1f\x7f]/.test(v)||/[. ]$/.test(v)||/^\./.test(v)||/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(v)||BLOCK.has(v.toLowerCase()))return null;return v;}
async function exactDirectory(file){
 try{const st=await lstatExact(file);if(!st.isDirectory()||st.isSymbolicLink()||!hasExactIdentity(st)||!samePath(await fs.realpath(file),file))return null;return st;}catch{return null;}
}
async function canonicalRoot(root){try{const parents=await checkedParent(path.join(root,'_')),original=await lstatExact(root),resolved=await fs.realpath(root),actual=await exactDirectory(resolved);if(!original.isDirectory()||original.isSymbolicLink()||!actual||!sameIdentity(original,actual))return null;await recheck(parents);return resolved;}catch{return null;}}
async function candidatesFor(app,roots){
 const leaf=safeLeaf(app.name);if(!leaf)return[];const vendor=safeLeaf(app.publisher),result=[];
 for(const originalRoot of roots){if(!path.isAbsolute(originalRoot))continue;const root=await canonicalRoot(originalRoot);if(!root)continue;
  const paths=[path.join(root,leaf)];if(vendor&&vendor.toLowerCase()!==leaf.toLowerCase()){const vendorPath=path.join(root,vendor);if(await exactDirectory(vendorPath))paths.push(path.join(vendorPath,leaf));}
  for(const file of paths){const st=await exactDirectory(file);if(st)result.push({file,identity:{kind:'directory',devExact:st.devExact,inoExact:st.inoExact,birthtimeNsExact:st.birthtimeNsExact},name:app.name,publisher:app.publisher,modified:new Date(st.mtimeMs).toISOString()});}
 }
 return result;
}
async function candidatesForMac(app,roots){
 if(!validBundleId(app.publisher))return[];
 const result=[];
 for(const originalRoot of roots){
  if(!path.isAbsolute(originalRoot))continue;const root=await canonicalRoot(originalRoot);if(!root)continue;
  const leaf=app.publisher+(path.basename(root)==='Saved Application State'?'.savedState':'');
  const file=path.join(root,leaf),st=await exactDirectory(file);
  if(st)result.push({file,identity:{kind:'directory',devExact:st.devExact,inoExact:st.inoExact,birthtimeNsExact:st.birthtimeNsExact},name:app.name,publisher:app.publisher,modified:new Date(st.mtimeMs).toISOString()});
 }
 return result;
}
function probeWindows(){
 const binary=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
 return new Promise((resolve,reject)=>{const child=spawn(binary,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(SCRIPT,'utf16le').toString('base64')],{windowsHide:true,stdio:['ignore','pipe','ignore']});let bytes=0,parts=[],stopped=false;const timer=setTimeout(()=>{stopped=true;child.kill();},20000);
 child.stdout.on('data',chunk=>{bytes+=chunk.length;if(bytes>MAX_OUTPUT){stopped=true;child.kill();return;}parts.push(chunk);});child.once('error',()=>{clearTimeout(timer);reject(fail('无法查询本机卸载登记'));});child.once('close',code=>{clearTimeout(timer);if(stopped||code){reject(fail('卸载登记读取失败或超时'));return;}try{resolve(normalizeInventory(JSON.parse(Buffer.concat(parts).toString('utf8').replace(/^\uFEFF/,''))));}catch{reject(fail('本机卸载登记格式无效'));}});});
}
class AppSweepReview{
 constructor(file,{platform=process.platform,probe,roots,appRoots}={}){this.file=file;this.platform=platform;this.probe=probe||(platform==='darwin'?async()=>normalizeInventory(await probeMac({roots:appRoots})):probeWindows);this.roots=[...new Set(roots||(platform==='darwin'?['Caches','Application Support','Saved Application State'].map(d=>path.join(os.homedir(),'Library',d)):[process.env.LOCALAPPDATA,process.env.APPDATA].filter(Boolean)))];this.tokens=new Map();}
 open(write=false){let exists=false;try{const st=native.lstatSync(this.file);if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1)throw fail('清单数据库路径不安全');exists=true;}catch(e){if(e.code!=='ENOENT')throw e;}if(!exists&&!write)return null;if(write)native.mkdirSync(path.dirname(this.file),{recursive:true,mode:0o700});const db=new DatabaseSync(this.file,{readOnly:!write});if(write){db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS known_apps(id TEXT PRIMARY KEY,name TEXT NOT NULL,publisher TEXT NOT NULL,last_seen TEXT NOT NULL)');if(this.platform!=='win32')native.chmodSync(this.file,0o600);}return db;}
 async capture(){this.tokens.clear();if(!['win32','darwin'].includes(this.platform))return{supported:false};const current=await this.probe();if(!current.complete)throw fail('当前卸载登记不完整，不保存基线');const db=this.open(true),now=new Date().toISOString();try{db.exec('BEGIN IMMEDIATE');const stmt=db.prepare('INSERT INTO known_apps VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,publisher=excluded.publisher,last_seen=excluded.last_seen');for(const a of current.apps)stmt.run(a.id,a.name,a.publisher,now);db.exec('COMMIT');return{supported:true,currentCount:current.apps.length,knownCount:db.prepare('SELECT COUNT(*) AS n FROM known_apps').get().n,capturedAt:now};}catch(e){try{db.exec('ROLLBACK');}catch{}throw e;}finally{db.close();}}
 async review(){this.tokens.clear();if(!['win32','darwin'].includes(this.platform))return{supported:false,reason:'当前仅提供Windows卸载登记及macOS直接应用目录的只读检查。'};const current=await this.probe(),db=this.open();let previous=[];if(db)try{previous=db.prepare('SELECT id,name,publisher,last_seen FROM known_apps ORDER BY name,id LIMIT 10001').all();}finally{db.close();}
  if(!current.complete||previous.length>10000)return{supported:true,complete:false,currentCount:current.apps.length,knownCount:previous.length,candidates:[],...(current.diagnostics?{diagnostics:current.diagnostics}:{}),reason:'应用登记或历史规模不完整，不推断残留。'};
  const absent=missingApps(previous,current),results=[];let bounded=false;outer:for(const a of absent){for(const row of await (this.platform==='darwin'?candidatesForMac(a,this.roots):candidatesFor(a,this.roots))){if(results.length>=500){bounded=true;break outer;}if(results.some(x=>samePath(x.file,row.file)))continue;const token=randomUUID();this.tokens.set(token,{...row,app:a,expires:Date.now()+300000});results.push({token,name:row.name,publisher:row.publisher,file:row.file,modified:row.modified,lastSeen:a.last_seen});}}
  return{supported:true,complete:!bounded,currentCount:current.apps.length,knownCount:previous.length,missingCount:absent.length,candidates:results,reason:this.platform==='darwin'?(db?'仅比较 /Applications 与用户 Applications 的直接App包；精确Bundle ID用户目录是人工核对候选，不证明已卸载或可删除。':'尚未记录本机App包基线。先记录当前直接应用目录，未来再比较。'):(db?'仅显示曾有卸载登记、当前无同名登记的精确用户目录候选；不是确认已卸载或可以删除。':'尚未记录本机应用基线。先记录当前正式卸载登记，未来再比较。')};
 }
 async assertCandidate(token){
  const row=this.tokens.get(String(token));if(!row||row.expires<Date.now())throw fail('候选已过期，请重新检查');
  const current=await this.probe();if(!missingApps([row.app],current).length)throw fail('应用已重新出现或有同名版本，保留目录');
  const candidates=await (this.platform==='darwin'?candidatesForMac(row.app,this.roots):candidatesFor(row.app,this.roots));
  const match=candidates.find(x=>samePath(x.file,row.file)&&sameIdentity(x.identity,row.identity)&&x.identity.birthtimeNsExact===row.identity.birthtimeNsExact);
  if(!match)throw fail('候选身份或归属已变化，请重新检查');
  return {file:row.file,identity:row.identity,name:row.name,publisher:row.publisher};
 }
 async locate(token){const row=this.tokens.get(String(token));if(!row||row.expires<Date.now())throw fail('候选已过期，请重新检查');const current=await exactDirectory(row.file);if(!current||!sameIdentity(row.identity,current)||current.birthtimeNsExact!==row.identity.birthtimeNsExact)throw fail('候选身份发生变化，请重新检查');return row.file;}
}
module.exports={normalizeInventory,missingApps,safeLeaf,candidatesFor,candidatesForMac,AppSweepReview};
