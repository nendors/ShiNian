(function(root){
  // Pinyin initial search (e.g. "fp" finds "发票"). Initials come from the ICU pinyin collation,
  // so no dictionary is bundled; rare characters may land in a neighbouring initial.
  const BOUNDS=[['a','阿'],['b','芭'],['c','擦'],['d','搭'],['e','蛾'],['f','发'],['g','噶'],['h','哈'],['j','击'],['k','喀'],['l','垃'],['m','妈'],['n','拿'],['o','哦'],['p','啪'],['q','期'],['r','然'],['s','撒'],['t','塌'],['w','挖'],['x','昔'],['y','压'],['z','匝']];
  let collator=null;
  try{const candidate=new Intl.Collator('zh-CN-u-co-pinyin');if(/^zh/i.test(candidate.resolvedOptions().locale))collator=candidate;}catch{}
  const cache=new Map();
  function initial(character){
    if(!collator)return '';
    for(let i=BOUNDS.length-1;i>=0;i--)if(collator.compare(character,BOUNDS[i][1])>=0)return BOUNDS[i][0];
    return '';
  }
  function initialsOfRun(run){
    let value=cache.get(run);
    if(value===undefined){value=[...run].map(initial).join('');if(cache.size>=5000)cache.clear();cache.set(run,value);}
    return value;
  }
  function initials(text){return(String(text).match(/[\u4e00-\u9fff]+/g)||[]).map(initialsOfRun);}
  function matches(text,query){
    const needle=String(query||'').trim().toLocaleLowerCase();
    if(!needle)return true;
    const value=String(text);
    if(value.toLocaleLowerCase().includes(needle))return true;
    if(!collator||!/^[a-z]{2,}$/.test(needle))return false;
    return initials(value).some(run=>run.includes(needle));
  }
  const api={initials,matches};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.PinyinSearch=api;
})(globalThis);
