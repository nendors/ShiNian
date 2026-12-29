'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),os=require('node:os'),fs=require('node:fs/promises'),native=require('node:fs'),{EventEmitter}=require('node:events');
const {GraphDirtyTracker}=require('../../src/main/graph-dirty.cjs'),{SourceMonitor}=require('../../src/main/source-monitor');
const base=path.resolve(os.tmpdir(),'graph-hint-fixture'),root=path.join(base,'project'),other=path.join(base,'other'),wait=ms=>new Promise(r=>setTimeout(r,ms));
const rows=[{id:'one',root,revision:1},{id:'two',root:other,revision:1}];
test('scope, reserved graph/temp noise, relative paths, unknown/lost events and stale check',()=>{
 const g=new GraphDirtyTracker();g.sync(rows);const original=g.token('one');
 g.hint({folder:base,name:'elsewhere.txt'});g.hint({folder:root,name:'文件关系图.html'});g.hint({folder:root,name:path.join('.shinian-overwrite-abc','previous','name.txt')});
 assert.equal(g.status('one').status,'unknown');assert.equal(g.checked(original),true);
 g.hint({folder:root,name:path.join('nested','name.txt')});assert.equal(g.status('one').status,'dirty');assert.equal(g.status('two').status,'unknown');
 const token=g.token('one');g.hint({folder:root,kind:'overflow'});assert.equal(g.checked(token),false);assert.equal(g.status('one').status,'uncertain');
 g.hint({folder:root,name:'new.txt'});assert.equal(g.status('one').status,'uncertain');assert.equal(g.checked(g.token('one'),2),true);
 g.sync([{...rows[0],revision:2},rows[1]]);assert.equal(g.status('one').status,'checked');
 g.hint({folder:base,name:'project'});assert.equal(g.status('one').status,'uncertain');g.close();
});
test('bounded de-duplication and notification; overflow is uncertainty, not a filesystem operation',async()=>{
 let emitted=0,payload;const g=new GraphDirtyTracker({delay:10,onChange:x=>{emitted++;payload=x}});g.sync(rows);
 for(let n=0;n<3000;n++)g.hint({folder:path.join(base,'unrelated'),name:'f'+n+'.txt'});assert.equal(g.pending.size,0);
 for(let n=0;n<3000;n++)g.hint({folder:root,name:'repeat.txt'});
 assert.equal(g.pending.size,1);await wait(35);assert.equal(emitted,1);assert.equal(payload[0].status,'dirty');assert.ok(!JSON.stringify(payload).includes(root));
 for(let n=0;n<3000;n++)g.hint({folder:root,name:'f'+n+'.txt'});
 assert.equal(g.pending.size,0);assert.equal(g.globalUncertain,true);await wait(35);assert.equal(emitted,2);
 assert.equal(g.status('one').status,'uncertain');assert.equal(g.status('two').status,'unknown');g.hint({folder:root,name:'late.txt'});g.close();await wait(35);assert.equal(emitted,2);
});
test('protected scope, restart, root replacement and changed revisions never claim checked',()=>{
 let protectedRoots=[];const g=new GraphDirtyTracker({policy:()=>({protectedRoots})});g.sync(rows);
 const t=g.token('one');protectedRoots=[root];g.hint({folder:root,name:'child.txt'});assert.equal(g.checked(t),false);assert.equal(g.status('one').status,'protected');
 protectedRoots=[];g.sync([{id:'one',root:other,revision:1}]);assert.equal(g.checked(t),false);assert.equal(g.status('one').status,'unknown');
 g.close();const restarted=new GraphDirtyTracker();restarted.sync(rows);assert.equal(restarted.status('one').status,'unknown');restarted.close();
});
test('existing monitor actual watcher event feeds graph hint without creating additional watch or writes',async t=>{
 const folder=await fs.mkdtemp(path.join(os.tmpdir(),'actual-graph-watch-'));t.after(()=>fs.rm(folder,{recursive:true,force:true}));
 const g=new GraphDirtyTracker({delay:5});g.sync([{id:'one',root:folder,revision:1}]);t.after(()=>g.close());
 let reads=0,watches=0;const m=new SourceMonitor({inspect:async()=>{reads++;return {items:[],removed:[]}},watchDirectory:(r,o,cb)=>{watches++;return native.watch(r,o,cb)}});t.after(()=>m.close());m.subscribeHints(e=>g.hint(e));
 await m.poll([folder]);assert.equal(watches,1);assert.equal(reads,1);assert.equal(g.status('one').status,'unknown');
 // Platform watchers may become ready after registration returns (notably
 // macOS under loaded CI). Give the actual native watch repeated real writes
 // to the same synthetic file at bounded intervals; never synthesize a hint.
 const actual=path.join(folder,'actual.txt'),deadline=Date.now()+6000;
 do{await fs.writeFile(actual,'untouched fixture');await wait(125);}while(g.status('one').status==='unknown'&&Date.now()<deadline);

 assert.equal(g.status('one').status,'dirty');assert.equal(watches,1);assert.equal(reads,1);assert.equal(await fs.readFile(path.join(folder,'actual.txt'),'utf8'),'untouched fixture');
 const checked=g.token('one');assert.equal(g.checked(checked),true);
 await m.poll([]);assert.equal(g.status('one').status,'uncertain');
});
test('watcher error/overflow and invalidation are advisory even if subscribers fail',async()=>{
 let callback,watcher;const m=new SourceMonitor({inspect:async()=>({items:[],removed:[]}),watchDirectory:(_r,_o,cb)=>{callback=cb;watcher=new EventEmitter();watcher.close=()=>{};return watcher;}});
 const g=new GraphDirtyTracker();g.sync(rows);const stop=m.subscribeHints(h=>g.hint(h));m.subscribeHints(()=>{throw Error('listener fault')});
 await m.poll([root]);callback('rename',null);assert.equal(g.status('one').status,'uncertain');g.checked(g.token('one'));watcher.emit('error',Error('failed'));assert.equal(g.status('one').status,'uncertain');
 g.checked(g.token('one'));m.invalidate();assert.equal(g.status('one').status,'uncertain');stop();g.checked(g.token('one'));await m.poll([]);assert.equal(g.status('one').status,'checked');m.close();g.close();
});
