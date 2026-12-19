import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { launchOptions } from './browser-runtime.mjs';

const base = process.env.CODEX_WEBUI_TEST_URL || 'http://127.0.0.1:8899';
const browser = await chromium.launch(launchOptions());
try {
  const page = await browser.newPage({ viewport: { width: 412, height: 780 }, isMobile: true, hasTouch: true });
  const errors = [], calls = [];
  page.on('pageerror', error => errors.push(error.message));
  const turn = n => ({
    id: 'turn-' + n, status: 'completed',
    items: [
      { id: 'user-' + n, type: 'userMessage', content: [{ type: 'text', text: 'Question ' + n }] },
      ...([3, 12].includes(n) ? [{
        id: 'change-' + n, type: 'fileChange', status: 'completed',
        changes: [{ path: 'file-' + n, kind: {type: 'update'}, diff: '@@ -1 +1 @@\n-old\n+new' }]
      }] : []),
      { id: 'answer-' + n, type: 'agentMessage', phase: 'final_answer', text: 'Answer ' + n + ' text'.repeat(140) }
    ]
  });
  const delayed = Promise.withResolvers();
  let failOnce = true;
  await page.routeWebSocket('**/ws', socket => {
    socket.onMessage(raw => {
      const { id, method, params } = JSON.parse(raw);
      const reply = result => socket.send(JSON.stringify({ type: 'rpc/result', id, result }));
      const fail = () => socket.send(JSON.stringify({ type: 'rpc/error', id, error: 'History unavailable' }));
      const { threadId, cursor } = params;
      if (method === 'thread/read') {
        calls.push(params);
        reply({ thread: { id: threadId, turns: params.includeTurns ? [turn(1)] : [] } });
      } else if (method === 'thread/turns/list' && params.limit !== 1) {
        calls.push(params);
        if (threadId === 'legacy') return fail();
        if (cursor === 'older') return reply({ data: [7, 6, 5, 4, 3].map(turn), nextCursor: 'last' });
        if (cursor === 'last') {
          if (failOnce) {
            failOnce = false;
            return fail();
          }
          return reply({ data: [turn(3), turn(2), turn(1)], nextCursor: null });
        }
        if (cursor === 'delayed') return delayed.resolve(() => reply({ data: [turn(7)], nextCursor: null }));
        if (threadId === 'slow') return reply({ data: [turn(8)], nextCursor: 'delayed' });
        reply({ data: [12, 11, 10, 9, 8].map(turn), nextCursor: 'older' });
      } else if (method === 'thread/list') reply({ data: [{ id: 'long' }] });
      else reply({ data: [] });
    });
    socket.send(JSON.stringify({ type: 'bridge/status', status: 'connected' }));
  });
  await page.goto(base);
  await page.waitForFunction(() => globalThis.__codexWebuiDebug?.state.threads.length);
  const open = id => page.evaluate(id => globalThis.__codexWebuiDebug.openThread(id), id);
  const ids = () => page.locator('#conversation [data-turn-id]').evaluateAll(nodes => nodes.map(node => node.dataset.turnId));
  const root = page.locator('#conversation');
  assert(await open('long'));
  assert.deepEqual(calls, [
    { threadId: 'long', includeTurns: false },
    { threadId: 'long', cursor: null, limit: 5, sortDirection: 'desc', itemsView: 'full' }
  ]);
  assert.deepEqual(await ids(), [8, 9, 10, 11, 12].map(n => 'turn-' + n));
  await page.waitForFunction(() => {
    const root = document.querySelector('#conversation');
    return root.scrollTop > 240 && root.scrollHeight - root.clientHeight - root.scrollTop < 2;
  });
  const anchorOffset = scroll => root.evaluate((root, scroll) => {
    if (scroll) root.scrollTop = 90;
    const anchor = root.querySelector('[data-user-turn-id="turn-8"]');
    return anchor.getBoundingClientRect().top - root.getBoundingClientRect().top;
  }, scroll);
  const top = await anchorOffset(true);
  await root.locator('[data-turn-id="turn-3"]').waitFor();
  assert(Math.abs(await anchorOffset(false) - top) < 2);
  assert.deepEqual(await ids(), Array.from({ length: 10 }, (_, i) => 'turn-' + (i + 3)));
  assert.equal(calls.at(-1).cursor, 'older');

  await page.evaluate(() => globalThis.__codexWebuiDebug.notify('item/agentMessage/delta', {
    threadId: 'long', turnId: 'turn-12', itemId: 'answer-12', delta: ' live'
  }));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  assert(Math.abs(await anchorOffset(false) - top) < 2);
  const older = root.locator('.load-older');
  await older.evaluate(button => button.click());
  await page.locator('#toast.show').waitFor();
  await root.evaluate(async root => {
    for (const top of [150, 100, 50]) {
      root.scrollTop = top;
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
  });
  assert.equal(calls.filter(call => call.cursor === 'last').length, 1);
  assert.equal((await ids()).length, 10);
  await older.evaluate(button => button.click());
  await older.waitFor({ state: 'detached' });
  assert.deepEqual(await ids(), Array.from({ length: 12 }, (_, i) => 'turn-' + (i + 1)));
  assert.match(await root.locator('[data-turn-id="turn-12"]').textContent(), /live/);

  const gap = await root.evaluate(async root => {
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    root.scrollTop = 300;
    await frame();
    root.scrollTop = root.scrollHeight;
    globalThis.__codexWebuiDebug.notify('item/agentMessage/delta', {
      threadId: 'long', turnId: 'turn-12', itemId: 'answer-12', delta: ' more'.repeat(220)
    });
    await frame();
    return root.scrollHeight - root.clientHeight - root.scrollTop;
  });
  assert(Math.abs(gap) < 2, 'Live reply left a gap of ' + gap + 'px after scrolling to the bottom');

  await page.click('#toggleSidePanel');
  await page.click('[data-side-panel-action="review"]');
  assert.equal(await page.evaluate(() => globalThis.__codexWebuiDebug.state.activeReview.turnId), 'turn-12');
  await page.click('#closeSidePanel');

  assert(await open('slow'));
  await older.click();
  await page.waitForFunction(() => document.querySelector('.load-older')?.disabled);
  const release = await delayed.promise;
  assert(await open('legacy'));
  release();
  await page.waitForFunction(() => !globalThis.__codexWebuiDebug.state.pending.size);
  assert.equal(calls.at(-1).includeTurns, true);
  assert.deepEqual(await ids(), ['turn-1']);
  assert.equal(await root.locator('.load-older').count(), 0);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
