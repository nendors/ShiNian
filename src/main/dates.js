const fs=require('./exact-stat').fs;
const path=require('node:path');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const run=promisify(execFile);
const {signature}=require('../shared/file-signature');
const {WindowsDateWriter}=require('./date-writer');
const {EntryStore}=require('./entry-store');
const {readExifDate,EXIF_EXTENSIONS}=require('./exif-date');
const {randomUUID}=require('node:crypto');
const {hasSyncPrivatePath}=require('./sync-protection');
const DEFAULT_DATES={enabled:true,includeFolders:true,fixModified:false};
function options(value={}){return{...DEFAULT_DATES,...value};}
function nameYear(name){const match=/(?<!\d)(19\d{2}|20\d{2})\s*年/.exec(path.basename(name));return match?Number(match[1]):null;}
function replaceYear(value,year){const date=new Date(value),month=date.getMonth(),day=date.getDate();date.setDate(1);date.setFullYear(year);date.setMonth(month);date.setDate(Math.min(day,new Date(year,month+1,0).getDate()));return date;}
function analyze(file,stat,value={},exifDate=null){
  const settings=options(value),created=stat.birthtimeMs>0&&Number.isFinite(stat.birthtimeMs)?stat.birthtimeMs:stat.mtimeMs;
  const year=settings.enabled?nameYear(file):null;
  const exif=settings.exif!==false&&exifDate instanceof Date&&Number.isFinite(exifDate.getTime())?exifDate:null;
  const effective=year?replaceYear(created,year):exif||new Date(Math.min(created,stat.mtimeMs));
  if(!Number.isFinite(effective.getTime()))throw new Error('无法读取有效的文件日期');
  const writable=settings.enabled&&(!stat.isDirectory()||settings.includeFolders);
  const creation=year&&writable?replaceYear(created,year).toISOString():null;
  const modified=year&&writable&&settings.fixModified?replaceYear(stat.mtimeMs,year).toISOString():null;
  return{date:effective.toISOString(),dateSource:year?'filename':exif?'exif':stat.mtimeMs<created?'modified':'created',filenameYear:year,originalCreated:new Date(created).toISOString(),originalModified:stat.mtime.toISOString(),creation,modified};
}
// Keep rule metadata separate from raw file proofs. Preview projects only
// dates that the existing normalization policy proposes, and never invents
// a missing birthtime. Execution uses observed post-write metadata.
function ruleMetadata(stat,info,preview=false){
  const birthtimeMs=Number.isFinite(stat.birthtimeMs)&&stat.birthtimeMs>0?stat.birthtimeMs:null;
  const modified=preview&&info?.modified?Date.parse(info.modified):null,created=preview&&info?.creation&&birthtimeMs!==null?Date.parse(info.creation):null;
  const mtimeProjected=Number.isFinite(modified)&&modified!==stat.mtimeMs,creationProjected=Number.isFinite(created)&&created!==birthtimeMs;
  return{type:stat.isDirectory()?'directory':stat.isFile()?'file':'other',size:stat.size,dev:stat.dev,ino:stat.ino,devExact:stat.devExact,inoExact:stat.inoExact,birthtimeNsExact:stat.birthtimeNsExact,mode:Number.isInteger(stat.mode)?stat.mode:null,mtimeMs:mtimeProjected?modified:stat.mtimeMs,birthtimeMs:creationProjected?created:birthtimeMs,ruleTimeProjected:{mtime:mtimeProjected,created:creationProjected},ruleSourceRevision:require('./recovery-format').proofOf(stat)};
}
class DateNormalizer{
  constructor(progress=()=>{},writer=null,{manifestDirectory}={}){this.progress=progress;this.writer=writer;this.windows=new WindowsDateWriter();this.manifestDirectory=manifestDirectory;this.reports=new Map();}
  async write(entries){
    if(!entries.length)return[];
    if(this.writer)return this.writer(entries);
    if(process.platform==='win32'){
      const results=[];
        for(let offset=0;offset<entries.length;offset+=5000){
          const chunk=entries.slice(offset,offset+5000);const data=await this.windows.write(chunk,done=>this.progress('正在写入文件日期…',{phase:'dates',processed:offset+done,total:entries.length}));results.push(...data);
        }
        return results;
    }
    const results=[];
    for(const entry of entries){try{
      const before=await fs.lstat(entry.path),{sameIdentity,changedError}=require('./safe-install');
      if(before.isSymbolicLink()||(!before.isFile()&&!before.isDirectory()))throw changedError(entry.path);
      if(entry.expectedDev!==undefined&&(before.devExact!==entry.expectedDev||before.inoExact!==entry.expectedIno))throw changedError(entry.path);
      if(entry.expectedLength!==null&&entry.expectedLength!==undefined&&before.size!==entry.expectedLength)throw changedError(entry.path);
      if(entry.expectedModified&&before.mtime.toISOString()!==entry.expectedModified||entry.expectedCreated&&before.birthtime.toISOString()!==entry.expectedCreated)throw changedError(entry.path);
      if(entry.creation&&process.platform!=='darwin')throw Error('当前系统无法直接写入创建日期，保留原件');
      let birthHelper;if(process.platform==='darwin'&&(entry.creation||entry.modified)){birthHelper=path.join(__dirname,'platform/macos/set-birthtime');const helper=await fs.lstat(birthHelper);if(!helper.isFile()||helper.isSymbolicLink())throw Error('macOS原生创建日期辅助程序缺失');}
      if(entry.modified)await fs.utimes(entry.path,new Date(entry.accessed),new Date(entry.modified));
      if(process.platform==='darwin'){
        const current=await fs.lstat(entry.path);if(!sameIdentity(before,current))throw changedError(entry.path);
        const want=entry.creation?Date.parse(entry.creation):before.birthtime.getTime();
        if((entry.creation||entry.modified&&current.birthtime.getTime()!==want)){
          if(!Number.isFinite(want)||want< -2208988800000||want>253402300799999)throw Error('创建日期超出有效范围');
          await run(birthHelper,[entry.path,String(want),current.devExact,current.inoExact],{timeout:10000});
        }
        const after=await fs.lstat(entry.path);if(!sameIdentity(before,after)||Math.abs(after.birthtimeMs-want)>1)throw Error('macOS创建日期读回不一致，停止后续整理');
        if(entry.modified&&Math.abs(after.mtimeMs-Date.parse(entry.modified))>1)throw Error('macOS修改日期读回不一致，停止后续整理');
      }
      results.push({path:entry.path,ok:true});
    }catch(error){results.push({path:entry.path,ok:false,error:error.message,code:error.code});}}
    return results;
  }
  async prepare(sources,value={},preview=false,expectedRootSignatures=null){
    if(this.manifestDirectory){await fs.mkdir(this.manifestDirectory,{recursive:true});if(!this.initialized){for(const name of await fs.readdir(this.manifestDirectory))if(/^[a-f0-9-]{36}\.sqlite(?:-wal|-shm)?$/.test(name))await fs.unlink(path.join(this.manifestDirectory,name)).catch(()=>{});this.initialized=true;}}
    const reports=new Map(),writes=[];this.reports=reports;let scanned=0;
    const creationWritable=Boolean(this.writer)||['win32','darwin'].includes(process.platform);
    for(const source of sources){const report={source,id:randomUUID(),entries:[],errors:[],changed:0,proposed:0,creationUnsupported:0};reports.set(source,report);
      const visit=async(file,descendant=false)=>{
        if(require('./temporary-files').isGraphPath(file))throw Object.assign(Error('包含文件关系图，保留整个来源及其日期'),{path:file,code:'GRAPH_ARTIFACT'});
        if(hasSyncPrivatePath(file))throw Object.assign(new Error('包含同步客户端内部工作目录，保留整个来源'),{path:file,code:'SYNC_PRIVATE'});
        const stat=await fs.lstat(file);if(file===source){report.sourceRevision=signature(stat);if(expectedRootSignatures?.has(source)&&expectedRootSignatures.get(source)!==report.sourceRevision)throw Object.assign(Error('来源在无副作用规则预检后变化，未写入日期'),{path:source,code:'FILE_CHANGED'});}if(stat.isSymbolicLink()){if(file===source)throw new Error('暂不处理符号链接');return;}
        const policy=descendant&&path.basename(file).startsWith('.')&&!stat.isDirectory()?{...options(value),enabled:false}:value;
        const settings=options(policy),wantExif=!stat.isDirectory()&&settings.exif!==false&&EXIF_EXTENSIONS.test(file)&&!(settings.enabled&&nameYear(file));
        const info=analyze(file,stat,policy,wantExif?await readExifDate(file):null);const entry={path:file,stat,info,isDirectory:stat.isDirectory()};if(file===source){report.info=info;report.metadata=ruleMetadata(stat,creationWritable?info:{...info,creation:null},preview);report.originalMetadata=ruleMetadata(stat,info,false);if(this.manifestDirectory&&stat.isDirectory())report.entries=new EntryStore(path.join(this.manifestDirectory,`${report.id}.sqlite`));}
        this.progress(`正在梳理日期：${path.basename(file)}`,{phase:'dates',source:file,processed:++scanned,total:null});
        const desiredCreation=info.creation&&stat.birthtime.getFullYear()!==new Date(info.creation).getFullYear()?info.creation:null;
        const creation=creationWritable?desiredCreation:null;if(desiredCreation&&!creationWritable)report.creationUnsupported++;
        const modified=info.modified&&stat.mtime.getFullYear()!==new Date(info.modified).getFullYear()?info.modified:null;
        if(creation||modified){report.proposed++;entry.write={path:file,creation,modified,accessed:stat.atime.toISOString(),expectedModified:stat.mtime.toISOString(),expectedCreated:stat.birthtime.toISOString(),expectedLength:stat.isFile()?stat.size:null,expectedDev:stat.devExact,expectedIno:stat.inoExact,root:source};if(!this.manifestDirectory)writes.push(entry.write);}
        report.entries.push(entry);
        if(stat.isDirectory()){let batch=[];const flush=async()=>{const results=await Promise.allSettled(batch.map(child=>visit(path.join(file,child.name),true)));batch=[];const error=results.find(result=>result.status==='rejected');if(error)throw error.reason;};for await(const child of await fs.opendir(file)){if(child.isDirectory()){await flush();await visit(path.join(file,child.name),true);}else{batch.push(child);if(batch.length>=16)await flush();}}await flush();}
      };
      try{await visit(source);}catch(error){report.errors.push({file:error.path||source,reason:error.message,code:error.code});}finally{report.entries.deactivate?.();}
    }
    if(!preview){
      const eligible=this.manifestDirectory?(function*(){for(const report of reports.values())if(!report.errors.length)for(const entry of report.entries)if(entry.write)yield entry.write;})():writes.filter(entry=>!reports.get(entry.root).errors.length);
      let batch=[];const flush=async()=>{if(!batch.length)return;const entries=batch;batch=[];const outcomes=await this.write(entries).catch(error=>entries.map(entry=>({path:entry.path,ok:false,error:error.message,code:error.code})));const byPath=new Map(outcomes.map(result=>[result.path,result]));for(const entry of entries){const report=reports.get(entry.root),outcome=byPath.get(entry.path);if(outcome?.ok)report.changed++;else report.errors.push({file:entry.path,reason:outcome?.error||'日期写入结果缺失',code:outcome?.code});}};
      for(const entry of eligible){batch.push(entry);if(batch.length>=256)await flush();}await flush();
      for(const report of reports.values()){
        let batch=[];const flush=async()=>{const successful=[];await Promise.all(batch.map(async entry=>{try{const refreshed=await fs.lstat(entry.path);if(!require('./safe-install').sameObjectId(entry.stat,refreshed))throw Object.assign(Error('日期写入期间文件身份已变，停止后续归档'),{code:'FILE_CHANGED',path:entry.path});entry.stat=refreshed;if(entry.path===report.source)report.metadata=ruleMetadata(entry.stat,entry.info,false);successful.push(entry);this.progress('正在保存日期核验清单…',{phase:'dates',source:entry.path});}catch(error){report.errors.push({file:entry.path,reason:error.message,code:error.code});}}));report.entries.replaceBatch?.(successful);batch=[];};
        for(const entry of report.entries)if(entry.write||entry.isDirectory){batch.push(entry);if(batch.length>=16)await flush();}await flush();
      }
    }
    for(const report of reports.values())report.snapshot=report.entries instanceof EntryStore?report.entries.token:new Map(report.entries.map(entry=>[entry.path,signature(entry.stat)]));
    this.reports=reports;return reports;
  }
  async restore(report,source,target){
    // Reverse order restores directory times after their children were created.
    if(!['win32','darwin'].includes(process.platform))return;
    const iterator=report.entries instanceof EntryStore?report.entries.iterate(true):[...report.entries].reverse();let batch=[];
    const flush=async()=>{const outcomes=await this.write(batch);batch=[];const failed=outcomes.find(item=>!item.ok);if(failed)throw new Error(`归档副本日期写入失败：${failed.path} · ${failed.error}`);};
    for(const entry of iterator){batch.push({path:path.join(target,path.relative(source,entry.path)),creation:entry.stat.birthtimeMs>0?entry.stat.birthtime.toISOString():null,modified:entry.stat.mtime.toISOString(),accessed:entry.stat.atime.toISOString(),expectedLength:null});if(batch.length>=256)await flush();}if(batch.length)await flush();
  }
  async release(){const reports=this.reports;this.reports=new Map();for(const report of reports.values()){const file=report.entries.file;report.entries.close?.();if(file)for(const suffix of ['','-wal','-shm'])await fs.unlink(file+suffix).catch(()=>{});}}
  async servicePrepare(...args){await this.release();this.reports=await this.prepare(...args);return new Map([...this.reports].map(([source,report])=>[source,{source,id:report.id,sourceRevision:report.sourceRevision,info:report.info,metadata:report.metadata,originalMetadata:report.originalMetadata,errors:report.errors,changed:report.changed,proposed:report.proposed,creationUnsupported:report.creationUnsupported,snapshot:report.snapshot}]));}
  async serviceRestore(report,source,target){const stored=this.reports.get(source);if(!stored||stored.id!==report.id)throw new Error('日期清单已失效，请重试');return this.restore(stored,source,target);}
  close(){this.windows.close();for(const report of this.reports.values())report.entries.close?.();this.reports.clear();}
}
module.exports={DateNormalizer,analyze,nameYear,replaceYear,DEFAULT_DATES,options,ruleMetadata};
