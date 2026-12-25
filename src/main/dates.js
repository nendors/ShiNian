const fs=require('node:fs/promises');
const path=require('node:path');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const run=promisify(execFile);
const {signature}=require('../shared/file-signature');
const {WindowsDateWriter}=require('./date-writer');
const {EntryStore}=require('./entry-store');
const {readExifDate,EXIF_EXTENSIONS}=require('./exif-date');
const {randomUUID}=require('node:crypto');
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
    let setFile;
    if(process.platform==='darwin'){
      try{setFile=(await run('/usr/bin/which',['SetFile'],{timeout:10000})).stdout.trim();}catch{}
      if(!setFile)for(const candidate of ['/Library/Developer/CommandLineTools/usr/bin/SetFile','/Applications/Xcode.app/Contents/Developer/Tools/SetFile'])try{await fs.access(candidate);setFile=candidate;break;}catch{}
    }
    const results=[];
    for(const entry of entries){try{
      if(entry.creation){if(!setFile)throw new Error('当前系统无法写入创建日期；macOS 需要 SetFile');const d=new Date(entry.creation);const pad=n=>String(n).padStart(2,'0');await run(setFile,['-d',`${pad(d.getMonth()+1)}/${pad(d.getDate())}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`,entry.path],{timeout:10000});}
      if(entry.modified)await fs.utimes(entry.path,new Date(entry.accessed),(new Date(entry.modified)));
      results.push({path:entry.path,ok:true});
    }catch(error){results.push({path:entry.path,ok:false,error:error.message});}}
    return results;
  }
  async prepare(sources,value={},preview=false){
    if(this.manifestDirectory){await fs.mkdir(this.manifestDirectory,{recursive:true});if(!this.initialized){for(const name of await fs.readdir(this.manifestDirectory))if(/^[a-f0-9-]{36}\.sqlite(?:-wal|-shm)?$/.test(name))await fs.unlink(path.join(this.manifestDirectory,name)).catch(()=>{});this.initialized=true;}}
    const reports=new Map(),writes=[];this.reports=reports;let scanned=0;
    for(const source of sources){const report={source,id:randomUUID(),entries:[],errors:[],changed:0,proposed:0};reports.set(source,report);
      const visit=async(file,descendant=false)=>{
        const stat=await fs.lstat(file);if(stat.isSymbolicLink()){if(file===source)throw new Error('暂不处理符号链接');return;}
        const policy=descendant&&path.basename(file).startsWith('.')&&!stat.isDirectory()?{...options(value),enabled:false}:value;
        const settings=options(policy),wantExif=!stat.isDirectory()&&settings.exif!==false&&EXIF_EXTENSIONS.test(file)&&!(settings.enabled&&nameYear(file));
        const info=analyze(file,stat,policy,wantExif?await readExifDate(file):null);const entry={path:file,stat,info,isDirectory:stat.isDirectory()};if(file===source){report.info=info;report.metadata={type:stat.isDirectory()?'directory':stat.isFile()?'file':'other',size:stat.size,mtimeMs:stat.mtimeMs};if(this.manifestDirectory&&stat.isDirectory())report.entries=new EntryStore(path.join(this.manifestDirectory,`${report.id}.sqlite`));}
        this.progress(`正在梳理日期：${path.basename(file)}`,{phase:'dates',source:file,processed:++scanned,total:null});
        const creation=info.creation&&stat.birthtime.getFullYear()!==new Date(info.creation).getFullYear()?info.creation:null;
        const modified=info.modified&&stat.mtime.getFullYear()!==new Date(info.modified).getFullYear()?info.modified:null;
        if(creation||modified){report.proposed++;entry.write={path:file,creation,modified,accessed:stat.atime.toISOString(),expectedModified:stat.mtime.toISOString(),expectedCreated:stat.birthtime.toISOString(),expectedLength:stat.isFile()?stat.size:null,root:source};if(!this.manifestDirectory)writes.push(entry.write);}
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
        let batch=[];const flush=async()=>{const successful=[];await Promise.all(batch.map(async entry=>{try{entry.stat=await fs.lstat(entry.path);if(entry.path===report.source)report.metadata={type:entry.isDirectory?'directory':'file',size:entry.stat.size,mtimeMs:entry.stat.mtimeMs};successful.push(entry);this.progress('正在保存日期核验清单…',{phase:'dates',source:entry.path});}catch(error){report.errors.push({file:entry.path,reason:error.message,code:error.code});}}));report.entries.replaceBatch?.(successful);batch=[];};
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
  async servicePrepare(...args){await this.release();this.reports=await this.prepare(...args);return new Map([...this.reports].map(([source,report])=>[source,{source,id:report.id,info:report.info,metadata:report.metadata,errors:report.errors,changed:report.changed,proposed:report.proposed,snapshot:report.snapshot}]));}
  async serviceRestore(report,source,target){const stored=this.reports.get(source);if(!stored||stored.id!==report.id)throw new Error('日期清单已失效，请重试');return this.restore(stored,source,target);}
  close(){this.windows.close();for(const report of this.reports.values())report.entries.close?.();this.reports.clear();}
}
module.exports={DateNormalizer,analyze,nameYear,replaceYear,DEFAULT_DATES,options};
