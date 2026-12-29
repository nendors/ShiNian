'use strict';
// Local feedback only. Persist bounded salted token digests + template styles;
// never persist extracted document text, excerpts or generated filenames here.
const fs=require('node:fs/promises'),path=require('node:path'),{constants}=require('node:fs'),{randomBytes,createHash,randomUUID}=require('node:crypto');
const {lstatExact,handleStatExact}=require('./exact-stat'),{sameRevision}=require('./safe-install'),{checkedParent,recheck}=require('./verified-copy');
const STYLES=['title','date-title','title-date','year-title'];
const MAX_EXAMPLES=1000,MAX_FEATURES=128;
function features(text,salt){
 const normalized=String(text||'').normalize('NFKC').toLowerCase().slice(0,6000);
 const tokens=new Set();
 for(const word of normalized.match(/[a-z]{3,24}/g)||[])tokens.add(word);
 for(const run of normalized.match(/[\u3400-\u9fff]{2,}/g)||[])for(let i=0;i<run.length-1&&tokens.size<512;i++)tokens.add(run.slice(i,i+2));
 return [...tokens].map(t=>createHash('sha256').update(salt+'\0'+t).digest('hex').slice(0,24)).sort().slice(0,MAX_FEATURES);
}
function overlap(set,b){let n=0;for(const x of b)if(set.has(x))n++;return n/Math.max(1,Math.sqrt(set.size*b.length));}
function predict(examples,vector,{threshold=.30,minExamples=3}={}){
 const tokens=new Set(vector);
 const hits=examples.map(e=>({style:e.style,similarity:overlap(tokens,e.vector)})).filter(e=>e.similarity>=threshold).sort((a,b)=>b.similarity-a.similarity).slice(0,20);
 const totals=new Map();for(const e of hits){const row=totals.get(e.style)||{style:e.style,count:0,weight:0};row.count++;row.weight+=e.similarity;totals.set(e.style,row);}
 const best=[...totals.values()].sort((a,b)=>b.weight-a.weight)[0],all=hits.reduce((s,x)=>s+x.similarity,0);
 if(!best||best.count<minExamples||best.weight/all<.70)return null;
 return {style:best.style,examples:best.count,share:Math.round(best.weight/all*100)};
}
const generation=d=>createHash('sha256').update(d.salt+'\0generation').digest('hex');
const validVector=v=>Array.isArray(v)&&v.length>=3&&v.length<=MAX_FEATURES&&new Set(v).size===v.length&&v.every(x=>typeof x==='string'&&/^[a-f0-9]{24}$/.test(x));
const fresh=()=>({version:1,salt:randomBytes(16).toString('hex'),examples:[]});
const optional=async file=>{try{return await lstatExact(file);}catch(e){if(e.code==='ENOENT')return null;throw e;}};
const MAX_BYTES=4*1024*1024;
async function readParents(file){
 let current=path.dirname(file);
 while(!(await optional(current))){
  const next=path.dirname(current);if(next===current)throw Error('本地学习目录不可访问');current=next;
 }
 return checkedParent(path.join(current,'.name-learning-anchor'));
}
class NameLearning {
 constructor(file){this.file=path.resolve(file);this.data=null;this.proof=null;this.tail=Promise.resolve();}
 enqueue(work){const next=this.tail.catch(()=>{}).then(work);this.tail=next;return next;}
 async load(){
  let parents=await readParents(this.file);const prior=await optional(this.file);if(prior)parents=await checkedParent(this.file);
  if(this.data){
   if((!prior&&!this.proof)||(prior&&this.proof&&sameRevision(this.proof,prior))){await recheck(parents);return this.data;}
   throw Error('本地学习文件已发生外部变化，未覆盖，请重新启动后核对');
  }
  if(!prior){await recheck(parents);this.data=fresh();return this.data;}
  if(!prior.isFile()||prior.isSymbolicLink()||prior.nlink!==1||prior.size>MAX_BYTES)throw Error('本地学习记录路径或大小不安全');
  const h=await fs.open(this.file,constants.O_RDONLY|(process.platform==='win32'?0:constants.O_NOFOLLOW));
  let raw;
  try{
   if(!sameRevision(prior,await handleStatExact(h)))throw Error('本地学习记录身份变化');
   const bytes=Buffer.alloc(prior.size+1);let count=0;
   while(count<bytes.length){const r=await h.read(bytes,count,bytes.length-count,count);if(!r.bytesRead)break;count+=r.bytesRead;}
   if(count!==prior.size||!sameRevision(prior,await handleStatExact(h))||!sameRevision(prior,await lstatExact(this.file)))throw Error('本地学习记录读取期间变化');
   raw=bytes.subarray(0,count);
  }finally{await h.close();}
  await recheck(parents);
  const d=JSON.parse(raw.toString('utf8'));
  if(d.version!==1||typeof d.salt!=='string'||!/^[a-f0-9]{32}$/.test(d.salt)||!Array.isArray(d.examples)||d.examples.length>MAX_EXAMPLES||d.examples.some(e=>!STYLES.includes(e.style)||!validVector(e.vector)||typeof e.exampleId!=='string'||!/^[a-f0-9]{64}$/.test(e.exampleId))||new Set(d.examples.map(e=>e.exampleId)).size!==d.examples.length)throw Error('学习记录格式无效');
  this.data=d;this.proof=prior;return d;
 }
 async prepare(text,options,id,legacyId=null){return this.enqueue(async()=>{
  const d=await this.load(),vector=features(text,d.salt),digest=value=>createHash('sha256').update(d.salt+'\0record\0'+String(value)).digest('hex');
  const legacyExampleId=legacyId===null?null:digest(legacyId),legacyAmbiguous=legacyExampleId!==null&&d.examples.some(e=>e.exampleId===legacyExampleId);
  // The current identity is feedback, not independent evidence for itself.
  // A rounded legacy identity is ambiguous, so exclude that bucket too.
  const exampleId=digest(id),independent=d.examples.filter(e=>e.exampleId!==exampleId&&e.exampleId!==legacyExampleId);
  return{vector,generation:generation(d),exampleId,legacyExampleId,legacyAmbiguous,prediction:vector.length>=3?predict(independent,vector,options):null,count:d.examples.length,independentCount:independent.length};
 });}
 async save(next){
  const parents=await checkedParent(this.file,true),tmp=this.file+'.'+randomUUID()+'.tmp',bytes=Buffer.from(JSON.stringify(next));
  if(bytes.length>MAX_BYTES)throw Error('学习记录超过大小限制');
  const out=await fs.open(tmp,'wx+',0o600);let written;
  try{
   await recheck(parents);await out.writeFile(bytes);await out.sync();
   written=await handleStatExact(out);const read=Buffer.alloc(bytes.length);let got=0;
   while(got<read.length){const r=await out.read(read,got,read.length-got,got);if(!r.bytesRead)break;got+=r.bytesRead;}
   if(got!==bytes.length||!read.equals(bytes)||!sameRevision(written,await handleStatExact(out))||!sameRevision(written,await lstatExact(tmp)))throw Error('本地学习暂存校验失败');
  }finally{await out.close();}
  await recheck(parents);
  const prior=await optional(this.file);
  if(this.proof?(!prior||!sameRevision(this.proof,prior)):prior)throw Error('本地学习记录已变化，未发布暂存数据');
  if(!sameRevision(written,await lstatExact(tmp)))throw Error('本地学习暂存发生变化，未发布');
  if(this.proof)await fs.rename(tmp,this.file);
  else {await fs.link(tmp,this.file);await fs.unlink(tmp);}
  await recheck(parents);const actual=await lstatExact(this.file);
  if(!actual.isFile()||actual.isSymbolicLink()||!require('./safe-install').sameIdentity(written,actual))throw Error('本地学习记录发布身份未确认');
  this.data=next;this.proof=actual;
 }
 async add(vector,style,exampleId,expectedGeneration,legacyExampleId=null){
  if(!STYLES.includes(style)||!validVector(vector)||!/^[a-f0-9]{64}$/.test(exampleId||'')||(legacyExampleId!==null&&!/^[a-f0-9]{64}$/.test(legacyExampleId)))return false;
  return this.enqueue(async()=>{const d=await this.load();if(generation(d)!==expectedGeneration||legacyExampleId!==null&&d.examples.some(e=>e.exampleId===legacyExampleId))return false;
   const examples=d.examples.filter(x=>x.exampleId!==exampleId);examples.push({style,exampleId,vector:[...vector]});await this.save({...d,examples:examples.slice(-MAX_EXAMPLES)});return true;});
 }
 async reset(){return this.enqueue(async()=>{await this.load();await this.save(fresh());return true;});}
 async status(){return this.enqueue(async()=>({examples:(await this.load()).examples.length,maximum:MAX_EXAMPLES}));}
}
module.exports={NameLearning,features,predict};
