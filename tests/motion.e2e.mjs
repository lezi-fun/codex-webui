import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {launchOptions} from './browser-runtime.mjs';

const base=process.env.CODEX_WEBUI_TEST_URL||'http://127.0.0.1:8899';
const browser=await chromium.launch(launchOptions());
try {
  for(const profile of [
    {name:'desktop',width:1366,locale:'en',colorScheme:'light',reducedMotion:'no-preference'},
    {name:'phone',width:390,locale:'zh-CN',colorScheme:'dark',reducedMotion:'no-preference'},
    {name:'reduced',width:1024,locale:'en',colorScheme:'dark',reducedMotion:'reduce'}
  ]){
    const phone=profile.name==='phone',reduced=profile.reducedMotion==='reduce';
    const page=await browser.newPage({viewport:{width:profile.width,height:800},hasTouch:phone,isMobile:phone,
      locale:profile.locale,colorScheme:profile.colorScheme,reducedMotion:profile.reducedMotion});
    const errors=[],held=new Map(),project='/motion-fixture';
    const chats=Object.fromEntries(['fast','slow','live','old','empty','error'].map(id=>[id,{id,name:id,cwd:project,status:{type:'idle'},updatedAt:10}]));
    const history=id=>({...chats[id],turns:id==='empty'?[]:[{id:'turn-'+id,status:'completed',items:[
      {id:'answer-'+id,type:'agentMessage',text:'Transcript for '+id,phase:'final_answer'}
    ]}]});
    await page.addInitScript(({project,locale})=>{
      if(window!==window.top)return;
      localStorage.setItem('codex-webui-project',project);
      localStorage.setItem('codex-webui-locale',locale);
    },{project,locale:profile.locale});
    await page.route('**/api/account*',route=>route.fulfill({json:{initials:'T'}}));
    await page.route('**/api/workspace/context?*',route=>route.fulfill({json:{cwd:project,project:'motion-fixture',branch:'mock'}}));
    let bridge,motionRequests=0;
    page.on('request',req=>{if(new URL(req.url()).pathname.startsWith('/assets/codex-motion/'))motionRequests++});
    await page.routeWebSocket('**/ws',socket=>{
      bridge=socket;
      socket.onMessage(raw=>{
        const {id,method,params={}}=JSON.parse(raw);
        const result=value=>socket.send(JSON.stringify({type:'rpc/result',id,result:value}));
        const fail=()=>socket.send(JSON.stringify({type:'rpc/error',id,error:'Fixture error'}));
        if(method==='thread/read'){
          if(['slow','live','old'].includes(params.threadId))held.set(params.threadId,{resolve:()=>result({thread:history(params.threadId)}),fail});
          else if(params.threadId==='error')fail();
          else result({thread:history(params.threadId)});
        }else if(method==='thread/list')result({data:Object.values(chats)});
        else if(method==='model/list'||method==='thread/turns/list')result({data:[]});
        else result({});
      });
    });
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(base);
    await page.waitForSelector('#bridgeStatus[data-pending-visible]',{state:'attached'});
    const status=kind=>bridge.send(JSON.stringify({type:'bridge/status',status:kind}));
    status('connected');
    await page.waitForFunction(()=>!document.querySelector('#bridgeStatus').hasAttribute('data-pending-visible'));
    const root=page.locator('#conversation');
    const open=async id=>{
      if(phone)await page.click('#toggleSidebar');
      await page.locator('.thread-item[data-id="'+id+'"]').click();
    };
    const waitRead=async id=>{await page.waitForFunction(()=>document.querySelector('#conversation').getAttribute('aria-busy')==='true');
      const deadline=Date.now()+2000;while(!held.has(id)&&Date.now()<deadline)await new Promise(r=>setTimeout(r,10));assert(held.has(id));};
    await page.evaluate(()=>{
      globalThis.motionProbe={slowPaints:0,newSceneEffects:0};
      const root=document.querySelector('#conversation');
      new MutationObserver(records=>{if(records.some(r=>r.addedNodes.length&&Array.from(r.addedNodes).some(n=>n.nodeType===1&&n.matches('[data-notice=pending]'))))motionProbe.slowPaints++;}).observe(root,{childList:true});
      // Count actual scene animations on this node rather than per-token CSS activity.
      const animate=root.animate.bind(root);
      root.animate=(...args)=>{motionProbe.newSceneEffects++;return animate(...args)};
    });
    await open('fast');await root.getByText('Transcript for fast',{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>motionProbe.slowPaints),0);
    assert.equal(await page.evaluate(()=>motionProbe.newSceneEffects),reduced?0:1);
    await page.fill('#prompt','unfinished draft');
    await open('slow');await waitRead('slow');
    const pending=root.locator('[data-notice=pending]');
    await pending.waitFor();assert.equal(await root.getAttribute('aria-busy'),'true');
    assert.match(await pending.innerText(),phone?/正在加载对话/:/Loading conversation/);
    assert.equal(await pending.locator('i').first().evaluate(el=>getComputedStyle(el).animationName),reduced?'none':'skeleton-breathe');
    if(!phone){await page.emulateMedia({reducedMotion:'reduce'});assert.equal(await pending.locator('i').first().evaluate(el=>getComputedStyle(el).animationName),'none');await page.emulateMedia({reducedMotion:profile.reducedMotion})}
    held.get('slow').resolve();await root.getByText('Transcript for slow',{exact:true}).waitFor();
    assert.equal(await page.inputValue('#prompt'),'unfinished draft');
    if(!phone)assert(await page.locator('.thread-item[data-id=slow]').evaluate(e=>e===document.activeElement));
    const count=await page.evaluate(()=>motionProbe.newSceneEffects);
    const notify=(method,params)=>bridge.send(JSON.stringify({type:'codex/notification',payload:{method,params}}));
    notify('item/agentMessage/delta',{threadId:'slow',turnId:'turn-slow',itemId:'answer-slow',delta:' continued'});
    await root.getByText('Transcript for slow continued',{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>motionProbe.newSceneEffects),count);
    notify('item/started',{threadId:'slow',turnId:'tool-turn',item:{type:'webSearch',id:'fake-search',query:'fixture'}});
    const tool=root.locator('[data-item-id=fake-search] .activity-motion');
    if(reduced){
      await tool.locator(':scope > .icon-slot').waitFor();
      assert.equal(motionRequests,0,'Reduced motion must not request a Lottie clip');
    }else{
      await tool.locator(':scope > svg').waitFor();
      await page.emulateMedia({reducedMotion:'reduce'});
      await tool.locator(':scope > .icon-slot').waitFor();
      assert.equal(await tool.locator(':scope > svg').count(),0);
      await page.emulateMedia({reducedMotion:'no-preference'});
      await tool.locator(':scope > svg').waitFor();
    }
    notify('item/completed',{threadId:'slow',turnId:'tool-turn',item:{type:'webSearch',id:'fake-search',query:'fixture'}});
    await open('live');await waitRead('live');
    // The current conversation can receive a newer answer before the history read returns.
    notify('item/completed',{threadId:'live',turnId:'t-new',item:{id:'from-stream',type:'agentMessage',text:'Newer than the snapshot',phase:'final_answer'}});
    await root.getByText('Newer than the snapshot').waitFor();
    await page.waitForFunction(()=>document.querySelector('#conversation').hasAttribute('data-pending-visible'));
    assert.equal(await root.locator('[data-notice=pending]').count(),0);
    held.get('live').resolve();
    await root.getByText('Transcript for live',{exact:true}).waitFor();
    assert.deepEqual((await root.locator('.message-text').allTextContents()).map(text=>text.trim()),['Transcript for live','Newer than the snapshot']);
    await open('old');await waitRead('old');
    await open('fast');held.get('old').fail();
    await root.getByText('Transcript for fast',{exact:true}).waitFor();
    assert.equal(await root.getAttribute('aria-busy'),'false');
    assert.equal(await root.locator('[data-notice]').count(),0);
    await open('empty');await root.locator('[data-notice=empty]').waitFor();
    await open('error');await root.locator('[data-notice=error]').waitFor();
    assert.equal(await root.locator('.conversation-skeleton').count(),0);
    if(phone)await page.click('#toggleSidebar');
    await page.click('#newTask');assert.equal(await page.locator('#prompt').evaluate(e=>e===document.activeElement),true);
    await root.locator('#emptyState').waitFor();
    await page.fill('#prompt','keep while opening panels');
    await page.click('#toggleSidePanel');
    await page.click('[data-side-panel-action=side-task]');
    await page.locator('#sideTaskPanel:not([hidden])').waitFor();
    await page.click('#closeSidePanel');
    assert.equal(await page.getAttribute('#toggleSidePanel','aria-expanded'),'false');
    assert.equal(await page.locator('#sidePanel').evaluate(e=>e.hidden&&e.inert),true);
    if(profile.width<=1200)await page.waitForFunction(()=>document.activeElement.id==='toggleSidePanel');
    assert.equal(await page.inputValue('#prompt'),'keep while opening panels');
    if(phone){
      await page.click('#toggleSidebar');await page.click('#toggleSidebar');
      assert.equal(await page.locator('#sidebar').evaluate(e=>e.inert),true);
      await page.waitForFunction(()=>getComputedStyle(document.querySelector('#sidebar')).visibility==='hidden');
    }
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    status('connecting');await page.waitForSelector('#bridgeStatus[data-pending-visible]',{state:'attached'});
    status('connected');await page.waitForFunction(()=>!document.querySelector('#bridgeStatus').hasAttribute('data-pending-visible'));
    assert.deepEqual(errors,[]);
    await page.close();console.log('motion:',profile.name,'passed');
  }
}finally{await browser.close()}
