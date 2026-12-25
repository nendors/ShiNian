'use strict';
// Summarize the actual installed native SBOM; labels describe review needs,
// not a legal conclusion or proof that upstream corresponding source exists.
const MAX=12*1024*1024;
function safe(value,limit=512){return typeof value==='string'&&value.length<=limit&&value.length>0&&!/[\x00-\x1f\x7f]/.test(value)?value:null;}
function inventory(text){
 if(typeof text!=='string'||Buffer.byteLength(text)>MAX)throw Error('Native SBOM exceeds inventory limit');
 let doc;try{doc=JSON.parse(text);}catch{throw Error('Invalid native SBOM JSON');}
 if(doc?.bomFormat!=='CycloneDX'||!Array.isArray(doc.components)||doc.components.length>5000)throw Error('Unsupported native SBOM component list');
 const rows=[];
 function visit(items,depth=0){
  if(depth>10||!Array.isArray(items))throw Error('Native SBOM nesting limit');
  for(const c of items){
   if(!c||typeof c!=='object'||rows.length>=5000)throw Error('Native SBOM inventory limit');
   const name=safe(c.name),version=safe(c.version||'',128),purl=safe(c.purl||'',1024);
   if(!name)throw Error('Native SBOM component has no safe name');
   const expressions=(Array.isArray(c.licenses)?c.licenses:[]).map(l=>safe(l?.expression||l?.license?.id||l?.license?.name)).filter(Boolean);
   const declared=expressions.length?expressions.join(' ; '):null;
   // Copyleft/source-review markers deliberately include alternative license
   // branches. Missing declaration is never presumed permissive.
   const flag=!declared?'missing-license-review':/(?:^|[^a-z])(?:[al]?gpl|mpl|epl|cddl|cpl|osl)-?[0-9]/i.test(declared)?'source-license-review':'declared-review';
   let sourceHint=null;
   const m=purl&&/^pkg:cargo\/([a-zA-Z0-9_-]{1,100})@([0-9][a-zA-Z0-9.+-]{0,80})$/.exec(purl);
   if(m&&m[1]===name&&m[2]===version)sourceHint='https://crates.io/crates/'+m[1]+'/'+encodeURIComponent(m[2]);
   rows.push({name,version,purl,declared,flag,sourceHint});
   if(c.components!==undefined)visit(c.components,depth+1);
  }
 }
 visit(doc.components);
 return rows.sort((a,b)=>a.name.localeCompare(b.name)||String(a.version).localeCompare(String(b.version)));
}
function render(rows){
 const missing=rows.filter(x=>x.flag==='missing-license-review').length,source=rows.filter(x=>x.flag==='source-license-review').length;
 return ['Native inventory: '+rows.length+' components; '+missing+' missing declarations; '+source+' possible source-license review entries.',
 'Source hints are version-specific lookup locations only, not verified matching source or an assurance of compliance. Complete all applicable third-party obligations before a formal release.',
 ...rows.filter(x=>x.flag!=='declared-review').map(x=>[x.flag,x.name+'@'+(x.version||'unknown version'),x.declared||'UNDECLARED',x.purl||'no purl',x.sourceHint||'no verified source hint'].join(' | '))].join('\n');
}
module.exports={inventory,render};
