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
const models=['model-a','model-b'].map((model,i)=>({model,displayName:model,isDefault:i===0,defaultReasoningEffort:'medium',supportedReasoningEfforts:effortNames.map(reasoningEffort=>({reasoningEffort}))}));
const settings={one:{model:'model-a',effort:'xhigh'},two:{model:'model-b',effort:'low'}};
function basic(id){return {id,name:id,cwd:'/tmp/mock/work',updatedAt:1,status:{type:'idle'},canAcceptDirectInput:true,turns:[]}}
async function until(test){
  const end=Date.now()+6000;
  while(!test()){if(Date.now()>end)throw Error('Timed out waiting for mock RPC');await new Promise(r=>setTimeout(r,10))}
}
const browser=await chromium.launch(launchOptions());
async function client(defaultModel,defaultEffort,delay){
  const context=await browser.newContext(),page=await context.newPage();
  const c={context,page,calls:[],hold:delay,held:null,fail:false,errors:[]};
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
      if(method==='thread/start'){settings.fresh={model:params.model,effort:'medium'};result={thread:basic('fresh'),model:params.model,reasoningEffort:'medium'}}
      if(method==='turn/start'&&c.fail){c.fail=false;c.emit({type:'rpc/error',id,error:'synthetic decline'});return}
      if(method==='turn/start'){
        for(const k of ['model','effort'])if(k in params)settings[params.threadId][k]=params[k];
        result={turn:{id:'mock-turn'}};
      }
      const reply=()=>c.emit({type:'rpc/result',id,result});
      if(c.hold===method){c.hold=null;c.held=reply;return}reply();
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
  assert.deepEqual([...a.errors,...b.errors],[]);
  console.log('Thread settings: two isolated browsers, both startup orders, scoped events, explicit edits, retry, focus/reconnect/reload, and draft defaults passed.');
}finally{await browser.close()}
