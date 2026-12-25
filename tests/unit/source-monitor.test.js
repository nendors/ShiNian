const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {SourceMonitor}=require('../../src/main/source-monitor');
const {pathKey}=require('../../src/shared/path-key');
test('首次校准后无变化不扫描；仅检查事件与待稳定项目，定期/规则变更重新校准',async t=>{
 const folder=path.resolve('watch-fixture'),calls=[],callbacks=new Map();let names=['a','b'];
 const monitor=new SourceMonitor({inspect:async(root,changed)=>{calls.push(changed);return{items:(changed||names).map(name=>({file:path.join(root,name),name,stat:{size:1,mtimeMs:1}})),removed:[]};},watchDirectory:(root,options,callback)=>{callbacks.set(root,callback);return{on(){},unref(){},close(){}};}});t.after(()=>monitor.close());
 await monitor.poll([folder]);assert.deepEqual(calls,[null]);await monitor.poll([folder]);assert.equal(calls.length,1);
 callbacks.get(folder)('change','a');await monitor.poll([folder]);assert.deepEqual(calls[1],['a']);await monitor.poll([folder],{},[path.join(folder,'b')]);assert.deepEqual(calls[2],['b']);
 names=['a'];const result=await monitor.poll([folder],{[folder]:{names:['b']}});assert.equal(calls[3],null);assert.ok(result.removed.includes(path.join(folder,'b')));
});
test('recursiveOptions 支持按 pathKey 归一化键匹配',async t=>{
 const folder=path.resolve('Watch-Case-Fixture');let seenOpt=null,seenWatchOpt=null;
 const monitor=new SourceMonitor({
   inspect:async(root,changed,rule,recOpt)=>{seenOpt=recOpt;return{items:[],removed:[]};},
   watchDirectory:(root,options)=>{seenWatchOpt=options;return{on(){},unref(){},close(){}};},
 });t.after(()=>monitor.close());
 await monitor.poll([folder],{},[],{[pathKey(folder)]:{recursive:true,maxDepth:0}});
 assert.equal(seenWatchOpt.recursive,true);
 assert.equal(seenOpt.recursive,true);
});
