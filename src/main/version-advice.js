'use strict';

// Read-only guidance from the already-verified pair, not a deletion policy.
// Never infer document authority or metadata equality from a content digest.
const path=require('node:path');
const {pathKey}=require('../shared/path-key');
function versionNumber(labels){
 if(!Array.isArray(labels)||labels.length!==1)return null;
 const label=labels[0];
 let m=label.match(/^(v|ver|version|rev)\.?([0-9]{1,9}(?:\.[0-9]{1,9}){0,3})$/i);
 if(m)return{scheme:m[1].toLowerCase()==='rev'?'revision':'version',parts:m[2].split('.').map(Number)};
 m=label.match(/^第([1-9][0-9]{0,2})版$/);
 return m?{scheme:'ordinal',parts:[Number(m[1])]}:null;
}
function compareNumber(a,b){
 if(!a||!b||a.scheme!==b.scheme)return 0;
 for(let i=0;i<Math.max(a.parts.length,b.parts.length);i++){
  const diff=(a.parts[i]||0)-(b.parts[i]||0);if(diff)return Math.sign(diff);
 }
 return 0;
}
function versionAdvice({left,right,leftHint,rightHint,identical,sameObject,newer,keepUnavailableReason=''}){
 const advice=(kind,message,side=null,reason='')=>({kind,message,side,reason});
 if(sameObject||keepUnavailableReason)return advice('blocked','当前不能回收任一侧。',null,keepUnavailableReason||'两个名称指向同一文件对象。');
 const sameDirectory=pathKey(path.dirname(left))===pathKey(path.dirname(right));
 // Case, extension and spelling variants can carry different meaning even
 // if the group search treated the names as a match.
 const sameFamily=leftHint.base===rightHint.base&&path.extname(left)===path.extname(right);
 if(!sameDirectory)return advice('review','跨目录版本：先核对两处文件用途，暂不推荐保留哪份。',null,'即使内容一致，路径和外部引用也可能有独立用途。');
 if(!sameFamily)return advice('review','不能确定两个名称属于同一版本系列。',null,'先核对文件含义，不仅依据时间判断。');
 const numbered=h=>h.labels.length===1&&/^编号 [1-9]\d{0,2}$/.test(h.labels[0]);
 if(identical){
  const side=!leftHint.labels.length&&numbered(rightHint)?'left':!rightHint.labels.length&&numbered(leftHint)?'right':null;
  return side?advice('canonical-name','优先考虑保留无疑似重复编号后缀的文件。',side,'同目录、同基名，完整内容摘要一致；权限、时间和外部引用仍可能不同。')
   :advice('review','完整内容摘要一致，但没有足够命名依据推荐一侧。',null,'按实际用途和路径选择；摘要不能证明权限或外部引用相同。');
 }
 const rank=compareNumber(versionNumber(leftHint.labels),versionNumber(rightHint.labels));
 if(rank){
  const side=rank>0?'left':'right';
  if(newer&&newer!==side)return advice('conflict','版本号与修改时间冲突，请先比较内容。',null,'较大的明确版本号与较新的修改时间指向不同文件。');
  return advice('inspect-first','可优先查看版本号较大的一侧，尚不能决定保留。',side,newer?'明确版本号与修改时间同向；内容仍不同。':'明确版本号更大，修改时间相同；内容仍不同。');
 }
 return advice('review','内容不同，暂无可靠保留建议。',null,'修改时间、终稿或草稿标签不能证明内容完整或权威。');
}
module.exports={versionNumber,compareNumber,versionAdvice};
