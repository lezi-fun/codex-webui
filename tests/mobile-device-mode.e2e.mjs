import assert from 'node:assert/strict';
import { chromium, devices } from 'playwright';
import { artifact, launchOptions } from './browser-runtime.mjs';

const browser=await chromium.launch(launchOptions());
const context=await browser.newContext({
  ...devices['Pixel 7'],
  viewport:{width:980,height:1800},
  screen:{width:412,height:915},
  isMobile:true,
  hasTouch:true,
});
const page=await context.newPage();
const url=process.env.CODEX_WEBUI_TEST_URL||'http://127.0.0.1:8899';
await page.goto(url,{waitUntil:'networkidle'});
const before=await page.evaluate(()=>({
  innerWidth,
  coarse:matchMedia('(pointer: coarse)').matches,
  mobileClass:document.documentElement.classList.contains('mobile-device'),
  sidebarX:document.querySelector('#sidebar').getBoundingClientRect().x,
  sidebarWidth:document.querySelector('#sidebar').getBoundingClientRect().width,
  sidebarPosition:getComputedStyle(document.querySelector('#sidebar')).position,
  mainX:document.querySelector('.conversation-shell').getBoundingClientRect().x,
  scrollWidth:document.documentElement.scrollWidth,
  backdrop:document.querySelector('#sidebarBackdrop').getClientRects().length>0,
  sidebarHidden:getComputedStyle(document.querySelector('#sidebar')).visibility==='hidden',
  toggle:!!document.querySelector('#toggleSidebar'),
}));
await page.tap('#toggleSidebar');
await page.waitForFunction(()=>Math.abs(document.querySelector('#sidebar').getBoundingClientRect().x)<0.5);
const after=await page.evaluate(()=>{const sidebar=document.querySelector('#sidebar'),rect=sidebar.getBoundingClientRect();return{
  x:rect.x,
  right:rect.right,
  width:rect.width,
  position:getComputedStyle(sidebar).position,
  visible:getComputedStyle(sidebar).visibility!=='hidden'&&getComputedStyle(sidebar).opacity!=='0',
  topElement:document.elementFromPoint(Math.min(rect.right-10,innerWidth-10),Math.min(rect.top+20,innerHeight-10))?.closest('#sidebar')===sidebar,
  mainX:document.querySelector('.conversation-shell').getBoundingClientRect().x,
  scrollWidth:document.documentElement.scrollWidth,
}});
await page.screenshot({path:artifact('mobile-device-sidebar.png'),fullPage:false});

await page.tap('#sidebarSearchButton');
await page.waitForFunction(()=>document.activeElement?.id==='threadSearch');
await page.tap('#sidebarSearchClose');
await page.tap('#sidebarBackdrop',{position:{x:700,y:80}});
await page.waitForFunction(()=>getComputedStyle(document.querySelector('#sidebar')).visibility==='hidden');

await page.setViewportSize({width:390,height:844});
await page.waitForFunction(()=>innerWidth===390);
const narrow=await page.evaluate(()=>{const sidebar=document.querySelector('#sidebar'),rect=sidebar.getBoundingClientRect();return{
  width:rect.width,
  mainX:document.querySelector('.conversation-shell').getBoundingClientRect().x,
  scrollWidth:document.documentElement.scrollWidth,
}});
await page.waitForFunction(()=>globalThis.__codexWebuiDebug);
const attachmentPath='/tmp/attachment/'+('screenshot_20261214_131644_'.repeat(4))+'com.android.chrome.jpg';
await page.evaluate(path=>globalThis.__codexWebuiDebug.notify('item/completed',{
  turnId:'mobile-attachment-turn',
  item:{
    id:'mobile-attachment-message',
    type:'userMessage',
    content:[{type:'text',text:'Attached file: "'+path+'"'}],
  },
}),attachmentPath);
const attachmentMessage=page.locator('.user-message').filter({hasText:attachmentPath});
await attachmentMessage.waitFor();
const messageLayout=await attachmentMessage.evaluate(message=>{
  const range=document.createRange();
  range.selectNodeContents(message);
  const right=message.getBoundingClientRect().right;
  const conversation=document.querySelector('#conversation');
  return {
    textFits:[...range.getClientRects()].every(rect=>rect.right<=right),
    conversationFits:conversation.scrollWidth===conversation.clientWidth,
  };
});
assert.deepEqual(messageLayout,{textFits:true,conversationFits:true});
await page.tap('#toggleSidebar');
await page.screenshot({path:artifact('mobile-phone-sidebar.png'),fullPage:false});
await page.tap('#newTask');
// Focus and hit testing move immediately; visual drawer dismissal may finish a moment later.
if(!await page.locator('#sidebar').evaluate(node=>node.inert&&document.activeElement?.id==='prompt'))throw new Error('Drawer retained interaction after navigation');
await page.waitForFunction(()=>getComputedStyle(document.querySelector('#sidebar')).visibility==='hidden');
const afterNewTask=await page.evaluate(()=>{const sidebar=document.querySelector('#sidebar'),rect=sidebar.getBoundingClientRect();return{
  width:rect.width,
  visible:rect.width>0&&getComputedStyle(sidebar).visibility!=='hidden',
  active:document.activeElement?.id,
  scrollWidth:document.documentElement.scrollWidth,
}});
await page.screenshot({path:artifact('mobile-device-new-chat.png'),fullPage:false});

const desktop=await browser.newPage({viewport:{width:1280,height:800}});
await desktop.goto(url,{waitUntil:'networkidle'});
const desktopSidebar=await desktop.evaluate(()=>{const sidebar=document.querySelector('#sidebar'),rect=sidebar.getBoundingClientRect();return{
  x:rect.x,width:rect.width,position:getComputedStyle(sidebar).position,mainX:document.querySelector('.conversation-shell').getBoundingClientRect().x,scrollWidth:document.documentElement.scrollWidth}});
await desktop.click('#newTask');
const desktopAfterNewTask=await desktop.evaluate(()=>{const sidebar=document.querySelector('#sidebar'),rect=sidebar.getBoundingClientRect();return{width:rect.width,visible:rect.width>0&&getComputedStyle(sidebar).visibility!=='hidden'}});

await desktop.setViewportSize({width:720,height:800});
await desktop.waitForFunction(()=>{
  const sidebar=document.querySelector('#sidebar').getBoundingClientRect();
  return Math.abs(sidebar.right-document.querySelector('.conversation-shell').getBoundingClientRect().left)<1;
});
await desktop.mouse.click(350,100);
const desktopNarrow=await desktop.evaluate(()=>{const sidebar=document.querySelector('#sidebar'),rect=sidebar.getBoundingClientRect();return{
  width:rect.width,mainX:document.querySelector('.conversation-shell').getBoundingClientRect().x,scrollWidth:document.documentElement.scrollWidth}});
await desktop.click('#newTask');
const desktopNarrowAfterNewTask=await desktop.evaluate(()=>{const sidebar=document.querySelector('#sidebar');return{width:sidebar.getBoundingClientRect().width}});
await desktop.screenshot({path:artifact('desktop-new-chat-sidebar.png'),fullPage:false});

console.log(JSON.stringify({before,after,narrow,afterNewTask,desktopSidebar,desktopAfterNewTask,desktopNarrow,desktopNarrowAfterNewTask},null,2));
await browser.close();
if(!before.coarse||!before.mobileClass||before.backdrop||!before.toggle||!before.sidebarHidden||before.sidebarX>=0||before.sidebarWidth!==275||before.mainX!==0||before.scrollWidth>980
 ||Math.abs(after.x)>0.5||after.position!=='fixed'||!after.visible||!after.topElement||after.mainX!==0||after.scrollWidth>980
 ||narrow.scrollWidth>390||narrow.width!==275||narrow.mainX!==0
 ||afterNewTask.visible||afterNewTask.active!=='prompt'||afterNewTask.scrollWidth>390
 ||desktopSidebar.x!==0||desktopSidebar.width!==275||desktopSidebar.position!=='static'||desktopSidebar.mainX<274||desktopSidebar.scrollWidth>1280
 ||!desktopAfterNewTask.visible
 ||desktopNarrow.scrollWidth>720||desktopNarrow.width<85||desktopNarrow.mainX<desktopNarrow.width-1
 ||desktopNarrowAfterNewTask.width<85)process.exit(1);
