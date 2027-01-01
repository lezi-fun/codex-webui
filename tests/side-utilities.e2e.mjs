import { chromium } from 'playwright';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchOptions } from './browser-runtime.mjs';

const base=process.env.CODEX_WEBUI_TEST_URL||'http://127.0.0.1:8899';
const browser=await chromium.launch(launchOptions());
const page=await browser.newPage({viewport:{width:1280,height:760},colorScheme:'dark'});
const errors=[];
page.on('pageerror',error=>errors.push(error.message));
async function waitForTerminalOutput(kind,expected){
  try{
    await page.waitForFunction(({kind,expected})=>{
      const term=globalThis.__codexTerminals?.[kind]?.term;
      return term&&[...Array(term.buffer.active.length)].some((_,index)=>term.buffer.active.getLine(index)?.translateToString(true).trim()===expected);
    },{kind,expected},{timeout:10_000});
  }catch(error){
    const output=await page.evaluate(kind=>{
      const term=globalThis.__codexTerminals?.[kind]?.term;
      return term?[...Array(term.buffer.active.length)].map((_,index)=>term.buffer.active.getLine(index)?.translateToString(true)||'').join('\n'):'<terminal unavailable>';
    },kind);
    throw new Error(`${kind} terminal did not render ${expected}. Current output:\n${output}`,{cause:error});
  }
}
await page.goto(base,{waitUntil:'networkidle'});
await page.waitForFunction(()=>globalThis.__codexWebuiDebug?.notify);
await page.click('#toggleSidePanel');
await page.click('[data-side-panel-action="terminal"]');
await page.waitForFunction(()=>document.querySelector('#sideTerminalHost')?.dataset.connected==='true'&&document.querySelector('#sideTerminalHost .xterm'));
await page.locator('#sideTerminalHost .xterm-helper-textarea').focus();
await page.keyboard.type("printf 'SIDE_TERMINAL_OK\\n'");
await page.keyboard.press('Enter');
await waitForTerminalOutput('side','SIDE_TERMINAL_OK');
const terminal=await page.evaluate(()=>({
  panelVisible:!document.querySelector('#sideTerminalPanel').hidden,
  hostVisible:!document.querySelector('#sideTerminalHost').hidden,
  connected:document.querySelector('#sideTerminalHost').dataset.connected,
  title:document.querySelector('.side-panel-tab.active')?.textContent.trim(),
  output:[...Array(globalThis.__codexTerminals.side.term.buffer.active.length)].map((_,index)=>globalThis.__codexTerminals.side.term.buffer.active.getLine(index)?.translateToString(true)||'').join('\n'),
  hasOutputLine:[...Array(globalThis.__codexTerminals.side.term.buffer.active.length)].some((_,index)=>globalThis.__codexTerminals.side.term.buffer.active.getLine(index)?.translateToString(true).trim()==='SIDE_TERMINAL_OK'),
}));

await page.click('#toggleBottomPanel');
await page.click('[data-bottom-panel-action="terminal"]');
await page.waitForFunction(()=>document.querySelector('#terminalHost')?.dataset.connected==='true'&&document.querySelector('#terminalHost .xterm'));
await page.locator('#terminalHost .xterm-helper-textarea').focus();
await page.keyboard.type("printf 'BOTTOM_TERMINAL_OK\\n'");
await page.keyboard.press('Enter');
await waitForTerminalOutput('bottom','BOTTOM_TERMINAL_OK');
const independentTerminals=await page.evaluate(()=>{
  const lines=term=>[...Array(term.buffer.active.length)].map((_,index)=>term.buffer.active.getLine(index)?.translateToString(true)||'');
  const side=lines(globalThis.__codexTerminals.side.term),bottom=lines(globalThis.__codexTerminals.bottom.term);
  return {
    side:side.join('\n'),
    bottom:bottom.join('\n'),
    sideHasSide:side.some(line=>line.trim()==='SIDE_TERMINAL_OK'),
    sideHasBottom:side.some(line=>line.trim()==='BOTTOM_TERMINAL_OK'),
    bottomHasBottom:bottom.some(line=>line.trim()==='BOTTOM_TERMINAL_OK'),
    bottomHasSide:bottom.some(line=>line.trim()==='SIDE_TERMINAL_OK'),
  };
});

await page.evaluate(()=>globalThis.__codexWebuiDebug.notify('item/started',{turnId:'side-task-turn',item:{id:'spawn-side-task',type:'collabAgentToolCall',tool:'spawnAgent',status:'inProgress',senderThreadId:'parent-thread',receiverThreadIds:['child-thread'],prompt:'Inspect the browser compatibility issue.',model:'gpt-5.6-terra',reasoningEffort:'medium',agentsStates:{'child-thread':{status:'running',message:'Checking redirects'}}}}));
await page.click('#openSidePanelTab');
await page.click('[data-side-panel-action="side-task"]');
await page.waitForFunction(()=>document.querySelector('#sideTaskList .side-task-card'));
const sideTask=await page.evaluate(()=>({
  panelVisible:!document.querySelector('#sideTaskPanel').hidden,
  title:document.querySelector('.side-panel-tab.active')?.textContent.trim(),
  taskTitle:document.querySelector('.side-task-card strong')?.textContent.trim(),
  taskBody:document.querySelector('.side-task-card small')?.textContent.trim(),
  taskStatus:document.querySelector('.side-task-status')?.textContent.trim(),
}));

await page.evaluate(()=>{
  const {state}=globalThis.__codexWebuiDebug,cwd=state.active?.cwd||state.config.defaultCwd;
  state.transport='ws';
  state.ws={readyState:WebSocket.OPEN,send(raw){
    const request=JSON.parse(raw);
    queueMicrotask(()=>{
      const pending=state.pending.get(request.id);
      if(!pending)return;
      state.pending.delete(request.id);
      if(request.method==='thread/read'&&request.params.threadId==='child-thread')pending.resolve({thread:{id:'child-thread',cwd,source:'local',turns:[{id:'child-turn',items:[{id:'child-agent',type:'agentMessage',phase:'final_answer',text:'Child task result'}]}]}});
      else pending.reject(new Error(`Unexpected RPC ${request.method}`));
    });
  }};
});
await page.click('.side-task-card');
await page.waitForFunction(()=>globalThis.__codexWebuiDebug.state.active?.id==='child-thread'&&document.querySelector('.assistant-response .message-text')?.textContent.includes('Child task result'));
const sideTaskNavigation=await page.evaluate(()=>({
  activeId:globalThis.__codexWebuiDebug.state.active?.id,
  storedId:localStorage.getItem('codex-webui-active-thread'),
  heading:document.querySelector('#threadTitle')?.textContent.trim(),
  response:document.querySelector('.assistant-response .message-text')?.textContent.trim(),
}));
await page.screenshot({path:join(tmpdir(),'codex-webui-side-task-open.png'),fullPage:false});

await page.evaluate(()=>globalThis.__codexWebuiDebug.notify('item/started',{turnId:'missing-side-task-turn',item:{id:'missing-side-task',type:'collabAgentToolCall',tool:'spawnAgent',status:'inProgress',receiverThreadIds:['missing-child-thread'],prompt:'Unavailable child task',model:'gpt-5.6-terra',agentsStates:{'missing-child-thread':{status:'running'}}}}));
await page.click('#openSidePanelTab');
await page.click('[data-side-panel-action="side-task"]');
await page.click('.side-task-card[data-thread-id="missing-child-thread"]');
await page.waitForFunction(()=>document.querySelector('#toast')?.classList.contains('show'));
const failedSideTaskNavigation=await page.evaluate(()=>({
  activeId:globalThis.__codexWebuiDebug.state.active?.id,
  storedId:localStorage.getItem('codex-webui-active-thread'),
  heading:document.querySelector('#threadTitle')?.textContent.trim(),
  toast:document.querySelector('#toast')?.textContent.trim(),
  disabled:document.querySelector('.side-task-card[data-thread-id="missing-child-thread"]')?.disabled,
  busy:document.querySelector('.side-task-card[data-thread-id="missing-child-thread"]')?.getAttribute('aria-busy'),
}));

await page.click('#openSidePanelTab');
await page.click('[data-side-panel-action="terminal"]');
const restoredTerminal=await page.evaluate(()=>({
  panelVisible:!document.querySelector('#sideTerminalPanel').hidden,
  output:[...Array(globalThis.__codexTerminals.side.term.buffer.active.length)].map((_,index)=>globalThis.__codexTerminals.side.term.buffer.active.getLine(index)?.translateToString(true)||'').join('\n'),
  hasOutputLine:[...Array(globalThis.__codexTerminals.side.term.buffer.active.length)].some((_,index)=>globalThis.__codexTerminals.side.term.buffer.active.getLine(index)?.translateToString(true).trim()==='SIDE_TERMINAL_OK'),
}));

await page.evaluate(()=>{window.__sideTerminalInstance=globalThis.__codexTerminals.side.term});
for(const kind of ['files','browser','review']){
  await page.click('#openSidePanelTab');
  await page.click(`[data-side-panel-action="${kind}"]`);
}
const coexistingTabs=await page.evaluate(()=>({
  kinds:[...document.querySelectorAll('.side-panel-tab[data-side-panel-tab]')].map(node=>node.dataset.sidePanelTab).filter(kind=>kind!=='launcher'),
  terminalTabCount:document.querySelectorAll('.side-panel-tab[data-side-panel-tab="terminal"]').length,
  sideTaskTabCount:document.querySelectorAll('.side-panel-tab[data-side-panel-tab="side-task"]').length,
  activeKind:document.querySelector('.side-panel-tab.active')?.dataset.sidePanelTab,
  reviewVisible:!document.querySelector('#reviewPanelContent').hidden,
  terminalHidden:document.querySelector('#sideTerminalPanel').hidden,
}));
if(await page.locator('.side-panel-tab[data-side-panel-tab="terminal"]').count()){
  await page.click('.side-panel-tab[data-side-panel-tab="terminal"]');
  await page.waitForFunction(()=>!document.querySelector('#sideTerminalPanel').hidden).catch(()=>{});
}
const switchedBackToTerminal=await page.evaluate(()=>({
  sameInstance:window.__sideTerminalInstance===globalThis.__codexTerminals.side.term,
  hasOutputLine:[...Array(globalThis.__codexTerminals.side.term.buffer.active.length)].some((_,index)=>globalThis.__codexTerminals.side.term.buffer.active.getLine(index)?.translateToString(true).trim()==='SIDE_TERMINAL_OK'),
  cols:globalThis.__codexTerminals.side.term.cols,
  activeTabKind:document.querySelector('.side-panel-tab.active')?.dataset.sidePanelTab,
  visiblePanelIds:[...document.querySelectorAll('#sidePanel [role="tabpanel"]')].filter(node=>!node.hidden).map(node=>node.id),
}));

const reviewPage=await browser.newPage({viewport:{width:1280,height:800},colorScheme:'dark'});
await reviewPage.goto(base,{waitUntil:'networkidle'});
await reviewPage.waitForFunction(()=>globalThis.__codexWebuiDebug?.recordTurnReview);
await reviewPage.click('#toggleSidePanel');
await reviewPage.click('[data-side-panel-action="terminal"]');
await reviewPage.click('#openSidePanelTab');
await reviewPage.click('[data-side-panel-action="review"]');
const reviewInitialKinds=await reviewPage.evaluate(()=>[...document.querySelectorAll('.side-panel-tab[data-side-panel-tab]')].map(n=>n.dataset.sidePanelTab).filter(kind=>kind!=='launcher'));
await reviewPage.evaluate(diff=>globalThis.__codexWebuiDebug.recordTurnReview('review-turn-1',diff,'fileChange'),'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old();\n+next();\n');
await reviewPage.click('.side-panel-tab[data-side-panel-tab="terminal"]');
await reviewPage.click('[data-side-panel-close="review"]');
const afterManualReviewClose=await reviewPage.evaluate(()=>({reviewTab:Boolean(document.querySelector('#reviewTab')),terminalVisible:!document.querySelector('#sideTerminalPanel').hidden,panelOpen:!document.querySelector('#sidePanel').hidden}));
await reviewPage.evaluate(diff=>globalThis.__codexWebuiDebug.recordTurnReview('review-turn-2',diff,'fileChange'),'diff --git a/src/b.ts b/src/b.ts\n--- a/src/b.ts\n+++ b/src/b.ts\n@@ -1 +1 @@\n-one();\n+two();\n');
await reviewPage.waitForTimeout(50);
const afterDismissedDiff=await reviewPage.evaluate(()=>({reviewTab:Boolean(document.querySelector('#reviewTab')),terminalVisible:!document.querySelector('#sideTerminalPanel').hidden,panelOpen:!document.querySelector('#sidePanel').hidden,diffStored:globalThis.__codexWebuiDebug.state.turnDiffs.has('review-turn-2'),activeReviewHasB:Boolean(globalThis.__codexWebuiDebug.state.activeReview?.raw?.includes('src/b.ts'))}));
await reviewPage.click('#openSidePanelTab');
await reviewPage.click('[data-side-panel-action="review"]');
const afterLauncherReopen=await reviewPage.evaluate(()=>({reviewTab:Boolean(document.querySelector('#reviewTab')),activeKind:document.querySelector('.side-panel-tab.active')?.dataset.sidePanelTab,reviewVisible:!document.querySelector('#reviewPanelContent').hidden}));
await reviewPage.click('#closeSidePanel');
await reviewPage.evaluate(diff=>globalThis.__codexWebuiDebug.recordTurnReview('review-turn-3',diff,'fileChange'),'diff --git a/src/c.ts b/src/c.ts\n--- a/src/c.ts\n+++ b/src/c.ts\n@@ -1 +1 @@\n-x();\n+y();\n');
await reviewPage.waitForTimeout(50);
const afterWholePanelCloseDiff=await reviewPage.evaluate(()=>({panelClosed:document.querySelector('#sidePanel').hidden,reviewTabConnected:Boolean(document.getElementById('reviewTab')?.isConnected),diffStored:globalThis.__codexWebuiDebug.state.turnDiffs.has('review-turn-3')}));
await reviewPage.click('#toggleSidePanel');
const afterWholePanelReopen=await reviewPage.evaluate(()=>({reviewTabVisible:Boolean(document.querySelector('#reviewTab')?.getClientRects().length)}));

const tabOrderPage=await browser.newPage({viewport:{width:1280,height:800},colorScheme:'dark'});
await tabOrderPage.goto(base,{waitUntil:'networkidle'});
await tabOrderPage.waitForFunction(()=>globalThis.__codexWebuiDebug?.recordTurnReview);
await tabOrderPage.click('#toggleSidePanel');
await tabOrderPage.click('[data-side-panel-action="review"]');
await tabOrderPage.click('#openSidePanelTab');
await tabOrderPage.click('[data-side-panel-action="terminal"]');
await tabOrderPage.focus('.side-panel-tab[data-side-panel-tab="terminal"]');
await tabOrderPage.evaluate(()=>{
  window.__tabMoves=0;
  window.__tabObserver=new MutationObserver(records=>{for(const r of records)if(r.type==='childList')window.__tabMoves+=r.addedNodes.length+r.removedNodes.length});
  window.__tabObserver.observe(document.querySelector('.side-panel-tabs'),{childList:true});
});
await tabOrderPage.evaluate(diff=>globalThis.__codexWebuiDebug.recordTurnReview('order-turn',diff,'fileChange'),'diff --git a/src/t.ts b/src/t.ts\n--- a/src/t.ts\n+++ b/src/t.ts\n@@ -1 +1 @@\n-a();\n+b();\n');
const tabOrderAfterSync=await tabOrderPage.evaluate(()=>{
  window.__tabMoves+=(window.__tabObserver.takeRecords()||[]).reduce((sum,r)=>sum+r.addedNodes.length+r.removedNodes.length,0);
  window.__tabObserver.disconnect();
  return {activeKind:document.activeElement?.dataset?.sidePanelTab||null,activeTag:document.activeElement?.tagName,order:[...document.querySelectorAll('.side-panel-tab[data-side-panel-tab]')].map(n=>n.dataset.sidePanelTab),moves:window.__tabMoves};
});
await tabOrderPage.click('#openSidePanelTab');
await tabOrderPage.click('[data-side-panel-action="files"]');
const tabOrderAfterFiles=await tabOrderPage.evaluate(()=>[...document.querySelectorAll('.side-panel-tab[data-side-panel-tab]')].map(n=>n.dataset.sidePanelTab).filter(kind=>kind!=='launcher'));

console.log(JSON.stringify({terminal,independentTerminals,sideTask,sideTaskNavigation,failedSideTaskNavigation,restoredTerminal,coexistingTabs,switchedBackToTerminal,reviewInitialKinds,afterManualReviewClose,afterDismissedDiff,afterLauncherReopen,afterWholePanelCloseDiff,afterWholePanelReopen,tabOrderAfterSync,tabOrderAfterFiles,errors},null,2));
await browser.close();
if(errors.length||!terminal.panelVisible||!terminal.hostVisible||terminal.connected!=='true'||terminal.title!=='Terminal'||!terminal.hasOutputLine)process.exit(1);
if(!independentTerminals.sideHasSide||independentTerminals.sideHasBottom||!independentTerminals.bottomHasBottom||independentTerminals.bottomHasSide)process.exit(1);
if(!sideTask.panelVisible||sideTask.title!=='Side tasks'||sideTask.taskTitle!=='gpt-5.6-terra'||sideTask.taskBody!=='Checking redirects'||sideTask.taskStatus!=='running')process.exit(1);
if(sideTaskNavigation.activeId!=='child-thread'||sideTaskNavigation.storedId!=='child-thread'||sideTaskNavigation.heading!=='gpt-5.6-terra'||sideTaskNavigation.response!=='Child task result')process.exit(1);
if(failedSideTaskNavigation.activeId!=='child-thread'||failedSideTaskNavigation.storedId!=='child-thread'||failedSideTaskNavigation.heading!=='gpt-5.6-terra'||!failedSideTaskNavigation.toast.includes('Unexpected RPC thread/read')||failedSideTaskNavigation.disabled||failedSideTaskNavigation.busy!==null)process.exit(1);
if(!restoredTerminal.panelVisible||!restoredTerminal.hasOutputLine)process.exit(1);
if(JSON.stringify(coexistingTabs.kinds)!==JSON.stringify(['terminal','side-task','files','browser','review'])||coexistingTabs.terminalTabCount!==1||coexistingTabs.sideTaskTabCount!==1||coexistingTabs.activeKind!=='review'||!coexistingTabs.reviewVisible||!coexistingTabs.terminalHidden)process.exit(1);
if(!switchedBackToTerminal.sameInstance||!switchedBackToTerminal.hasOutputLine||switchedBackToTerminal.cols<20||switchedBackToTerminal.activeTabKind!=='terminal'||JSON.stringify(switchedBackToTerminal.visiblePanelIds)!==JSON.stringify(['sideTerminalPanel']))process.exit(1);
if(JSON.stringify(reviewInitialKinds)!==JSON.stringify(['terminal','review'])||afterManualReviewClose.reviewTab||!afterManualReviewClose.terminalVisible||!afterManualReviewClose.panelOpen)process.exit(1);
if(afterDismissedDiff.reviewTab||!afterDismissedDiff.terminalVisible||!afterDismissedDiff.panelOpen||!afterDismissedDiff.diffStored||!afterDismissedDiff.activeReviewHasB)process.exit(1);
if(!afterLauncherReopen.reviewTab||afterLauncherReopen.activeKind!=='review'||!afterLauncherReopen.reviewVisible)process.exit(1);
if(!afterWholePanelCloseDiff.panelClosed||!afterWholePanelCloseDiff.reviewTabConnected||!afterWholePanelCloseDiff.diffStored||!afterWholePanelReopen.reviewTabVisible)process.exit(1);
if(tabOrderAfterSync.activeKind!=='terminal'||tabOrderAfterSync.moves!==0||JSON.stringify(tabOrderAfterSync.order)!==JSON.stringify(['launcher','review','terminal'])||JSON.stringify(tabOrderAfterFiles)!==JSON.stringify(['review','terminal','files']))process.exit(1);
