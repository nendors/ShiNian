const {test}=require('node:test');
const assert=require('node:assert/strict');
const startup=require('../../src/main/startup');
test('使用自定义启动项名核验，兼容 openAtLogin=false 的真实注册情况',()=>{
 const exe='C:\\Apps\\ShiNian.exe';let enabled=false,registered=false;
 const app={setLoginItemSettings(value){assert.equal(value.name,'ShiNian');assert.deepEqual(value.args,['--startup']);registered=value.openAtLogin;enabled=value.enabled;},getLoginItemSettings(){return{openAtLogin:false,launchItems:registered?[{name:'ShiNian',path:exe,args:['--startup'],scope:'user',enabled}]:[]};}};
 assert.equal(startup.set(app,true,exe),true);assert.equal(startup.read(app,exe).enabled,true);assert.equal(startup.set(app,false,exe),false);
 app.setLoginItemSettings=()=>{registered=true;enabled=false;};assert.throws(()=>startup.set(app,true,exe),/Windows 已禁用/);

 const quotedApp={
   setLoginItemSettings(){},
   getLoginItemSettings(){return{openAtLogin:false,launchItems:[{name:'ShiNian',path:`"${exe}" --startup`,scope:'user',enabled:true}]};},
 };
 assert.equal(startup.set(quotedApp,true,exe),true);
});
