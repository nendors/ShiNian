'use strict';
const {createHash}=require('node:crypto');
const MAX_NODES=50000, MAX_EDGES=150000, MAX_TAGS=12;
const TYPES=Object.freeze(['manual','reference','similar','version']);
const ARTIFACT=/^(?:\.shinian[-.]|\.hazel[-.]|文件关系图\.html$)/i;
function validRelative(value){
 if(typeof value!=='string'||!value||value.length>2048||value.startsWith('/')||value.includes('\\')||/[\u0000-\u001f\u007f]/u.test(value))return false;
 return value.split('/').every(segment=>segment&&segment!=='.'&&segment!=='..'&&!segment.startsWith('.')&&!ARTIFACT.test(segment)&&!/[<>:"|?*]/u.test(segment)&&!/[ .]$/u.test(segment)&&! /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment));
}
function linkFor(relative){if(!validRelative(relative))throw Error('unsafe relative path');return './'+relative.split('/').map(x=>encodeURIComponent(x)).join('/');}
function safeText(value,limit=96){return typeof value==='string'?value.replace(/[\u0000-\u001f\u007f]/gu,'').slice(0,limit):'';}
function idValid(id){return typeof id==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(id);}
function buildGraph({files=[],relations=[],includeTags=false}={}){
 if(!Array.isArray(files)||!Array.isArray(relations))throw Error('invalid graph input');
 const nodes=[],ids=new Set(),paths=new Set(),reject={files:0,relations:0};let truncated=false;
 for(const f of files){
  if(nodes.length>=MAX_NODES){truncated=true;break;}
  // Never accept raw arbitrary paths or guess local residency.
  if(!f||f.local!==true||f.regular!==true||f.private===true||f.link===true||f.protected===true||!validRelative(f.relative)||!idValid(f.id)||ids.has(f.id)||paths.has(f.relative)){reject.files++;continue;}
  const parts=f.relative.split('/'),name=parts.pop();
  const tags=includeTags&&Array.isArray(f.tags)?[...new Set(f.tags.map(t=>safeText(t,48)).filter(Boolean))].slice(0,MAX_TAGS):[];
  nodes.push({id:f.id,path:f.relative,name,folder:parts.join('/'),tags});ids.add(f.id);paths.add(f.relative);
 }
 const edges=[],seen=new Set();
 for(const e of relations){
  if(edges.length>=MAX_EDGES){truncated=true;break;}
  if(!e||!ids.has(e.from)||!ids.has(e.to)||e.from===e.to||!TYPES.includes(e.type)||!Number.isFinite(e.confidence)||e.confidence<0||e.confidence>1){reject.relations++;continue;}
  // Similarity is symmetrical, explicit references/version lineage directed.
  const endpoints=e.type==='similar'?[e.from,e.to].sort():[e.from,e.to];const key=endpoints.join('|')+'|'+e.type;
  if(seen.has(key)){reject.relations++;continue;}
  seen.add(key);edges.push({from:endpoints[0],to:endpoints[1],type:e.type,confidence:Math.round(e.confidence*100)/100,evidence:validEvidence(e.type,e.evidence)});
 }
 return {schema:1,nodes,edges,rejected:reject,truncated};
}
function validEvidence(type,code){const allow={manual:['user-confirmed'],reference:['local-relative-reference'],similar:['token-overlap','name-overlap'],version:['user-confirmed','recorded-lineage']};return allow[type].includes(code)?code:'unspecified';}
function stableId(volume,identity){if(typeof volume!=='string'||typeof identity!=='string'||!volume||!identity)throw Error('missing stable file identity');return createHash('sha256').update(volume+'\0'+identity).digest('hex');}
module.exports={buildGraph,validRelative,linkFor,stableId,MAX_NODES,MAX_EDGES};
