/*
 * ApiSheet · 界面与功能自检
 * 检查：按钮可见/不重叠/不溢出、面板横向滚动、表格与列标签溢出、设置菜单、列隐藏、收藏、筛选、导出、Python、定位。
 * 用法：CHROME_PATH=/path/to/chromium node ui-check.mjs
 */
import { chromium } from 'playwright-core';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './server.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const extDir = resolve(here, '..');
const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond });
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (detail ? '  — ' + detail : ''));
}
function overlap(a, b) {
  const x = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const y = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return x * y;
}

const server = await startServer(0);
const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), 'jc-ui-')), {
  headless: true,
  executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
  viewport: { width: 800, height: 600 },
  ignoreDefaultArgs: ['--disable-extensions'],
  args: ['--disable-extensions-except=' + extDir, '--load-extension=' + extDir, '--no-sandbox', '--disable-gpu']
});
let failed = false;
try {
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
  const extId = new URL(sw.url()).host;
  const page = context.pages()[0] || await context.newPage();
  await page.goto(server.url + '/test.html');
  await page.waitForTimeout(1900);

  const popup = await context.newPage();
  await popup.goto('chrome-extension://' + extId + '/src/popup.html');
  await popup.waitForSelector('.group-item', { timeout: 8000 });
  const tabId = await popup.evaluate(async () => (await chrome.tabs.query({})).find((t) => (t.url || '').includes('/test.html')).id);
  await popup.goto('chrome-extension://' + extId + '/src/popup.html?tabId=' + tabId);
  await popup.waitForSelector('.group-item');
  const group = popup.locator('.group-item').filter({ hasText: 'orders.json' }).first();
  await group.locator('.group-latest').click();
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('40'));

  // 1. 顶栏按钮：全部可见、在视口内、互不遮挡
  const topInfo = await popup.evaluate(() => {
    const ids = ['pauseBtn', 'clearBtn', 'locateBtn', 'floatBtn', 'fullBtn', 'settingsBtn'];
    const boxes = ids.map((id) => {
      const el = document.getElementById(id);
      if (!el) return { id, missing: true };
      const r = el.getBoundingClientRect();
      return { id, left: r.left, top: r.top, right: r.right, bottom: r.bottom, visible: r.width > 0 && r.height > 0 };
    });
    return { boxes, inner: { w: innerWidth, h: innerHeight }, scrollW: document.documentElement.scrollWidth };
  });
  const visibleTop = topInfo.boxes.filter((b) => b.visible && b.left >= 0 && b.right <= topInfo.inner.w && b.top >= 0 && b.bottom <= topInfo.inner.h);
  check('顶栏 6 个主要按钮全部可见且在视口内', visibleTop.length === 6, JSON.stringify(topInfo.boxes.filter((b) => !b.visible || b.right > topInfo.inner.w)));
  let topOverlaps = [];
  for (let i = 0; i < visibleTop.length; i++) {
    for (let j = i + 1; j < visibleTop.length; j++) {
      if (overlap(visibleTop[i], visibleTop[j]) > 1) topOverlaps.push(visibleTop[i].id + '+' + visibleTop[j].id);
    }
  }
  check('顶栏按钮互不重叠', topOverlaps.length === 0, topOverlaps.join(','));
  check('面板没有意外横向滚动', topInfo.scrollW <= topInfo.inner.w + 1, 'scrollWidth=' + topInfo.scrollW + ' innerWidth=' + topInfo.inner.w);

  // 2. 详情区按钮可见且不重叠
  const detailInfo = await popup.evaluate(() => {
    const ids = ['replayBtn', 'allColsBtn', 'invertColsBtn', 'exportXlsxBtn', 'exportCsvBtn', 'copyTsvBtn', 'copyJsonBtn'];
    return ids.map((id) => {
      const el = document.getElementById(id);
      const r = el.getBoundingClientRect();
      return { id, left: r.left, top: r.top, right: r.right, bottom: r.bottom, visible: r.width > 0 && r.height > 0 };
    });
  });
  const visibleDetail = detailInfo.filter((b) => b.visible && b.left >= 0 && b.right <= topInfo.inner.w && b.top >= 0 && b.bottom <= topInfo.inner.h);
  check('详情区 7 个主要操作按钮全部可见', visibleDetail.length === 7, JSON.stringify(detailInfo.filter((b) => !b.visible)));
  let detailOverlaps = [];
  for (let i = 0; i < visibleDetail.length; i++) {
    for (let j = i + 1; j < visibleDetail.length; j++) {
      if (overlap(visibleDetail[i], visibleDetail[j]) > 1) detailOverlaps.push(visibleDetail[i].id + '+' + visibleDetail[j].id);
    }
  }
  check('详情区按钮互不遮挡', detailOverlaps.length === 0, detailOverlaps.join(','));

  // 3. 表格和列标签不撑破容器
  const overflow = await popup.evaluate(() => {
    const wrap = document.querySelector('.preview-wrap');
    const table = document.getElementById('previewTable');
    const chips = document.getElementById('colChips');
    return {
      tableOverflow: table.scrollWidth - wrap.clientWidth,
      chipsOverflow: chips.scrollWidth - chips.clientWidth,
      wrapW: wrap.clientWidth,
      wrapScrollable: getComputedStyle(wrap).overflowX === 'auto' || getComputedStyle(wrap).overflowX === 'scroll'
    };
  });
  check('预览表在独立滚动容器内，不撑破面板', overflow.wrapW > 0 && overflow.wrapScrollable, JSON.stringify(overflow));
  check('列标签容器不意外横向溢出', overflow.chipsOverflow <= 4, 'chips overflow=' + overflow.chipsOverflow);

  // 4. 设置菜单可打开并包含去重选项
  await popup.click('#settingsBtn');
  const settingsVisible = await popup.locator('#settingsMenu').isVisible();
  const dedupeModeVisible = await popup.locator('#dedupeMode').isVisible();
  check('设置菜单可打开且去重范围可选', settingsVisible && dedupeModeVisible);
  // 4.1 主题配色：默认移动蓝，4 个配色可切换并生效
  const swatchCount = await popup.locator('#themePicker .theme-swatch').count();
  const defaultTheme = await popup.evaluate(() => ({
    attr: document.documentElement.getAttribute('data-theme'),
    accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
    active: (document.querySelector('#themePicker .theme-swatch.active') || { getAttribute: () => '' }).getAttribute('data-theme-value')
  }));
  check('默认配色为移动蓝（data-theme=blue，主色 #0b7fd1）',
    defaultTheme.attr === 'blue' && defaultTheme.accent === '#0b7fd1' && defaultTheme.active === 'blue',
    JSON.stringify(defaultTheme));
  await popup.locator('#themePicker .theme-swatch[data-theme-value="blue"]').click();
  await popup.waitForTimeout(120);
  const blueAccent = await popup.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim());
  const blueAttr = await popup.evaluate(() => document.documentElement.getAttribute('data-theme'));
  await popup.locator('#themePicker .theme-swatch[data-theme-value="green"]').click();
  await popup.waitForTimeout(120);
  const greenAttr = await popup.evaluate(() => document.documentElement.getAttribute('data-theme'));
  check('设置里提供 4 套配色，切换后主题变量生效', swatchCount === 4 && blueAttr === 'blue' && blueAccent === '#0b7fd1' && !greenAttr, 'count=' + swatchCount + ' blue=' + blueAccent + ' green=' + greenAttr);
  await popup.click('#settingsBtn');

  // 5. 功能：隐藏列、筛选、收藏
  await popup.locator('.chip').filter({ hasText: /^note$/ }).click();
  await popup.fill('#rowFilterInput', '成都');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('筛选后'));
  const filtered = await popup.textContent('#previewMeta');
  check('列隐藏 + 行筛选功能正常', filtered.includes('筛选后 5 / 40 行'), filtered);

  await popup.locator('.group-item').filter({ hasText: 'orders.json' }).first().locator('.group-star').click();
  const starred = await popup.locator('.group-star.active').count();
  check('接口收藏按钮可点击并生效', starred === 1, 'active=' + starred);

  // 6. 导出与 Python
  const [download] = await Promise.all([popup.waitForEvent('download'), popup.click('#exportXlsxBtn')]);
  const name = download.suggestedFilename();
  check('Excel 导出按钮可触发下载', /\.xlsx$/.test(name), name);
  await popup.click('[data-menu="codeMenu"]');
  await popup.waitForTimeout(120);
  const menuVisible = await popup.locator('#codeMenu .menu-pop').isVisible();
  await popup.click('#pythonBtn');
  await popup.waitForFunction(() => document.getElementById('toast').textContent.includes('Python'));
  check('「复制代码」菜单可展开，Python 可复制并提示成功', menuVisible && (await popup.textContent('#toast')).includes('Python requests'));

  // 7. 定位开关
  await popup.click('#locateBtn');
  const locateOn = await popup.evaluate(() => document.getElementById('locateBtn').textContent.includes('定位中'));
  await popup.click('#locateBtn');
  const locateOff = await popup.evaluate(() => document.getElementById('locateBtn').textContent === '定位');
  check('定位按钮可开启 / 关闭', locateOn && locateOff, locateOn + '/' + locateOff);

  // 8. 分组按钮（展开/折叠、归类/时间、收藏过滤）
  await popup.click('#expandAllBtn');
  const expanded = await popup.locator('.group-item.expanded').count();
  await popup.click('#expandAllBtn');
  await popup.click('#favFilterBtn');
  const favOnly = await popup.locator('.group-item').count();
  await popup.click('#favFilterBtn');
  check('展开折叠、只看收藏按钮功能正常', expanded >= 1 && favOnly === 1, 'expanded=' + expanded + ' favOnly=' + favOnly);

  console.log('\n界面自检：' + results.filter((r) => r.ok).length + ' / ' + results.length + ' 通过');
  failed = results.some((r) => !r.ok);
} catch (e) {
  failed = true;
  console.error('UI 自检异常：', e);
} finally {
  await context.close();
  await server.close();
}
process.exit(failed ? 1 : 0);