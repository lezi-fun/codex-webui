import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { launchOptions } from './browser-runtime.mjs';

const browser = await chromium.launch(launchOptions());
try {
  const page = await browser.newPage({viewport: {width: 1280, height: 800}, colorScheme: 'dark'});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(process.env.CODEX_WEBUI_TEST_URL || 'http://127.0.0.1:8899', {waitUntil: 'networkidle'});
  await page.waitForFunction(() => globalThis.__codexWebuiDebug?.state.connected);

  const result = await page.evaluate(async () => {
    const api = globalThis.__codexWebuiDebug, {state} = api;
    const home = state.config.home;
    const shopCwd = home + '/projects/shop', mobileCwd = home + '/projects/mobile';
    let threads = [
      {id: 't1', name: 'First shop task', cwd: shopCwd, projectId: 'proj-shop', sidebarProject: {id: 'proj-shop', name: 'Shop App'}, updatedAt: 20, status: {type: 'idle'}},
      {id: 't2', name: 'Mobile task', cwd: mobileCwd, updatedAt: 10, status: {type: 'idle'}},
    ];
    let startedParams = null, startCount = 0;
    state.transport = 'ws';
    state.ws = {readyState: WebSocket.OPEN, send(raw) {
      const {id, method, params} = JSON.parse(raw);
      queueMicrotask(() => {
        const pending = state.pending.get(id);
        if (!pending) return;
        state.pending.delete(id);
        if (method === 'thread/list') pending.resolve({data: structuredClone(threads)});
        else if (method === 'thread/start') {
          startCount++;
          startedParams = structuredClone(params);
          const thread = {id: 'new-' + startCount, cwd: params.cwd, projectId: params.projectId || null, sidebarProject: params.projectId === 'proj-shop' ? {id: 'proj-shop', name: 'Shop App'} : undefined, status: {type: 'idle'}, updatedAt: 100, turns: []};
          api.notify('thread/started', {thread});
          pending.resolve({thread});
        } else if (method === 'turn/start') pending.resolve({turn: {id: 'turn-' + startCount}});
        else pending.resolve({data: []});
      });
    }};

    const tick = () => new Promise(resolve => setTimeout(resolve, 50));
    await api.loadInitial();
    api.startNewTask();
    await tick();

    // 1. "+" on a project row starts a draft in that project without opening a thread.
    const shopGroup = document.querySelector('[data-project="project:proj-shop"]');
    const plusButton = shopGroup?.querySelector('.sidebar-project-new');
    const plusLabel = plusButton?.getAttribute('aria-label') || '';
    plusButton.click();
    const draftAfterPlus = {
      activeNull: state.active === null,
      draftProjectId: state.draftProjectId,
      workspaceProject: state.workspaceContext?.project,
      pathText: document.querySelector('#projectPath').textContent,
      composerLabel: document.querySelector('#composerProjectLabel').textContent,
      composerVisible: !document.querySelector('#composerProjectButton').hidden,
    };

    // 2. Sending the draft starts the thread with both projectId and cwd.
    document.querySelector('#prompt').value = 'hello shop';
    document.querySelector('#composer').requestSubmit();
    await tick();
    const startedAfterPlus = {
      params: {cwd: startedParams?.cwd, projectId: startedParams?.projectId},
      activeId: state.active?.id,
      groupOfNew: document.querySelector('.thread-item[data-id="new-1"]')?.closest('section')?.dataset.project,
    };

    // 3. Folder/project dialog lists known projects from sidebar threads, and picking one switches the draft.
    document.querySelector('#composerProjectButton') && api.startNewTask();
    document.querySelector('#projectButton').click();
    await tick();
    const knownEntries = [...document.querySelectorAll('#folderKnownProjects .folder-known-project')].map(node => ({
      key: node.dataset.projectKey,
      text: node.querySelector('strong')?.textContent,
      selected: node.classList.contains('selected'),
    }));
    const knownVisible = !document.querySelector('#folderKnownProjects').hidden;
    // Pick the thread-only project (mobileCwd) which is not in project/list.
    const mobileEntry = [...document.querySelectorAll('#folderKnownProjects .folder-known-project')].find(node => node.dataset.projectKey === mobileCwd);
    mobileEntry?.click();
    const afterPickThreadProject = {
      dialogClosed: !document.querySelector('#folderDialog').open,
      activeNull: state.active === null,
      draftProjectId: state.draftProjectId,
      cwd: state.workspaceContext?.cwd,
      composerLabel: document.querySelector('#composerProjectLabel').textContent,
    };

    // 4. Picking the named project from project/list sets projectId and root path, then submits with both.
    document.querySelector('#composerProjectButton').click();
    await tick();
    const namedSelected = document.querySelector('#folderKnownProjects .folder-known-project[data-project-key="project:proj-shop"]')?.classList.contains('selected');
    [...document.querySelectorAll('#folderKnownProjects .folder-known-project')].find(node => node.dataset.projectKey === 'project:proj-shop')?.click();
    document.querySelector('#prompt').value = 'hello again';
    document.querySelector('#composer').requestSubmit();
    await tick();

    return {
      plusLabel,
      draftAfterPlus,
      startedAfterPlus,
      knownVisible,
      knownEntries,
      afterPickThreadProject,
      namedSelectedAfterMobile: namedSelected,
      secondStartParams: {cwd: startedParams?.cwd, projectId: startedParams?.projectId},
      expected: {shopCwd, mobileCwd},
    };
  });

  assert.equal(result.plusLabel.includes('Shop App'), true);
  assert.deepEqual(result.draftAfterPlus, {
    activeNull: true,
    draftProjectId: 'proj-shop',
    workspaceProject: 'Shop App',
    pathText: result.draftAfterPlus.pathText,
    composerLabel: 'Shop App',
    composerVisible: true,
  });
  assert.equal(result.draftAfterPlus.pathText.endsWith('/projects/shop') || result.draftAfterPlus.pathText.endsWith('shop'), true);
  assert.deepEqual(result.startedAfterPlus, {
    params: {cwd: result.expected.shopCwd, projectId: 'proj-shop'},
    activeId: 'new-1',
    groupOfNew: 'project:proj-shop',
  });
  assert.equal(result.knownVisible, true);
  assert(result.knownEntries.some(entry => entry.key === 'project:proj-shop' && entry.text === 'Shop App'), JSON.stringify(result.knownEntries));
  assert(result.knownEntries.some(entry => entry.key === result.expected.mobileCwd), JSON.stringify(result.knownEntries));
  assert.deepEqual(result.afterPickThreadProject, {
    dialogClosed: true,
    activeNull: true,
    draftProjectId: null,
    cwd: result.expected.mobileCwd,
    composerLabel: 'mobile',
  });
  assert.equal(result.namedSelectedAfterMobile, false);
  assert.deepEqual(result.secondStartParams, {cwd: result.expected.shopCwd, projectId: 'proj-shop'});
  assert.deepEqual(errors, []);
  console.log('sidebar-project-actions.e2e.mjs passed');
} finally {
  await browser.close();
}
