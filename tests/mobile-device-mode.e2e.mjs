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
  sidebarPosition:getComputedStyle(document.querySelector('#sidebar')).position,
  sidebarShadow:getComputedStyle(document.querySelector('#sidebar')).boxShadow,
}));
await page.click('#toggleSidebar');
await page.waitForFunction(()=>Math.abs(document.querySelector('#sidebar').getBoundingClientRect().x)<.5);
const after=await page.evaluate(()=>{const sidebar=document.querySelector('#sidebar'),rect=sidebar.getBoundingClientRect();return{
  x:rect.x,
  right:rect.right,
  width:rect.width,
  mobileOpen:sidebar.classList.contains('mobile-open'),
  bodyHidden:document.body.classList.contains('sidebar-hidden'),
  position:getComputedStyle(sidebar).position,
  shadow:getComputedStyle(sidebar).boxShadow,
  topElement:document.elementFromPoint(Math.min(rect.right-10,innerWidth-10),Math.min(rect.top+20,innerHeight-10))?.closest('#sidebar')===sidebar,
}});
await page.screenshot({path:artifact('mobile-device-sidebar.png'),fullPage:false});

await page.tap('#sidebarSearchButton');
assert.equal(await page.getAttribute('#toggleSidebar','aria-expanded'),'true');
await page.tap('#sidebarSearchClose');
await page.evaluate(()=>{
  document.querySelector('.conversation-shell').addEventListener('click',()=>{
    document.body.dataset.backgroundClicked='true';
  });
});
await page.touchscreen.tap(after.right+20,100);
assert.equal(await page.getAttribute('#toggleSidebar','aria-expanded'),'false');
assert.equal(await page.getAttribute('body','data-background-clicked'),null);
await page.touchscreen.tap(after.right+20,100);
assert.equal(await page.getAttribute('body','data-background-clicked'),'true');

await page.setViewportSize({width:390,height:844});
await page.tap('#toggleSidebar');
await page.waitForFunction(()=>Math.abs(document.querySelector('#sidebar').getBoundingClientRect().x)<.5);
await page.screenshot({path:artifact('mobile-phone-sidebar.png'),fullPage:false});
await page.touchscreen.tap(360,100);
assert.equal(await page.getAttribute('#toggleSidebar','aria-expanded'),'false');
await page.tap('#toggleSidebar');
await page.tap('#newTask');
assert.equal(await page.getAttribute('#toggleSidebar','aria-expanded'),'false');
assert.equal(await page.evaluate(()=>document.activeElement.id),'prompt');
await page.waitForSelector('#sidebar',{state:'hidden'});
await page.screenshot({path:artifact('mobile-device-new-chat.png'),fullPage:false});

const desktop=await browser.newPage({viewport:{width:1280,height:800}});
await desktop.goto(url,{waitUntil:'networkidle'});
await desktop.click('.conversation-shell',{position:{x:300,y:70}});
assert.equal(await desktop.getAttribute('#toggleSidebar','aria-expanded'),'true');
await desktop.click('#newTask');
assert.equal(await desktop.getAttribute('#toggleSidebar','aria-expanded'),'true');
await desktop.screenshot({path:artifact('desktop-new-chat-sidebar.png'),fullPage:false});

await desktop.setViewportSize({width:720,height:800});
await desktop.waitForFunction(()=>document.querySelector('#toggleSidebar').getAttribute('aria-expanded')==='false');
await desktop.click('#toggleSidebar');
await desktop.mouse.click(350,100);
assert.equal(await desktop.getAttribute('#toggleSidebar','aria-expanded'),'false');
await desktop.click('#toggleSidebar');
await desktop.click('#newTask');
assert.equal(await desktop.getAttribute('#toggleSidebar','aria-expanded'),'false');

console.log(JSON.stringify({before,after},null,2));
await browser.close();
if(!before.coarse||!before.mobileClass||before.sidebarPosition!=='fixed'||before.sidebarX>=0||before.sidebarShadow!=='none'||!after.mobileOpen||after.bodyHidden||Math.abs(after.x)>.5||after.width>948||after.shadow==='none'||!after.topElement)process.exit(1);
