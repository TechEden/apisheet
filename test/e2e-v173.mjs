/*
 * ApiSheet · 屏蔽接口 + 每页数量重放 端到端测试
 * 用法：CHROME_PATH=/path/to/chromium node e2e-v173.mjs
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
const workDir = join(root, '.temp', 'jc-test-v173');
mkdirSync(workDir, { recursive: true });
const profileDir = mkdtempSync(join(tmpdir(), 'jc-profile-v173-'));

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail });
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (detail ? '  — ' + detail : ''));
}

async function selectByUrl(page, part) {
  const group = page.locator('.group-item').filter({ hasText: part }).first();
  await group.locator('.group-latest').click();
  await page.waitForFunction((p) => document.getElementById('dUrl') && document.getElementById('dUrl').textContent.includes(p), part, { timeout: 8000 });
  await page.waitForTimeout(300);
}

async function openSettings(page) {
  if (await page.locator('#settingsMenu').isHidden()) await page.click('#settingsBtn');
  await page.waitForTimeout(150);
}

async function closeSettings(page) {
  if (await page.locator('#settingsMenu').isVisible()) await page.click('body', { position: { x: 5, y: 200 } });
}

const server = await startServer(0);
console.log('测试页：' + server.url + '/test-parsing.html');

const context = await chromium.launchPersistentContext(profileDir, {
  headless: true,
  executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
  viewport: { width: 900, height: 760 },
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
  await page.goto(server.url + '/test-parsing.html', { waitUntil: 'load' });
  await page.waitForFunction(() => {
    const t = document.getElementById('log').textContent;
    return t.includes('hybrid-table') && t.includes('hybrid-plain') && t.includes('hybrid-detail') && t.includes('map-data');
  }, null, { timeout: 8000 });
  await page.waitForTimeout(400);

  const popup = await context.newPage();
  await popup.goto('chrome-extension://' + extId + '/src/popup.html');
  await popup.waitForSelector('.group-item', { timeout: 8000 });
  const tabId = await popup.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    const t = tabs.find((x) => (x.url || '').includes('/test-parsing.html'));
    return t ? t.id : null;
  });
  await popup.goto('chrome-extension://' + extId + '/src/popup.html?tabId=' + tabId);
  await popup.waitForSelector('.group-item', { timeout: 8000 });
  await popup.waitForFunction(() => document.getElementById('statCount').textContent === '4', null, { timeout: 8000 });

  /* 追加两个带「每页数量」参数的接口 */
  await page.evaluate(() => {
    fetch('/api/sized.json?page=1&size=3').then((r) => r.json());
    fetch('/api/sized-form', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' }, body: 'page=1&pageSize=4' }).then((r) => r.json());
  });
  await popup.waitForFunction(() => document.getElementById('statCount').textContent === '6', null, { timeout: 8000 });
  check('捕获 6 个接口（含 sized.json 与 sized-form）', (await popup.locator('.group-item').count()) === 6, 'groups=' + (await popup.locator('.group-item').count()));

  /* 1. 屏蔽接口 */
  const mapGroup = popup.locator('.group-item').filter({ hasText: 'map-data.json' }).first();
  await mapGroup.locator('.group-block').click();
  await popup.waitForFunction(() => document.getElementById('statCount').textContent === '5', null, { timeout: 5000 });
  const afterBlock = await popup.locator('#entryList').innerText();
  check('点分组 ⊘ 屏蔽后该接口从列表消失', !afterBlock.includes('map-data.json') && (await popup.textContent('#statCount')) === '5', afterBlock.replace(/\s+/g, ' ').slice(0, 100));

  await openSettings(popup);
  const blockedInfo = await popup.evaluate(() => ({
    count: document.querySelectorAll('#blockedList .blocked-item').length,
    text: document.getElementById('blockedList').textContent
  }));
  check('设置里显示已屏蔽接口，可取消', blockedInfo.count === 1 && blockedInfo.text.includes('/api/map-data.json'), blockedInfo.text);
  await closeSettings(popup);

  /* 屏蔽在刷新后仍生效：刷新页面，map-data 不再被捕获 */
  await page.reload({ waitUntil: 'load' });
  await page.waitForFunction(() => {
    const t = document.getElementById('log') && document.getElementById('log').textContent;
    return t && t.includes('hybrid-table') && t.includes('hybrid-plain') && t.includes('hybrid-detail') && t.includes('map-data');
  }, null, { timeout: 8000 });
  await page.waitForTimeout(600);
  await popup.waitForFunction(() => document.getElementById('statCount').textContent === '3', null, { timeout: 10000 });
  const afterReload = await popup.locator('#entryList').innerText();
  check('屏蔽持久生效：刷新页面后该接口不再被捕获', !afterReload.includes('map-data.json') && (await popup.textContent('#statCount')) === '3', afterReload.replace(/\s+/g, ' ').slice(0, 120));

  /* 取消屏蔽后可重新捕获 */
  await openSettings(popup);
  await popup.locator('#blockedList .blocked-remove').first().click();
  await popup.waitForTimeout(300);
  await closeSettings(popup);
  await page.evaluate(() => fetch('/api/map-data.json').then((r) => r.json()));
  await popup.waitForFunction(() => document.getElementById('statCount').textContent === '4', null, { timeout: 8000 });
  check('取消屏蔽后再次请求可重新捕获', (await popup.locator('#entryList').innerText()).includes('map-data.json'));

  /* 刷新后重新触发带每页数量的两个接口，继续测重放 */
  await page.evaluate(() => {
    fetch('/api/sized.json?page=1&size=3').then((r) => r.json());
    fetch('/api/sized-form', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' }, body: 'page=1&pageSize=4' }).then((r) => r.json());
  });
  await popup.waitForFunction(() => document.getElementById('statCount').textContent === '6', null, { timeout: 8000 });

  /* 2. 每页数量：URL query 的 size */
  await selectByUrl(popup, 'sized.json');
  await popup.click('#replayBtn');
  await popup.waitForSelector('#replaySizeRow:not([hidden])', { timeout: 5000 });
  const sizeUrlInfo = await popup.evaluate(() => ({
    value: document.getElementById('replaySize').value,
    key: document.getElementById('replaySizeKey').textContent,
    hint: document.getElementById('replayHint').textContent
  }));
  check('识别 URL 每页数量参数 size=3', sizeUrlInfo.value === '3' && sizeUrlInfo.key.includes('URL') && sizeUrlInfo.key.includes('size'), JSON.stringify(sizeUrlInfo));
  await popup.fill('#replaySize', '10');
  await popup.fill('#replayStart', '1');
  await popup.fill('#replayMax', '1');
  await popup.click('#replayRunBtn');
  await popup.waitForFunction(() => document.getElementById('replayStatus').textContent.includes('完成'), null, { timeout: 10000 });
  await popup.waitForTimeout(500);
  const urlReplay = await popup.evaluate(() => ({
    meta: document.getElementById('previewMeta').textContent,
    url: document.getElementById('dUrl').textContent,
    status: document.getElementById('replayStatus').textContent
  }));
  check('把每页数量改为 10 重新发包，返回 10 行', urlReplay.meta.includes('共 10 行') && urlReplay.status.includes('共 10 行'), JSON.stringify(urlReplay));

  /* 3. 每页数量：表单体 pageSize（POST form-urlencoded） */
  await selectByUrl(popup, 'sized-form');
  await popup.click('#replayBtn');
  await popup.waitForSelector('#replaySizeRow:not([hidden])', { timeout: 5000 });
  const sizeFormInfo = await popup.evaluate(() => ({
    value: document.getElementById('replaySize').value,
    key: document.getElementById('replaySizeKey').textContent
  }));
  check('识别表单体每页数量参数 pageSize=4', sizeFormInfo.value === '4' && sizeFormInfo.key.includes('表单体') && sizeFormInfo.key.includes('pageSize'), JSON.stringify(sizeFormInfo));
  await popup.fill('#replaySize', '8');
  await popup.fill('#replayStart', '1');
  await popup.fill('#replayMax', '1');
  await popup.click('#replayRunBtn');
  await popup.waitForFunction(() => document.getElementById('replayStatus').textContent.includes('完成'), null, { timeout: 10000 });
  await popup.waitForTimeout(500);
  const formReplay = await popup.evaluate(() => ({
    meta: document.getElementById('previewMeta').textContent,
    status: document.getElementById('replayStatus').textContent
  }));
  check('表单接口改 pageSize=8 重新发包，返回 8 行', formReplay.meta.includes('共 8 行'), JSON.stringify(formReplay));

  /* 4. 改每页数量 + 翻页合并：size=5、抓 2 页 → 10 行 */
  await selectByUrl(popup, 'sized.json');
  await popup.click('#replayBtn');
  await popup.waitForSelector('#replaySizeRow:not([hidden])', { timeout: 5000 });
  await popup.fill('#replaySize', '5');
  await popup.fill('#replayStart', '1');
  await popup.fill('#replayStep', '1');
  await popup.fill('#replayMax', '2');
  await popup.click('#replayRunBtn');
  await popup.waitForFunction(() => document.getElementById('replayStatus').textContent.includes('完成'), null, { timeout: 15000 });
  await popup.waitForTimeout(500);
  const paged = await popup.evaluate(() => ({
    meta: document.getElementById('previewMeta').textContent,
    status: document.getElementById('replayStatus').textContent
  }));
  check('改每页数量后翻页合并（size=5 × 2 页 = 10 行）', paged.meta.includes('共 10 行') && paged.status.includes('2 页'), JSON.stringify(paged));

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
  await server.close();
}
