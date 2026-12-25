const path = require('node:path');
const fs=require('node:fs'),os=require('node:os'),{randomUUID}=require('node:crypto');

const NAME = 'ShiNian';
const ARGS = ['--startup'];

function normalizeItemPath(value) {
  const trimmed = String(value || '').trim();
  const quoted = trimmed.match(/^"([^"]+)"/);
  const rawPath = quoted ? quoted[1] : trimmed;
  return path.win32.normalize(rawPath).toLowerCase();
}

function matchesArgs(item) {
  if (Array.isArray(item.args) && item.args.length) {
    return JSON.stringify(item.args) === JSON.stringify(ARGS);
  }
  const raw = String(item.path || '');
  return raw.includes('--startup') || item.args === undefined;
}

function readWindows(app, executable = process.execPath) {
  const value = app.getLoginItemSettings({ path: executable, args: ARGS });
  const targetPath = path.win32.normalize(executable).toLowerCase();
  const entry = value.launchItems?.find(item => (
    item.name === NAME
    && (!item.scope || item.scope === 'user')
    && normalizeItemPath(item.path) === targetPath
    && matchesArgs(item)
  ));
  if (entry) return { enabled: !!entry.enabled, registered: true };
  if (value.executableWillLaunchAtLogin) return { enabled: true, registered: true };
  return { enabled: false, registered: false };
}

function setWindows(app, enabled, executable = process.execPath) {
  app.setLoginItemSettings({ openAtLogin: enabled, enabled, path: executable, args: ARGS, name: NAME });
  const state = readWindows(app, executable);
  if (state.enabled !== enabled) {
    throw new Error(
      state.registered
        ? 'Windows 已禁用该启动项，请在「任务管理器 → 启动应用」中启用拾年后重试'
        : '未能注册当前程序的开机启动项，请确认程序路径存在且当前账户有写入权限',
    );
  }
  return state.enabled;
}

function readMac(app){
 const value=app.getLoginItemSettings({type:'mainAppService'});
 const status=value.status|| (value.openAtLogin?'enabled':'not-registered');
 return {enabled:status==='enabled'&&value.openAtLogin===true,registered:['enabled','requires-approval'].includes(status),status,wasOpenedAtLogin:value.wasOpenedAtLogin===true};
}
function setMac(app,enabled){
 app.setLoginItemSettings({openAtLogin:enabled,type:'mainAppService'});
 const state=readMac(app);
 if(state.enabled!==enabled||!enabled&&state.registered)throw Error(state.status==='requires-approval'?'请在 macOS 系统设置的登录项与扩展中允许拾年，再重新检查；未公证版本可能无法注册。':'macOS 未确认登录项变更；本机系统签名或设置可能限制注册。');
 return state.enabled;
}
const ENTRY='com.hinto.shinian.desktop';
function startupRoot(options={}){
 const env=options.env||process.env,home=options.home||os.homedir(),root=env.XDG_CONFIG_HOME||path.join(home,'.config');
 if(!path.isAbsolute(root)||path.resolve(root)!==root||/[\x00-\x1f]/.test(root))throw Error('XDG配置目录不是可确认绝对路径');
 return path.join(root,'autostart');
}
function linuxExecutable(executable,options={}){
 const env=options.env||process.env,file=env.APPIMAGE||executable;
 if(typeof file!=='string'||!path.isAbsolute(file)||path.resolve(file)!==file||/["\\`$%\x00-\x1f\x7f]/.test(file))throw Error('本机可执行程序路径包含不安全的桌面启动参数字符');
 const st=fs.lstatSync(file);if(!st.isFile()||st.isSymbolicLink()||!(st.mode&0o111)||/\.mount_[^/]+/.test(file))throw Error('本机程序路径不稳定、不是普通可执行文件或处于临时AppImage挂载中');
 return file;
}
function entryContent(executable){return '[Desktop Entry]\nType=Application\nName=拾年\nExec="'+executable+'" --startup\nTerminal=false\nX-ShiNian-Managed=true\n';}
function safeParent(dir,create=false){
 const root=path.parse(dir).root,parts=path.relative(root,dir).split(path.sep).filter(Boolean),chain=[];let current=root;
 for(const p of ['',...parts]){
  if(p)current=path.join(current,p);let st;
  try{st=fs.lstatSync(current,{bigint:true});}catch(e){if(e.code!=='ENOENT')throw e;if(!create)return null;try{fs.mkdirSync(current,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}st=fs.lstatSync(current,{bigint:true});}
  if(!st.isDirectory()||st.isSymbolicLink()||!st.ino)throw Error('自启动配置路径包含链接或不可靠身份');chain.push({file:current,dev:st.dev,ino:st.ino});
 }
 return chain;
}
function verifyParent(chain){for(const p of chain){const st=fs.lstatSync(p.file,{bigint:true});if(!st.isDirectory()||st.isSymbolicLink()||st.dev!==p.dev||st.ino!==p.ino)throw Error('自启动配置目录身份发生变化');}}
function readOwned(file){
 let a;try{a=fs.lstatSync(file,{bigint:true});}catch(e){if(e.code==='ENOENT')return null;throw e;}
 if(!a.isFile()||a.isSymbolicLink()||a.size>8192n||!a.ino)throw Error('已有自启动文件不安全，不修改');
 const text=fs.readFileSync(file,'utf8'),b=fs.lstatSync(file,{bigint:true});
 if(a.dev!==b.dev||a.ino!==b.ino||a.size!==b.size||a.mtimeNs!==b.mtimeNs||a.ctimeNs!==b.ctimeNs)throw Error('自启动文件读取中变化');
 const exe=/^Exec="([^"\r\n]+)" --startup$/m.exec(text)?.[1];
 if(!exe||!path.isAbsolute(exe)||path.resolve(exe)!==exe||/["\\`$%\x00-\x1f\x7f]/.test(exe)||text!==entryContent(exe))throw Error('现有桌面启动项不是拾年创建的完整记录，禁止覆盖或删除');
 return {exe,stat:b,text};
}
function readLinux(executable,options){
 try{const dir=startupRoot(options),chain=safeParent(dir,false);if(!chain)return{enabled:false,registered:false,status:'not-registered'};
  const row=readOwned(path.join(dir,ENTRY));if(!row)return{enabled:false,registered:false,status:'not-registered'};verifyParent(chain);
  const current=linuxExecutable(executable,options);return{enabled:row.exe===current,registered:true,status:row.exe===current?'configured':'previous-location'};
 }catch(error){return{enabled:false,registered:false,status:'unknown',error:error.message};}
}
function isolateOwned(file,old,chain){
 const same=readOwned(file);if(!same||same.stat.ino!==old.stat.ino||same.stat.dev!==old.stat.dev||same.text!==old.text)throw Error('原自启动记录变化，不覆盖');
 verifyParent(chain);const stash=file+'.private-'+randomUUID(),result=require('node:child_process').spawnSync('/usr/bin/mv',['-nT','--',file,stash],{timeout:10000,encoding:'utf8'});
 let moved;try{moved=readOwned(stash);}catch{}
 if(!moved||moved.stat.ino!==old.stat.ino||moved.stat.dev!==old.stat.dev||moved.text!==old.text){
  // If a competing path was isolated, never delete it or overwrite another
  // user file to restore; leave the private copy for inspection.
  try{if(!fs.existsSync(file)&&fs.lstatSync(stash).isFile())fs.linkSync(stash,file);}catch{}
  throw Error('自启动记录隔离未确认，保留现有资料');
 }
 if(result.status!==0&&fs.existsSync(file)){const current=fs.lstatSync(file,{bigint:true});if(current.dev===old.stat.dev&&current.ino===old.stat.ino)throw Error('自启动旧记录仍在原路径，停止');}
 return {file:stash,stat:moved.stat,text:moved.text};
}
function clearOwned(saved,chain){
 verifyParent(chain);const actual=readOwned(saved.file);if(!actual||actual.stat.dev!==saved.stat.dev||actual.stat.ino!==saved.stat.ino||actual.text!==saved.text)throw Error('自启动私有记录变化，保留不删除');
 fs.unlinkSync(saved.file);
}
function setLinux(executable,enabled,options){
 const dir=startupRoot(options),chain=safeParent(dir,enabled);if(!chain)return false;
 const file=path.join(dir,ENTRY),old=readOwned(file);verifyParent(chain);
 if(!enabled){if(!old)return false;const saved=isolateOwned(file,old,chain);clearOwned(saved,chain);if(readOwned(file))throw Error('自启动位置出现新记录，保留并停止');return false;}
 const current=linuxExecutable(executable,options),text=entryContent(current);
 if(old?.text===text)return true;
 const temp=file+'.new-'+randomUUID(),h=fs.openSync(temp,'wx',0o600),created=fs.fstatSync(h,{bigint:true});let previous;
 try{
  fs.writeFileSync(h,text);fs.fsyncSync(h);verifyParent(chain);const actual=fs.lstatSync(temp,{bigint:true});if(actual.ino!==created.ino||actual.dev!==created.dev||fs.readFileSync(temp,'utf8')!==text)throw Error('新自启动记录核验失败');
  if(old)previous=isolateOwned(file,old,chain);
  verifyParent(chain);fs.linkSync(temp,file);if(readOwned(file)?.text!==text)throw Error('新自启动记录核验失败');
  if(previous)clearOwned(previous,chain);return true;
 }catch(error){if(previous){try{verifyParent(chain);if(!fs.existsSync(file))fs.linkSync(previous.file,file);}catch{}}throw error;}
 finally{fs.closeSync(h);try{verifyParent(chain);const own=fs.lstatSync(temp,{bigint:true});if(own.isFile()&&!own.isSymbolicLink()&&own.ino===created.ino&&own.dev===created.dev&&fs.readFileSync(temp,'utf8')===text)fs.unlinkSync(temp);}catch(e){if(e.code!=='ENOENT')throw e;}}
}

function read(app,executable=process.execPath,platform=process.platform,options={}){
 if(platform==='win32')return readWindows(app,executable);
 if(platform==='darwin')try{return readMac(app);}catch(error){return{enabled:false,registered:false,status:'unknown',error:error.message};}
 if(platform==='linux')return readLinux(executable,options);
 return {enabled:false,registered:false,status:'unsupported'};
}
function set(app,enabled,executable=process.execPath,platform=process.platform,options={}){
 if(platform==='win32')return setWindows(app,enabled,executable);
 if(platform==='darwin')return setMac(app,enabled);
 if(platform==='linux')return setLinux(executable,enabled,options);
 throw Error('当前平台没有已验证的登录启动接口');
}
module.exports = { read, set, readWindows, setWindows };
