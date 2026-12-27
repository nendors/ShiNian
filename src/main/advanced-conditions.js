'use strict';
const path=require('node:path');
const filesystem=require('./filesystem');
const KEYS=['nameEquals','nameStarts','nameEnds','extensionNot','ageMax','dateRange','weekday','currentWindow','depth','readonly','nativeLock','childCount','contentNotContains','contentEmpty','localTag','localTagMissing','localColor','localCommentContains','firstSeenWithinDays','firstSeenAge','lastSuccessWithinDays','lastSuccessNever','baseNameEquals','baseNameContains','baseNameStarts','baseNameEnds','baseNameNotContains','extensionNone','fileKind','macDeclaredType','windowsDeclaredMime','linuxDeclaredMime','imageDimension','audioProperty','videoProperty','baseNameRegex','downloadHost','downloadPath','macDownloadHost','macDownloadPath','mailHeaderFrom','macFinderTag','macFinderColor','macFinderCommentContains','macLastUsedWithinDays','macLastUsedOlderDays','windowsRecentRecordWithinDays','customPredicate'];
const LABELS={linuxDeclaredMime:'Linux系统登记MIME',windowsDeclaredMime:'Windows系统登记MIME',macDeclaredType:'macOS系统登记类型（UTI）',nameEquals:'名称完全等于',nameStarts:'名称开头',nameEnds:'名称结尾',extensionNot:'扩展名不属于',ageMax:'最近多少天内',dateRange:'日期区间（文件 / 当前）',weekday:'星期条件',currentWindow:'当前时间窗口',depth:'来源子目录深度',readonly:'文件只读位',nativeLock:'原生文件锁证据',childCount:'子项数量（直接/递归）',contentNotContains:'文本内容不包含',contentEmpty:'文本内容为空',localTag:'含拾年本地标签',localTagMissing:'不含拾年本地标签',localColor:'拾年本地颜色',localCommentContains:'拾年本地注释包含',firstSeenWithinDays:'最近首次监控到（天）',firstSeenAge:'首次监控到至少（天）',lastSuccessWithinDays:'本规则最近成功执行（天）',lastSuccessNever:'本规则尚无记录成功执行',baseNameEquals:'不含扩展名的名称等于',baseNameContains:'不含扩展名的名称包含',baseNameStarts:'不含扩展名的名称开头',baseNameEnds:'不含扩展名的名称结尾',baseNameNotContains:'不含扩展名的名称不含',extensionNone:'普通文件无扩展名',fileKind:'真实文件头签名类型',imageDimension:'图片原始像素尺寸',audioProperty:'音频容器属性',videoProperty:'视频容器属性',baseNameRegex:'不含扩展名的名称正则',downloadHost:'Windows下载来源域名',downloadPath:'Windows下载来源路径（无查询参数）',macDownloadHost:'macOS 来源域名',macDownloadPath:'macOS 来源路径（无查询参数）',mailHeaderFrom:'本地EML邮件From地址',macFinderTag:'macOS Finder 标签',macFinderColor:'macOS Finder 标签颜色',macFinderCommentContains:'macOS Finder 注释包含',macLastUsedWithinDays:'macOS 最近系统使用（天）',macLastUsedOlderDays:'macOS 最近系统使用早于（天）',windowsRecentRecordWithinDays:'Windows Recent路径记录（天）',customPredicate:'自定义只读表达式'};
const basis=['created','modified'];
const plainTextExts=new Set(['.txt','.md','.csv','.json','.xml','.html','.htm','.log','.yaml','.yml','.js','.ts','.css','.sql','.ini']);
function localDate(value){
 if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return null;
 const [y,m,d]=value.split('-').map(Number);if(y<1900||y>9998)return null;
 const date=new Date(y,m-1,d,0,0,0,0);
 if(date.getFullYear()!==y||date.getMonth()!==m-1||date.getDate()!==d)return null;return date;
}
function minutes(value){if(typeof value!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(value))return null;const [h,m]=value.split(':').map(Number);return h*60+m;}
function daysValid(days){return Array.isArray(days)&&days.length>0&&days.length<=7&&new Set(days).size===days.length&&days.every(d=>Number.isInteger(d)&&d>=0&&d<=6);}
function opValid(op){return ['eq','gte','lte'].includes(op);}
function validAdvanced(key,value){switch(key){
 case 'nameEquals':case 'nameStarts':case 'nameEnds':case 'extensionNot':case 'baseNameEquals':case 'baseNameContains':case 'baseNameStarts':case 'baseNameEnds':case 'baseNameNotContains':return typeof value==='string'&&value.trim().length>0&&value.length<=512;
 case 'localTag':case 'localTagMissing':return typeof value==='string'&&value.trim().length>0&&value.length<=80;
 case 'localColor':return require('./local-metadata').COLORS.includes(value);
 case 'localCommentContains':return typeof value==='string'&&value.trim().length>0&&value.length<=1024;
 case 'contentNotContains':return typeof value==='string'&&value.trim().length>0&&value.length<=4096;
 case 'contentEmpty':case 'lastSuccessNever':case 'extensionNone':return value===true;
 case 'baseNameRegex':return typeof value==='string'&&value.length>0&&value.length<=256;
 case 'downloadHost':return !!value&&['hosturl','referrerurl'].includes(value.field)&&typeof value.includeSubdomains==='boolean'&&!!require('./download-origin').normalizeHost(value.host);
 case 'mailHeaderFrom':return !!require('./mail-header').normalizeAddress(value);
 case 'downloadPath':return require('./download-origin').validPathRule(value);
 case 'macFinderTag':case 'macFinderColor':case 'macFinderCommentContains':return require('./mac-finder-metadata').validRule(key,value);
 case 'macDownloadHost':case 'macDownloadPath':return require('./mac-download-origin').validRule(value,key==='macDownloadPath');
 case 'videoProperty':return !!value&&typeof value.axis==='string'&&Object.hasOwn(require('./video-properties').MAX,value.axis)&&opValid(value.op)&&Number.isSafeInteger(value.value)&&value.value>=(value.axis==='durationMs'?0:1)&&value.value<=require('./video-properties').MAX[value.axis];
 case 'audioProperty':return !!value&&typeof value.axis==='string'&&Object.hasOwn(require('./audio-properties').MAX,value.axis)&&opValid(value.op)&&Number.isSafeInteger(value.value)&&value.value>=(value.axis==='durationMs'?0:1)&&value.value<=require('./audio-properties').MAX[value.axis];
 case 'imageDimension':return !!value&&['width','height'].includes(value.axis)&&opValid(value.op)&&Number.isInteger(value.value)&&value.value>=1&&value.value<=require('./image-dimensions').MAX_DIM;
 case 'linuxDeclaredMime':return !!require('./linux-registered-mime').validRule(value);
 case 'windowsDeclaredMime':return !!require('./windows-registered-mime').validRule(value);
 case 'macDeclaredType':return !!require('./mac-registered-type').validRule(value);
 case 'fileKind':return require('./file-kind').KINDS.includes(value)&&value!=='unknown';
 case 'macLastUsedWithinDays':case 'macLastUsedOlderDays':case 'windowsRecentRecordWithinDays':case 'firstSeenWithinDays':case 'firstSeenAge':case 'lastSuccessWithinDays':return Number.isFinite(value)&&value>0&&value<=365000;
 case 'customPredicate':try{require('./custom-predicate').compile(value);return true;}catch{return false;}
 case 'readonly':return typeof value==='boolean';
 case 'nativeLock':return require('./native-lock-state').validRule(value);
 case 'ageMax':return !!value&&basis.includes(value.basis)&&Number.isFinite(value.days)&&value.days>0&&value.days<=365000;
 case 'dateRange':return !!value&&[...basis,'current'].includes(value.basis)&&Boolean(value.from||value.to)&&(!value.from||!!localDate(value.from))&&(!value.to||!!localDate(value.to))&&(!value.from||!value.to||value.from<=value.to);
 case 'weekday':return !!value&&[...basis,'current'].includes(value.basis)&&daysValid(value.days);
 case 'currentWindow':return !!value&&daysValid(value.days)&&minutes(value.start)!==null&&minutes(value.end)!==null&&minutes(value.start)!==minutes(value.end);
 case 'depth':return !!value&&opValid(value.op)&&Number.isInteger(value.value)&&value.value>=0&&value.value<=1000;
 case 'childCount':return !!value&&opValid(value.op)&&['all','file','folder'].includes(value.kind)&&Number.isInteger(value.value)&&value.value>=0&&value.value<=100000&&typeof value.includeHidden==='boolean'&&(value.scope===undefined||['direct','recursive'].includes(value.scope));
 default:return false;
}}
const type=(stat,key)=>typeof stat[key==='file'?'isFile':'isDirectory']==='function'?stat[key==='file'?'isFile':'isDirectory']():stat.type===(key==='file'?'file':'directory');
function unknown(message){throw Object.assign(Error(message+'，保留源项目，条件未判定'),{code:'RULE_METADATA_UNAVAILABLE'});}
function currentDate(now){if(!Number.isFinite(now)||!Number.isFinite(new Date(now).getTime()))unknown('当前本地时钟不可用');return new Date(now);}
function refDate(stat,which,now){if(which==='current')return currentDate(now);const ms=which==='created'?stat.birthtimeMs:stat.mtimeMs;if(!Number.isFinite(ms)||which==='created'&&ms<=0)unknown(which==='created'?'实际创建时间不可用':'实际修改时间不可用');return new Date(ms);}
function check(key,passed,detail,cost='metadata'){return{key,label:LABELS[key],passed,status:passed?'passed':'failed',detail,cost};}
function cmp(x,op,y){return op==='eq'?x===y:op==='gte'?x>=y:x<=y;}
function sourceDepth(rule,file){
 const dirname=path.dirname(path.resolve(file)),roots=(rule.sources||[]).filter(root=>{const rel=path.relative(path.resolve(root),dirname);return !rel||(!path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep));}).sort((a,b)=>path.resolve(b).length-path.resolve(a).length);
 if(!roots.length)unknown('项目不在已配置来源内，无法可靠计算相对深度');
 const relative=path.relative(path.resolve(roots[0]),dirname);return relative?relative.split(path.sep).length:0;
}
function evaluateMetadata(node,file,stat,rule,now=Date.now()){
 const {key,value}=node,name=path.basename(file).toLocaleLowerCase(),term=typeof value==='string'?value.toLocaleLowerCase():null;
 switch(key){
  case 'customPredicate':{
   const read=variable=>{switch(variable){
    case 'name':return path.basename(file);
    case 'baseName':return type(stat,'directory')?path.basename(file):path.parse(file).name;
    case 'extension':return type(stat,'file')?path.extname(file).toLocaleLowerCase():'';
    case 'kind':return type(stat,'file')?'file':type(stat,'directory')?'folder':'other';
    case 'sizeBytes':if(!type(stat,'file')||!Number.isSafeInteger(stat.size)||stat.size<0)unknown('实际文件大小不可用');return stat.size;
    case 'modifiedAgeDays':return (now-refDate(stat,'modified',now).getTime())/86400000;
    case 'createdAgeDays':return (now-refDate(stat,'created',now).getTime())/86400000;
    case 'depth':return sourceDepth(rule,file);
    case 'readonly':if(!Number.isInteger(stat.mode))unknown('实际只读位不可用');return (stat.mode&0o222)===0;
    case 'hour':return new Date(now).getHours();
    case 'weekday':return new Date(now).getDay();
    default:unknown('表达式变量不可用');
   }};
   const passed=require('./custom-predicate').evaluate(value,read);
   return check(key,passed,'只读受限表达式返回 '+(passed?'true':'false')+'；无脚本执行、文件内容读取或网络操作');
  }
  case 'baseNameEquals':case 'baseNameContains':case 'baseNameStarts':case 'baseNameEnds':case 'baseNameNotContains':{const actual=(type(stat,'directory')?path.basename(file):path.parse(file).name).toLocaleLowerCase();const passed=key==='baseNameEquals'?actual===term:key==='baseNameContains'?actual.includes(term):key==='baseNameStarts'?actual.startsWith(term):key==='baseNameEnds'?actual.endsWith(term):!actual.includes(term);return check(key,passed,'实际基名：'+actual+'；文件夹保留完整名称');}
  case 'extensionNone':return check(key,type(stat,'file')&&!path.extname(file),'普通文件无扩展名；点文件按基名处理');
  case 'nameEquals':return check(key,name===term,'实际名称：'+path.basename(file));
  case 'nameStarts':return check(key,name.startsWith(term),'实际名称：'+path.basename(file));
  case 'nameEnds':return check(key,name.endsWith(term),'实际名称：'+path.basename(file));
  case 'extensionNot':{const exts=value.split(/[,，]/).map(x=>x.trim().toLocaleLowerCase()).filter(Boolean).map(x=>'.'+x.replace(/^\./,'')),ext=path.extname(file).toLocaleLowerCase();return check(key,type(stat,'file')&&!exts.includes(ext),'实际扩展名：'+(ext||'无')+'；仅普通文件');}
  case 'readonly':if(!Number.isInteger(stat.mode))unknown('实际文件只读位不可用');return check(key,((stat.mode&0o222)===0)===value,'按文件写入权限位判断只读，不代表其他进程占用/ACL');
  case 'depth':{const actual=sourceDepth(rule,file);return check(key,cmp(actual,value.op,value.value),'最内层匹配来源的相对深度：'+actual+'；直接子项为0');}
  case 'ageMax':{const days=(Number(now)-refDate(stat,value.basis,now).getTime())/86400000;return check(key,days>=0&&days<=value.days,'实际年龄约 '+days.toFixed(2)+' 天');}
  case 'dateRange':{const actual=refDate(stat,value.basis,now),from=value.from?localDate(value.from):null,to=value.to?localDate(value.to):null;if(to)to.setDate(to.getDate()+1);return check(key,(!from||actual>=from)&&(!to||actual<to),(value.basis==='current'?'当前本地时钟：':'实际本地时间：')+actual.toLocaleString()+'；含起止日期全天');}
  case 'weekday':{const actual=refDate(stat,value.basis,now).getDay();return check(key,value.days.includes(actual),'实际本地星期：'+actual+'（0为周日）');}
  case 'currentWindow':{const date=currentDate(now),minute=date.getHours()*60+date.getMinutes(),start=minutes(value.start),end=minutes(value.end),overnight=start>end;const day=overnight&&minute<end?(date.getDay()+6)%7:date.getDay();const time=overnight?minute>=start||minute<end:minute>=start&&minute<end;return check(key,time&&value.days.includes(day),'本地时钟 '+date.toTimeString().slice(0,5)+'；跨午夜以窗口开始日计，结束时刻不含');}
  default:unknown('未知元数据条件');
 }
}
async function evaluateStructure(node,file,stat,rule,now=Date.now(),protectedRoots=[]){
 if(node.key==='nativeLock'){
  if(!type(stat,'file'))return check(node.key,false,'仅普通文件支持原生锁证据','structure');
  if(require('./sync-protection').intersectsProtected(file,protectedRoots))unknown('用户配置的同步保护目录不执行文件锁探测');
  const proof=stat.ruleSourceRevision||require('./recovery-format').proofOf(stat),value=node.value;
  const actual=await filesystem.nativeLockState(file,value.provider,proof);
  const explanation=actual.provider==='windowsShare'?(actual.blocked?'Windows独占只读探测报告共享冲突':'Windows独占只读探测成功') : actual.provider==='macImmutable'?(actual.blocked?'macOS实际不可变文件标志已设置':'macOS实际不可变文件标志未设置'):(actual.blocked?'本机flock探测报告协作锁冲突':'本机flock瞬时探测成功');
  return check(node.key,actual.blocked===value.blocked,explanation+'；不读取内容、不解除锁、不代表所有进程或未来状态，也不代表ACL','structure');
 }
 if(node.key==='mailHeaderFrom'){if(!type(stat,'file')||path.extname(file).toLowerCase()!=='.eml')unknown('本地邮件来源条件仅适用于导出的EML普通文件');const actual=await filesystem.lstat(file);if(Number.isFinite(stat.dev)&&Number.isFinite(stat.ino)&&!require('./safe-install').sameObjectId(actual,stat))unknown('邮件头部读取前文件身份变化');const result=await filesystem.mailHeaderFrom(file,node.value);return check(node.key,result.matched,'本地EML有界From头部精确匹配；不读取邮箱，仅解析最多32KiB文件前缀的头部，不返回实际地址或正文，不证明发件人真实性','structure');}
 if(node.key.startsWith('macFinder')){if(!type(stat,'file'))return check(node.key,false,'仅普通文件支持此原生属性条件','structure');const actual=await filesystem.lstat(file);if(Number.isFinite(stat.dev)&&Number.isFinite(stat.ino)&&!require('./safe-install').sameObjectId(actual,stat))unknown('Finder属性读取前文件身份变化');const result=await filesystem.macFinderMetadata(file,node.key,node.value);return check(node.key,result.matched,'实际本机Finder二进制属性，仅返回匹配结果；不代表拾年本地标签；缺失与未知阻断','structure');}
 if(['macLastUsedWithinDays','macLastUsedOlderDays','windowsRecentRecordWithinDays'].includes(node.key)){if(!type(stat,'file'))return check(node.key,false,'仅普通文件有可查最近使用记录','structure');const actual=await filesystem.lstat(file),expected=stat.ruleSourceRevision||stat,safety=require('./safe-install');if(!safety.hasExactIdentity(expected)||!safety.hasExactIdentity(actual)||!['sizeExact','mtimeNsExact','ctimeNsExact'].every(k=>typeof expected[k]==='string'&&typeof actual[k]==='string')||!safety.sameRevision(expected,actual))unknown('最近使用证据读取前文件身份或版本变化');const cloud=require('./cloud-files'),roots=cloud.syncRoots();if(require('./sync-protection').intersectsProtected(file,roots)||(await cloud.findOnlineOnly([file],{strictRoots:roots})).has(file))unknown('同步保护或仅在线文件不读取最近使用证据');const e=await require('./recent-usage').lookupRecentUsage(file,node.key.startsWith('mac')?'mac':'windows',actual),age=(now-e.time)/86400000;if(age<0)unknown('最近使用日期超出当前时间');return check(node.key,node.key==='macLastUsedOlderDays'?age>=node.value:age<=node.value,e.provenance+'：'+new Date(e.time).toLocaleString()+'；缺失不猜测','structure');}
 if(['macDownloadHost','macDownloadPath'].includes(node.key)){if(!type(stat,'file'))return check(node.key,false,'仅普通文件可包含本机下载来源','structure');const actual=await filesystem.lstat(file);if(Number.isFinite(stat.dev)&&Number.isFinite(stat.ino)&&!require('./safe-install').sameObjectId(actual,stat))unknown('来源属性读取前文件身份变化');const result=await filesystem.macDownloadOrigin(file,node.value,node.key==='macDownloadPath');return check(node.key,result.matched,'读取macOS本机来源属性，仅域名/路径布尔判定，不返回原URL或访问网络；来源提示不是身份验证','structure');}
 if(node.key==='downloadHost'){if(!type(stat,'file'))return check(node.key,false,'仅普通文件可包含下载来源','structure');const actual=await filesystem.downloadOrigin(file);if(!actual[node.value.field])unknown('指定下载来源域名未被可靠记录');return check(node.key,require('./download-origin').matchesHost(actual[node.value.field],node.value),'读取Windows本机下载来源标记；仅域名匹配，不记录原URL或访问网络','structure');}
 if(node.key==='downloadPath'){if(!type(stat,'file'))return check(node.key,false,'仅普通文件可包含下载来源','structure');const actual=await filesystem.downloadOrigin(file,node.value);return check(node.key,actual.matched,'读取Windows本机下载来源标记；比较协议、域名和路径，不读取查询参数到证据或访问网络','structure');}
 if(node.key==='videoProperty'){
  if(!type(stat,'file'))return check(node.key,false,'仅普通视频文件有容器属性','structure');
  const actual=await filesystem.lstat(file),expected=stat.ruleSourceRevision||stat,safety=require('./safe-install');
  if(!safety.hasExactIdentity(expected)||!safety.hasExactIdentity(actual)||!['sizeExact','mtimeNsExact','ctimeNsExact'].every(k=>typeof expected[k]==='string'&&typeof actual[k]==='string')||!safety.sameRevision(expected,actual))unknown('读取视频属性之前文件身份或版本变化');
  const cloud=require('./cloud-files'),roots=cloud.syncRoots();
  if(require('./sync-protection').intersectsProtected(file,roots)||(await cloud.findOnlineOnly([file],{strictRoots:roots})).has(file))unknown('同步保护或仅在线视频不读取属性');
  const video=await filesystem.videoProperties(file,require('./recovery-format').proofOf(actual)),passed=cmp(video[node.value.axis],node.value.op,node.value.value);
  return check(node.key,passed,'ISO视频容器声明：电影 '+video.durationMs+'ms（向下取整），独立视频轨道 '+video.width+' × '+video.height+'（未应用矩阵）；不解码、不验证媒体完整性','structure');
 }
 if(node.key==='audioProperty'){
  if(!type(stat,'file'))return check(node.key,false,'仅普通音频文件有容器属性','structure');
  const actual=await filesystem.lstat(file),expected=stat.ruleSourceRevision||stat,safety=require('./safe-install');
  if(!safety.hasExactIdentity(expected)||!safety.hasExactIdentity(actual)||!['sizeExact','mtimeNsExact','ctimeNsExact'].every(k=>typeof expected[k]==='string'&&typeof actual[k]==='string')||!safety.sameRevision(expected,actual))unknown('读取音频属性之前文件身份或版本变化');
  const cloud=require('./cloud-files'),roots=cloud.syncRoots();
  if(require('./sync-protection').intersectsProtected(file,roots)||(await cloud.findOnlineOnly([file],{strictRoots:roots})).has(file))unknown('同步保护或仅在线音频不读取属性');
  const audio=await filesystem.audioProperties(file,require('./recovery-format').proofOf(actual)),passed=cmp(audio[node.value.axis],node.value.op,node.value.value);
  return check(node.key,passed,audio.format.toUpperCase()+' 容器声明：'+audio.durationMs+'ms（向下取整） / '+audio.sampleRate+'Hz / '+audio.channels+'声道 / '+audio.bitDepth+'bit；无解码、不验证音频完整性','structure');
 }
 if(node.key==='imageDimension'){
  if(!type(stat,'file'))return check(node.key,false,'仅普通图片有像素尺寸','structure');
  const actual=await filesystem.lstat(file),expected=stat.ruleSourceRevision||stat,safety=require('./safe-install');
  if(!safety.hasExactIdentity(expected)||!safety.hasExactIdentity(actual)||!['sizeExact','mtimeNsExact','ctimeNsExact'].every(k=>typeof expected[k]==='string'&&typeof actual[k]==='string')||!safety.sameRevision(expected,actual))unknown('读取图片尺寸之前文件身份或版本变化');
  const cloud=require('./cloud-files'),roots=cloud.syncRoots();
  if(require('./sync-protection').intersectsProtected(file,roots)||(await cloud.findOnlineOnly([file],{strictRoots:roots})).has(file))unknown('同步保护或仅在线图片不读取尺寸');
  const image=await filesystem.imageDimensions(file,require('./recovery-format').proofOf(actual)),passed=cmp(image[node.value.axis],node.value.op,node.value.value);
  return check(node.key,passed,'已核验 '+image.format.toUpperCase()+' 头部原始像素 '+image.width+' × '+image.height+'；不解码，未应用EXIF方向','structure');
 }
 if(['macDeclaredType','windowsDeclaredMime','linuxDeclaredMime'].includes(node.key)){
  if(!type(stat,'file'))return check(node.key,false,'仅普通文件有登记扩展名类型','structure');
  const actual=await filesystem.lstat(file),expected=stat.ruleSourceRevision||stat,safe=require('./safe-install'),cloud=require('./cloud-files'),roots=[...new Set([...protectedRoots,...cloud.syncRoots()])];
  if(!safe.hasExactIdentity(expected)||!safe.hasExactIdentity(actual)||!['sizeExact','mtimeNsExact','ctimeNsExact'].every(k=>typeof expected[k]==='string'&&typeof actual[k]==='string')||!safe.sameRevision(expected,actual))unknown('系统登记类型读取前文件身份或版本变化');
  if(require('./sync-protection').intersectsProtected(file,roots))unknown('同步保护路径不读取平台类型');
  const isMac=node.key==='macDeclaredType',isLinux=node.key==='linuxDeclaredMime',proof=require('./recovery-format').proofOf(actual),evidence=await(isMac?filesystem.macDeclaredType(file,node.value,proof):isLinux?filesystem.linuxDeclaredMime(file,node.value,proof):filesystem.windowsDeclaredMime(file,node.value,proof));
  return check(node.key,evidence.matches,(isMac?'macOS系统登记扩展名类型：'+evidence.identifier:isLinux?'Linux系统简单末尾扩展名登记MIME：'+evidence.mime+'（权重'+evidence.weight+'）':'Windows本机扩展名登记MIME：'+evidence.mime)+'；仅系统登记分类，不证明实际内容；原文件未打开','structure');
 }
 if(node.key==='fileKind'){
  if(!type(stat,'file'))return check(node.key,false,'仅普通文件有文件头','structure');
  const statNow=await filesystem.lstat(file),expected=stat.ruleSourceRevision||stat,safety=require('./safe-install');
  if(!safety.hasExactIdentity(expected)||!safety.hasExactIdentity(statNow)||!['sizeExact','mtimeNsExact','ctimeNsExact'].every(k=>typeof expected[k]==='string'&&typeof statNow[k]==='string')||!safety.sameRevision(expected,statNow))unknown('读取文件头之前文件身份或版本变化');
  const cloud=require('./cloud-files'),roots=cloud.syncRoots();
  if(require('./sync-protection').intersectsProtected(file,roots)||(await cloud.findOnlineOnly([file],{strictRoots:roots})).has(file))unknown('同步保护或仅在线文件不读取文件头');
  const actual=await filesystem.sniffKind(file,require('./recovery-format').proofOf(statNow));
  if(actual==='unknown')unknown('未知或不支持的文件头，不能证明不是指定类型');
  return check(node.key,actual===node.value,'实际文件头：'+actual+'；仅支持签名证据，非完整验证，不把ZIP当作具体Office格式','structure');
 }
 if(['firstSeenWithinDays','firstSeenAge','lastSuccessWithinDays','lastSuccessNever'].includes(node.key)){const actual=await filesystem.lstat(file);if(Number.isFinite(stat.dev)&&Number.isFinite(stat.ino)&&!require('./safe-install').sameObjectId(actual,stat))unknown('状态读取前文件身份变化');const state=require('./rule-state');if(node.key.startsWith('firstSeen')){const observed=state.arrival(file,actual);if(!observed)unknown('尚未记录当前目录的实际首次监控时间');const age=(now-observed.first_seen)/86400000;return check(node.key,node.key==='firstSeenAge'?age>=node.value:age>=0&&age<=node.value,'首次实际监控时间 '+new Date(observed.first_seen).toLocaleString()+'；不冒充文件创建时间','structure');}const success=state.lastSuccess(rule,actual);if(node.key==='lastSuccessNever')return check(node.key,!success,success?'当前规则版本存在成功执行':'当前规则版本暂无已记录成功（旧版本未知）','structure');const age=success?(now-success.last_success)/86400000:Infinity;return check(node.key,age>=0&&age<=node.value,success?'当前规则版本最近成功 '+new Date(success.last_success).toLocaleString():'该规则版本暂无已记录成功','structure');}
 if(node.key.startsWith('local')){const actual=await filesystem.lstat(file);if(Number.isFinite(stat.dev)&&Number.isFinite(stat.ino)&&!require('./safe-install').sameObjectId(actual,stat))unknown('文件身份在元数据读取前变化');const data=await require('./local-metadata').readLocalMetadata(file,actual);let passed;switch(node.key){case 'localTag':passed=data.tags.includes(node.value.trim());break;case 'localTagMissing':passed=!data.tags.includes(node.value.trim());break;case 'localColor':passed=data.color===node.value;break;case 'localCommentContains':passed=data.comment.toLocaleLowerCase().includes(node.value.toLocaleLowerCase());break;}return check(node.key,passed,'本机拾年数据库属性；非Finder或资源管理器系统属性','structure');}
 if(!type(stat,'directory'))return check(node.key,false,'仅对真实文件夹统计直接子项','structure');
 const expected=stat.ruleSourceRevision||stat,safety=require('./safe-install'),cloud=require('./cloud-files'),roots=[...new Set([...protectedRoots,...cloud.syncRoots()])];
 if(!safety.hasExactIdentity(expected)||!['sizeExact','mtimeNsExact','ctimeNsExact'].every(k=>typeof expected[k]==='string'))unknown('目录计数缺少原始精确身份或版本');
 if(require('./sync-protection').intersectsProtected(file,roots))unknown('同步保护目录及其祖先不读取子项');
 const scope=node.value.scope==='recursive'?'recursive':'direct',proof=stat.ruleSourceRevision||require('./recovery-format').proofOf(stat),count=await(scope==='recursive'?filesystem.countDescendants(file,node.value.includeHidden,proof):filesystem.countChildren(file,node.value.includeHidden,proof)),actual=count[node.value.kind];
 return {...check(node.key,cmp(actual,node.value.op,node.value.value),(scope==='recursive'?'双次核验递归子项数 ':'双次核验直接子项数 ')+actual+'；'+(node.value.includeHidden?'包含点号名称':'不含点号名称及其子树')+(scope==='recursive'?'；异动、链接、挂载点、私有项或超限阻断':'；不递归，不跟随链接'),'structure'),countSnapshot:{scope,digest:count.digest}};
}
async function evaluateNegativeContent(node,file,stat,extractText){
 if(!type(stat,'file'))return check(node.key,false,'仅对普通文本文件','content');
 if(!plainTextExts.has(path.extname(file).toLowerCase()))unknown('否定及空文本条件只对可完整读取的纯文本启用；OCR或文档提取无法可靠证明不存在文字');
 const content=await extractText(file);
 if(typeof content!=='string'||content.includes('\uFFFD')||content.includes('\u0000'))unknown('文本编码或内容识别异常，不能证明文字不存在');
 const passed=node.key==='contentEmpty'?content.trim().length===0:!content.toLocaleLowerCase().includes(node.value.toLocaleLowerCase());
 return check(node.key,passed,'完整读取 '+content.length+' 字符，未使用OCR低置信度推断','content');
}
module.exports={KEYS,LABELS,validAdvanced,evaluateMetadata,evaluateStructure,evaluateNegativeContent,localDate};
