'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{chromium}=require('playwright');
(async()=>{
 const dir=path.resolve(__dirname,'../../src/renderer-dist'),origin='https://shinian-retained-tree-fixture.test';
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE,args:['--no-sandbox','--disable-dev-shm-usage']});
 try{
  const page=await browser.newPage({viewport:{width:1280,height:800}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route(origin+'/**',route=>{const file=path.resolve(dir,new URL(route.request().url()).pathname.slice(1)||'index.html');if(!file.startsWith(dir+path.sep)||!fs.existsSync(file))return route.fulfill({status:404});return route.fulfill({body:fs.readFileSync(file),contentType:file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html'});});
  await page.addInitScript(()=>{
   const noop=()=>()=>{},state={theme:'light',paused:true,rules:[],watches:[],history:[],destination:'',keywords:[],schedule:{mode:'interval',minutes:30,time:'09:00'}};
   const id='fixture-tree',calls=[];let done=0,prepared=0;window.__calls=calls;
   const roles=['source-root','target-root'],source=role=>'/fixture/private/'+role,target=role=>'/fixture/retained/'+role;
   const report=()=>({id,operation:'overwrite',createdAt:'2027-01-01T00:00:00Z',phase:'cleanup-pending',status:done===2?'retained-tree-handed-off':'both-preserved',eventsValid:true,journal:{status:'mapping-matches'},advice:'保留完整目录',openAvailable:true,locations:{target:{file:'/fixture/public/target',status:'present'}},retainedTreeHandoff:{state:done===2?'relocated':'retained',sharedStage:true,parts:roles.map((role,i)=>({role,state:i<done?'relocated':'available',source:source(role),...(i<done?{target:target(role)}:{})}))},...(done===2?{}:{retainedTreeActions:[{kind:'retained-root',role:roles[done]}]})});
   window.api={state:async()=>state,tasks:async()=>({busy:false,waiting:0,tasks:[]}),recognition:async()=>({active:null,waiting:0}),onState:noop,onTasks:noop,onRecognition:noop,onProgress:noop,publicReleaseInfo:async()=>({current:'3.0.0-dev.56'}),recoveryList:async()=>({transactions:[report()],totalRegistrations:1,invalid:[]}),recoveryInspect:async requested=>{if(requested!==id)throw Error('wrong record');return report();},recoveryCustodyPrepare:async(requested,action)=>{calls.push(['prepare',requested,action]);if(requested!==id||action.kind!=='retained-root'||action.role!==roles[done])throw Error('wrong role');return {id,token:'token-'+(++prepared),action,source:source(action.role),target:target(action.role),expiresAt:'2027-01-01T00:05:00Z',noDelete:true,retainedTree:true,sharedStage:done===1,historicalStatus:'historical-content-matches'};},recoveryCustodyConfirm:async(token,action,confirmed,evidence)=>{calls.push(['confirm',token,action,confirmed,evidence]);if(action.role!==roles[done]||action.kind!=='retained-root'||confirmed!==true||evidence!=='historical-content-matches')throw Error('bad confirmation');done++;return {allRootsRetained:done===2,capacityReleased:false,noDelete:true,completeCleanup:false};}};
  });
  await page.goto(origin+'/');await page.locator('aside [data-tab=manual]').click();await page.locator('[data-tab=recovery]').click();
  await page.getByRole('button',{name:'查看核验详情'}).click();const detail=page.locator('#recoveryDetailDialog');
  await detail.getByRole('button',{name:'选择同卷目录并核验来源原件'}).click();await detail.getByText('保留位置：/fixture/retained/source-root',{exact:true}).waitFor();
  await detail.getByRole('button',{name:'取消',exact:true}).click();assert.equal((await page.evaluate(()=>window.__calls)).length,1);
  await detail.getByRole('button',{name:'选择同卷目录并核验来源原件'}).click();await detail.getByRole('button',{name:'明确确认保留移交'}).click();
  await detail.getByText('本处完整保留目录已核验',{exact:false}).waitFor();await detail.getByRole('button',{name:'选择同卷目录并核验目标事务目录'}).click();
  await detail.getByText('新件暂存仍是公共目标的共享硬链接',{exact:false}).waitFor();await detail.getByRole('button',{name:'明确确认保留移交'}).click();
  await detail.getByText('两处完整保留目录与回执均已核验',{exact:false}).waitFor();
  assert.equal(await detail.getByRole('button',{name:'核验清理空残留'}).count(),0);
  const calls=await page.evaluate(()=>window.__calls);assert.deepEqual(calls[2],['confirm','token-2',{kind:'retained-root',role:'source-root'},true,'historical-content-matches']);assert.deepEqual(calls[4],['confirm','token-3',{kind:'retained-root',role:'target-root'},true,'historical-content-matches']);assert.deepEqual(errors,[]);
  console.log('PASS built renderer: exact source and target roles, explicit confirm, shared-link warning, no cleanup or capacity claim');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exit(1);});
