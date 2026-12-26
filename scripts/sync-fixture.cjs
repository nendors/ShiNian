#!/usr/bin/env node
'use strict';
// Deliberate, offline, synthetic fixtures only. No real-user file discovery,
// no client configuration, no network, no auto cleanup, no overwrite.
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {hasSyncPrivatePath,protectionContains}=require('../src/main/sync-protection');
const {syncRoots}=require('../src/main/cloud-files');
const constants=require('node:fs').constants;
const ID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const schema='shinian-isolated-sync-fixture-v1',hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const fail=m=>Error('隔离同步验收：'+m);
function absolute(p){if(typeof p!=='string'||!path.isAbsolute(p)||path.resolve(p)!==p||p===path.parse(p).root||/[\x00-\x1f]/.test(p)||process.platform==='win32'&&p.startsWith('\\\\'))throw fail('必须指定明确的普通本机绝对路径，不接受磁盘根或UNC');if(hasSyncPrivatePath(p))throw fail('不允许访问客户端内部工作目录');return p;}
function proof(s){return {dev:String(s.dev),ino:String(s.ino),mtime:String(s.mtimeNs),ctime:String(s.ctimeNs),birth:String(s.birthtimeNs),size:String(s.size),links:String(s.nlink),kind:s.isDirectory()?'directory':s.isFile()?'file':'other'};}
function stableId(a,b){return a.dev===b.dev&&a.ino!=='0'&&a.ino===b.ino&&a.birth===b.birth&&a.kind===b.kind;}
function sameRevision(a,b){return stableId(a,b)&&a.size===b.size&&a.mtime===b.mtime&&a.ctime===b.ctime&&a.links===b.links;}
async function directoryChain(dir){
 absolute(dir);let current=path.parse(dir).root;const chain=[];
 for(const part of ['',...path.relative(current,dir).split(path.sep).filter(Boolean)]){if(part)current=path.join(current,part);const s=await fs.lstat(current,{bigint:true});if(!s.isDirectory()||s.isSymbolicLink()||s.ino===0n||s.birthtimeNs<=0n)throw fail('目录路径包含链接或不可靠节点');chain.push({file:current,proof:proof(s)});}
 return chain;
}
async function recheck(chain){for(const p of chain){const st=await fs.lstat(p.file,{bigint:true});if(st.isSymbolicLink()||!stableId(p.proof,proof(st)))throw fail('目录身份变化，停止');}}
function material(id){
 if(!ID.test(id))throw fail('无效的测试编号');
 const dataA=Buffer.from('ShiNian isolated synthetic fixture\n'+id+'\ncontent A\n','utf8'),dataB=Buffer.from('ShiNian isolated synthetic fixture\n'+id+'\ncontent B\n','utf8');
 return [{name:'shinian-'+id+'-a.txt',data:dataA},{name:'shinian-'+id+'-b.txt',data:dataB},{name:'shinian-'+id+'-duplicate.txt',data:dataA}];
}
function expected(id){return {schema,id,files:material(id).map(x=>({name:x.name,bytes:x.data.length,sha256:hash(x.data)}))};}
async function localAttrs(files){
 if(process.platform!=='win32')return;
 const {readAttributes,isStrictUnknown,isOnlineOnly}=require('../src/main/cloud-files');
 const a=await readAttributes(files,{recursiveDirectories:false,timeoutMs:5000});if(a.length!==files.length||a.some(n=>isStrictUnknown(n)||isOnlineOnly(n)))throw fail('仅在线、重解析或无法核验本机状态；不读取正文，先在客户端核对');
}
async function exclusiveFile(file,bytes){const h=await fs.open(file,'wx',0o600);try{await h.writeFile(bytes);await h.sync();}finally{await h.close();}}
async function prepare(parent,{confirmed=false}={}){
 if(confirmed!==true)throw fail('仅在你确认的非同步本机目录创建合成源 (--confirm-non-sync)');
 const parents=await directoryChain(parent);if(syncRoots().some(root=>protectionContains(root,parent)||protectionContains(parent,root)))throw fail('已知同步根内或其祖先不能创建测试源');await localAttrs(parents.map(x=>x.file));await recheck(parents);
 const id=crypto.randomUUID(),root=path.join(parent,'shinian-sync-fixture-'+id),source=path.join(root,'source'),manifest=path.join(root,'manifest.json');
 await fs.mkdir(root,{mode:0o700});await fs.mkdir(source,{mode:0o700});const chain=await directoryChain(source);
 for(const item of material(id)){await recheck(parents);await recheck(chain);await exclusiveFile(path.join(source,item.name),item.data);}
 await recheck(chain);await exclusiveFile(manifest,Buffer.from(JSON.stringify(expected(id),null,2)+'\n','utf8'));await recheck(parents);
 return {id,source,manifest,suggestedTargetFolder:'shinian-sync-target-'+id,suggestedArchiveSubfolder:'shinian-fixture',onlySynthetic:true,cleanupAutomatic:false};
}
async function readKnown(file,max,chain){
 const before=await fs.lstat(file,{bigint:true});if(!before.isFile()||before.isSymbolicLink()||before.ino===0n||before.nlink!==1n||before.birthtimeNs<=0n||before.size>BigInt(max)||before.size<0n)throw fail('文件不是可核验的小型普通文件');
 await localAttrs([...chain.map(x=>x.file),file]);await recheck(chain);
 const h=await fs.open(file,constants.O_RDONLY|(process.platform==='win32'?0:(constants.O_NOFOLLOW||0)));try{
  const opened=await h.stat({bigint:true});if(!sameRevision(proof(before),proof(opened)))throw fail('文件身份变化，停止');
  const size=Number(opened.size),buf=Buffer.alloc(size);let got=0;while(got<size){const {bytesRead}=await h.read(buf,got,size-got,got);if(!bytesRead)break;got+=bytesRead;}
  const afterHandle=await h.stat({bigint:true}),afterPath=await fs.lstat(file,{bigint:true});await recheck(chain);
  if(got!==size||!sameRevision(proof(opened),proof(afterHandle))||!sameRevision(proof(opened),proof(afterPath))||afterPath.isSymbolicLink())throw fail('文件核验期间变化，停止');
  return buf;
 }finally{await h.close();}
}
async function readManifest(file){
 absolute(file);if(path.basename(file)!=='manifest.json'||!/^shinian-sync-fixture-[0-9a-f-]{36}$/.test(path.basename(path.dirname(file))))throw fail('请指定生成的隔离目录中的 manifest.json 清单');const chain=await directoryChain(path.dirname(file)),buf=await readKnown(file,16384,chain);let raw;try{raw=JSON.parse(buf.toString('utf8'));}catch{throw fail('测试清单格式无效');}
 if(!raw||raw.schema!==schema||typeof raw.id!=='string'||!ID.test(raw.id))throw fail('不是本工具合成测试清单');
 if(path.basename(path.dirname(file))!=='shinian-sync-fixture-'+raw.id)throw fail('清单目录与测试编号不符');const original=expected(raw.id);if(JSON.stringify(raw)!==JSON.stringify(original))throw fail('测试清单与固定合成内容不符，不接受自定义路径或散列');return original;
}
async function verify(folder,manifestFile,{confirmed=false}={}){
 if(confirmed!==true)throw fail('请先在客户端确认测试文件已本地可用，且仅检查隔离夹 (--confirm-local)');
 const manifest=await readManifest(manifestFile),chain=await directoryChain(folder);const targetName='shinian-sync-target-'+manifest.id,sourceMatch=path.basename(folder)==='source'&&path.basename(path.dirname(folder))==='shinian-sync-fixture-'+manifest.id,archiveMatch=path.basename(folder)==='shinian-fixture'&&path.basename(path.dirname(folder))===targetName;if(!sourceMatch&&!archiveMatch&&path.basename(folder)!==targetName)throw fail('仅允许生成的 source 或精确测试编号的目标隔离目录及固定 shinian-fixture 子目录');await localAttrs(chain.map(x=>x.file));const rows=[];
 for(const item of manifest.files){const file=path.join(folder,item.name);await recheck(chain);try{
  const data=await readKnown(file,4096,chain),actualHash=hash(data);rows.push({name:item.name,status:data.length===item.bytes&&actualHash===item.sha256?'verified':'differs',actualBytes:data.length,actualSha256:actualHash});
 }catch(e){rows.push({name:item.name,status:e.code==='ENOENT'?'missing':'unverified',reason:e.code==='ENOENT'?'尚未发现该合成文件':e.message});}}
 await recheck(chain);
 return {schema,id:manifest.id,verified:rows.every(r=>r.status==='verified'),rows,readOnly:true,localResidency:process.platform==='win32'?'Windows direct attributes':'operator-confirmed; not a native placeholder proof',remoteStatus:'not inferred: run independently on the second device and confirm actual client state',checkedAt:new Date().toISOString()};
}
function parse(argv){const [action,...rest]=argv;const opts={};for(let i=0;i<rest.length;i++){const k=rest[i];if(k==='--confirm-local'||k==='--confirm-non-sync'){if(opts[k])throw fail('重复选项');opts[k]=true;continue;}if(!['--parent','--folder','--manifest'].includes(k)||opts[k]!==undefined||i+1>=rest.length)throw fail('参数无效');opts[k]=rest[++i];}return{action,opts};}
async function main(argv){const {action,opts}=parse(argv);if(action==='prepare'&&Object.keys(opts).every(x=>['--parent','--confirm-non-sync'].includes(x)))return prepare(opts['--parent'],{confirmed:opts['--confirm-non-sync']});if(action==='verify'&&Object.keys(opts).every(x=>['--folder','--manifest','--confirm-local'].includes(x)))return verify(opts['--folder'],opts['--manifest'],{confirmed:opts['--confirm-local']});throw fail('用法：prepare --parent <非同步绝对目录> --confirm-non-sync；verify --folder <隔离本机/另一设备目录> --manifest <清单绝对路径> --confirm-local');}
if(require.main===module)main(process.argv.slice(2)).then(result=>{console.log(JSON.stringify(result,null,2));if(result.verified===false)process.exitCode=2;}).catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={prepare,verify,expected,main};
