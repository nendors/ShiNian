const instances=new Map();
let currentId,lastProgress=0,lastPhase;
const progress=(...value)=>{const detail=value[1];if(detail?.hash||detail?.phase!==lastPhase||Date.now()-lastProgress>=100){lastPhase=detail?.phase;lastProgress=Date.now();process.send?.({id:currentId,progress:value});}};
function service(kind,options){
  if(instances.has(kind))return instances.get(kind);
  let instance;
  if(kind==='index'){const {DuplicateIndex}=require('./duplicate-index');instance=new DuplicateIndex(options.file,progress);}
  else if(kind==='dates'){const {DateNormalizer}=require('./dates');instance=new DateNormalizer(progress,null,options);}
  else if(kind==='filesystem')instance=require('./filesystem-worker');
  else if(kind==='history-archive'){
    const {HistoryArchive}=require('./history-archive'),archive=new HistoryArchive(options.file);
    instance={
      observeText:(text,expectedId)=>archive.observeDurable(JSON.parse(text),expectedId),
      prepareText:(text,expectedId,expectedDigest)=>archive.prepare(JSON.parse(text),{expectedId,expectedDigest}),
      assertAnchor:(expectedId,expectedDigest)=>archive.assertAnchor(expectedId,expectedDigest),
      commit:token=>archive.commit(token),
      reconcileShadow:(text,expectedId,expectedDigest)=>{
        archive.assertAnchor(expectedId,expectedDigest);
        const current=archive.status().committed;if(!current||current.digest!==expectedDigest)throw Error('已确认历史摘要已变化');
        // pageCommitted checks the ENTIRE ordered backup and every row hash,
        // not just the one display page. Only then may the shadow be built.
        const checked=archive.pageCommitted(current.id,0,expectedId);
        if(checked.digest!==expectedDigest||checked.count!==current.count)throw Error('已确认备份对账失败');
        archive.assertAnchor(expectedId,expectedDigest);
        const {HistoryShadowIndex}=require('./history-shadow-index');
        const result=new HistoryShadowIndex(options.file+'.shadow.sqlite').reconcile(text,{archiveId:expectedId,generation:current.id,digest:checked.digest,count:checked.count});
        archive.assertAnchor(expectedId,expectedDigest);return result;
      },
      status:(expectedId)=>{if(expectedId!=null)archive.assertAnchor(expectedId);return archive.status();},
      page:(generation,offset,expectedId,options)=>archive.pageCommitted(generation,offset,expectedId,options),
      exportData:(generation,expectedId)=>{if(expectedId!=null)archive.assertAnchor(expectedId);const snapshot=archive.latestCommitted(generation);return {generation:snapshot.id,count:snapshot.count,digest:snapshot.digest,text:JSON.stringify({format:'shinian-history-archive',version:1,generation:snapshot.id,digest:snapshot.digest,count:snapshot.count,committedAt:snapshot.committedAt,history:snapshot.history},null,2)};}
    };
  }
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
  catch(error){process.send?.({id:request.id,error:{message:error.message,code:error.code,syscall:error.syscall,path:error.path,retainedTarget:error.retainedTarget}});}
  finally{for(const snapshot of opened)snapshot.close();}
});});
process.on('disconnect',()=>{for(const instance of instances.values())instance.close?.();process.exit();});
