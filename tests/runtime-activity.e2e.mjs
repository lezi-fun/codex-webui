import { parseRollout } from '../live-session-service.js';
import { chromium } from 'playwright';
import { launchOptions } from './browser-runtime.mjs';

const base=process.env.CODEX_WEBUI_TEST_URL||'http://127.0.0.1:8899';
const browser=await chromium.launch(launchOptions());
const page=await browser.newPage({viewport:{width:1180,height:820},colorScheme:'dark'});
const errors=[];
page.on('pageerror',error=>errors.push(error.message));
await page.goto(base,{waitUntil:'networkidle'});
await page.waitForFunction(()=>globalThis.__codexWebuiDebug?.notify);

await page.evaluate(()=>{
  const api=globalThis.__codexWebuiDebug;
  api.state.active={id:'runtime-thread',name:'Runtime thread',cwd:api.state.config.defaultCwd,turns:[]};
  api.notify('item/started',{turnId:'runtime-turn',item:{id:'runtime-command',type:'commandExecution',command:'bun test'}});
  api.notify('item/commandExecution/outputDelta',{turnId:'runtime-turn',itemId:'runtime-command',delta:'starting tests\n'});
  api.notify('item/started',{turnId:'runtime-turn',item:{id:'runtime-interactive',type:'commandExecution',command:'',commandActions:[]}});
  api.notify('item/commandExecution/terminalInteraction',{turnId:'runtime-turn',itemId:'runtime-interactive',processId:'pty-1',stdin:'echo interactive\r'});
  api.notify('item/fileChange/patchUpdated',{turnId:'runtime-turn',itemId:'runtime-file',changes:[{path:'/tmp/runtime.ts',kind:'update',diff:'@@ -1 +1 @@\n-old\n+new'}]});
});

await page.waitForFunction(()=>document.querySelector('[data-item-id="runtime-command"] .activity-name')?.textContent.includes('Running command'));
await page.click('[data-item-id="runtime-command"]');
await page.click('[data-item-id="runtime-interactive"]');
await page.click('[data-item-id="runtime-file"]');
await page.evaluate(()=>{
  const api=globalThis.__codexWebuiDebug;
  const opening={id:'opening',type:'userMessage',content:[{type:'text',text:'Start'}]};
  const steer={id:'out-of-order',type:'userMessage',content:[{type:'text',text:'Change direction'}]};
  const before={id:'before',type:'agentMessage',phase:'commentary',text:'Before'};
  const after={...before,id:'after',text:'After'};
  const final={...after,id:'final',phase:'final_answer',text:'Done'};
  const sync=items=>api.syncTurnSnapshot({id:'late-turn',status:'completed',itemsView:'full',items});
  sync([opening,before,after,final]);
  const stream=document.querySelector('[data-turn-id="late-turn"] .turn-event-stream');
  const original=stream.lastElementChild;
  const history=new MutationObserver(()=>{});
  history.observe(document.querySelector('[data-turn-id="runtime-turn"]'),{childList:true,subtree:true});
  sync([opening,before,steer,after,final]);
  if([...stream.children].map(el=>el.textContent.trim()).join('|')!=='Before|Change direction|After'||stream.lastElementChild!==original)
    throw new Error('A late message should keep its position between existing commentary');
  const updates=new MutationObserver(()=>{});
  updates.observe(stream,{childList:true});
  sync([opening,before,steer,after,final]);
  if(updates.takeRecords().length||history.takeRecords().length)throw new Error('Ordered messages and unrelated turns should stay in place');
  sync([opening,after,steer,before,final]);
  if(stream.firstElementChild!==original||stream.lastElementChild.textContent.trim()!=='Before')
    throw new Error('An updated snapshot should also reorder existing messages');
  const cmd=id=>({id,type:'commandExecution',command:id,status:'completed',aggregatedOutput:id,exitCode:0});
  const commands=items=>api.syncTurnSnapshot({id:'commands',status:'completed',items:items.map(cmd)});
  commands(['second','first']);
  commands(['first','second']);
  const rows=document.querySelectorAll('[data-turn-id="commands"] .activity-item');
  if([...rows].map(row=>row.dataset.itemId).join('|')!=='first|second'||rows[0].nextElementSibling.querySelector('pre')?.textContent!=='first')
    throw new Error('Reordered commands should keep their output');
});
const handoffEvents=[
  {type:'task_started',turn_id:'handoff'},
  {type:'user_message',message:'Start'},
  {type:'user_message',message:'Continue'},
  ...['first-steer','second-steer'].map(id=>({
    type:'item_completed',turn_id:'handoff',
    item:{type:'UserMessage',id,content:[{type:'text',text:'Continue'}]},
  })),
];
const snapshots=[3,4,5].map(count=>parseRollout(handoffEvents.slice(0,count)
  .map(payload=>JSON.stringify({type:'event_msg',payload})).join('\n')).turn);
await page.evaluate(([legacy,completed,repeated])=>{
  const api=globalThis.__codexWebuiDebug;
  api.syncTurnSnapshot(legacy);
  const oldId=legacy.items[0].id,original=api.state.items.get(oldId);
  const bubbles=()=>document.querySelectorAll('[data-user-turn-id="handoff"]');
  api.syncTurnSnapshot(completed);
  if(!original||api.state.items.has(oldId)||api.state.items.get('first-steer')!==original||bubbles().length!==1)
    throw new Error('Completing a legacy steer should reuse its bubble and retire the temporary ID');
  api.syncTurnSnapshot(repeated);
  api.syncTurnSnapshot(repeated);
  if(bubbles().length!==2||bubbles()[0]!==original||bubbles()[1]!==api.state.items.get('second-steer')||
     !original.parentElement.matches('.turn-event-stream'))
    throw new Error('Distinct steers with identical text should stay in the stream once each');
  const turnId='handoff-race',legacyId='host-user-handoff-race-2';
  const item={...legacy.items[0],id:'race-steer'};
  api.syncTurnSnapshot({...legacy,id:turnId,items:[{...item,id:legacyId}]});
  const pending=api.state.items.get(legacyId);
  api.notify('item/completed',{turnId,item});
  api.syncTurnSnapshot({...completed,id:turnId,items:[{...item,legacyId}]});
  if(api.state.items.get(item.id)!==pending||document.querySelectorAll('[data-user-turn-id="handoff-race"]').length!==1)
    throw new Error('An intervening completion notification should not leave a duplicate bubble');
},snapshots);
const running=await page.evaluate(()=>({
  commandLabel:document.querySelector('[data-item-id="runtime-command"] .activity-name')?.textContent.trim(),
  commandOutput:document.querySelector('[data-item-id="runtime-command"] + .activity-output pre')?.textContent,
  interactiveCommand:document.querySelector('[data-item-id="runtime-interactive"] + .activity-output .command-shell-command code')?.textContent,
  fileLabel:document.querySelector('[data-item-id="runtime-file"] .activity-label')?.textContent.trim(),
  filePath:document.querySelector('[data-item-id="runtime-file"] + .activity-output .file-change-output-head span:nth-of-type(2)')?.textContent.trim(),
  fileDiff:document.querySelector('[data-item-id="runtime-file"] + .activity-output')?.textContent,
  fileExpanded:document.querySelector('[data-item-id="runtime-file"]')?.getAttribute('aria-expanded'),
}));

await page.evaluate(()=>globalThis.__codexWebuiDebug.notify('item/completed',{turnId:'runtime-turn',item:{id:'runtime-file',type:'fileChange',status:'completed',changes:[{path:'/tmp/runtime.ts',kind:'update',diff:'@@ -1 +1 @@\n-old\n+new'}]}}));
await page.waitForFunction(()=>document.querySelector('[data-item-id="runtime-file"] .activity-label')?.textContent.includes('Edited'));
const completedLabel=await page.locator('[data-item-id="runtime-file"] .activity-label').textContent();

await page.evaluate(()=>{
  const api=globalThis.__codexWebuiDebug;
  api.syncTurnSnapshot({id:'synced-turn',status:'inProgress',itemsView:'full',items:[
    {id:'synced-command',type:'commandExecution',status:'inProgress',command:'bun run build',aggregatedOutput:'building\n'},
    {id:'synced-file',type:'fileChange',status:'completed',changes:[{path:'/tmp/host-live.ts',kind:{type:'update'},diff:'@@ -1 +1 @@\n-export const live = false;\n+export const live = true;'}]},
  ]});
});
await page.click('[data-item-id="synced-command"]');
await page.evaluate(()=>{
  const api=globalThis.__codexWebuiDebug;
  api.syncTurnSnapshot({id:'synced-turn',status:'inProgress',itemsView:'full',items:[
    {id:'synced-command',type:'commandExecution',status:'inProgress',command:'bun run build',aggregatedOutput:'building\nbundled\n'},
    {id:'synced-user',type:'userMessage',content:[{type:'text',text:'Steer this task from the CLI.'}]},
    {id:'synced-file',type:'fileChange',status:'completed',changes:[{path:'/tmp/host-live.ts',kind:{type:'update'},diff:'@@ -1 +1 @@\n-export const live = false;\n+export const live = true;'}]},
  ]});
});
await page.click('[data-item-id="synced-file"]');
const steeringOrder=await page.locator('[data-turn-id="synced-turn"] .turn-event-stream').evaluate(stream=>
  [...stream.children].map(node=>node.querySelector('.user-message')?.textContent||
    node.querySelector('[data-item-id]')?.dataset.itemId));
if(steeringOrder.join('|')!=='synced-command|Steer this task from the CLI.|synced-file'){
  throw new Error(`Steering should appear between the surrounding activity: ${steeringOrder.join('|')}`);
}
await page.setViewportSize({width:390,height:844});
await page.evaluate(()=>globalThis.__codexWebuiDebug.notify('item/completed',{
  turnId:'synced-turn',
  item:{id:'short-steer',type:'userMessage',content:[{type:'text',text:'测试'}]},
}));
const shortSteer=await page.getByText('测试',{exact:true}).evaluate(message=>{
  const stream=message.closest('.turn-event-stream');
  const range=document.createRange();
  range.selectNodeContents(message);
  return {
    lines:range.getClientRects().length,
    rightGap:Math.abs(stream.getBoundingClientRect().right-message.getBoundingClientRect().right),
  };
});
if(shortSteer.lines!==1||shortSteer.rightGap>1){
  throw new Error(`Short steering messages should stay on one line and align right: ${JSON.stringify(shortSteer)}`);
}
await page.setViewportSize({width:1180,height:820});
const syncing=await page.evaluate(()=>({
  output:document.querySelector('[data-item-id="synced-command"] + .activity-output pre')?.textContent,
  expanded:document.querySelector('[data-item-id="synced-command"]')?.getAttribute('aria-expanded'),
  stopping:document.querySelector('#sendButton')?.classList.contains('stop'),
  turnId:document.querySelector('#sendButton')?.dataset.turnId,
  steering:[...document.querySelectorAll('.user-message')].some(node=>node.textContent==='Steer this task from the CLI.'),
  liveFile:document.querySelector('[data-item-id="synced-file"] + .activity-output')?.textContent,
  addedLine:document.querySelector('[data-item-id="synced-file"] + .activity-output .review-line.add')?.textContent,
  deletedLine:document.querySelector('[data-item-id="synced-file"] + .activity-output .review-line.delete')?.textContent,
  addedBackground:getComputedStyle(document.querySelector('[data-item-id="synced-file"] + .activity-output .review-line.add')).backgroundColor,
  deletedBackground:getComputedStyle(document.querySelector('[data-item-id="synced-file"] + .activity-output .review-line.delete')).backgroundColor,
}));
await page.evaluate(()=>{
  const api=globalThis.__codexWebuiDebug;
  api.syncTurnSnapshot({id:'synced-turn',status:'completed',itemsView:'full',items:[{id:'synced-command',type:'commandExecution',status:'completed',command:'bun run build',aggregatedOutput:'building\nbundled\n',exitCode:0}]});
});
await page.click('#toggleSidePanel');
await page.click('#reviewTab');
const recovered=await page.evaluate(()=>({
  stopped:!document.querySelector('#sendButton')?.classList.contains('stop'),
  reviewPath:document.querySelector('.review-file-name')?.textContent,
  reviewText:document.querySelector('#changeList')?.textContent,
  reviewSource:globalThis.__codexWebuiDebug.state.activeReview?.source,
}));
await page.evaluate(()=>{
  const root=document.querySelector('#conversation'),filler=document.createElement('div');
  filler.style.height='2400px';
  filler.dataset.openThreadScrollFixture='';
  root.append(filler);
  root.scrollTop=0;
  globalThis.__codexWebuiDebug.scrollOpenedThreadToBottom();
});
await page.waitForFunction(()=>{const root=document.querySelector('#conversation');return root.scrollHeight-root.scrollTop-root.clientHeight<2});
const openedThreadScrollGap=await page.evaluate(()=>{const root=document.querySelector('#conversation');return root.scrollHeight-root.scrollTop-root.clientHeight});

console.log(JSON.stringify({running,completedLabel,syncing,recovered,openedThreadScrollGap,errors},null,2));
await browser.close();
if(errors.length||running.commandLabel!=='Running command'||running.commandOutput!=='starting tests\n'||running.interactiveCommand!=='echo interactive'||running.fileLabel!=='Editing files'||!running.filePath?.endsWith('runtime.ts')||!running.fileDiff?.includes('+new')||running.fileExpanded!=='true'||completedLabel?.trim()!=='Edited a file'||syncing.output!=='building\nbundled\n'||syncing.expanded!=='true'||!syncing.stopping||syncing.turnId!=='synced-turn'||!syncing.steering||!syncing.liveFile?.includes('host-live.ts')||!syncing.addedLine?.includes('+export const live = true;')||!syncing.deletedLine?.includes('−export const live = false;')||syncing.addedBackground===syncing.deletedBackground||!recovered.stopped||!recovered.reviewPath?.endsWith('host-live.ts')||!recovered.reviewText?.includes('export const live = true;')||!recovered.reviewText?.includes('export const live = false;')||recovered.reviewSource!=='fileChange'||openedThreadScrollGap>=2)process.exit(1);
