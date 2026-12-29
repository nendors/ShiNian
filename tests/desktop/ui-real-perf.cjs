'use strict';
// Runs inside the actual Electron smoke process using live IPC/state. No
// renderer/backend mocks. Native window sizing preferred; if the CI display
// restricts it, explicitly label the real-renderer viewport override.
const fs=require('node:fs/promises'),path=require('node:path'),assert=require('node:assert/strict');
const targets=[[1280,720],[1440,900],[1920,1080]],tabs=['overview','rules','history','manual','names','versions','recovery','settings'];
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const p95=values=>[...values].sort((a,b)=>a-b)[Math.ceil(values.length*.95)-1];
async function runRealUiPerf(main,fixture,artifactDir){
 const wc=main.webContents,previous=await wc.executeJavaScript('api.state()'),original=main.getContentSize(),source=path.join(fixture,'ui-perf-source'),destination=path.join(fixture,'ui-perf-archive');
 await fs.mkdir(source,{recursive:true});
 const rules=Array.from({length:26},(_,i)=>({id:'real-ui-'+i,name:'性能测试规则 '+String(i).padStart(2,'0'),kind:'file',sources:[source],destination,action:'copy',grouping:'year',enabled:true,contains:'synthetic-'+i}));
 const measurements=[];
 let debuggerAttached=false,override=false;
 const setViewport=async(width,height)=>{
  if(override){await wc.debugger.sendCommand('Emulation.clearDeviceMetricsOverride');override=false;}
  main.setContentSize(width,height);await delay(120);
  let size=await wc.executeJavaScript('[innerWidth,innerHeight]');
  if(size[0]===width&&size[1]===height)return {mode:'native-window',size};
  const nativeSize=size;
  if(!wc.debugger.isAttached()){wc.debugger.attach('1.3');debuggerAttached=true;}
  await wc.debugger.sendCommand('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});override=true;await delay(120);
  size=await wc.executeJavaScript('[innerWidth,innerHeight]');
  assert.deepEqual(size,[width,height],'actual Electron viewport dimensions');
  return {mode:'renderer-viewport-override',size,nativeSize};
 };
 try{
  await wc.executeJavaScript('api.save({paused:true,rules:'+JSON.stringify(rules)+'})');
  assert.equal((await wc.executeJavaScript('api.state()')).rules.length,26,'must use actual saved configuration');
  for(const [width,height] of targets){
   const view=await setViewport(width,height);
   for(const theme of ['light','dark']){
    // Exercise the real preference control and IPC, not a fixed 60ms
    // assumption about React scheduling on loaded Intel/VM runners.
    // Readiness uses a fixed failure deadline and two actual painted frames;
    // retain theme-switch latency separately from the interaction P95 sample.
    const themeEvidence=await wc.executeJavaScript(`(async()=>{
     const wanted=${JSON.stringify(theme)},expectedBackground=wanted==='dark'?'rgb(19, 27, 28)':'rgb(245, 247, 246)';
     const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve)),deadline=performance.now()+5000;
     document.querySelector('[data-tab=settings]').click();
     const select=document.getElementById('themeMode');
     if(!select)throw Error('Real settings theme control missing');
     while(document.getElementById('settings').classList.contains('hidden')){if(performance.now()>deadline)throw Error('Real settings did not open');await frame();}
     const start=performance.now();Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(select,wanted);
     select.dispatchEvent(new Event('change',{bubbles:true}));
     let observed=null,consecutive=0;
     const until=performance.now()+5000;
     while(performance.now()<until){
      await frame();
      observed={applied:document.documentElement.dataset.theme,selected:select.value,background:getComputedStyle(document.body).backgroundColor};
      if(observed.applied===wanted&&observed.selected===wanted&&observed.background===expectedBackground){
       if(++consecutive>=2){const saved=await api.state();if(saved.theme===wanted)return {...observed,saved:saved.theme,themeLatencyMs:performance.now()-start};consecutive=0;}
      }else consecutive=0;
     }
     throw Error('Real theme was not applied and saved: '+JSON.stringify({wanted,observed}));
    })()`);
    console.log('REAL THEME SWITCH',JSON.stringify({width,height,theme,...themeEvidence}));
    const r=await wc.executeJavaScript(`(async()=>{
     const tabs=${JSON.stringify(tabs)},samples=[],frame=()=>new Promise(r=>requestAnimationFrame(()=>r())),settle=async()=>{await frame();await frame();};
     const ready=async(test,description)=>{for(let n=0;n<120;n++){if(test())return;await frame();}throw Error('Renderer did not reach '+description);};
     const measure=async(label,action,condition)=>{const start=performance.now();action();await ready(condition,label);await settle();samples.push({label,ms:performance.now()-start});};
     if(document.documentElement.dataset.theme!==${JSON.stringify(theme)})throw Error('Real theme was not applied');
     for(let repeat=0;repeat<2;repeat++)for(const tab of tabs){
      const button=document.querySelector('[data-tab="'+tab+'"]'),panel=document.getElementById(tab);
      if(!button||!panel)throw Error('Missing actual view '+tab);
      await measure('navigate:'+tab,()=>button.click(),()=>(tab==='versions'?button.getAttribute('aria-pressed')==='true':button.getAttribute('aria-current')==='page')&&!panel.classList.contains('hidden'));
      if(document.documentElement.scrollWidth>innerWidth+1)throw Error('Horizontal overflow in '+tab+' at '+innerWidth+'x'+innerHeight);
     }
     const ruleNav=document.querySelector('[data-tab="rules"]');ruleNav.click();await settle();
     const search=document.querySelector('[aria-label="搜索规则"]'),filter=document.querySelector('[aria-label="筛选规则状态"]');
     if(!search||!filter)throw Error('Real rule filter missing');
     const setInput=(el,value)=>{const proto=el instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLInputElement.prototype;Object.getOwnPropertyDescriptor(proto,'value').set.call(el,value);el.dispatchEvent(new Event(el instanceof HTMLSelectElement?'change':'input',{bubbles:true}));};
     const count=()=>document.querySelectorAll('#ruleList .rule-card').length;
     await measure('rule-search',()=>setInput(search,'性能测试规则 25'),()=>count()===1&&document.getElementById('ruleList').textContent.includes('性能测试规则 25'));
     // The rule list remains mounted but is not rebuilt by unrelated tab
     // changes. Check live draft state; these correctness-only clicks are
     // outside the unchanged 114 timed interaction samples.
     const historyNav=document.querySelector('[data-tab="history"]');historyNav.click();await ready(()=>historyNav.getAttribute('aria-current')==='page','history draft check');await settle();
     ruleNav.click();await ready(()=>ruleNav.getAttribute('aria-current')==='page','rule draft return');await settle();
     if(search.value!=='性能测试规则 25'||count()!==1)throw Error('Rule search draft lost when changing actual tabs');
     await measure('rule-search-clear',()=>setInput(search,''),()=>count()===12);
     await measure('rule-state-filter',()=>setInput(filter,'enabled'),()=>count()===12&&filter.value==='enabled');
     const next=()=>[...document.querySelectorAll('#rules .preview-pager button')].find(el=>el.textContent==='下一页');
     await measure('rules-page-2',()=>next().click(),()=>document.getElementById('ruleList').textContent.includes('性能测试规则 12'));
     await measure('rules-page-3',()=>next().click(),()=>count()===2);
     // Return first page for the next real viewport and collect actual IPC
     // response timing separately rather than confusing it with paint P95.
     setInput(filter,'all');await settle();
     const ipcStart=performance.now(),records=await api.state(),ipcMs=performance.now()-ipcStart;
     if(records.rules.length!==26||!Array.isArray(records.history))throw Error('Real backend state invalid');
     return {samples,ipcMs,historyCount:records.history.length};
    })()`);
    // On headless Windows the native focus request may be ignored by the
    // host OS. Deliver trusted real Chromium keyboard input through CDP,
    // not a synthetic DOM click or mocked renderer.
    main.focus();wc.focus();await delay(40);
    if(!wc.debugger.isAttached()){wc.debugger.attach('1.3');debuggerAttached=true;}
    const navBefore=await wc.executeJavaScript(`(()=>{const nav=document.querySelector('[data-tab=overview]');nav.focus();window.__perfKeyEvents=[];const record=e=>window.__perfKeyEvents.push({type:e.type,key:e.key||null,trusted:e.isTrusted,target:e.target?.dataset?.tab||null});nav.addEventListener('keydown',record,{once:true});nav.addEventListener('click',record,{once:true});return document.activeElement.dataset.tab;})()`);
    assert.equal(navBefore,'overview');
    await wc.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,nativeVirtualKeyCode:13,text:'\r',unmodifiedText:'\r'});
    await wc.debugger.sendCommand('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,nativeVirtualKeyCode:13});
    for(let n=0;n<75;n++){if(await wc.executeJavaScript("document.querySelector('[data-tab=overview]').getAttribute('aria-current')==='page'"))break;await delay(20);}
    const keyEvidence=await wc.executeJavaScript("({current:document.querySelector('[data-tab=overview]').getAttribute('aria-current'),events:window.__perfKeyEvents,focus:document.activeElement?.dataset?.tab,documentFocused:document.hasFocus()})");
    console.log('REAL UI VIEW',JSON.stringify({width,height,theme,mode:view.mode,p95Ms:p95(r.samples.map(x=>x.ms)),ipcMs:r.ipcMs,keyEvidence,slowest:r.samples.slice().sort((a,b)=>b.ms-a.ms).slice(0,4)}));
    assert.equal(keyEvidence.current,'page','actual Chromium keyboard navigation '+JSON.stringify(keyEvidence));
    assert.ok(keyEvidence.events.some(e=>e.type==='keydown'&&e.key==='Enter'&&e.trusted&&e.target==='overview'),'trusted keyboard event not observed');
    measurements.push({width,height,theme,...view,...r,themeEvidence,p95Ms:p95(r.samples.map(x=>x.ms))});
   }
  }
  const values=measurements.flatMap(x=>x.samples.map(s=>s.ms)),report={actualElectron:true,liveBackend:true,samples:values.length,p95Ms:p95(values),targetMs:200,measurements};
  await fs.mkdir(artifactDir,{recursive:true});await fs.writeFile(path.join(artifactDir,'real-ui-performance.json'),JSON.stringify(report,null,2));
  console.log('REAL UI PERF',JSON.stringify({samples:report.samples,p95Ms:report.p95Ms,views:measurements.map(x=>({width:x.width,height:x.height,theme:x.theme,mode:x.mode,p95Ms:x.p95Ms,ipcMs:x.ipcMs,themeLatencyMs:x.themeEvidence.themeLatencyMs,historyCount:x.historyCount}))}));
  assert.ok(report.p95Ms<=200,'Actual renderer interaction P95 exceeds 200ms: '+report.p95Ms.toFixed(1));
  return report;
 }finally{
  if(override&&wc.debugger.isAttached())await wc.debugger.sendCommand('Emulation.clearDeviceMetricsOverride').catch(()=>{});
  if(debuggerAttached&&wc.debugger.isAttached())wc.debugger.detach();
  main.setContentSize(...original);await wc.executeJavaScript('api.save({paused:true,rules:'+JSON.stringify(previous.rules)+'})').catch(()=>{});
  await wc.executeJavaScript('api.preferences({theme:'+JSON.stringify(previous.theme||'system')+',startup:false})').catch(()=>{});
 }
}
module.exports={runRealUiPerf};
