'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
test('published parity matrix contains each of its 72 promised acceptance IDs exactly once',()=>{
  const md=fs.readFileSync(path.join(__dirname,'../../docs/HAZEL_FULL_PARITY_2_0.md'),'utf8');
  const actual=[...md.matchAll(/^\| ([CXM]\d{2}) \| ([^|\n]+) \| ([^|\n]+) \| ([^|\n]+) \|$/gm)].map(m=>m[1]);
  const expected=[['C',21],['X',31],['M',20]].flatMap(([prefix,count])=>Array.from({length:count},(_,i)=>prefix+String(i+1).padStart(2,'0')));
  assert.equal(new Set(actual).size,actual.length,'duplicate acceptance ID');
  assert.deepEqual(actual,expected,'the checklist may not silently lose rows during a documentation cleanup');
});

test('all leaf headings in project documentation contain actual guidance rather than empty placeholders',()=>{
  const root=path.join(__dirname,'../../docs');
  for(const entry of fs.readdirSync(root,{withFileTypes:true})){
    if(!entry.isFile()||!entry.name.endsWith('.md'))continue;
    const lines=fs.readFileSync(path.join(root,entry.name),'utf8').split(/\r?\n/);
    let fence=null,prior=null;
    const verify=(nextLevel)=>{if(prior&&nextLevel<=prior.level)assert.ok(prior.hasContent,entry.name+': empty section '+prior.title);};
    for(const line of lines){
      const marker=line.match(/^\s*(`{3,}|~{3,})/);
      if(marker){if(!fence)fence=marker[1];else if(marker[1][0]===fence[0]&&marker[1].length>=fence.length)fence=null;if(prior)prior.hasContent=true;continue;}
      if(fence)continue;
      const h=line.match(/^(#{1,6})\s+(.+)$/);
      if(h){verify(h[1].length);prior={level:h[1].length,title:h[2],hasContent:false};}
      else if(prior&&line.trim())prior.hasContent=true;
    }
    verify(0);
  }
});
