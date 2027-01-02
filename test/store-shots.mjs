/*
 * ApiSheet · 生成 Edge 加载项商店素材（截图 1280×800 / 徽标 300×300 / 促销磁贴）
 * 用法：CHROME_PATH=/path/to/chromium node store-shots.mjs
 * 输出：<仓库上级>/store-edge/ 下 screenshots/、logo-300.png、tile-small-440x280.png、tile-large-1400x560.png
 */
import { chromium } from 'playwright-core';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './server.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const extDir = resolve(here, '..');
const outDir = resolve(here, '..', '..', 'store-edge');
const shotsDir = join(outDir, 'screenshots');
mkdirSync(shotsDir, { recursive: true });
const profileDir = mkdtempSync(join(tmpdir(), 'jc-store-shots-'));

const POLL = { polling: 200, timeout: 15000 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function selectByUrl(page, part) {
  const group = page.locator('.group-item').filter({ hasText: part }).first();
  await group.locator('.group-latest').click();
  await page.waitForFunction((p) => document.getElementById('dUrl') && document.getElementById('dUrl').textContent.includes(p), part, POLL);
  await page.waitForTimeout(280);
}

async function clickAction(page, id) {
  const el = page.locator('#' + id);
  if (!(await el.isVisible())) {
    const menu = await page.evaluate((bid) => {
      const b = document.getElementById(bid);
      const m = b && b.closest('.menu');
      return m ? m.id : '';
    }, id);
    if (menu) {
      await page.locator('[data-menu="' + menu + '"]').click();
      await page.waitForTimeout(150);
    }
  }
  await el.click();
  await page.waitForTimeout(150);
}

async function setRow(page, idx, col, op, val) {
  if (col) {
    await page.evaluate(({ idx, col }) => {
      const row = document.querySelectorAll('#condList .cond-row')[idx];
      const sel = row && row.querySelector('.cond-col');
      if (!sel) return;
      sel.value = col;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }, { idx, col });
    await page.waitForTimeout(100);
  }
  if (op) {
    await page.evaluate(({ idx, op }) => {
      const row = document.querySelectorAll('#condList .cond-row')[idx];
      const sel = row && row.querySelector('.cond-op');
      if (!sel) return;
      sel.value = op;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }, { idx, op });
    await page.waitForTimeout(100);
  }
  if (val != null) {
    await page.evaluate(({ idx, val }) => {
      const row = document.querySelectorAll('#condList .cond-row')[idx];
      const inp = row && row.querySelector('.cond-val');
      if (!inp) return;
      inp.value = val;
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    }, { idx, val });
    await page.waitForTimeout(180);
  }
}

const server = await startServer(0);
const server2 = await startServer(0);
const origin1 = new URL(server.url).origin;
const origin2 = new URL(server2.url).origin;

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

  /* 1. 测试页：手工发出几条请求，得到稳定的捕获内容 */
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
  await popup.goto('chrome-extension://' + extId + '/src/popup.html?tabId=' + tabId);
  await popup.waitForSelector('.group-item', { timeout: 8000 });
  await popup.evaluate(async () => {
    const k = 'jc:prefs:v1';
    const r = await chrome.storage.local.get(k);
    const cur = (r && r[k]) || {};
    cur.onboarded = true;
    await chrome.storage.local.set({ [k]: cur });
  });

  /* 2. 打开大屏面板（独立标签页），固定 1280×800 截图 */
  const [full] = await Promise.all([
    context.waitForEvent('page'),
    popup.click('#fullBtn')
  ]);
  await full.waitForLoadState('domcontentloaded');
  await full.waitForSelector('.group-item', { timeout: 8000 });
  await full.setViewportSize({ width: 1280, height: 800 });
  await full.waitForFunction(() => {
    const t = document.getElementById('entryList').textContent;
    return t.includes('orders.json') && t.includes('search-multi') && t.includes('users.json') && t.includes('shops.json');
  }, null, POLL);
  await full.waitForTimeout(300);

  const park = async (pg) => { await pg.mouse.move(3, 3); await pg.waitForTimeout(120); };
  const waitToastGone = async (pg) => { await pg.waitForFunction(() => { const t = document.getElementById('toast'); return !t || !t.classList.contains('show'); }, null, { timeout: 6000 }); };

  /* 01 主界面：选 orders，隐藏 note 列，展示预览表 + 导出条 */
  await selectByUrl(full, 'orders.json');
  await full.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 40 行'), null, POLL);
  const noteChip = full.locator('.chip').filter({ hasText: /^note$/ });
  if (await noteChip.count()) {
    const pressed = await noteChip.first().getAttribute('aria-pressed');
    if (pressed !== 'false') await noteChip.first().click();
    await full.waitForTimeout(200);
  }
  await park(full);
  await full.screenshot({ path: join(shotsDir, '01-overview.png') });

  /* 02 列条件筛选 + 主键去重 */
  await full.click('#advFilterBtn');
  await full.waitForSelector('#advFilterPanel:not([hidden])', { timeout: 3000 });
  await full.click('#condAddBtn');
  await full.waitForTimeout(150);
  await setRow(full, 0, 'amount', 'gt', '300');
  await full.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('筛选后 35 / 40 行'), null, POLL);
  await full.evaluate(() => {
    const sel = document.getElementById('dedupeKeySel');
    sel.value = 'address.city';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await full.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('去重后 8 行'), null, POLL);
  await waitToastGone(full);
  await park(full);
  await full.screenshot({ path: join(shotsDir, '02-filter-dedupe.png') });

  /* 复位条件与去重、收起面板 */
  await full.click('#condClearBtn');
  await full.waitForTimeout(200);
  await full.click('#dedupeClearBtn');
  await full.waitForTimeout(200);
  await full.click('#advFilterBtn');
  await full.waitForTimeout(200);

  /* 03 按结果内容搜索接口：搜「周岸」→ 命中接口 + 自动行筛选 */
  await full.fill('#searchInput', '周岸');
  await full.waitForFunction(() => {
    const t = document.getElementById('entryList').textContent;
    return t.includes('数据命中') || t.includes('结果命中');
  }, null, POLL);
  await full.waitForTimeout(300);
  await selectByUrl(full, 'orders.json');
  await full.waitForFunction(() => document.getElementById('rowFilterInput').value === '周岸' &&
    document.getElementById('previewMeta').textContent.includes('筛选后 4 / 40 行'), null, POLL);
  await waitToastGone(full);
  await park(full);
  await full.screenshot({ path: join(shotsDir, '03-content-search.png') });

  /* 04 改参数重发 · 从表格导入（search-multi） */
  await full.fill('#searchInput', '');
  await full.waitForFunction(() => document.getElementById('entryList').textContent.includes('shops.json') &&
    document.getElementById('entryList').textContent.includes('search-multi'), null, POLL);
  await full.waitForTimeout(300);
  await selectByUrl(full, 'search-multi');
  await full.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 2 行'), null, POLL);
  if (await full.locator('#replayPanel').isHidden()) await full.click('#replayBtn');
  await full.waitForSelector('#replayPanel:not([hidden])', { timeout: 5000 });
  await full.waitForTimeout(200);
  await full.click('#replayImportBtn');
  await full.waitForSelector('#importOverlay:not([hidden])', { timeout: 4000 });
  const tsv = ['svc\tregion\tlimitCount', 'SVC-2002\t华东\t2', 'SVC-3003\t华南\t3', 'SVC-2001\t华北\t1', 'SVC-2002\t华东\t2'].join('\n');
  await full.fill('#importPaste', tsv);
  await full.waitForTimeout(350);
  await park(full);
  await full.screenshot({ path: join(shotsDir, '04-table-import.png') });
  await full.click('#importCancelBtn').catch(() => {});
  await full.waitForTimeout(200);

  /* 05 / 06 站点分类与标签：写入收藏与归类，刷新大屏面板后截图 */
  const prefs = {
    favorites: {
      ['GET ' + origin1 + '/api/orders.json']: Date.now(),
      ['GET ' + origin1 + '/api/shops.json']: Date.now(),
      ['GET ' + origin2 + '/api/users.json']: Date.now()
    },
    siteMeta: {
      [new URL(origin1).host]: { cat: '工作', tags: ['月度报表', '要客'] },
      [new URL(origin2).host]: { cat: '测试', tags: ['参考'] }
    },
    siteCats: ['工作', '测试', '财务', '其他', '要客']
  };
  await full.evaluate(async (p) => {
    const k = 'jc:prefs:v1';
    const r = await chrome.storage.local.get(k);
    const cur = (r && r[k]) || {};
    cur.favorites = p.favorites;
    cur.siteMeta = p.siteMeta;
    cur.siteCats = p.siteCats;
    cur.onboarded = true;
    await chrome.storage.local.set({ [k]: cur });
  }, prefs);
  await full.goto('chrome-extension://' + extId + '/src/popup.html?standalone=1&tabId=' + tabId);
  await full.waitForSelector('.group-item', { timeout: 8000 });
  await full.waitForFunction(() => document.getElementById('entryList').textContent.includes('shops.json'), null, POLL);
  await full.waitForTimeout(300);
  await selectByUrl(full, 'shops.json');
  await full.waitForTimeout(350);
  await park(full);
  await full.screenshot({ path: join(shotsDir, '05-site-tags.png') });

  /* 06 站点分类与标签弹窗 */
  await clickAction(full, 'siteMetaBtn');
  await full.waitForSelector('#siteMetaOverlay:not([hidden])', { timeout: 3000 });
  await full.waitForTimeout(350);
  await park(full);
  await full.screenshot({ path: join(shotsDir, '06-site-modal.png') });

  /* 07 清空状态，仅保留干净的品牌页用于磁贴合成 */
  await full.close();
  await popup.close();
} finally {
  await context.close();
  await server.close();
  await server2.close();
}

/* ============ 徽标 300×300 与促销磁贴（用无头浏览器渲染 HTML） ============ */
const shot1 = readFileSync(join(shotsDir, '01-overview.png')).toString('base64');

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
  args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage']
});
try {
  const ctx = await browser.newContext({ viewport: { width: 300, height: 300 }, deviceScaleFactor: 1 });
  const p = await ctx.newPage();

  /* 徽标：移动蓝圆角方块 + 白色下载到托盘图标（无任何水印） */
  const tmpDir = mkdtempSync(join(tmpdir(), 'jc-tile-'));
  async function render(html, w, h, outPath) {
    const f = join(tmpDir, outPath.replace(/[^a-z0-9.]+/gi, '_') + '.html');
    writeFileSync(f, '<!DOCTYPE html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0}</style></head><body>' + html + '</body></html>');
    await p.setViewportSize({ width: w, height: h });
    await p.goto('file://' + f, { waitUntil: 'load' });
    await p.evaluate(async () => { await Promise.all(Array.from(document.images).map((im) => im.decode ? im.decode().catch(() => {}) : null)); });
    await p.waitForTimeout(150);
    await p.screenshot({ path: outPath, clip: { x: 0, y: 0, width: w, height: h } });
    console.log('rendered', outPath);
  }

  /* 徽标：移动蓝圆角方块 + 白色下载到托盘图标（无任何水印） */
  const logoHtml = `
  <div style="width:300px;height:300px;background:linear-gradient(140deg,#2b8bff 0%,#1677ff 45%,#0a4fc4 100%);border-radius:64px;display:flex;align-items:center;justify-content:center;position:relative;overflow:hidden">
    <div style="position:absolute;inset:0;background:radial-gradient(circle at 28% 18%,rgba(255,255,255,.28),rgba(255,255,255,0) 55%)"></div>
    <svg width="176" height="176" viewBox="0 0 64 64" fill="none" style="position:relative">
      <path d="M32 11v25" stroke="#fff" stroke-width="7.5" stroke-linecap="round"/>
      <path d="M20.5 26.5L32 38l11.5-11.5" stroke="#fff" stroke-width="7.5" stroke-linecap="round" stroke-linejoin="round"/>
      <rect x="14" y="45.5" width="36" height="7" rx="3.5" fill="#fff"/>
    </svg>
  </div>`;
  await render(logoHtml, 300, 300, join(outDir, 'logo-300.png'));

  /* 小磁贴 440×280 */
  const smallHtml = `
    <div style="width:440px;height:280px;background:linear-gradient(135deg,#1677ff 0%,#0a4fc4 100%);position:relative;overflow:hidden;font-family:-apple-system,'PingFang SC',sans-serif;color:#fff">
      <div style="position:absolute;inset:0;background:radial-gradient(circle at 82% 12%,rgba(255,255,255,.22),rgba(255,255,255,0) 50%)"></div>
      <div style="position:relative;padding:30px 0 0 30px">
        <div style="display:flex;align-items:center;gap:12px">
          <div style="width:44px;height:44px;border-radius:12px;background:rgba(255,255,255,.18);border:1px solid rgba(255,255,255,.35);display:flex;align-items:center;justify-content:center">
            <svg width="26" height="26" viewBox="0 0 64 64" fill="none"><path d="M32 11v25" stroke="#fff" stroke-width="8" stroke-linecap="round"/><path d="M20.5 26.5L32 38l11.5-11.5" stroke="#fff" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/><rect x="14" y="45.5" width="36" height="7" rx="3.5" fill="#fff"/></svg>
          </div>
          <div style="font-size:30px;font-weight:700;letter-spacing:.5px">ApiSheet</div>
        </div>
        <div style="margin-top:22px;font-size:25px;font-weight:700;line-height:1.3">接口数据，一键成表</div>
        <div style="margin-top:10px;font-size:13.5px;opacity:.92;line-height:1.6">自动捕获网页接口 JSON / 表格<br/>勾选字段 → 导出美化 Excel</div>
      </div>
    </div>`;
  await render(smallHtml, 440, 280, join(outDir, 'tile-small-440x280.png'));

  /* 大磁贴 1400×560 */
  const bigHtml = `
    <div style="width:1400px;height:560px;background:linear-gradient(120deg,#0a4fc4 0%,#1677ff 52%,#3a94ff 100%);position:relative;overflow:hidden;font-family:-apple-system,'PingFang SC',sans-serif;color:#fff">
      <div style="position:absolute;inset:0;background:radial-gradient(circle at 88% 8%,rgba(255,255,255,.25),rgba(255,255,255,0) 46%),radial-gradient(circle at 10% 100%,rgba(0,0,0,.16),rgba(0,0,0,0) 55%)"></div>
      <div style="position:absolute;left:72px;top:84px;width:520px">
        <div style="display:flex;align-items:center;gap:16px">
          <div style="width:64px;height:64px;border-radius:18px;background:rgba(255,255,255,.18);border:1px solid rgba(255,255,255,.4);display:flex;align-items:center;justify-content:center">
            <svg width="38" height="38" viewBox="0 0 64 64" fill="none"><path d="M32 11v25" stroke="#fff" stroke-width="8" stroke-linecap="round"/><path d="M20.5 26.5L32 38l11.5-11.5" stroke="#fff" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/><rect x="14" y="45.5" width="36" height="7" rx="3.5" fill="#fff"/></svg>
          </div>
          <div style="font-size:46px;font-weight:700;letter-spacing:.5px">ApiSheet</div>
        </div>
        <div style="margin-top:40px;font-size:52px;font-weight:700;line-height:1.22">接口数据，一键成表</div>
        <div style="margin-top:18px;font-size:19px;line-height:1.6;opacity:.94">自动捕获网页接口 JSON / HTML 表格，勾选字段导出美化 Excel / CSV；支持改参数重发、从表格批量查询、JSON 下钻与全部展开。</div>
        <div style="margin-top:30px;display:flex;gap:10px;font-size:14px">
          <span style="background:rgba(255,255,255,.18);border:1px solid rgba(255,255,255,.34);padding:6px 14px;border-radius:999px">纯本地运行</span>
          <span style="background:rgba(255,255,255,.18);border:1px solid rgba(255,255,255,.34);padding:6px 14px;border-radius:999px">零配置</span>
          <span style="background:rgba(255,255,255,.18);border:1px solid rgba(255,255,255,.34);padding:6px 14px;border-radius:999px">开源 MIT</span>
        </div>
      </div>
      <div style="position:absolute;right:56px;top:56px;width:720px;border-radius:18px;overflow:hidden;box-shadow:0 24px 60px rgba(3,26,70,.45);border:1px solid rgba(255,255,255,.4)">
        <img src="data:image/png;base64,${shot1}" style="display:block;width:720px;height:auto"/>
      </div>
    </div>`;
  await render(bigHtml, 1400, 560, join(outDir, 'tile-large-1400x560.png'));
} finally {
  await browser.close();
}

console.log('store assets written to', outDir);
