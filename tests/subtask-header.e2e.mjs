import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { launchOptions } from './browser-runtime.mjs';

const base = process.env.CODEX_WEBUI_TEST_URL || 'http://127.0.0.1:8899';
let stage = 'launch';
const browser = await chromium.launch(launchOptions());
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: 'dark' });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => globalThis.__codexWebuiDebug?.state.connected);

  await page.evaluate(() => {
    const api = globalThis.__codexWebuiDebug, { state } = api;
    window.__mockReads = {};
    window.__readIds = [];
    state.threads = [];
    state.active = null;
    state.transport = 'ws';
    state.ws = {
      readyState: WebSocket.OPEN,
      send(raw) {
        const request = JSON.parse(raw);
        queueMicrotask(() => {
          const pending = state.pending.get(request.id);
          if (!pending) return;
          state.pending.delete(request.id);
          if (request.method === 'thread/read') {
            window.__readIds.push(request.params.threadId);
            const thread = window.__mockReads[request.params.threadId];
            if (!thread) {
              pending.reject(new Error(`No mock thread/read for ${request.params.threadId}`));
              return;
            }
            pending.resolve({ thread: structuredClone(thread) });
          } else if (request.method === 'thread/list') {
            pending.resolve({ data: structuredClone(state.threads) });
          } else if (request.method === 'thread/turns/list') {
            pending.resolve({ data: structuredClone(window.__mockReads[request.params.threadId]?.turns || []), nextCursor: null });
          } else {
            pending.resolve({});
          }
        });
      },
    };
    window.__setupThread = (thread) => {
      window.__mockReads[thread.id] = { cwd: state.config.defaultCwd, source: 'local', turns: [], status: { type: 'idle' }, ...thread };
      return window.__mockReads[thread.id];
    };
  });

  await page.click('#toggleSidePanel');
  await page.click('[data-side-panel-action="side-task"]');
  await page.waitForFunction(() => !document.querySelector('#sideTaskPanel').hidden);

  async function openMainThread(thread) {
    await page.evaluate((summary) => {
      window.__setupThread(summary);
      const { state } = globalThis.__codexWebuiDebug;
      state.threads = [...state.threads.filter(item => item.id !== summary.id), { ...summary, cwd: state.config.defaultCwd, status: { type: 'idle' } }];
    }, thread);
    await page.evaluate(id => globalThis.__codexWebuiDebug.openThread(id), thread.id);
    await page.waitForFunction(id => globalThis.__codexWebuiDebug.state.active?.id === id, thread.id);
  }

  async function spawnAndOpenSideTask(item, childRead) {
    await page.evaluate(({ item, childRead }) => {
      window.__setupThread({ id: item.threadIdForMock || childRead.id, ...childRead });
      globalThis.__codexWebuiDebug.notify('item/started', { turnId: `turn-${Date.now()}`, item });
    }, { item, childRead });
    const card = page.locator(`.side-task-card[data-thread-id="${item.threadId || item.receiverThreadIds?.[0] || item.agentThreadId}"]`);
    await card.waitFor({ state: 'visible' });
    await card.click();
    const childId = item.threadId || item.receiverThreadIds?.[0] || item.agentThreadId;
    await page.waitForFunction(id => globalThis.__codexWebuiDebug.state.active?.id === id, childId);
  }

  async function headingState() {
    return page.evaluate(() => {
      const link = document.querySelector('#threadParentLink');
      const sep = document.querySelector('#threadHeadingSep');
      const title = document.querySelector('#threadTitle');
      const linkVisible = Boolean(link && !link.hidden && link.getClientRects().length);
      return {
        linkTag: link?.tagName || null,
        linkText: link?.textContent?.trim() || '',
        linkVisible,
        sepVisible: Boolean(sep && !sep.hidden && sep.getClientRects().length),
        sepText: sep?.textContent || '',
        title: title?.textContent || '',
        combined: (linkVisible ? link.textContent.trim() + sep.textContent + title.textContent : title.textContent),
      };
    });
  }

  stage = '1: null name/preview fallback';
  // 1. Real thread/read shape name:null, preview:'' keeps parent name and non-Untitled child fallback.
  await openMainThread({ id: 'p-main', name: '主对话原始名', preview: '主对话 preview' });
  await spawnAndOpenSideTask(
    { id: 'spawn-1', type: 'collabAgentToolCall', tool: 'spawnAgent', senderThreadId: 'p-main', receiverThreadIds: ['c-null'], prompt: '排查肾小球滤过率数据对齐问题', status: 'inProgress', agentsStates: { 'c-null': { status: 'running' } } },
    { id: 'c-null', name: null, preview: '', parentThreadId: 'p-main' },
  );
  await page.waitForFunction(() => document.querySelector('#threadParentLink')?.textContent?.trim() === '主对话原始名');
  let heading = await headingState();
  assert.equal(heading.title, '排查肾小球滤过率数据对齐问题');
  assert.equal(heading.linkTag, 'BUTTON');
  assert.equal(heading.linkVisible, true);
  assert.equal(heading.sepVisible, true);
  assert.equal(heading.combined, '主对话原始名 - 排查肾小球滤过率数据对齐问题');
  assert.notEqual(heading.title, 'Untitled task');

  stage = '2: parent link return';
  // 2. Parent link click opens the source parent id and restores its normal title.
  const readsBeforeReturn = await page.evaluate(() => window.__readIds.length);
  await page.click('#threadParentLink');
  await page.waitForFunction(() => globalThis.__codexWebuiDebug.state.active?.id === 'p-main');
  await page.waitForFunction(() => document.querySelector('#threadParentLink')?.hidden);
  heading = await headingState();
  assert.equal(heading.title, '主对话原始名');
  assert.equal(heading.linkVisible, false);
  assert.equal(heading.combined, '主对话原始名');
  const readsAfterReturn = await page.evaluate(() => window.__readIds.slice());
  assert.ok(readsAfterReturn.slice(readsBeforeReturn).includes('p-main'));

  stage = '3: real name/preview';
  // 3. Real name and real preview follow titleOf priority; thread/name/updated refreshes header.
  await spawnAndOpenSideTask(
    { id: 'spawn-3a', type: 'collabAgentToolCall', senderThreadId: 'p-main', receiverThreadIds: ['c-real-name'], prompt: '兜底 prompt 不应覆盖真实命名', model: 'gpt-fallback', status: 'inProgress', agentsStates: { 'c-real-name': { status: 'running' } } },
    { id: 'c-real-name', name: '子任务真实命名', preview: '真实 preview 次之', parentThreadId: 'p-main' },
  );
  await page.waitForFunction(() => document.querySelector('#threadTitle')?.textContent === '子任务真实命名');
  heading = await headingState();
  assert.equal(heading.title, '子任务真实命名');
  assert.equal(heading.linkText, '主对话原始名');

  await spawnAndOpenSideTask(
    { id: 'spawn-3b', type: 'collabAgentToolCall', senderThreadId: 'p-main', receiverThreadIds: ['c-real-preview'], prompt: '兜底 prompt', model: 'gpt-fallback-preview', status: 'inProgress', agentsStates: { 'c-real-preview': { status: 'running' } } },
    { id: 'c-real-preview', name: null, preview: '子任务真实摘要 preview', parentThreadId: 'p-main' },
  );
  await page.waitForFunction(() => document.querySelector('#threadTitle')?.textContent === '子任务真实摘要 preview');
  assert.equal((await headingState()).title, '子任务真实摘要 preview');

  await page.evaluate(() => globalThis.__codexWebuiDebug.notify('thread/name/updated', { threadId: 'c-real-preview', threadName: '外部改名后的子任务' }));
  await page.waitForFunction(() => document.querySelector('#threadTitle')?.textContent === '外部改名后的子任务');

  stage = '4: parent outside list';
  // 4. Parent absent from state.threads (outside top 50) still resolves from cached summary and updates on rename.
  await page.evaluate(() => {
    const { state } = globalThis.__codexWebuiDebug;
    window.__setupThread({ id: 'p-outside', name: null, preview: '列表外父对话 preview' });
    state.threads = [{ id: 'unrelated-thread', name: '列表内其他会话', cwd: state.config.defaultCwd, status: { type: 'idle' } }];
  });
  await page.evaluate(() => globalThis.__codexWebuiDebug.openThread('p-outside'));
  await page.waitForFunction(() => globalThis.__codexWebuiDebug.state.active?.id === 'p-outside' && document.querySelector('#threadTitle')?.textContent === '列表外父对话 preview');
  await spawnAndOpenSideTask(
    { id: 'spawn-4', type: 'collabAgentToolCall', senderThreadId: 'p-outside', receiverThreadIds: ['c-outside'], prompt: '不在列表的父对话下的子任务', model: 'gpt-outside', status: 'inProgress', agentsStates: { 'c-outside': { status: 'running' } } },
    { id: 'c-outside', name: null, preview: '', parentThreadId: 'p-outside' },
  );
  await page.waitForFunction(() => document.querySelector('#threadParentLink')?.textContent?.trim() === '列表外父对话 preview');
  heading = await headingState();
  assert.equal(heading.combined, '列表外父对话 preview - gpt-outside');

  await page.evaluate(() => globalThis.__codexWebuiDebug.notify('thread/name/updated', { threadId: 'p-outside', threadName: '列表外父对话新名' }));
  await page.waitForFunction(() => document.querySelector('#threadParentLink')?.textContent?.trim() === '列表外父对话新名');
  await page.click('#threadParentLink');
  await page.waitForFunction(() => globalThis.__codexWebuiDebug.state.active?.id === 'p-outside');
  await page.waitForFunction(() => document.querySelector('#threadParentLink')?.hidden);
  assert.equal((await headingState()).title, '列表外父对话新名');

  stage = '5: nested breadcrumb chain and whitespace titleOf';
  // 5. Nested side tasks return to the direct parent with its parent chain intact; whitespace-only name falls through to preview.
  await openMainThread({ id: 'root-thread', name: '根对话', preview: '根 preview' });
  assert.equal((await headingState()).linkVisible, false);
  await spawnAndOpenSideTask(
    { id: 'spawn-mid', type: 'collabAgentToolCall', senderThreadId: 'root-thread', receiverThreadIds: ['mid-thread'], prompt: '中间层兜底', status: 'inProgress', agentsStates: { 'mid-thread': { status: 'running' } } },
    { id: 'mid-thread', name: '中间子任务', preview: '', parentThreadId: 'root-thread' },
  );
  await page.waitForFunction(() => document.querySelector('#threadParentLink')?.textContent?.trim() === '根对话' && document.querySelector('#threadTitle')?.textContent === '中间子任务');
  await spawnAndOpenSideTask(
    { id: 'act-leaf', type: 'subAgentActivity', agentThreadId: 'leaf-thread', agentPath: '/root/mid/leaf', kind: 'started' },
    { id: 'leaf-thread', name: null, preview: '', parentThreadId: 'mid-thread' },
  );
  await page.waitForFunction(() => document.querySelector('#threadParentLink')?.textContent?.trim() === '中间子任务');
  heading = await headingState();
  assert.equal(heading.combined, '中间子任务 - /root/mid/leaf');

  await page.click('#threadParentLink');
  await page.waitForFunction(() => globalThis.__codexWebuiDebug.state.active?.id === 'mid-thread' && document.querySelector('#threadTitle')?.textContent === '中间子任务');
  await page.waitForFunction(() => document.querySelector('#conversation')?.getAttribute('aria-busy') !== 'true');
  const afterLeafReturn = await headingState();

  const whitespaceTitles = await page.evaluate(() => {
    const api = globalThis.__codexWebuiDebug, { state } = api, saved = state.active;
    const titleWith = summary => { state.active = { ...saved, id: 'ws-title-check', ...summary }; api.renderHeader(); return document.querySelector('#threadTitle').textContent; };
    const results = {
      nameBlankPreview: titleWith({ name: '   ', preview: '有效预览' }),
      nameBlankPreviewBlankFallback: titleWith({ name: ' \n ', preview: '  ', titleFallback: '  兜底  标题  ' }),
      allBlank: titleWith({ name: '   ', preview: '', titleFallback: '' }),
    };
    state.active = saved;
    api.renderHeader();
    return results;
  });

  assert.deepEqual(
    {
      afterLeafReturnCombined: afterLeafReturn.combined,
      afterLeafReturnLinkVisible: afterLeafReturn.linkVisible,
      afterLeafReturnSep: afterLeafReturn.sepText,
      ...whitespaceTitles,
    },
    {
      afterLeafReturnCombined: '根对话 - 中间子任务',
      afterLeafReturnLinkVisible: true,
      afterLeafReturnSep: ' - ',
      nameBlankPreview: '有效预览',
      nameBlankPreviewBlankFallback: '兜底 标题',
      allBlank: 'Untitled task',
    },
  );

  // From mid, its root parent link still works and opens root with normal title and no parent link.
  await page.evaluate(() => globalThis.__codexWebuiDebug.openThread('mid-thread'));
  await page.waitForFunction(() => document.querySelector('#threadParentLink')?.textContent?.trim() === '根对话' && document.querySelector('#threadTitle')?.textContent === '中间子任务');
  await page.click('#threadParentLink');
  await page.waitForFunction(() => globalThis.__codexWebuiDebug.state.active?.id === 'root-thread');
  await page.waitForFunction(() => document.querySelector('#threadParentLink')?.hidden);
  heading = await headingState();
  assert.equal(heading.title, '根对话');
  assert.equal(heading.linkVisible, false);
  assert.equal(heading.combined, '根对话');

  // thread/read.parentThreadId takes precedence over a different active thread at click time.
  await spawnAndOpenSideTask(
    { id: 'spawn-priority', type: 'collabAgentToolCall', senderThreadId: 'root-thread', receiverThreadIds: ['c-priority'], prompt: '优先级验证子任务', status: 'inProgress', agentsStates: { 'c-priority': { status: 'running' } } },
    { id: 'c-priority', name: null, preview: '', parentThreadId: 'p-main' },
  );
  await page.waitForFunction(() => document.querySelector('#threadParentLink')?.textContent?.trim() === '主对话原始名');

  // senderThreadId fallback when no active thread exists at click time and thread/read omits parentThreadId.
  await page.evaluate(() => {
    const api = globalThis.__codexWebuiDebug, { state } = api;
    api.startNewTask();
    window.__setupThread({ id: 'c-sender-fallback', name: null, preview: '' });
    api.notify('item/started', { turnId: 'turn-sender', item: { id: 'spawn-sender', type: 'collabAgentToolCall', senderThreadId: 'p-outside', receiverThreadIds: ['c-sender-fallback'], prompt: 'senderThreadId 兜底', status: 'inProgress', agentsStates: { 'c-sender-fallback': { status: 'running' } } } });
  });
  const senderCard = page.locator('.side-task-card[data-thread-id="c-sender-fallback"]');
  await senderCard.waitFor({ state: 'visible' });
  await senderCard.click();
  await page.waitForFunction(() => globalThis.__codexWebuiDebug.state.active?.id === 'c-sender-fallback');
  await page.waitForFunction(() => document.querySelector('#threadParentLink')?.textContent?.trim() === '列表外父对话新名');
  assert.equal((await headingState()).combined, '列表外父对话新名 - senderThreadId 兜底');

  stage = '6: uncached parent generic label';
  // 6. Known parentId with parent absent from threads/caches still renders a generic clickable link and resolves real title via openThread.
  await page.evaluate(() => {
    const api = globalThis.__codexWebuiDebug, { state } = api;
    state.threadSummaries.delete('uncached-parent-xyz');
    state.threadParents.delete('fresh-uncached-child');
    state.threads = state.threads.filter(item => item.id !== 'uncached-parent-xyz');
    window.__setupThread({ id: 'uncached-parent-xyz', name: '按需解析的真实父名' });
    window.__setupThread({ id: 'fresh-uncached-child', name: '直接打开的孙任务', parentThreadId: 'uncached-parent-xyz' });
  });
  await page.evaluate(() => globalThis.__codexWebuiDebug.openThread('fresh-uncached-child'));
  await page.waitForFunction(() => globalThis.__codexWebuiDebug.state.active?.id === 'fresh-uncached-child' && document.querySelector('#threadTitle')?.textContent === '直接打开的孙任务');
  const genericBefore = await headingState();
  await page.evaluate(() => globalThis.__codexWebuiI18n.setPreference('zh-CN'));
  const genericZh = (await headingState()).linkText;
  await page.evaluate(() => globalThis.__codexWebuiI18n.setPreference('en'));
  assert.deepEqual({ linkVisible: genericBefore.linkVisible, linkText: genericBefore.linkText, genericZh }, {
    linkVisible: true, linkText: 'Parent task', genericZh: '父任务',
  });
  await page.click('#threadParentLink');
  await page.waitForFunction(() => globalThis.__codexWebuiDebug.state.active?.id === 'uncached-parent-xyz');
  await page.waitForFunction(() => document.querySelector('#threadTitle')?.textContent === '按需解析的真实父名' && document.querySelector('#threadParentLink')?.hidden);
  assert.equal((await headingState()).linkVisible, false);

  stage = '7: mismatched parent fallback/cached summary id';
  // 7. Known parentId whose fallbackSummary belongs to another thread (and parent is absent from threads/cache) must use generic label and navigate by {id:parentId}.
  await page.evaluate(() => {
    const { state } = globalThis.__codexWebuiDebug, parentId = 'uncached-mismatch-parent', childId = 'fresh-mismatch-child';
    state.threadSummaries.delete(parentId);
    state.threadParents.delete(childId);
    state.threads = state.threads.filter(item => item.id !== parentId && item.id !== childId);
    window.__setupThread({ id: parentId, name: '父任务read真实标题' });
    window.__setupThread({ id: childId, name: '全新子任务标题', parentThreadId: parentId });
  });
  await page.evaluate(() => globalThis.__codexWebuiDebug.openThread(
    'fresh-mismatch-child',
    { id: 'fresh-mismatch-child', name: '全新子任务标题' },
    { fromSideTask: true, parentId: 'uncached-mismatch-parent', parentSummary: { id: 'unrelated-fallback-thread', name: '无关会话的兜底名' } },
  ));
  await page.waitForFunction(() => globalThis.__codexWebuiDebug.state.active?.id === 'fresh-mismatch-child' && document.querySelector('#threadTitle')?.textContent === '全新子任务标题');
  const mismatchHeading = await headingState();
  assert.equal(mismatchHeading.linkVisible, true);
  assert.equal(mismatchHeading.linkText, 'Parent task');
  const readsBeforeMismatchReturn = await page.evaluate(() => window.__readIds.length);
  await page.click('#threadParentLink');
  await page.waitForFunction(() => globalThis.__codexWebuiDebug.state.active?.id === 'uncached-mismatch-parent' && document.querySelector('#threadTitle')?.textContent === '父任务read真实标题');
  assert.ok((await page.evaluate(() => window.__readIds.slice())).slice(readsBeforeMismatchReturn).includes('uncached-mismatch-parent'));
  assert.equal((await headingState()).linkVisible, false);

  // 7b. A cached entry stored under parentId whose own id differs is not used either.
  await page.evaluate(() => {
    const { state } = globalThis.__codexWebuiDebug, parentId = 'uncached-mismatch-parent';
    state.threadSummaries.set(parentId, { id: 'wrong-cached-id', name: '错误缓存标题' });
    state.threadParents.set('fresh-mismatch-child', { parentId, parentSummary: null });
  });
  await page.evaluate(() => globalThis.__codexWebuiDebug.openThread('fresh-mismatch-child'));
  await page.waitForFunction(() => globalThis.__codexWebuiDebug.state.active?.id === 'fresh-mismatch-child' && document.querySelector('#threadTitle')?.textContent === '全新子任务标题');
  await page.evaluate(() => globalThis.__codexWebuiDebug.renderHeader());
  assert.equal((await headingState()).linkText, 'Parent task');
  await page.click('#threadParentLink');
  await page.waitForFunction(() => globalThis.__codexWebuiDebug.state.active?.id === 'uncached-mismatch-parent' && document.querySelector('#threadTitle')?.textContent === '父任务read真实标题');

  assert.deepEqual(errors, []);
  console.log('subtask-header.e2e.mjs passed');
} catch (error) {
  console.error(`Failed at stage: ${stage}`);
  throw error;
} finally {
  await browser.close();
}
