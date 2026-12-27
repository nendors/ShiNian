'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{execFileSync}=require('node:child_process');
const system=require('../../src/main/filesystem'),{proofOf}=require('../../src/main/recovery-format'),{evaluateRuleConditions:evaluate,evaluateOrderedRules,validateRuleConditions}=require('../../src/main/rule-sources');
const provider=process.platform==='win32'?'windowsShare':'posixFlock';
const rule=(provider,blocked,action='ignore')=>({id:'native-lock',enabled:true,action,conditionVersion:2,conditionTree:{type:'group',op:'all',children:[{type:'condition',key:'nativeLock',value:{provider,blocked}}]}});
async function fixture(t){const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'shinian-native-lock-'))),file=path.join(root,'文件.txt');await fs.writeFile(file,'independent fixture original');t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));return{root,file};}
test('native lock rule is platform specific, unknown blocks fallback, and never authorizes direct recycling',async t=>{
 const f=await fixture(t),actual=await system.lstat(f.file),other=process.platform==='win32'?'macImmutable':'windowsShare';
 assert.throws(()=>validateRuleConditions(rule(provider,true,'trash')),/不允许直接触发回收站/);
 assert.throws(()=>validateRuleConditions(rule('unknown',true)),{code:'RULE_SCHEMA_INVALID'});
 assert.throws(()=>validateRuleConditions(rule(provider,'yes')),{code:'RULE_SCHEMA_INVALID'});
 const result=await evaluateOrderedRules([rule(other,false),{id:'fallback',enabled:true,action:'trash'}],f.file,actual);
 assert.equal(result.winner,null);assert.equal(result.evidence.blocked,true);assert.equal(result.error.code,'RULE_METADATA_UNAVAILABLE');
 const protectedResult=await evaluateOrderedRules([rule(provider,false),{id:'fallback',enabled:true,action:'trash'}],f.file,actual,{protectedRoots:[f.root]});
 assert.equal(protectedResult.winner,null);assert.equal(protectedResult.evidence.blocked,true);assert.match(protectedResult.error.message,/同步保护/);
 const old=proofOf(actual);await fs.rename(f.file,path.join(f.root,'prior.txt'));await fs.writeFile(f.file,'replacement');
 await assert.rejects(system.nativeLockState(f.file,provider,old),{code:'RULE_METADATA_UNAVAILABLE'});
 assert.equal(await fs.readFile(path.join(f.root,'prior.txt'),'utf8'),'independent fixture original');
});
test('real independent native holder gives conflict evidence and releases normally without changing original bytes',async t=>{
 const f=await fixture(t),expected=await system.lstat(f.file),proof=proofOf(expected),clear=rule(provider,false),locked=rule(provider,true);
 assert.equal((await evaluate(clear,f.file,expected)).matched,true);
 const release=await require('../fixtures/native-lock-holder.cjs').hold(f.file,path.join(f.root,'build'));
 try{
  const verdict=await evaluate(locked,f.file,await system.lstat(f.file));assert.equal(verdict.matched,true);assert.match(verdict.checks.find(x=>x.key==='nativeLock').detail,/冲突/);
  assert.equal((await evaluate(clear,f.file,await system.lstat(f.file))).matched,false);
 }finally{await release();}
 assert.equal((await evaluate(clear,f.file,await system.lstat(f.file))).matched,true);
 const after=await system.lstat(f.file);assert.equal(after.sizeExact,proof.sizeExact);assert.equal(after.inoExact,proof.inoExact);assert.equal(after.mtimeNsExact,proof.mtimeNsExact);assert.equal(await fs.readFile(f.file,'utf8'),'independent fixture original');
});
test('macOS native immutable flag is distinct from Unix write bits; probe never clears it',{skip:process.platform!=='darwin'},async t=>{
 const f=await fixture(t),clear=rule('macImmutable',false),locked=rule('macImmutable',true);
 // Separate synthetic native test executable; do not depend on the location
 // or installation of a platform chflags command and never add an unlock
 // operation to the deployed read-only probe.
 const source=path.join(f.root,'set-flag.c'),binary=path.join(f.root,'set-flag');
 await fs.writeFile(source,'#define _DARWIN_C_SOURCE 1\n#include <sys/stat.h>\n#include <string.h>\nint main(int argc,char **argv){struct stat st;if(argc!=3||lstat(argv[1],&st)||!S_ISREG(st.st_mode))return 1;unsigned int wanted=st.st_flags;if(!strcmp(argv[2],"1"))wanted|=UF_IMMUTABLE;else if(!strcmp(argv[2],"0"))wanted&=~UF_IMMUTABLE;else return 2;if(chflags(argv[1],wanted)||lstat(argv[1],&st)||st.st_flags!=wanted)return 3;return 0;}\n');
 execFileSync('/usr/bin/xcrun',['clang','-Wall','-Wextra','-Werror',source,'-o',binary]);
 assert.equal((await evaluate(clear,f.file,await system.lstat(f.file))).matched,true);
 try{
  execFileSync(binary,[f.file,'1']);
  const before=await system.lstat(f.file);assert.notEqual(before.mode&0o222,0);
  assert.equal((await evaluate(locked,f.file,before)).matched,true);
  assert.equal((await evaluate(locked,f.file,await system.lstat(f.file))).matched,true);
  assert.equal(await fs.readFile(f.file,'utf8'),'independent fixture original');
 }finally{execFileSync(binary,[f.file,'0']);}
 assert.equal((await evaluate(clear,f.file,await system.lstat(f.file))).matched,true);
});
