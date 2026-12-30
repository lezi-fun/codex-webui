import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { launchOptions } from './browser-runtime.mjs';

const browser = await chromium.launch(launchOptions());
try {
  const page = await browser.newPage({viewport: {width: 1280, height: 800}, colorScheme: 'dark'});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(process.env.CODEX_WEBUI_TEST_URL || 'http://127.0.0.1:8897', {waitUntil: 'networkidle'});
  await page.waitForFunction(() => globalThis.__codexWebuiDebug);

  const setup = await page.evaluate(() => {
    const api = globalThis.__codexWebuiDebug, {state} = api;
    const threads = [
      {id: 'm1', name: 'Main checkout task', cwd: '/workspace/main', projectId: 'multi', sidebarProject: {id: 'multi', name: 'MultiProj'}, updatedAt: 30, status: {type: 'idle'}},
      {id: 'm2', name: 'Worktree B task', cwd: '/workspace/wt-b', projectId: 'multi', sidebarProject: {id: 'multi', name: 'MultiProj'}, updatedAt: 20, status: {type: 'idle'}},
      {id: 'n1', name: 'Other project A', cwd: '/workspace/other-a', updatedAt: 15, status: {type: 'idle'}},
      {id: 'n2', name: 'Other project B', cwd: '/workspace/other-b', updatedAt: 10, status: {type: 'idle'}},
      {id: 'root-t', name: 'Root directory task', cwd: '/', projectId: 'root-proj', sidebarProject: {id: 'root-proj', name: 'Root Project'}, updatedAt: 5, status: {type: 'idle'}},
    ];
    const threadById = Object.fromEntries(threads.map(t => [t.id, {...t, turns: []}]));
    state.transport = 'ws';
    state.ws = {readyState: WebSocket.OPEN, send(raw) {
      const {id, method, params} = JSON.parse(raw);
      queueMicrotask(() => {
        const pending = state.pending.get(id);
        if (!pending) return;
        state.pending.delete(id);
        if (method === 'thread/list') pending.resolve({data: structuredClone(threads)});
        else if (method === 'thread/read') pending.resolve({thread: structuredClone(threadById[params.threadId] || {id: params.threadId, cwd: '/workspace/main', turns: []})});
        else pending.resolve({data: []});
      });
    }};
    return {ok: true};
  });
  assert.equal(setup.ok, true);
  await page.evaluate(() => globalThis.__codexWebuiDebug.loadInitial());
  await page.waitForTimeout(150);

  // 1. Opening a thread in worktree B, then clicking group "+" keeps worktree B cwd.
  await page.evaluate(() => globalThis.__codexWebuiDebug.openThread('m2'));
  await page.waitForFunction(() => globalThis.__codexWebuiDebug.state.active?.id === 'm2');
  await page.locator('[data-project="project:multi"] .sidebar-project-new').evaluate(btn => btn.click());
  const preserved = await page.evaluate(() => ({
    activeNull: globalThis.__codexWebuiDebug.state.active === null,
    cwd: globalThis.__codexWebuiDebug.state.workspaceContext?.cwd,
    pathText: document.querySelector('#projectPath').textContent,
  }));
  console.log('preserved after group +:', JSON.stringify(preserved));

  // 2. Group "+" from an unrelated cwd for a multi-worktree project opens explicit worktree picker.
  await page.evaluate(() => {
    const api = globalThis.__codexWebuiDebug, {state} = api;
    state.threads.push(
      {id: 'o1', name: 'Repo C main', cwd: '/workspace/repo-c', updatedAt: 8, status: {type: 'idle'}},
      {id: 'o2', name: 'Repo C linked', cwd: '/workspace/repo-c-linked', updatedAt: 6, status: {type: 'idle'}},
    );
    // Make cwd groups into named project grouping so key is explicit for test.
    for (const t of state.threads.slice(-2)) { t.sidebarProject = {id: 'proj-c', name: 'Repo C'}; t.projectId = 'proj-c'; }
    api.startNewTask();
    api.state.workspaceContext = {cwd: '/workspace/unrelated', project: 'unrelated', environment: 'Local', branch: null};
    api.state.projectless = false;
    document.querySelector('#projectPath').textContent = '/workspace/unrelated';
  });
  await page.evaluate(() => document.querySelector('#threadSearch').value = '');
  await page.evaluate(() => {
    // force re-render via notification
    globalThis.__codexWebuiDebug.notify('thread/name/updated', {threadId: 'm1', threadName: 'Main checkout task'});
  });
  await page.locator('[data-project="project:proj-c"] .sidebar-project-new').evaluate(btn => btn.click());
  await page.waitForTimeout(200);
  const explicitDialog = await page.evaluate(() => {
    const dialog = document.querySelector('#folderDialog');
    const entries = [...document.querySelectorAll('#folderKnownProjects .folder-known-project')].map(el => ({
      groupKey: el.dataset.groupKey || null,
      text: el.textContent.replace(/\s+/g, ' '),
      path: el.querySelector('small')?.textContent?.trim(),
      selected: el.classList.contains('selected'),
    }));
    return {open: dialog.open, cwd: globalThis.__codexWebuiDebug.state.workspaceContext?.cwd, entries};
  });
  console.log('explicit picker from outside:', JSON.stringify(explicitDialog));

  // Pick the linked worktree explicitly if dialog opened and entries rendered.
  if (explicitDialog.open) {
    await page.evaluate(() => {
      const target = [...document.querySelectorAll('#folderKnownProjects .folder-known-project')].find(el => el.textContent.includes('/workspace/repo-c-linked'));
      target?.click();
    });
  }
  const afterExplicitPick = await page.evaluate(() => ({
    dialogOpen: document.querySelector('#folderDialog').open,
    cwd: globalThis.__codexWebuiDebug.state.workspaceContext?.cwd,
    draftProjectId: globalThis.__codexWebuiDebug.state.draftProjectId,
  }));
  console.log('after explicit pick:', JSON.stringify(afterExplicitPick));

  // 3. Reopening picker from a worktree marks only the matching worktree selected.
  await page.locator('#composerProjectButton').evaluate(btn => btn.click());
  await page.waitForTimeout(100);
  const selectionInRepoC = await page.evaluate(() => {
    const entries = [...document.querySelectorAll('#folderKnownProjects .folder-known-project')];
    return entries.filter(e => e.dataset.groupKey === 'project:proj-c').map(e => ({text: e.textContent, selected: e.classList.contains('selected')}));
  });
  await page.locator('#folderDialog .folder-cancel').click();
  console.log('selection in repo-c:', JSON.stringify(selectionInRepoC));

  // 3b. Search filter matching only one worktree must NOT make group "+" select it silently.
  await page.evaluate(() => {
    const api = globalThis.__codexWebuiDebug, {state} = api;
    state.active = null;
    state.projectless = false;
    state.workspaceContext = {cwd: '/workspace/unrelated', project: 'unrelated', environment: 'Local', branch: null};
    document.querySelector('#projectPath').textContent = '/workspace/unrelated';
    api.startNewTask();
  });
  await page.locator('#sidebarSearchButton').click();
  await page.fill('#threadSearch', 'linked');
  await page.waitForFunction(() => document.querySelectorAll('[data-project="project:proj-c"] .thread-item').length === 1);
  await page.locator('[data-project="project:proj-c"] .sidebar-project-new').evaluate(btn => btn.click());
  await page.waitForTimeout(200);
  const filteredPlus = await page.evaluate(() => {
    const entries = [...document.querySelectorAll('#folderKnownProjects .folder-known-project')]
      .filter(el => el.dataset.groupKey === 'project:proj-c')
      .map(el => el.querySelector('small')?.textContent?.trim());
    return {
      dialogOpen: document.querySelector('#folderDialog').open,
      cwd: globalThis.__codexWebuiDebug.state.workspaceContext?.cwd,
      paths: entries.sort(),
    };
  });
  console.log('filtered group + result:', JSON.stringify(filteredPlus));
  if (filteredPlus.dialogOpen) await page.locator('#folderDialog .folder-cancel').click();
  await page.evaluate(() => { document.querySelector('#threadSearch').value = ''; document.querySelector('#threadSearch').dispatchEvent(new Event('input')); document.querySelector('#sidebarSearchClose')?.click(); });
  await page.waitForTimeout(100);

  // 3c. Root filesystem path "/" stays valid in picker and group "+".
  await page.locator('#projectButton').evaluate(btn => btn.click());
  await page.waitForTimeout(150);
  const rootInPicker = await page.evaluate(() => [...document.querySelectorAll('#folderKnownProjects .folder-known-project small')].some(el => el.textContent === '/'));
  await page.locator('#folderDialog .folder-cancel').click();
  await page.locator('[data-project="project:root-proj"] .sidebar-project-new').evaluate(btn => btn.click());
  const rootDraftCwd = await page.evaluate(() => globalThis.__codexWebuiDebug.state.workspaceContext?.cwd);
  console.log('root path results:', JSON.stringify({rootInPicker, rootDraftCwd}));

  // 4. Desktop sidebar collapsed -> search expands it and filters visible rows.
  await page.locator('#toggleSidebar').click();
  await page.waitForFunction(() => document.querySelector('#sidebar').getBoundingClientRect().width < 1);
  await page.locator('#sidebarSearchButton').click();
  await page.waitForFunction(() => document.querySelector('#sidebar').getBoundingClientRect().width > 200);
  await page.fill('#threadSearch', 'Worktree B');
  const searchState = await page.evaluate(() => ({
    collapsed: document.body.classList.contains('sidebar-collapsed'),
    inert: document.querySelector('#sidebar').inert,
    focused: document.activeElement?.id === 'threadSearch',
    visibleNames: [...document.querySelectorAll('.thread-item')].map(el => el.querySelector('.thread-name')?.textContent),
  }));
  console.log('search after collapse:', JSON.stringify(searchState));
  await page.evaluate(() => { document.querySelector('#threadSearch').value = ''; });

  // 5. localStorage.setItem failure still finishes desktop collapse cleanup.
  const storageFail = await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function () { throw new Error('quota exceeded'); };
    try {
      document.querySelector('#toggleSidebar').click();
      return {collapsed: document.body.classList.contains('sidebar-collapsed'), inert: document.querySelector('#sidebar').inert, expanded: document.querySelector('#toggleSidebar').getAttribute('aria-expanded')};
    } finally {
      Storage.prototype.setItem = original;
      localStorage.removeItem('codex-webui-sidebar-collapsed');
      if (document.body.classList.contains('sidebar-collapsed')) document.querySelector('#toggleSidebar').click();
    }
  });
  console.log('storage failure collapse:', JSON.stringify(storageFail));

  assert.deepEqual(preserved, {activeNull: true, cwd: '/workspace/wt-b', pathText: '/workspace/wt-b'});
  assert.equal(explicitDialog.open, true, 'group + with multiple worktrees from outside should open explicit picker');
  assert.equal(explicitDialog.cwd, '/workspace/unrelated', 'must not silently move draft to representative cwd');
  const projCEntries = explicitDialog.entries.filter(e => e.groupKey === 'project:proj-c');
  assert.deepEqual(projCEntries.map(e => e.path).sort(), ['/workspace/repo-c', '/workspace/repo-c-linked'], JSON.stringify(projCEntries));
  assert.deepEqual(afterExplicitPick, {dialogOpen: false, cwd: '/workspace/repo-c-linked', draftProjectId: 'proj-c'});
  assert.equal(selectionInRepoC.filter(e => e.selected).length, 1, JSON.stringify(selectionInRepoC));
  assert.deepEqual(filteredPlus, {dialogOpen: true, cwd: '/workspace/unrelated', paths: ['/workspace/repo-c', '/workspace/repo-c-linked']});
  assert.deepEqual({rootInPicker, rootDraftCwd}, {rootInPicker: true, rootDraftCwd: '/'});
  assert.equal(selectionInRepoC.find(e => e.selected)?.text.includes('/workspace/repo-c-linked'), true);
  assert.deepEqual(searchState, {collapsed: false, inert: false, focused: true, visibleNames: ['Worktree B task']});
  assert.deepEqual(storageFail, {collapsed: true, inert: true, expanded: 'false'});
  assert.deepEqual(errors, []);
  console.log('sidebar-worktree-and-search.e2e.mjs passed');
} finally {
  await browser.close();
}
