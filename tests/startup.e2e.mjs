import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { launchOptions } from './browser-runtime.mjs';

const base = process.env.CODEX_WEBUI_TEST_URL || 'http://127.0.0.1:8899';
const browser = await chromium.launch(launchOptions());
try {
  const page = await browser.newPage({ viewport: { width: 412, height: 780 }, isMobile: true, hasTouch: true });
  const errors = [], requests = [], connections = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => requests.push(new URL(request.url()).pathname));
  page.on('websocket', socket => {
    if (new URL(socket.url()).pathname !== '/ws') return;
    const trace = [], pending = new Map();
    connections.push(trace);
    socket.on('framesent', ({ payload }) => {
      const { id, method } = JSON.parse(payload);
      pending.set(id, method);
      trace.push('sent ' + method);
    });
    socket.on('framereceived', ({ payload }) => {
      const { id, type } = JSON.parse(payload);
      if (type === 'rpc/result') trace.push('received ' + pending.get(id));
    });
  });

  const shell = await page.goto(base);
  assert.match(shell.headers()['cache-control'], /no-store/);
  if (process.env.TEST_LOGIN_PASSWORD) {
    await page.waitForSelector('#passwordGate:not([hidden])');
    assert(!requests.includes('/app.bundle.js'));
    assert.equal(connections.length, 0);
    assert.equal(await page.locator('meta[name="webui-config"]').count(), 0);
    await page.fill('#passwordInput', process.env.TEST_LOGIN_PASSWORD);
    await Promise.all([page.waitForNavigation(), page.click('#passwordLoginButton')]);
  }

  await page.waitForFunction(() => globalThis.__codexWebuiDebug?.state.connected);
  const encodedShell=await page.evaluate(()=>fetch('/%69ndex.html').then(response=>response.text()));
  assert(encodedShell.includes('/app.bundle.js')&&!encodedShell.includes('__ENTRY__'));
  assert.equal(connections.length, 1);
  const threadId = process.env.HISTORY_THREAD_ID;
  if (threadId) await page.evaluate(id => localStorage.setItem('codex-webui-active-thread', id), threadId);
  await page.reload();
  await page.waitForFunction(id => {
    const state = globalThis.__codexWebuiDebug?.state;
    return state?.connected && state.models.length && (!id || state.active?.id === id);
  }, threadId);
  assert.equal(connections.length, 2);
  if (threadId) {
    const trace = connections[1];
    await page.waitForFunction(() => globalThis.__codexWebuiDebug.state.threads.length > 0);
    const read = trace.indexOf('sent thread/read');
    assert(read >= 0 && read < trace.indexOf('received thread/list'));
  }
  const assets = await page.evaluate(() => performance.getEntriesByType('resource')
    .filter(entry => /\/(app\.bundle\.js|style\.css)\?v=/.test(entry.name))
    .map(entry => entry.transferSize));
  assert.deepEqual(assets, [0, 0]);
  assert(!requests.includes('/api/config') && !requests.includes('/api/auth/status'));
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
