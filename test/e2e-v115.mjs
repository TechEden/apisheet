/*
 * ApiSheet · 1.15.0 新手指引 / 使用说明 端到端测试
 * 覆盖：首次安装显示指引条、点「知道了」关闭并持久记住、设置里重新显示、
 *       设置与空状态打开使用说明页（新标签页）、说明页版本 / 章节 / 目录 / FAQ / 图片与脚本报错。
 * 用法：CHROME_PATH=/path/to/chromium node e2e-v115.mjs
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
const workDir = join(root, '.temp', 'jc-test-v115');
mkdirSync(workDir, { recursive: true });
const profileDir = mkdtempSync(join(tmpdir(), 'jc-profile-v115-'));

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail });
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (detail ? '  — ' + detail : ''));
}

async function openSettings(page) {
  if (await page.locator('#settingsMenu').isHidden()) await page.click('#settingsBtn');
  await page.waitForSelector('#settingsMenu:not([hidden])', { timeout: 4000 });
  await page.waitForTimeout(120);
}

const server = await startServer(0);
const context = await chromium.launchPersistentContext(profileDir, {
  headless: true,
  executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
  viewport: { width: 920, height: 800 },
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
  const version = await sw.evaluate(() => chrome.runtime.getManifest().version);

  const page = context.pages()[0] || (await context.newPage());
  await page.goto(server.url + '/test-v16.html', { waitUntil: 'load' });
  await page.waitForTimeout(1300);

  const popup = await context.newPage();
  await popup.goto('chrome-extension://' + extId + '/src/popup.html');
  await popup.waitForSelector('.group-item', { timeout: 8000 });
  const tabId = await popup.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    const t = tabs.find((x) => (x.url || '').includes('/test-v16'));
    return t ? t.id : null;
  });
  await popup.goto('chrome-extension://' + extId + '/src/popup.html?tabId=' + tabId);
  await popup.waitForSelector('.group-item', { timeout: 8000 });

  /* 1. 首次安装：列表上方显示「3 步上手」指引条 */
  const bar1 = await popup.evaluate(() => {
    const bar = document.getElementById('onboardBar');
    const r = bar.getBoundingClientRect();
    return {
      hidden: bar.hidden, text: bar.textContent, h: r.height,
      guideBtn: !!document.getElementById('onboardGuideBtn'),
      closeBtn: !!document.getElementById('onboardCloseBtn'),
      listVisible: !!document.querySelector('.group-item')
    };
  });
  check('首次安装：列表上方显示新手指引条（3 步上手 + 看说明 / 知道了），不影响列表',
    bar1.hidden === false && bar1.text.includes('3 步') && bar1.text.includes('导出 Excel') &&
    bar1.guideBtn && bar1.closeBtn && bar1.h > 0 && bar1.listVisible,
    JSON.stringify({ hidden: bar1.hidden, h: bar1.h, text: bar1.text.replace(/\s+/g, ' ').slice(0, 90) }));

  /* 2. 点「知道了」关闭 */
  await popup.click('#onboardCloseBtn');
  await popup.waitForFunction(() => document.getElementById('onboardBar').hidden === true, null, { timeout: 3000 });
  const toastText = await popup.textContent('#toast');
  check('点「知道了」关闭指引条并提示可在设置里再看',
    (await popup.evaluate(() => document.getElementById('onboardBar').hidden)) && toastText.includes('新手指引'),
    toastText);

  /* 3. 重新打开面板后仍然关闭（偏好持久保存） */
  await popup.reload();
  await popup.waitForSelector('.group-item', { timeout: 8000 });
  await popup.waitForTimeout(300);
  check('重新打开面板后指引条保持关闭（已记住）',
    await popup.evaluate(() => document.getElementById('onboardBar').hidden === true));

  /* 4. 设置 → 重新显示新手指引 */
  await openSettings(popup);
  const hasGuideEntries = await popup.evaluate(() => ({
    guideBtn: !!document.getElementById('guideBtn'),
    onboardBtn: !!document.getElementById('onboardBtn'),
    text: (document.getElementById('guideBtn') || {}).textContent || ''
  }));
  await popup.click('#onboardBtn');
  await popup.waitForFunction(() => document.getElementById('onboardBar').hidden === false, null, { timeout: 3000 });
  check('设置里有「使用说明」入口，点「重新显示新手指引」后指引条恢复',
    hasGuideEntries.guideBtn && hasGuideEntries.onboardBtn && hasGuideEntries.text.includes('使用说明') &&
    (await popup.evaluate(() => document.getElementById('onboardBar').hidden)) === false,
    JSON.stringify(hasGuideEntries));

  /* 5. 设置 → 打开使用说明：新标签页打开 guide.html，版本 / 章节 / 目录 / FAQ 齐全 */
  await openSettings(popup);
  const [guide] = await Promise.all([
    context.waitForEvent('page', { timeout: 8000 }),
    popup.click('#guideBtn')
  ]);
  const guideErrors = [];
  guide.on('pageerror', (e) => guideErrors.push(e.message));
  await guide.waitForLoadState('load');
  await guide.waitForTimeout(400);
  const guideInfo = await guide.evaluate(() => {
    const tocLinks = Array.from(document.querySelectorAll('.g-toc a'));
    const ids = tocLinks.map((a) => (a.getAttribute('href') || '').replace(/^#/, ''));
    const figs = Array.from(document.querySelectorAll('.g-figure img'));
    return {
      url: location.href,
      title: document.title,
      h1: (document.querySelector('h1') || {}).textContent || '',
      version: (document.getElementById('guideVersion') || {}).textContent || '',
      sections: document.querySelectorAll('.g-sec h2').length,
      toc: ids.length,
      tocOk: ids.every((id) => !!document.getElementById(id)),
      faq: document.querySelectorAll('.g-faq').length,
      steps: document.querySelectorAll('#start .g-steps > li').length,
      imgs: figs.length,
      imgsOk: figs.every((img) => img.complete && img.naturalWidth > 0),
      hasFaqKeywords: document.body.textContent.includes('未连接') && document.body.textContent.includes('iframe') && document.body.textContent.includes('权限与隐私')
    };
  });
  const settingsClosed = await popup.evaluate(() => document.getElementById('settingsMenu').hidden);
  check('设置里「打开使用说明」在新标签页打开说明页，显示当前版本号',
    guideInfo.url.includes('/src/guide.html') && guideInfo.title.includes('ApiSheet 使用说明') &&
    guideInfo.h1.includes('ApiSheet 使用说明') && guideInfo.version === 'v' + version && settingsClosed,
    JSON.stringify({ url: guideInfo.url, version: guideInfo.version, expect: 'v' + version }));
  check('说明页内容齐全：9 个章节、目录锚点全部有效、5 步上手、10 条以上常见问题、权限与 FAQ 关键词',
    guideInfo.sections === 9 && guideInfo.toc === 9 && guideInfo.tocOk && guideInfo.steps === 5 &&
    guideInfo.faq >= 10 && guideInfo.hasFaqKeywords,
    JSON.stringify({ sections: guideInfo.sections, toc: guideInfo.toc, steps: guideInfo.steps, faq: guideInfo.faq }));
  check('说明页图片正常加载、无脚本报错',
    guideInfo.imgs === 3 && guideInfo.imgsOk && guideErrors.length === 0,
    JSON.stringify({ imgs: guideInfo.imgs, ok: guideInfo.imgsOk, errors: guideErrors }));
  await guide.close();

  /* 6. 未连接页面的空状态里有「查看使用说明」按钮，点击也能打开说明页 */
  const blank = await context.newPage();
  await blank.goto('about:blank');
  await blank.bringToFront();
  const blankTabId = await popup.evaluate(async () => {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    return tabs[0] ? tabs[0].id : null;
  });
  const popup2 = await context.newPage();
  await popup2.goto('chrome-extension://' + extId + '/src/popup.html?tabId=' + blankTabId);
  await popup2.waitForSelector('#emptyDetail .empty-guide-btn', { timeout: 6000 });
  const emptyBtnText = await popup2.textContent('#emptyDetail .empty-guide-btn');
  const [guide2] = await Promise.all([
    context.waitForEvent('page', { timeout: 8000 }),
    popup2.click('#emptyDetail .empty-guide-btn')
  ]);
  await guide2.waitForLoadState('load');
  check('未连接页面的空状态提供「查看使用说明」按钮，点击打开说明页',
    emptyBtnText.includes('使用说明') && guide2.url().includes('/src/guide.html'),
    emptyBtnText + ' | ' + guide2.url());
  await guide2.close();

  console.log('\n结果：' + results.filter((r) => r.ok).length + ' / ' + results.length + ' 通过');
  const failed = results.filter((r) => !r.ok);
  if (failed.length) {
    console.log('失败项：');
    failed.forEach((r) => console.log(' - ' + r.name + (r.detail ? '：' + r.detail : '')));
    process.exitCode = 1;
  }
} catch (e) {
  console.error('\nE2E 异常：', e);
  process.exitCode = 1;
} finally {
  await context.close();
  await server.close();
}
