const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {matchesSource,migrateSources,watchedFolders}=require('../../src/main/rule-sources');
const {plan}=require('../../src/main/organizer');
test('旧监控配置迁入各规则，显式空来源保持为空，停用规则不注册监控',()=>{
  const folder=path.resolve('fixtures/source');
  const rules=migrateSources([{enabled:true},{enabled:true,sources:[]},{enabled:false,sources:[path.resolve('other')]}],[folder]);
  assert.deepEqual(rules[0].sources,[folder]);assert.deepEqual(rules[1].sources,[]);assert.deepEqual(watchedFolders(rules),[folder]);
  assert.equal(matchesSource(rules[0],path.join(folder,'file.txt')),true);
  assert.equal(matchesSource(rules[0],path.join(folder,'child','file.txt')),false);
});
test('不同来源仅匹配自己的规则，空来源不会接收其他目录文件',async()=>{
  const first=path.resolve('fixtures/first'),second=path.resolve('fixtures/second');
  const base={enabled:true,kind:'any',action:'copy',grouping:'year'};
  const config={keywords:[],rules:[{...base,name:'empty',sources:[]},{...base,name:'first',sources:[first]},{...base,name:'second',sources:[second]}]};
  const date={date:'2020-01-01T00:00:00.000Z',dateSource:'filename'};
  const metadata={type:'file',size:1,mtimeMs:1};
  assert.equal((await plan(path.join(second,'file.txt'),config,true,null,date,metadata)).rule,'second');
  assert.equal((await plan(path.join(first,'file.txt'),config,true,null,date,metadata)).rule,'first');
  assert.equal((await plan(path.resolve('elsewhere/file.txt'),config,true,null,date,metadata)).skipped,'没有匹配规则');
  config.keywords=['file'];
  config.rules[1].keywords=[{name:'分类甲',aliases:['file']}];
  config.rules[2].keywords=[];
  assert.equal((await plan(path.join(first,'file.txt'),config,true,null,date,metadata)).keyword,'分类甲');
  assert.equal((await plan(path.join(second,'file.txt'),config,true,null,date,metadata)).keyword,null);
  assert.equal((await plan(path.join(first,'file.txt'),config,false,null,date,metadata)).keyword,'file');
});
