'use strict';
// Only user-designated roots are treated as protected. Never infer cloud
// provider/account or read its private database or credentials.
const path=require('node:path');
const {pathKey,samePath}=require('../shared/path-key');
function contains(root,file){const rel=path.relative(path.resolve(root),path.resolve(file));return !rel||(!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep));}
// Extra conservative comparison for protection only. Windows/macOS volumes
// may alias case or Unicode forms; Linux can host sync roots with portable
// remote naming rules. Never use this comparison to authorize a write path.
function protectionContains(root,file){return contains(root,file)||contains(path.resolve(root).normalize('NFC').toLowerCase(),path.resolve(file).normalize('NFC').toLowerCase());}
function normalizeRoots(raw,maxRoots=32){
 if(raw==null)return [];
 if(!Array.isArray(raw)||raw.length>maxRoots)throw Error('同步保护目录必须是最多'+maxRoots+'项的目录列表');
 const found=new Map();
 for(const item of raw){
  if(typeof item!=='string'||!path.isAbsolute(item)||/[\x00-\x1f]/.test(item))throw Error('同步保护目录必须为绝对路径');
  const root=path.resolve(item);if(root===path.parse(root).root)throw Error('不支持以整个磁盘根目录作为同步保护目录');
  found.set(pathKey(root),root);
 }
 return [...found.values()].sort((a,b)=>a.length-b.length).filter((file,i,all)=>!all.slice(0,i).some(root=>contains(root,file)));
}
function protectedRoot(file,raw=[]){if(!file)return null;const roots=normalizeRoots(raw,64);return roots.find(root=>contains(root,file))||roots.find(root=>protectionContains(root,file))||null;}
function syncPrivateName(name){return /^\.synologyworkingdirectory$/i.test(name);}
function hasSyncPrivatePath(file){return path.resolve(file).split(/[\\/]+/).some(syncPrivateName);}
function conflictName(name){return /(?:\bconflict\b.*(?:\d{4}|copy)|(?:\d{4}|copy).*\bconflict\b)/i.test(name);}
function pathPolicy(file,roots=[]){if(hasSyncPrivatePath(file))return {kind:'provider-private',root:null,reason:'同步客户端内部工作目录，不读取或修改'};
 const root=protectedRoot(file,roots);if(!root)return null;
 if(!contains(root,file))return{kind:'protected-alias',root,reason:'疑似同步保护目录的大小写或Unicode别名；不读取或自动修改，请使用配置中的原始目录路径'};
 if(conflictName(path.basename(file)))return{kind:'conflict',root,reason:'检测到疑似同步冲突副本，保留并提示人工核对'};
 return{kind:'protected',root,reason:'该目录已启用同步保护'};
}
function intersectsProtected(file,roots=[]){if(!file)return null;return normalizeRoots(roots,64).find(root=>protectionContains(root,file)||protectionContains(file,root))||null;}
function syncPathIssue(root,target){
 if(!contains(root,target)||samePath(root,target))return '归档目标必须位于同步根目录下';
 if(String(target).length>247)return '同步目标路径超过保守的247字符兼容限制，请缩短归档路径';
 for(const name of path.relative(root,target).split(path.sep)){
   if(!name||/[<>:"/\\|?*\x00-\x1f]/.test(name)||/[. ]$/.test(name)||/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(name))return '同步目标含有Windows不兼容的名称，请调整模板';
 }
 return null;
}
function syncNameKey(name){return name.normalize('NFC').toLowerCase();}
function syncDestinationPolicy(item,roots=[]){
 const chosen=protectedRoot(item.target,roots)||protectedRoot(item.archiveRoot,roots);
 if(!chosen)return null;
 const requestedAction=item.action;
 return{root:chosen,requestedAction,policy:'staged-copy-only',remoteStatus:'unverified'};
}
module.exports={contains,protectionContains,normalizeRoots,protectedRoot,syncPrivateName,hasSyncPrivatePath,conflictName,pathPolicy,intersectsProtected,syncDestinationPolicy,syncPathIssue,syncNameKey};
