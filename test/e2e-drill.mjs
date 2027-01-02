/*
 * ApiSheet · JSON 单元格下钻端到端测试
 * 覆盖：主表识别 JSON 单元格（数组 / JSON 字符串）、点击打开下钻弹层、对象键值视图、
 *       数组子表视图、多级下钻与返回上一级、Esc 关闭、普通文本不误判。
 * 用法：CHROME_PATH=/path/to/chromium node e2e-drill.mjs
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
const workDir = join(root, '.temp', 'jc-test-drill');
mkdirSync(workDir, { recursive: true });
const profileDir = mkdtempSync(join(tmpdir(), 'jc-profile-drill-'));

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail });
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (detail ? '  — ' + detail : ''));
}

async function clickCellButton(page, colName, rowIdx) {
  await page.evaluate(({ colName, rowIdx }) => {
    const ths = Array.from(document.querySelectorAll('#previewTable thead th'));
    const ci = ths.findIndex((th) => th.textContent.trim() === colName);
    const tr = document.querySelectorAll('#previewTable tbody tr')[rowIdx];
    const td = tr.querySelectorAll('td')[ci];
    const btn = td && td.querySelector('button');
    if (btn) btn.click();
  }, { colName, rowIdx });
}

const server = await startServer(0);
const context = await chromium.launchPersistentContext(profileDir, {
  headless: true,
  executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
  viewport: { width: 900, height: 800 },
  acceptDownloads: true,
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
  await page.goto(server.url + '/test-drill.html', { waitUntil: 'load' });
  await page.waitForFunction(() => !!window.__nested, null, { timeout: 8000 });
  await page.waitForTimeout(600);

  const popup = await context.newPage();
  await popup.addInitScript(() => {
    window.__copied = [];
    try {
      const clip = navigator.clipboard;
      const orig = clip && clip.writeText ? clip.writeText.bind(clip) : null;
      Object.defineProperty(clip, 'writeText', {
        configurable: true,
        value: function (t) {
          window.__copied.push(String(t));
          return orig ? orig(t).catch(() => {}) : Promise.resolve();
        }
      });
    } catch (e) {}
  });
  await popup.goto('chrome-extension://' + extId + '/src/popup.html');
  await popup.waitForSelector('.group-item', { timeout: 8000 });
  const tabId = await popup.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    const t = tabs.find((x) => (x.url || '').includes('/test-drill.html'));
    return t ? t.id : null;
  });
  await popup.goto('chrome-extension://' + extId + '/src/popup.html?tabId=' + tabId);
  await popup.waitForSelector('.group-item', { timeout: 8000 });
  await popup.waitForFunction(() => document.getElementById('entryList').textContent.includes('nested.json'), null, { timeout: 8000 });

  const group = popup.locator('.group-item').filter({ hasText: 'nested.json' }).first();
  await group.locator('.group-latest').click();
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 2 行'), null, { timeout: 8000 });
  await popup.waitForTimeout(300);

  /* 1. 主表识别：data.data 两行，ext.tags 与 detail 显示为可下钻单元格 */
  const main = await popup.evaluate(() => ({
    path: document.getElementById('tableSelect').value,
    chips: Array.from(document.querySelectorAll('.chip .txt')).map((x) => x.textContent),
    headers: Array.from(document.querySelectorAll('#previewTable thead th')).map((x) => x.textContent),
    jsonCells: document.querySelectorAll('#previewTable td.json-cell').length,
    tags: Array.from(document.querySelectorAll('#previewTable td.json-cell .json-preview')).map((x) => x.textContent)
  }));
  check('自动选中 data.data 表并识别嵌套字段',
    main.path === 'data.data' && main.chips.join(',') === 'id,name,ext.level,ext.tags,detail,memo',
    JSON.stringify({ path: main.path, chips: main.chips }));
  check('数组值与 JSON 字符串单元格可下钻（2 行 × 2 列 = 4 个）',
    main.jsonCells === 4 && main.tags.some((t) => t.includes('owner')) && main.tags.some((t) => t.includes('重点')),
    JSON.stringify({ jsonCells: main.jsonCells, tags: main.tags }));

  /* 2. 点击 detail 单元格 → 打开对象下钻弹层 */
  await clickCellButton(popup, 'detail', 0);
  await popup.waitForSelector('#drillOverlay:not([hidden])', { timeout: 4000 });
  await popup.waitForTimeout(150);
  const lvl1 = await popup.evaluate(() => ({
    title: document.getElementById('drillTitle').textContent,
    crumb: document.getElementById('drillCrumb').textContent,
    keys: Array.from(document.querySelectorAll('#drillBody td.drill-key')).map((x) => x.textContent),
    jsonCells: document.querySelectorAll('#drillBody td.json-cell').length,
    backDisabled: document.getElementById('drillBackBtn').disabled
  }));
  check('点击 JSON 单元格打开下钻弹层并展示对象字段',
    lvl1.title === '下钻查看 · 对象 · 2 个字段' && lvl1.keys.join(',') === 'owner,items' &&
    lvl1.crumb.includes('detail') && lvl1.crumb.includes('第 1 行') && lvl1.jsonCells === 2 && lvl1.backDisabled,
    JSON.stringify(lvl1));

  /* 2.1 当前层「复制表格」：对象层 → 字段 / 值 两列 TSV */
  await popup.click('#drillCopyTableBtn');
  await popup.waitForFunction(() => document.getElementById('toast').textContent.includes('当前层表格'), null, { timeout: 3000 });
  const objCopy = await popup.evaluate(() => ({
    toast: document.getElementById('toast').textContent,
    text: (window.__copied || []).slice(-1)[0] || ''
  }));
  const objLines = objCopy.text.split('\n');
  check('对象层「复制表格」输出可粘贴 Excel 的 TSV（字段 / 值 两列，嵌套值保留 JSON）',
    objCopy.toast.includes('已复制当前层表格（2 行 × 2 列）') &&
    objLines.length === 3 &&
    objLines[0] === '字段\t值' &&
    objLines[1].startsWith('owner\t') && objCopy.text.includes('"name":"张三"') && objCopy.text.includes('"sku":"S2"'),
    JSON.stringify({ toast: objCopy.toast, lines: objLines }));

  /* 3. 继续下钻 owner（对象） */
  await popup.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('#drillBody tbody tr'));
    const tr = rows.find((r) => r.querySelector('td.drill-key') && r.querySelector('td.drill-key').textContent === 'owner');
    tr.querySelector('td.json-cell button').click();
  });
  await popup.waitForTimeout(150);
  const lvl2 = await popup.evaluate(() => ({
    title: document.getElementById('drillTitle').textContent,
    crumb: document.getElementById('drillCrumb').textContent,
    text: document.getElementById('drillBody').textContent,
    backDisabled: document.getElementById('drillBackBtn').disabled
  }));
  check('可继续下钻对象字段（owner → 姓名 / 电话）',
    lvl2.title === '下钻查看 · 对象 · 2 个字段' && lvl2.crumb.includes('› owner') &&
    lvl2.text.includes('张三') && lvl2.text.includes('13800000000') && !lvl2.backDisabled,
    JSON.stringify({ title: lvl2.title, crumb: lvl2.crumb }));

  /* 4. 返回上一级，再下钻 items（对象数组 → 子表） */
  await popup.click('#drillBackBtn');
  await popup.waitForTimeout(150);
  const back1 = await popup.evaluate(() => ({
    title: document.getElementById('drillTitle').textContent,
    crumb: document.getElementById('drillCrumb').textContent,
    backDisabled: document.getElementById('drillBackBtn').disabled
  }));
  check('返回上一级回到 detail 对象层',
    back1.title === '下钻查看 · 对象 · 2 个字段' && back1.crumb.endsWith('detail · 第 1 行') && back1.backDisabled,
    JSON.stringify(back1));

  await popup.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('#drillBody tbody tr'));
    const tr = rows.find((r) => r.querySelector('td.drill-key') && r.querySelector('td.drill-key').textContent === 'items');
    tr.querySelector('td.json-cell button').click();
  });
  await popup.waitForTimeout(150);
  const lvl3 = await popup.evaluate(() => ({
    title: document.getElementById('drillTitle').textContent,
    crumb: document.getElementById('drillCrumb').textContent,
    headers: Array.from(document.querySelectorAll('#drillBody thead th')).map((x) => x.textContent),
    rows: Array.from(document.querySelectorAll('#drillBody tbody tr')).map((tr) => Array.from(tr.querySelectorAll('td')).map((td) => td.textContent))
  }));
  check('下钻对象数组展示为子表（2 行，sku / qty 列）',
    lvl3.title === '下钻查看 · 数组 · 2 项' && lvl3.headers.join(',') === '#,sku,qty' &&
    lvl3.rows.length === 2 && lvl3.rows[0][1] === 'S1' && lvl3.rows[0][2] === '2' && lvl3.rows[1][1] === 'S2',
    JSON.stringify(lvl3));

  /* 4.1 数组层「复制表格」：带 # 行号的三列 TSV */
  await popup.click('#drillCopyTableBtn');
  await popup.waitForFunction(() => document.getElementById('toast').textContent.includes('2 行 × 3 列'), null, { timeout: 3000 });
  const arrCopy = await popup.evaluate(() => ({
    toast: document.getElementById('toast').textContent,
    text: (window.__copied || []).slice(-1)[0] || ''
  }));
  check('数组层「复制表格」输出带行号的子表 TSV（# / sku / qty）',
    arrCopy.toast.includes('已复制当前层表格（2 行 × 3 列）') &&
    arrCopy.text === '#\tsku\tqty\n1\tS1\t2\n2\tS2\t1',
    JSON.stringify({ toast: arrCopy.toast, text: arrCopy.text }));

  /* 5. Esc 关闭弹层 */
  await popup.keyboard.press('Escape');
  await popup.waitForTimeout(150);
  const closed = await popup.evaluate(() => ({ hidden: document.getElementById('drillOverlay').hidden, body: document.getElementById('drillBody').textContent }));
  check('Esc 可关闭下钻弹层并清空内容', closed.hidden && closed.body === '', JSON.stringify(closed));

  /* 6. 下钻普通数组（ext.tags = ["重点","续约"]）→ 单列子表 */
  await clickCellButton(popup, 'ext.tags', 0);
  await popup.waitForSelector('#drillOverlay:not([hidden])', { timeout: 4000 });
  await popup.waitForTimeout(150);
  const tags = await popup.evaluate(() => ({
    title: document.getElementById('drillTitle').textContent,
    headers: Array.from(document.querySelectorAll('#drillBody thead th')).map((x) => x.textContent),
    cells: Array.from(document.querySelectorAll('#drillBody tbody tr')).map((tr) => Array.from(tr.querySelectorAll('td')).map((td) => td.textContent))
  }));
  check('下钻普通数组展示为「值」单列子表',
    tags.title === '下钻查看 · 数组 · 2 项' && tags.headers.join(',') === '#,值' &&
    tags.cells.length === 2 && tags.cells[0][1] === '重点' && tags.cells[1][1] === '续约',
    JSON.stringify(tags));

  /* 6.1 普通数组层「复制表格」：值单列 TSV */
  await popup.click('#drillCopyTableBtn');
  await popup.waitForFunction(() => document.getElementById('toast').textContent.includes('2 行 × 2 列'), null, { timeout: 3000 });
  const tagsCopy = await popup.evaluate(() => (window.__copied || []).slice(-1)[0] || '');
  check('普通数组层「复制表格」输出 # / 值 两列 TSV',
    tagsCopy === '#\t值\n1\t重点\n2\t续约',
    JSON.stringify(tagsCopy));

  /* 7. 普通文本单元格不显示下钻入口 */
  const plain = await popup.evaluate(() => {
    const ths = Array.from(document.querySelectorAll('#previewTable thead th'));
    const mi = ths.findIndex((th) => th.textContent.trim() === 'memo');
    const td = document.querySelectorAll('#previewTable tbody tr')[0].querySelectorAll('td')[mi];
    return { cls: td.className, html: td.innerHTML };
  });
  check('普通文本单元格不显示下钻按钮', !plain.cls.includes('json-cell') && !plain.html.includes('cell-drill'), JSON.stringify(plain));

  /* 8. 下钻弹层不再有视图切换条（「全部展开」已移到主表工具栏，见 e2e-flatten.mjs） */
  const noSwitcher = await popup.evaluate(() => ({
    views: !!document.getElementById('drillViews'),
    flat: !!document.getElementById('drillFlatBtn')
  }));
  check('下钻弹层里不再有「按层查看 / 全部展开」切换条', !noSwitcher.views && !noSwitcher.flat, JSON.stringify(noSwitcher));

  await popup.keyboard.press('Escape');
  await popup.waitForTimeout(150);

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
