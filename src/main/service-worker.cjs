const instances=new Map();
let currentId,lastProgress=0,lastPhase;
const progress=(...value)=>{const detail=value[1];if(detail?.hash||detail?.phase!==lastPhase||Date.now()-lastProgress>=100){lastPhase=detail?.phase;lastProgress=Date.now();process.send?.({id:currentId,progress:value});}};
function service(kind,options){
  if(instances.has(kind))return instances.get(kind);
  let instance;
  if(kind==='index'){const {DuplicateIndex}=require('./duplicate-index');instance=new DuplicateIndex(options.file,progress);}
  else if(kind==='dates'){const {DateNormalizer}=require('./dates');instance=new DateNormalizer(progress,null,options);}
  else if(kind==='filesystem')instance=require('./filesystem-worker');
  else throw new Error('未知的后台服务');
  instances.set(kind,instance);return instance;
}
let tail=Promise.resolve();
process.on('message',request=>{tail=tail.then(async()=>{
  currentId=request.id;lastProgress=0;const opened=[];try{
    const instance=service(request.kind,request.options);
    const wrap=value=>{if(!value?.manifest)return value;const {DiskSnapshot}=require('./entry-store');const snapshot=new DiskSnapshot(value);opened.push(snapshot);return snapshot;};
    if(request.kind==='index'&&request.method==='check'&&request.args[1])request.args[1]=new Map([...request.args[1]].map(([source,value])=>[source,wrap(value)]));
    if(request.kind==='index'&&request.method==='verifySource')request.args[1]=wrap(request.args[1]);
    if(typeof instance[request.method]!=='function'||request.method.startsWith('_'))throw new Error('无效后台操作');
    const result=await instance[request.method](...request.args,...(request.kind==='filesystem'?[progress]:[]));
    if(request.kind==='index'&&request.method==='check')result.snapshots=new Map([...result.snapshots].map(([source,value])=>[source,value.token||value]));
    for(const snapshot of opened)snapshot.close();opened.length=0;
    process.send?.({id:request.id,result});
  }
  catch(error){process.send?.({id:request.id,error:{message:error.message,code:error.code,path:error.path,retainedTarget:error.retainedTarget}});}
  finally{for(const snapshot of opened)snapshot.close();}
});});
process.on('disconnect',()=>{for(const instance of instances.values())instance.close?.();process.exit();});
