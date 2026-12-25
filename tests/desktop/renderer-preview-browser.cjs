'use strict';
// Optional renderer contract check through a built bundle with a test-only backend.
// No real file API is invoked. Run with Playwright installed in the test environment.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{chromium}=require('playwright');
(async()=>{
 const dir=path.resolve(__dirname,'../../src/renderer-dist'),origin='https://hazel-fixture.test';
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_EXECUTABLE,args:['--no-sandbox','--disable-dev-shm-usage']});
 try{
  const p=await browser.newPage({viewport:{width:1280,height:800}}),errors=[];p.on('pageerror',e=>errors.push(e.message));
  await p.route(origin+'/**',route=>{const f=path.resolve(dir,new URL(route.request().url()).pathname.slice(1)||'index.html');if(!f.startsWith(dir+path.sep)||!fs.existsSync(f))return route.fulfill({status:404});return route.fulfill({body:fs.readFileSync(f),contentType:f.endsWith('.js')?'text/javascript':f.endsWith('.css')?'text/css':'text/html'})});
  await p.addInitScript(()=>{
   const rules=[{id:'r1',name:'规则甲',enabled:true,kind:'any',action:'move',grouping:'year',sources:['C:/fixture-a'],keywords:[]},{id:'r2',name:'规则乙',enabled:true,kind:'any',action:'copy',grouping:'year',sources:['C:/fixture-b'],keywords:[]}];
   let state={theme:'system',startupAvailable:false,startup:false,paused:true,destination:'',keywords:[],watches:['C:/fixture-a','C:/fixture-b'],rules,history:[],schedule:{mode:'interval',minutes:30,time:'09:00'},datePolicy:{enabled:true,includeFolders:true,fixModified:false,exif:false}};let events={},requests=[];
   window.__requests=requests;
   const tasks=()=>({busy:false,waiting:0,active:null,tasks:[]});
   window.__broadcast=()=>events.state?.(structuredClone(state));
   window.api={state:async()=>structuredClone(state),tasks:async()=>tasks(),recognition:async()=>({active:null,waiting:0,stopping:false}),onState:f=>(events.state=f,()=>delete events.state),onTasks:f=>(events.tasks=f,()=>delete events.tasks),onProgress:()=>()=>{},onRecognition:()=>()=>{},save:async patch=>{requests.push({save:patch});state={...state,...patch};return structuredClone(state)},preferences:async patch=>{requests.push({preferences:patch});state={...state,...patch};return structuredClone(state)},schedule:async schedule=>{state={...state,schedule};return structuredClone(state)},scan:async(preview,id)=>{requests.push({preview,id});return preview?Array.from({length:105},(_,i)=>({source:'C:/fixture/'+i+'.txt',target:'C:/dest/'+i+'.txt',action:'move',skipped:i===104?'需核验':undefined})):[]}};
  });
  await p.goto(origin+'/');await p.locator('[data-tab="rules"]').click();await p.locator('#ruleList').getByText('规则甲',{exact:true}).waitFor();
  const rule=p.locator('.rule-card').filter({hasText:'规则甲'});await rule.getByRole('button',{name:'预览',exact:true}).click();await p.getByText('预览完成，共 105 项',{exact:false}).waitFor();
  assert.equal(await p.locator('#previewList .preview-item').count(),40);
  assert.match(await p.locator('#previewDialog').innerText(),/范围：规则甲/);
  await p.getByRole('button',{name:'下一页'}).click();assert.match(await p.locator('#previewList').innerText(),/40\.txt/);
  await p.getByLabel('筛选预览状态').selectOption('problem');assert.equal(await p.locator('#previewList .preview-item').count(),1);assert.match(await p.locator('#previewList').innerText(),/104\.txt/);
  await p.getByLabel('筛选预览状态').selectOption('all');await p.getByLabel('筛选预览路径').fill('104.txt');assert.equal(await p.locator('#previewList .preview-item').count(),1);
  assert.deepEqual(await p.evaluate(()=>window.__requests),[{preview:true,id:'r1'}]);
  p.once('dialog',d=>d.accept());await p.locator('#executePreview').click();assert.deepEqual(await p.evaluate(()=>window.__requests),[{preview:true,id:'r1'},{preview:false,id:'r1'}]);
  await p.locator('#scheduleMinutes').fill('45');await p.evaluate(()=>window.__broadcast());assert.equal(await p.locator('#scheduleMinutes').inputValue(),'45');
  await p.locator('#pause').click();const last=await p.evaluate(()=>window.__requests.at(-1));assert.deepEqual(last,{save:{paused:false}});
  await p.locator('[data-tab="settings"]').click();await p.locator('#themeMode').selectOption('dark');assert.deepEqual(await p.evaluate(()=>window.__requests.at(-1)),{preferences:{theme:'dark'}});
  assert.deepEqual(errors,[]);console.log('PASS real built renderer: scoped preview/no execution, pagination/filter/search, confirmed same-scope execution, draft stability, partial save');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exit(1)});
