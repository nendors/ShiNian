'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{chromium}=require('playwright');
(async()=>{
 const dir=path.resolve(__dirname,'../../src/renderer-dist'),origin='https://shinian-recovery-fixture.test';
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE,args:['--no-sandbox','--disable-dev-shm-usage']});
 try{
  const page=await browser.newPage({viewport:{width:1280,height:800}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route(origin+'/**',route=>{const file=path.resolve(dir,new URL(route.request().url()).pathname.slice(1)||'index.html');if(!file.startsWith(dir+path.sep)||!fs.existsSync(file))return route.fulfill({status:404});return route.fulfill({body:fs.readFileSync(file),contentType:file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html'});});
  await page.addInitScript(()=>{
   const noop=()=>()=>{},state={theme:'light',paused:true,rules:[],watches:[],history:[],destination:'',keywords:[],schedule:{mode:'interval',minutes:30,time:'09:00'}};
   const id='fixture-custody',calls=[];let released=false,cleaned=false,prepared=0;
   window.__calls=calls;
   const report=()=>({id,operation:'native-move',createdAt:'2027-01-01T00:00:00Z',phase:'custody-retained',status:released?'custody-handed-off':'custody-retained',eventsValid:true,journal:{status:cleaned?'missing':'mapping-matches'},advice:'保留独立原件',openAvailable:!cleaned,locations:{quarantined:{file:'/fixture/private/original',status:released?'missing':'present'},target:{file:'/fixture/public/target',status:'present'}},...(released?{handoff:{destination:'/fixture/retained/file',capacityStatus:'released'}}:{custodyHandoffActions:[{kind:'single'}]})});
   window.api={state:async()=>state,tasks:async()=>({busy:false,waiting:0,tasks:[]}),recognition:async()=>({active:null,waiting:0}),onState:noop,onTasks:noop,onRecognition:noop,onProgress:noop,publicReleaseInfo:async()=>({current:'3.0.0-dev.55'}),recoveryList:async()=>({transactions:[report()],totalRegistrations:1,invalid:[]}),recoveryInspect:async requested=>{if(requested!==id)throw Error('wrong record');return report();},recoveryCustodyPrepare:async(requested,action)=>{calls.push(['prepare',requested,action]);if(requested!==id||action.kind!=='single')throw Error('bad action');return {id,token:'token-'+(++prepared),action,source:'/fixture/private/original',target:'/fixture/retained/file',expiresAt:'2027-01-01T00:05:00Z',noDelete:true};},recoveryCustodyConfirm:async(token,action,confirmed,evidence)=>{calls.push(['confirm',token,action,confirmed,evidence]);if(token!=='token-2'||action.kind!=='single'||confirmed!==true)throw Error('bad confirmation');released=true;return {capacityReleased:true,completeCleanup:false};},recoveryCleanupPreview:async requested=>{calls.push(['preview-cleanup',requested]);return {eligible:released,folders:['/fixture/private']};},recoveryCleanupEmpty:async requested=>{calls.push(['cleanup',requested]);if(!released)throw Error('early cleanup');cleaned=true;return {removed:['/fixture/private'],unresolved:true};}};
  });
  await page.goto(origin+'/');await page.locator('aside [data-tab=manual]').click();await page.locator('[data-tab=recovery]').click();
  await page.getByRole('button',{name:'查看核验详情'}).click();
  const detail=page.locator('#recoveryDetailDialog');
  await detail.getByRole('button',{name:'选择保留目录并核验'}).click();
  await detail.getByText('保留位置：/fixture/retained/file').waitFor();assert.equal((await page.evaluate(()=>window.__calls)).length,1);
  await detail.getByRole('button',{name:'取消',exact:true}).click();assert.equal((await page.evaluate(()=>window.__calls)).length,1);
  await detail.getByRole('button',{name:'选择保留目录并核验'}).click();
  await detail.getByRole('button',{name:'明确确认保留移交'}).click();
  await detail.getByText('实际磁盘占用未减少。',{exact:false}).waitFor();
  const calls=await page.evaluate(()=>window.__calls);assert.deepEqual(calls.slice(0,2),[['prepare','fixture-custody',{kind:'single'}],['prepare','fixture-custody',{kind:'single'}]]);assert.deepEqual(calls[2].slice(0,4),['confirm','token-2',{kind:'single'},true]);assert.equal(calls[2][4],undefined);
  page.once('dialog',d=>d.accept());await detail.getByRole('button',{name:'核验清理空残留'}).click();
  await page.getByText('已清理 1 个空暂存目录。',{exact:false}).waitFor();
  assert.deepEqual((await page.evaluate(()=>window.__calls)).slice(-2),[['preview-cleanup','fixture-custody'],['cleanup','fixture-custody']]);assert.deepEqual(errors,[]);
  console.log('PASS built recovery renderer: cancel uncommitted plan, exact explicit confirmation, no disk-release claim, separately confirmed empty residual cleanup');
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exit(1);});
