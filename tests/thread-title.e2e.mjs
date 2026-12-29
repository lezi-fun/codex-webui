import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { launchOptions } from './browser-runtime.mjs';

const browser = await chromium.launch(launchOptions());
try {
  const page = await browser.newPage({viewport: {width: 1280, height: 800}, colorScheme: 'dark'});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const posted = [];
  await page.route('**/api/threads/title', async route => {
    posted.push(JSON.parse(route.request().postData() || '{}'));
    await route.fulfill({status: 200, contentType: 'application/json', body: JSON.stringify({name: '肾小球滤过率模型分析'})});
  });
  await page.goto(process.env.CODEX_WEBUI_TEST_URL || 'http://127.0.0.1:8899', {waitUntil: 'networkidle'});
  await page.waitForFunction(() => globalThis.__codexWebuiDebug?.state.connected);

  await page.evaluate(async () => {
    const api = globalThis.__codexWebuiDebug, {state} = api;
    const cwd = state.config.defaultCwd;
    state.threads = [{id: 'title-thread', name: null, preview: 'hello', cwd, updatedAt: 10, status: {type: 'idle'}}];
    state.active = null;
    state.transport = 'ws';
    state.ws = {readyState: WebSocket.OPEN, send(raw) {
      const {id, method} = JSON.parse(raw);
      queueMicrotask(() => {
        const pending = state.pending.get(id);
        if (!pending) return;
        state.pending.delete(id);
        pending.resolve(method === 'thread/list' ? {data: structuredClone(state.threads)} : {data: []});
      });
    }};
    api.startNewTask();
    await new Promise(r => setTimeout(r, 100));
  });

  const row = page.locator('.thread-item[data-id="title-thread"]');
  await row.hover();
  const button = row.locator('.thread-title-btn');
  await page.waitForFunction(() => {
    const btn = document.querySelector('.thread-title-btn');
    return btn && getComputedStyle(btn).opacity === '1';
  });
  assert.equal(await button.getAttribute('title'), 'Generate title');
  await button.click();
  await page.waitForFunction(() => document.querySelector('.thread-item[data-id="title-thread"] .thread-name')?.textContent === '肾小球滤过率模型分析');

  const afterClick = await page.evaluate(() => ({
    activeNull: globalThis.__codexWebuiDebug.state.active === null,
    title: document.querySelector('.thread-item[data-id="title-thread"] .thread-name')?.textContent,
    btnLabel: document.querySelector('.thread-item[data-id="title-thread"] .thread-title-btn')?.getAttribute('title'),
  }));
  assert.deepEqual(afterClick, {activeNull: true, title: '肾小球滤过率模型分析', btnLabel: 'Regenerate title'});
  assert.deepEqual(posted, [{threadId: 'title-thread'}]);

  await page.evaluate(() => {
    globalThis.__codexWebuiDebug.notify('thread/name/updated', {threadId: 'title-thread', threadName: '外部同步的新标题'});
  });
  await page.waitForFunction(() => document.querySelector('.thread-item[data-id="title-thread"] .thread-name')?.textContent === '外部同步的新标题');
  assert.deepEqual(errors, []);
  console.log('thread-title.e2e.mjs passed');
} finally {
  await browser.close();
}
