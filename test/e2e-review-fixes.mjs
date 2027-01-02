/*
 * ApiSheet · 本轮审视修复回归测试（并入 1.16.0）
 * 覆盖：
 *   A. 隐藏列不再让列条件 / 主键去重失效（按钮计数与实际生效一致）
 *   B. 按结果搜索的关键词只作临时行筛选，不写入字段记忆；清空搜索后恢复
 *   C. 「清空」同步清掉重发合并 / HAR 导入的本地条目，轮询后不再复活
 *   D. 空列点开显示后可再次点回隐藏；反选 / 全选列按实际可见列计算
 *   E. 「刷新不丢」开关跨标签页同步到其它页面内容脚本
 *   F. 页面浮窗 iframe 在网页内真正加载扩展面板（web_accessible_resources）
 * 用法：CHROME_PATH=/path/to/chromium node e2e-review-fixes.mjs
 */
import { chromium } from 'playwright-core';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './server.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const extDir = resolve(here, '..');
const root = resolve(here, '..');
const artifacts = join(root, '.temp', 'jc-test-review');
mkdirSync(artifacts, { recursive: true });
const profileDir = mkdtempSync(join(tmpdir(), 'jc-profile-review-'));

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail });
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (detail ? '  — ' + detail : ''));
}

const POLL = { polling: 120, timeout: 12000 };

async function tableInfo(page) {
  return page.evaluate(() => ({
    meta: document.getElementById('previewMeta').textContent,
    headers: Array.from(document.querySelectorAll('#previewTable thead th')).map((th) => th.dataset.key),
    rows: Array.from(document.querySelectorAll('#previewTable tbody tr')).map((tr) => Array.from(tr.querySelectorAll('td')).map((td) => td.textContent)),
    chips: Array.from(document.querySelectorAll('#colChips .chip')).map((c) => ({ key: c.dataset.key, on: c.classList.contains('on') })),
    advBtn: document.getElementById('advFilterBtn').textContent,
    rowFilter: document.getElementById('rowFilterInput').value,
    dedupeKey: document.getElementById('dedupeKeySel').value
  }));
}

async function selectByUrl(page, part) {
  const group = page.locator('.group-item').filter({ hasText: part }).first();
  await group.locator('.group-latest').click();
  await page.waitForFunction((p) => document.getElementById('dUrl') && document.getElementById('dUrl').textContent.includes(p), part, POLL);
  await page.waitForTimeout(220);
}

async function setCondCol(page, idx, col) {
  await page.evaluate(({ idx, col }) => {
    const sel = document.querySelectorAll('#condList .cond-row')[idx].querySelector('.cond-col');
    sel.value = col;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  }, { idx, col });
  await page.waitForTimeout(90);
}
async function setCondOp(page, idx, op) {
  await page.evaluate(({ idx, op }) => {
    const sel = document.querySelectorAll('#condList .cond-row')[idx].querySelector('.cond-op');
    sel.value = op;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  }, { idx, op });
  await page.waitForTimeout(90);
}
async function setCondVal(page, idx, val) {
  await page.evaluate(({ idx, val }) => {
    const inp = document.querySelectorAll('#condList .cond-row')[idx].querySelector('.cond-val');
    inp.value = val;
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  }, { idx, val });
  await page.waitForTimeout(180);
}

async function getPrefs(page) {
  return page.evaluate(async () => {
    const r = await chrome.storage.local.get('jc:prefs:v1');
    return (r && r['jc:prefs:v1']) || {};
  });
}

const server = await startServer(0);
const host = new URL(server.url).host;

const context = await chromium.launchPersistentContext(profileDir, {
  headless: true,
  executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
  viewport: { width: 920, height: 820 },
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
  await page.waitForTimeout(1100);
  await page.evaluate(async () => {
    await fetch('/api/orders.json').then((r) => r.json());
    await fetch('/api/empty-cols.json').then((r) => r.json());
    const body = new URLSearchParams({ svc: 'SVC-1001', region: '华北', limitCount: '2' }).toString();
    await fetch('/api/search-multi', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
      body
    }).then((r) => r.json());
  });

  const popup = await context.newPage();
  await popup.goto('chrome-extension://' + extId + '/src/popup.html');
  await popup.waitForSelector('.group-item', { timeout: 8000 });
  const tabId = await popup.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    const t = tabs.find((x) => (x.url || '').includes('/test-blank.html'));
    return t ? t.id : null;
  });
  await popup.goto('chrome-extension://' + extId + '/src/popup.html?tabId=' + tabId);
  await popup.waitForSelector('.group-item', { timeout: 8000 });
  await popup.waitForFunction(() => {
    const t = document.getElementById('entryList').textContent;
    return t.includes('orders.json') && t.includes('empty-cols.json') && t.includes('search-multi');
  }, null, POLL);

  /* ============ A. 隐藏列后条件 / 去重仍生效 ============ */
  await selectByUrl(popup, 'orders.json');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 40 行'), null, POLL);
  await popup.click('#advFilterBtn');
  await popup.waitForSelector('#advFilterPanel:not([hidden])', { timeout: 3000 });
  await popup.click('#condAddBtn');
  await popup.waitForTimeout(120);
  await setCondCol(popup, 0, 'customer.level');
  await setCondOp(popup, 0, 'eq');
  await setCondVal(popup, 0, '黄金');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('筛选后 14 / 40 行'), null, POLL);

  await popup.locator('#colChips .chip[data-key="customer.level"]').click();
  await popup.waitForTimeout(200);
  const hiddenCond = await tableInfo(popup);
  check('A1 隐藏条件列后条件仍生效：仍为筛选后 14 / 40 行，按钮仍显示（1），表头不含被隐藏列',
    hiddenCond.meta.includes('筛选后 14 / 40 行') && hiddenCond.rows.length === 14 &&
    hiddenCond.advBtn.includes('（1）') && hiddenCond.headers.indexOf('customer.level') === -1,
    JSON.stringify({ meta: hiddenCond.meta, rows: hiddenCond.rows.length, btn: hiddenCond.advBtn, headers: hiddenCond.headers }));

  /* 清条件 → 主键去重也验证隐藏列 */
  await popup.click('#condClearBtn');
  await popup.waitForTimeout(200);
  await popup.selectOption('#dedupeKeySel', 'customer.level');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('去重后 3 行'), null, POLL);
  const hiddenDed = await tableInfo(popup);
  check('A2 隐藏主键列后去重仍生效：仍为去重后 3 行，按钮显示（1）',
    hiddenDed.meta.includes('去重后 3 行') && hiddenDed.rows.length === 3 && hiddenDed.advBtn.includes('（1）'),
    JSON.stringify({ meta: hiddenDed.meta, rows: hiddenDed.rows.length, btn: hiddenDed.advBtn }));

  /* 恢复该列并清掉去重与条件面板，避免影响后续 */
  await popup.locator('#colChips .chip[data-key="customer.level"]').click();
  await popup.waitForTimeout(150);
  await popup.click('#dedupeClearBtn');
  await popup.click('#advFilterBtn');
  await popup.waitForTimeout(150);
  const restored = await tableInfo(popup);
  check('A3 恢复列并关闭去重后回到 40 行、按钮不再计数',
    restored.meta.includes('共 40 行') && !restored.advBtn.includes('（'),
    JSON.stringify({ meta: restored.meta, btn: restored.advBtn }));

  /* ============ B. 按结果搜索的关键词不写入字段记忆 ============ */
  await popup.fill('#searchInput', 'SVC-1001');
  await popup.waitForFunction(() => document.getElementById('listFoot').textContent.includes('结果命中'), null, POLL);
  await popup.click('#entryList .entry-item');
  await popup.waitForFunction(() => {
    const u = document.getElementById('dUrl');
    return u && u.textContent.includes('search-multi') && document.getElementById('previewMeta').textContent.includes('筛选后 2 / 2 行');
  }, null, POLL);
  await popup.waitForTimeout(200);
  const filled = await tableInfo(popup);
  check('B1 点开命中接口：行筛选输入框显示关键词 SVC-1001，预览筛选后 2 / 2 行',
    filled.rowFilter === 'SVC-1001' && filled.meta.includes('筛选后 2 / 2 行'),
    JSON.stringify({ filter: filled.rowFilter, meta: filled.meta }));

  /* 点击列标签触发一次 persistConfig，检查字段记忆里不会被写入搜索关键词 */
  await popup.locator('#colChips .chip').first().click();
  await popup.waitForTimeout(350);
  await popup.locator('#colChips .chip').first().click();
  await popup.waitForTimeout(250);
  const prefsB = await getPrefs(popup);
  const profB = prefsB.profiles && prefsB.profiles[host + '/api/search-multi'];
  check('B2 命中后修改列配置触发持久化：字段记忆里的 rowFilter 仍为空（搜索词未落盘）',
    !!profB && !profB.rowFilter,
    JSON.stringify(profB ? { rowFilter: profB.rowFilter, hidden: profB.hidden } : null));

  /* 清空搜索后，临时筛选被移除，行筛选输入框恢复为空 */
  await popup.fill('#searchInput', '');
  await popup.waitForFunction(() => document.getElementById('rowFilterInput').value === '', null, POLL);
  await popup.waitForTimeout(250);
  const clearedB = await tableInfo(popup);
  check('B3 清空搜索后临时行筛选一并清除：输入框为空、预览恢复「共 N 行」',
    clearedB.rowFilter === '' && clearedB.meta.includes('共 ') && !clearedB.meta.includes('筛选后'),
    JSON.stringify({ filter: clearedB.rowFilter, meta: clearedB.meta }));

  /* ============ C. 清空同步清理 HAR 导入的本地条目 ============ */
  const harPath = join(artifacts, 'local-entry.har');
  writeFileSync(harPath, JSON.stringify({
    log: {
      version: '1.2',
      creator: { name: 'e2e', version: '1.0' },
      entries: [{
        startedDateTime: new Date().toISOString(),
        time: 0,
        request: { method: 'GET', url: 'https://har.example/api/local-list', httpVersion: 'HTTP/1.1', headers: [], queryString: [], cookies: [] },
        response: {
          status: 200,
          content: { mimeType: 'application/json', text: JSON.stringify({ data: { list: [{ id: 1, name: '本地A' }, { id: 2, name: '本地B' }] } }) }
        }
      }]
    }
  }), 'utf8');
  await popup.setInputFiles('#harFileInput', harPath);
  await popup.waitForFunction(() => document.getElementById('toast').textContent.includes('已从 HAR 导入'), null, POLL);
  await popup.waitForFunction(() => document.getElementById('entryList').textContent.includes('local-list'), null, POLL);
  check('C1 HAR 导入本地条目成功出现在列表', true);

  let clearMsg = '';
  popup.once('dialog', (d) => { clearMsg = d.message(); d.accept(); });
  await popup.click('#clearBtn');
  await popup.waitForFunction(() => document.getElementById('statCount').textContent === '0', null, POLL);
  check('C2 清空确认文案包含本地条目说明', clearMsg.includes('本地条目'), clearMsg.replace(/\n/g, ' '));

  /* 等待两轮 1.5s 轮询，确认本地条目不会复活 */
  await popup.waitForTimeout(3400);
  const afterClear = await popup.evaluate(() => ({
    count: document.getElementById('statCount').textContent,
    listText: document.getElementById('entryList').textContent,
    empty: (document.querySelector('.list-empty') || {}).textContent || ''
  }));
  check('C3 清空后轮询不再把重发 / HAR 本地条目合并回来（保持 0 条）',
    afterClear.count === '0' && !afterClear.listText.includes('local-list'),
    JSON.stringify(afterClear));

  /* 清空后页面内容脚本也被清掉：重新触发捕获前列表为空 */
  await page.evaluate(() => fetch('/api/empty-cols.json').then((r) => r.json()));
  await popup.waitForFunction(() => document.getElementById('entryList').textContent.includes('empty-cols.json'), null, POLL);

  /* ============ D. 空列切换 / 反选 / 全选列 ============ */
  await selectByUrl(popup, 'empty-cols.json');
  await popup.waitForTimeout(250);
  const d0 = await tableInfo(popup);
  check('D1 默认「隐藏空列」：empty_col / note 两个空列标签为关，预览只显示 id / name',
    d0.chips.find((c) => c.key === 'empty_col').on === false &&
    d0.chips.find((c) => c.key === 'note').on === false &&
    d0.headers.join(',') === 'id,name',
    JSON.stringify({ headers: d0.headers, chips: d0.chips }));

  await popup.locator('#colChips .chip[data-key="empty_col"]').click();
  await popup.waitForTimeout(200);
  const d1 = await tableInfo(popup);
  check('D2 点击空列标签可强制显示该空列（预览出现 empty_col）',
    d1.chips.find((c) => c.key === 'empty_col').on === true && d1.headers.indexOf('empty_col') !== -1,
    JSON.stringify({ headers: d1.headers, on: d1.chips.find((c) => c.key === 'empty_col').on }));

  await popup.locator('#colChips .chip[data-key="empty_col"]').click();
  await popup.waitForTimeout(200);
  const d2 = await tableInfo(popup);
  check('D3 再次点击可把它隐藏回去（修复：之前点开后无法再隐藏）',
    d2.chips.find((c) => c.key === 'empty_col').on === false && d2.headers.indexOf('empty_col') === -1,
    JSON.stringify({ headers: d2.headers, on: d2.chips.find((c) => c.key === 'empty_col').on }));

  await popup.click('#invertColsBtn');
  await popup.waitForTimeout(250);
  const d3 = await tableInfo(popup);
  check('D4 反选按实际可见列计算：原本隐藏的两个空列显示，原本显示的 id / name 隐藏',
    d3.headers.slice().sort().join(',') === 'empty_col,note',
    JSON.stringify(d3.headers));

  await popup.click('#allColsBtn');
  await popup.waitForTimeout(250);
  const d4 = await tableInfo(popup);
  check('D5 全选列：四个列标签全部显示，预览恢复 4 列（含空列）',
    d4.chips.every((c) => c.on) && d4.headers.join(',') === 'id,name,empty_col,note',
    JSON.stringify({ headers: d4.headers, on: d4.chips.map((c) => c.on) }));

  /* ============ E. 「刷新不丢」开关跨标签页同步 ============ */
  const page2 = await context.newPage();
  await page2.goto(server.url + '/test-blank.html', { waitUntil: 'load' });
  await page2.waitForTimeout(1200);
  const tab2Id = await popup.evaluate(async (id1) => {
    const tabs = await chrome.tabs.query({});
    const t = tabs.find((x) => (x.url || '').includes('/test-blank.html') && x.id !== id1);
    return t ? t.id : null;
  }, tabId);
  if (tab2Id == null) {
    check('E1 「刷新不丢」开关同步到其它标签页内容脚本', false, '未找到第二个测试标签页');
  } else {
    await popup.click('#settingsBtn');
    await popup.check('#persistToggle');
    await popup.waitForTimeout(500);
    const meta2 = await popup.evaluate(async (id) => {
      try { return await chrome.tabs.sendMessage(id, { type: 'JC_GET_META' }); } catch (e) { return { error: String(e) }; }
    }, tab2Id);
    check('E1 「刷新不丢」在标签页 A 打开后，标签页 B 的内容脚本也收到 persist=true（storage.onChanged 同步）',
      !!(meta2 && meta2.persist === true),
      JSON.stringify({ persist: meta2 && meta2.persist, error: meta2 && meta2.error }));
    await popup.uncheck('#persistToggle');
    await popup.waitForTimeout(200);
    await popup.keyboard.press('Escape');
  }
  await page2.close();

  /* ============ F. 页面浮窗 iframe 真正加载扩展面板 ============ */
  await page.bringToFront();
  await page.waitForTimeout(200);
  await popup.evaluate(() => document.getElementById('floatBtn').click());
  await page.waitForFunction(() => !!document.getElementById('jc-float-host'), null, POLL);
  await page.waitForTimeout(1200);
  const frameUrls = page.frames().map((f) => f.url());
  const floatFrame = page.frames().find((f) => f.url().includes('popup.html?float=1'));
  let floatInfo = null;
  if (floatFrame) {
    try {
      floatInfo = await floatFrame.evaluate(() => ({
        hasList: !!document.getElementById('entryList'),
        hasStat: !!document.getElementById('statCount'),
        stat: document.getElementById('statCount').textContent
      }));
    } catch (e) {
      floatInfo = { error: String(e) };
    }
  }
  check('F1 页面浮窗 iframe 真正加载扩展面板（web_accessible_resources 生效，非空白/错误页）',
    !!floatFrame && !!floatInfo && floatInfo.hasList && floatInfo.hasStat && floatInfo.stat !== '0',
    JSON.stringify({ frames: frameUrls, info: floatInfo }));
  await popup.evaluate(() => document.getElementById('floatBtn').click());
  await page.waitForTimeout(300);

  console.log('\n==== 结果：' + results.filter((r) => r.ok).length + ' / ' + results.length + ' 通过 ====');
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
