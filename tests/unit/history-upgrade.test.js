const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {ConfigStore}=require('../../src/main/config-store');
const {recordResults}=require('../../src/main/pipeline');
async function fixture(t) {
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-upgrade-'));
 t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 return path.join(dir,'settings.json');
}
test('实际旧版配置升级保留全部301条历史、撤销字段与规则，并逐字节备份一次',async t=>{
 const file=await fixture(t);
 const original=JSON.stringify({historyLimit:300,history:Array.from({length:301},(_,i)=>({id:'record-'+i,source:'old-'+i,target:'archive-'+i,undoFingerprint:'proof-'+i,undoneAt:i===0?'2026-12-01':null})),rules:[{id:'rule',name:'原规则',enabled:false,sources:[],action:'copy'}]});
 await fs.writeFile(file,original);
 const store=new ConfigStore(file); await store.load({appVersion:'2.0.0-dev.2'});
 assert.equal(store.config.history.length,301); assert.equal(store.config.rules[0].id,'rule'); assert.equal(store.config.history[0].undoneAt,'2026-12-01');
 const backup=path.join(path.dirname(file),store.config.upgradeBackup);
 assert.equal(await fs.readFile(backup,'utf8'),original);
 const persisted=JSON.parse(await fs.readFile(file,'utf8')); assert.equal(persisted.savedAppVersion,'2.0.0-dev.2');
 const again=new ConfigStore(file);await again.load({appVersion:'2.0.0-dev.2'});
 assert.equal(again.config.history.length,301);
 assert.equal((await fs.readdir(path.dirname(file))).filter(n=>n.includes('.pre-upgrade-')).length,1);
});
test('新整理不受旧版300、2000记录上限影响，实际保存重启保持原历史',async t=>{
 const file=await fixture(t);
 const history=Array.from({length:2050},(_,i)=>({id:'old-'+i,source:'old'+i,target:'archive'+i,undoFingerprint:'proof-'+i}));
 await fs.writeFile(file,JSON.stringify({historyLimit:300,history}));
 const store=new ConfigStore(file);await store.load({appVersion:'2.0.0-dev.2'});
 await recordResults({configStore:store,results:[{source:'new',target:'archive-new',undoFingerprint:'new-proof'}],rulesFor:()=>true,currentTask:{id:'task',label:'整理',startedAt:Date.now()},broadcast:()=>{}});
 assert.equal(store.config.history.length,2051);
 const restarted=new ConfigStore(file);await restarted.load({appVersion:'2.0.0-dev.2'});
 assert.equal(restarted.config.history.length,2051);assert.equal(restarted.config.history.at(-1).id,'old-2049');assert.equal(restarted.config.history.at(-1).undoFingerprint,'proof-2049');
});
test('升级时主配置缺失但存在备份，禁止空白覆盖和整理',async t=>{
 const file=await fixture(t);const b=file+'.pre-upgrade-old';await fs.writeFile(b,'{"history":[{"id":"old"}]}');
 const store=new ConfigStore(file);await store.load({appVersion:'2.0.0-dev.2'});
 assert.equal(store.recoveryBlocked,true);assert.equal(store.config.paused,true);await assert.rejects(store.save());await assert.rejects(fs.access(file));assert.equal(await fs.readFile(b,'utf8'),'{"history":[{"id":"old"}]}');
});
