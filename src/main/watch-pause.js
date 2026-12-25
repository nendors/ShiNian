'use strict';
const path=require('node:path'),{pathKey}=require('../shared/path-key'),{contains}=require('./sync-protection');
function normalizePaused(raw){
 if(raw==null)return [];
 if(!Array.isArray(raw)||raw.length>1000||raw.some(root=>typeof root!=='string'||!path.isAbsolute(root)||/[\x00-\x1f]/.test(root)))throw Error('暂停来源必须为有效绝对目录列表');
 return [...new Map(raw.map(root=>[pathKey(root),path.resolve(root)])).values()];
}
function isPaused(file,roots=[]){return roots.some(root=>contains(root,file)||contains(file,root));}
function insidePaused(file,roots=[]){return roots.some(root=>contains(root,file));}
function setPausedRoot(current,folder,paused,known){
 const canonical=known.find(root=>pathKey(root)===pathKey(folder));if(!canonical)throw Error('该文件夹不属于现有规则来源');
 const next=normalizePaused(current).filter(root=>pathKey(root)!==pathKey(canonical));if(paused)next.push(canonical);return normalizePaused(next);
}
module.exports={normalizePaused,isPaused,insidePaused,setPausedRoot};
