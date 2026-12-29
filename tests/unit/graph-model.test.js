'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),{buildGraph,validRelative,linkFor,stableId}=require('../../src/main/graph-model.cjs'),{generateHtml}=require('../../src/main/graph-html.cjs');
const f=(id,relative,rest={})=>({id,relative,local:true,regular:true,...rest});
test('only verified regular local relative paths; reserved, hidden, traversal and generated artifacts rejected',()=>{
 const invalid=['/a','../x','a/../x','a\\b','C:/x','foo//bar','a/.hidden/x','文件关系图.html','a/.shinian-retire-copy-x/x','a/CON.txt','a/hi.','a/<bad>.txt'];
 for(const p of invalid)assert.equal(validRelative(p),false,p);
 assert.equal(linkFor('资料 A/100% #1.txt'),'./%E8%B5%84%E6%96%99%20A/100%25%20%231.txt');
 const g=buildGraph({files:[f('a','资料 A/100% #1.txt'),f('b','safe.txt',{local:false}),f('c','link.txt',{link:true}),f('d','protected.txt',{protected:true}),f('e','secret.txt',{private:true}),f('a','other.txt')]});
 assert.deepEqual(g.nodes.map(x=>x.id),['a']);assert.equal(g.rejected.files,5);
});
test('stable keys, edge evidence allowlist, duplicates and orphan endpoints',()=>{
 assert.equal(stableId('volume','file'),stableId('volume','file'));assert.notEqual(stableId('volume','file'),stableId('volume','other'));
 const g=buildGraph({files:[f('a','a.txt'),f('b','b.txt')],relations:[{from:'a',to:'b',type:'similar',confidence:.8,evidence:'token-overlap'},{from:'b',to:'a',type:'similar',confidence:.9,evidence:'token-overlap'},{from:'a',to:'b',type:'reference',confidence:1,evidence:'private path not exported'},{from:'a',to:'z',type:'manual',confidence:1},{from:'a',to:'b',type:'manual',confidence:4}]});
 assert.equal(g.edges.length,2);assert.equal(g.edges[1].evidence,'unspecified');assert.equal(g.rejected.relations,3);
});
test('only intended fields exported; tags opt-in, JSON injection escaped, no absolute/private inputs',()=>{
 const input={files:[f('a','a.txt',{tags:['</script><script>alert(1)</script>'],absolute:'/private/root',text:'private contents'})]};
 const defaultGraph=buildGraph(input);assert.deepEqual(defaultGraph.nodes[0].tags,[]);
 const html=generateHtml({...input,includeTags:true});assert.ok(!html.includes('</script><script>alert(1)'));assert.ok(!html.includes('/private/root'));assert.ok(!html.includes('private contents'));assert.match(html,/connect-src 'none'/);assert.ok(html.includes('\\u003c/script'));
});
test('large graph has bounded counts and excludes invalid external data',()=>{
 const files=Array.from({length:50001},(_,i)=>f('n'+i,'project/f'+i+'.txt'));const g=buildGraph({files});assert.equal(g.nodes.length,50000);assert.equal(g.truncated,true);
});
