const fs=require('node:fs/promises');
const path=require('node:path');
const {Worker}=require('node:worker_threads');

function normalize(value={}){
  if(!value||typeof value!=='object')throw new Error('无效的监控排除设置');
  const list=(items,label)=>{if(!Array.isArray(items)||items.length>100)throw new Error(`${label}最多 100 项`);return [...new Set(items.map(item=>{if(typeof item!=='string'||item.length>512)throw new Error(`${label}每项最多 512 字符`);return item.trim();}).filter(Boolean))];};
  const names=list(value.names??[],'排除名称'),patterns=list(value.patterns??[],'正则表达式'),caseSensitive=value.caseSensitive===true;
  for(const [index,pattern] of patterns.entries())try{new RegExp(pattern,caseSensitive?'':'i');}catch(error){throw new Error(`第 ${index+1} 条正则无效：${error.message}`);}
  return{names,patterns,caseSensitive};
}
function matcher(value){
  const rule=normalize(value),names=new Set(rule.names.map(name=>rule.caseSensitive?name:name.toLocaleLowerCase())),patterns=rule.patterns.map(pattern=>new RegExp(pattern,rule.caseSensitive?'':'i'));
  return name=>names.has(rule.caseSensitive?name:name.toLocaleLowerCase())||patterns.some(pattern=>pattern.test(name));
}
async function matchedNames(names,value,timeout=2000){
  const rule=normalize(value);
  if(!names.length||!rule.patterns.length){const matches=matcher(rule);return new Set(names.filter(matches));}
  // User expressions run outside Electron's main thread; excessive backtracking
  // fails the whole check instead of letting unverified files pass through.
  return new Promise((resolve,reject)=>{
    const worker=new Worker(path.join(__dirname,'watch-exclusions-worker.js'),{workerData:{names,rule}});let settled=false,started=false,executionTimer;
    const finish=(error,result)=>{if(settled)return;settled=true;clearTimeout(startTimer);clearTimeout(executionTimer);worker.terminate();error?reject(error):resolve(new Set(result));};
    // Give a cold worker a defined readiness window; the strict regex
    // computation budget begins only when the worker confirms it is ready.
    const startTimer=setTimeout(()=>finish(new Error('排除正则匹配进程启动超时；本次未整理该监控目录')),10000);
    worker.on('message',message=>{
      if(!started&&message?.ready===true){started=true;clearTimeout(startTimer);executionTimer=setTimeout(()=>finish(new Error('排除正则匹配超时，请简化表达式；本次未整理该监控目录')),timeout);worker.postMessage('start');return;}
      if(started&&Array.isArray(message)){finish(null,message);return;}
      finish(new Error('排除正则进程返回未知结果，停止整理'));
    });
    worker.once('error',error=>finish(error));worker.once('exit',code=>{if(!settled)finish(new Error(`排除匹配进程提前结束：${code}`));});
  });
}
async function preview(folder,value,progress=()=>{}){
  const rule=normalize(value),entries=[];
  // Exact-name-only previews can stream the directory, keeping at most the
  // displayed 200 rows. Regex previews still require the isolated worker.
  if(!rule.patterns.length){
    const matches=matcher(rule),items=[];let scanned=0,total=0;
    for await(const entry of await fs.opendir(folder)){
      if(matches(entry.name)){total++;if(items.length<200)items.push({name:entry.name,path:path.join(folder,entry.name),kind:entry.isDirectory()?'folder':entry.isFile()?'file':'other'});}
      if(++scanned%1000===0)progress('正在预览排除匹配…',{phase:'listing',source:folder,processed:scanned,total:null});
    }
    return{items,scanned,total,truncated:total>items.length};
  }
  for await(const entry of await fs.opendir(folder)){entries.push(entry);if(entries.length%1000===0)progress('正在预览排除匹配…',{phase:'listing',source:folder,processed:entries.length,total:null});}
  const names=await matchedNames(entries.map(entry=>entry.name),rule),items=[];
  for(const entry of entries)if(names.has(entry.name)&&items.length<200)items.push({name:entry.name,path:path.join(folder,entry.name),kind:entry.isDirectory()?'folder':entry.isFile()?'file':'other'});
  return{items,scanned:entries.length,total:names.size,truncated:names.size>items.length};
}
module.exports={normalize,matcher,matchedNames,preview};
