import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { launchOptions } from './browser-runtime.mjs';

const base = process.env.CODEX_WEBUI_TEST_URL || 'http://127.0.0.1:8899';
const browser = await chromium.launch(launchOptions());
try {
  const page = await browser.newPage({ viewport: { width: 412, height: 780 }, isMobile: true, hasTouch: true });
  const errors = [], calls = [];
  page.on('pageerror', error => errors.push(error.message));
  const turn = (n, panels = false) => ({
    id: 'turn-' + n, status: 'completed',
    items: [
      { id: 'user-' + n, type: 'userMessage', content: [{ type: 'text', text: 'Question ' + n }] },
      ...(panels && n === 2 ? [
        { id: 'spawn', type: 'collabAgentToolCall', tool: 'spawnAgent', receiverThreadIds: ['child', 'other'], prompt: 'Check UI', model: 'test-model', reasoningEffort: 'medium' },
        { id: 'path', type: 'subAgentActivity', agentThreadId: 'child', agentPath: 'ui-researcher' }
      ] : []),
      ...(panels && n === 11 ? [{
        id: 'done', type: 'collabAgentToolCall', tool: 'wait', receiverThreadIds: ['child'],
        agentsStates: { child: { status: 'completed', message: 'Looks good' } }
      }] : []),
      ...((panels ? n === 2 : [3, 12].includes(n)) ? [{
        id: 'change-' + n, type: 'fileChange', status: 'completed',
        changes: [{ path: 'file-' + n, kind: {type: 'update'}, diff: '@@ -1 +1 @@\n-old\n+new' }]
      }] : []),
      { id: 'answer-' + n, type: 'agentMessage', phase: 'final_answer', text: 'Answer ' + n + ' text'.repeat(140) + (panels && n === 7 ? '\n\n![delayed](/late.png)' : '') }
    ]
  });
  const delayed = Promise.withResolvers();
  const resume = Promise.withResolvers();
  let failOnce = true;
  await page.routeWebSocket('**/ws', socket => {
    socket.onMessage(raw => {
      const { id, method, params } = JSON.parse(raw);
      const reply = result => socket.send(JSON.stringify({ type: 'rpc/result', id, result }));
      const fail = () => socket.send(JSON.stringify({ type: 'rpc/error', id, error: 'History unavailable' }));
      const { threadId, cursor } = params;
      const fixture = n => turn(n, threadId === 'panels');
      if (method === 'thread/resume' && threadId === 'returning') {
        resume.resolve(() => reply({ thread: { id: threadId, name: 'Stale title' } }));
      } else if (method === 'thread/read') {
        calls.push(params);
        reply({ thread: { id: threadId, name: threadId, turns: params.includeTurns ? [turn(1)] : [] } });
      } else if (method === 'thread/turns/list' && params.limit !== 1) {
        calls.push(params);
        if (threadId === 'legacy') return fail();
        if (cursor === 'older') return reply({ data: [7, 6, 5, 4, 3].map(fixture), nextCursor: 'last' });
        if (cursor === 'last') {
          if (failOnce) {
            failOnce = false;
            return fail();
          }
          return reply({ data: [3, 2, 1].map(fixture), nextCursor: null });
        }
        if (cursor === 'delayed') return delayed.resolve(() => reply({ data: [turn(7)], nextCursor: null }));
        if (threadId === 'slow') return reply({ data: [turn(8)], nextCursor: 'delayed' });
        reply({ data: [12, 11, 10, 9, 8].map(fixture), nextCursor: 'older' });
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
    if (scroll) root.scrollTop = 110;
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

  const imageRequest = page.waitForRequest('**/api/images/local?*');
  const decode = Promise.withResolvers();
  await page.route('**/api/images/local?*', async route => {
    await decode.promise;
    await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="640"></svg>' });
  });
  assert(await open('panels'));
  await root.evaluate(async root => {
    for (const animation of root.getAnimations()) animation.updatePlaybackRate(0.45);
    for (let i = 0; i < 3; i++) await new Promise(resolve => requestAnimationFrame(resolve));
  });
  assert.equal((await ids()).length, 5);
  assert.equal(await page.locator('#changeList .review-file').count(), 0);
  assert.equal(await page.locator('#sideTaskList .side-task-card').count(), 1);
  const start = await anchorOffset(true);
  await root.locator('[data-turn-id="turn-3"]').waitFor();
  assert(Math.abs(await anchorOffset(false) - start) < 2);
  await imageRequest;
  decode.resolve();
  await root.locator('img.message-image').evaluate(async image => {
    await image.decode();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  assert(Math.abs(await anchorOffset(false) - start) < 2, 'Late image shifted the reading position');

  await page.click('#toggleSidePanel');
  await page.click('[data-side-panel-action="side-task"]');
  const scope = page.locator('#sideTaskPanel .history-scope');
  assert.match(await scope.innerText(), /Only loaded messages/);
  await scope.getByRole('button').click();
  await scope.waitFor({ state: 'detached' });
  assert.equal(await page.locator('.history-scope').count(), 0);
  await root.evaluate(async root => {
    root.style.overflowAnchor = 'none';
    root.querySelector('img.message-image').style.height = '200px';
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  assert(Math.abs(await anchorOffset(false) - start) < 2, 'Second prepend lost the first page anchor');
  const moved = await root.evaluate(async root => {
    root.scrollTop += 150;
    await new Promise(resolve => requestAnimationFrame(resolve));
    const top = root.scrollTop;
    root.querySelector('img.message-image').style.height = '100px';
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    root.style.overflowAnchor = '';
    return root.scrollTop - top;
  });
  assert.equal(moved, 0, 'A user scroll must release the previous anchor');
  assert.equal(await page.locator('#sideTaskList .side-task-card').count(), 2);
  assert.deepEqual(await page.evaluate(() => globalThis.__codexWebuiDebug.state.sideTasks.get('child')), {
    threadId: 'child', parentThreadId: '', agentPath: 'ui-researcher', prompt: 'Check UI', model: 'test-model',
    reasoningEffort: 'medium', status: 'completed', message: 'Looks good'
  });
  await page.click('#reviewTab');
  await page.locator('#changeList [data-path="file-2"]').waitFor();
  await page.click('#closeSidePanel');

  assert(await open('panels'));
  await page.click('#toggleSidePanel');
  await page.click('[data-side-panel-action="review"]');
  const reviewScope = page.locator('#reviewPanelContent .history-scope');
  assert.match(await reviewScope.innerText(), /Only loaded messages/);
  await reviewScope.getByRole('button').click();
  await root.locator('[data-turn-id="turn-3"]').waitFor();
  assert.equal((await ids()).length, 10);
  await page.click('#closeSidePanel');

  assert(await open('returning'));
  await page.fill('#prompt', 'Resume this chat');
  await page.locator('#composer').evaluate(form => form.requestSubmit());
  const finishResume = await resume.promise;
  assert(await open('legacy'));
  assert(await open('returning'));
  finishResume();
  await page.waitForFunction(() => !globalThis.__codexWebuiDebug.state.pending.size);
  assert.equal(await page.evaluate(() => globalThis.__codexWebuiDebug.state.active.name), 'returning');
  assert.equal((await ids()).length, 5);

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
  assert.equal(await page.locator('.history-scope').count(), 0);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
