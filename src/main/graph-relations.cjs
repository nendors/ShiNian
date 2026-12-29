'use strict';
// Bounded, conservative name-only relations; never claim byte identity.
function inferNameRelations(entries){
 const groups=new Map(),edges=[];
 for(const e of entries){
  const leaf=e.relative.split('/').at(-1).normalize('NFC').toLowerCase(),base=leaf.replace(/\.[^.]+$/u,'');
  const stem=base.replace(/(?:[\s_.-]+(?:v(?:er)?[\s_.-]*\d+(?:[.\-_]\d+)*|版本\d+|修订\d+|final|draft|初稿|终稿|修订稿|定稿)|[（(]\d+[）)])$/iu,'').trim();
  if(stem.length<4||/^\d+$/u.test(stem))continue;
  const group=groups.get(stem)||[];if(group.length<16){group.push(e);groups.set(stem,group);}
 }
 for(const group of groups.values())for(let i=0;i<group.length;i++)for(let j=i+1;j<group.length;j++){
  if(edges.length>=50000)return edges;
  edges.push({from:group[i].id,to:group[j].id,type:'similar',confidence:0.65,evidence:'name-overlap'});
 }
 return edges;
}
const isId=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
// Persist only a single explicitly requested, confirmed manual link change.
// Do not accept caller-supplied evidence, confidence, path, or relation type.
function applyManualRelationChange(previous,entries,edit,registeredIds){
 if(!Array.isArray(previous)||previous.length>10000||!Array.isArray(entries)||!edit||typeof edit!=='object'||Array.isArray(edit)||Object.keys(edit).sort().join(',')!=='from,op,to'||!['add','remove'].includes(edit.op)||!isId(edit.from)||!isId(edit.to)||edit.from===edit.to)throw Error('无效手动关联操作');
 const live=new Set(entries.map(e=>e.id));
 if(!live.has(edit.from)||!live.has(edit.to)||!registeredIds?.has(edit.from)||!registeredIds?.has(edit.to))throw Error('关联文件不在已登记且当前有效的索引内，请更新图谱');
 const samePair=e=>e.type==='manual'&&((e.from===edit.from&&e.to===edit.to)||(e.from===edit.to&&e.to===edit.from));
 if(edit.op==='add'){
  if(previous.some(samePair))throw Error('这两个文件已存在手动关联');
  if(previous.length>=10000)throw Error('明确关联已达上限');
  const [from,to]=[edit.from,edit.to].sort();
  return [...previous,{from,to,type:'manual',confidence:1,evidence:'user-confirmed'}];
 }
 const at=previous.findIndex(e=>e.type==='manual'&&e.evidence==='user-confirmed'&&e.from===edit.from&&e.to===edit.to);
 if(at<0)throw Error('没有可移除的已确认手动关联');
 return previous.filter((_,i)=>i!==at);
}
module.exports={inferNameRelations,applyManualRelationChange,isId};
