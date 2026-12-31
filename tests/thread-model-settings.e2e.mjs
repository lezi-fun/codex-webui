// bun tests/thread-model-settings.e2e.mjs (no Codex process, real account or model required).
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {chromium} from 'playwright';
import {launchOptions, root} from './browser-runtime.mjs';

const pub=path.join(root,'public'), url='http://webui.test/';
const bundle=await Bun.build({entrypoints:[path.join(pub,'app.js')],target:'browser'});
assert.ok(bundle.success, String(bundle.logs));
const js=await bundle.outputs[0].text(), css=await readFile(path.join(pub,'style.css'),'utf8');
const html=(await readFile(path.join(pub,'index.html'),'utf8'))
  .replace('__ENTRY__','/app.bundle.js').replace('__STYLES__','')
  .replace('__STARTUP__','<meta name="webui-config" content="'+encodeURIComponent(JSON.stringify({home:'/tmp/mock',defaultCwd:'/tmp/mock/work'}))+'">');
const effortNames=['low','medium','high','xhigh'];
const models=['model-a','model-b','model-c'].map((model,i)=>({model,displayName:model,isDefault:i===0,defaultReasoningEffort:'medium',supportedReasoningEfforts:(i===2?['low','medium']:effortNames).map(reasoningEffort=>({reasoningEffort}))}));
const settings={one:{model:'model-a',effort:'xhigh'},two:{model:'model-b',effort:'low'}};
function basic(id){return {id,name:id,cwd:'/tmp/mock/work',updatedAt:1,status:{type:'idle'},canAcceptDirectInput:true,turns:[]}}
async function until(test){
  const end=Date.now()+6000;
  while(!test()){if(Date.now()>end)throw Error('Timed out waiting for mock RPC');await new Promise(r=>setTimeout(r,10))}
}
const browser=await chromium.launch(launchOptions());
async function client(defaultModel,defaultEffort,delay){
  const context=await browser.newContext(),page=await context.newPage();
  const c={context,page,started:0,calls:[],hold:delay,held:null,fail:false,errors:[]};
  page.on('pageerror',e=>c.errors.push(e.message));
  await context.addInitScript(({defaultModel,defaultEffort})=>{
    if(window!==window.top||localStorage.getItem('codex-webui-model'))return;
    localStorage.setItem('codex-webui-active-thread','one');
    localStorage.setItem('codex-webui-model',defaultModel);
    localStorage.setItem('codex-webui-effort:'+defaultModel,defaultEffort);
  },{defaultModel,defaultEffort});
  await context.route('**/*',route=>{
    const pathname=new URL(route.request().url()).pathname;
    const [contentType,body]=pathname==='/'?['text/html',html]:pathname==='/app.bundle.js'?['application/javascript',js]:pathname==='/style.css'?['text/css',css]:['application/json','{}'];
    return route.fulfill({status:200,contentType,body});
  });
  await context.routeWebSocket('**/ws',ws=>{
    c.emit=(msg)=>ws.send(JSON.stringify(msg));
    ws.onMessage(raw=>{
      const {id,method,params={}}=JSON.parse(raw);
      if(!method)return;
      c.calls.push({method,params});
      let result={};
      if(method==='model/list')result={data:models};
      if(method==='thread/list')result={data:Object.keys(settings).map(basic)};
      if(method==='thread/turns/list')result={data:[],nextCursor:null};
      if(method==='thread/read'||method==='thread/resume'){
        const id=params.threadId,{model,effort}=settings[id];
        result=method==='thread/read'?{thread:{...basic(id),model,reasoningEffort:effort}}:{thread:basic(id),model,reasoningEffort:effort};
      }
      if(method==='thread/start'){const id='fresh'+(++c.started);settings[id]={model:params.model,effort:'medium'};result={thread:basic(id),model:params.model,reasoningEffort:'medium'}}
      if(method==='turn/start'&&c.fail){c.fail=false;c.emit({type:'rpc/error',id,error:'synthetic decline'});return}
      if(method==='turn/start'){
        for(const k of ['model','effort'])if(k in params)settings[params.threadId][k]=params[k];
        result={turn:{id:'mock-turn'}};
      }
      const reply=()=>c.emit({type:'rpc/result',id,result});
      if(c.hold===method){c.hold=null;c.held=reply;c.reject=()=>c.emit({type:'rpc/error',id,error:'synthetic decline'});return}reply();
    });
    c.emit({type:'bridge/status',status:'connected'});
  });
  c.notify=(threadId,value)=>c.emit({type:'codex/notification',payload:{method:'thread/settings/updated',params:{threadId,threadSettings:value}}});
  c.release=async()=>{await until(()=>c.held);const reply=c.held;c.held=null;reply()};
  await page.goto(url);
  return c;
}
async function labels(c,model,effort){
  await c.page.waitForFunction(([m,e])=>document.querySelector('#modelLabel').textContent===m&&document.querySelector('#effortLabel').textContent===e,[model,effort],{timeout:6000});
}
async function choose(c,kind,v){
  await c.page.click('#modelButton');
  if(kind==='model'){await c.page.click('#modelSubmenuButton');await c.page.click('.model-option[data-model="'+v+'"]')}
  else await c.page.click('.model-effort-row[data-value="'+v+'"]');
}
async function send(c,text){
  await c.page.fill('#prompt',text);await c.page.click('#sendButton');
  const get=()=>c.calls.find(x=>x.method==='turn/start'&&x.params.input[0].text===text);
  await until(get);return get().params;
}
function overrides(p){return Object.fromEntries(['model','effort'].filter(k=>Object.hasOwn(p,k)).map(k=>[k,p[k]]))}
async function flush(c){await c.page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))))}
try{
  const a=await client('model-a','xhigh','thread/read');
  await until(()=>a.calls.some(x=>x.method==='model/list'));await a.release();await labels(a,'model-a','Extra High');
  const b=await client('model-b','low','model/list');
  await labels(b,'model-a','Extra High');await b.release();await labels(b,'model-a','Extra High');
  assert.deepEqual(overrides(await send(b,'ordinary')),{}); // B's device defaults must never leak into this thread

  await choose(b,'effort','high');
  Object.assign(settings.one,{model:'model-b',effort:'low'});
  for(const c of [a,b])c.notify('one',settings.one);
  await labels(a,'model-b','Low');await labels(b,'model-b','High');
  await b.page.click('.thread-item[data-id="two"]');await labels(b,'model-b','Low');
  b.notify('one',{model:'model-a',effort:'medium'});await flush(b);await labels(b,'model-b','Low');
  await b.page.click('.thread-item[data-id="one"]');await labels(b,'model-b','High');

  b.fail=true;
  assert.deepEqual(overrides(await send(b,'try')), {effort:'high'});
  await b.page.waitForFunction(()=>document.querySelector('#prompt').value==='try');
  assert.deepEqual(overrides(await send(b,'retry')), {effort:'high'});
  assert.deepEqual(overrides(await send(b,'no sticky override')), {});
  await choose(b,'effort','low');b.hold='turn/start';
  assert.deepEqual(overrides(await send(b,'in flight')), {effort:'low'});
  await choose(b,'effort','xhigh');await b.release();await labels(b,'model-b','Extra High');
  assert.deepEqual(overrides(await send(b,'edited while sending')), {effort:'xhigh'});
  await choose(b,'model','model-a');
  assert.deepEqual(overrides(await send(b,'explicit model')), {model:'model-a'});

  b.hold='thread/read';await b.page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await until(()=>b.held);Object.assign(settings.one,{model:'model-b',effort:'xhigh'});b.notify('one',settings.one);
  await labels(b,'model-b','Extra High');await b.release();await flush(b);await labels(b,'model-b','Extra High');
  Object.assign(settings.one,{model:'model-a',effort:'low'});
  await b.page.evaluate(()=>window.dispatchEvent(new Event('focus')));await labels(b,'model-a','Low');
  Object.assign(settings.one,{model:'model-b',effort:'medium'});
  b.emit({type:'bridge/status',status:'disconnected'});b.emit({type:'bridge/status',status:'connected'});
  await labels(b,'model-b','Medium');
  await b.page.reload();await labels(b,'model-b','Medium');
  b.notify('one',{model:'outside-catalog',effort:null});
  await labels(b,'outside-catalog','Default');
  assert.deepEqual(overrides(await send(b,'uncatalogued')), {});

  await b.page.click('#newTask');await labels(b,'model-b','Low');
  b.fail=true;
  assert.deepEqual(overrides(await send(b,'new first attempt')), {model:'model-b',effort:'low'});
  await b.page.waitForFunction(()=>document.querySelector('#prompt').value==='new first attempt');
  assert.equal(b.calls.find(x=>x.method==='thread/start').params.model,'model-b');
  assert.deepEqual(overrides(await send(b,'retry first turn')), {model:'model-b',effort:'low'});
  assert.deepEqual(overrides(await send(b,'normal on new')), {});
  assert.equal(await b.page.evaluate(()=>localStorage.getItem('codex-webui-model')),'model-b');
  // Remote model changes can invalidate an intentional effort selection.
  await b.page.click('.thread-item[data-id="one"]');
  Object.assign(settings.one,{model:'model-a',effort:'low'});b.notify('one',settings.one);
  await labels(b,'model-a','Low');await choose(b,'effort','high');
  Object.assign(settings.one,{model:'model-c',effort:'low'});b.notify('one',settings.one);
  await labels(b,'model-c','Reselect effort');
  assert.equal(await b.page.locator('#modelButton').getAttribute('aria-invalid'),'true');
  await b.page.fill('#prompt','invalid effort');await b.page.press('#prompt','Enter');await flush(b);
  assert.equal(b.calls.some(x=>x.method==='turn/start'&&x.params.input[0].text==='invalid effort'),false);
  assert.equal(await b.page.locator('#prompt').inputValue(),'invalid effort');
  // Explicit re-selection resolves the conflict and sends only the chosen effort.
  await b.page.click('.model-effort-row[data-value="medium"]');
  assert.deepEqual(overrides(await send(b,'reselected')), {effort:'medium'});
  // A model change during resume must also be caught before the captured request is dispatched.
  Object.assign(settings.one,{model:'model-a',effort:'low'});b.notify('one',settings.one);
  await labels(b,'model-a','Low');await choose(b,'effort','high');
  await b.page.evaluate(()=>{globalThis.__codexWebuiDebug.state.active.canAcceptDirectInput=false});
  b.hold='thread/resume';await b.page.fill('#prompt','invalid after resume');await b.page.click('#sendButton');
  await until(()=>b.held);Object.assign(settings.one,{model:'model-c',effort:'low'});b.notify('one',settings.one);
  await b.release();await b.page.waitForFunction(()=>document.querySelector('#prompt').value==='invalid after resume');
  assert.equal(b.calls.some(x=>x.method==='turn/start'&&x.params.input[0].text==='invalid after resume'),false);
  await b.page.click('[data-inherit-effort=true]');
  await labels(b,'model-c','Low');
  assert.deepEqual(overrides(await send(b,'use thread setting')), {});
  // Incompatible pending intent survives a compatible model returning.
  Object.assign(settings.one,{model:'model-a',effort:'low'});b.notify('one',settings.one);
  await labels(b,'model-a','Low');await choose(b,'effort','high');
  Object.assign(settings.one,{model:'model-c',effort:'low'});b.notify('one',settings.one);
  await labels(b,'model-c','Reselect effort');
  Object.assign(settings.one,{model:'model-a',effort:'low'});b.notify('one',settings.one);
  await labels(b,'model-a','High');
  assert.deepEqual(overrides(await send(b,'compatible again')), {effort:'high'});

  // Enter while the first thread/turn RPC is pending must keep text in the composer,
  // never create a second thread or silently throw away the first message.
  await b.page.click('#newTask');b.hold='thread/start';
  const countStarts=()=>b.calls.filter(x=>x.method==='thread/start').length;
  const before=countStarts();
  await b.page.fill('#prompt','first');await b.page.press('#prompt','Enter');await until(()=>b.held);
  assert.equal(await b.page.locator('#sendButton').isEnabled(),false);
  await b.page.fill('#prompt','queued typing');await b.page.press('#prompt','Enter');
  await b.page.click('#newTask'); // navigation while creating preserves the pending draft
  assert.equal(await b.page.locator('#prompt').inputValue(),'queued typing');
  assert.equal(countStarts(),before+1);
  b.hold='turn/start';await b.release();await until(()=>b.held);
  await b.page.press('#prompt','Enter');
  assert.equal(await b.page.locator('#sendButton').isEnabled(),false);
  await b.release();await b.page.waitForFunction(()=>!document.querySelector('#sendButton').disabled);
  const first=b.calls.find(x=>x.method==='turn/start'&&x.params.input[0].text==='first');
  assert.equal(await b.page.locator('#prompt').inputValue(),'queued typing');
  await b.page.click('#sendButton');
  await until(()=>b.calls.some(x=>x.method==='turn/start'&&x.params.input[0].text==='queued typing'));
  assert.equal(b.calls.find(x=>x.method==='turn/start'&&x.params.input[0].text==='queued typing').params.threadId,first.params.threadId);
  assert.equal(countStarts(),before+1);
  // On a definite startup rejection, neither the original message nor new typing disappears.
  await b.page.click('#newTask');b.hold='thread/start';
  await b.page.fill('#prompt','first retry');await b.page.click('#sendButton');await until(()=>b.held);
  await b.page.fill('#prompt','new text while starting');await b.page.press('#prompt','Enter');
  b.reject();b.held=null;
  await b.page.waitForFunction(()=>document.querySelector('#prompt').value==='first retry\nnew text while starting'&&!document.querySelector('#sendButton').disabled);
  await b.page.click('#sendButton');await b.page.waitForFunction(()=>document.querySelector('#prompt').value===''&&!document.querySelector('#sendButton').disabled);
  assert.ok(b.calls.some(x=>x.method==='turn/start'&&x.params.input[0].text==='first retry\nnew text while starting'));

  // The same preservation applies when thread/start succeeded but first turn/start failed.
  await b.page.click('#newTask');b.hold='turn/start';
  const beforeTurnFailure=countStarts();
  await b.page.fill('#prompt','first turn retry');await b.page.click('#sendButton');await until(()=>b.held);
  await b.page.fill('#prompt','more typing during turn');await b.page.press('#prompt','Enter');
  b.reject();b.held=null;
  await b.page.waitForFunction(()=>document.querySelector('#prompt').value==='first turn retry\nmore typing during turn'&&!document.querySelector('#sendButton').disabled);
  await b.page.click('#sendButton');await until(()=>b.calls.some(x=>x.method==='turn/start'&&x.params.input[0].text==='first turn retry\nmore typing during turn'));
  assert.equal(countStarts(),beforeTurnFailure+1);
  assert.deepEqual([...a.errors,...b.errors],[]);
  console.log('Thread settings: two isolated browsers, both startup orders, scoped events, explicit edits, retry, focus/reconnect/reload, draft defaults, first-turn submission locking, and unsupported pending effort passed.');
}finally{await browser.close()}
