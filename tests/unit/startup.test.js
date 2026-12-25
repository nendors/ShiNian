const {test}=require('node:test');
const assert=require('node:assert/strict');
const startup=require('../../src/main/startup');
test('使用自定义启动项名核验，兼容 openAtLogin=false 的真实注册情况',()=>{
 const exe='C:\\Apps\\ShiNian.exe';let enabled=false,registered=false;
 const app={setLoginItemSettings(value){assert.equal(value.name,'ShiNian');assert.deepEqual(value.args,['--startup']);registered=value.openAtLogin;enabled=value.enabled;},getLoginItemSettings(){return{openAtLogin:false,launchItems:registered?[{name:'ShiNian',path:exe,args:['--startup'],scope:'user',enabled}]:[]};}};
 assert.equal(startup.set(app,true,exe,'win32'),true);assert.equal(startup.read(app,exe,'win32').enabled,true);assert.equal(startup.set(app,false,exe,'win32'),false);
 app.setLoginItemSettings=()=>{registered=true;enabled=false;};assert.throws(()=>startup.set(app,true,exe,'win32'),/Windows 已禁用/);

 const quotedApp={
   setLoginItemSettings(){},
   getLoginItemSettings(){return{openAtLogin:false,launchItems:[{name:'ShiNian',path:`"${exe}" --startup`,scope:'user',enabled:true}]};},
 };
 assert.equal(startup.set(quotedApp,true,exe,'win32'),true);
});
test('macOS uses actual mainAppService status and does not claim registration while approval is required',()=>{
 let status='not-registered';const app={getLoginItemSettings(opts){assert.equal(opts.type,'mainAppService');return {openAtLogin:status==='enabled',status};},setLoginItemSettings(input){assert.equal(input.type,'mainAppService');status=input.openAtLogin?'enabled':'not-registered';}};
 assert.equal(startup.set(app,true,'/fake','darwin'),true);assert.equal(startup.read(app,'/fake','darwin').enabled,true);assert.equal(startup.set(app,false,'/fake','darwin'),false);
 app.setLoginItemSettings=()=>{status='requires-approval';};assert.throws(()=>startup.set(app,true,'/fake','darwin'),/系统设置/);assert.equal(startup.read(app,'/fake','darwin').enabled,false);
});
test('Linux XDG actual startup file uses stable executable and never overwrites a foreign entry',{skip:process.platform!=='linux'},async t=>{
 const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),root=await fs.mkdtemp(path.join(os.tmpdir(),'shinian-startup-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const exe=path.join(root,'拾年 app'),other=path.join(root,'拾年 new'),options={env:{XDG_CONFIG_HOME:root},home:root};await fs.writeFile(exe,'fixture',{mode:0o700});await fs.writeFile(other,'fixture',{mode:0o700});
 const file=path.join(root,'autostart','com.hinto.shinian.desktop');
 assert.equal(startup.read({},exe,'linux',options).enabled,false);assert.equal(startup.set({},true,exe,'linux',options),true);assert.match(await fs.readFile(file,'utf8'),/Exec=".*拾年 app" --startup/);assert.equal(startup.read({},exe,'linux',options).enabled,true);
 assert.equal(startup.set({},true,other,'linux',options),true);assert.match(await fs.readFile(file,'utf8'),/拾年 new/);assert.equal(startup.set({},false,other,'linux',options),false);await assert.rejects(fs.access(file));
 await fs.writeFile(file,'[Desktop Entry]\nExec=other-application\n');assert.throws(()=>startup.set({},true,exe,'linux',options),/禁止覆盖/);assert.throws(()=>startup.set({},false,exe,'linux',options),/禁止覆盖/);assert.equal(await fs.readFile(file,'utf8'),'[Desktop Entry]\nExec=other-application\n');
});
