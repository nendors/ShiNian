const fs=require('node:fs/promises');
const {createReadStream,createWriteStream}=require('node:fs');
const {pipeline}=require('node:stream/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
let lastReport=0,requestId;
function send(value){process.stdout.write(JSON.stringify({id:requestId,...value})+'\n');}
async function copy(source,target,context,relative=''){
  const stat=await fs.lstat(source);send({type:'progress',file:source,bytesRead:0,bytesTotal:stat.isFile()?stat.size:null});
  context.hash.update(JSON.stringify([relative,stat.isSymbolicLink()?'link':stat.isDirectory()?'directory':'file']));
  if(stat.isSymbolicLink()){context.hash.update(await fs.readlink(source));await fs.cp(source,target,{verbatimSymlinks:true,force:false,errorOnExist:true});return;}
  if(stat.isDirectory()){
    await fs.mkdir(target,{recursive:true,mode:stat.mode});for(const name of (await fs.readdir(source)).sort())await copy(path.join(source,name),path.join(target,name),context,path.join(relative,name));
  }else if(stat.isFile()){
    let bytesRead=0;const hash=createHash('sha256'),input=createReadStream(source);input.on('data',chunk=>{hash.update(chunk);bytesRead+=chunk.length;if(Date.now()-lastReport>=250){lastReport=Date.now();send({type:'progress',file:source,bytesRead,bytesTotal:stat.size});}});
    await pipeline(input,createWriteStream(target,{mode:stat.mode}));
    await fs.chmod(target,stat.mode);
    context.hash.update(hash.digest());
  }else throw Object.assign(new Error('暂不支持该文件类型'),{code:'UNSUPPORTED_FILE',path:source});
  await fs.utimes(target,stat.atime,stat.mtime);
}
async function run(source,target){const context={hash:createHash('sha256')};await copy(source,target,context);return{fingerprint:context.hash.digest('hex')};}
if(process.argv[2]==='--server'){
  let tail=Promise.resolve();require('node:readline').createInterface({input:process.stdin}).on('line',line=>{tail=tail.then(async()=>{let request;try{request=JSON.parse(line);requestId=request.id;const result=await run(request.source,request.target);send({type:'done',result});}catch(error){send({type:'error',message:error.message,code:error.code,path:error.path});}});});
}else run(process.argv[2],process.argv[3]).then(result=>send({type:'done',result})).catch(error=>{send({type:'error',message:error.message,code:error.code,path:error.path});process.exitCode=1;});
