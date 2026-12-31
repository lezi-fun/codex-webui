import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { launchOptions, root } from './browser-runtime.mjs';

// Exercise the real authenticated UI bundle with a synthetic origin and both
// bridge transports. Nothing is forwarded to a running server, CLI or model.
const publicDir = join(root, 'public');
const bundle = await Bun.build({entrypoints: [join(publicDir, 'app.js')], target: 'browser'});
assert(bundle.success, bundle.logs.map(String).join('\n'));
const shell = (await readFile(join(publicDir, 'index.html'), 'utf8'))
  .replace('__STARTUP__', '<meta name="webui-config" content="%7B%22defaultCwd%22%3A%22%2Fsynthetic%22%7D">')
  .replace('__ENTRY__', '/app.bundle.js').replace('__STYLES__', '');
const assets = {
  '/': {contentType: 'text/html', body: shell},
  '/style.css': {contentType: 'text/css', body: await readFile(join(publicDir, 'style.css'), 'utf8')},
  '/app.bundle.js': {contentType: 'text/javascript', body: await bundle.outputs[0].text()},
};
const browser = await chromium.launch(launchOptions());
try {
  for (const [width, height, transport] of [[1280, 800, 'ws'], [390, 844, 'sse'], [320, 568, 'ws'], [568, 320, 'sse']]) {
    const touch = width < 720, received = [], errors = [];
    const context = await browser.newContext({viewport: {width, height}, hasTouch: touch, isMobile: touch, serviceWorkers: 'block'});
    await context.routeWebSocket('**/*', socket => {
      socket.onMessage(raw => received.push(JSON.parse(raw)));
      socket.send(JSON.stringify({type: 'bridge/status', status: 'connecting'}));
    });
    await context.route('**/*', route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/codex/respond') {
        received.push(route.request().postDataJSON());
        return route.fulfill({json: {ok: true}});
      }
      return route.fulfill(assets[path] || {status: 204});
    });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('http://approval-fixture.invalid/');
    await page.waitForFunction(() => globalThis.__codexWebuiDebug?.state.ws?.readyState === WebSocket.OPEN);
    await page.evaluate(mode => {
      const {state, notify} = globalThis.__codexWebuiDebug;
      state.active = {id: 'fixture-thread', cwd: '/synthetic', source: 'local'};
      state.transport = mode;
      notify('item/completed', {threadId: 'fixture-thread', turnId: 'history', item: {id: 'history',
        type: 'agentMessage', text: 'Prior conversation.\n\n'.repeat(80)}});
    }, transport);
    async function request(id, extra = {}, method = 'item/commandExecution/requestApproval') {
      await page.evaluate(({id, method, extra}) => globalThis.__codexWebuiDebug.request({id, method,
        params: {threadId: 'fixture-thread', turnId: 'turn-' + id, itemId: 'item-' + id, reason: 'Fixture: ' + id,
          cwd: '/synthetic', command: 'display-only', availableDecisions: ['accept', 'acceptForSession', 'decline'], ...extra}}),
        {id, method, extra});
      return page.locator('.approval-card').filter({hasText: 'Fixture: ' + id});
    }
    const activate = button => touch ? button.tap() : button.click();
    async function assertHit(button) {
      assert(await button.evaluate(b => {
        const r = b.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && [.15, .5, .85].every(x => [.25, .5, .75].every(y =>
          b.contains(document.elementFromPoint(r.left + x*r.width, r.top + y*r.height))));
      }), `occluded ${await button.textContent()} at ${width}×${height}`);
    }
    async function expectReply(id, result, action) {
      assert.deepEqual(received, []);
      await action();
      for (let i = 0; !received.length && i < 100; i++) await delay(10);
      assert.deepEqual(received.splice(0), [transport === 'ws'
        ? {type: 'codex/response', requestId: id, result} : {requestId: id, result}]);
    }
    const first = await request('scoped'), toggle = first.locator('.approval-menu-toggle'), scoped = first.locator('.approval-scoped');
    await activate(toggle);
    await assertHit(scoped);
    assert(await page.locator('#conversation').evaluate(n => n.scrollHeight > n.clientHeight && n.scrollTop > 0));
    assert(await scoped.evaluate(button => {
      const menu = button.closest('.approval-menu').getBoundingClientRect();
      const card = button.closest('.approval-card').getBoundingClientRect();
      return menu.left >= card.left && menu.right <= card.right && menu.bottom <= card.bottom;
    }));
    assert.equal(await toggle.getAttribute('aria-controls'), await first.locator('.approval-menu').getAttribute('id'));
    assert(await scoped.evaluate(b => document.activeElement === b));
    await page.keyboard.press('Escape');
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert(await toggle.evaluate(b => document.activeElement === b));
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Tab');
    assert(await scoped.isHidden());
    await activate(toggle);
    await page.locator('#threadTitle').click();
    assert(await scoped.isHidden());
    assert.deepEqual(received, []);
    await toggle.focus(); await page.keyboard.press('Space');
    await assertHit(scoped);
    await expectReply('scoped', {decision: 'acceptForSession'}, () => page.keyboard.press('Enter'));
    for (const [id, selector, decision, extra] of [
      ['similar', '.approval-scoped', {acceptWithExecpolicyAmendment: {execpolicy_amendment: ['display-only']}}, {proposedExecpolicyAmendment: ['display-only'], availableDecisions: ['accept', 'decline', {acceptWithExecpolicyAmendment: {execpolicy_amendment: ['display-only']}}]}],
      ['once', '.approval-primary', 'accept', {}], ['denied', '.approval-deny', 'decline', {}],
    ]) {
      const card = await request(id, extra), button = card.locator(selector);
      if (selector === '.approval-scoped') await activate(card.locator('.approval-menu-toggle'));
      await button.scrollIntoViewIfNeeded(); await assertHit(button);
      await expectReply(id, {decision}, () => activate(button));
      assert.equal(await card.count(), 0);
    }
    const amendment = {action: 'allow', host: 'fixture.invalid'};
    const network = await request('network', {networkApprovalContext: {host: amendment.host},
      proposedNetworkPolicyAmendments: [amendment], availableDecisions: ['accept', 'decline', 'applyNetworkPolicyAmendment']});
    const leading = network.locator('.approval-leading');
    await leading.scrollIntoViewIfNeeded(); await assertHit(leading);
    await expectReply('network', {decision: {applyNetworkPolicyAmendment: {network_policy_amendment: amendment}}}, () => activate(leading));
    const permissions = {network: {enabled: true}};
    for (const [id, method, extra, result] of [
      ['patch', 'item/fileChange/requestApproval', {}, {decision: 'acceptForSession'}],
      ['permission', 'item/permissions/requestApproval', {permissions}, {permissions, scope: 'session', strictAutoReview: false}],
    ]) {
      const card = await request(id, extra, method), button = card.locator('.approval-scoped');
      await activate(card.locator('.approval-menu-toggle')); await assertHit(button);
      await expectReply(id, result, () => activate(button));
    }
    // More than one pending approval: a disclosure acts on its own card only.
    const a = await request('alpha'), b = await request('beta');
    await activate(a.locator('.approval-menu-toggle')); await activate(b.locator('.approval-menu-toggle'));
    assert(await a.locator('.approval-menu').isHidden());
    await assertHit(b.locator('.approval-scoped'));
    await page.evaluate(() => globalThis.__codexWebuiDebug.notify('serverRequest/resolved',
      {threadId: 'fixture-thread', requestId: 'beta'}));
    assert.equal(await b.count(), 0); assert.equal(await a.count(), 1);
    assert.deepEqual(received, []); assert.deepEqual(errors, []);
    console.log(`approval options: ${width}×${height}, ${touch ? 'touch' : 'mouse'} + keyboard, ${transport}`);
    await context.close();
  }
} finally {
  await browser.close();
}
