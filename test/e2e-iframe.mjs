/*
 * ApiSheet · iframe 捕获端到端测试
 * 覆盖：业务页面嵌在同源 / 跨域 iframe 中时，iframe 内的接口也能汇总到顶层标签页的侧边面板。
 * 用法：CHROME_PATH=/path/to/chromium node e2e-iframe.mjs
 */
import { chromium } from 'playwright-core';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './server.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const extDir = resolve(here, '..');
const root = resolve(here, '..');
const workDir = join(root, '.temp', 'jc-test-iframe');
mkdirSync(workDir, { recursive: true });
const profileDir = mkdtempSync(join(tmpdir(), 'jc-profile-iframe-'));

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail });
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (detail ? '  — ' + detail : ''));
}

async function waitFrameLoaded(page) {
  const frame = page.frames().find((f) => f.url().includes('/test-frame.html'));
  if (!frame) throw new Error('未找到 iframe');
  await frame.waitForFunction(() => {
    const t = document.getElementById('log') && document.getElementById('log').textContent;
    return t && t.includes('map-data') && t.includes('hybrid-detail');
  }, null, { timeout: 8000 });
  await page.waitForTimeout(400);
}

async function openPanel(context, extId, pageUrlPart) {
  const popup = await context.newPage();
  await popup.goto('chrome-extension://' + extId + '/src/popup.html');
  await popup.waitForSelector('.group-item', { timeout: 8000 });
  const tabId = await popup.evaluate(async (part) => {
    const tabs = await chrome.tabs.query({});
    const t = tabs.find((x) => (x.url || '').includes(part));
    return t ? t.id : null;
  }, pageUrlPart);
  await popup.goto('chrome-extension://' + extId + '/src/popup.html?tabId=' + tabId);
  await popup.waitForSelector('.group-item', { timeout: 8000 });
  await popup.waitForFunction(() => document.getElementById('statCount').textContent === '2', null, { timeout: 8000 });
  return popup;
}

const serverA = await startServer(0);
const serverB = await startServer(0);
console.log('顶层页：' + serverA.url + '/test-iframe.html ；iframe 源：' + serverB.url);

const context = await chromium.launchPersistentContext(profileDir, {
  headless: true,
  executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
  viewport: { width: 900, height: 700 },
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

  /* 1. 跨域 iframe（不同端口 = 不同源）；顶层页面脚本监听 message，确认不再收到子 frame 转发的 __jcForward */
  const page = context.pages()[0] || (await context.newPage());
  await page.addInitScript(() => {
    window.__jcForwardSeen = 0;
    window.addEventListener('message', (e) => {
      if (e.data && e.data.__jcForward) window.__jcForwardSeen++;
    });
  });
  await page.goto(serverA.url + '/test-iframe.html?frame=' + encodeURIComponent(serverB.url + '/test-frame.html'), { waitUntil: 'load' });
  await waitFrameLoaded(page);
  const fwdSeen = await page.evaluate(() => window.__jcForwardSeen);
  check('顶层页面脚本收不到子 frame 转发的捕获消息（改走后台中继，跨域 iframe 数据不经页面 postMessage 外泄）',
    fwdSeen === 0, '__jcForward 收到 ' + fwdSeen + ' 条');

  const popup = await openPanel(context, extId, '/test-iframe.html');
  const listText = await popup.locator('#entryList').innerText();
  check('跨域 iframe 内发出的接口被顶层面板捕获（2 个）',
    listText.includes('map-data.json') && listText.includes('hybrid-detail.html'),
    listText.replace(/\s+/g, ' ').slice(0, 160));

  const group = popup.locator('.group-item').filter({ hasText: 'map-data.json' }).first();
  await group.locator('.group-latest').click();
  await popup.waitForFunction(() => document.getElementById('dUrl').textContent.includes('map-data.json'));
  await popup.waitForTimeout(300);
  const detail = await popup.evaluate(() => ({
    path: document.getElementById('tableSelect').value,
    meta: document.getElementById('previewMeta').textContent,
    chips: Array.from(document.querySelectorAll('.chip .txt')).map((x) => x.textContent),
    sub: document.getElementById('dSub').textContent,
    firstRow: Array.from(document.querySelectorAll('#previewTable tbody tr')[0].querySelectorAll('td')).map((td) => td.textContent)
  }));
  check('跨域 iframe 捕获的数据表可正常预览（键值映射 4 行）',
    detail.path === 'data' && detail.meta.includes('共 4 行') && detail.chips.includes('_key') && detail.firstRow[0] === 'demo-01',
    JSON.stringify({ path: detail.path, meta: detail.meta, firstRow: detail.firstRow.slice(0, 3) }));
  check('详情副标题标注来源 iframe', detail.sub.includes('iframe:'), detail.sub);
  await popup.close();

  /* 2. 同源 iframe */
  const page2 = await context.newPage();
  await page2.goto(serverA.url + '/test-iframe.html', { waitUntil: 'load' });
  await waitFrameLoaded(page2);
  const popup2 = await openPanel(context, extId, '/test-iframe.html');
  const listText2 = await popup2.locator('#entryList').innerText();
  check('同源 iframe 内的接口同样被捕获（2 个）',
    listText2.includes('map-data.json') && listText2.includes('hybrid-detail.html'),
    listText2.replace(/\s+/g, ' ').slice(0, 120));
  await popup2.close();

  console.log('\n结果：' + results.filter((r) => r.ok).length + ' / ' + results.length + ' 通过');
  const failed = results.filter((r) => !r.ok);
  if (failed.length) {
    console.log('失败项：');
    failed.forEach((r) => console.log(' - ' + r.name + (r.detail ? '：' + r.detail : '')));
    process.exitCode = 1;
  }
} catch (e) {
  console.error('E2E 异常：', e);
  process.exitCode = 1;
} finally {
  await context.close();
  await serverA.close();
  await serverB.close();
}
