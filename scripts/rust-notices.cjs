'use strict';
// Exact Cargo source-archive / notice evidence for the actual Canvas SBOM.
// This is a notice integrity gate, not a legal opinion or reproducible build.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const hash=(b,algo='sha256')=>createHash(algo).update(b).digest('hex');
const checked=(dir,name,size,sha,max=4*1024*1024)=>{
 if(!/^canvas-1\.1\.1-(?:Cargo\.lock|rust-notices\.txt)$/.test(name)||!Number.isSafeInteger(size)||size<1||size>max||!/^[a-f0-9]{64}$/.test(sha))throw Error('Unsafe Rust notice manifest file');
 const file=path.join(dir,name),st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||st.size!==size)throw Error('Rust notice file size mismatch: '+name);
 const b=fs.readFileSync(file);if(hash(b)!==sha)throw Error('Rust notice file checksum mismatch: '+name);return b;
};
function lockPackages(text){
 const map=new Map();
 for(const block of text.split(/^\[\[package\]\][ \t]*$/m).slice(1)){
  const val=key=>new RegExp('^'+key+' = "([^"\\n]+)"$','m').exec(block)?.[1],name=val('name'),version=val('version'),source=val('source'),checksum=val('checksum');
  if(!name||!version)throw Error('Malformed pinned Cargo.lock');
  if(source?.startsWith('registry+')){const key=name+'@'+version;if(map.has(key)||!/^[a-f0-9]{64}$/.test(checksum||''))throw Error('Ambiguous Cargo registry checksum');map.set(key,checksum);}
 }
 return map;
}
function verifyRustNotices(project,sboms){
 const dir=path.join(project,'licenses'),manifestFile=path.join(dir,'canvas-1.1.1-rust-notices.json'),st=fs.lstatSync(manifestFile);
 if(!st.isFile()||st.isSymbolicLink()||st.size>2*1024*1024)throw Error('Unsafe Rust notice manifest');
 const m=JSON.parse(fs.readFileSync(manifestFile,'utf8'));
 if(m.format!=='shinian-canvas-registry-notices-v1'||m.canvasCommit!=='4627c0f8ddec93d8b25f2e24e6d7055a23b92691'||m.canvasVersion!=='1.1.1'||m.cargoLock.gitBlob!=='732db35f95589123f53e4786e5a904d510319d8e'||m.registryArchiveBase!=='https://static.crates.io/crates/'||m.registryComponents?.length!==123)throw Error('Unexpected Rust notice pin set');
 const lock=checked(dir,m.cargoLock.file,m.cargoLock.bytes,m.cargoLock.sha256),bundle=checked(dir,m.bundle.file,m.bundle.bytes,m.bundle.sha256),packages=lockPackages(lock.toString('utf8'));
 if(createHash('sha1').update('blob '+lock.length+'\0').update(lock).digest('hex')!==m.cargoLock.gitBlob)throw Error('Exact upstream Cargo.lock Git blob changed');
 const segments=new Map();let end=0;
 for(const n of m.bundle.segments||[]){
  if(!/^[a-f0-9]{64}$/.test(n.sha256)||segments.has(n.sha256)||!Number.isSafeInteger(n.offset)||!Number.isSafeInteger(n.bytes)||n.offset<end||n.bytes<1||n.offset+n.bytes>bundle.length)throw Error('Unsafe Rust notice segment');
  const data=bundle.subarray(n.offset,n.offset+n.bytes);if(hash(data)!==n.sha256)throw Error('Original Rust notice byte mismatch');segments.set(n.sha256,data);end=n.offset+n.bytes;
 }
 const recorded=new Map(),referenced=new Set();
 for(const row of m.registryComponents){
  const key=row.name+'@'+row.version;
  if(!/^[a-zA-Z0-9_-]{1,100}$/.test(row.name)||!/^\d[\w.+-]{1,80}$/.test(row.version)||recorded.has(key)||packages.get(key)!==row.sha256||!Number.isSafeInteger(row.archiveBytes)||row.archiveBytes<1||row.archiveBytes>20000000||typeof row.registryLicense!=='string'||!row.notices?.length)throw Error('Rust registry source provenance mismatch: '+key);
  const sbomLicense=(row.sbomLicense||[]).map(x=>x.expression||x.license?.id||x.license?.name).filter(Boolean).join(' ; ')||null;
  if(sbomLicense&&sbomLicense!==row.registryLicense)throw Error('Rust package and SBOM license declarations differ: '+key);
  for(const n of row.notices){
   if(typeof n.path!=='string'||n.path.length>500||/[\x00-\x1f]/.test(n.path)||!segments.has(n.sha256)||segments.get(n.sha256).length!==n.bytes||!['registry-archive','crate-vcs-root','registry-source-header','previously-verified-mpl-text'].includes(n.source))throw Error('Unverified Rust notice reference: '+key);
   if(n.source==='crate-vcs-root'){const b=segments.get(n.sha256);if(!/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/blob\/[a-f0-9]{40}\/LICENSE$/.test(n.url)||!n.url.includes('/blob/'+n.revision+'/')||createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex')!==n.gitBlob)throw Error('Crate VCS notice proof mismatch: '+key);}
   referenced.add(n.sha256);
  }
  recorded.set(key,sbomLicense);
 }
 if(referenced.size!==segments.size)throw Error('Unreferenced Rust notice segment');
 const excluded=['canvas@0.1.0','skia-fontations@0.0.0'];if(JSON.stringify(m.workspaceComponentsExcluded)!==JSON.stringify(excluded))throw Error('Rust workspace component scope changed');
 if(!Array.isArray(sboms)||!sboms.length)throw Error('Actual canvas SBOM required');
 for(const rows of sboms){
  const actual=new Map();for(const row of rows.filter(x=>x.purl?.startsWith('pkg:cargo/'))){const key=row.name+'@'+row.version;if(actual.has(key))throw Error('Duplicate actual Rust component');actual.set(key,row.declared);}
  if(actual.size!==recorded.size+excluded.length||excluded.some(key=>!actual.has(key)))throw Error('Actual Rust SBOM component coverage changed');
  for(const [key,declared] of recorded)if(!actual.has(key)||actual.get(key)!==declared)throw Error('Actual Rust SBOM pin changed: '+key);
 }
 return {manifestFile,bundleFile:path.join(dir,m.bundle.file),components:recorded.size,segments:segments.size};
}
module.exports={verifyRustNotices,lockPackages};
