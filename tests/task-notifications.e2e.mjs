import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { launchOptions } from './browser-runtime.mjs';

const base = process.env.CODEX_WEBUI_TEST_URL || 'http://127.0.0.1:8899';
const browser = await chromium.launch(launchOptions());
const toggle = '#settingsTaskNotifyToggle', help = '#settingsTaskNotifyHelp', row = '#settingsTaskNotifyRow';
const preferenceKey = 'codex-webui-task-notify';
let passed = 0;

async function check(name, config, verify) {
  const ctx = await browser.newContext({ locale: 'en-US', viewport: { width: 1024, height: 800 } });
  const errors = [];
  try {
    await ctx.addInitScript(({ config, preferenceKey }) => {
      if (window.top !== window) return;
      const p = window.notificationProbe = {
        permission: config.permission ?? 'default', requests: 0, gestures: [], page: [], worker: [], focused: true,
      };
      localStorage.setItem('codex-webui-locale', 'en');
      if (config.saved != null) localStorage.setItem(preferenceKey, config.saved);
      Object.defineProperty(document, 'hidden', { get: () => !p.focused });
      document.hasFocus = () => p.focused;
      if (config.insecure) Object.defineProperty(window, 'isSecureContext', { value: false });
      if (config.absent) delete window.Notification;
      else Object.defineProperty(window, 'Notification', { configurable: true, value: class {
        static get permission() { return p.permission; }
        static async requestPermission() {
          p.requests++;
          p.gestures.push(navigator.userActivation.isActive);
          if (config.outcome === 'error') throw new Error('mock permission failure');
          if (config.defer) return new Promise(resolve => {
            p.finish = value => { p.permission = value; resolve(value); };
          });
          return p.permission = config.outcome ?? 'granted';
        }
        constructor(title, options) {
          if (config.constructorFails) throw new TypeError('mobile page constructor');
          p.page.push({ title, ...options });
        }
      } });
      if (config.noWorker) Object.defineProperty(navigator, 'serviceWorker', { value: undefined });
      else if (window.ServiceWorkerRegistration) {
        if (config.delayWorker) {
          navigator.serviceWorker.register = () => new Promise(resolve => {
            p.finishRegister = () => resolve({
              active: { state: 'activated' },
              showNotification(title, options) { p.worker.push({ title, ...options }); },
            });
          });
        }
        // A real scoped local worker can install/activate, but nothing is ever shown to the OS.
        ServiceWorkerRegistration.prototype.showNotification = async function (title, options) {
          p.worker.push({ title, ...options, scope: new URL(this.scope).pathname });
        };
      }
    }, { config, preferenceKey });
    const page = await ctx.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(new URL('/settings/general-settings', base).href);
    await page.waitForFunction(() => window.__codexWebuiDebug?.state.connected && document.querySelector('#settingsDialog').open);
    assert.equal(await page.evaluate(() => notificationProbe.requests), 0, 'startup or connect must never prompt');
    await verify(page);
    assert.deepEqual(errors, [], name);
    console.log('PASS:', name);
    passed++;
  } finally { await ctx.close(); }
}

async function status(page, checked, disabled, text) {
  assert.equal(await page.locator(toggle).isChecked(), checked);
  assert.equal(await page.locator(toggle).isDisabled(), disabled);
  assert.match(await page.locator(help).innerText(), text);
}
const saved = page => page.evaluate(key => localStorage.getItem(key), preferenceKey);
const complete = (page, focused) => page.evaluate(focused => {
  notificationProbe.focused = focused;
  window.__codexWebuiDebug.notify('turn/completed', { threadId: 'synthetic-test', turn: { id: 'demo' } });
}, focused);
const sends = page => page.evaluate(() => [notificationProbe.page.length, notificationProbe.worker.length]);

try {
  for (const [name, config, hint] of [
    ['API absent', { absent: true }, /not support/],
    ['insecure context even when API is absent', { absent: true, insecure: true }, /HTTPS or localhost/],
    ['explicitly denied', { permission: 'denied', saved: 'true' }, /blocked.*browser or system settings/i],
  ]) {
    await check(name, config, async page => {
      await status(page, false, true, hint);
      await page.locator(row).click({ force: true }); await complete(page, false);
      assert.equal(await page.evaluate(() => notificationProbe.requests), 0);
      assert.equal(await saved(page), config.saved ?? null);
      assert.deepEqual(await sends(page), [0, 0]);
    });
  }
  await check('gesture-only permission and accurate pending/checked state', { defer: true }, async page => {
    await status(page, false, false, /ask your browser/);
    await page.locator(row).click();
    await status(page, false, true, /Waiting/);
    assert.deepEqual(await page.evaluate(() => notificationProbe.gestures), [true]);
    await page.evaluate(() => notificationProbe.finish('granted'));
    await status(page, true, false, /task completes/);
    await complete(page, true); await complete(page, false);
    assert.deepEqual(await sends(page), [1, 0]); // background only
    await page.locator(row).click();
    assert.equal(await saved(page), 'false');
    await complete(page, false);
    assert.deepEqual(await sends(page), [1, 0]);
    await page.reload();
    await page.waitForFunction(() => window.__codexWebuiDebug?.state.connected);
    assert.equal(await saved(page), 'false');
    assert.equal(await page.evaluate(() => notificationProbe.requests), 0);
  });
  for (const [outcome, text, disabled] of [
    ['default', /ask your browser/, false], ['denied', /blocked/, true], ['error', /Could not request/, false],
  ]) {
    await check('permission request: ' + outcome, { outcome, saved: 'false' }, async page => {
      await page.locator(row).click();
      await status(page, false, disabled, text);
      assert.equal(await saved(page), 'false'); // a dismissal/failure must not undo an explicit opt-out
      assert.deepEqual(await page.evaluate(() => notificationProbe.gestures), [true]);
    });
  }
  await check('opt-out survives grants; external permission changes refresh on return', { permission: 'granted', saved: 'false' }, async page => {
    await status(page, false, false, /task completes/);
    await page.locator(row).click();
    assert.equal(await saved(page), 'true');
    await page.evaluate(() => { notificationProbe.permission = 'denied'; window.dispatchEvent(new Event('focus')); });
    await status(page, false, true, /blocked/);
    await page.selectOption('#languageSelect', 'zh-CN');
    assert.match(await page.locator(help).innerText(), /浏览器或系统设置/);
  });
  await check('mobile constructor fallback uses isolated service worker', { permission: 'granted', constructorFails: true }, async page => {
    await complete(page, true);
    assert.deepEqual(await sends(page), [0, 0]);
    await complete(page, false);
    await page.waitForFunction(() => notificationProbe.worker.length === 1);
    assert.deepEqual(await page.evaluate(() => notificationProbe.worker[0]), {
      title: 'Task completed', body: 'Task completed', tag: 'codex-turn-demo', scope: '/assets/task-notifications/',
    });
    assert.equal(await page.evaluate(() => !!navigator.serviceWorker.controller), false);
  });
  await check('returning to the tab cancels a pending mobile delivery', { permission: 'granted', constructorFails: true, delayWorker: true }, async page => {
    await complete(page, false);
    await page.waitForFunction(() => !!notificationProbe.finishRegister);
    await page.evaluate(() => { notificationProbe.focused = true; notificationProbe.finishRegister(); });
    assert.deepEqual(await sends(page), [0, 0]);
    await complete(page, false);
    await page.waitForFunction(() => notificationProbe.worker.length === 1);
  });
  await check('undeliverable mobile notification gets a visible hint', { permission: 'granted', constructorFails: true, noWorker: true }, async page => {
    await complete(page, false);
    await status(page, true, false, /Could not show a notification/);
  });
  console.log(passed + ' notification scenarios passed (no real notifications).');
} finally { await browser.close(); }
