'use strict';
const {parentPort}=require('node:worker_threads');
// Match ECMAScript regular expressions with the same flags as 1.4. Never
// execute these expressions on Electron's main thread.
const patterns=new Map();
parentPort.on('message',({id,pattern,input,mode})=>{
  try{
    let regex=patterns.get(pattern);
    if(!regex){
      regex=new RegExp(pattern,'i');
      if(patterns.size>=128)patterns.delete(patterns.keys().next().value);
    }else patterns.delete(pattern);
    patterns.set(pattern,regex);
    if(mode==='capture'){const match=regex.exec(input),entries=match?Object.entries(match.groups||{}).filter(([,v])=>v!==undefined):[];if(entries.length>16||entries.some(([k,v])=>k.length>32||typeof v!=='string'||v.length>240))throw Error('命名捕获结果超出限制');parentPort.postMessage({id,matched:!!match,captures:entries});}
    else parentPort.postMessage({id,matched:regex.test(input)});
  }catch(error){parentPort.postMessage({id,error:error.message,code:error instanceof SyntaxError?'RULE_REGEX_INVALID':'RULE_REGEX_SERVICE'});}
});

parentPort.postMessage({ready:true});
