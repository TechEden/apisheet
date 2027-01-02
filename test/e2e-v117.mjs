/*
 * ApiSheet · 1.16.0 合集测试：站点分类与标签 / 列条件筛选与主键去重 / 按结果搜索接口 / 上下左右自由调整空间
 * 覆盖：
 *   A. 列条件筛选（1.18）：多条件（包含/等于/大于/为空…）、与关键词行筛选叠加、删除/清空、持久化
 *   B. 主键去重（1.18）：按列保留首条 / 末条、与条件叠加、持久化
 *   C. 站点分类与标签（1.17）：收藏后站点管理、新增分类、弹窗设置分类/标签、行内改分类、列表按分类/标签筛选、更多菜单入口
 *   D. 配置导出 v2（1.17）：按范围只导出收藏与站点分类、全部导出含站点字段、导入 v2 合并站点分类与分类列表
 *   E. 按结果搜索接口：搜索响应内容命中接口与行数、点开自动筛出命中行、多接口命中、无命中提示、清空恢复
 *   F. 上下 / 左右自由调整空间：宽屏拖动改变列表宽度并持久化、双击恢复；窄屏切换为上下布局拖动高度并持久化
 * 用法：CHROME_PATH=/path/to/chromium node e2e-v117.mjs
 */
import { chromium } from 'playwright-core';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './server.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const extDir = resolve(here, '..');
const root = resolve(here, '..');
const artifacts = join(root, '.temp', 'jc-test-v117');
mkdirSync(artifacts, { recursive: true });
const profileDir = mkdtempSync(join(tmpdir(), 'jc-profile-v117-'));

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail });
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (detail ? '  — ' + detail : ''));
}

const POLL = { polling: 200, timeout: 15000 };

async function selectByUrl(page, part) {
  const group = page.locator('.group-item').filter({ hasText: part }).first();
  await group.locator('.group-latest').click();
  await page.waitForFunction((p) => document.getElementById('dUrl') && document.getElementById('dUrl').textContent.includes(p), part, POLL);
  await page.waitForTimeout(250);
}

async function tableInfo(page) {
  return page.evaluate(() => ({
    meta: document.getElementById('previewMeta').textContent,
    headers: Array.from(document.querySelectorAll('#previewTable thead th')).map((th) => th.dataset.key),
    rows: Array.from(document.querySelectorAll('#previewTable tbody tr')).map((tr) => Array.from(tr.querySelectorAll('td')).map((td) => td.textContent)),
    matched: document.querySelectorAll('#previewTable tbody tr.matched').length,
    empty: document.getElementById('previewEmpty').hidden ? '' : document.getElementById('previewEmpty').textContent,
    advBtn: document.getElementById('advFilterBtn').textContent,
    panelHidden: document.getElementById('advFilterPanel').hidden,
    rowFilter: document.getElementById('rowFilterInput').value,
    condRows: Array.from(document.querySelectorAll('#condList .cond-row')).map((row) => ({
      col: row.querySelector('.cond-col') ? row.querySelector('.cond-col').value : '',
      op: row.querySelector('.cond-op') ? row.querySelector('.cond-op').value : '',
      val: row.querySelector('.cond-val') ? row.querySelector('.cond-val').value : '',
      valDisabled: row.querySelector('.cond-val') ? row.querySelector('.cond-val').disabled : null
    })),
    condHint: document.getElementById('condHint').textContent,
    condEmpty: (document.querySelector('#condList .cond-empty') || {}).textContent || '',
    dedupeKey: document.getElementById('dedupeKeySel').value,
    dedupeKeep: document.getElementById('dedupeKeepSel').value,
    dedupeHint: document.getElementById('dedupeHint').textContent
  }));
}

async function setCondCol(page, idx, col) {
  await page.evaluate(({ idx, col }) => {
    const row = document.querySelectorAll('#condList .cond-row')[idx];
    const sel = row && row.querySelector('.cond-col');
    if (!sel) return;
    sel.value = col;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  }, { idx, col });
  await page.waitForTimeout(90);
}

async function setCondOp(page, idx, op) {
  await page.evaluate(({ idx, op }) => {
    const row = document.querySelectorAll('#condList .cond-row')[idx];
    const sel = row && row.querySelector('.cond-op');
    if (!sel) return;
    sel.value = op;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  }, { idx, op });
  await page.waitForTimeout(90);
}

async function setCondVal(page, idx, val) {
  await page.evaluate(({ idx, val }) => {
    const row = document.querySelectorAll('#condList .cond-row')[idx];
    const inp = row && row.querySelector('.cond-val');
    if (!inp) return;
    inp.value = val;
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  }, { idx, val });
  await page.waitForTimeout(160);
}

async function getPrefs(page) {
  return page.evaluate(async () => {
    const r = await chrome.storage.local.get('jc:prefs:v1');
    return (r && r['jc:prefs:v1']) || {};
  });
}

const server = await startServer(0);
const server2 = await startServer(0);
const host1 = new URL(server.url).host;
const host2 = new URL(server2.url).host;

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
  await page.waitForTimeout(1200);
  await page.evaluate(async (url2) => {
    await fetch('/api/orders.json').then((r) => r.json());
    await fetch('/api/shops.json').then((r) => r.json());
    const body = new URLSearchParams({ svc: 'SVC-1001', region: '华北', limitCount: '2' }).toString();
    await fetch('/api/search-multi', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
      body
    }).then((r) => r.json());
    /* 第二个端口 = 另一个站点（host 不同） */
    await fetch(url2 + '/api/users.json').then((r) => r.json());
  }, server2.url);

  const popup = await context.newPage();
  await popup.goto('chrome-extension://' + extId + '/src/popup.html');
  await popup.waitForSelector('.group-item', { timeout: 8000 });
  const tabId = await popup.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    const t = tabs.find((x) => (x.url || '').includes('/test-blank.html'));
    return t ? t.id : null;
  });
  const popupUrl = 'chrome-extension://' + extId + '/src/popup.html?tabId=' + tabId;
  await popup.goto(popupUrl);
  await popup.waitForSelector('.group-item', { timeout: 8000 });
  await popup.waitForFunction(() => {
    const t = document.getElementById('entryList').textContent;
    return t.includes('orders.json') && t.includes('search-multi') && t.includes('users.json') && t.includes('shops.json');
  }, null, POLL);

  /* ============ A. 列条件筛选（1.18） ============ */
  await selectByUrl(popup, 'orders.json');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 40 行'), null, POLL);

  const initAdv = await tableInfo(popup);
  check('初始：条件 / 去重按钮存在且面板收起，预览「共 40 行」',
    initAdv.advBtn.trim() === '条件 / 去重' && initAdv.panelHidden === true && initAdv.meta.includes('共 40 行'),
    JSON.stringify({ advBtn: initAdv.advBtn, meta: initAdv.meta }));

  await popup.click('#advFilterBtn');
  await popup.waitForSelector('#advFilterPanel:not([hidden])', { timeout: 3000 });
  const openedAdv = await tableInfo(popup);
  check('点「条件 / 去重」展开面板：无条件下给出占位说明，去重默认「不去重」',
    openedAdv.panelHidden === false && openedAdv.condEmpty.includes('还没有条件') && openedAdv.condRows.length === 0 &&
    openedAdv.dedupeKey === '' && openedAdv.condHint.includes('可叠加'),
    JSON.stringify({ condEmpty: openedAdv.condEmpty.slice(0, 20), hint: openedAdv.condHint }));

  /* A1. 添加条件：customer.level 等于 黄金 → 14 / 40 */
  await popup.click('#condAddBtn');
  await popup.waitForTimeout(120);
  await setCondCol(popup, 0, 'customer.level');
  await setCondOp(popup, 0, 'eq');
  await setCondVal(popup, 0, '黄金');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('筛选后 14 / 40 行'), null, POLL);
  let t1 = await tableInfo(popup);
  const lvlIdx = t1.headers.indexOf('customer.level');
  check('单条件「customer.level 等于 黄金」：筛选后 14 / 40 行，预览 14 行且整列都是黄金，条件面板显示 1 条条件',
    t1.rows.length === 14 && t1.rows.every((r) => r[lvlIdx] === '黄金') && t1.condRows.length === 1 &&
    t1.condRows[0].col === 'customer.level' && t1.condRows[0].op === 'eq' && t1.advBtn.includes('（1）') &&
    t1.condHint.includes('已启用 1 条条件'),
    JSON.stringify({ meta: t1.meta, rows: t1.rows.length, cond: t1.condRows, btn: t1.advBtn }));

  /* A2. 与关键词行筛选叠加：黄金 + 关键词「顾南」（含顾南的 4 单里 2 单是黄金） */
  await popup.fill('#rowFilterInput', '顾南');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('筛选后 2 / 40 行'), null, POLL);
  const tKw = await tableInfo(popup);
  check('关键词行筛选与列条件叠加（黄金 + 顾南）→ 筛选后 2 / 40 行，2 行全部命中高亮',
    tKw.rows.length === 2 && tKw.matched === 2 && tKw.rows.every((r) => r.join(' ').includes('顾南') && r[lvlIdx] === '黄金'),
    JSON.stringify({ meta: tKw.meta, matched: tKw.matched, rows: tKw.rows.length }));
  await popup.fill('#rowFilterInput', '');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('筛选后 14 / 40 行'), null, POLL);

  /* A3. 再加一条条件：amount 大于 300 → 12 / 40；改成 note 不为空 → 4 / 40 */
  await popup.click('#condAddBtn');
  await popup.waitForTimeout(120);
  await setCondCol(popup, 1, 'amount');
  await setCondOp(popup, 1, 'gt');
  await setCondVal(popup, 1, '300');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('筛选后 12 / 40 行'), null, POLL);
  const t2 = await tableInfo(popup);
  const amtIdx = t2.headers.indexOf('amount');
  check('两条条件同时生效（黄金 且 amount 大于 300）→ 筛选后 12 / 40 行，金额均 > 300，按钮显示（2）',
    t2.rows.length === 12 && t2.rows.every((r) => r[lvlIdx] === '黄金' && Number(r[amtIdx]) > 300) &&
    t2.advBtn.includes('（2）') && t2.condRows.length === 2,
    JSON.stringify({ meta: t2.meta, rows: t2.rows.length, btn: t2.advBtn }));

  await setCondCol(popup, 1, 'note');
  await setCondOp(popup, 1, 'notempty');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('筛选后 4 / 40 行'), null, POLL);
  const t3 = await tableInfo(popup);
  check('「notempty 不为空」不需要填值（输入框禁用），黄金且备注不为空 → 筛选后 4 / 40 行',
    t3.rows.length === 4 && t3.condRows[1].op === 'notempty' && t3.condRows[1].valDisabled === true,
    JSON.stringify({ meta: t3.meta, cond: t3.condRows[1] }));

  /* A4. 删除第二条条件 → 回到 14；清空全部条件 → 共 40 行 */
  await popup.evaluate(() => {
    const row = document.querySelectorAll('#condList .cond-row')[1];
    const del = row && row.querySelector('.cond-del');
    if (del) del.click();
  });
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('筛选后 14 / 40 行'), null, POLL);
  await popup.click('#condClearBtn');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 40 行'), null, POLL);
  const t4 = await tableInfo(popup);
  check('删除单条条件与「清空条件」后恢复：无筛选时显示「共 40 行」，按钮回到「条件 / 去重」',
    t4.rows.length === 40 && t4.condRows.length === 0 && t4.advBtn.trim() === '条件 / 去重',
    JSON.stringify({ meta: t4.meta, btn: t4.advBtn }));

  /* ============ B. 主键去重（1.18） ============ */
  await popup.selectOption('#dedupeKeySel', 'customer.level');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('去重后 3 行'), null, POLL);
  const d1 = await tableInfo(popup);
  const idIdx = d1.headers.indexOf('id');
  const firstIds = [d1.rows[0][idIdx].slice(-3), d1.rows[1][idIdx].slice(-3), d1.rows[2][idIdx].slice(-3)].join(',');
  check('按 customer.level 去重保留首条：40 行 → 3 行（去掉 37 行），分别保留最早的 301 / 302 / 303',
    d1.rows.length === 3 && d1.meta.includes('去重后 3 行') && d1.meta.includes('去掉 37 行') && firstIds === '301,302,303' &&
    d1.dedupeKey === 'customer.level' && d1.dedupeHint.includes('最先'),
    JSON.stringify({ meta: d1.meta, ids: firstIds, hint: d1.dedupeHint }));

  await popup.selectOption('#dedupeKeepSel', 'last');
  await popup.waitForTimeout(200);
  const d2 = await tableInfo(popup);
  const lastIds = [d2.rows[0][idIdx].slice(-3), d2.rows[1][idIdx].slice(-3), d2.rows[2][idIdx].slice(-3)].join(',');
  check('切换保留末条：仍 3 行，保留各等级最后一次出现的 338 / 339 / 340',
    d2.rows.length === 3 && d2.meta.includes('去重后 3 行') && lastIds === '338,339,340' && d2.dedupeHint.includes('最后'),
    JSON.stringify({ meta: d2.meta, ids: lastIds, hint: d2.dedupeHint }));
  await popup.selectOption('#dedupeKeepSel', 'first');
  await popup.waitForTimeout(200);

  /* B1. 条件 + 去重叠加：黄金 且 按 customer.level 去重 → 1 行 */
  await popup.click('#condAddBtn');
  await popup.waitForTimeout(120);
  await setCondCol(popup, 0, 'customer.level');
  await setCondOp(popup, 0, 'eq');
  await setCondVal(popup, 0, '黄金');
  await popup.waitForFunction(() => {
    const m = document.getElementById('previewMeta').textContent;
    return m.includes('筛选后 14 / 40 行') && m.includes('去重后 1 行');
  }, null, POLL);
  const d3 = await tableInfo(popup);
  check('列条件 + 主键去重叠加：筛选后 14 / 40 行 · 去重后 1 行（去掉 13 行），按钮显示（2）',
    d3.rows.length === 1 && d3.rows[0][idIdx].endsWith('301') && d3.meta.includes('去掉 13 行') && d3.advBtn.includes('（2）'),
    JSON.stringify({ meta: d3.meta, btn: d3.advBtn }));

  /* B2. 持久化：刷新面板后重新选中同一接口，条件与去重恢复 */
  await popup.waitForTimeout(400);
  await popup.reload();
  await popup.waitForSelector('.group-item', { timeout: 8000 });
  await popup.waitForFunction(() => document.getElementById('entryList').textContent.includes('orders.json'), null, POLL);
  await selectByUrl(popup, 'orders.json');
  await popup.waitForFunction(() => {
    const m = document.getElementById('previewMeta').textContent;
    return m.includes('筛选后 14 / 40 行') && m.includes('去重后 1 行');
  }, null, POLL);
  await popup.click('#advFilterBtn');
  await popup.waitForSelector('#advFilterPanel:not([hidden])', { timeout: 3000 });
  const restored = await tableInfo(popup);
  check('条件与去重按接口持久化：刷新面板后仍为「筛选后 14 / 40 行 · 去重后 1 行」，面板恢复条件与去重列',
    restored.condRows.length === 1 && restored.condRows[0].col === 'customer.level' && restored.condRows[0].op === 'eq' &&
    restored.condRows[0].val === '黄金' && restored.dedupeKey === 'customer.level' && restored.dedupeKeep === 'first' &&
    restored.advBtn.includes('（2）'),
    JSON.stringify({ cond: restored.condRows, dk: restored.dedupeKey, keep: restored.dedupeKeep }));

  /* 清理：清空条件与去重，关闭面板 */
  await popup.click('#condClearBtn');
  await popup.click('#dedupeClearBtn');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 40 行'), null, POLL);
  await popup.click('#advFilterBtn');
  await popup.waitForFunction(() => document.getElementById('advFilterPanel').hidden === true, null, POLL);
  check('清空条件 + 关闭去重后恢复「共 40 行」与按钮「条件 / 去重」',
    (await tableInfo(popup)).advBtn.trim() === '条件 / 去重');

  /* ============ C. 站点分类与标签（1.17） ============ */
  await popup.evaluate(() => { window.scrollTo(0, 0); });
  const starGroup = async (text) => {
    const g = popup.locator('.group-item').filter({ hasText: text }).first();
    await g.locator('.group-star').click();
    await popup.waitForTimeout(200);
  };
  await starGroup('shops.json');
  await starGroup('users.json');
  const afterStar = await popup.evaluate(() => ({
    stars: document.querySelectorAll('.group-star.active').length,
    filtersHidden: document.getElementById('siteFilters').hidden,
    catOpts: Array.from(document.getElementById('siteCatFilter').options).map((o) => o.textContent),
    tagOpts: Array.from(document.getElementById('siteTagFilter').options).map((o) => o.textContent)
  }));
  check('收藏两个站点后出现分类 / 标签筛选条（预置 4 个分类 + 未分类）',
    afterStar.stars === 2 && afterStar.filtersHidden === false &&
    afterStar.catOpts.join(',') === '全部分类,工作,测试,财务,其他,未分类' && afterStar.tagOpts.join(',') === '全部标签',
    JSON.stringify(afterStar));

  await popup.click('#settingsBtn');
  await popup.waitForFunction(() => document.getElementById('settingsMenu').hidden === false, null, POLL);
  const mgr0 = await popup.evaluate(() => ({
    rows: Array.from(document.querySelectorAll('#siteMgrList .site-mgr-item')).map((x) => ({ host: x.dataset.host, text: x.textContent })),
    cats: Array.from(document.querySelectorAll('#siteCatList .site-cat-chip')).map((x) => x.textContent.replace('×', '').trim())
  }));
  check('设置里新增「站点分类与标签」：列出 2 个收藏站点（各 1 个收藏）与 4 个预置分类',
    mgr0.rows.length === 2 && mgr0.rows.some((r) => r.host === host1 && r.text.includes('1 个收藏')) &&
    mgr0.rows.some((r) => r.host === host2 && r.text.includes('1 个收藏')) &&
    mgr0.cats.join(',') === '工作,测试,财务,其他',
    JSON.stringify(mgr0));

  /* 新增分类「要客」（回车提交）+ 重复添加提示 */
  await popup.fill('#siteCatAddInput', '要客');
  await popup.press('#siteCatAddInput', 'Enter');
  await popup.waitForTimeout(200);
  let p0 = await getPrefs(popup);
  check('新增自定义分类「要客」：分类列表与存储同步，输入框清空',
    (p0.siteCats || []).includes('要客') && (await popup.locator('#siteCatList .site-cat-chip').count()) === 5 &&
    (await popup.inputValue('#siteCatAddInput')) === '',
    JSON.stringify({ cats: p0.siteCats }));
  await popup.fill('#siteCatAddInput', '要客');
  await popup.click('#siteCatAddBtn');
  await popup.waitForFunction(() => document.getElementById('toast').textContent.includes('已存在'), null, POLL);
  check('重复添加同名分类给出提示', (await popup.textContent('#toast')).includes('分类「要客」已存在'));

  /* 站点行「编辑」打开弹窗：分类选 工作，标签「月度报表, 要客」 */
  await popup.click('#siteMgrList .site-mgr-item[data-host="' + host1 + '"] .sm-edit-btn');
  await popup.waitForSelector('#siteMetaOverlay:not([hidden])', { timeout: 3000 });
  const modal0 = await popup.evaluate(() => ({
    host: document.getElementById('smHost').textContent,
    catOpts: Array.from(document.getElementById('smCat').options).map((o) => o.textContent),
    tags: document.getElementById('smTags').value
  }));
  check('站点分类弹窗：显示站点 host，分类下拉含自定义分类，标签默认为空',
    modal0.host === host1 && modal0.catOpts.includes('要客') && modal0.catOpts[0] === '未分类' && modal0.tags === '',
    JSON.stringify(modal0));
  await popup.selectOption('#smCat', '工作');
  await popup.fill('#smTags', '月度报表, 要客');
  await popup.click('#smSaveBtn');
  await popup.waitForFunction(() => document.getElementById('siteMetaOverlay').hidden === true, null, POLL);
  await popup.waitForTimeout(200);
  let p1 = await getPrefs(popup);
  check('弹窗保存站点分类与标签：siteMeta 记录分类「工作」、标签 [月度报表, 要客]，提示已保存',
    p1.siteMeta && p1.siteMeta[host1] && p1.siteMeta[host1].cat === '工作' &&
    (p1.siteMeta[host1].tags || []).join(',') === '月度报表,要客' &&
    (await popup.textContent('#toast')).includes('已保存'),
    JSON.stringify({ siteMeta: p1.siteMeta, toast: await popup.textContent('#toast') }));

  /* 站点行内联改 host2 分类为 测试（标签保持不变） */
  await popup.selectOption('#siteMgrList .site-mgr-item[data-host="' + host2 + '"] .sm-cat-sel', '测试');
  await popup.waitForTimeout(250);
  const mgr1 = await popup.evaluate(() => ({
    rows: Array.from(document.querySelectorAll('#siteMgrList .site-mgr-item')).map((x) => ({ host: x.dataset.host, text: x.textContent, cat: (x.querySelector('.sm-cat-sel') || {}).value }))
  }));
  p1 = await getPrefs(popup);
  check('站点管理行内改分类：host2 归为「测试」，host1 显示分类与标签',
    p1.siteMeta[host2] && p1.siteMeta[host2].cat === '测试' &&
    mgr1.rows.some((r) => r.host === host1 && r.cat === '工作' && r.text.includes('月度报表') && r.text.includes('要客')) &&
    (await popup.textContent('#toast')).includes('归为「测试」'),
    JSON.stringify({ siteMeta: p1.siteMeta, mgr: mgr1.rows }));

  /* 关闭设置：分组头上出现分类 / 标签角标 */
  await popup.click('#settingsBtn');
  await popup.waitForFunction(() => document.getElementById('settingsMenu').hidden === true, null, POLL);
  const chips = await popup.evaluate(() => {
    const shop = Array.from(document.querySelectorAll('.group-item')).find((g) => g.textContent.includes('shops.json'));
    const users = Array.from(document.querySelectorAll('.group-item')).find((g) => g.textContent.includes('users.json'));
    return {
      shopChips: shop ? Array.from(shop.querySelectorAll('.site-chip')).map((x) => x.textContent) : [],
      usersChips: users ? Array.from(users.querySelectorAll('.site-chip')).map((x) => x.textContent) : []
    };
  });
  check('分组头显示站点分类 / 标签角标（shops 所在站点：工作 + #月度报表 + #要客；users 所在站点：测试）',
    chips.shopChips.includes('工作') && chips.shopChips.includes('#月度报表') && chips.shopChips.includes('#要客') &&
    chips.usersChips.includes('测试') && !chips.usersChips.includes('工作'),
    JSON.stringify(chips));

  /* 列表按分类 / 标签筛选 */
  const visibleGroups = async () => popup.evaluate(() => Array.from(document.querySelectorAll('.group-item')).map((g) => g.textContent));
  await popup.selectOption('#siteCatFilter', '工作');
  await popup.waitForTimeout(250);
  let groups = await visibleGroups();
  check('按分类筛选「工作」：只剩 host1 的 3 个接口，不再显示 host2 的 users.json',
    groups.length === 3 && groups.some((t) => t.includes('shops.json')) && groups.some((t) => t.includes('orders.json')) &&
    groups.every((t) => !t.includes('users.json')),
    'groups=' + groups.length);

  await popup.selectOption('#siteTagFilter', '月度报表');
  await popup.waitForTimeout(250);
  groups = await visibleGroups();
  check('再叠加标签「月度报表」：host1 仍显示 3 个接口（标签按站点生效）',
    groups.length === 3 && groups.every((t) => t.includes('shops.json') || t.includes('orders.json') || t.includes('search-multi')),
    'groups=' + groups.length);

  await popup.selectOption('#siteCatFilter', '测试');
  await popup.waitForTimeout(250);
  const noneHit = await popup.evaluate(() => ({
    groups: document.querySelectorAll('.group-item').length,
    empty: (document.querySelector('.list-empty') || {}).textContent || ''
  }));
  check('分类「测试」+ 标签「月度报表」无交集：列表为空并给出无匹配提示',
    noneHit.groups === 0 && noneHit.empty.includes('没有匹配'), JSON.stringify(noneHit));

  await popup.selectOption('#siteCatFilter', '');
  await popup.selectOption('#siteTagFilter', '');
  await popup.waitForTimeout(250);
  groups = await visibleGroups();
  check('清空分类 / 标签筛选后恢复 4 个接口', groups.length === 4, 'groups=' + groups.length);

  /* 接口「更多 → 站点分类与标签…」入口 */
  await selectByUrl(popup, 'shops.json');
  await popup.click('#moreMenu .menu-trigger');
  await popup.waitForFunction(() => document.querySelector('#moreMenu .menu-pop').hidden === false, null, POLL);
  await popup.click('#siteMetaBtn');
  await popup.waitForSelector('#siteMetaOverlay:not([hidden])', { timeout: 3000 });
  const modal1 = await popup.evaluate(() => ({
    host: document.getElementById('smHost').textContent,
    cat: document.getElementById('smCat').value,
    tags: document.getElementById('smTags').value,
    sug: Array.from(document.querySelectorAll('#smTagSug .sm-tag-btn')).map((x) => x.textContent)
  }));
  check('详情「更多 → 站点分类与标签…」打开当前站点弹窗并回填已保存内容，标签候选列出已有标签',
    modal1.host === host1 && modal1.cat === '工作' && modal1.tags === '月度报表, 要客' &&
    modal1.sug.includes('#月度报表') && modal1.sug.includes('#要客'),
    JSON.stringify(modal1));
  await popup.keyboard.press('Escape');
  await popup.waitForFunction(() => document.getElementById('siteMetaOverlay').hidden === true, null, POLL);
  check('Escape 关闭站点分类弹窗', true);

  /* ============ D. 配置导出 v2 分项 / 导入 ============ */
  await popup.click('#settingsBtn');
  await popup.waitForFunction(() => document.getElementById('settingsMenu').hidden === false, null, POLL);
  await popup.selectOption('#exportScope', 'fav');
  const [dlFav] = await Promise.all([
    popup.waitForEvent('download', { timeout: 10000 }),
    popup.click('#exportConfigBtn')
  ]);
  const favPath = join(artifacts, 'cfg-fav.json');
  await dlFav.saveAs(favPath);
  const favCfg = JSON.parse(readFileSync(favPath, 'utf8'));
  const fp = favCfg.prefs || {};
  const favToast = await popup.textContent('#toast');
  check('按范围导出「仅收藏与站点分类」：v2 / scope=fav，只含 favorites + siteMeta + siteCats',
    favCfg.format === 'apisheet-config' && favCfg.version === 2 && favCfg.scope === 'fav' &&
    fp.favorites && Object.keys(fp.favorites).length === 2 && fp.siteMeta && fp.siteMeta[host1] &&
    fp.siteMeta[host1].cat === '工作' && Array.isArray(fp.siteCats) && fp.siteCats.includes('要客') &&
    fp.profiles === undefined && fp.plans === undefined && fp.blocked === undefined && fp.dedupe === undefined &&
    favToast.includes('仅收藏与站点分类') && dlFav.suggestedFilename().includes('config-fav-'),
    JSON.stringify({ file: dlFav.suggestedFilename(), keys: Object.keys(fp), toast: favToast }));

  await popup.selectOption('#exportScope', 'all');
  const [dlAll] = await Promise.all([
    popup.waitForEvent('download', { timeout: 10000 }),
    popup.click('#exportConfigBtn')
  ]);
  const allPath = join(artifacts, 'cfg-all.json');
  await dlAll.saveAs(allPath);
  const allCfg = JSON.parse(readFileSync(allPath, 'utf8'));
  const ap = allCfg.prefs || {};
  check('导出「全部配置」：v2 / scope=all，含字段记忆、站点分类与开关',
    allCfg.version === 2 && allCfg.scope === 'all' && !!ap.profiles && !!ap.siteMeta && !!ap.favorites &&
    ap.siteCats && typeof ap.dedupe === 'boolean' && typeof ap.theme === 'string' && dlAll.suggestedFilename().includes('config-2'),
    JSON.stringify({ file: dlAll.suggestedFilename(), keys: Object.keys(ap) }));

  /* 导入 v2 配置：合并站点分类标签 / 收藏 / 新分类 */
  const impV2 = join(artifacts, 'import-v2.json');
  writeFileSync(impV2, JSON.stringify({
    format: 'apisheet-config', version: 2, scope: 'fav', app: 'ApiSheet', exportedAt: '2027-01-02T04:00:00.000Z',
    prefs: {
      favorites: { 'GET http://import.example:8080/api/x': 1700000000000 },
      siteMeta: { 'import.example:8080': { cat: '财务', tags: ['导入标签', '要客'] } },
      siteCats: ['财务', '特殊分类']
    }
  }, null, 2), 'utf8');
  let impMsg = '';
  popup.once('dialog', (d) => { impMsg = d.message(); d.accept(); });
  await popup.setInputFiles('#configFileInput', impV2);
  await popup.waitForFunction(() => document.getElementById('toast').textContent.includes('配置已导入'), null, POLL);
  await popup.waitForTimeout(300);
  const p2 = await getPrefs(popup);
  check('导入 v2 配置：合并新站点分类标签与收藏，分类列表并入新分类，确认框包含站点分类数量',
    impMsg.includes('站点分类') && impMsg.includes('收藏 1 个') && p2.siteMeta['import.example:8080'] &&
    p2.siteMeta['import.example:8080'].cat === '财务' && (p2.siteMeta['import.example:8080'].tags || []).includes('导入标签') &&
    (p2.siteCats || []).includes('特殊分类') && (p2.siteMeta[host1] && p2.siteMeta[host1].cat === '工作') &&
    Object.keys(p2.favorites || {}).some((k) => k.includes('import.example:8080')),
    JSON.stringify({ msg: impMsg.replace(/\n/g, ' '), siteMeta: p2.siteMeta, siteCats: p2.siteCats }));

  /* ============ E. 按结果搜索对应接口 ============ */
  await popup.waitForTimeout(300);
  await selectByUrl(popup, 'shops.json');
  await popup.fill('#searchInput', 'SVC-1001');
  await popup.waitForFunction(() => document.getElementById('listFoot').textContent.includes('结果命中 1 个接口'), null, POLL);
  const search1 = await popup.evaluate(() => ({
    groups: Array.from(document.querySelectorAll('.group-item')).map((g) => g.textContent),
    listText: document.getElementById('entryList').textContent,
    foot: document.getElementById('listFoot').textContent
  }));
  check('按结果搜索「SVC-1001」（只在响应内容里）：命中 1 个接口 search-multi，列表标注「数据命中 2 行」',
    search1.groups.length === 1 && search1.groups[0].includes('search-multi') &&
    search1.listText.includes('数据命中 2 行') && search1.foot.includes('结果命中 1 个接口'),
    JSON.stringify({ groups: search1.groups.length, foot: search1.foot }));

  /* 点开命中接口：自动把关键词填入行筛选，预览只剩命中行并高亮 */
  await popup.click('#entryList .entry-item');
  await popup.waitForFunction(() => {
    const u = document.getElementById('dUrl');
    return u && u.textContent.includes('search-multi') && document.getElementById('previewMeta').textContent.includes('筛选后 2 / 2 行');
  }, null, POLL);
  await popup.waitForTimeout(200);
  const opened = await tableInfo(popup);
  check('点开结果命中的接口：自动填入行筛选「SVC-1001」，预览筛选后 2 / 2 行且 2 行全部命中高亮',
    opened.rowFilter === 'SVC-1001' && opened.rows.length === 2 && opened.matched === 2 &&
    opened.rows.every((r) => r.join(' ').includes('SVC-1001')),
    JSON.stringify({ filter: opened.rowFilter, meta: opened.meta, matched: opened.matched }));

  /* 多接口命中：搜索「周岸」同时命中 orders（customer.name）与 users（nickname） */
  await popup.fill('#searchInput', '周岸');
  await popup.waitForFunction(() => document.getElementById('listFoot').textContent.includes('结果命中 2 个接口'), null, POLL);
  const search2 = await popup.evaluate(() => ({
    groups: Array.from(document.querySelectorAll('.group-item')).map((g) => g.textContent),
    listText: document.getElementById('entryList').textContent
  }));
  check('按结果搜索「周岸」：同时命中 orders.json 与 users.json 两个接口，各自标注命中行数',
    search2.groups.length === 2 && search2.groups.some((g) => g.includes('orders.json')) && search2.groups.some((g) => g.includes('users.json')) &&
    /数据命中 \d+ 行/.test(search2.listText),
    JSON.stringify({ groups: search2.groups.map((g) => g.slice(0, 30)) }));

  /* 点开 orders：自动筛选出含「周岸」的行 */
  const orderItem = popup.locator('.entry-item').filter({ hasText: 'orders.json' }).first();
  await orderItem.click();
  await popup.waitForFunction(() => {
    const u = document.getElementById('dUrl');
    return u && u.textContent.includes('orders.json') && document.getElementById('rowFilterInput').value === '周岸';
  }, null, POLL);
  await popup.waitForTimeout(200);
  const ordersHit = await tableInfo(popup);
  check('点开结果命中的 orders：行筛选自动填「周岸」，预览行全部含「周岸」并高亮',
    ordersHit.rowFilter === '周岸' && ordersHit.rows.length > 0 && ordersHit.matched === ordersHit.rows.length &&
    ordersHit.rows.every((r) => r.join(' ').includes('周岸')) && /筛选后 \d+ \/ 40 行/.test(ordersHit.meta),
    JSON.stringify({ meta: ordersHit.meta, rows: ordersHit.rows.length }));

  /* 无命中提示 */
  await popup.fill('#searchInput', 'ZZZ不存在的关键词');
  await popup.waitForFunction(() => {
    const e = document.querySelector('.list-empty');
    return e && e.textContent.includes('没有匹配的请求或结果内容');
  }, null, POLL);
  check('搜索既不在 URL 也不在结果内容里的关键词：提示「没有匹配的请求或结果内容」', true);

  /* 清空搜索恢复全部接口 */
  await popup.fill('#searchInput', '');
  await popup.waitForFunction(() => document.querySelectorAll('.group-item').length === 4, null, POLL);
  await popup.fill('#rowFilterInput', '');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 40 行'), null, POLL);
  check('清空搜索后恢复全部 4 个接口；手动清空行筛选恢复 40 行', (await tableInfo(popup)).rows.length === 40);

  /* ============ F. 上下 / 左右自由调整空间 ============ */
  const splitterInfo = async () => popup.evaluate(() => {
    const pane = document.querySelector('.list-pane');
    const detail = document.querySelector('.detail-pane');
    const sp = document.getElementById('paneSplitter');
    const layout = document.querySelector('.layout');
    const pr = pane.getBoundingClientRect();
    const dr = detail.getBoundingClientRect();
    const sr = sp.getBoundingClientRect();
    return {
      paneW: pr.width, paneH: pr.height, detailW: dr.width, detailH: dr.height,
      sx: sr.left + sr.width / 2, sy: sr.top + sr.height / 2,
      dir: getComputedStyle(layout).flexDirection,
      orient: sp.getAttribute('aria-orientation'),
      inlineFlex: pane.style.flex, inlineWidth: pane.style.width, inlineHeight: pane.style.height
    };
  });
  const s0 = await splitterInfo();
  await popup.mouse.move(s0.sx, s0.sy);
  await popup.mouse.down();
  await popup.mouse.move(s0.sx + 120, s0.sy, { steps: 6 });
  await popup.mouse.up();
  await popup.waitForTimeout(200);
  const s1 = await splitterInfo();
  let p3 = await getPrefs(popup);
  check('宽屏左右拖动分隔条：列表宽度 +约 120px（312 → 约 432），详情区同步变窄，大小写入偏好',
    Math.abs((s1.paneW - s0.paneW) - 120) <= 6 && s1.detailW < s0.detailW - 100 &&
    p3.layout && Math.abs(p3.layout.listW - s1.paneW) <= 3 && s1.orient === 'vertical',
    JSON.stringify({ before: s0.paneW, after: s1.paneW, detail: [s0.detailW, s1.detailW], saved: p3.layout }));

  /* 刷新后保持宽度 */
  await popup.reload();
  await popup.waitForSelector('.group-item', { timeout: 8000 });
  await popup.waitForTimeout(300);
  const s2 = await splitterInfo();
  check('刷新面板后列表宽度保持上次拖动的大小', Math.abs(s2.paneW - s1.paneW) <= 3, JSON.stringify({ reload: s2.paneW, want: s1.paneW }));

  /* 双击分隔条恢复默认宽度 */
  await popup.mouse.dblclick(s2.sx, s2.sy);
  await popup.waitForTimeout(250);
  const s3 = await splitterInfo();
  p3 = await getPrefs(popup);
  check('双击分隔条恢复默认大小：列表回到 312px，偏好里的拖动尺寸清空',
    Math.abs(s3.paneW - 312) <= 2 && s3.inlineFlex === '' && (!p3.layout || !p3.layout.listW),
    JSON.stringify({ width: s3.paneW, layout: p3.layout }));

  /* 窄屏（侧边栏）上下布局：拖动分隔条调整上下高度并持久化 */
  await popup.setViewportSize({ width: 480, height: 820 });
  await popup.waitForTimeout(350);
  const c0 = await splitterInfo();
  await popup.mouse.move(c0.sx, c0.sy);
  await popup.mouse.down();
  await popup.mouse.move(c0.sx, c0.sy + 90, { steps: 6 });
  await popup.mouse.up();
  await popup.waitForTimeout(250);
  const c1 = await splitterInfo();
  p3 = await getPrefs(popup);
  check('窄屏切换为上下布局：拖动分隔条向下 90px，列表高度 +约 90px，写入偏好，分隔条方向变为水平',
    c0.dir === 'column' && c1.dir === 'column' && c0.orient === 'horizontal' &&
    Math.abs((c1.paneH - c0.paneH) - 90) <= 6 && p3.layout && Math.abs(p3.layout.listH - c1.paneH) <= 3,
    JSON.stringify({ dir: c0.dir, before: c0.paneH, after: c1.paneH, saved: p3.layout }));

  await popup.reload();
  await popup.waitForSelector('.group-item', { timeout: 8000 });
  await popup.waitForTimeout(350);
  const c2 = await splitterInfo();
  check('窄屏刷新后保持上次拖动的上下高度', Math.abs(c2.paneH - c1.paneH) <= 3, JSON.stringify({ reload: c2.paneH, want: c1.paneH }));

  await popup.mouse.dblclick(c2.sx, c2.sy);
  await popup.waitForTimeout(300);
  const c3 = await splitterInfo();
  p3 = await getPrefs(popup);
  check('窄屏双击分隔条恢复默认上下比例（38%）并清空偏好',
    c3.inlineFlex === '' && (!p3.layout || !p3.layout.listH) && Math.abs(c3.paneH - c0.paneH) <= 3,
    JSON.stringify({ height: c3.paneH, initial: c0.paneH, layout: p3.layout }));

  /* 恢复宽屏：回到左右布局 */
  await popup.setViewportSize({ width: 920, height: 820 });
  await popup.waitForTimeout(300);
  const s4 = await splitterInfo();
  check('把窗口拉宽后自动回到左右布局，分隔条方向为垂直', s4.dir === 'row' && s4.orient === 'vertical', JSON.stringify({ dir: s4.dir, orient: s4.orient }));

} catch (e) {
  check('测试执行未抛异常', false, (e && e.stack ? e.stack : String(e)).slice(0, 500));
} finally {
  await context.close();
  await server.close();
  await server2.close();
}

const passed = results.filter((r) => r.ok).length;
console.log('\n==== 结果：' + passed + ' / ' + results.length + ' 通过 ====');
if (passed !== results.length) {
  for (const r of results) if (!r.ok) console.log('FAILED: ' + r.name + ' — ' + r.detail);
  process.exit(1);
}
