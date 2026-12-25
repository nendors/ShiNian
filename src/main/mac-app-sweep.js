'use strict';
// Read only explicit local Applications roots, direct bundles and bounded
// Info.plist. Never launch apps, inspect user documents, recurse, or delete.
const fs=require('node:fs/promises'),{constants}=require('node:fs'),path=require('node:path'),os=require('node:os'),{spawn}=require('node:child_process');
const {lstatExact,handleStatExact}=require('./exact-stat'),{sameIdentity,sameRevision}=require('./safe-install'),{checkedParent,recheck}=require('./verified-copy');
const MAX_BUNDLES=2000,MAX_PLIST=1024*1024,ID=/^[a-zA-Z0-9][a-zA-Z0-9-]*(?:\.[a-zA-Z0-9][a-zA-Z0-9-]*)+$/;
const validBundleId=id=>typeof id==='string'&&id.length<=200&&ID.test(id)&&id.split('.').length>=3&&!/^com\.apple(?:\.|$)/i.test(id);
function extractBundleId(bytes){
 return new Promise((resolve,reject)=>{
  const child=spawn('/usr/bin/plutil',['-extract','CFBundleIdentifier','raw','-o','-','-'],{stdio:['pipe','pipe','ignore']});
  let result='',settled=false;const finish=(e,v)=>{if(settled)return;settled=true;clearTimeout(timer);e?reject(e):resolve(v);};
  const timer=setTimeout(()=>{child.kill();finish(Error('应用标识读取超时'));},3000);
  child.on('error',()=>finish(Error('应用标识读取失败')));
  child.stdout.on('data',chunk=>{if(settled)return;if(result.length+chunk.length>1024){child.kill();finish(Error('应用标识输出过长'));return;}result+=chunk.toString('utf8');});
  child.on('close',code=>{if(code!==0)finish(Error('无有效应用标识'));else finish(null,result.trim());});
  child.stdin.on('error',()=>{child.kill();finish(Error('应用标识输入失败'));});child.stdin.end(bytes);
 });
}
async function bundleId(dir,extract=extractBundleId){
 const p=path.join(dir,'Contents','Info.plist'),parents=await checkedParent(p),before=await lstatExact(p);
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.size<=0||before.size>MAX_PLIST)throw Error('应用清单不可安全读取');
 const h=await fs.open(p,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{if(!sameRevision(before,await handleStatExact(h)))throw Error('应用清单已变化');
  const b=Buffer.alloc(before.size+1);let got=0;while(got<b.length){const r=await h.read(b,got,b.length-got,got);if(!r.bytesRead)break;got+=r.bytesRead;}
  if(got!==before.size||!sameRevision(before,await handleStatExact(h))||!sameRevision(before,await lstatExact(p)))throw Error('应用清单已变化');await recheck(parents);
  const payload=b.subarray(0,got);if(payload.subarray(0,8).toString('ascii')!=='bplist00'){const xml=new TextDecoder('utf-8',{fatal:true}).decode(payload);const doctypes=xml.match(/<!DOCTYPE[^>]*>/gi)||[];if(!/^\s*(?:<\?xml\b|<plist\b)/i.test(xml)||/<!ENTITY|<!DOCTYPE[^>]*\[/i.test(xml)||doctypes.length>1||doctypes.some(x=>!/^<!DOCTYPE\s+plist\s+PUBLIC\s+["']-\/\/Apple(?: Computer)?\/\/DTD PLIST 1\.0\/\/EN["']\s+["']https?:\/\/www\.apple\.com\/DTDs\/PropertyList-1\.0\.dtd["']\s*>$/i.test(x)))throw Error('不支持的应用清单格式');}const id=await extract(payload);await recheck(parents);if(!sameRevision(before,await lstatExact(p)))throw Error('应用清单已变化');
  if(typeof id!=='string'||id.length>200||!ID.test(id))throw Error('应用标识无效');return id;
 }finally{await h.close();}
}
async function probeMac({roots=['/Applications',path.join(os.homedir(),'Applications')],extract=extractBundleId}={}){
 const apps=[],ids=new Set(),started=Date.now(),diagnostics={rootsUnavailable:0,unsafeRoot:0,systemAliases:0,localAliases:0,unknownAliases:0,aliasChanged:0,aliasOutsideRoot:0,aliasNested:0,aliasUnverifiedTarget:0,nonDirectoryBundles:0,unreadableBundles:0,changedRoots:0,budgetExceeded:0,ignoredIds:0,duplicateIds:0};let complete=true,count=0;
 for(const [index,root] of roots.entries()){
  let st;try{st=await lstatExact(root);}catch(e){if(e.code==='ENOENT'&&index>0)continue;diagnostics.rootsUnavailable++;complete=false;continue;}
  if(!st.isDirectory()||st.isSymbolicLink()){diagnostics.unsafeRoot++;complete=false;continue;}
  try{
   const parents=await checkedParent(path.join(root,'_')),dir=await fs.opendir(root),aliases=[],direct=new Map();
   try{for(;;){
    const item=await dir.read();if(!item)break;
    if(++count>MAX_BUNDLES||Date.now()-started>=15000){diagnostics.budgetExceeded=1;complete=false;break;}
    if(!/\.app$/i.test(item.name))continue;
    if(item.isSymbolicLink()){
     try{const file=path.join(root,item.name),identity=await lstatExact(file),raw=await fs.readlink(file);
      if(!identity.isSymbolicLink()||!sameRevision(identity,await lstatExact(file))||raw.length>4096)throw Error('替身已变化');
      aliases.push({file,identity,raw});
     }catch{diagnostics.unknownAliases++;diagnostics.aliasChanged++;complete=false;}
     continue;
    }
    if(!item.isDirectory()){diagnostics.nonDirectoryBundles++;complete=false;continue;}
    try{
     const target=path.join(root,item.name),before=await lstatExact(target);
     if(!before.isDirectory()||before.isSymbolicLink())throw Error('应用目录无效');
     const id=await bundleId(target,extract);await recheck(parents);
     const after=await lstatExact(target);if(!sameIdentity(before,after))throw Error('应用目录已变化');
     direct.set(item.name,{target,identity:after});
     if(!validBundleId(id)){diagnostics.ignoredIds++;continue;}
     const key=id.toLowerCase();if(ids.has(key)){diagnostics.duplicateIds++;continue;}ids.add(key);
     apps.push({key:'mac-bundle|'+key,name:item.name.slice(0,-4),publisher:id});
    }catch{diagnostics.unreadableBundles++;complete=false;}
   }}finally{await dir.close();}
   // An alias is harmless only if it points directly at a bundle already
   // verified in this same root, or a fixed system-app location. Never follow
   // an alias, traverse a nested directory, or inspect an external target.
   for(const a of aliases){
    try{
     if(Date.now()-started>=15000){diagnostics.budgetExceeded=1;complete=false;break;}
     if(!sameRevision(a.identity,await lstatExact(a.file))||await fs.readlink(a.file)!==a.raw){diagnostics.aliasChanged++;diagnostics.unknownAliases++;complete=false;continue;}
     if(/^\/System\/(?:Applications|Volumes\/Preboot\/Cryptexes\/App\/System\/Applications)\/[^/]+\.app$/i.test(a.raw)){diagnostics.systemAliases++;continue;}
     let leaf=a.raw;
     if(path.isAbsolute(leaf)){
      if(path.dirname(leaf)!==root){diagnostics.aliasOutsideRoot++;diagnostics.unknownAliases++;complete=false;continue;}
      leaf=leaf.slice(root.length+1);
     }else if(leaf.startsWith('./'))leaf=leaf.slice(2);
     // Only an optional single lexical ./ prefix is equivalent to a direct
     // child. No normalization of ../, nested or chained links.
     if(!/^[^/\\]+\.app$/i.test(leaf)){diagnostics.aliasNested++;diagnostics.unknownAliases++;complete=false;continue;}
     const target=direct.get(leaf);
     if(!target){diagnostics.aliasUnverifiedTarget++;diagnostics.unknownAliases++;complete=false;continue;}
     if(!sameRevision(target.identity,await lstatExact(target.target))){diagnostics.aliasChanged++;diagnostics.unknownAliases++;complete=false;continue;}
     diagnostics.localAliases++;
    }catch{diagnostics.unknownAliases++;diagnostics.aliasChanged++;complete=false;}
   }
   await recheck(parents);if(!sameRevision(st,await lstatExact(root))){diagnostics.changedRoots++;complete=false;}
  }catch{diagnostics.unsafeRoot++;complete=false;}
  if(count>MAX_BUNDLES||Date.now()-started>=15000){diagnostics.budgetExceeded=1;complete=false;break;}
 }
 return{complete,apps,diagnostics};
}
module.exports={validBundleId,extractBundleId,bundleId,probeMac};
