const { execFile }=require('node:child_process');
const {promisify}=require('node:util');
const path=require('node:path');
const fs=require('node:fs/promises');
const run=promisify(execFile);
function validateSchedule(value={mode:'realtime'}){
  if(!['realtime','interval','daily'].includes(value.mode))throw new Error('无效计划类型');
  const minutes=Number(value.minutes??30),time=value.time||'09:00';
  if(!Number.isInteger(minutes)||minutes<1||minutes>10080)throw new Error('间隔需为 1–10080 分钟');
  if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(time))throw new Error('请输入有效时间');
  return{mode:value.mode,minutes,time};
}
function due(schedule,lastRun,now=new Date()){
  if(schedule.mode==='realtime')return false;
  if(schedule.mode==='interval')return now.getTime()-Number(lastRun||0)>=schedule.minutes*60000;
  const [hour,minute]=schedule.time.split(':').map(Number),start=new Date(now);start.setHours(hour,minute,0,0);
  return now>=start&&Number(lastRun||0)<start.getTime();
}
async function runScript(script,source,target){
  const absolute=path.resolve(script);if(!(await fs.stat(absolute)).isFile())throw new Error('脚本路径不是文件');
  const extension=path.extname(absolute).toLowerCase();let executable,args,env={...process.env};
  if(extension==='.js'||extension==='.cjs'){executable=process.execPath;args=[absolute,source,target];if(process.versions.electron)env.ELECTRON_RUN_AS_NODE='1';}
  else if(extension==='.ps1'&&process.platform==='win32'){executable=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');args=['-NoProfile','-NonInteractive','-File',absolute,source,target];}
  else if(extension==='.sh'&&process.platform!=='win32'){executable='/bin/sh';args=[absolute,source,target];}
  else throw new Error('支持 JS/CJS、Windows PowerShell 和 macOS shell 脚本');
  const result=await run(executable,args,{env,windowsHide:true,timeout:60000,maxBuffer:1024*1024,cwd:path.dirname(absolute)});
  return {stdout:result.stdout.slice(0,10000),stderr:result.stderr.slice(0,10000)};
}
const tagProgram=`ObjC.import('Foundation'); function run(args){const url=$.NSURL.fileURLWithPath(args[0]);const result=Ref(),error=Ref();if(!url.getResourceValueForKeyError(result,$.NSURLTagNamesKey,error))throw Error('无法读取 Finder 标签');const before=ObjC.deepUnwrap(result[0])||[];if(args[1]){const tags=JSON.parse(args[1]);if(!url.setResourceValueForKeyError($(tags),$.NSURLTagNamesKey,error))throw Error('无法写入 Finder 标签');return JSON.stringify(tags);}return JSON.stringify(before);}`;
async function readTags(file){if(process.platform!=='darwin')throw new Error('Finder 标签仅支持 macOS');return JSON.parse((await run('/usr/bin/osascript',['-l','JavaScript','-e',tagProgram,file],{timeout:10000,maxBuffer:65536})).stdout);}
async function writeTags(file,tags){if(process.platform!=='darwin')throw new Error('Finder 标签仅支持 macOS');await run('/usr/bin/osascript',['-l','JavaScript','-e',tagProgram,file,JSON.stringify(tags)],{timeout:10000,maxBuffer:65536});}
module.exports={validateSchedule,due,runScript,readTags,writeTags};
