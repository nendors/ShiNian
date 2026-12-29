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
module.exports={inferNameRelations};
