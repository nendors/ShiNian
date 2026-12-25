'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),S=require('../../src/main/mac-shortcuts-action'),{validateWorkflow}=require('../../src/main/workflow-schema');
const a={name:'归档 · 安全检查',id:'ABCDEF01-1234-4567-89AB-CDEF01234567'},b={name:'Same (name)',id:'ABCDEF02-1234-4567-89AB-CDEF01234567'};
test('strictly parse installed Shortcuts identifiers, preserve exact case and reject ambiguous/unknown representations',()=>{
 assert.deepEqual(S.parseList(a.name+' ('+a.id+')\n'+b.name+' ('+b.id+')\n'),[a,b]);assert.deepEqual(S.parseList(''),[]);
 assert.throws(()=>S.parseList('Only ambiguous name'),/可验证标识/);
 assert.throws(()=>S.parseList(a.name+' ('+a.id+')\nOther ('+a.id.toLowerCase()+')'),/重复/);
 assert.ok(S.samePlan(a,a));assert.equal(S.samePlan(a,{...a,id:a.id.toLowerCase()}),false);assert.equal(S.samePlan(a,{...a,name:'changed'}),false);
});
test('explicit authorization acknowledges mutable system content and never imports arbitrary local shortcut fields',async()=>{
 const input={id:'mac',type:'macShortcut',shortcut:{...a,unknown:'secret'},confirmExternal:true,confirmMutable:true};
 const rule={action:'copy',workflowVersion:1,workflow:[input]};assert.deepEqual(validateWorkflow(rule)[0].shortcut,a);
 assert.throws(()=>validateWorkflow({...rule,workflow:[{...input,confirmMutable:false}]}),/明确授权/);
 if(process.platform!=='darwin')await assert.rejects(S.listShortcuts(),/当前系统不支持/);
});
test('actual macOS Shortcuts CLI registry read if available, never run an unrelated installed shortcut',{skip:process.platform!=='darwin'},async()=>{
 try{const rows=await S.listShortcuts();assert.ok(Array.isArray(rows));assert.ok(rows.every(S.validBinding));console.log('SHORTCUTS_REGISTRY_NATIVE_AVAILABLE '+rows.length);}
 catch(e){assert.match(e.message,/清单不可用|未返回可验证标识/);console.log('SHORTCUTS_REGISTRY_NATIVE_UNAVAILABLE');}
});
