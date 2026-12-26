'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{randomUUID,createHash}=require('node:crypto');
const {FinderEditJournal}=require('../../src/main/mac-finder-edit-journal'),E=require('../../src/main/mac-finder-metadata-edit'),F=require('../../src/main/mac-finder-metadata'),attrs=require('../../src/main/posix-xattrs'),{lstatExact}=require('../../src/main/exact-stat');
const action=(mode,fields={})=>({mode,confirmNative:true,...fields});
async function fixture(t){const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'shinian-finder-journal-')));t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));return{root,journal:path.join(root,'private')};}
function proof(st){return{kind:'file',devExact:st.devExact,inoExact:st.inoExact,sizeExact:st.sizeExact,mtimeNsExact:st.mtimeNsExact,ctimeNsExact:st.ctimeNsExact,birthtimeNsExact:st.birthtimeNsExact,mode:st.mode,uid:st.uid,nlink:1}}
test('private exclusive journal persists intent across reopen, rejects replay and never reports uncertain operation as committed',{skip:process.platform==='win32'},async t=>{
 const {root,journal}=await fixture(t),j=new FinderEditJournal(journal),file=path.join(root,'synthetic.txt');await fs.writeFile(file,'fixture');
 const id=randomUUID(),st=await lstatExact(file),hash=createHash('sha256').update('fixture').digest('hex');
 const intent={file,attr:F.ATTRS.macFinderTag,pre:proof(st),before:null,after:E.encodeBinary(['private tag\n6']).toString('base64'),content:hash,otherAttrs:hash};
 await j.ensure();await j.write(id,'intent',intent);
 const f=j.filename(id,'intent');assert.equal((await fs.stat(f)).mode&0o077,0);
 assert.deepEqual(await new FinderEditJournal(journal).status(id),{eventId:id,status:'uncertain'});
 await assert.rejects(j.write(id,'intent',intent),{code:'EEXIST'});
 const forged=randomUUID();await j.write(forged,'intent',intent);await j.write(forged,'committed',{post:{...proof(st),inoExact:'999999'},fingerprint:hash});await assert.rejects(j.status(forged),{code:'FINDER_JOURNAL_UNAVAILABLE'});

 assert.equal(await fs.readFile(file,'utf8'),'fixture');assert.throws(()=>j.filename('../outside','intent'),{code:'FINDER_JOURNAL_UNAVAILABLE'});
 const bad=randomUUID();await fs.symlink(f,j.filename(bad,'intent'));await assert.rejects(j.read(bad,'intent'));
 const moved=journal+'-old';await fs.rename(journal,moved);await fs.mkdir(journal,{mode:0o700});await assert.rejects(j.write(randomUUID(),'intent',intent),{code:'FINDER_JOURNAL_UNAVAILABLE'});
 assert.equal((await fs.readdir(journal)).length,0);
});
test('journal refuses permissive private directory and non-Mac mutation',{skip:process.platform==='win32'},async t=>{
 const {journal,root}=await fixture(t),file=path.join(root,'fixture.txt');await fs.writeFile(file,'fixture');await fs.mkdir(journal,{mode:0o755});await fs.chmod(journal,0o755);
 await assert.rejects(new FinderEditJournal(journal).ensure(),{code:'FINDER_JOURNAL_UNAVAILABLE'});
 if(process.platform!=='darwin')await assert.rejects(new FinderEditJournal(journal).apply(randomUUID(),file,await lstatExact(file),action('addTag',{tag:'example'})),{code:'FINDER_JOURNAL_UNAVAILABLE'});
});
test('actual Mac journal applies and reopens reversible metadata edit, no raw values returned; rejects changed data and uncertain journal',{skip:process.platform!=='darwin'},async t=>{
 const {root,journal}=await fixture(t),file=path.join(root,'fixture.txt'),j=new FinderEditJournal(journal);await fs.writeFile(file,'synthetic bytes');
 const id=randomUUID(),before=await lstatExact(file),result=await j.apply(id,file,before,action('setComment',{comment:'Private example 中文'}));
 assert.equal(result.status,'committed');assert.equal(JSON.stringify(result).includes('Private'),false);assert.equal(F.decodeBinary(attrs.get(file,F.ATTRS.macFinderCommentContains)),'Private example 中文');
 const reopened=new FinderEditJournal(journal);assert.deepEqual(await reopened.status(id),{eventId:id,status:'committed'});
 await assert.rejects(reopened.apply(id,file,await lstatExact(file),action('appendComment',{comment:'duplicate'})),{code:'FINDER_JOURNAL_UNAVAILABLE'});
 await assert.rejects(reopened.undo(id),{code:'FINDER_JOURNAL_UNAVAILABLE'});
 const reverted=await reopened.undo(id,{confirmNative:true});assert.equal(reverted.status,'undone');assert.ok(!attrs.list(file).includes(F.ATTRS.macFinderCommentContains));assert.deepEqual(await reopened.status(id),{eventId:id,status:'undone'});
 await assert.rejects(reopened.undo(id,{confirmNative:true}),{code:'FINDER_JOURNAL_UNAVAILABLE'});
 const tagId=randomUUID(),edit=await reopened.apply(tagId,file,await lstatExact(file),action('addTag',{tag:'Archive',color:'red'}));assert.equal(edit.status,'committed');await fs.appendFile(file,' changed');
 await assert.rejects(reopened.undo(tagId,{confirmNative:true}),{code:'FINDER_JOURNAL_UNAVAILABLE'});assert.deepEqual(await F.matchFinder(file,'macFinderTag','Archive'),{matched:true});assert.equal(await fs.readFile(file,'utf8'),'synthetic bytes changed');
 const refused=randomUUID(),priorWrite=j.write.bind(j);j.write=async(id,phase,data)=>{if(phase==='intent')throw Error('injected durable intent failure');return priorWrite(id,phase,data);};
 await assert.rejects(j.apply(refused,file,await lstatExact(file),action('addTag',{tag:'never-written'})),/injected durable/);
 assert.deepEqual(await F.matchFinder(file,'macFinderTag','never-written'),{matched:false});
 assert.deepEqual(await reopened.status(refused),{eventId:refused,status:'absent'});
 const uncertain=randomUUID();j.write=async(id,phase,data)=>{if(phase==='committed')throw Error('injected durable result failure');return priorWrite(id,phase,data);};
 await assert.rejects(j.apply(uncertain,file,await lstatExact(file),action('addTag',{tag:'uncertain'})),/injected durable/);
 assert.deepEqual(await reopened.status(uncertain),{eventId:uncertain,status:'uncertain'});
 await assert.rejects(reopened.undo(uncertain,{confirmNative:true}),{code:'FINDER_JOURNAL_UNAVAILABLE'});
 await assert.rejects(reopened.apply(uncertain,file,await lstatExact(file),action('addTag',{tag:'uncertain'})),{code:'FINDER_JOURNAL_UNAVAILABLE'});
 assert.deepEqual(await F.matchFinder(file,'macFinderTag','uncertain'),{matched:true});
});

test('actual Mac explicit clear removes only requested attribute and journal restores exact old bytes',{skip:process.platform!=='darwin'},async t=>{
 const {root,journal}=await fixture(t),file=path.join(root,'clear.txt'),j=new FinderEditJournal(journal);await fs.writeFile(file,'synthetic clear fixture');
 const tag=F.ATTRS.macFinderTag,comment=F.ATTRS.macFinderCommentContains,tagBytes=E.encodeBinary(['one\n6','two\n4']),commentBytes=E.encodeBinary('original comment');
 attrs.set(file,tag,tagBytes);attrs.set(file,comment,commentBytes);
 for(const [mode,key,other,old,unrelated] of [['clearTags',tag,comment,tagBytes,commentBytes],['clearComment',comment,tag,commentBytes,tagBytes]]){
  const id=randomUUID(),r=await j.apply(id,file,await lstatExact(file),action(mode));assert.equal(r.status,'committed');assert.ok(!attrs.list(file).includes(key));assert.deepEqual(attrs.get(file,other),unrelated);
  const u=await new FinderEditJournal(journal).undo(id,{confirmNative:true});assert.equal(u.status,'undone');assert.deepEqual(attrs.get(file,key),old);assert.deepEqual(attrs.get(file,other),unrelated);assert.equal(await fs.readFile(file,'utf8'),'synthetic clear fixture');
 }
});
