const {test}=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs/promises'),os=require('node:os');
const {versionAdvice,versionNumber,compareNumber}=require('../../src/main/version-advice');
const {familyHint,VersionReview}=require('../../src/main/version-review');
const advice=(a,b,options={})=>versionAdvice({left:path.resolve('one',a),right:path.resolve('one',b),leftHint:familyHint(a),rightHint:familyHint(b),identical:false,sameObject:false,newer:null,...options});
test('only same directory verified identical plain name versus one numbered copy earns retention name hint',()=>{
 assert.equal(advice('方案.docx','方案(1).docx',{identical:true}).kind,'canonical-name');
 assert.equal(advice('方案(1).docx','方案.docx',{identical:true}).side,'right');
 for(const pair of [['方案.docx','方案_终稿.docx'],['方案.docx','方案(2026).docx'],['方案_v1.docx','方案(1).docx'],['方案(1).docx','方案(2).docx'],['甲.docx','乙(1).docx'],['方案.docx','方案(1).DOCX']])assert.equal(advice(...pair,{identical:true}).side,null,pair.join(' vs '));
 assert.equal(advice('方案.docx','方案(1).docx',{identical:true,right:path.resolve('two','方案(1).docx')}).side,null);
 assert.equal(advice('方案.docx','方案(1).docx',{identical:true,sameObject:true}).kind,'blocked');
 assert.equal(advice('方案.docx','方案(1).docx',{identical:true,keepUnavailableReason:'同步保护'}).kind,'blocked');
 assert.equal(advice('方案.docx','方案(1).docx').side,null);
});
test('explicit numeric versions guide inspection only; timestamp conflict and ambiguous labels abstain',()=>{
 assert.equal(compareNumber(versionNumber(['v2.10']),versionNumber(['v2.9'])),1);
 assert.equal(compareNumber(versionNumber(['version2.0']),versionNumber(['v2'])),0);
 assert.equal(compareNumber(versionNumber(['rev2']),versionNumber(['v1'])),0);
 assert.equal(versionNumber(['v999999999999999999']),null);
 const r=advice('方案_v2.10.docx','方案_v2.9.docx',{newer:'left'});
 assert.equal(r.kind,'inspect-first');assert.equal(r.side,'left');assert.match(r.message,/尚不能决定保留/);
 const c=advice('方案_v2.10.docx','方案_v2.9.docx',{newer:'right'});assert.equal(c.kind,'conflict');assert.equal(c.side,null);
 for(const names of [['方案_初稿.docx','方案_最终版.docx'],['方案_v2_终稿.docx','方案_v1.docx'],['采购2026.docx','采购2025.docx'],['方案_rev2.docx','方案_v1.docx']])assert.equal(advice(...names,{newer:'left'}).side,null);
});
test('real pair exposes guidance without any destructive effect or text extraction; unavailable recycle blocks guidance',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-version-advice-'));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:80}));
 const l=path.join(root,'方案.txt'),r=path.join(root,'方案(1).txt');
 await fs.writeFile(l,'identical real bytes');await fs.writeFile(r,'identical real bytes');
 const history=[{id:'l',target:l},{id:'r',target:r}];let reads=0;
 const review=new VersionReview({history:()=>history,recognizer:{text:async()=>{reads++;throw Error('no parsing');}},trash:async()=>assert.fail('recommendation must not recycle')});
 const first=await review.compare('l','r',{deferDetails:true});
 assert.equal(first.exactDuplicate,true);assert.equal(first.recommendation.kind,'canonical-name');assert.equal(first.recommendation.side,'left');assert.equal(first.keepUnavailableReason,'');assert.equal(reads,0);
 await fs.writeFile(r,'different real bytes');
 const second=await review.compare('l','r',{deferDetails:true});assert.equal(second.recommendation.kind,'review');assert.equal(second.recommendation.side,null);assert.equal(second.detailsDeferred,true);assert.equal(reads,0);
 review.trash=null;
 const blocked=await review.compare('l','r',{deferDetails:true});assert.equal(blocked.recommendation.kind,'blocked');assert.match(blocked.keepUnavailableReason,/回收站/);
 assert.equal(await fs.readFile(l,'utf8'),'identical real bytes');assert.equal(await fs.readFile(r,'utf8'),'different real bytes');
});
