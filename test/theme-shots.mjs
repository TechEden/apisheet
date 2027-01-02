/*
 * ApiSheet · 四套主题截图生成（docs/screenshot-theme-{blue,green,violet,amber}.png）
 * 同一界面状态、同一尺寸（900×760），只切换配色主题，用于 README / 个人主页展示。
 * 用法：CHROME_PATH=/path/to/chromium node theme-shots.mjs
 */
import { chromium } from 'playwright-core';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './server.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const extDir = root;
const docsDir = join(root, 'docs');
const profileDir = mkdtempSync(join(tmpdir(), 'jc-theme-shots-'));

const W = 900;
const H = 760;
const server = await startServer(0);

const context = await chromium.launchPersistentContext(profileDir, {
  headless: true,
  executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
  viewport: { width: W, height: H },
  ignoreDefaultArgs: ['--disable-extensions'],
  args: [
    '--disable-extensions-except=' + extDir,
    '--load-extension=' + extDir,
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage'
  ]
});

try {
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
  const extId = new URL(sw.url()).host;

  const page = context.pages()[0] || (await context.newPage());
  await page.goto(server.url + '/test-blank.html', { waitUntil: 'load' });
  await page.waitForTimeout(1000);
  await page.evaluate(async () => {
    await fetch('/api/orders.json').then((r) => r.json());
    await fetch('/api/shops.json').then((r) => r.json());
    await fetch('/api/users.json').then((r) => r.json());
  });
  await page.waitForTimeout(400);

  const popup = await context.newPage();
  await popup.goto('chrome-extension://' + extId + '/src/popup.html');
  await popup.waitForSelector('.group-item', { timeout: 8000 });
  const tabId = await popup.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    const t = tabs.find((x) => (x.url || '').includes('/test-blank.html'));
    return t ? t.id : null;
  });
  const popupUrl = 'chrome-extension://' + extId + '/src/popup.html?tabId=' + tabId;

  for (const theme of ['blue', 'green', 'violet', 'amber']) {
    await popup.goto(popupUrl);
    await popup.waitForSelector('.group-item', { timeout: 8000 });
    await popup.evaluate(async (t) => {
      const k = 'jc:prefs:v1';
      const r = await chrome.storage.local.get(k);
      const cur = (r && r[k]) || {};
      cur.theme = t;
      cur.onboarded = true;
      await chrome.storage.local.set({ [k]: cur });
    }, theme);
    await popup.reload();
    await popup.waitForFunction(() => {
      const t = document.getElementById('entryList') && document.getElementById('entryList').textContent;
      return t && t.includes('orders.json') && t.includes('shops.json') && t.includes('users.json');
    }, null, { polling: 200, timeout: 15000 });

    /* 选中 orders，隐藏 note 列，与早期主题截图状态一致 */
    const group = popup.locator('.group-item').filter({ hasText: 'orders.json' }).first();
    await group.locator('.group-latest').click();
    await popup.waitForFunction(() => {
      const m = document.getElementById('previewMeta');
      return m && m.textContent.includes('40');
    }, null, { polling: 200, timeout: 15000 });
    const noteChip = popup.locator('.chip').filter({ hasText: /^note$/ }).first();
    if (await noteChip.count()) {
      await noteChip.click();
      await popup.waitForTimeout(200);
    }
    await popup.mouse.move(3, 3);
    await popup.waitForTimeout(350);
    const applied = await popup.evaluate(() => document.documentElement.getAttribute('data-theme') || 'green');
    const out = join(docsDir, 'screenshot-theme-' + theme + '.png');
    await popup.screenshot({ path: out });
    console.log('shot', theme, '-> data-theme=', applied, out);
  }
} finally {
  await context.close();
  if (server && typeof server.close === 'function') server.close();
  if (server && server.server && typeof server.server.close === 'function') server.server.close();
}
