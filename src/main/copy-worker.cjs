const {fs,handleStatExact}=require('./exact-stat');
const {sameRevision}=require('./safe-install');
const {copyNamedStreams,addProof}=require('./windows-streams');
const posixXattrs=require('./posix-xattrs');
const {createReadStream,createWriteStream}=require('node:fs');
const {pipeline}=require('node:stream/promises');
const path=require('node:path');
const {hasSyncPrivatePath}=require('./sync-protection');
const {createHash}=require('node:crypto');
let lastReport=0,requestId;
function send(value){process.stdout.write(JSON.stringify({id:requestId,...value})+'\n');}
async function copy(source,target,context,relative=''){
  if(hasSyncPrivatePath(source)||hasSyncPrivatePath(target))throw Object.assign(new Error('同步客户端内部工作目录，禁止复制'),{code:'SYNC_PRIVATE',path:source});
  const stat=await fs.lstat(source);if(context.expectedSource&&!relative&&(!stat.isFile()||!sameRevision(context.expectedSource,stat)))throw Object.assign(Error('独立保管复制来源修订变化'),{code:'FILE_CHANGED',path:source});send({type:'progress',file:source,bytesRead:0,bytesTotal:stat.isFile()?stat.size:null});
  context.hash.update(JSON.stringify([relative,stat.isSymbolicLink()?'link':stat.isDirectory()?'directory':'file']));
  if(stat.isSymbolicLink()){if(context.exclusive)throw Object.assign(new Error('安全复制不接收符号链接或联接点'),{code:'UNSUPPORTED_FILE',path:source});context.hash.update(await fs.readlink(source));await fs.cp(source,target,{verbatimSymlinks:true,force:false,errorOnExist:true});return;}
  if(stat.isDirectory()){
    await fs.mkdir(target,{recursive:!context.exclusive,mode:context.exclusive?0o700:stat.mode});for(const name of (await fs.readdir(source)).sort())await copy(path.join(source,name),path.join(target,name),context,path.join(relative,name));
    addProof(context.hash,await copyNamedStreams(source,target,stat,await fs.lstat(target),(bytesRead,bytesTotal)=>send({type:'progress',file:source,bytesRead,bytesTotal})));
    posixXattrs.addProof(context.hash,await posixXattrs.copyAttributes(source,target,stat,await fs.lstat(target),(bytesRead,bytesTotal)=>send({type:'progress',file:source,bytesRead,bytesTotal})));
  }else if(stat.isFile()){
    let bytesRead=0,streamProof=[],attributeProof=[];const hash=createHash('sha256');
    const report=chunk=>{hash.update(chunk);bytesRead+=chunk.length;if(Date.now()-lastReport>=250){lastReport=Date.now();send({type:'progress',file:source,bytesRead,bytesTotal:stat.size});}};
    if(context.exclusive){
      // Exclusive handle with durability and metadata on the same inode;
      // never reopen a replaced target by path for writes.
      const output=await fs.open(target,'wx',process.platform==='win32'?stat.mode:stat.mode|0o200);
      let inputHandle,input;
      try{
        inputHandle=await fs.open(source,'r');if(!sameRevision(stat,await handleStatExact(inputHandle)))throw Object.assign(Error('复制打开时来源变化'),{code:'FILE_CHANGED',path:source});
        input=inputHandle.createReadStream({autoClose:false});
        for await(const chunk of input){
          if(context.expectedSource&&bytesRead+chunk.length>stat.size)throw Object.assign(Error('独立保管复制超出来源核验大小'),{code:'FILE_CHANGED',path:source});
          let offset=0;
          while(offset<chunk.length){const {bytesWritten}=await output.write(chunk,offset,chunk.length-offset);if(!bytesWritten)throw Error('复制无写入进展');offset+=bytesWritten;}
          report(chunk);
        }
        if(!sameRevision(stat,await handleStatExact(inputHandle))||!sameRevision(stat,await fs.lstat(source)))throw Object.assign(Error('复制读取期间来源变化'),{code:'FILE_CHANGED',path:source});
        streamProof=await copyNamedStreams(source,target,stat,await handleStatExact(output),(bytesRead,bytesTotal)=>send({type:'progress',file:source,bytesRead,bytesTotal}));
        attributeProof=await posixXattrs.copyAttributes(source,target,stat,await handleStatExact(output),(bytesRead,bytesTotal)=>send({type:'progress',file:source,bytesRead,bytesTotal}));
        await output.chmod(stat.mode);
        await output.utimes(stat.atime,stat.mtime);
        await output.sync();
      }finally{input?.destroy();await inputHandle?.close().catch(()=>{});await output.close();}
    }else{
      const input=createReadStream(source);input.on('data',report);
      await pipeline(input,createWriteStream(target,{mode:process.platform==='win32'?stat.mode:stat.mode|0o200}));
      streamProof=await copyNamedStreams(source,target,stat,await fs.lstat(target),(bytesRead,bytesTotal)=>send({type:'progress',file:source,bytesRead,bytesTotal}));
      attributeProof=await posixXattrs.copyAttributes(source,target,stat,await fs.lstat(target),(bytesRead,bytesTotal)=>send({type:'progress',file:source,bytesRead,bytesTotal}));
      await fs.chmod(target,stat.mode);
    }
    context.hash.update(hash.digest());addProof(context.hash,streamProof);posixXattrs.addProof(context.hash,attributeProof);
  }else throw Object.assign(new Error('暂不支持该文件类型'),{code:'UNSUPPORTED_FILE',path:source});
  if(context.exclusive&&stat.isDirectory()){if(!sameRevision(stat,await fs.lstat(source)))throw Object.assign(Error('复制期间来源目录变化'),{code:'FILE_CHANGED',path:source});await fs.chmod(target,stat.mode);}
  if(!context.exclusive||!stat.isFile())await fs.utimes(target,stat.atime,stat.mtime);
}
async function run(source,target,exclusive=false,expectedSource=null){const context={hash:createHash('sha256'),exclusive,expectedSource};await copy(source,target,context);return{fingerprint:context.hash.digest('hex')};}
if(process.argv[2]==='--server'){
  let tail=Promise.resolve();require('node:readline').createInterface({input:process.stdin}).on('line',line=>{tail=tail.then(async()=>{let request;try{request=JSON.parse(line);requestId=request.id;const result=await run(request.source,request.target,request.exclusive===true,request.expectedSource);send({type:'done',result});}catch(error){send({type:'error',message:error.message,code:error.code,path:error.path});}});});
}else run(process.argv[2],process.argv[3]).then(result=>send({type:'done',result})).catch(error=>{send({type:'error',message:error.message,code:error.code,path:error.path});process.exitCode=1;});
