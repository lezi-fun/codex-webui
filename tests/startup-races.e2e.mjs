import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { launchOptions } from './browser-runtime.mjs';

const base = process.env.CODEX_WEBUI_TEST_URL || 'http://127.0.0.1:8899';
const browser = await chromium.launch(launchOptions());
try {
  const page = await browser.newPage({ viewport: { width: 1018, height: 820 } });
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => globalThis.__codexWebuiDebug?.state.connected);
  const encodedShell = await page.evaluate(() => fetch('/%69ndex.html').then(response => response.text()));
  assert(encodedShell.includes('/app.bundle.js'));
  assert(!encodedShell.includes('__ENTRY__'));

  const result = await page.evaluate(async () => {
    const api = globalThis.__codexWebuiDebug;
    const {state} = api;
    state.ws?.close?.();
    state.transport = 'ws';
    state.connected = true;
    const pendingReads = new Map();
    const resolve = (id, result) => {
      const pending = state.pending.get(id);
      if (!pending) return;
      state.pending.delete(id);
      pending.resolve(result);
    };
    state.ws = {
      readyState: WebSocket.OPEN,
      send(raw) {
        const request = JSON.parse(raw);
        setTimeout(() => {
          if (request.method === 'thread/turns/list') return resolve(request.id, {data: [], nextCursor: null});
          if (request.method === 'thread/read') {
            pendingReads.set(request.params.threadId, () => resolve(request.id, {
              thread: {id: request.params.threadId, cwd: state.config.defaultCwd, turns: []},
            }));
            return;
          }
          if (request.method === 'thread/start') {
            resolve(request.id, {thread: {id: 'new-thread', cwd: state.config.defaultCwd, status: {type: 'idle'}, turns: []}});
            return;
          }
          resolve(request.id, request.method === 'turn/start' ? {turn: {id: 'new-turn'}} : {});
        }, 0);
      },
    };

    api.startNewTask();
    const restore = api.openThread('remembered-thread');
    while (!pendingReads.has('remembered-thread')) await new Promise(resolve => setTimeout(resolve, 1));
    const prompt = document.querySelector('#prompt');
    prompt.value = 'new task';
    document.querySelector('#composer').requestSubmit();
    for (let i = 0; i < 100 && state.active?.id !== 'new-thread'; i++) await new Promise(resolve => setTimeout(resolve, 2));
    const activeAfterCreate = state.active?.id;
    pendingReads.get('remembered-thread')();
    await restore;
    const activeAfterLateRestore = state.active?.id;

    api.startNewTask();
    const first = api.openThread('side-a', {id: 'side-a', name: 'A', cwd: state.config.defaultCwd, source: 'local', sideTask: true});
    const second = api.openThread('side-b', {id: 'side-b', name: 'B', cwd: state.config.defaultCwd, source: 'local', sideTask: true});
    while (!pendingReads.has('side-a') || !pendingReads.has('side-b')) await new Promise(resolve => setTimeout(resolve, 1));
    pendingReads.get('side-a')();
    await new Promise(resolve => setTimeout(resolve, 5));
    const afterFirst = state.active?.id;
    pendingReads.get('side-b')();
    await Promise.all([first, second]);
    return {activeAfterCreate, activeAfterLateRestore, afterFirst, afterSecond: state.active?.id};
  });
  assert.deepEqual(result, {
    activeAfterCreate: 'new-thread',
    activeAfterLateRestore: 'new-thread',
    afterFirst: undefined,
    afterSecond: 'side-b',
  });
  console.log(JSON.stringify(result));
} finally {
  await browser.close();
}
