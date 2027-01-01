import { chromium } from 'playwright';
import { launchOptions } from './browser-runtime.mjs';

const browser=await chromium.launch(launchOptions());
const results=[];

for(const width of [1101,1150,1190]){
  const page=await browser.newPage({viewport:{width,height:800},colorScheme:'dark'});
  await page.goto(process.env.CODEX_WEBUI_TEST_URL||'http://127.0.0.1:8899',{waitUntil:'networkidle'});
  await page.waitForFunction(()=>globalThis.__codexWebuiDebug);
  await page.evaluate(()=>{
    const api=globalThis.__codexWebuiDebug;
    api.notify('turn/diff/updated',{turnId:'responsive-turn',threadId:'responsive-thread',diff:'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old();\n+next();\n'});
    document.querySelector('#reviewMode').click();
  });
  await page.click('#toggleSidePanel');
  await page.click('[data-side-panel-action="review"]');
  await page.waitForFunction(()=>document.activeElement?.id==='closeSidePanel');
  const result=await page.evaluate(()=>({width:innerWidth,scrollWidth:document.documentElement.scrollWidth,mainWidth:document.querySelector('.conversation-shell').getBoundingClientRect().width,panelWidth:document.querySelector('#sidePanel').getBoundingClientRect().width,ariaModal:document.querySelector('#sidePanel').getAttribute('aria-modal'),conversationInert:document.querySelector('.conversation-shell').inert,activeId:document.activeElement?.id}));
  results.push(result);
  await page.close();
}

for(const width of [320,360]){
  const page=await browser.newPage({viewport:{width,height:700},isMobile:true,hasTouch:true,colorScheme:'dark'});
  await page.goto(process.env.CODEX_WEBUI_TEST_URL||'http://127.0.0.1:8899',{waitUntil:'networkidle'});
  await page.click('#toggleBottomPanel');
  const bottom=await page.evaluate(()=>{const panel=document.querySelector('#bottomPanel').getBoundingClientRect();return {width:innerWidth,scrollWidth:document.documentElement.scrollWidth,panel,title:document.querySelector('#bottomPanelTab').textContent.trim(),utilityVisible:!document.querySelector('#bottomPanelUtility').hidden}});
  await page.click('#bottomPanelTab');
  const launcher=await page.evaluate(()=>{const panel=document.querySelector('#bottomPanel').getBoundingClientRect(),buttons=[...document.querySelectorAll('[data-bottom-panel-action]')].map(node=>node.getBoundingClientRect().toJSON());return {title:document.querySelector('#bottomPanelTab').textContent.trim(),visible:!document.querySelector('#bottomPanelLauncher').hidden,buttonsInside:buttons.every(rect=>rect.left>=panel.left&&rect.right<=panel.right)}});
  await page.click('[data-bottom-panel-action="terminal"]');
  await page.waitForFunction(()=>document.querySelector('#terminalHost')?.dataset.connected==='true');
  const terminal=await page.evaluate(()=>({title:document.querySelector('#bottomPanelTab').textContent.trim(),utilityVisible:!document.querySelector('#bottomPanelUtility').hidden,visible:!document.querySelector('#terminalHost').hidden,connected:document.querySelector('#terminalHost').dataset.connected,xterm:Boolean(document.querySelector('#terminalHost .xterm'))}));
  const result={...bottom,launcher,terminal};
  results.push(result);
  await page.close();
}

{
  const page=await browser.newPage({viewport:{width:1190,height:800},colorScheme:'dark'});
  await page.goto(process.env.CODEX_WEBUI_TEST_URL||'http://127.0.0.1:8899',{waitUntil:'networkidle'});
  await page.click('#toggleSidePanel');
  await page.waitForFunction(()=>document.querySelector('.conversation-shell').inert&&document.querySelector('#sidePanel').getAttribute('aria-modal')==='true');
  const overlay=await page.evaluate(()=>({conversationInert:document.querySelector('.conversation-shell').inert,modal:document.querySelector('#sidePanel').getAttribute('aria-modal')}));
  await page.setViewportSize({width:1280,height:800});
  await page.waitForFunction(()=>!document.querySelector('.conversation-shell').inert&&document.querySelector('#sidePanel').getAttribute('aria-modal')==='false');
  const docked=await page.evaluate(()=>({conversationInert:document.querySelector('.conversation-shell').inert,modal:document.querySelector('#sidePanel').getAttribute('aria-modal')}));
  await page.setViewportSize({width:1190,height:800});
  await page.waitForFunction(()=>document.querySelector('.conversation-shell').inert&&document.querySelector('#sidePanel').getAttribute('aria-modal')==='true'&&document.activeElement?.id==='closeSidePanel');
  const overlayAgain=await page.evaluate(()=>({conversationInert:document.querySelector('.conversation-shell').inert,modal:document.querySelector('#sidePanel').getAttribute('aria-modal'),activeId:document.activeElement?.id}));
  results.push({breakpointSync:{overlay,docked,overlayAgain}});
  await page.close();
}

async function readyHandleBox(page){
  await page.waitForFunction(()=>{
    const panel=document.querySelector('#sidePanel'),shell=document.querySelector('.app-shell'),handle=document.querySelector('#sidePanelResize');
    if(!panel||!shell||!handle||panel.hidden||handle.hidden)return false;
    if([...shell.getAnimations(),...panel.getAnimations()].some(animation=>animation.playState==='running'))return false;
    const rect=handle.getBoundingClientRect(),panelRect=panel.getBoundingClientRect();
    return rect.width>0&&Math.abs(panelRect.right-innerWidth)<1;
  },null,{timeout:5000});
  return page.locator('#sidePanelResize').boundingBox();
}
let resize;
{
  const page=await browser.newPage({viewport:{width:1440,height:900},colorScheme:'dark'});
  await page.goto(process.env.CODEX_WEBUI_TEST_URL||'http://127.0.0.1:8899',{waitUntil:'networkidle'});
  await page.click('#toggleSidePanel');
  await page.waitForFunction(()=>!document.querySelector('#sidePanel').hidden&&document.querySelector('#sidePanel').getBoundingClientRect().width>0);
  const initial=await page.evaluate(()=>{const handle=document.querySelector('#sidePanelResize');return {exists:Boolean(handle),role:handle?.getAttribute('role'),orientation:handle?.getAttribute('aria-orientation'),tabIndex:handle?.tabIndex,valueNow:Number(handle?.getAttribute('aria-valuenow')),width:document.querySelector('#sidePanel').getBoundingClientRect().width}});
  const box=await readyHandleBox(page);
  const startX=box.x+box.width/2,startY=box.y+120;
  await page.mouse.move(startX,startY);
  await page.mouse.down();
  if(!await page.evaluate(()=>document.body.classList.contains('side-panel-resizing')))throw new Error('Side panel resize pointerdown did not start dragging on the resize handle');
  await page.evaluate(()=>{
    window.__dragSamples=[];
    const sample=()=>{
      const panel=document.querySelector('#sidePanel'),rect=panel.getBoundingClientRect(),tracks=getComputedStyle(document.querySelector('.app-shell')).gridTemplateColumns.split(' ').map(parseFloat);
      window.__dragSamples.push({panelRight:rect.right,panelWidth:rect.width,viewport:innerWidth,trackWidth:tracks[2]??0,stored:localStorage.getItem('codex-webui-side-panel-width')});
    };
    sample();window.__dragTimer=setInterval(sample,16);
  });
  await page.mouse.move(startX-160,startY,{steps:8});
  await page.waitForTimeout(80);
  const midDrag=await page.evaluate(()=>{
    clearInterval(window.__dragTimer);
    const samples=window.__dragSamples;
    return {resizing:document.body.classList.contains('side-panel-resizing'),maxOverflow:Math.max(...samples.map(s=>s.panelRight-s.viewport)),maxTrackDelta:Math.max(...samples.map(s=>Math.abs(s.trackWidth-s.panelWidth))),storedDuringDrag:samples.at(-1).stored,last:samples.at(-1)};
  });
  await page.mouse.up();
  const dragged=await page.evaluate(()=>{const rect=document.querySelector('#sidePanel').getBoundingClientRect(),tracks=getComputedStyle(document.querySelector('.app-shell')).gridTemplateColumns.split(' ').map(parseFloat);return {width:rect.width,panelRight:rect.right,viewport:innerWidth,trackWidth:tracks[2],resizing:document.body.classList.contains('side-panel-resizing'),stored:Number(localStorage.getItem('codex-webui-side-panel-width')),mainWidth:document.querySelector('.conversation-shell').getBoundingClientRect().width}});
  await page.focus('#sidePanelResize');
  await page.keyboard.press('ArrowLeft');
  const keyGrow=await page.evaluate(()=>({width:document.querySelector('#sidePanel').getBoundingClientRect().width,valueNow:Number(document.querySelector('#sidePanelResize').getAttribute('aria-valuenow'))}));
  await page.keyboard.press('ArrowRight');
  const keyShrink=await page.evaluate(()=>({width:document.querySelector('#sidePanel').getBoundingClientRect().width,stored:Number(localStorage.getItem('codex-webui-side-panel-width'))}));
  const escBox=await readyHandleBox(page);
  await page.focus('#sidePanelResize');
  await page.mouse.move(escBox.x+escBox.width/2,escBox.y+120);
  await page.mouse.down();
  await page.mouse.move(escBox.x+escBox.width/2-100,escBox.y+120,{steps:4});
  const beforeEscapeStored=await page.evaluate(()=>localStorage.getItem('codex-webui-side-panel-width'));
  await page.keyboard.press('Escape');
  await page.mouse.up();
  const afterEscape=await page.evaluate(()=>{const rect=document.querySelector('#sidePanel').getBoundingClientRect();return {width:rect.width,panelRight:rect.right,viewport:innerWidth,stored:Number(localStorage.getItem('codex-webui-side-panel-width')),resizing:document.body.classList.contains('side-panel-resizing')}});
  await page.reload({waitUntil:'networkidle'});
  await page.click('#toggleSidePanel');
  await page.waitForFunction(()=>!document.querySelector('#sidePanel').hidden&&document.querySelector('#sidePanel').getBoundingClientRect().width>0);
  const afterReload=await page.evaluate(()=>({width:document.querySelector('#sidePanel').getBoundingClientRect().width,stored:Number(localStorage.getItem('codex-webui-side-panel-width'))}));
  const extremeWidths=[];
  for(const targetX of [2000,-500]){
    const handleBox=await readyHandleBox(page);
    const y=handleBox.y+120,x=handleBox.x+handleBox.width/2;
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.mouse.move(targetX,y,{steps:6});
    await page.mouse.up();
    extremeWidths.push(await page.evaluate(()=>({width:document.querySelector('#sidePanel').getBoundingClientRect().width,mainWidth:document.querySelector('.conversation-shell').getBoundingClientRect().width})));
  }
  const afterExtremes=await page.evaluate(()=>{const handle=document.querySelector('#sidePanelResize');return {min:Number(handle.getAttribute('aria-valuemin')),max:Number(handle.getAttribute('aria-valuemax')),valueNow:Number(handle.getAttribute('aria-valuenow'))}});
  afterExtremes.widths=extremeWidths;
  resize={initial,midDrag,dragged,keyGrow,keyShrink,beforeEscapeStored,afterEscape,afterReload,afterExtremes};
  await page.close();
}

for(const width of [1190,360]){
  const page=await browser.newPage({viewport:{width,height:800},colorScheme:'dark'});
  await page.addInitScript(()=>localStorage.setItem('codex-webui-side-panel-width','640'));
  await page.goto(process.env.CODEX_WEBUI_TEST_URL||'http://127.0.0.1:8899',{waitUntil:'networkidle'});
  await page.click('#toggleSidePanel');
  await page.waitForFunction(()=>!document.querySelector('#sidePanel').hidden&&document.querySelector('#sidePanel').getBoundingClientRect().width>0);
  const result=await page.evaluate(()=>{const handle=document.querySelector('#sidePanelResize');return {width:innerWidth,panelWidth:document.querySelector('#sidePanel').getBoundingClientRect().width,handleVisible:Boolean(handle&&handle.getClientRects().length&&getComputedStyle(handle).display!=='none'),stored:localStorage.getItem('codex-webui-side-panel-width')}});
  results.push({overlayWidth:result});
  await page.close();
}

const testBase=process.env.CODEX_WEBUI_TEST_URL||'http://127.0.0.1:8899';
async function readyResizerBox(page,opts){
  await page.waitForFunction(({handleId,panelId})=>{
    const handle=document.getElementById(handleId),panel=document.getElementById(panelId),shell=document.querySelector('.app-shell');
    if(!handle||!panel||!shell||handle.hidden||panel.hidden||!handle.getClientRects().length)return false;
    if([...shell.getAnimations(),...panel.getAnimations()].some(a=>a.playState==='running'))return false;
    const r=handle.getBoundingClientRect();return r.width>0&&r.height>0;
  },{handleId:opts.handleId,panelId:opts.panelId},{timeout:5000});
  return page.locator(`#${opts.handleId}`).boundingBox();
}
async function installResizerMeasure(page,opts){
  await page.evaluate(o=>{
    window.__measureResizer=()=>{
      const panel=document.getElementById(o.panelId),main=document.querySelector('.conversation-shell'),r=panel.getBoundingClientRect(),m=main.getBoundingClientRect(),cs=getComputedStyle(document.querySelector('.app-shell'));
      const base={stored:localStorage.getItem(o.storageKey),resizing:document.body.classList.contains(o.dragClass)};
      if(o.kind==='sidebar'){const track=parseFloat(cs.gridTemplateColumns.split(' ')[0]),topTrack=parseFloat(getComputedStyle(document.querySelector('.topbar')).gridTemplateColumns.split(' ')[0]);return {...base,size:r.width,track,deltaA:Math.abs(r.width-track),deltaB:Math.abs(r.right-m.left),deltaC:Math.abs(topTrack-r.width),mainSize:m.width}}
      if(o.kind==='right'){const track=parseFloat(cs.gridTemplateColumns.split(' ')[2]);return {...base,size:r.width,track,deltaA:Math.abs(r.width-track),deltaB:Math.abs(r.right-innerWidth),deltaC:0,mainSize:m.width}}
      const track=parseFloat(cs.gridTemplateRows.split(' ')[2]);
      return {...base,size:r.height,track,deltaA:Math.abs(r.height-track),deltaB:Math.abs(r.top-m.bottom),deltaC:0,mainSize:m.height};
    };
  },opts);
}
async function runResizerScenario(page,opts){
  if(!await page.locator(`#${opts.handleId}`).count())return {missing:opts.handleId};
  await installResizerMeasure(page,opts);
  const snap=()=>page.evaluate(()=>window.__measureResizer()),pt=b=>opts.axis==='x'?{x:b.x+b.width/2,y:b.y+120}:{x:b.x+b.width/2,y:b.y+b.height/2},coordDelta=d=>opts.axis==='x'?{dx:d,dy:0}:{dx:0,dy:d};
  const box=await readyResizerBox(page,opts),start=pt(box),delta=opts.sign>0?120:-120,move=coordDelta(delta);
  const aria=await page.evaluate(id=>{const h=document.getElementById(id);return {role:h.getAttribute('role'),orientation:h.getAttribute('aria-orientation'),tabIndex:h.tabIndex,valueNow:Number(h.getAttribute('aria-valuenow')),min:Number(h.getAttribute('aria-valuemin')),max:Number(h.getAttribute('aria-valuemax')),touchAction:getComputedStyle(h).touchAction}},opts.handleId);
  const initial=await snap();
  await page.mouse.move(start.x,start.y);await page.mouse.down();
  const started=await page.evaluate(dc=>document.body.classList.contains(dc),opts.dragClass);
  await page.evaluate(()=>{window.__rs=[];const s=()=>window.__rs.push(window.__measureResizer());s();window.__rt=setInterval(s,16)});
  await page.mouse.move(start.x+move.dx,start.y+move.dy,{steps:8});await page.waitForTimeout(80);
  const mid=await page.evaluate(()=>{clearInterval(window.__rt);const a=window.__rs;return {resizing:a.at(-1).resizing,deltaA:Math.max(...a.map(s=>s.deltaA)),deltaB:Math.max(...a.map(s=>s.deltaB)),deltaC:Math.max(...a.map(s=>s.deltaC)),storedDuring:a.at(-1).stored,size:a.at(-1).size,mainMin:Math.min(...a.map(s=>s.mainSize))}});
  await page.mouse.up();
  const afterDrag=await snap();
  await page.focus(`#${opts.handleId}`);
  await page.keyboard.press(opts.growKey);await readyResizerBox(page,opts);const keyGrow=await snap();
  await page.keyboard.press(opts.shrinkKey);await readyResizerBox(page,opts);const keyShrink=await snap();
  await page.keyboard.press('Home');await readyResizerBox(page,opts);const home=await snap(),homeMin=Number(await page.locator(`#${opts.handleId}`).getAttribute('aria-valuemin'));
  await page.keyboard.press('End');await readyResizerBox(page,opts);const endState=await snap(),endMax=Number(await page.locator(`#${opts.handleId}`).getAttribute('aria-valuemax'));
  await page.keyboard.press('Home');
  for(let i=0;i<5;i++)await page.keyboard.press(opts.growKey);
  await readyResizerBox(page,opts);const target=await snap();
  await page.focus(`#${opts.handleId}`);
  const eb=await readyResizerBox(page,opts),es=pt(eb),eg=coordDelta(opts.sign>0?80:-80);
  await page.mouse.move(es.x,es.y);await page.mouse.down();
  await page.mouse.move(es.x+eg.dx,es.y+eg.dy,{steps:4});
  const escapeStoredBefore=await page.evaluate(k=>localStorage.getItem(k),opts.storageKey);
  await page.keyboard.press('Escape');await page.mouse.up();
  const afterEscape=await snap();
  await page.reload({waitUntil:'networkidle'});
  if(opts.kind==='bottom'){await page.click('#toggleBottomPanel');await page.waitForFunction(()=>!document.querySelector('#bottomPanel').hidden&&document.querySelector('#bottomPanel').getBoundingClientRect().height>0)}
  await installResizerMeasure(page,opts);
  await readyResizerBox(page,opts);
  const restored=await snap(),extremes=[];
  for(const growDir of [false,true]){
    const b=await readyResizerBox(page,opts),s=pt(b),d=(opts.sign>0?1:-1)*(growDir?1200:-1200),mv=coordDelta(d);
    await page.mouse.move(s.x,s.y);await page.mouse.down();
    await page.mouse.move(s.x+mv.dx,s.y+mv.dy,{steps:6});
    await page.mouse.up();
    extremes.push({...await snap(),min:Number(await page.locator(`#${opts.handleId}`).getAttribute('aria-valuemin')),max:Number(await page.locator(`#${opts.handleId}`).getAttribute('aria-valuemax'))});
  }
  const cb=await readyResizerBox(page,opts),cs=pt(cb),cv=coordDelta(opts.sign>0?-40:40);
  await page.evaluate(()=>addEventListener('pointerdown',e=>{window.__downPid=e.pointerId},{once:true,capture:true}));
  await page.mouse.move(cs.x,cs.y);await page.mouse.down();
  await page.mouse.move(cs.x+cv.dx,cs.y+cv.dy,{steps:4});
  const beforeCancelStored=await page.evaluate(k=>localStorage.getItem(k),opts.storageKey),cancelMid=await snap();
  await page.evaluate(()=>dispatchEvent(new PointerEvent('pointercancel',{pointerId:window.__downPid,bubbles:true})));
  const afterCancel=await snap();
  await page.mouse.up();
  return {aria,initial,started,mid,afterDrag,keyGrow,keyShrink,home,homeMin,endState,endMax,target,escapeStoredBefore,afterEscape,restored,extremes,beforeCancelStored,cancelMid,afterCancel};
}
function resizerScenarioValid(r,{kind}){
  const minMain=kind==='sidebar'?440:200,orientation=kind==='sidebar'?'vertical':'horizontal';
  return r&&!r.missing&&r.aria.role==='separator'&&r.aria.orientation===orientation&&r.aria.tabIndex===0&&r.aria.touchAction==='none'&&Math.abs(r.aria.valueNow-r.initial.size)<2
    &&r.started&&r.mid.resizing&&r.mid.deltaA<=2&&r.mid.deltaB<=2&&r.mid.deltaC<=2&&r.mid.storedDuring===null&&Math.abs(r.mid.size-(r.initial.size+120))<=2&&r.mid.mainMin>=minMain
    &&Math.abs(r.afterDrag.size-(r.initial.size+120))<=2&&Math.abs(r.afterDrag.stored-r.afterDrag.size)<2&&!r.afterDrag.resizing&&r.afterDrag.deltaA<=2&&r.afterDrag.deltaB<=2
    &&Math.abs(r.keyGrow.size-(r.afterDrag.size+16))<=2&&Math.abs(r.keyGrow.stored-r.keyGrow.size)<2&&Math.abs(r.keyShrink.size-r.afterDrag.size)<=2
    &&Math.abs(r.home.size-r.homeMin)<2&&Math.abs(r.endState.size-r.endMax)<2&&r.endState.mainSize>=minMain
    &&r.escapeStoredBefore===String(Math.round(r.target.size))&&Math.abs(r.afterEscape.size-r.target.size)<2&&Math.abs(r.afterEscape.stored-r.target.size)<2&&!r.afterEscape.resizing&&r.afterEscape.deltaA<=2&&r.afterEscape.deltaB<=2
    &&Math.abs(r.restored.size-r.target.size)<2&&Math.abs(r.restored.stored-r.target.size)<2
    &&Math.abs(r.extremes[0].size-r.extremes[0].min)<2&&r.extremes[0].mainSize>=minMain&&Math.abs(r.extremes[1].size-r.extremes[1].max)<2&&r.extremes[1].mainSize>=minMain
    &&r.cancelMid.resizing&&r.cancelMid.stored===r.beforeCancelStored&&Math.abs(r.afterCancel.size-r.cancelMid.size)<2&&Math.abs(r.afterCancel.stored-r.cancelMid.size)<2&&!r.afterCancel.resizing&&r.afterCancel.deltaA<=2;
}

const sideResizerOpts={handleId:'sidebarResize',panelId:'sidebar',storageKey:'codex-webui-sidebar-width',kind:'sidebar',axis:'x',sign:1,dragClass:'sidebar-resizing',growKey:'ArrowRight',shrinkKey:'ArrowLeft'};
const bottomResizerOpts={handleId:'bottomPanelResize',panelId:'bottomPanel',storageKey:'codex-webui-bottom-panel-height',kind:'bottom',axis:'y',sign:-1,dragClass:'bottom-panel-resizing',growKey:'ArrowUp',shrinkKey:'ArrowDown'};
let sidebarResizeResult,bottomResizeResult,sidebarExtra,bottomMobileExtra,mobileLeftExtra;
{
  const page=await browser.newPage({viewport:{width:1440,height:900},colorScheme:'dark'});
  await page.goto(testBase,{waitUntil:'networkidle'});
  await page.waitForFunction(()=>globalThis.__codexWebuiDebug);
  sidebarResizeResult=await runResizerScenario(page,sideResizerOpts);
  if(sidebarResizeResult&&!sidebarResizeResult.missing){
    const beforeToggle=await page.evaluate(()=>document.querySelector('#sidebar').getBoundingClientRect().width);
    await page.click('#toggleSidebar');
    const collapsed=await page.evaluate(()=>({cls:document.body.classList.contains('sidebar-collapsed'),track:getComputedStyle(document.querySelector('#sidebar')).getPropertyValue('--sidebar-w').trim(),handleHidden:document.querySelector('#sidebarResize').hidden||!document.querySelector('#sidebarResize').getClientRects().length}));
    await page.click('#toggleSidebar');
    await page.waitForFunction(()=>!document.body.classList.contains('sidebar-collapsed')&&!document.querySelector('#sidebarResize').hidden);
    await readyResizerBox(page,sideResizerOpts);
    const expanded=await page.evaluate(()=>document.querySelector('#sidebar').getBoundingClientRect().width);
    await page.focus('#sidebarResize');
    await page.keyboard.press('End');
    await page.setViewportSize({width:800,height:900});
    await readyResizerBox(page,sideResizerOpts);
    const resizedNarrow=await page.evaluate(()=>{const w=document.querySelector('#sidebar').getBoundingClientRect().width,h=document.querySelector('#sidebarResize');return {width:w,max:Number(h.getAttribute('aria-valuemax')),valueNow:Number(h.getAttribute('aria-valuenow')),handleHidden:h.hidden}});
    await page.setViewportSize({width:700,height:900});
    await page.waitForFunction(()=>document.querySelector('#sidebarResize').hidden);
    sidebarExtra={beforeToggle,collapsed,expanded,resizedNarrow,hiddenAt700:true};
  }
  await page.close();
}
{
  const page=await browser.newPage({viewport:{width:1440,height:900},colorScheme:'dark'});
  await page.goto(testBase,{waitUntil:'networkidle'});
  await page.waitForFunction(()=>globalThis.__codexWebuiDebug);
  await page.click('#toggleBottomPanel');
  await page.waitForFunction(()=>!document.querySelector('#bottomPanel').hidden&&document.querySelector('#bottomPanel').getBoundingClientRect().height>0);
  bottomResizeResult=await runResizerScenario(page,bottomResizerOpts);
  await page.close();
}
{
  const page=await browser.newPage({viewport:{width:360,height:700},isMobile:true,hasTouch:true,colorScheme:'dark'});
  await page.addInitScript(()=>localStorage.setItem('codex-webui-sidebar-width','460'));
  await page.goto(testBase,{waitUntil:'networkidle'});
  await page.waitForFunction(()=>globalThis.__codexWebuiDebug);
  const beforeDrawer=await page.evaluate(()=>({mobileClass:document.documentElement.classList.contains('mobile-device'),handleHidden:document.querySelector('#sidebarResize')?.hidden||!document.querySelector('#sidebarResize')?.getClientRects().length,sidebarVar:getComputedStyle(document.querySelector('#sidebar')).getPropertyValue('--sidebar-w').trim()}));
  await page.click('#toggleSidebar');
  await page.waitForFunction(()=>Math.abs(document.querySelector('#sidebar').getBoundingClientRect().x)<1&&document.querySelector('#sidebar').getBoundingClientRect().width>0);
  const drawer=await page.evaluate(()=>({width:document.querySelector('#sidebar').getBoundingClientRect().width,sidebarVar:getComputedStyle(document.querySelector('#sidebar')).getPropertyValue('--sidebar-w').trim(),handleVisible:document.querySelector('#sidebarResize')?.getClientRects().length>0}));
  mobileLeftExtra={beforeDrawer,drawer};
  await page.keyboard.press('Escape');
  await page.waitForFunction(()=>!document.body.classList.contains('mobile-sidebar-open')&&getComputedStyle(document.querySelector('#sidebar')).visibility==='hidden');
  await page.click('#toggleBottomPanel');
  await page.waitForFunction(()=>!document.querySelector('#bottomPanel').hidden&&document.querySelector('#bottomPanel').getBoundingClientRect().height>0);
  const b=await readyResizerBox(page,bottomResizerOpts).catch(()=>null);
  if(b){
    const h0=await page.evaluate(()=>document.querySelector('#bottomPanel').getBoundingClientRect().height);
    await page.mouse.move(b.x+b.width/2,b.y+b.height/2);await page.mouse.down();
    await page.mouse.move(b.x+b.width/2,b.y+b.height/2-60,{steps:4});
    const midMain=await page.evaluate(()=>document.querySelector('.conversation-shell').getBoundingClientRect().height);
    await page.mouse.up();
    bottomMobileExtra={h0,h1:await page.evaluate(()=>document.querySelector('#bottomPanel').getBoundingClientRect().height),stored:Number(await page.evaluate(()=>localStorage.getItem('codex-webui-bottom-panel-height'))),midMain,touchAction:await page.evaluate(()=>getComputedStyle(document.querySelector('#bottomPanelResize')).touchAction)};
  }
  await page.close();
}

const reviewEscapeCases=[];
for(const [opts,preset,openAction] of [
  [{handleId:'sidePanelResize',panelId:'sidePanel',storageKey:'codex-webui-side-panel-width',kind:'right',axis:'x',sign:-1,dragClass:'side-panel-resizing'},null,'#toggleSidePanel'],
  [{handleId:'sidePanelResize',panelId:'sidePanel',storageKey:'codex-webui-side-panel-width',kind:'right',axis:'x',sign:-1,dragClass:'side-panel-resizing'},'360','#toggleSidePanel'],
  [sideResizerOpts,null,null],
  [bottomResizerOpts,null,'#toggleBottomPanel'],
]){
  const page=await browser.newPage({viewport:{width:1440,height:900},colorScheme:'dark'});
  if(preset)await page.addInitScript(([k,v])=>localStorage.setItem(k,v),[opts.storageKey,preset]);
  await page.goto(testBase,{waitUntil:'networkidle'});
  await page.waitForFunction(()=>globalThis.__codexWebuiDebug);
  if(openAction){await page.click(openAction);await page.waitForFunction(()=>!document.body.classList.contains('side-panel-open')||!document.querySelector('#sidePanel').hidden)}
  if(opts.kind==='bottom')await page.waitForFunction(()=>!document.querySelector('#bottomPanel').hidden&&document.querySelector('#bottomPanel').getBoundingClientRect().height>0);
  await installResizerMeasure(page,opts);
  await readyResizerBox(page,opts);
  await page.focus('#prompt');
  const before=await page.evaluate(o=>({...window.__measureResizer(),ariaNow:Number(document.getElementById(o.handleId).getAttribute('aria-valuenow')),activeId:document.activeElement?.id,sideOpen:!document.querySelector('#sidePanel').hidden,bottomOpen:!document.querySelector('#bottomPanel').hidden,sidebarCollapsed:document.body.classList.contains('sidebar-collapsed')}),opts);
  const box=await readyResizerBox(page,opts),start=opts.axis==='x'?{x:box.x+box.width/2,y:box.y+120}:{x:box.x+box.width/2,y:box.y+box.height/2},delta=opts.sign>0?90:-90,dx=opts.axis==='x'?delta:0,dy=opts.axis==='y'?delta:0;
  await page.mouse.move(start.x,start.y);await page.mouse.down();
  const focusOnDown=await page.evaluate(()=>document.activeElement?.id);
  await page.mouse.move(start.x+dx,start.y+dy,{steps:5});
  const mid=await page.evaluate(o=>({...window.__measureResizer(),activeId:document.activeElement?.id}),opts);
  await page.keyboard.press('Escape');
  const afterEscape=await page.evaluate(o=>({...window.__measureResizer(),ariaNow:Number(document.getElementById(o.handleId).getAttribute('aria-valuenow')),activeId:document.activeElement?.id,sideOpen:!document.querySelector('#sidePanel').hidden,bottomOpen:!document.querySelector('#bottomPanel').hidden,sidebarCollapsed:document.body.classList.contains('sidebar-collapsed')}),opts);
  await page.mouse.up();
  await page.waitForTimeout(50);
  const afterUp=await page.evaluate(o=>({stored:localStorage.getItem(o.storageKey),size:window.__measureResizer().size,resizing:document.body.classList.contains(o.dragClass),sideOpen:!document.querySelector('#sidePanel').hidden,bottomOpen:!document.querySelector('#bottomPanel').hidden}),opts);
  reviewEscapeCases.push({kind:opts.kind,preset,before,focusOnDown,mid,afterEscape,afterUp});
  await page.close();
}

let lostCaptureCheck=null;
{
  const page=await browser.newPage({viewport:{width:1440,height:900},colorScheme:'dark'});
  await page.goto(testBase,{waitUntil:'networkidle'});
  await page.waitForFunction(()=>globalThis.__codexWebuiDebug);
  const opts=sideResizerOpts;
  await installResizerMeasure(page,opts);
  await page.focus('#prompt');
  const box=await readyResizerBox(page,opts);
  await page.evaluate(()=>addEventListener('pointerdown',e=>{window.__lcPid=e.pointerId},{once:true,capture:true}));
  await page.mouse.move(box.x+box.width/2,box.y+120);await page.mouse.down();
  await page.mouse.move(box.x+box.width/2+50,box.y+120,{steps:3});
  const beforeLoss=await page.evaluate(()=>window.__measureResizer());
  await page.evaluate(()=>{const h=document.querySelector('#sidebarResize'),has=h.hasPointerCapture?.(window.__lcPid);if(has)h.releasePointerCapture(window.__lcPid);else h.dispatchEvent(new PointerEvent('lostpointercapture',{pointerId:window.__lcPid,bubbles:true}))});
  await page.waitForFunction(()=>!document.body.classList.contains('sidebar-resizing'),null,{timeout:2000}).catch(()=>{});
  const afterLoss=await page.evaluate(()=>({resizing:document.body.classList.contains('sidebar-resizing'),size:document.querySelector('#sidebar').getBoundingClientRect().width,stored:localStorage.getItem('codex-webui-sidebar-width')}));
  await page.mouse.up();
  lostCaptureCheck={beforeLoss,afterLoss};
  await page.close();
}

let rightPrefCheck=null;
{
  const page=await browser.newPage({viewport:{width:1440,height:900},colorScheme:'dark'});
  await page.addInitScript(()=>localStorage.setItem('codex-webui-side-panel-width','700'));
  await page.goto(testBase,{waitUntil:'networkidle'});
  await page.click('#toggleSidePanel');
  const opts={handleId:'sidePanelResize',panelId:'sidePanel'};
  await readyResizerBox(page,opts);
  const read=()=>page.evaluate(()=>({width:document.querySelector('#sidePanel').getBoundingClientRect().width,now:Number(document.querySelector('#sidePanelResize').getAttribute('aria-valuenow')),max:Number(document.querySelector('#sidePanelResize').getAttribute('aria-valuemax')),stored:localStorage.getItem('codex-webui-side-panel-width')}));
  const initial=await read();
  await page.setViewportSize({width:1250,height:900});
  await page.waitForFunction(()=>Number(document.querySelector('#sidePanelResize').getAttribute('aria-valuemax'))<700);
  await readyResizerBox(page,opts);
  const at1250=await read();
  await page.setViewportSize({width:1440,height:900});
  await page.waitForFunction(()=>Number(document.querySelector('#sidePanelResize').getAttribute('aria-valuemax'))>700);
  await readyResizerBox(page,opts);
  const back1440=await read();
  rightPrefCheck={initial,at1250,back1440};
  await page.close();
}

let overlayLeftCheck=null;
{
  const page=await browser.newPage({viewport:{width:900,height:800},colorScheme:'dark'});
  await page.goto(testBase,{waitUntil:'networkidle'});
  await page.waitForFunction(()=>globalThis.__codexWebuiDebug);
  const opts={handleId:'sidebarResize',panelId:'sidebar'};
  await readyResizerBox(page,opts);
  const read=()=>page.evaluate(()=>({width:document.querySelector('#sidebar').getBoundingClientRect().width,now:Number(document.querySelector('#sidebarResize').getAttribute('aria-valuenow')),stored:localStorage.getItem('codex-webui-sidebar-width'),sideOpen:document.body.classList.contains('side-panel-open'),modal:document.querySelector('#sidePanel').getAttribute('aria-modal')}));
  const before=await read(),waitSidebarIdle=()=>page.waitForFunction(()=>![...document.querySelector('#sidebar').getAnimations(),...document.querySelector('.app-shell').getAnimations()].some(a=>a.playState==='running'));
  await page.click('#toggleSidePanel');
  await page.waitForFunction(()=>document.querySelector('#sidePanel').getAttribute('aria-modal')==='true');
  await waitSidebarIdle();
  const openOverlay=await read();
  await page.click('#closeSidePanel');
  await page.waitForFunction(()=>document.querySelector('#sidePanel').hidden);
  await waitSidebarIdle();
  const afterClose=await read();
  overlayLeftCheck={before,openOverlay,afterClose};
  await page.close();
}

let noMoveResizeCheck=null;
{
  const page=await browser.newPage({viewport:{width:1440,height:900},colorScheme:'dark'});
  await page.addInitScript(()=>localStorage.setItem('codex-webui-side-panel-width','700'));
  await page.goto(testBase,{waitUntil:'networkidle'});
  await page.click('#toggleSidePanel');
  const opts={handleId:'sidePanelResize',panelId:'sidePanel'};
  await readyResizerBox(page,opts);
  await page.setViewportSize({width:1250,height:900});
  await page.waitForFunction(()=>Number(document.querySelector('#sidePanelResize').getAttribute('aria-valuemax'))<700);
  await readyResizerBox(page,opts);
  const read=()=>page.evaluate(()=>({width:document.querySelector('#sidePanel').getBoundingClientRect().width,stored:localStorage.getItem('codex-webui-side-panel-width'),resizing:document.body.classList.contains('side-panel-resizing')}));
  const beforeClick=await read(),b=await readyResizerBox(page,opts);
  await page.mouse.move(b.x+b.width/2,b.y+120);await page.mouse.down();await page.mouse.up();
  const afterClick=await read();
  await page.setViewportSize({width:1440,height:900});
  await page.waitForFunction(()=>Number(document.querySelector('#sidePanelResize').getAttribute('aria-valuemax'))>700);
  await readyResizerBox(page,opts);
  const backWide=await read();
  noMoveResizeCheck={beforeClick,afterClick,backWide};
  await page.close();
}

let summaryLeftCheck=null,summaryOverlayLeftCheck=null;
{
  const page=await browser.newPage({viewport:{width:1210,height:900},colorScheme:'dark'});
  await page.addInitScript(()=>localStorage.setItem('codex-webui-sidebar-width','480'));
  await page.goto(testBase,{waitUntil:'networkidle'});
  await page.waitForFunction(()=>globalThis.__codexWebuiDebug);
  const opts={handleId:'sidebarResize',panelId:'sidebar'};
  await readyResizerBox(page,opts);
  const read=()=>page.evaluate(()=>({width:document.querySelector('#sidebar').getBoundingClientRect().width,max:Number(document.querySelector('#sidebarResize').getAttribute('aria-valuemax')),now:Number(document.querySelector('#sidebarResize').getAttribute('aria-valuenow')),mainWidth:document.querySelector('.conversation-shell').getBoundingClientRect().width,summaryWidth:document.querySelector('#summaryPanel').getBoundingClientRect().width,summaryRight:document.querySelector('#summaryPanel').getBoundingClientRect().right,viewport:innerWidth,stored:localStorage.getItem('codex-webui-sidebar-width')}));
  const before=await read();
  await page.click('#toggleSummaryPanel');
  await page.waitForFunction(()=>!document.querySelector('#summaryPanel').hidden&&document.querySelector('#summaryPanel').getBoundingClientRect().width>0);
  await page.waitForFunction(()=>Number(document.querySelector('#sidebarResize').getAttribute('aria-valuemax'))<480).catch(()=>{});
  await readyResizerBox(page,opts);
  const summaryOpen=await read();
  await page.click('#closeSummaryPanel');
  await page.waitForFunction(()=>document.querySelector('#summaryPanel').hidden);
  await page.waitForFunction(()=>Number(document.querySelector('#sidebarResize').getAttribute('aria-valuemax'))>=480).catch(()=>{});
  await readyResizerBox(page,opts);
  const summaryClosed=await read();
  summaryLeftCheck={before,summaryOpen,summaryClosed};
  await page.close();
}
{
  const page=await browser.newPage({viewport:{width:1190,height:800},colorScheme:'dark'});
  await page.goto(testBase,{waitUntil:'networkidle'});
  await page.click('#toggleSummaryPanel');
  await page.waitForFunction(()=>document.querySelector('#summaryPanel').getAttribute('aria-modal')==='true');
  await page.waitForFunction(()=>document.querySelector('#summaryPanel').getBoundingClientRect().width>300);
  await page.waitForTimeout(550);
  summaryOverlayLeftCheck=await page.evaluate(()=>({width:document.querySelector('#sidebar').getBoundingClientRect().width,modal:document.querySelector('#summaryPanel').getAttribute('aria-modal')}));
  await page.close();
}

let overlayHandleA11yCheck=null;
{
  const page=await browser.newPage({viewport:{width:1190,height:800},colorScheme:'dark'});
  await page.goto(testBase,{waitUntil:'networkidle'});
  await page.click('#toggleBottomPanel');
  await page.waitForFunction(()=>!document.querySelector('#bottomPanel').hidden);
  const read=()=>page.evaluate(()=>{
    const snap=id=>{const h=document.getElementById(id);h.focus?.();return {hidden:h.hidden,tabIndex:h.tabIndex,ariaDisabled:h.getAttribute('aria-disabled'),focused:document.activeElement===h}};
    return {sidebar:snap('sidebarResize'),bottom:snap('bottomPanelResize'),backgroundInert:document.querySelector('.conversation-shell').inert};
  });
  await page.evaluate(()=>document.querySelector('#closeBottomPanel').focus());
  const initial=await read();
  await page.click('#toggleSidePanel');
  await page.waitForFunction(()=>document.querySelector('#sidePanel').getAttribute('aria-modal')==='true');
  const sideOverlay=await read();
  await page.click('#closeSidePanel');
  await page.waitForFunction(()=>document.querySelector('#sidePanel').hidden);
  const afterSideClose=await read();
  await page.click('#toggleSummaryPanel');
  await page.waitForFunction(()=>document.querySelector('#summaryPanel').getAttribute('aria-modal')==='true');
  const summaryOverlay=await read();
  await page.click('#closeSummaryPanel');
  await page.waitForFunction(()=>document.querySelector('#summaryPanel').hidden);
  const afterSummaryClose=await read();
  overlayHandleA11yCheck={initial,sideOverlay,afterSideClose,summaryOverlay,afterSummaryClose};
  await page.close();
}

const collapsedExpandCases=[];
for(const scenario of [
  {viewport:1440,panel:'side',rightPref:700,sidebarPref:480},
  {viewport:1440,panel:'side',rightPref:800,sidebarPref:275},
  {viewport:1440,panel:'side',rightPref:800,sidebarPref:480},
  {viewport:1366,panel:'side',rightPref:800,sidebarPref:480},
  {viewport:1440,panel:'summary',rightPref:340,sidebarPref:480},
]){
  const page=await browser.newPage({viewport:{width:scenario.viewport,height:900},colorScheme:'dark'});
  const c={...scenario};
  try{
    await page.addInitScript(s=>{
      localStorage.setItem('codex-webui-sidebar-collapsed','false');
      localStorage.setItem('codex-webui-sidebar-width',String(s.sidebarPref));
      if(s.panel==='side')localStorage.setItem('codex-webui-side-panel-width',String(s.rightPref));
    },scenario);
    await page.goto(testBase,{waitUntil:'networkidle'});
    await page.waitForFunction(()=>globalThis.__codexWebuiDebug);
    if(scenario.panel==='side'){
      await page.click('#toggleSidePanel');
      await page.waitForFunction(()=>!document.querySelector('#sidePanel').hidden&&document.querySelector('#sidePanel').getBoundingClientRect().width>0);
    }else{
      await page.click('#toggleSummaryPanel');
      await page.waitForFunction(()=>!document.querySelector('#summaryPanel').hidden&&document.querySelector('#summaryPanel').getBoundingClientRect().width>0);
    }
    await page.waitForTimeout(600);
    const read=()=>page.evaluate(({panel,sidebarPref})=>{
      const rect=s=>{const r=document.querySelector(s).getBoundingClientRect();return {left:r.left,right:r.right,width:r.width}};
      const handle=id=>{const el=document.getElementById(id),r=el.getBoundingClientRect(),cx=r.left+r.width/2,cy=r.top+Math.min(120,r.height/2),hit=cx>=0&&cx<innerWidth&&cy>=0&&cy<innerHeight?document.elementFromPoint(cx,cy):null;return {hidden:el.hidden,tabIndex:el.tabIndex,min:Number(el.getAttribute('aria-valuemin')),max:Number(el.getAttribute('aria-valuemax')),now:Number(el.getAttribute('aria-valuenow')),left:r.left,right:r.right,width:r.width,hit:Boolean(hit&&el.contains(hit))}};
      const bodyCs=getComputedStyle(document.body),rootCs=getComputedStyle(document.documentElement),rightPanel=panel==='side'?'#sidePanel':'#summaryPanel';
      const sb=rect('#sidebar'),rp=rect(rightPanel),main=rect('.conversation-shell');
      const track=parseFloat(getComputedStyle(document.querySelector('.app-shell')).gridTemplateColumns.split(' ')[0]);
      return {viewport:innerWidth,scrollWidth:document.documentElement.scrollWidth,sidebarCollapsed:document.body.classList.contains('sidebar-collapsed'),sb,rp,main,track,sh:handle('sidebarResize'),rh:panel==='side'?handle('sidePanelResize'):null,sidebarVar:bodyCs.getPropertyValue('--sidebar-w').trim(),sidebarSizeVar:rootCs.getPropertyValue('--sidebar-w-size').trim(),rightVar:rootCs.getPropertyValue('--side-panel-w').trim(),storedSidebar:localStorage.getItem('codex-webui-sidebar-width'),storedRight:localStorage.getItem('codex-webui-side-panel-width'),expectedRestored:sidebarPref};
    },{panel:scenario.panel,sidebarPref:scenario.sidebarPref});
    await page.click('#toggleSidebar');
    await page.waitForTimeout(650);
    c.collapsed=await read();
    await page.evaluate(()=>{window.__expandSamples=[];window.__sampleExpand=()=>{const q=s=>document.querySelector(s).getBoundingClientRect(),sb=q('#sidebar'),m=q('.conversation-shell'),rp=q(document.body.classList.contains('side-panel-open')?'#sidePanel':'#summaryPanel'),h=document.querySelector('#sidebarResize').getBoundingClientRect(),rh=document.querySelector('#sidePanelResize')?.getBoundingClientRect();window.__expandSamples.push({sbRight:sb.right,mainWidth:m.width,rpRight:rp.right,shRight:h.right,shLeft:h.left,rhRight:rh?.right??0,rhLeft:rh?.left??0,viewport:innerWidth})};window.__sampleExpand();window.__expandTimer=setInterval(window.__sampleExpand,20)});
    await page.click('#toggleSidebar');
    await page.waitForTimeout(700);
    c.samples=await page.evaluate(()=>{clearInterval(window.__expandTimer);return window.__expandSamples});
    await readyResizerBox(page,{handleId:'sidebarResize',panelId:'sidebar'});
    c.expanded=await read();
    await page.evaluate(()=>{window.__shDowns=0;document.querySelector('#sidebarResize').addEventListener('pointerdown',()=>window.__shDowns++)});
    const shb=await page.locator('#sidebarResize').boundingBox();
    c.handleClickBefore=await page.evaluate(()=>({collapsed:document.body.classList.contains('sidebar-collapsed'),width:document.querySelector('#sidebar').getBoundingClientRect().width}));
    if(shb){await page.mouse.click(shb.x+shb.width/2,shb.y+120)}
    c.handleClickAfter=await page.evaluate(()=>({downs:window.__shDowns,collapsed:document.body.classList.contains('sidebar-collapsed'),width:document.querySelector('#sidebar').getBoundingClientRect().width}));
    await page.click(scenario.panel==='side'?'#closeSidePanel':'#closeSummaryPanel');
    await page.waitForFunction(()=>!document.body.classList.contains('side-panel-open')&&!document.body.classList.contains('summary-panel-open'));
    await page.waitForTimeout(650);
    c.afterRightClose=await read();
  }catch(error){c.error=String(error?.message||error)}
  collapsedExpandCases.push(c);
  await page.close();
}

await browser.close();
console.log(JSON.stringify({results,resize,sidebarResizeResult,bottomResizeResult,sidebarExtra,bottomMobileExtra,mobileLeftExtra,reviewEscapeCases,lostCaptureCheck,rightPrefCheck,overlayLeftCheck,noMoveResizeCheck,summaryLeftCheck,summaryOverlayLeftCheck,overlayHandleA11yCheck,collapsedExpandCases},null,2));
const overlayWidths=results.filter(result=>result.overlayWidth).map(result=>result.overlayWidth);
const resizeValid=resize?.initial.exists&&resize.initial.role==='separator'&&resize.initial.orientation==='vertical'&&resize.initial.tabIndex===0
  &&resize.midDrag.resizing&&resize.midDrag.maxOverflow<=1&&resize.midDrag.maxTrackDelta<=2&&resize.midDrag.storedDuringDrag===null
  &&resize.dragged.width>resize.initial.width+120&&Math.abs(resize.dragged.stored-resize.dragged.width)<2&&resize.dragged.mainWidth>=440
  &&!resize.dragged.resizing&&resize.dragged.panelRight<=resize.dragged.viewport+1&&Math.abs(resize.dragged.trackWidth-resize.dragged.width)<=2
  &&resize.beforeEscapeStored===String(Math.round(resize.keyShrink.width))&&Math.abs(resize.afterEscape.width-resize.keyShrink.width)<2&&Math.abs(resize.afterEscape.stored-resize.keyShrink.width)<2&&!resize.afterEscape.resizing&&resize.afterEscape.panelRight<=resize.afterEscape.viewport+1
  &&resize.keyGrow.width>resize.dragged.width&&resize.keyGrow.valueNow===Math.round(resize.keyGrow.width)&&resize.keyShrink.width<resize.keyGrow.width&&Math.abs(resize.keyShrink.stored-resize.keyShrink.width)<2
  &&Math.abs(resize.afterReload.width-resize.afterReload.stored)<2&&Math.abs(resize.afterReload.width-resize.keyShrink.width)<2
  &&resize.afterExtremes.min>=260&&resize.afterExtremes.max<=800&&resize.afterExtremes.min<resize.afterExtremes.max
  &&Math.abs(resize.afterExtremes.widths[0].width-resize.afterExtremes.min)<2
  &&Math.abs(resize.afterExtremes.widths[1].width-resize.afterExtremes.max)<2
  &&resize.afterExtremes.widths.every(entry=>entry.mainWidth>=440)
  &&overlayWidths.length===2&&overlayWidths[0].panelWidth<600&&overlayWidths[0].stored==='640'&&!overlayWidths[0].handleVisible
  &&overlayWidths[1].panelWidth===360&&overlayWidths[1].stored==='640'&&!overlayWidths[1].handleVisible;
const sideValid=resizerScenarioValid(sidebarResizeResult,{kind:'sidebar'})&&sidebarExtra
  &&sidebarExtra.collapsed.cls&&sidebarExtra.collapsed.handleHidden&&sidebarExtra.collapsed.track==='0px'
  &&Math.abs(sidebarExtra.expanded-sidebarExtra.beforeToggle)<2
  &&Math.abs(sidebarExtra.resizedNarrow.width-sidebarExtra.resizedNarrow.max)<2&&sidebarExtra.resizedNarrow.width<480&&!sidebarExtra.resizedNarrow.handleHidden
  &&sidebarExtra.hiddenAt700;
const bottomValid=resizerScenarioValid(bottomResizeResult,{kind:'bottom'});
const mobileValid=mobileLeftExtra?.beforeDrawer.mobileClass&&mobileLeftExtra.beforeDrawer.handleHidden&&mobileLeftExtra.beforeDrawer.sidebarVar==='0px'
  &&mobileLeftExtra.drawer.width<300&&mobileLeftExtra.drawer.sidebarVar==='0px'&&!mobileLeftExtra.drawer.handleVisible
  &&bottomMobileExtra&&bottomMobileExtra.touchAction==='none'&&bottomMobileExtra.h1>bottomMobileExtra.h0+40&&Math.abs(bottomMobileExtra.stored-bottomMobileExtra.h1)<2&&bottomMobileExtra.midMain>=220;
const reviewEscapeValid=reviewEscapeCases.length===4&&reviewEscapeCases.every(c=>{
  const expectedStored=c.preset??null,panelOpen=c.kind==='right'?c.afterEscape.sideOpen&&c.afterUp.sideOpen:c.kind==='bottom'?c.afterEscape.bottomOpen&&c.afterUp.bottomOpen:!c.afterEscape.sidebarCollapsed;
  return c.before.stored===expectedStored&&c.before.activeId==='prompt'&&c.focusOnDown==='prompt'&&c.mid.size>c.before.size+60&&c.mid.stored===expectedStored
    &&Math.abs(c.afterEscape.size-c.before.size)<=2&&Math.abs(c.afterEscape.ariaNow-c.afterEscape.size)<2&&!c.afterEscape.resizing&&panelOpen
    &&c.afterEscape.stored===expectedStored&&c.afterUp.stored===expectedStored&&Math.abs(c.afterUp.size-c.before.size)<=2&&!c.afterUp.resizing&&c.afterUp.stored!==String(Math.round(c.mid.size));
});
const lostCaptureValid=lostCaptureCheck&&lostCaptureCheck.beforeLoss.resizing&&lostCaptureCheck.beforeLoss.size>310&&!lostCaptureCheck.afterLoss.resizing&&Math.abs(lostCaptureCheck.afterLoss.size-lostCaptureCheck.beforeLoss.size)<2&&Math.abs(lostCaptureCheck.afterLoss.stored-lostCaptureCheck.afterLoss.size)<2;
const rightPrefValid=rightPrefCheck&&Math.abs(rightPrefCheck.initial.width-700)<2&&rightPrefCheck.at1250.width<650&&Math.abs(rightPrefCheck.at1250.now-rightPrefCheck.at1250.width)<2&&rightPrefCheck.at1250.stored==='700'
  &&Math.abs(rightPrefCheck.back1440.width-700)<2&&rightPrefCheck.back1440.stored==='700';
const overlayLeftValid=overlayLeftCheck&&Math.abs(overlayLeftCheck.before.width-275)<2&&Math.abs(overlayLeftCheck.openOverlay.width-275)<2&&Math.abs(overlayLeftCheck.afterClose.width-275)<2&&overlayLeftCheck.openOverlay.modal==='true'&&overlayLeftCheck.openOverlay.stored===null;
const noMoveValid=noMoveResizeCheck&&noMoveResizeCheck.beforeClick.stored==='700'&&noMoveResizeCheck.afterClick.stored==='700'&&Math.abs(noMoveResizeCheck.afterClick.width-noMoveResizeCheck.beforeClick.width)<2&&!noMoveResizeCheck.afterClick.resizing&&Math.abs(noMoveResizeCheck.backWide.width-700)<2&&noMoveResizeCheck.backWide.stored==='700';
const summaryLeftValid=summaryLeftCheck&&Math.abs(summaryLeftCheck.before.width-480)<2
  &&Math.abs(summaryLeftCheck.summaryOpen.width-summaryLeftCheck.summaryOpen.max)<2&&summaryLeftCheck.summaryOpen.max<450&&summaryLeftCheck.summaryOpen.mainWidth>=438&&summaryLeftCheck.summaryOpen.summaryRight<=summaryLeftCheck.summaryOpen.viewport+1&&summaryLeftCheck.summaryOpen.stored==='480'
  &&Math.abs(summaryLeftCheck.summaryClosed.width-480)<2&&summaryLeftCheck.summaryClosed.max>=480&&summaryLeftCheck.summaryClosed.mainWidth>=440
  &&summaryOverlayLeftCheck&&summaryOverlayLeftCheck.modal==='true'&&Math.abs(summaryOverlayLeftCheck.width-275)<2;
const blockedHandle=h=>h.hidden&&h.tabIndex===-1&&h.ariaDisabled==='true'&&!h.focused,restoredHandle=h=>!h.hidden&&h.tabIndex===0&&h.ariaDisabled!=='true';
const overlayHandleA11yValid=overlayHandleA11yCheck&&restoredHandle(overlayHandleA11yCheck.initial.sidebar)&&restoredHandle(overlayHandleA11yCheck.initial.bottom)
  &&overlayHandleA11yCheck.sideOverlay.backgroundInert&&blockedHandle(overlayHandleA11yCheck.sideOverlay.sidebar)&&blockedHandle(overlayHandleA11yCheck.sideOverlay.bottom)
  &&!overlayHandleA11yCheck.afterSideClose.backgroundInert&&restoredHandle(overlayHandleA11yCheck.afterSideClose.sidebar)&&restoredHandle(overlayHandleA11yCheck.afterSideClose.bottom)
  &&overlayHandleA11yCheck.summaryOverlay.backgroundInert&&blockedHandle(overlayHandleA11yCheck.summaryOverlay.sidebar)&&blockedHandle(overlayHandleA11yCheck.summaryOverlay.bottom)
  &&!overlayHandleA11yCheck.afterSummaryClose.backgroundInert&&restoredHandle(overlayHandleA11yCheck.afterSummaryClose.sidebar)&&restoredHandle(overlayHandleA11yCheck.afterSummaryClose.bottom);
const px=v=>parseFloat(v),near=(a,b,t=2)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<=t;
const handleOk=(h,viewport)=>h&&!h.hidden&&h.tabIndex===0&&h.left>=-1&&h.right<=viewport+1&&h.hit&&h.min<=h.now&&h.now<=h.max;
const expandedFit=c=>{
  if(!c||!c.expanded)return false;
  const s=c.expanded,v=s.viewport;
  return s.sb.left>=-1&&s.sb.right<=v+1&&s.rp.left>=-1&&s.rp.right<=v+1&&s.main.width>=440&&s.scrollWidth<=v
    &&handleOk(s.sh,v)&&(c.panel==='summary'||handleOk(s.rh,v))
    &&near(s.sh.now,s.sb.width)&&near(px(s.sidebarSizeVar),s.sb.width)&&near(px(s.sidebarVar),s.sb.width)
    &&(c.panel==='summary'||near(s.rh.now,s.rp.width)&&near(px(s.rightVar),s.rp.width))
    &&near(s.sh.max,Math.max(200,Math.min(480,Math.floor(v-s.rp.width-440))))
    &&(c.panel==='summary'||near(s.rh.max,Math.max(280,Math.min(800,Math.floor(v-s.sb.width-440)))))
    &&s.storedSidebar===String(c.sidebarPref)&&(c.panel==='summary'||s.storedRight===String(c.rightPref));
};
const collapsedExpandValid=collapsedExpandCases.length===5&&collapsedExpandCases.every(c=>{
  if(c.error||!c.collapsed||!c.expanded||!c.afterRightClose||c.samples.length<10)return false;
  const col=c.collapsed,v=col.viewport,trackTol=2;
  const collapsedFit=col.sb.width<=trackTol&&col.sh.hidden&&col.main.width>=440-2&&col.rp.right<=v+1
    &&(c.panel==='summary'||(near(col.rp.width,c.rightPref)&&near(col.rh.now,col.rp.width)&&near(col.rh.max,Math.max(280,Math.min(800,Math.floor(v-440))))) );
  const transientOk=c.samples.every(s=>s.sbRight<=v+2&&s.rpRight<=v+2&&s.mainWidth>=440-2&&s.shLeft>=-2&&s.shRight<=v+2&&s.rhRight<=v+2);
  const clickOk=c.handleClickAfter?.downs>=1&&!c.handleClickAfter.collapsed&&near(c.handleClickAfter.width,c.handleClickBefore.width);
  const restored=c.afterRightClose.sb.width>=c.sidebarPref-2&&c.afterRightClose.main.width>=440&&c.afterRightClose.sb.right<=v+1;
  return collapsedFit&&transientOk&&expandedFit(c)&&clickOk&&restored;
});
if(!collapsedExpandValid)console.error('collapsedExpandValid failed',collapsedExpandCases.map(c=>({panel:c.panel,rightPref:c.rightPref,sidebarPref:c.sidebarPref,viewport:c.viewport,error:c.error,collapsed:c.collapsed,expanded:c.expanded,samplesMin:c.samples?.length?{main:Math.min(...c.samples.map(s=>s.mainWidth)),rpRight:Math.max(...c.samples.map(s=>s.rpRight))}:null,handleClickAfter:c.handleClickAfter,afterCloseWidth:c.afterRightClose?.sb.width})));
if(!resizeValid||!sideValid||!bottomValid||!mobileValid||!reviewEscapeValid||!lostCaptureValid||!rightPrefValid||!overlayLeftValid||!noMoveValid||!summaryLeftValid||!overlayHandleA11yValid||!collapsedExpandValid)process.exit(1);
const sync=results.find(result=>result.breakpointSync)?.breakpointSync;
const invalidPanel = results.some(result => {
  if (result.scrollWidth > result.width) return true;
  if ('ariaModal' in result && (result.ariaModal !== 'true' || !result.conversationInert || result.activeId !== 'closeSidePanel')) return true;
  if ('title' in result && (result.title !== 'New tab' || result.utilityVisible || result.launcher.title !== 'New tab' || !result.launcher.visible || !result.launcher.buttonsInside || result.terminal.title !== 'Terminal' || result.terminal.utilityVisible || !result.terminal.visible || result.terminal.connected !== 'true' || !result.terminal.xterm)) return true;
  return false;
});
if(invalidPanel||!sync?.overlay.conversationInert||sync.overlay.modal!=='true'||sync.docked.conversationInert||sync.docked.modal!=='false'||!sync.overlayAgain.conversationInert||sync.overlayAgain.modal!=='true'||sync.overlayAgain.activeId!=='closeSidePanel')process.exit(1);
