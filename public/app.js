import { DEFAULT_TURN_PAGE_SIZE, applyComposerSuggestion, createLatestRequestGate, filterAppModels, getComposerAutocomplete, resolveComposerPlaceholder, selectModelState } from './ui-core.js';
import { agentMessageText, localDownloadUrl, renderAssistantMarkdown, renderFileMarkdown, renderItemImages } from './rendering.js';
import { createThreadModelSettings, extractThreadModelSettings, incompatibleThreadEffort } from './thread-model-settings.js';
import { codexIcon, hydrateCodexIcons } from './codex-icons.js';
import { codexInterfaceMark } from './codex-brand.js';
import { createDomI18n, createI18n } from './i18n.js';
import { buildApprovalModel, createReviewPreferences, parseUnifiedDiff, permissionRows, splitDiffHunk, summarizeActivity, unifiedDiffFromFileChanges } from './codex-surfaces.js';
import { browserSandboxFor, normalizeBrowserUrl } from './browser-panel.js';
import { NO_ACTIVE_TURN, THREAD_NOT_FOUND, bridgeErrorCode, createBridgeError, threadInputErrorMessage } from './bridge-errors.js';
import { beginPending, endPending, reducedMotion, revealScene } from './ui-motion.js';
import { deliverTaskNotification, taskNotificationPermission } from './task-notifications.js';
import lottie from 'lottie-web/build/player/lottie_light.js';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
globalThis.__renderAssistantMarkdown = renderAssistantMarkdown;
const $ = (s) => document.querySelector(s);
const i18n=globalThis.__codexWebuiI18n||createI18n();
globalThis.__codexWebuiI18n=i18n;
globalThis.__codexWebuiDomI18n=globalThis.__codexWebuiDomI18n||createDomI18n(i18n);
const t=(message,values)=>i18n.t(message,values);
const state = { ws:null, events:null, transport:'connecting', wsFallbackTimer:null, rpcId:1, pending:new Map(), threads:[], active:null, models:[], selectedModel:'', workspaceContext:null, projectless:false, draftProjectId:null, composerMode:'local', planMode:false, permissionMode:localStorage.getItem('codex-webui-permission-mode')||'default', permissionProfiles:[], permissionVisibility:{autoReview:true,fullAccess:localStorage.getItem('codex-webui-permission-full-access')!=='false'}, goalMode:false, backgroundAgentsVisible:false, cloudStartingState:null, placeholderText:null, composerMentions:[], turnWindow:null, tokenUsage:new Map(), items:new Map(), turns:new Map(), activities:new Map(), activityItems:new Map(), sideTasks:new Map(), dividers:new Map(), changes:new Map(), requestCards:new Map(), threadParents:new Map(), threadSummaries:new Map(), motion:new Map(), turnDiffs:new Map(), activeReview:null, account:null, connected:false, config:{home:'',defaultCwd:'',projectless:false} };
let folderBrowse={path:'~',parent:null,selected:null};
const reviewPreferences=createReviewPreferences(JSON.parse(localStorage.getItem('codex-webui-review-preferences')||'{}'));
let reviewPatchState='undo';
let sidePanelReturnFocus=null,summaryPanelReturnFocus=null,imageViewerReturnFocus=null;
let bottomPanelLastView=null;
const PANEL_RESIZE_STEP=16;
const sidePanelFeatureMeta={review:{title:'Review'},terminal:{title:'Terminal'},browser:{title:'Browser'},files:{title:'Files'},'side-task':{title:'Side tasks'}};
const sidePanelPanelIds={launcher:'sidePanelLauncher',review:'reviewPanelContent',browser:'browserPanel',terminal:'sideTerminalPanel',files:'filesPanel','side-task':'sideTaskPanel'};
let sidePanelOpenKinds=[],sidePanelActiveKind='launcher',reviewTabDismissed=false;
const sidePanelTabNodes=new Map();
let pendingFullAccessAction='select';
let settingsMobileLayout=matchMedia('(max-width:480px)').matches;
const createTerminalState=(hostId,panelId)=>({hostId,panelId,term:null,fit:null,ws:null,resizeObserver:null,reconnectTimer:null});
const terminalStates={bottom:createTerminalState('terminalHost','bottomPanel'),side:createTerminalState('sideTerminalHost','sidePanel')};
const browserState={history:[],index:-1,loadTimer:null,loadRequest:0};
const accountRequestGate=createLatestRequestGate();
const accountUsageRequestGate=createLatestRequestGate();
let accountUsage=null;
let accountUsageRefreshTimer;
const workspaceContextRequestGate=createLatestRequestGate();
const permissionProfileRequestGate=createLatestRequestGate();
const threadNavigationRequestGate=createLatestRequestGate();
const autocompleteState={match:null,items:[],selected:0,requestId:0,message:''};
const ACTIVE_THREAD_STORAGE_KEY='codex-webui-active-thread';
const SIDEBAR_PROJECT_EXPANSION_KEY='codex-webui-sidebar-project-expansion';
const SIDEBAR_COLLAPSED_KEY='codex-webui-sidebar-collapsed';
const sidebarActiveTurns=new Map();
const sidebarProjectExpansion=(()=>{try{return JSON.parse(localStorage.getItem(SIDEBAR_PROJECT_EXPANSION_KEY)||'{}')}catch{return{}}})();
const ACTIVE_THREAD_SYNC_ACTIVE_MS=800,ACTIVE_THREAD_SYNC_IDLE_MS=2400,THREAD_LIST_POLL_MS=3000;
let activeThreadSyncTimer=null,activeThreadSyncGeneration=0,activeThreadSyncPromise=null,activeThreadSyncPromiseGeneration=-1,activeThreadSyncSignature='',threadListTimer=null,threadListInFlight=false,threadListSignature='';

const icons = {
  chevron:codexIcon('chevronRight','activity-chevron'),
  terminal:codexIcon('terminal'),
  file:codexIcon('file'),
  search:codexIcon('search'),
  tool:codexIcon('wrench'),
  check:codexIcon('check'),
};
hydrateCodexIcons();
$('#emptyCodexMark').innerHTML=codexInterfaceMark('empty-codex-mark');

const WS_CONNECT_TIMEOUT_MS=5000;
function transportSwitchError(){const error=new Error('Bridge transport changed');error.silentTransportSwitch=true;return error}
function clearWsFallbackTimer(){clearTimeout(state.wsFallbackTimer);state.wsFallbackTimer=null}
function rejectWebSocketPending(){for(const pending of state.pending.values())pending.reject(transportSwitchError());state.pending.clear()}
async function postBridge(path,payload){const response=await fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload),cache:'no-store'}),data=await response.json().catch(()=>({}));if(!response.ok)throw createBridgeError(data.error||'Codex bridge request failed',data.code);return data}
function connectSse(){
  if(state.events)return;
  state.transport='sse';state.connected=false;setStatus('connecting','Connecting to Codex');syncTurnWorkingIndicator();
  const events=new EventSource('/api/events');state.events=events;
  events.onmessage=event=>{try{handle(JSON.parse(event.data))}catch{}};
  events.onerror=()=>{if(state.events===events&&!state.connected)setStatus('connecting','Connecting to Codex')};
}
function fallbackToSse(ws){
  if(state.transport==='sse'||(ws&&state.ws!==ws))return;
  clearWsFallbackTimer();rejectWebSocketPending();state.connected=false;
  if(ws){ws.onopen=ws.onmessage=ws.onerror=ws.onclose=null;try{ws.close()}catch{}}
  state.ws=null;connectSse();
}
function connect(bridge){
  if(state.transport==='sse'||state.ws)return;
  const proto=location.protocol==='https:'?'wss:':'ws:';
  let ws;
  try{ws=bridge?.socket??new WebSocket(`${proto}//${location.host}/ws`)}catch{fallbackToSse();return}
  state.transport='ws';state.ws=ws;
  const fallback=()=>fallbackToSse(ws);
  state.wsFallbackTimer=setTimeout(fallback,WS_CONNECT_TIMEOUT_MS);
  ws.onopen=()=>{if(state.ws===ws)setStatus('connecting','Connecting to Codex')};
  ws.onmessage=(event)=>{if(state.ws!==ws)return;try{const message=JSON.parse(event.data);clearWsFallbackTimer();handle(message)}catch{fallback()}};
  ws.onerror=fallback;ws.onclose=fallback;
  if(ws.readyState>=WebSocket.CLOSING){fallback();return}
  for(const event of bridge?.pending??[])ws.onmessage?.(event);
}
function rpc(method,params={}){
  const id=state.rpcId++;
  if(state.transport==='sse')return postBridge('/api/rpc',{id,method,params}).then(message=>{if(message.type!=='rpc/result')throw createBridgeError(message.error||'Codex bridge request failed',message.code);return message.result});
  if(state.ws?.readyState===WebSocket.OPEN){try{state.ws.send(JSON.stringify({type:'rpc',id,method,params}));return new Promise((resolve,reject)=>state.pending.set(id,{resolve,reject}))}catch{fallbackToSse(state.ws);return Promise.reject(transportSwitchError())}}
  return Promise.reject(transportSwitchError());
}
function respondToCodex(requestId,result,error){
  if(state.transport==='sse')return postBridge('/api/codex/respond',{requestId,result,error});
  if(state.ws?.readyState===WebSocket.OPEN){try{state.ws.send(JSON.stringify(error?{type:'codex/error',requestId,error}:{type:'codex/response',requestId,result}));return Promise.resolve()}catch{fallbackToSse(state.ws);return Promise.reject(transportSwitchError())}}
  return Promise.reject(transportSwitchError());
}
function handle(message){
  if(message.type==='bridge/status'){
    if(message.status==='connected'){const shouldLoad=!state.connected;state.connected=true;setStatus('connected','Codex connected');if(shouldLoad){syncTurnWorkingIndicator();loadInitial()}}
    else{state.connected=false;setStatus('connecting','Connecting to Codex');syncTurnWorkingIndicator()}
    return;
  }
  if(message.type==='rpc/result'||message.type==='rpc/error'){
    const p=state.pending.get(message.id);if(!p)return;state.pending.delete(message.id);
    message.type==='rpc/result'?p.resolve(message.result):p.reject(createBridgeError(message.error,message.code));return;
  }
  if(message.type==='codex/notification') onNotification(message.payload.method,message.payload.params||{});
  if(message.type==='codex/request') onServerRequest(message.payload);
}
function setStatus(kind,text){
  const hint=$('#bridgeStatus');
  if(kind==='connecting'){
    if(hint.getAttribute('aria-busy')!=='true')beginPending(hint);
  }else endPending(hint);
  hint.textContent=kind==='connected'?'':t(text||kind);
  $('#statusDot').className='status-dot'+(kind==='connected'?' connected':kind==='error'?' error':'');
  $('#statusText').textContent=t(text||kind);
}
async function loadInitial(refreshAccount=false){
  loadAccount(refreshAccount);
  const remembered=localStorage.getItem(ACTIVE_THREAD_STORAGE_KEY);
  const restore=!state.active&&remembered?openThread(remembered):null;
  const list=$('#threadList'),modelButton=$('#modelButton');
  const finishList=beginPending(list),finishModels=beginPending(modelButton);
  if(!state.models.length&&!state.active)$('#modelLabel').textContent=t('Loading models…');
  if(state.active&&!restore)void refreshActiveThreadSettings(true);
  try{
    await Promise.all([
      restore,
      rpc('thread/list',{limit:50,sortKey:'recency_at',sortDirection:'desc'}).then(result=>{
        applyThreadSummaries(result.data||[]);
        scheduleThreadListRefresh();
      }).catch(error=>{
        const placeholder=list.querySelector('.startup-pending');
        if(placeholder&&!error?.silentTransportSwitch){placeholder.classList.remove('startup-pending');placeholder.textContent=t('Could not load chats')}
        throw error;
      }).finally(finishList),
      rpc('model/list',{limit:200}).then(result=>{
        state.models=filterAppModels(result.data||[]);
        renderModels();
      }).finally(()=>{finishModels();if(!state.models.length)syncModelLabel()}),
      loadPermissionProfiles()
    ]);
  }catch(e){if(!e?.silentTransportSwitch)toast(e.message);}
}
async function loadAccount(refresh=false){
  const requestId=accountRequestGate.next();
  accountUsageRequestGate.next();
  clearTimeout(accountUsageRefreshTimer);
  accountUsage=null;
  renderAccountUsage();
  try{const response=await fetch(`/api/account${refresh?'?refresh=1':''}`,{cache:'no-store'}),account=await response.json();if(!response.ok)throw new Error(account.error||'Cannot load account');if(!accountRequestGate.isCurrent(requestId))return;renderAccount(account);loadAccountUsage()}catch{if(accountRequestGate.isCurrent(requestId))renderAccount({displayName:null,avatarUrl:null,planType:null,initials:'?'})}
}
async function loadAccountUsage(){
  if(!state.connected||state.account?.type!=='chatgpt')return;
  const requestId=accountUsageRequestGate.next();
  try{
    const usage=await rpc('account/rateLimits/read');
    if(!accountUsageRequestGate.isCurrent(requestId)||state.account?.type!=='chatgpt')return;
    accountUsage=usage?.rateLimitsByLimitId?.codex??usage?.rateLimits;
    renderAccountUsage();
  }catch{/* Usage may be unavailable for this account or app-server version. */}
}
function scheduleAccountUsageRefresh(){
  clearTimeout(accountUsageRefreshTimer);
  accountUsageRefreshTimer=setTimeout(loadAccountUsage,500);
}
function renderAccountUsage(){
  const usage=$('#sidebarUsage');
  const windows=state.account?.type==='chatgpt'?[accountUsage?.primary,accountUsage?.secondary]:[];
  let hasUsage=false;
  for(const row of usage.children){
    const window=windows.find(item=>item?.windowDurationMins===Number(row.dataset.duration));
    row.hidden=!Number.isFinite(window?.usedPercent);
    if(row.hidden)continue;
    hasUsage=true;
    const remaining=Math.max(0,Math.min(100,100-window.usedPercent));
    const value=new Intl.NumberFormat(document.documentElement.lang,{style:'percent',maximumFractionDigits:1}).format(remaining/100);
    row.querySelector('.sidebar-usage-value').textContent=value;
    row.title=t('{window}: {percent} remaining',{window:t(row.dataset.label),percent:value});
  }
  usage.hidden=!hasUsage;
}
function renderAccount(account){
  state.account=account;
  const displayName=account?.displayName?.trim()||t('Settings'),initials=account?.initials?.trim()||'?',type=account?.type||'unknown',plan=account?.planType?`${account.planType.charAt(0).toUpperCase()}${account.planType.slice(1)} plan`:type==='apiKey'?t('API key mode'):type==='amazonBedrock'?'Amazon Bedrock':'';
  const profileMenuAvailable=type==='chatgpt';
  $('#accountName').textContent=displayName;$('#accountMenuName').textContent=displayName;$('#settingsAccountName').textContent=displayName;$('#accountFooterMeta').textContent='';$('#accountMenuSubtitle').textContent=plan;$('#settingsAccountMeta').textContent=plan||t('Codex account');
  $('#accountButton').setAttribute('aria-label',profileMenuAvailable?'Open profile menu':'Open settings');
  const avatarUrl=profileMenuAvailable&&typeof account?.avatarUrl==='string'&&account.avatarUrl.startsWith('/api/account/avatar')?account.avatarUrl:'',profileAvatars=[$('#accountMenuAvatar'),$('#settingsAccountAvatar')],footerAvatar=$('#accountAvatar'),profileAvatarClass=avatar=>`account-avatar${avatar.id==='accountMenuAvatar'?' account-menu-avatar':''}`;for(const avatar of profileAvatars){avatar.dataset.imageUrl=avatarUrl;avatar.className=`${profileAvatarClass(avatar)} account-initials`;avatar.textContent=initials}
  if(profileMenuAvailable){footerAvatar.dataset.imageUrl=avatarUrl;footerAvatar.className='account-avatar account-initials';footerAvatar.textContent=initials;profileAvatars.unshift(footerAvatar)}else{footerAvatar.dataset.imageUrl='';footerAvatar.className='account-avatar account-settings-icon';footerAvatar.innerHTML=codexIcon('wrench')}
  if(avatarUrl){const image=new Image;image.alt='';image.src=`${avatarUrl}?v=${Date.now()}`;image.onload=()=>{for(const avatar of profileAvatars){if(avatar.dataset.imageUrl!==avatarUrl)continue;avatar.className=profileAvatarClass(avatar);avatar.replaceChildren(image.cloneNode())}};image.onerror=()=>{for(const avatar of profileAvatars){if(avatar.dataset.imageUrl!==avatarUrl)continue;avatar.className=`${profileAvatarClass(avatar)} account-initials`;avatar.textContent=initials}}}
  if(!profileMenuAvailable)toggleAccountMenu(false);
  const apiMode=!profileMenuAvailable;$('#accountProfile').hidden=apiMode;$('#accountUsage').hidden=apiMode;$('#accountLogout').hidden=apiMode;
  const accountSettingsPage=$('[data-settings-page="profile"]');if(accountSettingsPage){accountSettingsPage.dataset.settingsAvailable=String(!apiMode);if(apiMode&&accountSettingsPage.classList.contains('active'))setSettingsPage('general-settings');filterSettingsNavigation($('#settingsSearch')?.value||'')}
  syncPermissionSettings();syncPermissionControl();
}
function toggleAccountMenu(force){const menu=$('#accountMenu'),open=force??menu.hidden;menu.hidden=!open;$('#accountButton').setAttribute('aria-expanded',String(open))}
const settingsPageAliases={general:'general-settings',account:'profile',keyboard:'keyboard-shortcuts'};
const settingsPages={
  'general-settings':{title:'General'},appearance:{title:'Appearance',rows:[['Theme','System'],['Language','System default'],['Interface scale','Default']]},agent:{title:'Configuration'},profile:{title:'Profile'},'keyboard-shortcuts':{title:'Keyboard shortcuts'},
  'plugins-settings':{title:'Plugins',rows:[['Installed plugins','None'],['Plugin sources','Not configured']]},'skills-settings':{title:'Skills',rows:[['Installed skills','Not configured']]},'browser-use':{title:'Browser',rows:[['Browser access','Not configured'],['Network access','Inherited from permissions']]},'computer-use':{title:'Computer use',rows:[['Computer use','Not configured']]},
  connections:{title:'Connections',rows:[['Connected services','None']]},'cloud-settings':{title:'Cloud preferences',rows:[['Diff view','Unified'],['Branch format','Default']]},'cloud-environments':{title:'Cloud environments',rows:[['Environments','None']]},'code-review':{title:'Code review',rows:[['Review instructions','Not configured']]},'git-settings':{title:'Git',rows:[['Git integration','System default']]},'hooks-settings':{title:'Hooks',rows:[['Configured hooks','None']]},worktrees:{title:'Worktrees',rows:[['Worktree behavior','Default']]},'data-controls':{title:'Archived chats',rows:[['Archived chats','None']]},
};
function normalizeSettingsPage(page='general-settings'){const candidate=settingsPageAliases[page]||page;return settingsPages[candidate]?candidate:'general-settings'}
function settingsRoutePage(pathname=location.pathname){const match=pathname.match(/^\/settings(?:\/([^/]+))?\/?$/);return match?normalizeSettingsPage(match[1]||'general-settings'):null}
function settingsPlaceholderRows(page){if(page==='agent')return[['Model',modelDisplay(selectedModel())],['Reasoning effort',reasoningLabel($('#effortSelect').value)],['Approval',selectedPermission().label],['Web search','Automatic']];return settingsPages[page]?.rows||[]}
function renderSettingsPlaceholder(page){const definition=settingsPages[page],title=$('#settingsPlaceholderTitle'),description=$('#settingsPlaceholderDescription'),rows=$('#settingsPlaceholderRows');title.textContent=t(definition.title);description.hidden=true;description.textContent='';rows.replaceChildren();for(const [label,value] of settingsPlaceholderRows(page)){const row=document.createElement('div');row.className='settings-row settings-readonly-row';const copy=document.createElement('span'),strong=document.createElement('strong'),status=document.createElement('span');strong.textContent=t(label);copy.append(strong);status.textContent=t(value);row.append(copy,status);rows.append(row)}}
function setSettingsPage(page='general-settings',{updateRoute=true}={}){const previous=$('#settingsContent').dataset.page;const selected=normalizeSettingsPage(page),contentPage=['general-settings','profile','keyboard-shortcuts'].includes(selected)?selected:'placeholder';for(const button of document.querySelectorAll('[data-settings-page]'))button.classList.toggle('active',button.dataset.settingsPage===selected);for(const content of document.querySelectorAll('[data-settings-content]'))content.hidden=content.dataset.settingsContent!==contentPage;if(contentPage==='placeholder')renderSettingsPlaceholder(selected);$('#settingsPageTitle').textContent=t(settingsPages[selected].title);$('#settingsContent').dataset.page=selected;if(previous!==selected)revealScene(document.querySelector(`[data-settings-content="${contentPage}"]`),'forward');$('#settingsContent')?.scrollTo({top:0});if(updateRoute&&settingsRoutePage())history.replaceState({...history.state,codexWebuiSettings:true},'',`/settings/${selected}`)}
function filterSettingsNavigation(query=''){const normalized=query.trim().toLocaleLowerCase(),clear=$('#clearSettingsSearch');let visible=0;if(clear)clear.hidden=!normalized;for(const group of document.querySelectorAll('[data-settings-group]')){let groupVisible=0;for(const button of group.querySelectorAll('[data-settings-page]')){const available=button.dataset.settingsAvailable!=='false',matches=!normalized||button.textContent.toLocaleLowerCase().includes(normalized);button.hidden=!available||!matches;if(!button.hidden){groupVisible++;visible++}}group.hidden=groupVisible===0}$('#settingsNavEmpty').hidden=visible!==0}
function clearSettingsSearch(){const input=$('#settingsSearch');input.value='';filterSettingsNavigation();input.focus()}
function showSettingsMobileNavigation(){const dialog=$('#settingsDialog');dialog.dataset.mobilePage='false';revealScene(dialog.querySelector('.settings-nav'),'back');requestAnimationFrame(()=>$('#settingsSearch').focus())}
function syncSettingsResponsiveLayout(){const mobile=matchMedia('(max-width:480px)').matches;if(mobile===settingsMobileLayout)return;settingsMobileLayout=mobile;const dialog=$('#settingsDialog');if(dialog.open)dialog.dataset.mobilePage=String(mobile)}
function hideSettings(){const dialog=$('#settingsDialog');if(dialog.open)dialog.close();document.body.classList.remove('settings-open')}
function closeSettings(){if(settingsRoutePage()){if(typeof history.state?.codexSettingsReturnPath==='string'){history.back();return}history.replaceState({},'','/');hideSettings();return}hideSettings()}
$('#closeSettingsNav').onclick=closeSettings;$('#settingsMobileBack').onclick=showSettingsMobileNavigation;for(const button of document.querySelectorAll('.settings-page .settings-mobile-back'))button.onclick=showSettingsMobileNavigation;$('#settingsSearch').oninput=event=>filterSettingsNavigation(event.currentTarget.value);$('#clearSettingsSearch').onclick=clearSettingsSearch;$('#settingsSearch').onkeydown=event=>{if(event.key==='Escape'&&event.currentTarget.value){event.preventDefault();clearSettingsSearch()}};addEventListener('resize',syncSettingsResponsiveLayout);addEventListener('popstate',()=>{const page=settingsRoutePage();if(page){showSettings(page,{updateRoute:false});return}hideSettings()});
function showSettings(page='general-settings',{updateRoute=true}={}){toggleAccountMenu(false);syncPermissionSettings();$('#settingsPermissionValue').textContent=t(selectedPermission().label);$('#settingsProjectValue').textContent=state.projectless?t('No project'):shortPath(state.active?.cwd||$('#projectPath').textContent);$('#settingsSearch').value='';filterSettingsNavigation();setSettingsPage(page,{updateRoute});const dialog=$('#settingsDialog'),mobile=matchMedia('(max-width:480px)').matches;settingsMobileLayout=mobile;dialog.dataset.mobilePage=String(mobile);if(!dialog.open)dialog.show();document.body.classList.add('settings-open');requestAnimationFrame(()=>{const target=mobile?dialog.querySelector('[data-settings-content]:not([hidden]) .settings-mobile-back'):document.querySelector('.settings-nav-back');target?.focus()})}
function openSettings(page='general-settings'){const selected=normalizeSettingsPage(page),current=settingsRoutePage();if(!current){history.pushState({codexWebuiSettings:true,codexSettingsReturnPath:location.pathname+location.search+location.hash},'',`/settings/${selected}`)}else if(current!==selected){history.replaceState({...history.state,codexWebuiSettings:true},'',`/settings/${selected}`)}showSettings(selected,{updateRoute:false})}
const reasoningLabels={none:'None',minimal:'Minimal',low:'Low',medium:'Medium',high:'High',xhigh:'Extra High',max:'Max',ultra:'Ultra'};
const threadModels = createThreadModelSettings();

function reasoningLabel(value){return t(reasoningLabels[value]||String(value||'Default'))}
function modelDisplay(model,stripPrefix=false){const value=String(model?.displayName||model?.model||state.selectedModel||t(state.active?'Default':'Select model')).trim();if(!stripPrefix)return value;return value.replace(/^GPT-/i,'').trim()||value}
function selectedModel(){return state.models.find(x=>x.model===state.selectedModel)}

function needsEffortSelection(id,submission=threadModels.capture(id)){
  return incompatibleThreadEffort(submission.params,threadModels.saved(id),state.models);
}
const effortSelectionMessage='The selected reasoning effort is unavailable for this model. Choose an available effort or use the thread setting.';
function showEffortSelection(){const id=state.active?.id;toast(t(effortSelectionMessage),5200);requestAnimationFrame(()=>{if(state.active?.id===id)openModelMenu()})}

function renderModels(){
  const id=state.active?.id;
  const draft=!id && selectModelState(state.models,localStorage.getItem('codex-webui-model'));
  const settings=id?threadModels.view(id):draft;
  state.selectedModel=settings.model||'';
  const catalog=selectedModel();
  let values=(catalog?.supportedReasoningEfforts||[]).map(x=>x.reasoningEffort).filter(Boolean);
  let value=settings.effort||'';
  const needsSelection=id&&needsEffortSelection(id);
  if(draft){
    if(!values.length)values=[draft.effort];
    const saved=localStorage.getItem('codex-webui-effort:'+draft.model);
    if(values.includes(saved))value=saved;
  }else if(needsSelection||(threadModels.changedModel(id)&&catalog&&values.length&&value&&!values.includes(value))){
    // The explicitly chosen model may not support the old effort. Do not send a replacement the user didn't choose.
    value='';
  }
  // Display a server model/effort even if this client doesn't have it in its catalog.
  if(!values.includes(value))values=[value,...values];
  const effort=$('#effortSelect');
  effort.replaceChildren(...values.map(item=>new Option(item||t('Default'),item,false,item===value)));
  if(needsSelection){effort.options[0].disabled=true;effort.options[0].textContent=t('Reselect effort')}
  syncModelLabel();
  if(!$('#modelMenu').hidden){
    if($('#modelMenu .model-menu-view-models'))renderModelSubmenu();else renderModelMenuMain();
  }
}
function chooseModel(model,keepOpen=false){
  if(state.active){
    const id=state.active.id;
    threadModels.edit(id,'model',model);
  }else localStorage.setItem('codex-webui-model',model);
  renderModels();if(keepOpen)renderModelMenuMain();else closeModelMenu();toast(`Model: ${modelDisplay(selectedModel())}`)
}
function syncModelLabel(){
  const model=selectedModel(), invalid=state.active?.id&&needsEffortSelection(state.active.id), button=$('#modelButton');
  $('#modelLabel').textContent=modelDisplay(model,true);
  $('#effortLabel').textContent=invalid?t('Reselect effort'):reasoningLabel($('#effortSelect').value);
  if(invalid){button.setAttribute('aria-invalid','true');button.title=t(effortSelectionMessage)}
  else{button.removeAttribute('aria-invalid');button.removeAttribute('title')}
}

function receiveThreadModelSettings(id,message,version){
  if(!id || (message?.thread?.id&&message.thread.id!==id))return;
  const fields=extractThreadModelSettings(message);
  if(!Object.keys(fields).length)return;
  threadModels.receive(id,fields,version);
  if(state.active?.id===id)renderModels();
}
async function refreshActiveThreadSettings(reconnect=false){
  const id=state.active?.id;
  if(!state.connected||!id)return;
  const version=threadModels.beginRequest(id);
  try{
    const reply=await rpc('thread/read',{threadId:id,includeTurns:false});
    receiveThreadModelSettings(id,reply,version);
    if(reconnect&&state.active?.id===id)void subscribeToLoadedThread(reply.thread);
  }catch{/* A transient read failure must not turn browser defaults into thread overrides. */}
}
function contextUsageValue(tokenUsage){const contextWindow=Number(tokenUsage?.modelContextWindow),totalTokens=Number(tokenUsage?.last?.totalTokens);if(!Number.isFinite(contextWindow)||contextWindow<=0||!Number.isFinite(totalTokens)||totalTokens<0)return null;const usedTokens=Math.min(totalTokens,contextWindow),percent=usedTokens/contextWindow*100;return Number.isFinite(percent)?{percent,usedTokens,contextWindow,remainingTokens:Math.max(contextWindow-usedTokens,0)}:null}
function renderContextUsage(){const indicator=$('#contextUsage'),usage=state.active?.id?contextUsageValue(state.tokenUsage.get(state.active.id)):null;if(!indicator)return;if(!usage){indicator.hidden=true;indicator.removeAttribute('data-tooltip');return}const percent=Math.max(0,Math.min(usage.percent,100)),rounded=Math.round(percent),remaining=Math.max(0,100-rounded),usedThousands=Math.round(usage.usedTokens/1000),windowThousands=Math.round(usage.contextWindow/1000),status=rounded>=50?`${rounded}% full`:`${rounded}% used (${remaining}% left)`;indicator.hidden=false;indicator.style.setProperty('--context-percent',String(percent));indicator.setAttribute('aria-label',`Context usage: ${rounded}%`);indicator.dataset.tooltip=`Context window:\n${status}\n${usedThousands}k / ${windowThousands}k tokens used`}
function menuTitle(text,back=false){return `<div class="model-menu-title-row">${back?`<button type="button" class="model-menu-back" id="modelMenuBack" aria-label="Back">${codexIcon('chevronLeft')}</button>`:''}<div class="model-menu-title">${escapeHtml(text)}</div></div>`}
function renderModelMenuMain(){const menu=$('#modelMenu'),model=selectedModel(),effort=$('#effortSelect');menu.innerHTML=`<div class="model-menu-view model-menu-view-main">${menuTitle('Reasoning')}<div class="model-menu-list" data-model-menu-efforts></div><div class="model-menu-separator"></div><button type="button" class="model-submenu-button" id="modelSubmenuButton"><span>Model</span><span class="model-submenu-value">${escapeHtml(modelDisplay(model))}</span>${codexIcon('chevronRight')}</button></div>`;const list=menu.querySelector('[data-model-menu-efforts]');for(const option of effort.options){if(option.disabled)continue;const button=document.createElement('button');button.type='button';button.className='model-effort-row';button.dataset.value=option.value;button.setAttribute('aria-checked',String(option.selected));button.innerHTML=`<span>${escapeHtml(reasoningLabel(option.value))}</span><span class="model-check">${option.selected?codexIcon('check'):''}</span>`;button.onclick=()=>chooseEffort(option.value);list.append(button)}
  if(state.active?.id&&needsEffortSelection(state.active.id)){
    const note=document.createElement('div');note.className='model-menu-title';note.textContent=t('Reselect effort');list.prepend(note);
    const inherit=document.createElement('button');inherit.type='button';inherit.className='model-effort-row';inherit.dataset.inheritEffort='true';inherit.textContent=t('Use thread setting');inherit.onclick=()=>{threadModels.edit(state.active.id,'effort',null);renderModels();closeModelMenu()};list.append(inherit);
  }
  menu.querySelector('#modelSubmenuButton').onclick=renderModelSubmenu}

function renderModelSubmenu(){const menu=$('#modelMenu');menu.innerHTML=`<div class="model-menu-view model-menu-view-models">${menuTitle('Model',true)}<div class="model-menu-list model-list"></div></div>`;menu.querySelector('#modelMenuBack').onclick=renderModelMenuMain;const list=menu.querySelector('.model-list');for(const model of state.models){const button=document.createElement('button');button.type='button';button.className='model-option';button.role='menuitemradio';button.dataset.model=model.model;button.setAttribute('aria-checked',String(model.model===state.selectedModel));button.innerHTML=`<span class="model-option-copy"><strong>${escapeHtml(modelDisplay(model))}</strong>${model.description?`<small>${escapeHtml(model.description)}</small>`:''}</span><span class="model-check">${model.model===state.selectedModel?codexIcon('check'):''}</span>`;button.onclick=()=>chooseModel(model.model);list.append(button)}}
function chooseEffort(value){
  if(!value||![...$('#effortSelect').options].some(option=>option.value===value))return;
  if(state.active)threadModels.edit(state.active.id,'effort',value);
  else localStorage.setItem('codex-webui-effort:'+state.selectedModel,value);
  renderModels();closeModelMenu();toast(`Reasoning: ${reasoningLabel(value)}`)
}
function openModelMenu(view='main'){if(view==='models')renderModelSubmenu();else renderModelMenuMain();$('#modelMenu').hidden=false;$('#modelButton').setAttribute('aria-expanded','true')}
function toggleModelMenu(){const menu=$('#modelMenu');if(menu.hidden)openModelMenu();else closeModelMenu()}
function closeModelMenu(){const menu=$('#modelMenu');menu.hidden=true;$('#modelButton').setAttribute('aria-expanded','false')}
const permissionModes={
  default:{kind:'legacy',label:'Ask for approval',description:'Always ask for permission before editing external files or using the internet',icon:'shield',approvalPolicy:'on-request',approvalsReviewer:'user',sandbox:'workspace-write'},
  'guardian-approvals':{kind:'legacy',label:'Approve for me',description:'Only ask for actions detected as potentially unsafe',icon:'shield',approvalPolicy:'on-request',approvalsReviewer:'auto_review',sandbox:'workspace-write'},
  'full-access':{kind:'legacy',label:'Full access',description:'Unrestricted access to the internet and any file on your computer',icon:'terminal',approvalPolicy:'never',approvalsReviewer:'user',sandbox:'danger-full-access'},
};
const PERMISSION_PROFILE_PREFIX='profile:';
const RESERVED_PERMISSION_PROFILE_IDS=new Set(['default','guardian-approvals','full-access','custom']);
function permissionProfileCwd(){if(state.projectless)return null;const path=state.active?.cwd||state.workspaceContext?.cwd||localStorage.getItem('codex-webui-project')||state.config.defaultCwd||null;return typeof path==='string'&&path.startsWith('~')?state.config.home+path.slice(1):path}
function permissionProfileId(mode=state.permissionMode){return String(mode||'').startsWith(PERMISSION_PROFILE_PREFIX)?String(mode).slice(PERMISSION_PROFILE_PREFIX.length):null}
function autoReviewSupported(){return state.account?.type==='chatgpt'}
function permissionModeDefinition(mode=state.permissionMode){if(permissionModes[mode])return{mode,...permissionModes[mode]};const profileId=permissionProfileId(mode),profile=profileId&&state.permissionProfiles.find(item=>item.id===profileId);return profile?{kind:'profile',mode,profileId,label:profile.id,description:profile.description||'Custom permission profile',icon:'file',allowed:profile.allowed!==false}:null}
function permissionModeAvailable(mode=state.permissionMode){const selected=permissionModeDefinition(mode);if(!selected||selected.allowed===false)return false;if(mode==='guardian-approvals')return autoReviewSupported();if(mode==='full-access')return state.permissionVisibility.fullAccess;return true}
function normalizePermissionMode(){if(permissionModeAvailable())return;state.permissionMode='default';localStorage.setItem('codex-webui-permission-mode','default')}
function selectedPermission(){normalizePermissionMode();return permissionModeDefinition()||{mode:'default',...permissionModes.default}}
function setPermissionProfiles(profiles=[]){const seen=new Set;state.permissionProfiles=(Array.isArray(profiles)?profiles:[]).flatMap(profile=>{if(!profile||typeof profile.id!=='string')return[];const id=profile.id.trim(),key=id.toLocaleLowerCase();if(!id||id.startsWith(':')||RESERVED_PERMISSION_PROFILE_IDS.has(key)||seen.has(key))return[];seen.add(key);return[{id,description:typeof profile.description==='string'?profile.description:'',allowed:profile.allowed!==false}]});normalizePermissionMode();syncPermissionControl()}
async function loadPermissionProfiles(){if(!state.connected)return;const requestId=permissionProfileRequestGate.next();try{const result=await rpc('permissionProfile/list',{cwd:permissionProfileCwd(),limit:100});if(permissionProfileRequestGate.isCurrent(requestId))setPermissionProfiles(result.data||[])}catch{if(permissionProfileRequestGate.isCurrent(requestId))setPermissionProfiles([])}}
function permissionThreadPolicy(){const selected=selectedPermission();if(selected.kind==='profile')return{permissions:selected.profileId};return{approvalPolicy:selected.approvalPolicy,approvalsReviewer:selected.approvalsReviewer,sandbox:selected.sandbox}}
function permissionTurnPolicy(cwd){const selected=selectedPermission();if(selected.kind==='profile')return{permissions:selected.profileId,approvalPolicy:null,approvalsReviewer:null};const sandboxPolicy=selected.sandbox==='danger-full-access'?{type:'dangerFullAccess'}:{type:'workspaceWrite',writableRoots:cwd?[cwd]:[],networkAccess:false,excludeTmpdirEnvVar:false,excludeSlashTmp:false};return{permissions:null,approvalPolicy:selected.approvalPolicy,approvalsReviewer:selected.approvalsReviewer,sandboxPolicy}}
function renderPermissionMenu(){const list=$('#permissionOptions');if(!list)return;list.innerHTML='';const modes=['default'];if(autoReviewSupported())modes.push('guardian-approvals');if(state.permissionVisibility.fullAccess)modes.push('full-access');for(const profile of state.permissionProfiles)modes.push(`${PERMISSION_PROFILE_PREFIX}${profile.id}`);for(const mode of modes){const option=permissionModeDefinition(mode);if(!option)continue;const checked=mode===state.permissionMode,button=document.createElement('button');button.type='button';button.className='permission-option';button.dataset.permissionMode=mode;button.role='menuitemradio';button.disabled=option.allowed===false;button.setAttribute('aria-checked',String(checked));const description=option.allowed===false?'Not allowed by managed settings':option.description;button.innerHTML=`<span class="permission-option-icon">${codexIcon(option.icon)}</span><span class="permission-option-copy"><strong>${escapeHtml(option.optionLabel||option.label)}</strong><small>${escapeHtml(description)}</small></span><span class="permission-option-check">${checked?codexIcon('check'):''}</span>`;button.onclick=()=>choosePermissionMode(mode);list.append(button)}}
function syncPermissionSettings(){const autoRow=$('#settingsAutoReviewRow'),autoToggle=$('#settingsAutoReviewToggle'),fullToggle=$('#settingsFullAccessToggle');if(autoRow)autoRow.hidden=true;if(autoToggle)autoToggle.checked=autoReviewSupported();if(fullToggle)fullToggle.checked=state.permissionVisibility.fullAccess;syncTaskNotifySettings()}
const TASK_NOTIFY_STORAGE_KEY='codex-webui-task-notify';
let taskNotifyPending = false, taskNotifyError = '';
const taskNotifyHints = {
  insecure: 'Open WebUI over HTTPS or localhost to use notifications.',
  unsupported: 'This browser does not support task notifications.',
  denied: 'Notifications are blocked. Allow them in your browser or system settings.',
  default: 'Turn on to ask your browser for notification permission.',
  granted: 'Show a browser notification when a task completes',
};
function taskNotifyPreferred() { return localStorage.getItem(TASK_NOTIFY_STORAGE_KEY) !== 'false'; }
function syncTaskNotifySettings() {
  const permission = taskNotificationPermission();
  const toggle = $('#settingsTaskNotifyToggle');
  toggle.checked = taskNotifyPreferred() && permission === 'granted';
  toggle.disabled = taskNotifyPending || !['default', 'granted'].includes(permission);
  let message = taskNotifyHints[permission];
  if (taskNotifyError && (permission === 'default' || toggle.checked)) message = taskNotifyError;
  if (taskNotifyPending) message = 'Waiting for browser permission…';
  $('#settingsTaskNotifyHelp').textContent = t(message);
}
async function setTaskNotifyEnabled(enabled) {
  if (taskNotifyPending) return;
  const permission = taskNotificationPermission();
  taskNotifyError = '';
  if (permission === 'granted') {
    localStorage.setItem(TASK_NOTIFY_STORAGE_KEY, String(enabled));
  } else if (enabled && permission === 'default' && navigator.userActivation?.isActive !== false) {
    taskNotifyPending = true;
    syncTaskNotifySettings();
    try {
      // This call must stay in the checkbox gesture, before any asynchronous work.
      await window.Notification.requestPermission();
      if (taskNotificationPermission() === 'granted') localStorage.setItem(TASK_NOTIFY_STORAGE_KEY, 'true');
    } catch {
      taskNotifyError = 'Could not request notification permission. Check your browser settings and try again.';
    } finally {
      taskNotifyPending = false;
    }
  }
  syncTaskNotifySettings();
}
function canNotifyTaskCompleted() {
  return taskNotifyPreferred() && taskNotificationPermission() === 'granted' && (document.hidden || !document.hasFocus());
}
async function maybeNotifyTaskCompleted(p) {
  if (!canNotifyTaskCompleted()) return;
  const title = t('Task completed');
  const thread = state.threads.find(x => x.id === p.threadId);
  try {
    if (await deliverTaskNotification(title, { body: thread?.name || title, tag: `codex-turn-${p.turn?.id || Date.now()}` }, canNotifyTaskCompleted)) {
      taskNotifyError = '';
    }
  } catch {
    taskNotifyError = 'Could not show a notification. Check browser or system notification settings.';
  }
  syncTaskNotifySettings();
}
function syncPermissionControl(){normalizePermissionMode();const selected=selectedPermission();$('#modeButton .control-label').textContent=t(state.planMode?'Plan mode':selected.label);$('#modeButton').classList.toggle('active',state.planMode||state.permissionMode!=='default');if($('#settingsPermissionValue'))$('#settingsPermissionValue').textContent=t(selected.label);syncPermissionSettings();renderPermissionMenu()}
function setPermissionMode(mode){if(!permissionModeAvailable(mode))return;const selected=permissionModeDefinition(mode);state.permissionMode=mode;localStorage.setItem('codex-webui-permission-mode',mode);syncPermissionControl();closePermissionMenu();toast(selected.label)}
function setPermissionVisibility(kind,enabled){state.permissionVisibility[kind]=Boolean(enabled);localStorage.setItem(kind==='autoReview'?'codex-webui-permission-auto-review':'codex-webui-permission-full-access',String(Boolean(enabled)));normalizePermissionMode();syncPermissionControl()}
function openPermissionMenu(){closeModelMenu();syncPermissionControl();$('#permissionMenu').hidden=false;$('#modeButton').setAttribute('aria-expanded','true')}
function closePermissionMenu(){const menu=$('#permissionMenu');menu.hidden=true;$('#modeButton').setAttribute('aria-expanded','false')}
function togglePermissionMenu(){if($('#permissionMenu').hidden)openPermissionMenu();else closePermissionMenu()}
function choosePermissionMode(mode){closePermissionMenu();if(mode==='full-access'&&state.permissionMode!=='full-access'){pendingFullAccessAction='select';const dialog=$('#fullAccessDialog');if(!dialog.open)dialog.showModal();return}setPermissionMode(mode)}
let folderListRequest=0;
async function loadFolders(path=folderBrowse.path){const list=$('#folderList'),request=++folderListRequest,finish=beginPending(list);list.innerHTML='<div class="list-state inline-pending">Loading folders…</div>';try{const response=await fetch(`/api/folders?path=${encodeURIComponent(path)}`),data=await response.json();if(request!==folderListRequest)return;if(!response.ok)throw new Error(data.error||'Cannot browse folder');folderBrowse={path:data.path,parent:data.parent,selected:data.path};$('#folderPathInput').value=data.path;$('#folderSelection').textContent=data.path;$('#folderConfirm').disabled=false;$('#folderUp').disabled=!data.parent;list.innerHTML='';for(const folder of data.folders){const b=document.createElement('button');b.type='button';b.className='folder-item';b.innerHTML=`${icons.file}<span>${escapeHtml(folder.name)}</span>`;b.ondblclick=()=>loadFolders(folder.path);b.onclick=()=>{folderBrowse.selected=folder.path;$('#folderSelection').textContent=folder.path;$('#folderConfirm').disabled=false;list.querySelectorAll('.folder-item').forEach(x=>x.classList.remove('selected'));b.classList.add('selected')};list.append(b)}if(!data.folders.length)list.innerHTML='<div class="list-state">No subfolders</div>'}catch(e){if(request===folderListRequest)list.innerHTML=`<div class="list-state">${escapeHtml(e.message)}</div>`}finally{finish()}}
function normalizeFolderPath(path){const raw=String(path||'').replace(/^~/,state.config.home),trimmed=raw.replace(/\/+$/,'');return trimmed||(raw.startsWith('/')?'/':'')}
function groupWorkspacePaths(groupKey){const paths=[];for(const thread of state.threads){if(sidebarProjectKey(thread)!==groupKey||!thread.cwd)continue;const p=normalizeFolderPath(thread.cwd);if(p&&!paths.includes(p))paths.push(p)}return paths}
function currentDraftWorkspacePath(){
  if(state.projectless&&!state.active?.cwd)return '';
  return normalizeFolderPath(state.active?.cwd||state.workspaceContext?.cwd||$('#projectPath').textContent);
}
function knownProjectEntries(){
  const groups=new Map;
  for(const thread of state.threads){
    const key=sidebarProjectKey(thread);if(key==='__tasks__'||!thread.cwd)continue;
    const path=normalizeFolderPath(thread.cwd);if(!path)continue;
    let group=groups.get(key);
    if(!group){if(groups.size>=40)continue;group={key,name:thread.sidebarProject?.name||sidebarProjectName(key),projectId:thread.sidebarProject?.id||thread.projectId||null,paths:[]};groups.set(key,group)}
    if(!group.projectId&&(thread.sidebarProject?.id||thread.projectId))group.projectId=thread.sidebarProject?.id||thread.projectId;
    if(!group.paths.includes(path))group.paths.push(path);
  }
  const entries=[];
  for(const group of groups.values()){
    if(group.paths.length===1){
      entries.push({key:group.key,groupKey:group.key,name:group.name,projectName:group.name,path:group.paths[0],projectId:group.projectId,explicitWorktree:false});
    }else{
      for(const path of group.paths){
        const folderName=path.split('/').filter(Boolean).at(-1)||path;
        entries.push({key:group.key+'@'+path,groupKey:group.key,name:`${group.name} · ${folderName}`,projectName:group.name,path,projectId:group.projectId,explicitWorktree:true});
      }
    }
  }
  return entries;
}
function renderFolderKnownProjects(){
  const container=$('#folderKnownProjects'),entries=knownProjectEntries(),currentPath=currentDraftWorkspacePath();
  container.replaceChildren();
  container.hidden=!entries.length;
  $('#projectlessOption').classList.toggle('selected',state.projectless);
  if(!entries.length)return;
  const title=document.createElement('div');title.className='folder-known-projects-title';title.textContent=t('Known projects');container.append(title);
  for(const entry of entries){
    const button=document.createElement('button');button.type='button';button.className='folder-known-project'+(entry.path===currentPath||(!entry.explicitWorktree&&currentSidebarProjectKey()===entry.groupKey)?' selected':'');button.dataset.projectKey=entry.key;button.dataset.groupKey=entry.groupKey;
    button.title=shortPath(entry.path);
    button.innerHTML=`${codexIcon('folderOpen')}<span class="folder-known-project-copy"><strong>${escapeHtml(entry.name)}</strong><small>${escapeHtml(shortPath(entry.path))}</small></span><span class="folder-known-project-check icon-slot">${codexIcon('check')}</span>`;
    button.onclick=()=>chooseKnownProject(entry);
    container.append(button);
  }
}
function chooseKnownProject(entry){if(!allowComposerNavigation())return;let targetPath=entry.path;const currentPath=currentDraftWorkspacePath();if(!entry.explicitWorktree&&currentPath&&currentSidebarProjectKey()===entry.groupKey)targetPath=currentPath;setWorkspace(targetPath,{projectId:entry.projectId||null,name:entry.projectName||entry.name});$('#folderDialog').close();startNewTask()}
function openFolderPicker(){const dialog=$('#folderDialog');folderBrowse.selected=null;dialog.showModal();renderFolderKnownProjects();loadFolders(state.projectless?(state.config.defaultCwd||'~/projects'):($('#projectPath').textContent||'~/projects'))}
async function syncWorkspaceContext(path){const requestId=workspaceContextRequestGate.next();try{const response=await fetch(`/api/workspace/context?cwd=${encodeURIComponent(path)}`,{cache:'no-store'}),context=await response.json();if(!response.ok)throw new Error(context.error||'Workspace context unavailable');if(!workspaceContextRequestGate.isCurrent(requestId)||state.projectless)return;state.workspaceContext=context;if(!state.active)showEmpty()}catch{if(workspaceContextRequestGate.isCurrent(requestId)&&!state.projectless){state.workspaceContext={cwd:path,project:path.split('/').filter(Boolean).at(-1)||path,environment:'Local',branch:'No branch'};if(!state.active)showEmpty()}}}
function syncProjectControl(){const button=$('#composerProjectButton'),label=$('#composerProjectLabel');button.hidden=Boolean(state.active);label.textContent=state.projectless?'Tasks':($('#projectName').textContent||'Project')}
function refreshComposerPlaceholder(){const followUpType=state.active?(state.active.source==='cloud'?'cloud':'local'):undefined;$('#prompt').placeholder=resolveComposerPlaceholder({followUpType,composerMode:state.composerMode,cloudStartingState:state.cloudStartingState,isBackgroundSubagentsPanelVisible:state.backgroundAgentsVisible,isGoalModeActive:state.goalMode,isPlanModeActive:state.planMode,placeholderText:state.placeholderText,isHome:!state.active})}
function setWorkspace(path,options={}){const name=options.name||path.split('/').filter(Boolean).at(-1)||path,resolved=path.replace(/^~/,state.config.home);workspaceContextRequestGate.next();state.projectless=false;state.draftProjectId=options.projectId||null;state.workspaceContext={cwd:resolved,project:name,environment:'Local',branch:null};$('#projectPath').textContent=shortPath(path);$('#projectName').textContent=name;localStorage.setItem('codex-webui-project',path);syncProjectControl();if(!state.active)showEmpty();if(!$('#summaryPanel').hidden)syncSummaryPanel();syncWorkspaceContext(resolved);if(state.connected)loadPermissionProfiles();renderSideFiles()}
function setProjectless(){workspaceContextRequestGate.next();state.projectless=true;state.draftProjectId=null;state.workspaceContext=null;$('#projectPath').textContent='~';$('#projectName').textContent=t('Tasks');localStorage.setItem('codex-webui-project','~');syncProjectControl();if(!state.active){$('#threadPath').textContent='';showEmpty()}if(!$('#summaryPanel').hidden)syncSummaryPanel();if(state.connected)loadPermissionProfiles();renderSideFiles()}
function resetReviewState(){state.turnDiffs.clear();state.activeReview=null;reviewPatchState='undo';reviewTabDismissed=false;closeSidePanelTab('review');renderChanges()}
function clearConversationRuntime(){
  stopHistoryAnchor();
  clearHistoryControls();
  historyScrollTop=0;
  readingHistory=false;
  for(const animation of state.motion.values())animation?.destroy?.();state.items.clear();state.turns.clear();state.activities.clear();state.activityItems.clear();state.sideTasks.clear();state.dividers.clear();state.motion.clear();state.requestCards.clear();renderSideTasks()}
function rememberActiveThread(id){if(id)localStorage.setItem(ACTIVE_THREAD_STORAGE_KEY,String(id));else localStorage.removeItem(ACTIVE_THREAD_STORAGE_KEY)}
function startNewTask(){
  if(!allowComposerNavigation())return;
  const wasReading=Boolean(state.active||$('#conversation').getAttribute('aria-busy')==='true');
  setMobileSidebarOpen(false);
  resetActiveThreadSync();beginComposerDraft();setActiveTurnId('');rememberActiveThread(null);state.active=null;renderModels();state.composerMentions=[];state.turnWindow=null;clearConversationRuntime();state.changes.clear();resetReviewState();closeComposerAutocomplete();$('#threadTitle').textContent=t('New task');$('#threadParentLink').hidden=true;$('#threadHeadingSep').hidden=true;$('#threadPath').textContent=state.projectless?'':$('#projectPath').textContent;$('#prompt').value='';setPlanMode(false);syncProjectControl();renderContextTray();renderContextUsage();resizePrompt();if(!$('#summaryPanel').hidden)syncSummaryPanel();showEmpty();if(wasReading)revealScene($('#conversation'),'back');renderThreads();renderSideFiles();$('#prompt').focus()
}
function startNewTaskInGroup(group){
  if(!allowComposerNavigation())return;
  if(group.key==='__tasks__'){setProjectless();startNewTask();return}
  const paths=groupWorkspacePaths(group.key);
  const currentPath=currentDraftWorkspacePath();
  const belongs=Boolean(currentPath&&paths.includes(currentPath));
  let targetPath='';
  if(belongs)targetPath=currentPath;
  else if(paths.length===1)targetPath=paths[0];
  else if(paths.length>1){
    openFolderPicker();
    const first=document.querySelector(`#folderKnownProjects [data-group-key="${CSS.escape(group.key)}"]`);
    if(first){first.scrollIntoView({block:'nearest'});first.focus({preventScroll:true})}
    toast(t('Choose a worktree for {name}',{name:group.name||sidebarProjectName(group.key)}));
    return;
  }
  if(!targetPath)return;
  setWorkspace(targetPath,{projectId:group.projectId||null,name:group.name||sidebarProjectName(group.key)});
  startNewTask();
}
function useSelectedFolder(){if(!allowComposerNavigation()||!folderBrowse.selected)return;setWorkspace(folderBrowse.selected);$('#folderDialog').close();startNewTask()}
function useProjectless(){if(!allowComposerNavigation())return;setProjectless();$('#folderDialog').close();startNewTask()}
function titleOf(t){const clean=v=>typeof v==='string'?v.replace(/\s+/g,' ').trim():'';return(clean(t?.name)||clean(t?.preview)||clean(t?.titleFallback)||'Untitled task').slice(0,110)}
function mergeThreadSummary(base={},patch={}){
  const merged={...base,...patch};
  if(typeof patch.name!=='string'||!patch.name.trim())merged.name=base.name??null;
  if(typeof patch.preview!=='string'||!patch.preview.trim())merged.preview=base.preview??'';
  if(patch.titleFallback===undefined)merged.titleFallback=base.titleFallback;
  return merged;
}
function cacheThreadSummary(thread){
  if(!thread?.id)return;
  const {turns,...summary}=thread,prev=state.threadSummaries.get(thread.id);
  state.threadSummaries.set(thread.id,prev?mergeThreadSummary(prev,summary):summary);
}
function parentSummaryFor(parentId,fallbackSummary){
  const cached=state.threadSummaries.get(parentId),base=fallbackSummary?.id===parentId?fallbackSummary:null,validCached=cached?.id===parentId?cached:null;
  let summary=validCached?(base?mergeThreadSummary(base,validCached):validCached):base;
  const listed=state.threads.find(x=>x.id===parentId);
  if(listed)summary=summary?mergeThreadSummary(summary,listed):listed;
  return summary;
}
function shortPath(path=''){const home=state.config.home;return home&&path.startsWith(home)?'~'+path.slice(home.length):path}
function withSidebarProject(thread){
  if(!thread.projectId&&(thread.projectless||thread.workspaceKind==='projectless'))return {...thread,sidebarProject:undefined};
  if(thread.sidebarProject)return thread;
  const match=state.threads.find(item=>item.sidebarProject&&(thread.projectId
    ? item.sidebarProject.id===thread.projectId
    : thread.cwd&&!item.projectId&&item.cwd===thread.cwd));
  return match?{...thread,sidebarProject:match.sidebarProject}:thread;
}
function addStartedThread(thread){
  const index=state.threads.findIndex(item=>item.id===thread.id);
  const existing=index<0?null:state.threads.splice(index,1)[0];
  const started=withSidebarProject({...existing,...thread});
  state.threads.unshift(started);
  cacheThreadSummary(started);
  threadListSignature='';
  return started;
}
function sidebarProjectKey(thread={}){
  if(thread.sidebarProject)return 'project:'+thread.sidebarProject.id;
  return thread.projectless||thread.workspaceKind==='projectless'||!thread.cwd?'__tasks__':String(thread.cwd).replace(/\/+$/,'')}
function sidebarProjectName(key){if(key==='__tasks__')return'Tasks';if(key===state.config.home)return'Home';return key.split('/').filter(Boolean).at(-1)||key}
function currentSidebarProjectKey(){
  if(state.active)return sidebarProjectKey(state.active);
  if(state.projectless)return '__tasks__';
  if(state.draftProjectId)return 'project:'+state.draftProjectId;
  const cwd=String(state.workspaceContext?.cwd||$('#projectPath').textContent||'').replace(/^~/,state.config.home).replace(/\/+$/,'');
  const current=state.threads.find(thread=>thread.cwd===cwd&&thread.sidebarProject);
  return current?sidebarProjectKey(current):cwd;
}
function saveSidebarProjectExpansion(){localStorage.setItem(SIDEBAR_PROJECT_EXPANSION_KEY,JSON.stringify(sidebarProjectExpansion))}
const THREAD_TITLE_ICON='<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9.9 15.5A2 2 0 0 0 8.5 14.1L2.4 12.5a.5.5 0 0 1 0-1L8.5 9.9A2 2 0 0 0 9.9 8.5l1.6-6.1a.5.5 0 0 1 1 0l1.6 6.1a2 2 0 0 0 1.4 1.4l6.1 1.6a.5.5 0 0 1 0 1l-6.1 1.6a2 2 0 0 0-1.4 1.4l-1.6 6.1a.5.5 0 0 1-1 0z"/><path d="M20 3v4"/><path d="M22 5h-4"/></svg>';
async function regenerateThreadTitle(thread){
  if(!thread?.id)return;
  const selector=`.thread-item[data-id="${CSS.escape(thread.id)}"] .thread-title-btn`;
  const current=document.querySelector(selector);
  if(current?.dataset.busy==='true')return;
  if(current){current.dataset.busy='true';current.disabled=true;current.classList.add('loading');current.innerHTML=codexIcon('loaderCircle')}
  try{
    const response=await fetch('/api/threads/title',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({threadId:thread.id})});
    const data=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(data.error||t('Could not generate title'));
    const target=state.threads.find(item=>item.id===thread.id);if(target)target.name=data.name;
    thread.name=data.name;
    cacheThreadSummary({id:thread.id,name:data.name});
    if(state.active?.id===thread.id){state.active={...state.active,name:data.name};renderHeader()}
    threadListSignature='';
    renderThreads();
  }catch(error){
    toast(error.message||t('Could not generate title'),3600);
    const button=document.querySelector(selector);
    if(button){button.dataset.busy='false';button.disabled=false;button.classList.remove('loading');button.innerHTML=THREAD_TITLE_ICON}
  }
}
async function deleteThread(thread){
  if(!thread?.id)return;
  if(thread.id===state.active?.id&&!allowComposerNavigation())return;
  const title=titleOf(thread);
  if(!confirm(t('Delete “{title}”? This permanently deletes the thread and its descendants.',{title})))return;
  try{
    await rpc('thread/delete',{threadId:thread.id});
    const wasActive=state.active?.id===thread.id;
    state.threads=state.threads.filter(item=>item.id!==thread.id);
    await refreshThreadList();
    if(wasActive)startNewTask();else renderThreads();
    toast(t('Thread deleted'));
  }catch(error){console.error('Could not delete thread',error);toast(t('Could not delete thread'))}
}
function syncThreadWorkingRow(row,status){
  if(!row)return;
  const waiting=status?.activeFlags?.some(flag=>flag==='waitingOnApproval'||flag==='waitingOnUserInput');
  const working=status?.type==='active'&&!waiting;
  row.querySelector('.thread-working-spinner').hidden=!working;
  if(working)row.setAttribute('aria-description',t('Working'));
  else row.removeAttribute('aria-description');
}
function updateSidebarThreadActivity(method,params){
  const threadId=params.threadId||state.active?.id;
  if(!threadId)return;
  const turnId=params.turn?.id;
  let status=params.status;
  if(method==='turn/started'){
    if(turnId)sidebarActiveTurns.set(threadId,turnId);
    status={type:'active'};
  }else if(method==='turn/completed'){
    const active=sidebarActiveTurns.get(threadId);
    if(turnId&&active&&turnId!==active)return;
    sidebarActiveTurns.delete(threadId);
    status={type:'idle'};
  }else if(status?.type!=='active'){
    sidebarActiveTurns.delete(threadId);
  }
  if(!status)return;
  const index=state.threads.findIndex(item=>item.id===threadId);
  if(index>=0)state.threads[index]={...state.threads[index],status};
  syncThreadWorkingRow(document.querySelector(`.thread-item[data-id="${CSS.escape(threadId)}"]`),status);
  threadListSignature='';
}
function renderThreads(){
  const list=$('#threadList'),q=$('#threadSearch').value.trim().toLowerCase(),groups=new Map;
  const focused=list.contains(document.activeElement)?document.activeElement:null;
  const rowId=focused?.closest('.thread-item')?.dataset.id,focusButtonClass=focused?.classList.contains('thread-delete')?'.thread-delete':focused?.classList.contains('thread-title-btn')?'.thread-title-btn':'',wasGroupNew=focused?.classList.contains('sidebar-project-new');
  const groupKey=focused?.closest('[data-project]')?.dataset.project;
  list.innerHTML='';
  for(const thread of state.threads){if(q&&!titleOf(thread).toLowerCase().includes(q)&&!thread.cwd?.toLowerCase().includes(q)&&!thread.sidebarProject?.name?.toLowerCase().includes(q))continue;const key=sidebarProjectKey(thread),group=groups.get(key)||{key,name:thread.sidebarProject?.name,projectId:thread.sidebarProject?.id||thread.projectId||null,cwd:thread.cwd||null,paths:[],threads:[],recency:0};if(!group.name&&thread.sidebarProject?.name)group.name=thread.sidebarProject.name;if(!group.projectId&&(thread.sidebarProject?.id||thread.projectId))group.projectId=thread.sidebarProject?.id||thread.projectId;if(!group.cwd&&thread.cwd)group.cwd=thread.cwd;if(thread.cwd){const cleanPath=String(thread.cwd).replace(/\/+$/,'');if(cleanPath&&!group.paths.includes(cleanPath))group.paths.push(cleanPath)}group.threads.push(thread);group.recency=Math.max(group.recency,Number(thread.recencyAt||thread.updatedAt)||0);groups.set(key,group)}
  const currentKey=currentSidebarProjectKey(),ordered=[...groups.values()].sort((a,b)=>(a.key===currentKey?-1:b.key===currentKey?1:b.recency-a.recency));
  for(const group of ordered){const containsActive=group.threads.some(thread=>thread.id===state.active?.id),expanded=Boolean(q)||(Object.hasOwn(sidebarProjectExpansion,group.key)?sidebarProjectExpansion[group.key]:containsActive||group.key===currentKey),section=document.createElement('section');section.className='sidebar-project-group';section.dataset.project=group.key;const heading=document.createElement('button');heading.type='button';heading.className='sidebar-project-row';heading.setAttribute('aria-expanded',String(expanded));heading.title=group.name||(group.key==='__tasks__'?t('Tasks'):shortPath(group.key));heading.innerHTML=`${codexIcon(group.key==='__tasks__'?'messageSquare':'folderOpen')}<span>${escapeHtml(group.name||sidebarProjectName(group.key))}</span>${codexIcon('chevronRight','sidebar-project-chevron')}`;section.append(heading);const threads=document.createElement('div');threads.className='sidebar-project-threads'+(expanded?' expanded':'');threads.setAttribute('aria-hidden',String(!expanded));threads.style.setProperty('--sidebar-thread-count',String(group.threads.length));heading.onclick=()=>{const next=heading.getAttribute('aria-expanded')!=='true';sidebarProjectExpansion[group.key]=next;saveSidebarProjectExpansion();heading.setAttribute('aria-expanded',String(next));threads.setAttribute('aria-hidden',String(!next));threads.classList.toggle('expanded',next)};const groupName=group.name||sidebarProjectName(group.key),newChat=document.createElement('button');newChat.type='button';newChat.className='sidebar-project-new';newChat.title=t('New chat in {name}',{name:groupName});newChat.setAttribute('aria-label',t('New chat in {name}',{name:groupName}));newChat.innerHTML=codexIcon('plus');newChat.onclick=event=>{event.stopPropagation();startNewTaskInGroup(group)};section.append(newChat);for(const thread of group.threads){const row=document.createElement('div');row.className='thread-item'+(state.active?.id===thread.id?' active':'');row.dataset.id=thread.id;row.title=[titleOf(thread),shortPath(thread.cwd)].filter(Boolean).join(' — ');row.setAttribute('role','button');row.tabIndex=0;const name=document.createElement('span');name.className='thread-name';name.textContent=titleOf(thread);const meta=document.createElement('span');meta.className='thread-meta';const time=document.createElement('time');time.textContent=formatAge(thread.recencyAt||thread.updatedAt);meta.append(time);const remove=document.createElement('button');remove.type='button';remove.className='thread-delete';remove.title=t('Delete thread');remove.setAttribute('aria-label',t('Delete thread “{title}”',{title:titleOf(thread)}));remove.innerHTML=codexIcon('trash');remove.onkeydown=event=>event.stopPropagation();remove.onclick=event=>{event.stopPropagation();deleteThread(thread)};const titleBtn=document.createElement('button');titleBtn.type='button';titleBtn.className='thread-title-btn';titleBtn.title=thread.name?t('Regenerate title'):t('Generate title');titleBtn.setAttribute('aria-label',titleBtn.title);titleBtn.innerHTML=THREAD_TITLE_ICON;titleBtn.onkeydown=event=>event.stopPropagation();titleBtn.onclick=event=>{event.stopPropagation();regenerateThreadTitle(thread)};const spinner=document.createElement('span');spinner.className='turn-working-spinner thread-working-spinner';spinner.setAttribute('aria-hidden','true');row.append(spinner,name,meta,titleBtn,remove);syncThreadWorkingRow(row,thread.status);const open=()=>{openThread(thread.id)};row.onclick=event=>{if(event.target.closest('button'))return;open()};row.onkeydown=event=>{if(event.target.closest('button'))return;if(event.key==='Enter'||event.key===' '){event.preventDefault();open()}};threads.append(row)}section.append(threads);list.append(section)}
  if(!list.children.length)list.innerHTML='<div class="list-state">No matching tasks</div>';
  // List refresh and the navigation paint replace rows. Keep keyboard focus on its logical target.
  const restore=rowId?list.querySelector(`.thread-item[data-id="${CSS.escape(rowId)}"]${focusButtonClass?' '+focusButtonClass:''}`):
    groupKey?list.querySelector(`[data-project="${CSS.escape(groupKey)}"] > ${wasGroupNew?'.sidebar-project-new':'.sidebar-project-row'}`):null;
  restore?.focus({preventScroll:true});
}
const pendingThreadSubscriptions = new Set();
async function subscribeToLoadedThread(thread) {
  if (!thread?.id || !['idle', 'active'].includes(thread.status?.type)
      || pendingThreadSubscriptions.has(thread.id)) return;
  pendingThreadSubscriptions.add(thread.id);
  const settingsVersion=threadModels.beginRequest(thread.id);
  try {
    // Subscribe to the existing server-side thread so pending desktop
    // approval requests reach the browser without starting a second writer.
    const reply=await rpc('thread/resume', {threadId: thread.id, excludeTurns: true});
    receiveThreadModelSettings(thread.id,reply,settingsVersion);
  } catch (error) {
    console.warn('Could not subscribe to the loaded Codex thread', error.message);
  } finally {
    pendingThreadSubscriptions.delete(thread.id);
  }
}
function conversationNotice(message, kind) {
  const node=document.createElement('div');
  node.className='list-state conversation-loading conversation-notice';
  node.dataset.notice=kind;
  node.setAttribute('role','status');
  const label=document.createElement('span');
  label.dataset.i18nUi='';
  label.textContent=message;
  if(kind==='pending'){
    const shape=document.createElement('span');
    shape.className='conversation-skeleton';
    shape.setAttribute('aria-hidden','true');
    shape.innerHTML='<i></i><i></i><i></i>';
    node.append(shape);
  }
  node.append(label);
  return node;
}
function finishConversationRead() {
  const root=$('#conversation');
  endPending(root);
  root.querySelector(':scope > [data-notice=pending]')?.remove();
  $('#threadReadHint').hidden=true;
}
function prepareThread(summary) {
  beginComposerDraft();
  setActiveTurnId('');
  state.active=summary;
  threadModels.receive(summary.id,extractThreadModelSettings(summary),0);
  renderModels();
  state.composerMentions=[];
  state.turnWindow=null;
  clearConversationRuntime();
  state.changes.clear();
  resetReviewState();
  closeComposerAutocomplete();
  renderContextTray();
  renderContextUsage();
  $('#conversation').replaceChildren();
}
function paintReadHistory(thread,root){
  // When a live update beats the snapshot, keep its DOM, latest text and approvals.
  // Fill missing history, then put historical turns before newer, live-only turns.
  const alreadyLive=root.querySelector('.turn')?new Set(state.items.keys()):null;
  for(const turn of thread.turns||[])renderTurn(turn,root,alreadyLive);
  if(alreadyLive){
    const order=new Map((thread.turns||[]).map((turn,index)=>[turn.id,index]));
    const rank=node=>order.get(node.dataset.userTurnId||node.dataset.turnId)??Infinity;
    const nodes=[...root.children],sorted=[...nodes].sort((a,b)=>rank(a)-rank(b));
    let cursor=root.firstElementChild;
    for(const node of sorted){if(node===cursor)cursor=cursor.nextElementSibling;else root.insertBefore(node,cursor)}
  }
  if(!root.children.length)root.append(conversationNotice('No conversation history loaded. Send a message to continue.','empty'));
  if(!alreadyLive)syncTurnRuntime(thread.turns?.at(-1));
}

async function historyPage(threadId, cursor = null) {
  const page = await rpc('thread/turns/list', {
    threadId, cursor, limit: DEFAULT_TURN_PAGE_SIZE, sortDirection: 'desc', itemsView: 'full'
  });
  if (!Array.isArray(page.data) || (page.nextCursor && page.nextCursor === cursor)) {
    throw new Error('Invalid conversation page');
  }
  return { turns: page.data.slice().reverse(), nextCursor: page.nextCursor };
}

async function readOpeningPage(threadId) {
  const [metadata, page] = await Promise.all([
    rpc('thread/read', {threadId, includeTurns: false}),
    historyPage(threadId).catch(error => {
      if (error.silentTransportSwitch) throw error;
      return null;
    })
  ]);
  if (!page?.turns.length && metadata.thread.turns?.length) return metadata;
  if (!page) return rpc('thread/read', {threadId, includeTurns: true});
  return {...metadata,thread: {...metadata.thread, turns: page.turns}, nextCursor: page.nextCursor};
}

function addHistoryControl(threadId, cursor) {
  if (!cursor) return;
  const button = document.createElement('button');
  button.className = 'load-older';
  button.type = 'button';
  const history = {threadId, cursor, button, controls: [button], retryRequired: false};
  state.turnWindow = history;
  $('#conversation').prepend(button);
  for (const target of ['#changeList', '#sideTaskList', '#summarySideTasks']) {
    const notice = document.createElement('div');
    notice.className = 'history-scope';
    notice.innerHTML = '<span>Only loaded messages are included.</span><button type="button"></button>';
    history.controls.push(notice.querySelector('button'));
    $(target).before(notice);
  }
  for (const control of history.controls) control.onclick = () => loadOlderTurns(history);
  setHistoryLoading(history, false);
}

function setHistoryLoading(history, loading) {
  for (const control of history.controls) {
    control.disabled = loading;
    control.textContent = loading ? 'Loading earlier messages…' : 'Load earlier messages';
  }
}

function clearHistoryControls() {
  document.querySelectorAll('.history-scope').forEach(node => node.remove());
}

let historyAnchor = null;
function stopHistoryAnchor() {
  historyAnchor?.observer.disconnect();
  historyAnchor = null;
}

function preserveHistoryAnchor(root, anchor, images) {
  if (historyAnchor && root.scrollTop === historyAnchor.scrollTop) {
    for (const image of images) historyAnchor.observer.observe(image);
    return historyAnchor.restore;
  }
  stopHistoryAnchor();
  if (!anchor) return;
  const offset = () => anchor.getBoundingClientRect().top - root.getBoundingClientRect().top;
  const top = offset();
  const restore = () => {
    root.scrollTop += offset() - top;
    if (historyAnchor) historyAnchor.scrollTop = root.scrollTop;
  };
  if (images.length) {
    const observer = new ResizeObserver(() => {
      if (historyAnchor?.observer === observer && root.scrollTop === historyAnchor.scrollTop) restore();
    });
    historyAnchor = {observer, restore, scrollTop: root.scrollTop};
    for (const image of images) observer.observe(image);
  }
  return restore;
}

function prependHistory(turns, history, nextCursor) {
  const {button} = history;
  const root = $('#conversation'), anchor = button.nextElementSibling;
  const staging = document.createElement('div');
  staging.hidden = true;
  root.prepend(staging);
  const review = state.activeReview, newerReviews = state.turnDiffs;
  state.turnDiffs = new Map();
  const changes = new Map(state.changes), newerTasks = state.sideTasks;
  state.sideTasks = new Map();
  try {
    for (const turn of turns) renderTurn(turn, staging);
    const restore = preserveHistoryAnchor(root, anchor, staging.querySelectorAll('img'));
    button.after(...staging.childNodes);
    state.active.turns.unshift(...turns);
    history.cursor = nextCursor;
    if (!nextCursor) {
      button.remove();
      clearHistoryControls();
      state.turnWindow = null;
    }
    restore?.();
  } finally {
    staging.remove();
    for (const [path, change] of changes) state.changes.set(path, change);
    for (const [id, newer] of newerTasks) {
      const task = state.sideTasks.get(id);
      if (!task) state.sideTasks.set(id, newer);
      else {
        for (const [key, value] of Object.entries(newer)) {
          if (value !== '' && value != null) task[key] = value;
        }
      }
    }
    if (newerTasks.size) renderSideTasks();
    for (const [id, diff] of newerReviews) state.turnDiffs.set(id, diff);
    if (review) state.activeReview = review;
    renderChanges();
  }
}

async function loadOlderTurns(history) {
  const {threadId, cursor, button} = history;
  const current = () => state.turnWindow === history && threadId === state.active?.id;
  if (button.disabled || !current()) return;
  setHistoryLoading(history, true);
  try {
    const page = await historyPage(threadId, cursor);
    if (!current()) return;
    const known = new Set(state.active.turns.map(turn => turn.id));
    const older = page.turns.filter(turn => !known.has(turn.id) && !state.turns.has(turn.id));
    prependHistory(older, history, page.nextCursor);
    history.retryRequired = false;
  } catch (error) {
    if (!current()) return;
    history.retryRequired = true;
    if (!error.silentTransportSwitch) toast(t('Could not load earlier messages'));
  } finally {
    setHistoryLoading(history, false);
  }
}

let historyScrollTop = 0, readingHistory = false;
function nearConversationBottom(root) {
  return root.scrollHeight - root.scrollTop - root.clientHeight < 80;
}

function resumeFollowingBeforeUpdate() {
  if (readingHistory && nearConversationBottom($('#conversation'))) readingHistory = false;
}

$('#conversation').addEventListener('scroll', event => {
  const root = event.currentTarget, top = root.scrollTop;
  if (historyAnchor && top !== historyAnchor.scrollTop) stopHistoryAnchor();
  if (nearConversationBottom(root)) readingHistory = false;
  else if (top < historyScrollTop) readingHistory = true;
  const history = state.turnWindow;
  if (top < historyScrollTop && top < 240 && history && !history.retryRequired) void loadOlderTurns(history);
  historyScrollTop = top;
}, {passive: true});

async function openThread(id,fallbackSummary=null,options={}){
  if(!allowComposerNavigation())return false;
  finishConversationRead();
  const navigationRequest=threadNavigationRequestGate.next();
  const settingsVersion=threadModels.beginRequest(id);
  setMobileSidebarOpen(false);
  const listedSummary=state.threads.find(x=>x.id===id),summary=listedSummary?mergeThreadSummary(fallbackSummary||{},listedSummary):fallbackSummary;
  const deferred=Boolean(fallbackSummary&&!listedSummary),provisional=Boolean(!deferred&&summary);
  const root=$('#conversation');
  if(options.fromSideTask&&options.parentId&&options.parentId!==id)state.threadParents.set(id,{parentId:options.parentId,parentSummary:options.parentSummary||null});
  if(!deferred){
    resetActiveThreadSync();
    rememberActiveThread(id);
    if(provisional){prepareThread(summary);renderHeader();renderThreads()}
    else {beginComposerDraft();setActiveTurnId('')}
  }
  const generation=activeThreadSyncGeneration;
  const isCurrent=()=>generation===activeThreadSyncGeneration&&threadNavigationRequestGate.isCurrent(navigationRequest);
  beginPending(root,()=>{
    // This timer may add a hint, never erase live messages, optimistic input or approvals.
    if(!provisional||root.childElementCount){$('#threadReadHint').hidden=false;return}
    root.append(conversationNotice('Loading conversation…','pending'));
  });
  try{
    const result=await readOpeningPage(id);
    if(!isCurrent())return false;
    const latest=state.threads.find(item=>item.id===id);
    const base=latest?mergeThreadSummary(summary||{},latest):(summary||{});
    const thread=withSidebarProject(mergeThreadSummary(base,result.thread||{}));
    const rawParentId=result.thread?.parentThreadId,readParentId=typeof rawParentId==='string'&&rawParentId.trim()?rawParentId.trim():null;
    const existingRel=state.threadParents.get(thread.id);
    const resolvedParentId=readParentId||(options.fromSideTask?options.parentId:null)||existingRel?.parentId||null;
    if(resolvedParentId&&resolvedParentId!==thread.id)state.threadParents.set(thread.id,{parentId:resolvedParentId,parentSummary:options.parentSummary||(resolvedParentId===existingRel?.parentId?existingRel.parentSummary:null)||state.threadSummaries.get(resolvedParentId)||null});
    else state.threadParents.delete(thread.id);
    cacheThreadSummary(thread);
    if(latest&&latest!==listedSummary){
      thread.sidebarProject=latest.sidebarProject;
      thread.projectId=latest.projectId;
    }
    resetActiveThreadSync();
    if(!provisional)prepareThread(thread);
    state.active=thread;
    receiveThreadModelSettings(id,result,settingsVersion);
    rememberActiveThread(thread.id);
    renderHeader();
    renderThreads();
    paintReadHistory(thread,root);
    addHistoryControl(id,result.nextCursor);
    revealScene(root);
    scrollOpenedThreadToBottom();
    scheduleActiveThreadSync(0);
    void subscribeToLoadedThread(thread);
    return true;
  }catch(e){
    if(!isCurrent())return false;
    if(deferred){toast(e?.message||'Could not load side task');return false}
    if(!summary||state.active?.id!==id){if(!state.active)showEmpty();return false}
    if(root.querySelector('.turn'))toast('Could not load history. Send a message to start fresh.');
    else root.replaceChildren(conversationNotice('Could not load history. Send a message to start fresh.','error'));
    return false;
  }finally{
    if(isCurrent())finishConversationRead();
  }
}

function renderThreadHeading(){
  const thread=state.active,link=$('#threadParentLink'),sep=$('#threadHeadingSep');
  if(!link||!sep)return;
  if(!thread){link.hidden=true;sep.hidden=true;link.onclick=null;return}
  const rel=state.threadParents.get(thread.id),parentId=rel?.parentId,parentSummary=parentId?parentSummaryFor(parentId,rel.parentSummary):null;
  if(parentId){
    const label=parentSummary?titleOf(parentSummary):t('Parent task');
    link.hidden=false;sep.hidden=false;link.textContent=label;link.title=label;
    link.onclick=()=>{void openThread(parentId,parentSummary?{...parentSummary}:{id:parentId})};
  }else{link.hidden=true;sep.hidden=true;link.textContent='';link.onclick=null}
}
function renderHeader(){const t=state.active;if(!t)return;$('#threadTitle').textContent=titleOf(t);renderThreadHeading();if(t.projectless){state.projectless=true;state.draftProjectId=null;state.workspaceContext=null;$('#projectName').textContent='Tasks';$('#projectPath').textContent='~';$('#threadPath').textContent='';renderSideFiles()}else{$('#threadPath').textContent=shortPath(t.cwd);setWorkspace(t.cwd||state.config.home,{projectId:t.projectId||null})}syncProjectControl();refreshComposerPlaceholder();$('#threadSource').textContent=t.source||'local'}
function showEmpty(){const root=$('#conversation');if(root.querySelector('[data-notice=pending]')&&root.getAttribute('aria-busy')==='true')return;const project=state.projectless?null:(state.workspaceContext?.project||$('#projectName').textContent?.trim());root.innerHTML=`<div class="empty-state" id="emptyState">${codexInterfaceMark('empty-codex-mark')}<h1>${project?`What can I help with in ${escapeHtml(project)}?`:'What can I help?'}</h1></div>`}
function ensureTurnTimeline(turnId,root=$('#conversation')){let turn=state.turns.get(turnId);if(turn?.isConnected)return turn;turn=document.createElement('article');turn.className='turn assistant-turn native-turn-timeline';turn.dataset.turnId=turnId;turn.innerHTML='<div class="assistant-body"><div class="turn-event-stream"></div></div><div class="worked-for-divider" data-worked-for-divider hidden><span>Worked</span><div></div></div><div class="turn-final-slot"></div>';root.append(turn);state.turns.set(turnId,turn);state.dividers.set(turnId,turn.querySelector('[data-worked-for-divider]'));return turn}
function formatWorkedDuration(durationMs){if(!Number.isFinite(durationMs)||durationMs<1000)return null;const seconds=Math.max(1,Math.round(durationMs/1000));if(seconds<60)return`${seconds}s`;const minutes=Math.floor(seconds/60),rest=seconds%60;return rest?`${minutes}m ${rest}s`:`${minutes}m`}
function turnDurationMs(turn={}){if(Number.isFinite(turn.durationMs))return turn.durationMs;if(Number.isFinite(turn.startedAt)&&Number.isFinite(turn.completedAt))return Math.max(0,(turn.completedAt-turn.startedAt)*1000);if(Number.isFinite(turn.startedAtMs)&&Number.isFinite(turn.completedAtMs))return Math.max(0,turn.completedAtMs-turn.startedAtMs);return undefined}
function syncWorkedForDivider(turnId,durationMs){const turn=state.turns.get(turnId),divider=state.dividers.get(turnId);if(!turn||!divider)return;if(Number.isFinite(durationMs))turn.dataset.durationMs=String(durationMs);const hasActivity=Boolean(turn.querySelector('[data-agent-activity-group]')),hasFinal=Boolean(turn.querySelector('[data-local-conversation-final-assistant]'));divider.hidden=!(hasActivity&&hasFinal);const duration=formatWorkedDuration(Number(turn.dataset.durationMs));divider.querySelector('span').textContent=duration?`Worked for ${duration}`:'Worked'}
function orderChildren(parent,nodes,paired=false){
  let cursor=parent.firstElementChild;
  for(const node of nodes){
    while(cursor&&!nodes.has(cursor))cursor=cursor.nextElementSibling;
    if(cursor===node)cursor=cursor.nextElementSibling;
    else if(cursor)cursor.before(...(paired?[node,node.nextElementSibling]:[node]));
  }
}
function reconcileTurnStream(turnId,stream,events){
  const blocks=new Set(),groups=new Map(),changed=new Set();
  let previous,group;
  for(const el of events){
    if(el.parentElement===stream){
      blocks.add(el);
      previous=null;
      continue;
    }
    const source=el.closest('[data-agent-activity-group]');
    if(!source||source.parentElement!==stream)continue;
    if(source!==previous){
      group=blocks.has(source)?createActivityGroup(stream,el.dataset.itemId):source;
      blocks.add(group);
      groups.set(group,new Set());
      previous=source;
    }
    if(group!==source){
      group.querySelector('.activity-items').append(el,el.nextElementSibling);
      changed.add(source);
      changed.add(group);
    }
    groups.get(group).add(el);
  }
  for(const [activity,rows] of groups)orderChildren(activity.querySelector('.activity-items'),rows,true);
  for(const activity of changed)updateActivitySummary(activity);
  orderChildren(stream,blocks);
  if(stream.lastElementChild?.matches('[data-agent-activity-group]'))state.activities.set(turnId,stream.lastElementChild);
}
function renderTurn(turn,root=$('#conversation'),preserveItems=null){
  const stream=state.turns.get(turn.id)?.querySelector('.turn-event-stream');
  const events=stream?new Set():null;
  for(const [index,item] of (turn.items||[]).entries()){
    if(preserveItems?.has(item.id))continue;
    const steering=index>0||String(item.legacyId??item.id).startsWith('host-user-');
    const el=upsertItem(item,turn.id,root,false,steering);
    if(el)events?.add(el);
  }
  if(stream&&!preserveItems)reconcileTurnStream(turn.id,stream,events);
  syncWorkedForDivider(turn.id,turnDurationMs(turn));
}
function textFromInput(content=[]){return content.filter(x=>x.type==='text').map(x=>x.text).join('\n')}
function claimOptimisticUser(item,root){if(String(item.id).startsWith('local-'))return null;const text=textFromInput(item.content),candidates=[...root.querySelectorAll('.user-turn[data-optimistic-user="true"]')];const el=candidates.find(node=>node.querySelector('.user-message')?.textContent===text);if(!el)return null;for(const[id,node]of state.items)if(node===el)state.items.delete(id);delete el.dataset.optimisticUser;state.items.set(item.id,el);return el}
function placeUserMessage(el,turnId,root,steering){
  const timeline=state.turns.get(turnId);
  const inStream=steering??Boolean(root.querySelector(`.user-turn[data-user-turn-id="${CSS.escape(turnId)}"]`)
    ||timeline?.querySelector('.turn-event-stream > *, .turn-final-slot > *'));
  el.dataset.userTurnId=turnId;
  if(inStream){
    ensureTurnTimeline(turnId,root).querySelector('.turn-event-stream').append(el);
  }else if(timeline?.isConnected){
    root.insertBefore(el,timeline);
  }else{
    root.append(el);
  }
}
function agentMessageIdFamily(id){const value=String(id||'');return /^item[-_]/.test(value)?'app':/^(?:msg_|host-message-)/.test(value)?'rollout':''}
function claimEquivalentAgentMessage(item,turnId){const family=agentMessageIdFamily(item.id);if(!family)return null;const text=agentMessageText(item,''),commentary=item.phase==='commentary';for(const[id,node]of state.items){if(agentMessageIdFamily(id)===family||node.closest('[data-turn-id]')?.dataset.turnId!==turnId)continue;const body=node.querySelector('.message-text'),existingCommentary=node.dataset.localConversationCommentary!==undefined;if(existingCommentary===commentary&&body?.dataset.raw===text){state.items.set(item.id,node);return node}}return null}
function placeAgentMessage(el,item,timeline){const commentary=item.phase==='commentary',slot=timeline.querySelector(commentary?'.turn-event-stream':'.turn-final-slot');el.className=commentary?'assistant-response assistant-commentary':'assistant-response';if(commentary){delete el.dataset.localConversationFinalAssistant;el.dataset.localConversationCommentary=''}else{delete el.dataset.localConversationCommentary;el.dataset.localConversationFinalAssistant=''}if(el.parentElement!==slot)slot.append(el)}
function imageCwd(item={}){return item.cwd||state.active?.cwd||state.config.defaultCwd||'.'}
function sideTaskStatus(item,threadId){const agent=item.agentsStates?.[threadId];if(agent?.status)return agent.status;if(item.type==='subAgentActivity')return item.kind==='interrupted'?'interrupted':'running';return item.status==='failed'?'errored':item.status==='completed'?'completed':'running'}
function updateSideTasks(item){if(item.type==='collabAgentToolCall'){for(const threadId of item.receiverThreadIds||[]){const previous=state.sideTasks.get(threadId)||{};state.sideTasks.set(threadId,{...previous,threadId,parentThreadId:item.senderThreadId||previous.parentThreadId||'',prompt:item.prompt||previous.prompt||'',model:item.model||previous.model||'',reasoningEffort:item.reasoningEffort||previous.reasoningEffort||'',status:sideTaskStatus(item,threadId),message:item.agentsStates?.[threadId]?.message||previous.message||''})}}else if(item.type==='subAgentActivity'){const previous=state.sideTasks.get(item.agentThreadId)||{};state.sideTasks.set(item.agentThreadId,{...previous,threadId:item.agentThreadId,parentThreadId:item.parentThreadId||item.senderThreadId||previous.parentThreadId||'',agentPath:item.agentPath||previous.agentPath||'',status:sideTaskStatus(item,item.agentThreadId)})}renderSideTasks()}
function renderSideTasks(){const list=$('#sideTaskList');if(!list)return;list.innerHTML='';for(const task of state.sideTasks.values()){const button=document.createElement('button');button.type='button';button.className='side-task-card';button.dataset.threadId=task.threadId;button.innerHTML=`${codexIcon('messageSquare')}<span class="side-task-copy"><strong>${escapeHtml(task.agentPath||task.model||'Side task')}</strong><small>${escapeHtml(task.message||task.prompt||task.threadId)}</small></span><span class="side-task-status ${escapeHtml(task.status||'running')}">${escapeHtml(task.status||'running')}</span>`;button.onclick=async()=>{button.disabled=true;button.setAttribute('aria-busy','true');const activeAtClick=state.active,parentId=activeAtClick?.id||task.parentThreadId||null,parentSummary=activeAtClick?.id===parentId?activeAtClick:state.threads.find(x=>x.id===parentId)||state.threadSummaries.get(parentId)||null;if(parentSummary)cacheThreadSummary(parentSummary);await openThread(task.threadId,{id:task.threadId,name:null,preview:'',titleFallback:task.agentPath||task.model||task.prompt||task.message||'',cwd:activeAtClick?.cwd||task.cwd||state.config.defaultCwd,source:'local',sideTask:true},{fromSideTask:true,parentId,parentSummary});if(button.isConnected){button.disabled=false;button.removeAttribute('aria-busy')}};list.append(button)}if(!state.sideTasks.size)list.innerHTML='<div class="side-task-empty">Side tasks started by this chat will appear here.</div>';const summary=$('#summarySideTasks');if(summary)summary.textContent=state.sideTasks.size?`${state.sideTasks.size} side task${state.sideTasks.size===1?'':'s'}`:'No side tasks'}
function upsertItem(item,turnId,root=$('#conversation'),live=true,steering){
  if(item.type==='reasoning'){
    const previous=state.activityItems.get(turnId)?.get(String(item.id));
    item={...item,
      summary:joinActivityText(item.summary).trim()?item.summary:previous?.summary,
      content:joinActivityText(item.content).trim()?item.content:previous?.content,
    };
    // The turn's working indicator already covers time before a readable delta.
    if(!activityOutput(item))return;
  }
  root.querySelector('#emptyState')?.remove();
  root.querySelector(':scope > [data-notice]')?.remove();
  let el=state.items.get(item.id),row;
  if(item.type==='userMessage'&&item.legacyId){
    const legacy=state.items.get(item.legacyId);
    if(legacy?.dataset.userTurnId===turnId){
      if(el&&el!==legacy)el.remove();
      state.items.delete(item.legacyId);
      state.items.set(item.id,legacy);
      el=legacy;
    }
  }
  if(!el&&item.type==='userMessage'){
    el=claimOptimisticUser(item,root);
    if(el)el.dataset.userTurnId=turnId;
  }
  if(!el&&item.type==='agentMessage')el=claimEquivalentAgentMessage(item,turnId);if(!el){
    if(item.type==='userMessage'){el=document.createElement('article');el.className='turn user-turn';if(String(item.id).startsWith('local-'))el.dataset.optimisticUser='true';el.innerHTML='<div class="user-message"></div>';placeUserMessage(el,turnId,root,steering)}
    else if(item.type==='agentMessage'){const timeline=ensureTurnTimeline(turnId,root);el=document.createElement('div');el.innerHTML='<div class="message-text"></div>';placeAgentMessage(el,item,timeline)}
    else if(item.type==='imageGeneration'){const timeline=ensureTurnTimeline(turnId,root);el=document.createElement('div');el.className='assistant-generated-image';timeline.querySelector('.turn-event-stream').append(el)}
    else if(['commandExecution','fileChange','mcpToolCall','dynamicToolCall','collabAgentToolCall','subAgentActivity','webSearch','reasoning','plan','imageView'].includes(item.type)){const id=activityItemId(item);el=ensureActivity(turnId,root,id,item.type==='imageView'||item.type==='reasoning');row=addActivity(item,el,id)}
    else return;
    if(item.type==='userMessage'||item.type==='agentMessage'||item.type==='imageGeneration')state.items.set(item.id,el);
  }
  if(item.type==='userMessage'){
    if(steering!==undefined&&steering!==(el.parentElement!==root))placeUserMessage(el,turnId,root,steering);
    el.querySelector('.user-message').textContent=textFromInput(item.content);
  }
  if(item.type==='agentMessage'){const timeline=ensureTurnTimeline(turnId,root),body=el.querySelector('.message-text'),text=agentMessageText(item,body.dataset.raw??''),cwd=imageCwd(item);placeAgentMessage(el,item,timeline);body.dataset.raw=text;body.innerHTML=renderAssistantMarkdown(text,{cwd})+renderItemImages(item,{cwd,className:'message-image-grid structured-message-images',excludeText:text});syncWorkedForDivider(turnId)}
  if(item.type==='imageGeneration'){const html=renderItemImages(item,{cwd:imageCwd(item),className:'generated-image-grid'});el.innerHTML=html||`<div class="generated-image-pending ${item.status==='inProgress'?'loading-shimmer':''}">${item.status==='failed'?'Image generation failed':'Generating image'}</div>`}
  if(item.type==='fileChange'){for(const ch of item.changes||[]){const path=ch.path||ch.filePath||'Changed file';state.changes.set(path,ch)}syncTurnReviewFromItems(turnId);renderChanges()}
  if(item.type==='collabAgentToolCall'||item.type==='subAgentActivity')updateSideTasks(item)
  if(live)scrollBottom();
  return row||el;
}
function activityGroupExpansionKey(activity){const threadId=state.active?.id,turnId=activity.closest('[data-turn-id]')?.dataset.turnId,anchor=activity.dataset.activityGroupAnchor;return threadId&&turnId&&anchor?`codex-webui-activity-group:${threadId}:${turnId}:${anchor}`:null}
function savedActivityGroupExpansion(activity){const key=activityGroupExpansionKey(activity),saved=key&&localStorage.getItem(key);return saved==='open'?true:saved==='closed'?false:null}
function setActivityGroupOpen(activity,open,persist=false){const button=activity.querySelector('.activity-summary'),items=activity.querySelector('.activity-items');button.classList.toggle('open',open);items.classList.toggle('open',open);if(persist&&open)revealScene(items);if(persist&&!activity.classList.contains('single')){const key=activityGroupExpansionKey(activity);if(key)localStorage.setItem(key,open?'open':'closed')}}
function createActivityGroup(stream,itemId,standalone=false){
  const activity=document.createElement('div');
  activity.className='activity-group active';
  activity.dataset.agentActivityGroup='';
  activity.dataset.activityGroupAnchor=String(itemId||'activity');
  if(standalone)activity.dataset.standalone='true';
  activity.innerHTML=`<button class="activity-summary open"><span class="activity-summary-icon" aria-hidden="true"></span><span class="activity-summary-copy loading-shimmer">Working</span>${icons.chevron}</button><div class="activity-items open"></div>`;
  activity.querySelector('.activity-summary').onclick=()=>setActivityGroupOpen(activity,!activity.querySelector('.activity-summary').classList.contains('open'),true);
  stream.append(activity);
  return activity;
}
function ensureActivity(turnId,root,itemId,standalone=false){const turn=ensureTurnTimeline(turnId,root),stream=turn.querySelector('.turn-event-stream'),existing=itemId?turn.querySelector(`[data-item-id="${CSS.escape(String(itemId))}"]`)?.closest('[data-agent-activity-group]'):null;if(existing)return existing;let activity=standalone?null:state.activities.get(turnId);if(!activity?.isConnected||activity.parentElement!==stream||stream.lastElementChild!==activity||activity.dataset.standalone==='true'){activity=createActivityGroup(stream,itemId,standalone);state.activities.set(turnId,activity)}if(!state.activityItems.has(turnId))state.activityItems.set(turnId,new Map);return activity}
function joinActivityText(value){if(typeof value==='string')return value;if(Array.isArray(value))return value.filter(part=>typeof part==='string').join('\n');return''}
function activityOutput(item){if(item.type==='reasoning')return joinActivityText(item.summary).trim()||joinActivityText(item.content).trim();const output=item.aggregatedOutput??item.output?.aggregatedOutput??item.output;if(typeof output==='string')return output;if(Array.isArray(output))return output.join('\n');return joinActivityText(item.content)||(item.result?JSON.stringify(item.result,null,2):'')}
function commandText(item){return item.command||(item.commandActions||[]).map(action=>action?.command).filter(Boolean).join('\n')||''}
function commandExitCode(item){return item.exitCode??item.output?.exitCode}
function commandFooter(item,data){if(data.active)return{label:'',icon:''};if(item.executionStatus==='interrupted'||item.status==='interrupted'||item.status==='cancelled')return{label:'Stopped',icon:''};const exitCode=commandExitCode(item);if(data.tone==='error')return{label:exitCode==null?'Failed':`Exit code ${exitCode}`,icon:''};return{label:'Success',icon:icons.check}}
function renderCommandShell(out,item,data){if(out.dataset.outputKind!=='command'){out.dataset.outputKind='command';out.className='activity-output command-shell-wrap';out.innerHTML='<div class="command-shell"><div class="command-shell-body"><div class="command-shell-command"><span aria-hidden="true">$</span><code></code></div><div class="command-shell-output"><pre></pre></div></div><div class="command-shell-footer"></div></div>'}const output=activityOutput(item),pre=out.querySelector('.command-shell-output pre'),footer=commandFooter(item,data);out.querySelector('.command-shell-command code').textContent=commandText(item);pre.textContent=output||(data.active?'':'No output');pre.classList.toggle('empty',!output);out.querySelector('.command-shell-footer').innerHTML=`${footer.icon}<span>${footer.label}</span>`}
function inlineFileChangeDiff(change){const raw=unifiedDiffFromFileChanges([change]),review=parseUnifiedDiff(raw);if(!review.hasChanges){const diff=change.diff||change.unified_diff||'';return diff?`<pre>${escapeHtml(diff)}</pre>`:''}return `<div class="file-change-inline-diff">${review.files.flatMap(file=>file.hunks.map(hunk=>`<div class="file-change-inline-hunk"><div class="review-hunk-head">${escapeHtml(hunk.header)}</div><div class="review-lines">${hunk.lines.map(reviewLineHtml).join('')}</div></div>`)).join('')}</div>`}
function renderFileChangeOutput(out,item,data){out.dataset.outputKind='file-change';out.className='activity-output file-change-output';const changes=item.changes||[],legacy=activityOutput(item);if(!changes.length){out.innerHTML=`<div class="file-change-progress ${data.active?'loading-shimmer':''}">${escapeHtml(legacy||(data.active?'Waiting for patch details…':'No patch details'))}</div>`;return}out.innerHTML=changes.map(change=>{const path=change.path||change.filePath||'Changed file',kind=typeof change.kind==='string'?change.kind:change.kind?.type||'update';return `<section class="file-change-output-item"><div class="file-change-output-head">${codexIcon('fileDiff')}<span>${escapeHtml(shortPath(path))}</span><small>${escapeHtml(kind)}</small></div>${inlineFileChangeDiff(change)}</section>`}).join('')}
function isExplorationActivity(item,data=summarizeActivity(item)){return item.type==='commandExecution'&&['read','search','list'].includes(data.category)}
function renderActivityOutput(out,item,data){if(item.type==='imageView'){out.dataset.outputKind='image';out.className='activity-output activity-image-output';out.innerHTML=renderItemImages(item,{cwd:imageCwd(item),className:'activity-image-grid'})||'<div class="message-image-unavailable" data-i18n-ui>Image unavailable</div>';return}if(item.type==='commandExecution'&&data.category==='command'){renderCommandShell(out,item,data);return}if(item.type==='fileChange'){renderFileChangeOutput(out,item,data);return}if(item.type==='reasoning'){const text=activityOutput(item);out.dataset.outputKind='reasoning';out.className='activity-output reasoning-output message-text';out.innerHTML=text?renderAssistantMarkdown(text,{cwd:imageCwd(item)}):'';return}out.dataset.outputKind='plain';out.className='activity-output';out.textContent=isExplorationActivity(item,data)?'':activityOutput(item)||''}
function activityItemExpansionKey(row){const threadId=state.active?.id,turnId=row.closest('[data-turn-id]')?.dataset.turnId,itemId=row.dataset.itemId;return threadId&&turnId&&itemId?`codex-webui-activity-item:${threadId}:${turnId}:${itemId}`:null}
function savedActivityItemExpansion(row){const key=activityItemExpansionKey(row),saved=key&&localStorage.getItem(key);return saved==='open'?true:saved==='closed'?false:null}
function setActivityExpanded(row,expanded,persist=false){row.classList.toggle('expanded',expanded);row.setAttribute('aria-expanded',String(expanded));if(persist&&expanded)revealScene(row.nextElementSibling);if(persist){const key=activityItemExpansionKey(row);if(key)localStorage.setItem(key,expanded?'open':'closed')}}
function motionIcon(name){return `<span class="activity-motion" data-animation="${name}"></span>`}
const motionRequests=new WeakMap();
async function mountMotion(row,name){
  const holder=row.querySelector('.activity-motion');
  if(!holder)return;
  if(reducedMotion.matches){stopMotion(row);return}
  state.motion.get(row)?.destroy();
  state.motion.delete(row);
  const owner={};
  motionRequests.set(row,owner);
  const current=()=>holder.isConnected&&motionRequests.get(row)===owner;
  try{
    const data=await fetch(`/assets/codex-motion/${name}.json`).then(response=>response.json());
    if(!current())return;
    if(reducedMotion.matches){stopMotion(row);return}
    holder.replaceChildren();
    const animation=lottie.loadAnimation({container:holder,renderer:'svg',loop:true,autoplay:!row.closest('.waiting-approval'),
      animationData:data,rendererSettings:{preserveAspectRatio:'xMidYMid meet'}});
    state.motion.set(row,animation);
  }catch{if(current())holder.innerHTML=codexIcon('loaderCircle','motion-fallback')}
}
function activityIconName(item,data=summarizeActivity(item)){if(item.type==='reasoning')return null;if(data.tone==='error')return'triangleAlert';if(item.type==='fileChange')return'fileDiff';if(data.category==='image')return'image';if(data.category==='read')return'file';if(data.category==='search'||item.type==='webSearch')return'search';if(data.category==='list')return'list';if(data.category==='command')return'terminal';return'wrench'}
function stopMotion(row,tone){motionRequests.delete(row);const animation=state.motion.get(row);animation?.destroy();state.motion.delete(row);const holder=row.querySelector('.activity-motion'),turnId=row.closest('[data-turn-id]')?.dataset.turnId,item=state.activityItems.get(turnId)?.get(row.dataset.itemId),data=item?summarizeActivity(item):{tone};if(!holder)return;const icon=activityIconName(item||{},data);holder.innerHTML=icon?codexIcon(icon):''}
function activityItemId(item){return String(item.id||item.callId||item.requestId||`${item.type}-${Date.now()}`)}
function joinActivityParts(parts){return parts.length<2?parts[0]||'Worked':`${parts.slice(0,-1).join(', ')} and ${parts.at(-1)}`}
reducedMotion.addEventListener('change',()=>{
  for(const row of document.querySelectorAll('.activity-item.active')){
    const holder=row.querySelector('.activity-motion');if(!holder)continue;
    if(reducedMotion.matches)stopMotion(row);else if(!row.closest('.waiting-approval'))mountMotion(row,holder.dataset.animation);
  }
  for(const entry of Object.values(terminalStates))if(entry.term)entry.term.options.cursorBlink=!reducedMotion.matches;
});
function completedActivitySummary(items){const summaries=items.map(item=>({item,data:summarizeActivity(item)})),commands=summaries.filter(({item,data})=>item.type==='commandExecution'&&data.category==='command').length,explored=summaries.some(({data})=>['read','search','list'].includes(data.category)&&data.tone!=='error'),edits=summaries.filter(({item,data})=>item.type==='fileChange'&&data.tone!=='error').reduce((count,{item})=>count+Math.max(1,item.changes?.length||0),0),web=summaries.some(({item,data})=>item.type==='webSearch'&&data.tone!=='error'),images=summaries.some(({data})=>data.category==='image'&&data.tone!=='error'),failed=summaries.some(({data})=>data.tone==='error'),parts=[],add=(leading,following)=>parts.push(parts.length?following:leading);if(edits)add(edits===1?'Edited a file':'Edited files',edits===1?'edited a file':'edited files');if(explored)add('Read files','read files');if(commands)add(commands===1?'Ran a command':'Ran commands',commands===1?'ran a command':'ran commands');if(web)add('Searched the web','searched the web');if(images)add('Viewed images','viewed images');if(!parts.length&&failed)return'Activity failed';return joinActivityParts(parts)}
function completedActivityPrimaryItem(items){const summaries=items.map(item=>({item,data:summarizeActivity(item)})),find=predicate=>summaries.find(predicate)?.item;return find(({item,data})=>item.type==='fileChange'&&data.tone!=='error')||find(({data})=>['read','search','list'].includes(data.category)&&data.tone!=='error')||find(({data})=>data.category==='command'&&data.tone!=='error')||find(({item,data})=>item.type==='webSearch'&&data.tone!=='error')||find(({data})=>data.category==='image'&&data.tone!=='error')||items.find(item=>summarizeActivity(item).tone==='error')||items[0]}
function setActivitySummaryIcon(activity,item){const holder=activity.querySelector('.activity-summary-icon'),icon=item&&activityIconName(item);if(holder){holder.hidden=!icon;holder.innerHTML=icon?codexIcon(icon):''}}
function commandRowSummary(item,data,expanded){if(data.active)return data.label;const interrupted=item.executionStatus==='interrupted'||item.status==='interrupted'||item.status==='cancelled',command=commandText(item);if(expanded)return interrupted?'Stopped command':'Ran command';return`${interrupted?'Stopped':'Ran'}${command?` ${command}`:' command'}`}
function updateCommandRowSummary(row,item,data,expanded=row.classList.contains('expanded')){const summary=row.querySelector('.activity-name');if(summary)summary.textContent=commandRowSummary(item,data,expanded)}
function updateActivitySummary(activity){const turn=activity.closest('[data-turn-id]'),turnId=turn?.dataset.turnId,allItems=state.activityItems.get(turnId),rows=[...activity.querySelectorAll('.activity-item')],items=rows.map(row=>allItems?.get(row.dataset.itemId)).filter(Boolean),summary=activity.querySelector('.activity-summary-copy');if(!turn||!summary)return;activity.classList.toggle('single',items.length===1);const activeItem=items.findLast?.(item=>summarizeActivity(item).active)||[...items].reverse().find(item=>summarizeActivity(item).active),savedOpen=savedActivityGroupExpansion(activity);if(activeItem){const data=summarizeActivity(activeItem);setActivitySummaryIcon(activity,activeItem);summary.textContent=data.label;summary.classList.add('loading-shimmer');activity.classList.add('active');setActivityGroupOpen(activity,items.length===1||(savedOpen??true))}else{setActivitySummaryIcon(activity,completedActivityPrimaryItem(items));summary.textContent=completedActivitySummary(items);summary.classList.remove('loading-shimmer');activity.classList.remove('active');setActivityGroupOpen(activity,items.length===1||(savedOpen??false))}syncWorkedForDivider(turnId)}
function addActivity(item,activity,id=activityItemId(item)){const data=summarizeActivity(item),turn=activity.closest('[data-turn-id]'),turnId=turn.dataset.turnId,items=state.activityItems.get(turnId)||new Map,box=activity.querySelector('.activity-items');items.set(id,item);state.activityItems.set(turnId,items);let row=box.querySelector(`[data-item-id="${CSS.escape(id)}"]`);if(!row){row=document.createElement('div');row.className='activity-item entering';row.dataset.itemId=id;box.append(row);const out=document.createElement('div');out.className='activity-output';box.append(out)}const imageView=item.type==='imageView',reasoning=item.type==='reasoning',command=item.type==='commandExecution'&&data.category==='command',fileChange=item.type==='fileChange',wasActive=row.dataset.activityWasActive==='true',savedExpanded=savedActivityItemExpansion(row),existingExpanded=row.dataset.expansionInitialized?row.classList.contains('expanded'):imageView,expanded=reasoning?(data.active?true:wasActive?false:(savedExpanded??existingExpanded)):(savedExpanded??existingExpanded);row.dataset.expansionInitialized='true';row.dataset.activityWasActive=String(data.active);row.className=`activity-item ${command?'command-activity ':''}${reasoning?'reasoning-activity ':''}${imageView?'image-activity ':''}${fileChange?'file-change-activity ':''}${data.active?'active':'settled'} ${data.tone}`;if(command){state.motion.get(row)?.destroy();state.motion.delete(row);row.innerHTML=`<span class="activity-command-icon">${icons.terminal}</span><div class="activity-copy"><div class="activity-name ${data.active?'loading-shimmer':''}">${escapeHtml(commandRowSummary(item,data,expanded))}</div></div><span class="activity-command-chevron">${icons.chevron}</span>`}else if(reasoning){state.motion.get(row)?.destroy();state.motion.delete(row);row.innerHTML=`<div class="activity-copy"><div class="activity-name ${data.active?'loading-shimmer':''}">${escapeHtml(data.label)}</div></div><span class="activity-reasoning-chevron">${icons.chevron}</span>`}else{const detail=shortPath(data.detail||'');row.innerHTML=`${motionIcon(data.animation)}<div class="activity-copy"><div class="activity-name ${data.active?'loading-shimmer':''}"><span class="activity-label">${escapeHtml(data.label)}</span>${detail?` <span class="activity-detail">${escapeHtml(detail)}</span>`:''}</div></div><span class="activity-result">${fileChange?icons.chevron:''}</span>`}const out=row.nextElementSibling;renderActivityOutput(out,item,data);const reasoningOutput=reasoning&&!!activityOutput(item),expandable=imageView||command||fileChange||(reasoning&&!data.active&&reasoningOutput)||(!reasoning&&!isExplorationActivity(item,data)&&!!activityOutput(item));if(reasoning&&data.active&&reasoningOutput){row.removeAttribute('role');row.removeAttribute('aria-expanded');row.tabIndex=-1;row.classList.add('expanded')}else if(expandable){row.setAttribute('role','button');row.tabIndex=0;setActivityExpanded(row,expanded)}else{row.removeAttribute('role');row.removeAttribute('aria-expanded');row.tabIndex=-1;row.classList.remove('expanded')}row.onclick=expandable?()=>{const next=!row.classList.contains('expanded');setActivityExpanded(row,next,true);if(command)updateCommandRowSummary(row,item,data,next)}:null;row.onkeydown=expandable?event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();row.click()}}:null;if(!command&&!reasoning){if(data.active)mountMotion(row,data.animation);else stopMotion(row,data.tone)}updateActivitySummary(activity);return row}
function diffForTurn(turnId){return state.turnDiffs.get(turnId)||null}
function recordTurnReview(turnId,raw,source='fileChange'){if(!turnId||!raw)return null;const existing=state.turnDiffs.get(turnId);if(source!=='native'&&existing?.source==='native')return existing;const review=parseUnifiedDiff(raw);if(!review.hasChanges)return null;review.turnId=turnId;review.raw=raw;review.source=source;state.turnDiffs.set(turnId,review);state.activeReview=review;if(!reviewTabDismissed)ensureSidePanelTab('review');renderChanges();return review}
function syncTurnReviewFromItems(turnId){const items=state.activityItems.get(turnId),changes=items?[...items.values()].flatMap(item=>item?.type==='fileChange'&&Array.isArray(item.changes)?item.changes:[]):[],raw=unifiedDiffFromFileChanges(changes);if(raw)recordTurnReview(turnId,raw)}
function saveReviewPreferences(){localStorage.setItem('codex-webui-review-preferences',JSON.stringify(reviewPreferences))}
function reviewLineHtml(line){if(!line)return '<div class="review-line empty"><span class="review-sign"></span><code></code></div>';return `<div class="review-line ${line.type}"><span class="review-sign">${line.type==='add'?'+':line.type==='delete'?'−':' '}</span><code>${escapeHtml(line.text)}</code></div>`}
function reviewHunkHtml(hunk){if(reviewPreferences.mode==='split'){return `<div class="review-split-lines">${splitDiffHunk(hunk).map(row=>`<div class="review-split-row"><div class="review-side old">${reviewLineHtml(row.left)}</div><div class="review-side new">${reviewLineHtml(row.right)}</div></div>`).join('')}</div>`}return `<div class="review-lines">${hunk.lines.map(reviewLineHtml).join('')}</div>`}
function syncReviewControls(review){const has=!!review?.hasChanges;$('#reviewMode').disabled=!has;$('#reviewWrap').disabled=!has;$('#reviewExpand').disabled=!has;$('#reviewPatch').disabled=!has||!state.active?.id||!review?.turnId;$('#reviewMode').title=reviewPreferences.mode==='unified'?'Switch to split diff':'Switch to unified diff';$('#reviewWrap').title=reviewPreferences.wrap?'Disable word wrap':'Enable word wrap';$('#reviewExpand').title=reviewPreferences.expanded?'Collapse all diffs':'Expand all diffs';$('#reviewPatch').title=reviewPatchState==='undo'?'Undo changes':'Reapply changes';$('#reviewPatch').innerHTML=codexIcon(reviewPatchState==='undo'?'undo':'redo')}
function renderChanges(){const list=$('#changeList'),review=state.activeReview||[...state.turnDiffs.values()].at(-1)||null,reviewVisible=document.body.classList.contains('side-panel-open')&&!$('#reviewPanelContent').hidden;document.body.classList.toggle('review-split-open',reviewVisible&&reviewPreferences.mode==='split'&&!!review?.hasChanges&&innerWidth>1200);list.dataset.mode=reviewPreferences.mode;list.classList.toggle('wrap',reviewPreferences.wrap);if(review?.hasChanges){if($('#changeCount'))$('#changeCount').textContent=review.fileCount;$('#changeSummary').textContent=`${review.fileCount} changed file${review.fileCount===1?'':'s'}`;$('#reviewStats').innerHTML=`<span class="plus">+${review.linesAdded}</span><span class="minus">−${review.linesDeleted}</span>`;list.innerHTML='';for(const file of review.files){const section=document.createElement('section');section.className='review-file';section.dataset.path=file.path;section.innerHTML=`<button class="review-file-head" aria-expanded="${reviewPreferences.expanded}">${codexIcon('chevronDown','review-chevron')}<span class="review-file-name">${escapeHtml(shortPath(file.path))}</span><span class="review-file-stats"><span class="plus">+${file.linesAdded}</span><span class="minus">−${file.linesDeleted}</span></span></button><div class="review-hunks"${reviewPreferences.expanded?'':' hidden'}></div>`;const body=section.querySelector('.review-hunks');for(const hunk of file.hunks){const h=document.createElement('div');h.className='review-hunk';h.innerHTML=`<div class="review-hunk-head">${escapeHtml(hunk.header)}</div>${reviewHunkHtml(hunk)}`;body.append(h)}section.querySelector('.review-file-head').onclick=e=>{const open=e.currentTarget.getAttribute('aria-expanded')==='true';e.currentTarget.setAttribute('aria-expanded',String(!open));body.hidden=open};list.append(section)}syncReviewControls(review);return}$('#reviewStats').textContent='';if($('#changeCount'))$('#changeCount').textContent=state.changes.size;$('#changeSummary').textContent=state.changes.size?`${state.changes.size} changed file${state.changes.size===1?'':'s'}`:'No changes yet';list.innerHTML='';for(const [path,ch] of state.changes){const el=document.createElement('div');el.className='change-item';el.innerHTML=`<div class="change-path">${icons.file}<span>${escapeHtml(shortPath(path))}</span></div><div class="change-stats"><span class="plus">+${ch.additions||0}</span> <span class="minus">−${ch.deletions||0}</span></div>`;list.append(el)}if(!state.changes.size)list.innerHTML='<div class="panel-empty">Changes made by Codex will appear here.</div>';syncReviewControls(null)}
async function applyActiveReviewPatch(){const review=state.activeReview;if(!review?.turnId||!state.active?.id)return;const action=reviewPatchState,button=$('#reviewPatch');button.disabled=true;button.innerHTML=codexIcon('loaderCircle','review-loading');try{const response=await fetch('/api/review/patch',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({threadId:state.active.id,turnId:review.turnId,action})}),result=await response.json();if(!response.ok)throw new Error(result.error||'Review patch failed');reviewPatchState=action==='undo'?'reapply':'undo';toast(action==='undo'?'Changes reverted':'Changes reapplied')}catch(error){toast(error.message)}finally{syncReviewControls(review)}}
function applyTerminalInteraction(p){const itemId=String(p.itemId),current=state.activityItems.get(p.turnId)?.get(itemId);if(current?.type!=='commandExecution')return;let buffer=current.terminalInputBuffer||'',commands=[];for(const char of String(p.stdin||'')){if(char==='\r'||char==='\n'){const command=buffer.trim();if(command)commands.push(command);buffer='';continue}if(char==='\u0003'){buffer='';continue}if(char==='\b'||char==='\u007f'){buffer=buffer.slice(0,-1);continue}buffer+=char}const actions=[...(current.commandActions||[]),...commands.map(command=>({type:'unknown',command}))];upsertItem({...current,status:'inProgress',terminalInputBuffer:buffer,commandActions:actions},p.turnId)}

function onNotification(method,p){
  if(method==='thread/settings/updated'){
    if(p.threadId&&(state.active?.id===p.threadId||threadModels.has(p.threadId)))receiveThreadModelSettings(p.threadId,p);
    return;
  }
  if(method==='thread/status/changed'||method==='turn/started'||method==='turn/completed')updateSidebarThreadActivity(method,p);
  if (p.threadId && p.threadId !== state.active?.id) {
    if (method === 'turn/completed') {
      maybeNotifyTaskCompleted(p);
      refreshThreadsSoon();
      return;
    }
    if (method.startsWith('item/') || method.startsWith('turn/') || method === 'serverRequest/resolved') return;
  }
  resumeFollowingBeforeUpdate();
  if(method==='serverRequest/resolved'){
    const request=state.requestCards.get(p.requestId);
    if(request){
      state.requestCards.delete(p.requestId);
      request.card.remove();
      setApprovalWaiting(request.group,request.itemId,false);
    }
    return;
  }
  if(method==='account/updated')loadAccount(true);
  else if(method==='account/rateLimits/updated'&&(!p.rateLimits?.limitId||p.rateLimits.limitId==='codex'))scheduleAccountUsageRefresh();
  else if(method==='thread/started'){addStartedThread(p.thread);renderThreads()}
  else if(method==='thread/name/updated'){const name=p.threadName??p.name,t=state.threads.find(x=>x.id===p.threadId);if(t)t.name=name;if(state.active?.id===p.threadId)state.active={...state.active,name};cacheThreadSummary({id:p.threadId,name});threadListSignature='';renderThreads();renderHeader()}
  else if(method==='turn/started'){if(!p.threadId||p.threadId===state.active?.id)setActiveTurnId(p.turn?.id||'');scrollBottom();scheduleActiveThreadSync(0)}
  else if(method==='item/started')upsertItem({...p.item,status:'inProgress'},p.turnId);
  else if(method==='item/completed'){const status=['failed','declined','interrupted','cancelled','canceled'].includes(p.item?.status)?p.item.status:'completed';upsertItem({...p.item,status},p.turnId)}
  else if(method==='item/agentMessage/delta'){let el=state.items.get(p.itemId);if(!el){upsertItem({id:p.itemId,type:'agentMessage',text:''},p.turnId);el=state.items.get(p.itemId)}const body=el.querySelector('.message-text');body.dataset.raw=(body.dataset.raw||'')+p.delta;body.innerHTML=renderAssistantMarkdown(body.dataset.raw,{cwd:imageCwd()});scrollBottom()}
  else if(method==='item/reasoning/summaryPartAdded')upsertReasoningDelta(p,null);
  else if(method==='item/reasoning/summaryTextDelta')upsertReasoningDelta(p,'summary');
  else if(method==='item/reasoning/textDelta')upsertReasoningDelta(p,'content');
  else if(method==='item/commandExecution/outputDelta'){const turn=state.turns.get(p.turnId),row=turn?.querySelector(`[data-item-id="${CSS.escape(p.itemId)}"]`),item=state.activityItems.get(p.turnId)?.get(String(p.itemId));if(item)item.aggregatedOutput=(item.aggregatedOutput||'')+(p.delta||'');if(row){const target=row.nextElementSibling.querySelector('.command-shell-output pre')||row.nextElementSibling;target.textContent=(target.classList.contains('empty')?'':target.textContent||'')+(p.delta||'');target.classList.remove('empty')}}
  else if(method==='item/commandExecution/terminalInteraction')applyTerminalInteraction(p)
  else if(method==='item/fileChange/outputDelta'){const itemId=String(p.itemId),current=state.activityItems.get(p.turnId)?.get(itemId),item=current?.type==='fileChange'?{...current,status:'inProgress'}:{id:itemId,type:'fileChange',status:'inProgress',changes:[]};item.aggregatedOutput=(item.aggregatedOutput||'')+(p.delta||'');upsertItem(item,p.turnId)}
  else if(method==='item/fileChange/patchUpdated'){const itemId=String(p.itemId),current=state.activityItems.get(p.turnId)?.get(itemId),item=current?.type==='fileChange'?{...current,status:'inProgress',changes:p.changes||[]}:{id:itemId,type:'fileChange',status:'inProgress',changes:p.changes||[]};upsertItem(item,p.turnId)}
  else if(method==='turn/diff/updated'){if(p.threadId&&state.active?.id&&p.threadId!==state.active.id)return;recordTurnReview(p.turnId,p.diff||'','native')}
  else if(method==='turn/completed'){if((!p.threadId||p.threadId===state.active?.id)&&(!p.turn?.id||activeTurnId()===p.turn.id))setActiveTurnId('');if(p.turn?.items)for(const i of p.turn.items)upsertItem(i,p.turn.id);if(p.turn?.id)syncWorkedForDivider(p.turn.id,turnDurationMs(p.turn));maybeNotifyTaskCompleted(p);scheduleActiveThreadSync(0);refreshThreadsSoon()}
  else if(method==='thread/tokenUsage/updated'){const threadId=p.threadId||state.active?.id;if(threadId&&p.tokenUsage)state.tokenUsage.set(threadId,p.tokenUsage);if(threadId===state.active?.id)renderContextUsage()}
  else if(method==='thread/status/changed'){
    if(p.threadId===state.active?.id){
      const wasUnloaded=state.active.status?.type==='notLoaded';
      state.active.status=p.status;
      if(wasUnloaded)void subscribeToLoadedThread(state.active);
      scheduleActiveThreadSync(0);
    }
    refreshThreadsSoon();
  }
  else if(method==='error')toast(p.error?.message||p.message||'Codex error');
}
function upsertReasoningDelta(p,field){const itemId=String(p.itemId),items=state.activityItems.get(p.turnId),current=items?.get(itemId),item=current?.type==='reasoning'?{...current,status:'inProgress'}:{id:itemId,type:'reasoning',status:'inProgress',summary:[],content:[]};if(field){const index=field==='summary'?(p.summaryIndex??0):(p.contentIndex??0),parts=Array.isArray(item[field])?[...item[field]]:[];while(parts.length<=index)parts.push('');parts[index]=(parts[index]||'')+(p.delta||'');item[field]=parts}upsertItem(item,p.turnId)}
function setApprovalWaiting(group,itemId,waiting){if(!group)return;const row=itemId?group.querySelector(`[data-item-id="${CSS.escape(itemId)}"]`):null,summary=group.querySelector('.activity-summary-copy');group.classList.toggle('waiting-approval',waiting);if(waiting){summary.textContent='Waiting for approval';summary.classList.remove('loading-shimmer');if(row){row.querySelector('.activity-name')?.classList.remove('loading-shimmer');state.motion.get(row)?.pause()}}else{if(row){row.querySelector('.activity-name')?.classList.add('loading-shimmer');const clip=state.motion.get(row),holder=row.querySelector('.activity-motion');if(clip)clip.play();else if(holder&&!reducedMotion.matches)mountMotion(row,holder.dataset.animation)}updateActivitySummary(group)}}
function approvalIcon(kind){return kind==='network'?codexIcon('globe'):kind==='patch'?codexIcon('fileDiff'):kind==='permission'?codexIcon('shield'):codexIcon('terminal')}
function approvalBody(model,p){if(model.kind==='exec'||model.kind==='network')return `<div class="approval-command"><code>${escapeHtml(p.command||model.title)}</code></div>`;if(model.kind==='patch'){const review=diffForTurn(p.turnId);return review?.hasChanges?`<button type="button" class="approval-review-link">${codexIcon('fileDiff')}<span>Review ${review.fileCount} changed file${review.fileCount===1?'':'s'}</span><span class="plus">+${review.linesAdded}</span><span class="minus">−${review.linesDeleted}</span></button>`:''}return permissionRows(p.permissions).map(row=>`<div class="permission-row"><span>${escapeHtml(row.label)}</span><code>${escapeHtml(shortPath(row.value))}</code></div>`).join('')}
async function onServerRequest(req){
  const p=req.params||{};
  if(p.threadId && p.threadId!==state.active?.id)return;
  if(state.requestCards.get(req.id)?.card.isConnected)return;
  // Other app-server clients can handle request types this UI cannot display.
  if(!['item/commandExecution/requestApproval','item/fileChange/requestApproval','item/permissions/requestApproval'].includes(req.method))return;
  resumeFollowingBeforeUpdate();
  const group=ensureActivity(p.turnId||'approval',$('#conversation'),p.itemId),model=buildApprovalModel(req),card=document.createElement('section');
  card.className='approval-card';
  card.dataset.codexApprovalSurface='';
  card.innerHTML=`<div class="approval-content"><div class="approval-identity">${approvalIcon(model.kind)}<span>${escapeHtml(model.identity)}</span></div><div class="approval-title">${escapeHtml(model.title)}</div>${model.subtitle?`<div class="approval-subtitle">${escapeHtml(shortPath(model.subtitle))}</div>`:''}${model.reason?`<div class="approval-reason"><span>Reason</span><p>${escapeHtml(model.reason)}</p></div>`:''}</div>
    <div class="approval-body">${approvalBody(model,p)}</div>
    <form class="approval-actions"><div class="approval-action-row">${model.leading?`<button type="button" class="approval-leading">${escapeHtml(model.leading.label)}</button>`:''}<div class="approval-actions-main"><button type="button" class="approval-deny">${escapeHtml(model.deny.label)}</button>${model.scoped?`<div class="approval-split"><button type="submit" class="approval-primary" autofocus>${escapeHtml(model.primary.label)}</button><button type="button" class="approval-menu-toggle" aria-label="Approval options" aria-expanded="false">${codexIcon('chevronDown')}</button></div>`:`<button type="submit" class="approval-primary" autofocus>${escapeHtml(model.primary.label)}</button>`}</div></div>
    ${model.scoped?`<div class="approval-menu" hidden><button type="button" class="approval-scoped">${escapeHtml(model.scoped.label)}</button></div>`:''}</form>`;
  group.after(card);
  state.requestCards.set(req.id,{card,group,itemId:p.itemId});
  setApprovalWaiting(group,p.itemId,true);
  const answer=(decision)=>{
    setApprovalWaiting(group,p.itemId,decision!==model.deny.decision);
    card.querySelectorAll('button').forEach(b=>b.disabled=true);
    respondToCodex(req.id,model.kind==='permission'?decision:{decision}).catch(error=>{if(!error?.silentTransportSwitch)toast(error.message)});
    card.remove();
    state.requestCards.delete(req.id);
  };
  card.querySelector('form').onsubmit=e=>{e.preventDefault();answer(model.primary.decision)};
  card.querySelector('.approval-deny').onclick=()=>answer(model.deny.decision);
  card.querySelector('.approval-scoped')?.addEventListener('click',()=>answer(model.scoped.decision));
  card.querySelector('.approval-leading')?.addEventListener('click',()=>answer(model.leading.decision));
  card.querySelector('.approval-review-link')?.addEventListener('click',()=>openReviewPanel(diffForTurn(p.turnId)));
  if(model.scoped) bindApprovalOptions(card);
  scrollBottom();
}

let approvalOptionsId=0;
function closeApprovalOptionsOutside(target){
  const toggle=document.querySelector('.approval-menu-toggle[aria-expanded="true"]');
  if(!toggle)return;
  const menu=document.getElementById(toggle.getAttribute('aria-controls'));
  if(!menu||toggle.contains(target)||menu.contains(target))return;
  menu.hidden=true;
  toggle.setAttribute('aria-expanded','false');
}
// Dismiss after a click, not on pointerdown: collapsing a card must not move a
// different decision under a pointer between press and release.
document.addEventListener('click',event=>closeApprovalOptionsOutside(event.target));
document.addEventListener('keyup',event=>{if(event.key==='Tab')closeApprovalOptionsOutside(document.activeElement)});
function bindApprovalOptions(card){
  const toggle=card.querySelector('.approval-menu-toggle'),menu=card.querySelector('.approval-menu');
  menu.id=`approval-options-${++approvalOptionsId}`;
  toggle.setAttribute('aria-controls',menu.id);
  const show=open=>{
    closeApprovalOptionsOutside(toggle);
    menu.hidden=!open;
    toggle.setAttribute('aria-expanded',String(open));
    if(open){
      menu.querySelector('button').focus({preventScroll:true});
      menu.scrollIntoView({block:'nearest',inline:'nearest'});
    }
  };
  toggle.addEventListener('click',()=>show(menu.hidden));
  toggle.addEventListener('keydown',event=>{
    if(event.key==='ArrowDown'){event.preventDefault();show(true)}
  });
  card.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&!menu.hidden){
      event.preventDefault();event.stopPropagation();
      show(false);toggle.focus({preventScroll:true});
    }
  });
}

const slashCommandCatalog=[
  {id:'model',title:'Model',description:'Choose model and reasoning effort',icon:'wrench'},
  {id:'plan',title:'Plan mode',description:'Turn plan mode on',icon:'list'},
  {id:'project',title:'Project',description:'Choose project for new tasks',icon:'folderOpen'},
  {id:'reasoning',title:'Reasoning',description:'Choose reasoning effort',icon:'wrench'},
  {id:'init',title:'Init',description:'Create an AGENTS.md file with instructions for Codex',icon:'file'},
  {id:'mcp',title:'MCP',description:'Show MCP server status',icon:'wrench'},
  {id:'compact',title:'Compact',description:"Compact this task's context",icon:'list',requiresThread:true},
  {id:'status',title:'Status',description:'Show task id, context usage, and rate limits',icon:'info',requiresThread:true},
];
function closeComposerAutocomplete(){const menu=$('#composerAutocomplete');autocompleteState.requestId++;menu.hidden=true;menu.replaceChildren();delete menu.dataset.type;autocompleteState.match=null;autocompleteState.items=[];autocompleteState.selected=0;autocompleteState.message=''}
function renderComposerAutocomplete(){const menu=$('#composerAutocomplete'),items=autocompleteState.items;menu.innerHTML='';menu.dataset.type=autocompleteState.match?.type||'';menu.setAttribute('aria-label',autocompleteState.match?.type==='slash'?'Slash command menu':'Mention menu');if(!items.length){const empty=document.createElement('div');empty.className='autocomplete-empty';empty.textContent=autocompleteState.message||(autocompleteState.match?.type==='mention'?'Type to search for files':'No commands');menu.append(empty)}else for(const[index,item]of items.entries()){const button=document.createElement('button');button.type='button';button.className='autocomplete-item'+(index===autocompleteState.selected?' selected':'');button.dataset.autocompleteId=item.id;button.role='option';button.setAttribute('aria-selected',String(index===autocompleteState.selected));button.innerHTML=`${codexIcon(item.icon||'file')}<span class="autocomplete-copy"><strong class="autocomplete-title">${escapeHtml(item.title)}</strong><small class="autocomplete-description">${escapeHtml(item.description)}</small></span>`;button.onpointerdown=event=>event.preventDefault();button.onclick=()=>selectComposerAutocomplete(index);menu.append(button)}menu.hidden=false}
function currentComposerCwd(){if(state.projectless&&!state.active)return'';const path=state.active?.cwd||$('#projectPath').textContent||state.config.defaultCwd;return path.startsWith('~')?state.config.home+path.slice(1):path}
async function searchMentionSuggestions(match){const query=match.query.trim(),requestId=++autocompleteState.requestId;if(!query){autocompleteState.items=[];autocompleteState.message=state.projectless&&!state.active?'Choose a project to mention files':'Type to search for files';renderComposerAutocomplete();return}const tasks=state.threads.filter(thread=>titleOf(thread).toLowerCase().includes(query.toLowerCase())).slice(0,5).map(thread=>({id:`task:${thread.id}`,source:'task',threadId:thread.id,title:titleOf(thread),description:`Task · ${shortPath(thread.cwd)}`,icon:'messageSquare'})),cwd=currentComposerCwd();if(!cwd){autocompleteState.items=[{id:'choose-project',source:'action',title:'Choose project',description:'Select a project to mention files',icon:'folderOpen'},...tasks];autocompleteState.selected=0;autocompleteState.message='';renderComposerAutocomplete();return}autocompleteState.items=[];autocompleteState.message='Searching files…';renderComposerAutocomplete();try{const response=await fetch(`/api/files/search?cwd=${encodeURIComponent(cwd)}&query=${encodeURIComponent(query)}`,{cache:'no-store'}),data=await response.json();if(!response.ok)throw new Error(data.error||'File search unavailable');if(requestId!==autocompleteState.requestId||autocompleteState.match?.type!=='mention'||autocompleteState.match.query!==match.query)return;const files=(data.items||[]).map(item=>{const parts=item.path.split('/');return{id:`${item.kind}:${item.path}`,source:item.kind,path:item.path,title:parts.at(-1),description:parts.length>1?parts.slice(0,-1).join('/'):(item.kind==='folder'?'Folder':'File'),icon:item.kind==='folder'?'folderOpen':'file'}});autocompleteState.items=[...files,...tasks];autocompleteState.selected=0;autocompleteState.message=autocompleteState.items.length?'':'No files or tasks found';renderComposerAutocomplete()}catch(error){if(requestId!==autocompleteState.requestId)return;autocompleteState.items=tasks;autocompleteState.message=tasks.length?'':error.message;renderComposerAutocomplete()}}
function updateComposerAutocomplete(){const input=$('#prompt'),match=getComposerAutocomplete(input.value,input.selectionStart??input.value.length);if(!match){closeComposerAutocomplete();return}autocompleteState.match=match;autocompleteState.selected=0;if(match.type==='slash'){autocompleteState.requestId++;const query=match.query.trim().toLowerCase();autocompleteState.items=slashCommandCatalog.filter(item=>(!item.requiresThread||state.active)&&(item.id.includes(query)||item.title.toLowerCase().includes(query)));autocompleteState.message='';renderComposerAutocomplete();return}searchMentionSuggestions(match)}
function moveComposerAutocomplete(delta){if(!autocompleteState.items.length)return;autocompleteState.selected=(autocompleteState.selected+delta+autocompleteState.items.length)%autocompleteState.items.length;renderComposerAutocomplete()}
function setPlanMode(active){state.planMode=Boolean(active);refreshComposerPlaceholder();syncPermissionControl()}
function applyAutocompleteToken(match,replacement){const input=$('#prompt'),result=applyComposerSuggestion(input.value,match,replacement);input.value=result.text;input.setSelectionRange(result.cursor,result.cursor);resizePrompt()}
function renderContextTray(){const tray=$('#composerContextTray');tray.innerHTML='';for(const mention of state.composerMentions){const chip=document.createElement('div');chip.className='composer-context-chip';chip.dataset.contextId=mention.id;chip.innerHTML=`${codexIcon(mention.icon||'file')}<span>${escapeHtml(mention.title)}</span><button type="button" aria-label="Remove ${escapeHtml(mention.title)}">${codexIcon('x')}</button>`;chip.querySelector('button').onclick=()=>{state.composerMentions=state.composerMentions.filter(item=>item.id!==mention.id);renderContextTray()};tray.append(chip)}tray.hidden=!state.composerMentions.length}
function selectComposerAutocomplete(index=autocompleteState.selected){const item=autocompleteState.items[index],match=autocompleteState.match;if(!item||!match)return;const id=item.id;if(item.source==='action'&&id==='choose-project'){closeComposerAutocomplete();openFolderPicker()}else if(item.source==='file'||item.source==='folder'){applyAutocompleteToken(match,`@${item.path}`);if(!state.composerMentions.some(mention=>mention.id===item.id))state.composerMentions.push({...item});renderContextTray();closeComposerAutocomplete()}else if(item.source==='task'){applyAutocompleteToken(match,`@${item.title}`);if(!state.composerMentions.some(mention=>mention.id===item.id))state.composerMentions.push({...item});renderContextTray();closeComposerAutocomplete()}else{if(id==='init')applyAutocompleteToken(match,'/init');closeComposerAutocomplete();if(id==='plan'){setPlanMode(!state.planMode);$('#prompt').value='';resizePrompt()}else if(id==='model'){ $('#prompt').value='';resizePrompt();openModelMenu()}else if(id==='reasoning'){ $('#prompt').value='';resizePrompt();openModelMenu()}else if(id==='project'){ $('#prompt').value='';resizePrompt();openFolderPicker()}else if(id==='mcp'){ $('#prompt').value='';resizePrompt();toast('MCP status requires the native desktop status surface.')}else if(id==='compact'){ $('#prompt').value='';resizePrompt();toast('Compact requires the native desktop command bridge.')}else if(id==='status'){ $('#prompt').value='';resizePrompt();toast(state.active?.id?`Task ${state.active.id}`:'No active task')}}requestAnimationFrame(()=>$('#prompt').focus())}
function handlePromptInput(){resizePrompt();updateComposerAutocomplete()}
function handlePromptKeydown(event) {
  // Some browsers report an IME key as 229 at the composition boundary.
  if (event.isComposing || event.keyCode === 229) return;
  if (!$('#composerAutocomplete').hidden) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      moveComposerAutocomplete(event.key === 'ArrowDown' ? 1 : -1);
      return;
    }
    if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
      event.preventDefault();
      selectComposerAutocomplete();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      closeComposerAutocomplete();
      return;
    }
  }
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    $('#composer').requestSubmit();
  }
}
async function resumeActiveThread() {
  if (!state.active) return null;
  const threadId = state.active.id, generation = activeThreadSyncGeneration;
  const settingsVersion=threadModels.beginRequest(threadId);
  const resumed = await rpc('thread/resume', {threadId, excludeTurns: true});
  if (generation !== activeThreadSyncGeneration || threadId !== state.active?.id) return null;
  state.active = {...state.active, ...resumed.thread, turns: state.active.turns};
  receiveThreadModelSettings(threadId,resumed,settingsVersion);
  renderHeader();
  return resumed;
}
const attachmentButton = document.querySelector('[data-composer-control="add"]');
const attachmentInput = $('#composerFileInput');
let attachmentUploadQueue = Promise.resolve();
let pendingAttachmentUploads = 0;
let composerDraftId = 0;
let startingFirstTurn = false;
function allowComposerNavigation(){
  if(!startingFirstTurn)return true;
  toast(t('Wait for the first message to finish sending.'),3000);
  return false;
}
let activeUploadController = null;

function beginComposerDraft() {
  composerDraftId++;
  activeUploadController?.abort();
}
function syncAttachmentUploadControls() {
  const uploading = pendingAttachmentUploads > 0;
  attachmentButton.disabled = uploading;
  if(uploading){if(attachmentButton.getAttribute('aria-busy')!=='true')beginPending(attachmentButton)}else endPending(attachmentButton);
  attachmentButton.setAttribute('aria-label',t(uploading?'Uploading attachments…':'Attach files'));
  const stopAvailable = Boolean(activeTurnId()) && !$('#prompt').value.trim();
  $('#sendButton').disabled = startingFirstTurn || uploading && !stopAvailable;
}

attachmentButton.onclick = () => attachmentInput.click();
attachmentInput.onchange = () => {
  const files = [...attachmentInput.files];
  attachmentInput.value = '';
  queueAttachmentUploads(files);
};
$('#prompt').addEventListener('paste', event => {
  const clipboard = event.clipboardData;
  if (!clipboard) return;
  const isImage = file => file?.type.startsWith('image/');
  const images = [...clipboard.files].filter(isImage);
  const files = images.length ? images : [...clipboard.items]
    .filter(item => item.kind === 'file' && item.type.startsWith('image/'))
    .map(item => item.getAsFile()).filter(isImage);
  if (!files.length) return;
  if (!clipboard.getData('text/plain')) event.preventDefault();
  queueAttachmentUploads(files.map(file => {
    if (file.name) return file;
    const extension = file.type.split('/')[1].split('+')[0].replace(/[^a-z0-9]/gi, '');
    return new File([file], `clipboard-image.${extension || 'png'}`, { type: file.type });
  }));
});
function queueAttachmentUploads(files) {
  if (!files.length) return;
  const draftId = composerDraftId;
  const draftIsCurrent = () => composerDraftId === draftId;
  pendingAttachmentUploads++;
  syncAttachmentUploadControls();
  attachmentUploadQueue = attachmentUploadQueue.then(async () => {
    const controller = new AbortController();
    activeUploadController = controller;
    try { await uploadAttachmentFiles(files, draftIsCurrent, controller.signal); }
    finally { if (activeUploadController === controller) activeUploadController = null; }
  }).finally(() => {
    pendingAttachmentUploads--;
    syncAttachmentUploadControls();
  });
}
async function uploadAttachmentFiles(files, draftIsCurrent, signal) {
  const prompt = $('#prompt');
  for (const file of files) {
    if (!draftIsCurrent()) break;
    try {
      const response = await fetch(`/api/files/upload?name=${encodeURIComponent(file.name)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: file,
        signal,
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.path) {
        const message = response.status === 404
          ? 'The server does not support uploads. Restart Codex WebUI and reload the page.'
          : `Upload failed (HTTP ${response.status})`;
        throw new Error(result?.error || message);
      }
      if (!draftIsCurrent()) break;
      prompt.value += `${prompt.value ? '\n' : ''}Attached file: ${JSON.stringify(result.path)}`;
      resizePrompt();
    } catch (error) {
      if (error?.name === 'AbortError' || !draftIsCurrent()) break;
      toast(`${file.name}: ${error.message}`);
    }
  }
}

async function submitPrompt(event){event.preventDefault();if(startingFirstTurn)return;closeComposerAutocomplete();closePermissionMenu();const input=$('#prompt'),text=input.value.trim(),turnId=activeTurnId(),originThreadId=state.active?.id||null,inputDraft=composerDraftId;const originChanged=()=>composerDraftId!==inputDraft||(Boolean(originThreadId)&&state.active?.id!==originThreadId);if(pendingAttachmentUploads&&!(turnId&&!text))return;if(turnId&&!text){if(state.active){try{await rpc('turn/interrupt',{threadId:originThreadId,turnId})}catch(error){if(originChanged())return;if(bridgeErrorCode(error)===NO_ACTIVE_TURN){if(activeTurnId()===turnId)setActiveTurnId('');scheduleActiveThreadSync(0)}else if(!error?.silentTransportSwitch)toast(t(threadInputErrorMessage(error)),5200)}}return}if(!text)return;if(!turnId&&state.active?.id&&needsEffortSelection(state.active.id)){showEffortSelection();return}readingHistory=false;if(!state.active)resetActiveThreadSync();const mentions=state.composerMentions;input.value='';state.composerMentions=[];renderContextTray();resizePrompt();const restoreInput=()=>{if(composerDraftId!==inputDraft)return;input.value=[text,input.value].filter(Boolean).join('\n');state.composerMentions=[...mentions,...state.composerMentions.filter(mention=>!mentions.some(existing=>existing.id===mention.id))];renderContextTray();resizePrompt()};if(turnId&&state.active){let resumed=false;const steer=async(id,forceResume=false)=>{if(forceResume||state.active?.canAcceptDirectInput!==true){await resumeActiveThread();resumed=true;if(originChanged())throw createBridgeError('Turn recovery superseded by navigation',NO_ACTIVE_TURN)}await rpc('turn/steer',{threadId:originThreadId,expectedTurnId:id,input:[{type:'text',text}]});if(!originChanged())scheduleActiveThreadSync(0)};try{await steer(turnId);return}catch(error){if(originChanged()){restoreInput();return}let failure=error;if(!resumed&&bridgeErrorCode(error)===THREAD_NOT_FOUND){try{await steer(turnId,true);return}catch(resumeError){failure=resumeError}}if(bridgeErrorCode(failure)!==NO_ACTIVE_TURN){restoreInput();if(!failure?.silentTransportSwitch)toast(t(threadInputErrorMessage(failure)),5200);return}if(activeTurnId()===turnId)setActiveTurnId('');await syncActiveThread();if(originChanged()){restoreInput();return}const refreshed=activeTurnId();if(refreshed&&refreshed!==turnId){try{await steer(refreshed);return}catch(refreshError){if(originChanged()){restoreInput();return}if(bridgeErrorCode(refreshError)!==NO_ACTIVE_TURN){restoreInput();if(!refreshError?.silentTransportSwitch)toast(t(threadInputErrorMessage(refreshError)),5200);return}if(activeTurnId()===refreshed)setActiveTurnId('')}}}}if(originChanged()){restoreInput();return}if(turnId&&!state.active)setActiveTurnId('');let optimisticId=null;
const startingNewThread=!state.active;if(startingNewThread){startingFirstTurn=true;syncComposerSubmitState()}
try{
  let submission=state.active?threadModels.capture(state.active.id):null;
  if(!state.active){
    const startingProjectless=state.projectless,cwd=$('#projectPath').textContent.replace(/^~/,state.config.home);
    const draftModel=state.selectedModel,draftEffort=$('#effortSelect').value,draftId=composerDraftId;
    const startParams={cwd,...(draftModel?{model:draftModel}:{}),...permissionThreadPolicy(),sessionStartSource:'startup'};
    if(!startingProjectless&&state.draftProjectId)startParams.projectId=state.draftProjectId;
    const res=await rpc('thread/start',startParams);
    const thread=addStartedThread({...res.thread,projectless:startingProjectless});
    if(draftId!==composerDraftId||state.active){renderThreads();return}
    const latestModel=state.selectedModel,latestEffort=$('#effortSelect').value;
    state.active=thread;
    receiveThreadModelSettings(thread.id,res,0);
    // thread/start does not accept effort. Keep the initial choices pending until the first turn succeeds.
    if(draftModel)threadModels.edit(thread.id,'model',draftModel);
    if(draftEffort&&draftModel)threadModels.edit(thread.id,'effort',draftEffort);
    submission=threadModels.capture(thread.id);
    if(latestModel&&latestModel!==draftModel)threadModels.edit(thread.id,'model',latestModel);
    if(latestEffort&&latestEffort!==draftEffort)threadModels.edit(thread.id,'effort',latestEffort);
    rememberActiveThread(thread.id);renderModels();renderContextUsage();renderHeader();renderThreads();$('#conversation').innerHTML='';
  }else if(state.active.canAcceptDirectInput!==true)await resumeActiveThread();
  if(originChanged()){restoreInput();return}
  if(needsEffortSelection(submission.id,submission)){restoreInput();showEffortSelection();return}
  const optimistic={id:'local-'+Date.now(),type:'userMessage',content:[{type:'text',text}]};
  optimisticId=optimistic.id;upsertItem(optimistic,'optimistic');
  const sentAt=threadModels.beginRequest(submission.id);
  await rpc('turn/start',{threadId:submission.id,input:[{type:'text',text}],...submission.params,cwd:state.active.cwd,...permissionTurnPolicy(state.active.cwd)});
  threadModels.accepted(submission,sentAt);
  if(state.active?.id===submission.id)renderModels();
}catch(error){if(optimisticId){state.items.get(optimisticId)?.remove();state.items.delete(optimisticId)}restoreInput();if(!error?.silentTransportSwitch)toast(t(threadInputErrorMessage(error)),5200)}finally{if(startingNewThread){startingFirstTurn=false;syncComposerSubmitState()}}}
function threadSummarySignature(threads){return JSON.stringify(threads.map(thread=>[thread.id,thread.name,thread.updatedAt,thread.recencyAt,thread.status,thread.cwd,thread.sidebarProject]))}
function applyThreadSummaries(threads){
  const previousKey=currentSidebarProjectKey();
  const nextSignature=threadSummarySignature(threads),changed=nextSignature!==threadListSignature;
  threadListSignature=nextSignature;
  state.threads=threads;
  for(const thread of threads)cacheThreadSummary(thread);
  const summary=state.active&&threads.find(thread=>thread.id===state.active.id);
  if(summary){
    const {turns,status:previousStatus}=state.active;
    state.active={...mergeThreadSummary(state.active,summary),sidebarProject:summary.sidebarProject,turns};
    if(previousStatus?.type==='notLoaded')void subscribeToLoadedThread(summary);
    if(summary.status?.type==='active')scheduleActiveThreadSync(0);
    $('#threadTitle').textContent=titleOf(state.active);
    renderThreadHeading();
  }
  if(changed||previousKey!==currentSidebarProjectKey())renderThreads();
}
function scheduleThreadListRefresh(delay=THREAD_LIST_POLL_MS){clearTimeout(threadListTimer);threadListTimer=setTimeout(refreshThreadList,document.visibilityState==='hidden'?Math.max(delay,8000):delay)}
async function refreshThreadList(){if(threadListInFlight){scheduleThreadListRefresh(1000);return}threadListInFlight=true;try{const result=await rpc('thread/list',{limit:50,sortKey:'recency_at',sortDirection:'desc'});applyThreadSummaries(result.data||[])}catch{}finally{threadListInFlight=false;scheduleThreadListRefresh()}}
function refreshThreadsSoon(){scheduleThreadListRefresh(600)}
function resetActiveThreadSync(){finishConversationRead();activeThreadSyncGeneration++;clearTimeout(activeThreadSyncTimer);activeThreadSyncTimer=null;activeThreadSyncSignature=''}
function scheduleActiveThreadSync(delay=ACTIVE_THREAD_SYNC_IDLE_MS){clearTimeout(activeThreadSyncTimer);if(!state.active)return;activeThreadSyncTimer=setTimeout(syncActiveThread,document.visibilityState==='hidden'?Math.max(delay,6000):delay)}
async function latestThreadTurn(threadId){try{const live=await rpc('host/thread/live',{threadId});if(live?.active&&live.turn)return live.turn}catch{}try{const result=await rpc('thread/turns/list',{threadId,limit:1,sortDirection:'desc',itemsView:'full'});return result.data?.[0]||null}catch{const result=await rpc('thread/read',{threadId,includeTurns:true});return result.thread?.turns?.at(-1)||null}}
function activeTurnId(){return $('#sendButton')?.dataset.turnId||''}
function syncComposerSubmitState(){const button=$('#sendButton');if(!button)return;const mode=activeTurnId()?($('#prompt').value.trim()?'steer':'stop'):'send',label=startingFirstTurn?'Sending first message…':mode==='stop'?'Stop':mode==='steer'?'Steer':'Send message';button.dataset.submitMode=mode;button.classList.toggle('stop',mode==='stop');button.classList.toggle('steer',mode==='steer');button.innerHTML=codexIcon(mode==='stop'?'square':'arrowUp');button.title=t(label);button.setAttribute('aria-label',t(label));button.setAttribute('aria-busy',String(startingFirstTurn));syncAttachmentUploadControls()}
function syncTurnWorkingIndicator(){
  const root=$('#conversation'),current=root.querySelector('.turn-working');
  const turnId=state.connected?activeTurnId():'';
  const previousTurn=current?.closest('[data-turn-id]');
  if(current&&previousTurn?.dataset.turnId===turnId)return;
  current?.remove();
  if(previousTurn&&!previousTurn.querySelector('.turn-event-stream > *, .turn-final-slot > *'))previousTurn.remove();
  if(!turnId)return;
  const turn=ensureTurnTimeline(turnId,root);
  const indicator=document.createElement('div');
  indicator.className='turn-working';
  indicator.setAttribute('role','status');
  indicator.innerHTML='<span class="turn-working-spinner" aria-hidden="true"></span><span data-i18n-ui>Working</span>';
  turn.append(indicator);
}
function setActiveTurnId(turnId=''){const button=$('#sendButton');if(!button)return;button.dataset.turnId=turnId||'';syncComposerSubmitState();syncTurnWorkingIndicator()}
function syncTurnRuntime(turn){const active=turn?.status==='inProgress';if(active)setActiveTurnId(turn.id);else if(activeTurnId()===turn?.id)setActiveTurnId('')}
function syncTurnSnapshot(turn,threadId=state.active?.id){if(!turn||!threadId||threadId!==state.active?.id)return false;const root=$('#conversation'),nearBottom=nearConversationBottom(root),turns=state.active.turns||[],index=turns.at(-1)?.id===turn.id?turns.length-1:turns.findIndex(existing=>existing.id===turn.id);if(index<0)turns.push(turn);else turns[index]=turn;state.active.turns=turns;root.querySelectorAll('.conversation-loading').forEach(node=>node.remove());renderTurn(turn,root);syncTurnRuntime(turn);if(nearBottom){readingHistory=false;scrollBottom()}return true}
function syncActiveThread(){if(activeThreadSyncPromise){if(activeThreadSyncPromiseGeneration===activeThreadSyncGeneration)return activeThreadSyncPromise;return activeThreadSyncPromise.then(()=>syncActiveThread())}activeThreadSyncPromiseGeneration=activeThreadSyncGeneration;activeThreadSyncPromise=runActiveThreadSync().finally(()=>{activeThreadSyncPromise=null});return activeThreadSyncPromise}
async function runActiveThreadSync(){if(!state.active){scheduleActiveThreadSync();return}const generation=activeThreadSyncGeneration,threadId=state.active.id;let nextDelay=ACTIVE_THREAD_SYNC_IDLE_MS;try{const turn=await latestThreadTurn(threadId);if(generation!==activeThreadSyncGeneration||threadId!==state.active?.id)return;if(turn){const signature=JSON.stringify(turn);nextDelay=turn.status==='inProgress'?ACTIVE_THREAD_SYNC_ACTIVE_MS:ACTIVE_THREAD_SYNC_IDLE_MS;if(signature!==activeThreadSyncSignature){activeThreadSyncSignature=signature;syncTurnSnapshot(turn,threadId)}}}catch{}finally{if(generation===activeThreadSyncGeneration&&threadId===state.active?.id)scheduleActiveThreadSync(nextDelay)}}
function resizePrompt(){const e=$('#prompt');e.style.height='auto';e.style.height=Math.min(190,e.scrollHeight)+'px';syncComposerSubmitState()}
function scrollBottom(){
  requestAnimationFrame(()=>{
    const root=$('#conversation');
    if(!readingHistory)root.scrollTop=root.scrollHeight;
  });
}
function scrollOpenedThreadToBottom(){const root=$('#conversation'),generation=activeThreadSyncGeneration,apply=()=>{if(generation===activeThreadSyncGeneration)root.scrollTop=root.scrollHeight};requestAnimationFrame(()=>{apply();requestAnimationFrame(apply)})}
function formatAge(ts){const s=Math.max(0,Date.now()/1000-ts);if(s<60)return'now';if(s<3600)return Math.floor(s/60)+'m';if(s<86400)return Math.floor(s/3600)+'h';return new Date(ts*1000).toLocaleDateString(undefined,{month:'short',day:'numeric'})}
function escapeHtml(v=''){return String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function toast(text,duration=2200){const e=$('#toast');e.textContent=text;e.classList.add('show');clearTimeout(toast.t);toast.t=setTimeout(()=>e.classList.remove('show'),duration)}
function syncSummaryPanel(){const workspace=state.projectless?'No project':($('#projectName').textContent||'Local workspace');$('#summaryWorkspace').textContent=workspace;$('#summaryBranch').textContent=state.projectless?'':state.active?.source==='remote'?'Remote workspace':'Local workspace'}
function overlayPanelsEnabled(){return matchMedia('(max-width:1200px)').matches}
function setOverlayBackgroundInert(inert){
  $('.topbar').inert=inert;
  $('#sidebar').inert=inert||sidebarClosed();
  const contentInert=inert||document.body.classList.contains('mobile-sidebar-open');
  $('.conversation-shell').inert=contentInert;
  $('.bottom-panel').inert=contentInert||$('.bottom-panel').hidden;
  syncPanelResizers();
}
function focusPanel(panel,closeButton){if(!overlayPanelsEnabled())return;setOverlayBackgroundInert(true);panel.setAttribute('aria-modal','true');requestAnimationFrame(()=>closeButton.focus())}
function restorePanelFocus(panel,target){panel.setAttribute('aria-modal','false');if(!document.body.classList.contains('side-panel-open')&&!document.body.classList.contains('summary-panel-open'))setOverlayBackgroundInert(false);if(overlayPanelsEnabled()&&target?.isConnected)requestAnimationFrame(()=>target.focus())}
function syncOverlayPanelMode(){const overlay=overlayPanelsEnabled(),sideOpen=document.body.classList.contains('side-panel-open'),summaryOpen=document.body.classList.contains('summary-panel-open');setOverlayBackgroundInert(overlay&&(sideOpen||summaryOpen));$('#sidePanel').setAttribute('aria-modal',String(overlay&&sideOpen));$('#summaryPanel').setAttribute('aria-modal',String(overlay&&summaryOpen));if(overlay){const panel=summaryOpen?$('#summaryPanel'):sideOpen?$('#sidePanel'):null,close=summaryOpen?$('#closeSummaryPanel'):sideOpen?$('#closeSidePanel'):null;if(panel&&close&&!panel.contains(document.activeElement))requestAnimationFrame(()=>close.focus())}syncPanelResizers();renderChanges()}
function setBrowserStatus(text,tone='ready'){const status=$('#browserStatus');status.dataset.tone=tone;$('#browserStatusText').textContent=text}
function updateBrowserControls(){const current=browserState.history[browserState.index]||'';$('#browserBack').disabled=browserState.index<=0;$('#browserForward').disabled=browserState.index<0||browserState.index>=browserState.history.length-1;$('#browserRefresh').disabled=!current;for(const link of [$('#browserOpenExternal'),$('#browserNoticeExternal')]){link.hidden=!current;if(current)link.href=current}}
function showBrowserNotice(title,description){$('#browserNoticeTitle').textContent=title;$('#browserNoticeDescription').textContent=description;$('#browserNotice').hidden=false;$('#browserLoading').hidden=true;endPending($('#browserFrameShell'));setBrowserStatus(title,'error')}
function finishBrowserLoad(requestId){if(requestId!==browserState.loadRequest)return;clearTimeout(browserState.loadTimer);$('#browserLoading').hidden=true;$('#browserNotice').hidden=true;endPending($('#browserFrameShell'));setBrowserStatus('Loaded. If the page is blank, the site may block embedding.','loaded')}
function navigateBrowser(value,{push=true}={}){const result=normalizeBrowserUrl(value);if(result.error){showBrowserNotice('Invalid address',result.error);$('#browserUrl').setAttribute('aria-invalid','true');return false}const url=result.url;$('#browserUrl').removeAttribute('aria-invalid');$('#browserUrl').value=url;if(push&&browserState.history[browserState.index]!==url){browserState.history=browserState.history.slice(0,browserState.index+1);browserState.history.push(url);browserState.index=browserState.history.length-1}const requestId=++browserState.loadRequest,frame=$('#browserFrame');clearTimeout(browserState.loadTimer);$('#browserEmpty').hidden=true;$('#browserNotice').hidden=true;$('#browserLoading').hidden=false;frame.hidden=false;frame.setAttribute('sandbox',browserSandboxFor(url,location.href));beginPending($('#browserFrameShell'));setBrowserStatus('Loading page...','loading');updateBrowserControls();frame.onload=()=>finishBrowserLoad(requestId);frame.onerror=()=>requestId===browserState.loadRequest&&showBrowserNotice('Page could not be loaded','The site did not complete the embedded request. Open it externally to continue.');frame.src=url;browserState.loadTimer=setTimeout(()=>{if(requestId===browserState.loadRequest)showBrowserNotice('Page may have blocked embedding','This site did not finish loading in the panel. It may block embedded browsers; you can open it externally instead.')},10000);return true}
function moveBrowserHistory(delta){const next=browserState.index+delta;if(next<0||next>=browserState.history.length)return;browserState.index=next;navigateBrowser(browserState.history[next],{push:false});updateBrowserControls()}
function sidePanelKindLabel(kind){return kind==='launcher'?t('New tab'):t(sidePanelFeatureMeta[kind]?.title||'New tab')}
function sidePanelTabId(kind){return kind==='review'?'reviewTab':`sidePanelTab-${kind}`}
function getSidePanelTabNode(kind){
  if(sidePanelTabNodes.has(kind))return sidePanelTabNodes.get(kind);
  const meta=sidePanelFeatureMeta[kind];if(!meta)return null;
  const item=document.createElement('div');item.className='side-panel-tab-item';item.setAttribute('role','presentation');
  const tab=document.createElement('button');tab.type='button';tab.className='side-panel-tab';tab.id=sidePanelTabId(kind);tab.dataset.sidePanelTab=kind;tab.setAttribute('role','tab');tab.setAttribute('aria-controls',sidePanelPanelIds[kind]);tab.setAttribute('aria-selected','false');tab.tabIndex=-1;
  tab.innerHTML=kind==='review'?`${escapeHtml(t(meta.title))} <span id="changeCount">${state.activeReview?.fileCount??state.changes.size}</span>`:escapeHtml(t(meta.title));
  tab.onclick=()=>setSidePanelView(kind);
  const close=document.createElement('button');close.type='button';close.className='side-panel-tab-close';close.dataset.sidePanelClose=kind;close.innerHTML=codexIcon('x');
  close.onclick=event=>{event.stopPropagation();closeSidePanelTab(kind,{focus:true,explicit:true})};
  item.append(tab,close);
  const entry={item,tab,close};sidePanelTabNodes.set(kind,entry);return entry;
}
function syncSidePanelTabs(view){
  const list=$('.side-panel-tabs'),launcher=$('#newTab'),launcherSelected=view==='launcher';
  launcher.classList.toggle('active',launcherSelected);launcher.setAttribute('aria-selected',String(launcherSelected));launcher.tabIndex=launcherSelected?0:-1;
  for(const [kind,entry] of sidePanelTabNodes)if(!sidePanelOpenKinds.includes(kind))entry.item.remove();
  let prev=launcher;
  for(const kind of sidePanelOpenKinds){
    const entry=getSidePanelTabNode(kind);if(!entry)continue;
    const selected=kind===view,label=sidePanelKindLabel(kind);
    if(entry.item.parentNode!==list||prev.nextElementSibling!==entry.item)list.insertBefore(entry.item,prev.nextElementSibling);
    prev=entry.item;
    entry.tab.classList.toggle('active',selected);entry.tab.setAttribute('aria-selected',String(selected));entry.tab.tabIndex=selected?0:-1;
    entry.close.setAttribute('aria-label',`Close ${label}`);entry.close.title=`Close ${label}`;
    document.getElementById(sidePanelPanelIds[kind])?.setAttribute('aria-labelledby',entry.tab.id);
  }
  (view==='launcher'?launcher:sidePanelTabNodes.get(view)?.tab)?.scrollIntoView({block:'nearest',inline:'nearest'});
}
function ensureSidePanelTab(kind){if(!sidePanelFeatureMeta[kind])return;if(!sidePanelOpenKinds.includes(kind))sidePanelOpenKinds.push(kind);syncSidePanelTabs(sidePanelActiveKind)}
function setSidePanelView(view,title,{focusTab=false}={}){
  if(view!=='launcher'&&!sidePanelFeatureMeta[view])view='launcher';
  if(view!=='launcher'&&!sidePanelOpenKinds.includes(view))sidePanelOpenKinds.push(view);
  sidePanelActiveKind=view;
  for(const [kind,id] of Object.entries(sidePanelPanelIds)){const node=$(`#${id}`);if(node)node.hidden=kind!==view}
  syncSidePanelTabs(view);
  $('#sidePanelTitle').textContent=title||sidePanelKindLabel(view);
  renderChanges();
  if(view==='files')renderSideFiles(true);
  if(view==='terminal')requestAnimationFrame(()=>{initializeTerminal(terminalStates.side);fitTerminal(terminalStates.side);if(!focusTab&&!$('#sidePanel').hidden)terminalStates.side.term?.focus()});
  if(view==='side-task')renderSideTasks();
  if(focusTab)(view==='launcher'?$('#newTab'):getSidePanelTabNode(view)?.tab)?.focus();
}
function closeSidePanelTab(kind,{focus=false,explicit=false}={}){
  const index=sidePanelOpenKinds.indexOf(kind);if(index<0)return;
  if(kind==='review'&&explicit)reviewTabDismissed=true;
  const entry=sidePanelTabNodes.get(kind),hadFocus=Boolean(entry?.item.contains(document.activeElement));
  sidePanelOpenKinds.splice(index,1);entry?.item.remove();
  if(sidePanelActiveKind===kind){
    const next=sidePanelOpenKinds[Math.min(index,sidePanelOpenKinds.length-1)]||'launcher',panel=$('#sidePanel');
    setSidePanelView(next,'',{focusTab:!panel.hidden&&(focus||hadFocus)});
  }else{syncSidePanelTabs(sidePanelActiveKind);if(hadFocus)(getSidePanelTabNode(sidePanelActiveKind)?.tab||$('#newTab'))?.focus()}
  renderChanges();
}
function handleSidePanelTabsKeydown(event){
  const current=event.target.closest('.side-panel-tab');if(!current)return;
  const tabs=[...document.querySelectorAll('.side-panel-tabs .side-panel-tab')],index=tabs.indexOf(current);if(index<0)return;
  let target=null;
  if(event.key==='ArrowRight')target=tabs[(index+1)%tabs.length];
  else if(event.key==='ArrowLeft')target=tabs[(index-1+tabs.length)%tabs.length];
  else if(event.key==='Home')target=tabs[0];
  else if(event.key==='End')target=tabs.at(-1);
  else if(event.key==='Delete'&&current.dataset.sidePanelTab!=='launcher'){event.preventDefault();closeSidePanelTab(current.dataset.sidePanelTab,{focus:true,explicit:true});return}
  if(target){event.preventDefault();setSidePanelView(target.dataset.sidePanelTab,'',{focusTab:true})}
}
function openBrowserPanel(){ensureSidePanelTab('browser');setSidePanelOpen(true,false);setSidePanelView('browser',t('Browser'));updateBrowserControls();if(browserState.index<0&&!overlayPanelsEnabled())requestAnimationFrame(()=>$('#browserUrl').focus())}
function openReviewPanel(review=null){state.activeReview=review||[...state.turnDiffs.values()].at(-1)||state.activeReview;reviewTabDismissed=false;ensureSidePanelTab('review');setSidePanelOpen(true,false);setSidePanelView('review',t('Review'))}
function loadPanelResizeSize(key,fallback){const base=typeof fallback==='function'?fallback():fallback;try{const value=Number(localStorage.getItem(key));return Number.isFinite(value)&&value>0?value:base}catch{return base}}
function createPanelResizer({handleId,panelId,axis,sign,cssVar,storageKey,defaultSize,limits,enabled,dragClass,onApply}){
  let preferred=loadPanelResizeSize(storageKey,defaultSize),value=preferred,drag=null;
  const handle=()=>document.getElementById(handleId),panel=()=>document.getElementById(panelId);
  const refreshAria=()=>{const {min,max}=limits(),h=handle();if(h){h.setAttribute('aria-valuemin',String(min));h.setAttribute('aria-valuemax',String(max));h.setAttribute('aria-valuenow',String(value))}};
  const present=(size)=>{
    const {min,max}=limits();value=Math.min(max,Math.max(min,Math.round(size)));
    document.documentElement.style.setProperty(cssVar,`${value}px`);
    refreshAria();
    onApply?.();return value;
  };
  const persist=size=>{try{localStorage.setItem(storageKey,String(size))}catch{}};
  const stop=()=>{
    if(!drag)return;
    const pointerId=drag.pointerId;void document.documentElement.offsetWidth;drag=null;
    const h=handle();try{if(h?.hasPointerCapture(pointerId))h.releasePointerCapture(pointerId)}catch{}
    document.body.classList.remove(dragClass);
  };
  const cancelDrag=()=>{
    if(!drag)return;
    const {preferred:previousPreference,size:previousSize,stored}=drag;
    preferred=previousPreference;present(previousSize);
    try{if(stored===null)localStorage.removeItem(storageKey);else localStorage.setItem(storageKey,stored)}catch{}
    stop();
  };
  const commitDrag=()=>{if(!drag)return;if(!drag.moved||Math.abs(value-drag.size)<1){stop();return}preferred=value;persist(preferred);stop()};
  const sync=()=>{
    const active=enabled(),blocked=overlayPanelsEnabled()&&document.body.matches('.side-panel-open,.summary-panel-open'),h=handle(),shown=active&&!blocked;
    if(h){h.hidden=!shown;h.tabIndex=shown?0:-1;if(blocked)h.setAttribute('aria-disabled','true');else h.removeAttribute('aria-disabled')}
    if(!shown&&drag){cancelDrag();return}
    present(preferred);
  };
  handle().addEventListener('pointerdown',event=>{
    if(!enabled()||event.button!==0||drag)return;
    event.preventDefault();
    const rect=panel().getBoundingClientRect();let stored=null;try{stored=localStorage.getItem(storageKey)}catch{}
    drag={pointerId:event.pointerId,coord:axis==='x'?event.clientX:event.clientY,size:axis==='x'?rect.width:rect.height,preferred,stored,moved:false};
    document.body.classList.add(dragClass);try{handle().setPointerCapture(event.pointerId)}catch{}
  });
  addEventListener('pointermove',event=>{
    if(!drag||event.pointerId!==drag.pointerId)return;
    drag.moved=true;present(drag.size+sign*((axis==='x'?event.clientX:event.clientY)-drag.coord));
  });
  const endDrag=event=>{
    if(!drag||(event&&event.pointerId!==undefined&&event.pointerId!==drag.pointerId))return;
    commitDrag();
  };
  addEventListener('pointerup',endDrag);addEventListener('pointercancel',endDrag);
  handle().addEventListener('lostpointercapture',endDrag);
  addEventListener('keydown',event=>{
    if(event.key!=='Escape'||!drag)return;
    event.preventDefault();event.stopImmediatePropagation();cancelDrag();
  },true);
  handle().addEventListener('keydown',event=>{
    const {min,max}=limits(),growKey=axis==='x'?(sign>0?'ArrowRight':'ArrowLeft'):(sign>0?'ArrowDown':'ArrowUp'),shrinkKey=axis==='x'?(sign>0?'ArrowLeft':'ArrowRight'):(sign>0?'ArrowUp':'ArrowDown');
    let next=null;if(event.key===growKey)next=value+PANEL_RESIZE_STEP;else if(event.key===shrinkKey)next=value-PANEL_RESIZE_STEP;else if(event.key==='Home')next=min;else if(event.key==='End')next=max;
    if(next!==null){event.preventDefault();preferred=present(next);persist(preferred)}
  });
  return {sync,refreshAria};
}
function targetTrackWidth(name){return parseFloat(getComputedStyle(document.body).getPropertyValue(name))||0}
const panelResizers=[
  createPanelResizer({handleId:'sidePanelResize',panelId:'sidePanel',axis:'x',sign:-1,cssVar:'--side-panel-w',storageKey:'codex-webui-side-panel-width',defaultSize:340,
    limits:()=>{const sidebarWidth=overlayPanelsEnabled()||document.body.classList.contains('sidebar-collapsed')?0:targetTrackWidth('--sidebar-w');return {min:280,max:Math.max(280,Math.min(800,Math.floor(innerWidth-sidebarWidth-440)))}},
    enabled:()=>!overlayPanelsEnabled()&&document.body.classList.contains('side-panel-open'),dragClass:'side-panel-resizing',onApply:()=>requestAnimationFrame(()=>fitTerminal(terminalStates.side))}),
  createPanelResizer({handleId:'sidebarResize',panelId:'sidebar',axis:'x',sign:1,cssVar:'--sidebar-w-size',storageKey:'codex-webui-sidebar-width',defaultSize:275,
    limits:()=>{const rightWidth=overlayPanelsEnabled()?0:targetTrackWidth('--right-panel-w');return {min:200,max:Math.max(200,Math.min(480,Math.floor(innerWidth-rightWidth-440)))}},
    enabled:()=>!document.documentElement.classList.contains('mobile-device')&&innerWidth>720&&!document.body.classList.contains('sidebar-collapsed'),dragClass:'sidebar-resizing'}),
  createPanelResizer({handleId:'bottomPanelResize',panelId:'bottomPanel',axis:'y',sign:-1,cssVar:'--bottom-panel-h-size',storageKey:'codex-webui-bottom-panel-height',defaultSize:()=>Math.min(innerHeight*.34,300),
    limits:()=>({min:120,max:Math.max(120,Math.floor(innerHeight-46-220))}),
    enabled:()=>!$('#bottomPanel')?.hidden,dragClass:'bottom-panel-resizing',onApply:()=>requestAnimationFrame(()=>fitTerminal(terminalStates.bottom))}),
];
function syncPanelResizers(){for(const resizer of panelResizers)resizer.sync();for(const resizer of panelResizers)resizer.refreshAria()}
let sideFilesRoot;
let sideFilesController;
function showFileTreeStatus(container,message,pending=false){
  const status=document.createElement('div');
  status.className='files-tree-status'+(pending?' inline-pending':'');
  status.setAttribute('role','status');
  status.textContent=t(message);
  container.replaceChildren(status);
}
async function loadFileTreeLevel(container,root,path,signal){
  const finish=beginPending(container);
  showFileTreeStatus(container,'Loading files…',true);
  try{
    const query=new URLSearchParams({workspaceRoot:root,path});
    const response=await fetch(`/api/folders?${query}`,{signal,cache:'no-store'});
    if(!response.ok)throw new Error('Could not load files');
    const {folders,files=[]}=await response.json();
    if(signal.aborted)return false;
    const entries=document.createDocumentFragment();
    for(const folder of folders){
      const directory=document.createElement('details');
      const summary=document.createElement('summary');
      summary.className='files-tree-row';
      summary.innerHTML=`${codexIcon('chevronRight','files-tree-chevron')}${codexIcon('folderOpen')}<span>${escapeHtml(folder.name)}</span>`;
      const children=document.createElement('div');
      children.className='files-tree-children';
      directory.append(summary,children);
      directory.ontoggle=async()=>{
        if(!directory.open||directory.dataset.loaded||signal.aborted)return;
        directory.dataset.loaded='true';
        if(!await loadFileTreeLevel(children,root,folder.path,signal))delete directory.dataset.loaded;
      };
      entries.append(directory);
    }
    for(const file of files){
      const link=document.createElement('a');
      link.className='files-tree-row files-tree-file';
      link.href=localDownloadUrl(encodeURIComponent(file.path),root);
      link.download=file.name;
      link.innerHTML=`${codexIcon('file')}<span>${escapeHtml(file.name)}</span>`;
      entries.append(link);
    }
    if(entries.childNodes.length)container.replaceChildren(entries);
    else showFileTreeStatus(container,'This folder is empty');
    return true;
  }catch{
    if(!signal.aborted)showFileTreeStatus(container,'Could not load files');
    return false;
  }finally{finish()}
}
function renderSideFiles(force=false){
  if($('#filesPanel').hidden||$('#sidePanel').hidden)return;
  const root=state.active
    ? (state.active.projectless?null:state.active.cwd)
    : (state.projectless?null:state.workspaceContext?.cwd);
  if(!force&&root===sideFilesRoot)return;
  sideFilesRoot=root;
  sideFilesController?.abort();
  const heading=$('#filesPanelRoot'),tree=$('#filesTree');
  heading.hidden=!root;
  heading.textContent=root?shortPath(root):'';
  heading.title=root||'';
  if(!root){showFileTreeStatus(tree,'No project folder for this chat');return}
  sideFilesController=new AbortController();
  loadFileTreeLevel(tree,root,root,sideFilesController.signal);
}
function openUtilityPanel(kind){
  if(kind==='browser'){openBrowserPanel();return}
  const title={terminal:'Terminal','side-task':'Side tasks',files:'Files'}[kind];
  if(!title)return;
  ensureSidePanelTab(kind);
  setSidePanelOpen(true,false);
  setSidePanelView(kind,t(title));
}
function setSidePanelOpen(open,reset=true){const panel=$('#sidePanel'),trigger=$('#toggleSidePanel'),wasOpen=!panel.hidden;panel.inert=!open;if(open){setMobileSidebarOpen(false);setSummaryPanelOpen(false);if(!wasOpen){sidePanelReturnFocus=document.activeElement instanceof HTMLElement?document.activeElement:trigger;panel.hidden=false;document.body.classList.add('side-panel-open');trigger.setAttribute('aria-pressed','true');trigger.setAttribute('aria-expanded','true')}if(reset)setSidePanelView('launcher','New tab');if(!wasOpen)focusPanel(panel,$('#closeSidePanel'))}else{panel.hidden=true;document.body.classList.remove('side-panel-open','review-split-open');trigger.setAttribute('aria-pressed','false');trigger.setAttribute('aria-expanded','false');restorePanelFocus(panel,sidePanelReturnFocus);sidePanelReturnFocus=null}syncPanelResizers()}
function setSummaryPanelOpen(open){const panel=$('#summaryPanel'),trigger=$('#toggleSummaryPanel');panel.inert=!open;if(open){setMobileSidebarOpen(false);setSidePanelOpen(false,false);summaryPanelReturnFocus=document.activeElement instanceof HTMLElement?document.activeElement:trigger;panel.hidden=false;document.body.classList.add('summary-panel-open');trigger.setAttribute('aria-pressed','true');trigger.setAttribute('aria-expanded','true');syncSummaryPanel();focusPanel(panel,$('#closeSummaryPanel'))}else{panel.hidden=true;document.body.classList.remove('summary-panel-open');trigger.setAttribute('aria-pressed','false');trigger.setAttribute('aria-expanded','false');restorePanelFocus(panel,summaryPanelReturnFocus);summaryPanelReturnFocus=null}syncPanelResizers()}
function closeImageViewer(){const dialog=$('#imageViewer');if(dialog.open)dialog.close()}
function openImageViewer(source,title='Image',path=''){const dialog=$('#imageViewer'),image=$('#imageViewerImage');imageViewerReturnFocus=document.activeElement instanceof HTMLElement?document.activeElement:null;$('#imageViewerTitle').textContent=title||'Image';$('#imageViewerPath').textContent=path||title||'';$('#imageViewerError').hidden=true;image.hidden=false;image.alt=title||'';image.src=source;$('#imageViewerOriginal').href=source;if(!dialog.open)dialog.showModal();requestAnimationFrame(()=>$('#closeImageViewer').focus())}
const MAX_FILE_PREVIEW_BYTES=512*1024;
let filePreviewRequest;
async function readFilePreview(response){
  const reader=response.body.getReader(),decoder=new TextDecoder();
  let bytes=0,text='';
  while(true){
    const {value,done}=await reader.read();
    if(done)return {text:text+decoder.decode(),truncated:false};
    const remaining=MAX_FILE_PREVIEW_BYTES-bytes;
    if(value.byteLength>remaining){
      text+=decoder.decode(value.subarray(0,remaining));
      await reader.cancel();
      return {text,truncated:true};
    }
    bytes+=value.byteLength;
    text+=decoder.decode(value,{stream:true});
  }
}
function showFilePreviewText(container,text,lineStart,lineEnd){
  const pre=document.createElement('pre');
  pre.className='file-preview-text';
  container.replaceChildren(pre);
  const lines=lineStart?text.split('\n'):null;
  if(!lines||lineStart>lines.length){pre.textContent=text;return}
  const end=Math.max(lineStart,lineEnd||0),mark=document.createElement('mark');
  mark.textContent=lines.slice(lineStart-1,end).join('\n');
  const prefix=lineStart>1?lines.slice(0,lineStart-1).join('\n')+'\n':'';
  const suffix=end<lines.length?'\n'+lines.slice(end).join('\n'):'';
  pre.append(prefix,mark,suffix);
  mark.scrollIntoView({block:'center'});
}
async function openFilePreview(link){
  const url=URL.canParse(link.dataset.filePreview,location.origin)?new URL(link.dataset.filePreview,location.origin):null;
  if(!url)return;
  if(url.origin!==location.origin||url.pathname!=='/api/files/download')return;
  const dialog=$('#filePreview'),status=$('#filePreviewStatus'),content=$('#filePreviewContent');
  const path=link.dataset.fileReference||link.dataset.fileDownload||'';
  const filename=link.getAttribute('download')||path.split(/[\\/]/).at(-1)||t('File preview');
  const lineStart=Number(link.dataset.fileLineStart)||null,lineEnd=Number(link.dataset.fileLineEnd)||null;
  filePreviewRequest?.abort();
  const request=new AbortController();
  filePreviewRequest=request;
  $('#filePreviewTitle').textContent=filename;
  $('#filePreviewPath').textContent=path;
  const download=$('#filePreviewDownload');
  download.href=url.href;
  download.download=filename;
  content.className='';
  content.replaceChildren();
  status.hidden=false;
  status.textContent=t('Loading preview…');
  const finish=beginPending(status);
  if(!dialog.open)dialog.showModal();
  dialog.querySelector('.file-preview-stage').scrollTop=0;
  try{
    const response=await fetch(url,{signal:request.signal,cache:'no-store'});
    if(!response.ok)throw new Error('Preview unavailable');
    const {text,truncated}=await readFilePreview(response);
    if(request.signal.aborted)return;
    status.hidden=!truncated&&Boolean(text);
    status.textContent=t(truncated?'Showing the first 512 KiB. Download for the full file.':'This file is empty');
    if(link.hasAttribute('data-file-markdown')&&!lineStart){
      content.className='message-text';
      content.innerHTML=renderFileMarkdown(text);
      for(const anchor of content.querySelectorAll('a[href]')){
        anchor.target='_blank';
        anchor.rel='noopener noreferrer';
      }
    }else showFilePreviewText(content,text,lineStart,lineEnd);
  }catch{
    if(request.signal.aborted)return;
    status.hidden=false;
    status.textContent=t('File preview could not be loaded');
  }finally{finish()}
}
$('#filePreview').addEventListener('click',event=>{if(event.target===event.currentTarget)event.currentTarget.close()});
$('#filePreview').addEventListener('close',()=>{if(!$('#filePreview').open)filePreviewRequest?.abort()});
function currentTerminalCwd(){const path=state.active?.cwd||localStorage.getItem('codex-webui-project')||state.config.defaultCwd||$('#projectPath').textContent||'.';return path.startsWith('~')?state.config.home+path.slice(1):path}
function terminalIsVisible(terminalState){const host=$(`#${terminalState.hostId}`),panel=$(`#${terminalState.panelId}`);return host&&!host.hidden&&panel&&!panel.hidden}
function fitTerminal(terminalState){const host=$(`#${terminalState.hostId}`);if(!terminalState.fit||!terminalIsVisible(terminalState)||host.clientWidth<1||host.clientHeight<1)return;try{terminalState.fit.fit()}catch{}}
function sendTerminalResize(terminalState){const ws=terminalState.ws,term=terminalState.term;if(ws?.readyState===WebSocket.OPEN&&term)ws.send(JSON.stringify({type:'resize',cols:term.cols,rows:term.rows}))}
function connectTerminal(terminalState){if(terminalState.ws&&[WebSocket.OPEN,WebSocket.CONNECTING].includes(terminalState.ws.readyState))return;clearTimeout(terminalState.reconnectTimer);const proto=location.protocol==='https:'?'wss:':'ws:',host=$(`#${terminalState.hostId}`),ws=new WebSocket(`${proto}//${location.host}/terminal?cwd=${encodeURIComponent(currentTerminalCwd())}`);terminalState.ws=ws;ws.binaryType='arraybuffer';host.dataset.connected='false';ws.onopen=()=>{host.dataset.connected='true';requestAnimationFrame(()=>{fitTerminal(terminalState);sendTerminalResize(terminalState);terminalState.term?.focus()})};ws.onmessage=async event=>{const data=event.data instanceof Blob?new Uint8Array(await event.data.arrayBuffer()):event.data instanceof ArrayBuffer?new Uint8Array(event.data):String(event.data);terminalState.term?.write(data)};ws.onerror=()=>ws.close();ws.onclose=()=>{host.dataset.connected='false';if(terminalState.ws===ws)terminalState.ws=null;if(terminalIsVisible(terminalState))terminalState.reconnectTimer=setTimeout(()=>connectTerminal(terminalState),1000)}}
function initializeTerminal(terminalState){if(terminalState.term){connectTerminal(terminalState);requestAnimationFrame(()=>fitTerminal(terminalState));return}const dark=matchMedia('(prefers-color-scheme:dark)').matches,host=$(`#${terminalState.hostId}`),term=new Terminal({cursorBlink:!reducedMotion.matches,cursorStyle:'block',fontFamily:'ui-monospace, "SFMono-Regular", "SF Mono", Menlo, Consolas, monospace',fontSize:12,lineHeight:1.2,scrollback:5000,theme:dark?{background:'#181818',foreground:'#f2f2f2',cursor:'#f2f2f2',selectionBackground:'#3b4a5a'}:{background:'#ffffff',foreground:'#0d0d0d',cursor:'#0d0d0d',selectionBackground:'#c8dcf4'}}),fit=new FitAddon;term.loadAddon(fit);term.open(host);terminalState.term=term;terminalState.fit=fit;term.onData(data=>{const ws=terminalState.ws;if(ws?.readyState===WebSocket.OPEN)ws.send(new TextEncoder().encode(data))});term.onResize(()=>sendTerminalResize(terminalState));terminalState.resizeObserver=new ResizeObserver(()=>requestAnimationFrame(()=>fitTerminal(terminalState)));terminalState.resizeObserver.observe(host);connectTerminal(terminalState);globalThis.__codexTerminals=terminalStates;if(terminalState===terminalStates.bottom)globalThis.__codexTerminal={term,fit,state:terminalState}}
function setBottomPanelView(kind='launcher'){const launcher=kind==='launcher',terminal=kind==='terminal',labels={browser:['Browser','globe','Open Browser from the right panel to keep it beside the chat.'],files:['Files','folderOpen','Choose or switch the local project folder available to this WebUI.']};$('#bottomPanelLauncher').hidden=!launcher;$('#terminalHost').hidden=!terminal;$('#bottomPanelUtility').hidden=launcher||terminal;$('#bottomPanelTab').textContent=launcher?'New tab':terminal?'Terminal':labels[kind]?.[0]||'New tab';if(launcher)return;bottomPanelLastView=kind;if(terminal){initializeTerminal(terminalStates.bottom);requestAnimationFrame(()=>{fitTerminal(terminalStates.bottom);terminalStates.bottom.term?.focus()});return}const[title,icon,description]=labels[kind];$('#bottomPanelIcon').innerHTML=codexIcon(icon);$('#bottomPanelUtilityTitle').textContent=title;$('#bottomPanelDescription').textContent=description;const action=$('#bottomPanelAction');action.hidden=kind!=='files';action.textContent='Choose project folder';action.onclick=kind==='files'?openFolderPicker:null}
function setBottomPanelOpen(open){const panel=$('#bottomPanel');panel.inert=!open;panel.hidden=!open;document.body.classList.toggle('bottom-panel-open',open);$('#toggleBottomPanel').setAttribute('aria-pressed',String(open));$('#toggleBottomPanel').setAttribute('aria-expanded',String(open));if(open)setBottomPanelView(bottomPanelLastView||'launcher');syncPanelResizers()}
function sidebarClosed(){return document.documentElement.classList.contains('mobile-device')?!document.body.classList.contains('mobile-sidebar-open'):document.body.classList.contains('sidebar-collapsed')}
function setMobileSidebarOpen(open){
  if(!document.documentElement.classList.contains('mobile-device'))return;
  const toggle=$('#toggleSidebar');
  document.body.classList.toggle('mobile-sidebar-open',open);
  toggle.setAttribute('aria-expanded',String(open));
  const panelOpen=document.body.matches('.side-panel-open,.summary-panel-open');
  setOverlayBackgroundInert(overlayPanelsEnabled()&&panelOpen);
  if(!open){
    if($('#sidebar').contains(document.activeElement)||$('#sidebarSearchPanel').contains(document.activeElement))toggle.focus();
    setSidebarSearchOpen(false);
    setSidebarHelpOpen(false);
    toggleAccountMenu(false);
  }
}
function setDesktopSidebarCollapsed(collapsed,{persist=true}={}){
  document.body.classList.toggle('sidebar-collapsed',collapsed);
  $('#toggleSidebar').setAttribute('aria-expanded',String(!collapsed));
  if(persist)try{localStorage.setItem(SIDEBAR_COLLAPSED_KEY,String(collapsed))}catch{}
  if(collapsed){
    if($('#sidebar').contains(document.activeElement))$('#toggleSidebar').focus();
    setSidebarHelpOpen(false);
    toggleAccountMenu(false);
  }
  setOverlayBackgroundInert(overlayPanelsEnabled()&&document.body.matches('.side-panel-open,.summary-panel-open'));
  syncPanelResizers();
}
$('#toggleSidebar').onclick=()=>{if(document.documentElement.classList.contains('mobile-device'))setMobileSidebarOpen($('#toggleSidebar').getAttribute('aria-expanded')==='false');else setDesktopSidebarCollapsed(!document.body.classList.contains('sidebar-collapsed'))};
$('#sidebarBackdrop').onclick=()=>setMobileSidebarOpen(false);
function setSidebarSearchOpen(open){const panel=$('#sidebarSearchPanel'),input=$('#threadSearch');panel.hidden=!open;$('#sidebarSearchButton').setAttribute('aria-expanded',String(open));if(open){if(document.documentElement.classList.contains('mobile-device'))setMobileSidebarOpen(true);else if(document.body.classList.contains('sidebar-collapsed'))setDesktopSidebarCollapsed(false);requestAnimationFrame(()=>input.focus());return}if(input.value){input.value='';renderThreads()}}
function setSidebarHelpOpen(open){$('#sidebarHelpMenu').hidden=!open;$('#sidebarHelpButton').setAttribute('aria-expanded',String(open))}

syncPanelResizers();
$('#newTab').onclick=()=>setSidePanelView('launcher','New tab');$('.side-panel-tabs').addEventListener('keydown',handleSidePanelTabsKeydown);$('#openSidePanelTab').onclick=()=>setSidePanelView('launcher','New tab');for(const action of document.querySelectorAll('[data-side-panel-action]'))action.onclick=()=>{action.dataset.sidePanelAction==='review'?openReviewPanel():openUtilityPanel(action.dataset.sidePanelAction);if(overlayPanelsEnabled())requestAnimationFrame(()=>$('#closeSidePanel').focus())};
$('#browserAddressForm').onsubmit=event=>{event.preventDefault();navigateBrowser($('#browserUrl').value)};$('#browserBack').onclick=()=>moveBrowserHistory(-1);$('#browserForward').onclick=()=>moveBrowserHistory(1);$('#browserRefresh').onclick=()=>browserState.index>=0&&navigateBrowser(browserState.history[browserState.index],{push:false});$('#bottomPanelTab').onclick=()=>setBottomPanelView();for(const action of document.querySelectorAll('[data-bottom-panel-action]'))action.onclick=()=>setBottomPanelView(action.dataset.bottomPanelAction);$('#reviewMode').onclick=()=>{reviewPreferences.mode=reviewPreferences.mode==='unified'?'split':'unified';saveReviewPreferences();renderChanges()};$('#reviewWrap').onclick=()=>{reviewPreferences.wrap=!reviewPreferences.wrap;saveReviewPreferences();renderChanges()};$('#reviewExpand').onclick=()=>{reviewPreferences.expanded=!reviewPreferences.expanded;saveReviewPreferences();renderChanges()};$('#reviewPatch').onclick=applyActiveReviewPatch;$('#composer').addEventListener('submit',submitPrompt);$('#prompt').addEventListener('input',handlePromptInput);$('#prompt').addEventListener('keydown',handlePromptKeydown);$('#threadSearch').addEventListener('input',renderThreads);$('#modelButton').addEventListener('click',toggleModelMenu);$('#modeButton').onclick=togglePermissionMenu;$('#confirmFullAccess').onclick=()=>{const action=pendingFullAccessAction;$('#fullAccessDialog').close();if(action==='enable')setPermissionVisibility('fullAccess',true);else setPermissionMode('full-access');pendingFullAccessAction='select'};$('#fullAccessDialog').addEventListener('close',()=>{pendingFullAccessAction='select';syncPermissionSettings()});document.querySelector('[data-composer-control="dictation"]').onclick=()=>toast('Dictation requires the native desktop audio bridge.');$('#newTask').onclick=startNewTask;$('#projectButton').onclick=openFolderPicker;$('#composerProjectButton').onclick=openFolderPicker;$('#projectlessOption').onclick=useProjectless;$('#accountButton').onclick=e=>{e.stopPropagation();if(state.account?.type==='chatgpt')toggleAccountMenu();else openSettings('general')};$('#folderGo').onclick=()=>loadFolders($('#folderPathInput').value);$('#folderPathInput').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();loadFolders(e.currentTarget.value)}};$('#folderUp').onclick=()=>folderBrowse.parent&&loadFolders(folderBrowse.parent);$('#folderConfirm').onclick=useSelectedFolder;$('#toggleSummaryPanel').onclick=()=>setSummaryPanelOpen($('#summaryPanel').hidden);$('#closeImageViewer').onclick=closeImageViewer;$('#imageViewerImage').onload=()=>{$('#imageViewerImage').hidden=false;$('#imageViewerError').hidden=true};$('#imageViewerImage').onerror=()=>{$('#imageViewerImage').hidden=true;$('#imageViewerError').hidden=false};$('#imageViewer').addEventListener('click',event=>{if(event.target===event.currentTarget)closeImageViewer()});$('#imageViewer').addEventListener('close',()=>{const image=$('#imageViewerImage');image.removeAttribute('src');if(imageViewerReturnFocus?.isConnected)imageViewerReturnFocus.focus();imageViewerReturnFocus=null});
$('#productModeButton').onclick=()=>toast('Codex mode');$('#sidebarSearchButton').onclick=event=>{event.stopPropagation();setSidebarSearchOpen($('#sidebarSearchPanel').hidden)};$('#sidebarSearchClose').onclick=()=>setSidebarSearchOpen(false);$('#sidebarHelpButton').onclick=event=>{event.stopPropagation();setSidebarHelpOpen($('#sidebarHelpMenu').hidden)};$('#sidebarHelpSettings').onclick=()=>{setSidebarHelpOpen(false);openSettings('general-settings')};$('#sidebarHelpShortcuts').onclick=()=>{setSidebarHelpOpen(false);openSettings('keyboard-shortcuts')};$('#accountSettings').onclick=()=>openSettings('general-settings');$('#accountProfile').onclick=()=>openSettings('profile');$('#accountUsage').onclick=()=>openSettings('profile');$('#accountShortcuts').onclick=()=>openSettings('keyboard-shortcuts');for(const button of document.querySelectorAll('[data-settings-page]'))button.onclick=()=>{
  const dialog=$('#settingsDialog'),mobile=matchMedia('(max-width:480px)').matches;
  if(mobile)dialog.dataset.mobilePage='true';
  setSettingsPage(button.dataset.settingsPage);
  if(mobile)dialog.querySelector('[data-settings-content]:not([hidden]) .settings-mobile-back')?.focus({preventScroll:true});
};$('#settingsAutoReviewToggle').onchange=event=>setPermissionVisibility('autoReview',event.currentTarget.checked);$('#settingsTaskNotifyToggle').onchange=event=>setTaskNotifyEnabled(event.currentTarget.checked);$('#settingsFullAccessToggle').onchange=event=>{if(!event.currentTarget.checked){setPermissionVisibility('fullAccess',false);return}event.currentTarget.checked=false;pendingFullAccessAction='enable';const dialog=$('#fullAccessDialog');if(!dialog.open)dialog.showModal()};$('#accountLogout').onclick=async()=>{if(!confirm('Log out?'))return;try{await rpc('account/logout');toggleAccountMenu(false);await loadAccount(true)}catch(error){toast(error.message)}};$('#settingsDialog').addEventListener('cancel',event=>{event.preventDefault();closeSettings()});
$('#languageSelect').value=i18n.preference;
$('#languageSelect').onchange=event=>i18n.setPreference(event.currentTarget.value);
function refreshLocalizedRuntime(){
  $('#languageSelect').value=i18n.preference;
  if(!state.active)$('#threadTitle').textContent=t('New task');else renderThreadHeading();
  if(!folderBrowse.selected)$('#folderSelection').textContent=t('No folder selected');
  if(state.account)renderAccount(state.account);else for(const id of ['accountName','accountMenuName','settingsAccountName'])$(`#${id}`).textContent=t('Settings');
  syncPermissionControl();syncModelLabel();refreshComposerPlaceholder();renderContextUsage();renderChanges();
  syncComposerSubmitState();
  if(!$('#modelMenu').hidden)renderModelMenuMain();
  if($('#settingsDialog').open){const current=document.querySelector('[data-settings-page].active')?.dataset.settingsPage||settingsRoutePage()||'general-settings';setSettingsPage(current,{updateRoute:false});filterSettingsNavigation($('#settingsSearch').value)}
}
i18n.subscribe(refreshLocalizedRuntime);
i18n.subscribe(renderAccountUsage);
function refreshTaskNotifySettings() {
  if ($('#settingsDialog').open) syncTaskNotifySettings();
}
window.addEventListener('focus', refreshTaskNotifySettings);
window.addEventListener('storage', event => {
  if (event.key === TASK_NOTIFY_STORAGE_KEY || event.key === null) refreshTaskNotifySettings();
});
let threadSettingsWakeTimer;
function scheduleThreadSettingsWake(){clearTimeout(threadSettingsWakeTimer);threadSettingsWakeTimer=setTimeout(refreshActiveThreadSettings,50)}
addEventListener('focus',scheduleThreadSettingsWake);
document.addEventListener('visibilitychange',()=>{
  if(document.visibilityState==='visible'){scheduleAccountUsageRefresh();refreshTaskNotifySettings();scheduleThreadSettingsWake()}
});
refreshLocalizedRuntime();
$('#toggleSidePanel').onclick=()=>setSidePanelOpen($('#sidePanel').hidden);$('#toggleBottomPanel').onclick=()=>setBottomPanelOpen($('#bottomPanel').hidden);$('#closeBottomPanel').onclick=()=>setBottomPanelOpen(false);$('#closeSidePanel').onclick=()=>setSidePanelOpen(false);$('#closeSummaryPanel').onclick=()=>setSummaryPanelOpen(false);document.addEventListener('click',event=>{
  const target=event.target instanceof Element?event.target:null;
  const image=target?.closest('[data-image-src]');
  if(image){
    event.preventDefault();
    openImageViewer(image.dataset.imageSrc,image.dataset.imageTitle||image.querySelector('img')?.alt||'Image',image.dataset.imagePath||'');
    return;
  }
  const citation=target?.closest('a[data-file-reference]');
  const preview=target?.closest('a[data-file-preview]');
  if(preview){
    event.preventDefault();
    void openFilePreview(preview);
  }
  if(citation){
    event.preventDefault();
    dispatchEvent(new CustomEvent('codex-webui:file-reference',{detail:{
      path:citation.dataset.fileReference,
      lineStart:Number(citation.dataset.fileLineStart)||null,
      lineEnd:Number(citation.dataset.fileLineEnd)||null,
    }}));
  }
});
document.addEventListener('click',e=>{const path=e.composedPath();if(!path.includes($('#modelPicker')))closeModelMenu();if(!path.includes($('#permissionPicker')))closePermissionMenu();if(!path.includes($('#accountMenu'))&&!path.includes($('#accountButton')))toggleAccountMenu(false);if(!path.includes($('#sidebarSearchPanel'))&&!path.includes($('#sidebarSearchButton')))setSidebarSearchOpen(false);if(!path.includes($('#sidebarHelpMenu'))&&!path.includes($('#sidebarHelpButton')))setSidebarHelpOpen(false)});document.addEventListener('visibilitychange',()=>{if(document.visibilityState!=='visible')return;scheduleThreadListRefresh(0);scheduleActiveThreadSync(0)});addEventListener('keydown',e=>{if($('#filePreview').open||e.target instanceof Element&&e.target.closest('.terminal-host'))return;if(e.key==='Escape'){if($('#imageViewer').open){e.preventDefault();closeImageViewer();return}if($('#folderDialog').open||$('#fullAccessDialog').open)return;if(e.defaultPrevented)return;if(!$('#sidebarSearchPanel').hidden){e.preventDefault();setSidebarSearchOpen(false);return}if(!$('#sidebarHelpMenu').hidden){e.preventDefault();setSidebarHelpOpen(false);return}if($('#settingsDialog').open){e.preventDefault();closeSettings();return}if(document.body.classList.contains('mobile-sidebar-open')){e.preventDefault();setMobileSidebarOpen(false);return}closeModelMenu();closePermissionMenu();toggleAccountMenu(false);if(document.body.classList.contains('side-panel-open'))setSidePanelOpen(false);else if(document.body.classList.contains('summary-panel-open'))setSummaryPanelOpen(false)}if((e.metaKey||e.ctrlKey)&&e.key==='k'){e.preventDefault();startNewTask()}if((e.metaKey||e.ctrlKey)&&e.key==='j'){e.preventDefault();$('#toggleBottomPanel').click()}});addEventListener('resize',()=>{syncOverlayPanelMode();for(const terminalState of Object.values(terminalStates))requestAnimationFrame(()=>fitTerminal(terminalState))});
globalThis.__codexWebuiDebug={notify:onNotification,request:onServerRequest,state,browserState,navigateBrowser,renderChanges,renderAccount,renderHeader,refreshComposerPlaceholder,setProjectless,openImageViewer,openThread,loadInitial,startNewTask,openSettings,closeSettings,settingsRoutePage,selectedPermission,permissionThreadPolicy,permissionTurnPolicy,setPermissionMode,setPermissionProfiles,setPermissionVisibility,renderPermissionMenu,filterAppModels,renderModels,syncTurnSnapshot,recordTurnReview,scrollOpenedThreadToBottom};
function boot(){
  if(document.documentElement.classList.contains('mobile-device'))setOverlayBackgroundInert(false);
  else setDesktopSidebarCollapsed(localStorage.getItem(SIDEBAR_COLLAPSED_KEY)==='true',{persist:false});
  syncOverlayPanelMode();
  setStatus('connecting','Connecting to Codex');
  const savedProject=localStorage.getItem('codex-webui-project');
  syncPermissionControl();
  const config=JSON.parse(decodeURIComponent(document.querySelector('meta[name="webui-config"]').content));
  const bridge=globalThis.__webuiBridge;
  delete globalThis.__webuiBridge;
  state.config=config;
  if(config.projectless||savedProject==='~')setProjectless();
  else setWorkspace(savedProject||config.defaultCwd||'.');
  refreshComposerPlaceholder();
  const initialSettingsPage=settingsRoutePage();
  if(initialSettingsPage)showSettings(initialSettingsPage,{updateRoute:false});
  connect(bridge);
}
boot();
