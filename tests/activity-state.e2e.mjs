import { chromium } from 'playwright';
import { launchOptions } from './browser-runtime.mjs';

const browser=await chromium.launch(launchOptions());
const page=await browser.newPage({viewport:{width:1280,height:800},colorScheme:'dark'});
const errors=[];
page.on('pageerror',error=>errors.push(error.message));
page.on('console',message=>{if(message.type()==='error'&&!message.text().includes('404'))errors.push(message.text())});
await page.goto(process.env.CODEX_WEBUI_TEST_URL||'http://127.0.0.1:8899',{waitUntil:'networkidle'});
await page.waitForFunction(()=>globalThis.__codexWebuiDebug);

const reasoning=await page.evaluate(()=>{
  const api=globalThis.__codexWebuiDebug,{state}=api;
  const reset=()=>{for(const animation of state.motion.values())animation?.destroy?.();for(const key of ['items','turns','activities','activityItems','dividers','motion'])state[key].clear();document.querySelector('#conversation').replaceChildren()};
  reset();state.active={id:'reasoning-thread',cwd:'/tmp',source:'local'};
  const threadId=state.active.id,turnId='reasoning-turn',itemId='reasoning-item';
  const notify=(method,p)=>api.notify(method,{threadId,turnId,...p});
  const blank=id=>({id,type:'reasoning',summary:[],content:[]});
  const snapshot=(status,items)=>api.syncTurnSnapshot({id:turnId,status,items},threadId);
  const connected=state.connected;state.connected=true;
  snapshot('inProgress',[]);
  const turn=state.turns.get(turnId),working=turn.querySelector('.turn-working');
  const observer=new MutationObserver(()=>{});
  observer.observe(turn.querySelector('.turn-event-stream'),{childList:true});
  const groupChanges=()=>{
    let added=0,removed=0;
    for(const record of observer.takeRecords()){
      for(const node of record.addedNodes)if(node.matches?.('[data-agent-activity-group]'))added++;
      for(const node of record.removedNodes)if(node.matches?.('[data-agent-activity-group]'))removed++;
    }
    return{added,removed};
  };
  for(let i=0;i<12;i++){
    const item=blank(`empty-${i}`);
    notify('item/started',{item});notify('item/completed',{item});
  }
  const empty=groupChanges();
  if(empty.added||empty.removed)throw new Error(`Blank reasoning mutated activity groups: ${JSON.stringify(empty)}`);
  notify('item/started',{item:blank(itemId)});
  notify('item/reasoning/summaryPartAdded',{itemId,summaryIndex:0});
  notify('item/reasoning/summaryTextDelta',{itemId,summaryIndex:0,delta:'  '});
  const blanks=[{...blank('replayed-blank'),status:'inProgress',summary:['   ']}];
  snapshot('inProgress',blanks);
  const started=groupChanges();
  if(started.added||started.removed||!working?.isConnected||turn.querySelector('.turn-working')!==working
    ||turn.querySelector('.activity-item')||document.querySelector('#sendButton').dataset.turnId!==turnId)
    throw new Error('Empty starts, deltas and snapshots must keep only the existing working indicator');

  notify('item/reasoning/summaryTextDelta',{itemId,summaryIndex:0,delta:'Inspecting the source'});
  const streamingRow=turn.querySelector('[data-item-id="reasoning-item"]'),streamingOutput=streamingRow?.nextElementSibling;
  const streaming={text:streamingRow?.querySelector('.activity-name')?.textContent?.trim(),output:streamingOutput?.textContent?.trim(),outputVisible:streamingOutput&&getComputedStyle(streamingOutput).display!=='none',expanded:streamingRow?.classList.contains('expanded')};
  const visible=groupChanges();
  notify('item/completed',{item:blank(itemId)});
  const completedRow=turn.querySelector('[data-item-id="reasoning-item"]'),completedOutput=completedRow?.nextElementSibling;
  const completed={text:completedRow?.querySelector('.activity-name')?.textContent?.trim(),hasLeadingIcon:!!completedRow?.querySelector('.activity-motion svg,.activity-command-icon svg'),hasChevron:!!completedRow?.querySelector('.activity-reasoning-chevron svg'),role:completedRow?.getAttribute('role'),expanded:completedRow?.getAttribute('aria-expanded'),outputHidden:completedOutput&&getComputedStyle(completedOutput).display==='none'};
  completedRow?.click();
  const disclosed=completedOutput?.textContent?.trim()==='Inspecting the source'&&getComputedStyle(completedOutput).display!=='none';
  const contentId='reasoning-content';
  notify('item/reasoning/textDelta',{itemId:contentId,contentIndex:0,delta:'Visible content'});
  const more=groupChanges();
  const replay=[...blanks,blank(itemId),blank(contentId)];
  snapshot('completed',replay);snapshot('completed',replay);
  const after=groupChanges();
  observer.disconnect();state.connected=connected;
  if(visible.added!==1||visible.removed||more.added!==1||more.removed||after.added||after.removed
    ||turn.querySelector('.turn-working')||turn.querySelector('.reasoning-activity')!==streamingRow
    ||turn.querySelectorAll('.reasoning-activity').length!==2||streamingOutput?.textContent.trim()!=='Inspecting the source'
    ||turn.querySelector('[data-item-id="reasoning-content"] + .activity-output')?.textContent.trim()!=='Visible content')
    throw new Error('A readable delta should create one stable row and empty snapshots must preserve its content');
  return{empty,started,streaming,completed,disclosed};
});

if(!reasoning.disclosed)throw new Error(`Thought should preserve streamed summaries: ${JSON.stringify(reasoning)}`);

const groupPersistence=await page.evaluate(()=>{
  const api=globalThis.__codexWebuiDebug,{state}=api;
  const reset=()=>{for(const animation of state.motion.values())animation?.destroy?.();for(const key of ['items','turns','activities','activityItems','dividers','motion'])state[key].clear();document.querySelector('#conversation').replaceChildren()};
  const replay=()=>{api.notify('item/completed',{threadId:'persist-thread',turnId:'persist-turn',item:{id:'persist-command-1',type:'commandExecution',command:'bun test',aggregatedOutput:'ok'}});api.notify('item/completed',{threadId:'persist-thread',turnId:'persist-turn',item:{id:'persist-command-2',type:'commandExecution',command:'bun run check',aggregatedOutput:'ok'}})};
  reset();state.active={id:'persist-thread',cwd:'/tmp',source:'local'};replay();
  const firstGroup=document.querySelector('[data-agent-activity-group]'),summary=firstGroup?.querySelector('.activity-summary');summary?.click();
  const storageKey=Object.keys(localStorage).find(key=>key.startsWith('codex-webui-activity-group:persist-thread:persist-turn:persist-command-1'));
  const firstOpen=summary?.classList.contains('open')&&firstGroup?.querySelector('.activity-items')?.classList.contains('open');
  reset();replay();
  const restoredGroup=document.querySelector('[data-agent-activity-group]'),restoredSummary=restoredGroup?.querySelector('.activity-summary');
  return{firstOpen,storageValue:storageKey?localStorage.getItem(storageKey):null,restoredOpen:restoredSummary?.classList.contains('open')&&restoredGroup?.querySelector('.activity-items')?.classList.contains('open')};
});

const reloadPersistenceBefore=await page.evaluate(()=>{
  const api=globalThis.__codexWebuiDebug,{state}=api;
  const reset=()=>{for(const animation of state.motion.values())animation?.destroy?.();for(const key of ['items','turns','activities','activityItems','dividers','motion'])state[key].clear();document.querySelector('#conversation').replaceChildren()};
  const replay=()=>{api.notify('item/completed',{threadId:'reload-persist-thread',turnId:'reload-persist-turn',item:{id:'reload-command-1',type:'commandExecution',command:'bun test',aggregatedOutput:'tests passed'}});api.notify('item/completed',{threadId:'reload-persist-thread',turnId:'reload-persist-turn',item:{id:'reload-command-2',type:'commandExecution',command:'bun run check',aggregatedOutput:'build passed'}})};
  reset();state.active={id:'reload-persist-thread',cwd:'/tmp',source:'local'};replay();
  const group=document.querySelector('[data-agent-activity-group]'),summary=group?.querySelector('.activity-summary'),row=group?.querySelector('[data-item-id="reload-command-1"]');summary?.click();row?.click();
  const groupKey=Object.keys(localStorage).find(key=>key.startsWith('codex-webui-activity-group:reload-persist-thread:reload-persist-turn:reload-command-1'));
  const itemKey='codex-webui-activity-item:reload-persist-thread:reload-persist-turn:reload-command-1';
  return{groupOpen:summary?.classList.contains('open'),itemExpanded:row?.getAttribute('aria-expanded'),groupStored:groupKey?localStorage.getItem(groupKey):null,itemStored:localStorage.getItem(itemKey),sidebarVisible:document.querySelector('#sidebar').getBoundingClientRect().width>0};
});

await page.reload({waitUntil:'networkidle'});
await page.waitForFunction(()=>globalThis.__codexWebuiDebug);
const reloadPersistenceAfter=await page.evaluate(()=>{
  const api=globalThis.__codexWebuiDebug,{state}=api;
  for(const animation of state.motion.values())animation?.destroy?.();for(const key of ['items','turns','activities','activityItems','dividers','motion'])state[key].clear();document.querySelector('#conversation').replaceChildren();
  state.active={id:'reload-persist-thread',cwd:'/tmp',source:'local'};
  api.notify('item/completed',{threadId:'reload-persist-thread',turnId:'reload-persist-turn',item:{id:'reload-command-1',type:'commandExecution',command:'bun test',aggregatedOutput:'tests passed'}});
  api.notify('item/completed',{threadId:'reload-persist-thread',turnId:'reload-persist-turn',item:{id:'reload-command-2',type:'commandExecution',command:'bun run check',aggregatedOutput:'build passed'}});
  const group=document.querySelector('[data-agent-activity-group]'),summary=group?.querySelector('.activity-summary'),row=group?.querySelector('[data-item-id="reload-command-1"]'),output=row?.nextElementSibling;
  return{groupOpen:summary?.classList.contains('open')&&group?.querySelector('.activity-items')?.classList.contains('open'),itemExpanded:row?.getAttribute('aria-expanded'),outputVisible:output&&getComputedStyle(output).display!=='none',sidebarVisible:document.querySelector('#sidebar').getBoundingClientRect().width>0};
});
await page.screenshot({path:'/tmp/codex-webui-reload-state.png',fullPage:false});

const threadRestore=await page.evaluate(async()=>{
  const api=globalThis.__codexWebuiDebug,{state}=api,now=Date.now()/1000,cwd=state.config.defaultCwd;
  localStorage.setItem('codex-webui-active-thread','remembered-thread');state.active=null;state.threads=[];
  state.transport='ws';state.ws={readyState:WebSocket.OPEN,send(raw){const request=JSON.parse(raw);queueMicrotask(()=>{const pending=state.pending.get(request.id);if(!pending)return;state.pending.delete(request.id);if(request.method==='model/list')pending.resolve({data:[]});else if(request.method==='thread/list')pending.resolve({data:[{id:'remembered-thread',name:'Remembered task',cwd,source:'local',recencyAt:now,updatedAt:now}]});else if(request.method==='thread/read')pending.resolve({thread:{id:'remembered-thread',name:'Remembered task',cwd,source:'local',turns:[]}});else pending.reject(new Error(`Unexpected RPC ${request.method}`))})}};
  await api.loadInitial();
  return{activeId:state.active?.id,storedId:localStorage.getItem('codex-webui-active-thread'),heading:document.querySelector('#threadTitle')?.textContent?.trim(),selected:document.querySelector('.thread-item.active')?.dataset.id};
});

const workingThreads=await page.evaluate(()=>{
  const api=globalThis.__codexWebuiDebug,{state}=api;
  api.notify('thread/started',{thread:{id:'background-thread',name:'Background thread',cwd:state.active.cwd,status:{type:'active',activeFlags:[]}}});
  const row=document.querySelector('.thread-item[data-id="background-thread"]');
  const spinner=row.querySelector('.thread-working-spinner');
  const initiallyWorking=!spinner.hidden;
  api.notify('thread/status/changed',{threadId:'background-thread',status:{type:'active',activeFlags:['waitingOnApproval']}});
  const hiddenWhileWaiting=spinner.hidden;
  api.notify('turn/started',{threadId:'background-thread',turn:{id:'new-turn'}});
  api.notify('turn/completed',{threadId:'background-thread',turn:{id:'old-turn'}});
  const workingAfterOldCompletion=!spinner.hidden;
  api.notify('turn/completed',{threadId:'background-thread',turn:{id:'new-turn',status:'interrupted'}});
  return{initiallyWorking,hiddenWhileWaiting,workingAfterOldCompletion,hiddenOnStop:spinner.hidden};
});
if(Object.values(workingThreads).some(value=>!value))throw new Error(`Background thread activity did not follow live events: ${JSON.stringify(workingThreads)}`);

const sidebarBefore=await page.evaluate(()=>{
  const node=document.querySelector('#sidebar'),rect=node.getBoundingClientRect();
  return{visible:rect.width>0,x:rect.x,position:getComputedStyle(node).position,inert:node.inert,toggle:document.querySelector('#toggleSidebar').getClientRects().length>0,backdrop:document.querySelector('#sidebarBackdrop').getClientRects().length>0};
});
await page.click('#toggleSidebar');
await page.waitForFunction(()=>document.querySelector('#sidebar').getBoundingClientRect().width<1);
const sidebarCollapsed=await page.evaluate(()=>({
  collapsed:document.body.classList.contains('sidebar-collapsed'),
  inert:document.querySelector('#sidebar').inert,
  expanded:document.querySelector('#toggleSidebar').getAttribute('aria-expanded'),
}));
await page.reload({waitUntil:'networkidle'});
await page.waitForFunction(()=>globalThis.__codexWebuiDebug);
const sidebarPersisted=await page.evaluate(()=>document.body.classList.contains('sidebar-collapsed'));
await page.click('#toggleSidebar');
await page.waitForFunction(()=>document.querySelector('#sidebar').getBoundingClientRect().width>200);
const sidebarRestored=await page.evaluate(()=>({
  collapsed:document.body.classList.contains('sidebar-collapsed'),
  inert:document.querySelector('#sidebar').inert,
  expanded:document.querySelector('#toggleSidebar').getAttribute('aria-expanded'),
}));
const sidebar={...sidebarBefore,collapsed:sidebarCollapsed,persisted:sidebarPersisted,restored:sidebarRestored};

console.log(JSON.stringify({reasoning,groupPersistence,reloadPersistenceBefore,reloadPersistenceAfter,threadRestore,sidebar,errors},null,2));
await browser.close();

if(reasoning.streaming.text!=='Thinking'||reasoning.streaming.output!=='Inspecting the source'||!reasoning.streaming.outputVisible||!reasoning.streaming.expanded)throw new Error(`Reasoning deltas must stream while thinking: ${JSON.stringify(reasoning.streaming)}`);
if(reasoning.completed.text!=='Thought'||reasoning.completed.hasLeadingIcon||!reasoning.completed.hasChevron||reasoning.completed.role!=='button'||reasoning.completed.expanded!=='false'||!reasoning.completed.outputHidden)throw new Error(`Completed reasoning must collapse to the native Thought disclosure: ${JSON.stringify(reasoning.completed)}`);
if(!groupPersistence.firstOpen||groupPersistence.storageValue!=='open'||!groupPersistence.restoredOpen)throw new Error(`Activity group expansion must survive reconstruction: ${JSON.stringify(groupPersistence)}`);
if(!reloadPersistenceBefore.groupOpen||reloadPersistenceBefore.itemExpanded!=='true'||reloadPersistenceBefore.groupStored!=='open'||reloadPersistenceBefore.itemStored!=='open'||!reloadPersistenceBefore.sidebarVisible)throw new Error(`Activity expansion must persist before reload: ${JSON.stringify(reloadPersistenceBefore)}`);
if(!reloadPersistenceAfter.groupOpen||reloadPersistenceAfter.itemExpanded!=='true'||!reloadPersistenceAfter.outputVisible||!reloadPersistenceAfter.sidebarVisible)throw new Error(`Activity expansion and the persistent in-flow sidebar must survive a real reload: ${JSON.stringify(reloadPersistenceAfter)}`);
if(threadRestore.activeId!=='remembered-thread'||threadRestore.storedId!=='remembered-thread'||threadRestore.heading!=='Remembered task'||threadRestore.selected!=='remembered-thread')throw new Error(`The selected thread must restore on bootstrap: ${JSON.stringify(threadRestore)}`);
if(!sidebar.visible||Math.abs(sidebar.x)>1||sidebar.position!=='static'||sidebar.inert||!sidebar.toggle||sidebar.backdrop||!sidebar.collapsed.collapsed||!sidebar.collapsed.inert||sidebar.collapsed.expanded!=='false'||!sidebar.persisted||sidebar.restored.collapsed||sidebar.restored.inert||sidebar.restored.expanded!=='true')throw new Error(`The sidebar must start as an in-flow column and toggle/collapse persistently on desktop: ${JSON.stringify(sidebar)}`);
if(errors.length)throw new Error(`Browser errors: ${errors.join('; ')}`);
