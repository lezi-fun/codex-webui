import { chromium } from 'playwright';
import { launchOptions } from './browser-runtime.mjs';

const browser=await chromium.launch(launchOptions());
const page=await browser.newPage({viewport:{width:1280,height:800},colorScheme:'dark'});
const baseUrl=process.env.CODEX_WEBUI_TEST_URL||'http://127.0.0.1:8899';
const pageErrors=[];
page.on('pageerror',error=>pageErrors.push(error.message));
await page.goto(baseUrl,{waitUntil:'networkidle'});

const initial=await page.evaluate(()=>{
  const topbar=document.querySelector('.topbar');
  const sidebar=document.querySelector('.sidebar');
  const main=document.querySelector('.conversation-shell');
  const sidePanel=document.querySelector('#sidePanel');
  const root=getComputedStyle(document.documentElement);
  const product=topbar.querySelector('.window-brand #productModeButton');
  const search=topbar.querySelector('.window-brand #sidebarSearchButton');
  const controls=[product,search].map(node=>node?.getBoundingClientRect());
  const headingRect=topbar.querySelector('.thread-heading').getBoundingClientRect();
  return {
    topbarHeight:topbar?.getBoundingClientRect().height,
    hasBottomPanelButton:Boolean(document.querySelector('#toggleBottomPanel')),
    hasSummaryPanelButton:Boolean(document.querySelector('#toggleSummaryPanel')),
    hasSidePanelButton:Boolean(document.querySelector('#toggleSidePanel')),
    summaryPanelPressed:document.querySelector('#toggleSummaryPanel')?.getAttribute('aria-pressed'),
    summaryPanelWidth:document.querySelector('#summaryPanel')?.getBoundingClientRect().width??null,
    summaryPanelHidden:document.querySelector('#summaryPanel')?.hidden??null,
    sidePanelPressed:document.querySelector('#toggleSidePanel')?.getAttribute('aria-pressed'),
    sidePanelWidth:sidePanel?.getBoundingClientRect().width??null,
    sidePanelHidden:sidePanel?.hidden??null,
    brandImageRemoved:!topbar.querySelector('.window-brand img'),
    controlsAligned:controls.every(rect=>rect?.width>0&&rect.right<=headingRect.left
      &&Math.abs((rect.top+rect.bottom)-(headingRect.top+headingRect.bottom))<2),
    appIconReferences:[...document.querySelectorAll('.empty-state img,.assistant-mark img')].map(node=>node.getAttribute('src')).filter(Boolean),
    emptyHasKnot:Boolean(document.querySelector('#emptyState [data-codex-interface-mark]')),
    colors:{
      app:root.getPropertyValue('--app-main').trim(),
      sidebar:root.getPropertyValue('--app-sidebar').trim(),
      panel:root.getPropertyValue('--app-panel').trim(),
      border:root.getPropertyValue('--app-border').trim(),
      text:root.getPropertyValue('--app-text').trim(),
      topbar:getComputedStyle(topbar).backgroundColor,
      sidebarComputed:getComputedStyle(sidebar).backgroundColor,
      mainComputed:getComputedStyle(main).backgroundColor,
    },
    hasHardcodedTerminalPlaceholder:Boolean(document.querySelector('.terminal-placeholder')),
  };
});

await page.click('#toggleSummaryPanel');
await page.waitForFunction(()=>document.querySelector('#summaryPanel')&&!document.querySelector('#summaryPanel').hidden&&document.querySelector('#summaryPanel').getBoundingClientRect().width>0);
const summary=await page.evaluate(()=>({
  width:document.querySelector('#summaryPanel').getBoundingClientRect().width,
  pressed:document.querySelector('#toggleSummaryPanel').getAttribute('aria-pressed'),
  sections:[...document.querySelectorAll('#summaryPanel .summary-section-title')].map(node=>node.textContent.trim()),
  unavailable:[...document.querySelectorAll('#summaryPanel .summary-empty')].map(node=>node.textContent.trim()),
  geometry:(()=>{const panel=document.querySelector('#summaryPanel').getBoundingClientRect(),toolbar=document.querySelector('.summary-panel-toolbar').getBoundingClientRect(),scroll=document.querySelector('.summary-panel-scroll').getBoundingClientRect();return {panelHeight:panel.height,total:toolbar.height+scroll.height,scrollBottom:scroll.bottom,panelBottom:panel.bottom}})(),
}));
await page.click('#toggleSummaryPanel');
await page.waitForFunction(()=>document.querySelector('#summaryPanel').hidden||document.querySelector('#summaryPanel').getBoundingClientRect().width===0);

await page.click('#toggleSidePanel');
await page.waitForFunction(()=>document.querySelector('#sidePanel')&&!document.querySelector('#sidePanel').hidden&&document.querySelector('#sidePanel').getBoundingClientRect().width>0);
const opened=await page.evaluate(()=>({
  width:document.querySelector('#sidePanel').getBoundingClientRect().width,
  pressed:document.querySelector('#toggleSidePanel').getAttribute('aria-pressed'),
  title:document.querySelector('#sidePanelTitle')?.textContent?.trim(),
  activeTab:document.querySelector('.side-panel-tab.active')?.textContent?.trim(),
  launcherActions:[...document.querySelectorAll('.side-panel-launcher-action')].map(node=>node.textContent.trim()),
  reviewVisible:!document.querySelector('#reviewPanelContent')?.hidden,
  visibleTabs:[...document.querySelectorAll('.side-panel-tab')].filter(node=>node.getClientRects().length).map(node=>node.textContent.trim()),
}));

await page.click('[data-side-panel-action="review"]');
const review=await page.evaluate(()=>({
  activeTab:document.querySelector('.side-panel-tab.active')?.textContent?.trim(),
  reviewVisible:!document.querySelector('#reviewPanelContent')?.hidden,
  launcherHidden:document.querySelector('#sidePanelLauncher')?.hidden,
  visibleTabs:[...document.querySelectorAll('.side-panel-tab')].filter(node=>node.getClientRects().length).map(node=>node.textContent.trim()),
}));

await page.click('#openSidePanelTab');
await page.click('[data-side-panel-action="terminal"]');
await page.waitForFunction(()=>document.querySelector('#sideTerminalHost')?.dataset.connected==='true');
for(const kind of ['files','browser','side-task']){
  await page.click('#openSidePanelTab');
  await page.click(`[data-side-panel-action="${kind}"]`);
}
await page.click('#openSidePanelTab');
await page.click('[data-side-panel-action="terminal"]');
const multiTabs=await page.evaluate(()=>{
  const tabs=[...document.querySelectorAll('.side-panel-tab[data-side-panel-tab]')].filter(node=>node.dataset.sidePanelTab!=='launcher'&&node.getClientRects().length);
  const selected=[...document.querySelectorAll('.side-panel-tab[aria-selected="true"]')];
  return {
    kinds:tabs.map(node=>node.dataset.sidePanelTab),
    closeKinds:tabs.map(node=>node.closest('.side-panel-tab-item')?.querySelector('[data-side-panel-close]')?.dataset.sidePanelClose),
    closeLabels:tabs.map(node=>node.closest('.side-panel-tab-item')?.querySelector('[data-side-panel-close]')?.getAttribute('aria-label')||''),
    activeKind:document.querySelector('.side-panel-tab.active')?.dataset.sidePanelTab,
    selectedIds:selected.map(node=>node.id),
    tabStops:tabs.map(node=>({kind:node.dataset.sidePanelTab,selected:node.getAttribute('aria-selected'),tabIndex:node.tabIndex,controls:node.getAttribute('aria-controls')})),
    panelLinks:tabs.map(node=>{const panel=document.getElementById(node.getAttribute('aria-controls')||'');return Boolean(panel?.getAttribute('role')==='tabpanel'&&panel.getAttribute('aria-labelledby')===node.id)}),
    visiblePanelCount:[...document.querySelectorAll('#sidePanel [role="tabpanel"]')].filter(panel=>!panel.hidden).length,
    launcherSelected:document.querySelector('#newTab').getAttribute('aria-selected'),
    sideTaskVisible:!document.querySelector('#sideTaskPanel').hidden,
  };
});

await page.focus('.side-panel-tab[data-side-panel-tab="terminal"]');
await page.keyboard.press('ArrowRight');
const afterArrowRight=await page.evaluate(()=>({
  activeKind:document.querySelector('.side-panel-tab.active')?.dataset.sidePanelTab,
  focusKind:document.activeElement?.dataset?.sidePanelTab,
  filesVisible:!document.querySelector('#filesPanel').hidden,
}));

if(await page.locator('[data-side-panel-close="files"]').count())await page.click('[data-side-panel-close="files"]');
const closeMiddle=await page.evaluate(()=>({
  kinds:[...document.querySelectorAll('.side-panel-tab[data-side-panel-tab]')].map(node=>node.dataset.sidePanelTab).filter(kind=>kind!=='launcher'),
  activeKind:document.querySelector('.side-panel-tab.active')?.dataset.sidePanelTab,
  focusKind:document.activeElement?.dataset?.sidePanelTab,
  browserVisible:!document.querySelector('#browserPanel').hidden,
}));

if(await page.locator('[data-side-panel-close="side-task"]').count())await page.click('[data-side-panel-close="side-task"]');
const closeInactive=await page.evaluate(()=>({
  hasSideTask:Boolean(document.querySelector('.side-panel-tab[data-side-panel-tab="side-task"]')),
  activeKind:document.querySelector('.side-panel-tab.active')?.dataset.sidePanelTab,
  focusInTablist:Boolean(document.activeElement?.closest?.('.side-panel-tabs')),
}));

if(await page.locator('[data-side-panel-close="browser"]').count())await page.click('[data-side-panel-close="browser"]');
const closeLast=await page.evaluate(()=>({
  activeKind:document.querySelector('.side-panel-tab.active')?.dataset.sidePanelTab,
  terminalVisible:!document.querySelector('#sideTerminalPanel').hidden,
}));

if(await page.locator('[data-side-panel-close="terminal"]').count())await page.click('[data-side-panel-close="terminal"]');
const closeTerminalTab=await page.evaluate(()=>({
  hasTerminalTab:Boolean(document.querySelector('.side-panel-tab[data-side-panel-tab="terminal"]')),
  activeKind:document.querySelector('.side-panel-tab.active')?.dataset.sidePanelTab,
  reviewVisible:!document.querySelector('#reviewPanelContent').hidden,
  panelOpen:!document.querySelector('#sidePanel').hidden,
}));

if(await page.locator('[data-side-panel-close="review"]').count()){
  await page.focus('[data-side-panel-close="review"]');
  await page.keyboard.press('Enter');
}
const closeLastFeature=await page.evaluate(()=>({
  featureTabs:[...document.querySelectorAll('.side-panel-tab[data-side-panel-tab]')].map(node=>node.dataset.sidePanelTab).filter(kind=>kind!=='launcher'),
  launcherVisible:!document.querySelector('#sidePanelLauncher').hidden,
  launcherSelected:document.querySelector('#newTab').getAttribute('aria-selected'),
  activeId:document.activeElement?.id,
  panelOpen:!document.querySelector('#sidePanel').hidden,
}));

await page.click('#toggleSidePanel');
await page.waitForFunction(()=>document.querySelector('#sidePanel').hidden||document.querySelector('#sidePanel').getBoundingClientRect().width===0);

await page.click('#toggleBottomPanel');
await page.waitForFunction(()=>!document.querySelector('#bottomPanel').hidden&&document.querySelector('#bottomPanel').getBoundingClientRect().height>0);
const bottomLauncher=await page.evaluate(()=>({
  pressed:document.querySelector('#toggleBottomPanel').getAttribute('aria-pressed'),
  title:document.querySelector('#bottomPanelTab')?.textContent?.trim(),
  launcherHidden:document.querySelector('#bottomPanelLauncher')?.hidden,
  utilityVisible:!document.querySelector('#bottomPanelUtility')?.hidden,
}));
await page.click('[data-bottom-panel-action="terminal"]');
await page.waitForFunction(()=>document.querySelector('#terminalHost')?.dataset.connected==='true');
const bottom=await page.evaluate(()=>({
  pressed:document.querySelector('#toggleBottomPanel').getAttribute('aria-pressed'),
  title:document.querySelector('#bottomPanelTab')?.textContent?.trim(),
  launcherHidden:document.querySelector('#bottomPanelLauncher')?.hidden,
  utilityVisible:!document.querySelector('#bottomPanelUtility')?.hidden,
  terminalVisible:!document.querySelector('#terminalHost')?.hidden,
  terminalConnected:document.querySelector('#terminalHost')?.dataset.connected,
  xterm:Boolean(document.querySelector('#terminalHost .xterm')),
}));
await page.click('#closeBottomPanel');
await page.waitForFunction(()=>document.querySelector('#bottomPanel').hidden);
await page.click('#toggleBottomPanel');
await page.click('#bottomPanelTab');
await page.click('[data-bottom-panel-action="browser"]');
await page.click('#closeBottomPanel');
await page.click('#toggleBottomPanel');
const bottomRestored=await page.evaluate(()=>({
  title:document.querySelector('#bottomPanelTab')?.textContent?.trim(),
  launcherHidden:document.querySelector('#bottomPanelLauncher')?.hidden,
  utilityVisible:!document.querySelector('#bottomPanelUtility')?.hidden,
}));
await page.click('#closeBottomPanel');

console.log(JSON.stringify({initial,summary,opened,review,multiTabs,afterArrowRight,closeMiddle,closeInactive,closeLast,closeTerminalTab,closeLastFeature,bottomLauncher,bottom,bottomRestored,pageErrors},null,2));
const usagePage=await browser.newPage({locale:'en-US'});
await usagePage.addInitScript(()=>localStorage.setItem('codex-webui-locale','en'));
await usagePage.route('**/api/account',route=>route.fulfill({json:{type:'chatgpt',displayName:'Test account',initials:'T'}}));
await usagePage.routeWebSocket('**/ws',socket=>{
  socket.onMessage(raw=>{
    const {id,method}=JSON.parse(raw);
    const result=method==='account/rateLimits/read'?{rateLimits:{
      primary:{windowDurationMins:300,usedPercent:71},
      secondary:{windowDurationMins:10080,usedPercent:17},
    }}:{data:[]};
    socket.send(JSON.stringify({type:'rpc/result',id,result}));
  });
  socket.send(JSON.stringify({type:'bridge/status',status:'connected'}));
});
await usagePage.goto(baseUrl);
await usagePage.locator('#sidebarUsage').waitFor({state:'visible'});
const usage=await usagePage.locator('#sidebarUsage .sidebar-usage-value').allTextContents();
await browser.close();
if(JSON.stringify(usage)!==JSON.stringify(['29%','83%']))throw new Error(`Expected remaining account usage, got ${JSON.stringify(usage)}`);

const expectedActions=['Review','Terminal','Browser','Files','Side task'];
const valid=pageErrors.length===0
  &&initial.topbarHeight===46
  &&initial.hasBottomPanelButton
  &&initial.hasSummaryPanelButton
  &&initial.hasSidePanelButton
  &&initial.summaryPanelPressed==='false'
  &&initial.summaryPanelWidth===0
  &&initial.summaryPanelHidden===true
  &&initial.sidePanelPressed==='false'
  &&initial.sidePanelWidth===0
  &&initial.sidePanelHidden===true
  &&initial.brandImageRemoved
  &&initial.appIconReferences.length===0
  &&initial.controlsAligned
  &&initial.emptyHasKnot
  &&initial.colors.app
  &&initial.colors.sidebar
  &&initial.colors.panel
  &&initial.colors.border
  &&initial.colors.text
  &&initial.hasHardcodedTerminalPlaceholder===false
  &&summary.width>=280
  &&summary.pressed==='true'
  &&JSON.stringify(summary.sections)===JSON.stringify(['Environment','Scheduled','Computer Use','Plan','Side tasks','Sources'])
  &&summary.unavailable.every(text=>/native|app-server/i.test(text))
  &&Math.abs(summary.geometry.total-summary.geometry.panelHeight)<1
  &&summary.geometry.scrollBottom<=summary.geometry.panelBottom+.5
  &&opened.width>=320
  &&opened.pressed==='true'
  &&opened.title==='New tab'
  &&opened.activeTab==='New tab'
  &&JSON.stringify(opened.visibleTabs)===JSON.stringify(['New tab'])
  &&expectedActions.every(label=>opened.launcherActions.includes(label))
  &&opened.reviewVisible===false
  &&review.activeTab?.startsWith('Review')
  &&review.visibleTabs.length===2
  &&review.visibleTabs[0]==='New tab'
  &&review.visibleTabs[1]?.startsWith('Review')
  &&review.reviewVisible===true
  &&review.launcherHidden===true
  &&JSON.stringify(multiTabs.kinds)===JSON.stringify(['review','terminal','files','browser','side-task'])
  &&JSON.stringify(multiTabs.closeKinds)===JSON.stringify(multiTabs.kinds)
  &&multiTabs.closeLabels.every(label=>label.startsWith('Close ')&&label.length>6)
  &&multiTabs.activeKind==='terminal'
  &&multiTabs.selectedIds.length===1
  &&multiTabs.launcherSelected==='false'
  &&multiTabs.sideTaskVisible===false
  &&multiTabs.tabStops.every(tab=>tab.tabIndex===(tab.selected==='true'?0:-1)&&tab.controls)
  &&multiTabs.panelLinks.every(Boolean)
  &&multiTabs.visiblePanelCount===1
  &&afterArrowRight.activeKind==='files'
  &&afterArrowRight.focusKind==='files'
  &&afterArrowRight.filesVisible
  &&JSON.stringify(closeMiddle.kinds)===JSON.stringify(['review','terminal','browser','side-task'])
  &&closeMiddle.activeKind==='browser'
  &&closeMiddle.focusKind==='browser'
  &&closeMiddle.browserVisible
  &&!closeInactive.hasSideTask
  &&closeInactive.activeKind==='browser'
  &&closeInactive.focusInTablist
  &&closeLast.activeKind==='terminal'
  &&closeLast.terminalVisible
  &&!closeTerminalTab.hasTerminalTab
  &&closeTerminalTab.activeKind==='review'
  &&closeTerminalTab.reviewVisible
  &&closeTerminalTab.panelOpen
  &&closeLastFeature.featureTabs.length===0
  &&closeLastFeature.launcherVisible
  &&closeLastFeature.launcherSelected==='true'
  &&closeLastFeature.activeId==='newTab'
  &&closeLastFeature.panelOpen
  &&bottomLauncher.title==='New tab'
  &&bottomLauncher.launcherHidden===false
  &&bottomLauncher.utilityVisible===false
  &&bottom.pressed==='true'
  &&bottom.title==='Terminal'
  &&bottom.launcherHidden===true
  &&bottom.utilityVisible===false
  &&bottom.terminalVisible===true
  &&bottom.terminalConnected==='true'
  &&bottom.xterm
  &&bottomRestored.title==='Browser'
  &&bottomRestored.launcherHidden===true
  &&bottomRestored.utilityVisible===true;
if(!valid)process.exit(1);
