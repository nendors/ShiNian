'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const E=require('../../src/main/mac-finder-metadata-edit'),F=require('../../src/main/mac-finder-metadata'),attrs=require('../../src/main/posix-xattrs'),{lstatExact}=require('../../src/main/exact-stat');
const action=(mode,fields={})=>({mode,confirmNative:true,...fields}),raw=F.decodeBinary;
test('bounded binary plist writer round-trips scalar, empty and flat arrays, including Unicode and long lengths',()=>{
 for(const v of ['',[],['Archive\n6','合同\n4','😀\n2'],'a'.repeat(128),'\ufeffa','中文😀',Array.from({length:128},(_,i)=>'条目'+i), 'a'.repeat(16384)])assert.deepEqual(raw(E.encodeBinary(v)),v);
 for(const v of [[['nested']],{bad:true},'\ud800','a'.repeat(16385),Array(129).fill('x')])assert.throws(()=>E.encodeBinary(v),{code:'FINDER_EDIT_UNAVAILABLE'});
});
test('native tag edit plan preserves unrelated ordering, raw spelling, existing color and exact old bytes',()=>{
 const old=E.encodeBinary(['Archive\n6','Cafe\u0301\n4','Plain']);
 let x=E.planEdit(old,action('addTag',{tag:'Archive',color:'green'}));assert.equal(x.changed,false);assert.equal(x.after,old);
 x=E.planEdit(old,action('addTag',{tag:'新标签',color:'green'}));assert.equal(x.changed,true);assert.equal(x.before,old);assert.deepEqual(raw(x.after),['Archive\n6','Cafe\u0301\n4','Plain','新标签\n2']);
 x=E.planEdit(old,action('setTagColor',{tag:'Café',color:'orange'}));assert.deepEqual(raw(x.after),['Archive\n6','Cafe\u0301\n7','Plain']);
 x=E.planEdit(old,action('removeTag',{tag:'Café'}));assert.deepEqual(raw(x.after),['Archive\n6','Plain']);
 assert.equal(E.planEdit(null,action('removeTag',{tag:'absent'})).changed,false);
 assert.deepEqual(raw(E.planEdit(null,action('addTag',{tag:'new'})).after),['new\n0']);
 assert.throws(()=>E.planEdit(old,action('setTagColor',{tag:'absent',color:'red'})),{code:'FINDER_EDIT_UNAVAILABLE'});
 assert.throws(()=>E.planEdit(E.encodeBinary(['Café\n4','Cafe\u0301\n6']),action('removeTag',{tag:'Café'})),{code:'FINDER_EDIT_UNAVAILABLE'});
 assert.throws(()=>E.planEdit(old,{mode:'addTag',tag:'a'}),{code:'FINDER_EDIT_UNAVAILABLE'});
 assert.throws(()=>E.planEdit(old,action('addTag',{tag:'bad\n6'})),{code:'FINDER_EDIT_UNAVAILABLE'});
 assert.throws(()=>E.planEdit(old,action('addTag',{tag:'new',color:'unknown'})),{code:'FINDER_EDIT_UNAVAILABLE'});
});
test('native comment plan append never discards old content, no change preserves original bytes',()=>{
 const before=E.encodeBinary('Private 中文😀');const x=E.planEdit(before,action('appendComment',{comment:'second'}));assert.deepEqual(raw(x.after),'Private 中文😀\nsecond');assert.equal(x.before,before);
 assert.equal(E.planEdit(before,action('setComment',{comment:'Private 中文😀'})).after,before);
 assert.equal(raw(E.planEdit(null,action('setComment',{comment:'new'})).after),'new');
 for(const c of ['', '  ', 'x\0y','\ud800','x'.repeat(16384)])assert.throws(()=>E.planEdit(before,action('appendComment',{comment:c})),{code:'FINDER_EDIT_UNAVAILABLE'});
});
test('non-Mac refuses native edit without creating a file',{skip:process.platform==='darwin'},async()=>{await assert.rejects(E.inspect(path.resolve('nonexistent.txt'),action('addTag',{tag:'a'})),{code:'FINDER_EDIT_UNAVAILABLE'});});
test('actual macOS Finder CAS edits only isolated owned file metadata; exact bytes are restored and stale snapshots rejected',{skip:process.platform!=='darwin'},async t=>{
 const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'shinian-finder-edit-'))),file=path.join(root,'fixture.txt');
 t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));await fs.writeFile(file,'private synthetic bytes');
 const p=await E.inspect(file,action('addTag',{tag:'Archive',color:'red'}));assert.equal(p.before,null);
 let st=await E.applyRecorded(file,p.st,p.attr,p.before,p.after);assert.deepEqual(await F.matchFinder(file,'macFinderColor','red'),{matched:true});
 assert.equal(await fs.readFile(file,'utf8'),'private synthetic bytes');
 const next=await E.inspect(file,action('addTag',{tag:'合同',color:'blue'}));assert.deepEqual(next.before,p.after);st=await E.applyRecorded(file,next.st,next.attr,next.before,next.after);assert.deepEqual(await F.matchFinder(file,'macFinderTag','合同'),{matched:true});
 await assert.rejects(E.applyRecorded(file,next.st,next.attr,next.after,next.before),{code:'FINDER_EDIT_UNAVAILABLE'});
 await assert.rejects(E.applyRecorded(file,st,next.attr,p.after,p.before),{code:'FINDER_EDIT_UNAVAILABLE'});
 assert.deepEqual(attrs.get(file,next.attr),next.after);
 st=await E.applyRecorded(file,st,next.attr,next.after,next.before);assert.deepEqual(attrs.get(file,next.attr),p.after);
 st=await E.applyRecorded(file,st,p.attr,p.after,p.before);assert.ok(!attrs.list(file).includes(p.attr));
 const comment=await E.inspect(file,action('setComment',{comment:'old 注释'}));st=await E.applyRecorded(file,comment.st,comment.attr,comment.before,comment.after);
 const append=await E.inspect(file,action('appendComment',{comment:'new'}));st=await E.applyRecorded(file,append.st,append.attr,append.before,append.after);assert.deepEqual(raw(attrs.get(file,append.attr)),'old 注释\nnew');
 st=await E.applyRecorded(file,st,append.attr,append.after,append.before);assert.deepEqual(attrs.get(file,append.attr),comment.after);
 st=await E.applyRecorded(file,st,comment.attr,comment.after,comment.before);assert.ok(!attrs.list(file).includes(comment.attr));
 const hard=path.join(root,'hard.txt');await fs.link(file,hard);await assert.rejects(E.inspect(file,action('addTag',{tag:'no'})),{code:'FINDER_EDIT_UNAVAILABLE'});
 assert.equal(await fs.readFile(hard,'utf8'),'private synthetic bytes');await fs.unlink(hard);
 const link=path.join(root,'link.txt');await fs.symlink(file,link);await assert.rejects(E.inspect(link,action('addTag',{tag:'no'})),{code:'FINDER_EDIT_UNAVAILABLE'});
 assert.equal(await fs.readFile(file,'utf8'),'private synthetic bytes');
});

test('explicit clear preserves exact old bytes, missing attribute is no-op, malformed old values refuse',()=>{
 const tag=E.encodeBinary(['Archive\n6','合同\n4']),comment=E.encodeBinary('Private 注释');
 assert.deepEqual(E.validateAction(action('clearTags')),{mode:'clearTags',confirmNative:true});
 assert.deepEqual(E.validateAction(action('clearComment')),{mode:'clearComment',confirmNative:true});
 assert.throws(()=>E.validateAction({mode:'clearTags'}),/明确确认/);
 for(const [mode,old,attr] of [['clearTags',tag,F.ATTRS.macFinderTag],['clearComment',comment,F.ATTRS.macFinderCommentContains]]){
  const plan=E.planEdit(old,action(mode));assert.equal(plan.attr,attr);assert.equal(plan.before,old);assert.equal(plan.after,null);assert.equal(plan.changed,true);assert.equal(E.planEdit(null,action(mode)).changed,false);
  assert.throws(()=>E.planEdit(Buffer.from('invalid'),action(mode)));
 }
 assert.throws(()=>E.planEdit(comment,action('clearTags')));assert.throws(()=>E.planEdit(tag,action('clearComment')));
});
