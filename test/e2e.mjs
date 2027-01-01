/*
 * ApiSheet · 端到端测试
 * 用系统 Chrome + playwright-core 加载扩展，打开本地测试页，驱动 popup 完成：
 * 捕获 → 选表 → 隐藏列 → 导出 xlsx → 批量多 Sheet → 复制 → 搜索 → 暂停/继续 → 清空。
 * 依赖：npm install（playwright-core）、python3 + openpyxl、系统 Chrome。
 * 用法：node e2e.mjs
 */
import { chromium } from 'playwright-core';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { startServer } from './server.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const extDir = resolve(here, '..');
const root = resolve(here, '..');
const workDir = join(root, '.temp', 'jc-test');
const artifacts = join(workDir, 'artifacts');
mkdirSync(artifacts, { recursive: true });
const profileDir = mkdtempSync(join(tmpdir(), 'jc-profile-'));

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail });
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (detail ? '  — ' + detail : ''));
}

function validateXlsx(path) {
  const out = execFileSync('python3', [join(here, 'validate_xlsx.py'), path], { encoding: 'utf8' });
  return JSON.parse(out);
}

async function selectByUrl(page, part) {
  const groupCount = await page.locator('.group-item').filter({ hasText: part }).count();
  const group = page.locator('.group-item').filter({ hasText: part }).first();
  if (groupCount) {
    await group.locator('.group-latest').click();
  } else {
    await page.locator('.entry-item').filter({ hasText: part }).first().click();
  }
  await page.waitForFunction((p) => document.getElementById('dUrl') && document.getElementById('dUrl').textContent.includes(p), part, { timeout: 8000 });
}

async function expandGroup(page, part) {
  const groupCount = await page.locator('.group-item').filter({ hasText: part }).count();
  const group = page.locator('.group-item').filter({ hasText: part }).first();
  if (groupCount) {
    const expanded = await group.evaluate((el) => el.classList.contains('expanded'));
    if (!expanded) await group.click();
  }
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
      await page.waitForTimeout(120);
    }
  }
  await el.click();
  await page.waitForTimeout(80);
}

const server = await startServer(0);
console.log('测试页：' + server.url + '/test.html');

const context = await chromium.launchPersistentContext(profileDir, {
  headless: true,
  executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
  viewport: { width: 800, height: 600 },
  acceptDownloads: true,
  // Playwright 默认会加 --disable-extensions，必须剔除后才能加载扩展
  ignoreDefaultArgs: ['--disable-extensions'],
  args: [
    '--disable-extensions-except=' + extDir,
    '--load-extension=' + extDir,
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage'
  ]
});

let failed = false;
try {
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker', { timeout: 15000 });
  const extId = new URL(sw.url()).host;
  console.log('扩展 ID：' + extId);

  // 1. 打开测试页，等待全部请求（含延迟 700ms 的 ping）
  const page = context.pages()[0] || (await context.newPage());
  await page.goto(server.url + '/test.html', { waitUntil: 'load' });
  await page.waitForTimeout(1900);
  const loaded = await page.evaluate(() => document.getElementById('log').textContent);
  check('测试页 JSON 与 HTML 表格请求完成', loaded.includes('ping true') && loaded.includes('shops xhr') && loaded.includes('table html 3'), loaded.replace(/\s+/g, ' ').slice(0, 140));

  // 2. 直接打开 popup.html（不带 tabId），应自动识别当前 http 页面
  const popup = await context.newPage();
  await popup.goto('chrome-extension://' + extId + '/src/popup.html');
  await popup.waitForSelector('.entry-item', { timeout: 8000 });
  const autoTab = await popup.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    const t = tabs.find((x) => (x.url || '').includes('/test.html'));
    return t ? t.id : null;
  });
  check('popup 不带参数时自动连上测试页', autoTab != null && (await popup.textContent('#statCount')) !== '0', 'tabId=' + autoTab);

  // 3. 用显式 tabId 重新加载，断言捕获数量
  await popup.goto('chrome-extension://' + extId + '/src/popup.html?tabId=' + autoTab);
  await popup.waitForSelector('.entry-item', { timeout: 8000 });
  await popup.waitForTimeout(400);
  let groupCount = await popup.locator('.group-item').count();
  check('捕获到 8 条响应（7 JSON + 1 HTML 表格）并归类', groupCount === 8 && (await popup.textContent('#statCount')) === '8', 'groupCount=' + groupCount + '，statCount=' + (await popup.textContent('#statCount')));
  check('默认折叠分组，仅展开自动选中的接口', (await popup.locator('.entry-item').count()) === 1, 'entry-items=' + (await popup.locator('.entry-item').count()));

  const badge = await popup.evaluate((tabId) => chrome.action.getBadgeText({ tabId }), autoTab);
  check('扩展图标角标显示 8', badge === '8', 'badge=' + JSON.stringify(badge));

  const listText = await popup.locator('#entryList').innerText();
  check('列表包含 orders / users / shops / error', ['orders.json', 'users.json', 'shops.json', 'error.json'].every((s) => listText.includes(s)), listText.replace(/\n+/g, ' | ').slice(0, 160));

  // 4. 选中 orders（顶层数组）
  await selectByUrl(popup, 'orders.json');
  await popup.waitForSelector('#detail:not([hidden])');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('40'));
  check('orders 预览：40 行', (await popup.textContent('#previewMeta')).includes('共 40 行'), await popup.textContent('#previewMeta'));
  check('orders 默认数据表为 $ 根节点', (await popup.inputValue('#tableSelect')) === '$');
  let chipCount = await popup.locator('.chip').count();
  check('orders 自动展开 13 列（含嵌套字段）', chipCount === 13, 'chips=' + chipCount + '，' + (await popup.locator('.chip .txt').allInnerTexts()).join(', '));
  const firstRowText = await popup.locator('#previewTable tbody tr').first().innerText();
  check('预览首行包含嵌套值（customer.name=周岸、amount=125.75）', firstRowText.includes('周岸') && firstRowText.includes('125.75'), firstRowText.replace(/\s+/g, ' '));

  // 5. 隐藏 note 列
  await popup.locator('.chip').filter({ hasText: /^note$/ }).click();
  await popup.waitForTimeout(150);
  check('隐藏 note 列后计数变为 12/13', (await popup.textContent('#colCount')).includes('12 / 13'), await popup.textContent('#colCount'));
  const headersAfterHide = await popup.locator('#previewTable thead th').allInnerTexts();
  check('预览表头不再包含 note', !headersAfterHide.includes('note') && headersAfterHide.includes('customer.name'), headersAfterHide.join(','));
  await popup.screenshot({ path: join(root, 'docs', 'screenshot-popup.png') });
  await popup.emulateMedia({ colorScheme: 'dark' });
  await popup.waitForTimeout(150);
  await popup.screenshot({ path: join(artifacts, 'popup-dark.png') });
  await popup.emulateMedia({ colorScheme: 'light' });

  // 6. 导出 Excel
  const [dl1] = await Promise.all([popup.waitForEvent('download'), popup.click('#exportXlsxBtn')]);
  const xlsxOrders = join(artifacts, 'orders-export.xlsx');
  await dl1.saveAs(xlsxOrders);
  check('导出文件名包含 orders 且为 .xlsx', /orders.*\.xlsx$/.test(dl1.suggestedFilename()), dl1.suggestedFilename());

  const v1 = validateXlsx(xlsxOrders);
  const s1 = v1.sheets[0];
  check('xlsx 单 Sheet · 40 行 × 12 列（note 已隐藏）', v1.sheets.length === 1 && s1.dataRows === 40 && s1.cols === 12 && !s1.header.includes('note') && s1.header.includes('customer.level'), JSON.stringify({ rows: s1.dataRows, cols: s1.cols, name: s1.name }));
  check('xlsx 冻结首行 + 自动筛选', s1.freeze === 'A2' && s1.filter === 'A1:L41', 'freeze=' + s1.freeze + ' filter=' + s1.filter);
  const idxId = s1.header.indexOf('id');
  const idxAmt = s1.header.indexOf('amount');
  const idxOrder = s1.header.indexOf('orderNo');
  check('长数字 ID 保持文本（不丢精度）', typeof s1.first[0][idxId] === 'string' && s1.first[0][idxId] === '900719925474099301', String(s1.first[0][idxId]));
  check('订单号前导零保持文本', s1.first[0][idxOrder] === '00100007', String(s1.first[0][idxOrder]));
  check('金额保持数值类型', typeof s1.first[0][idxAmt] === 'number' && s1.first[0][idxAmt] === 125.75, typeof s1.first[0][idxAmt] + ' ' + s1.first[0][idxAmt]);
  check('xlsx 在 Worker 中生成并使用 DEFLATE 压缩', Object.values(v1.compression || {}).includes(8), JSON.stringify(v1.compression));
  const st = v1.style || {};
  check('Excel 默认微软雅黑 9 号、表头加粗、数据垂直居中', st.headerFont === 'Microsoft YaHei' && st.headerSize === 9 && st.headerBold && st.dataFont === 'Microsoft YaHei' && st.dataSize === 9 && st.dataVAlign === 'center', JSON.stringify(st));

  // 6.1 行筛选：对可见列做 AND 包含匹配，导出也应用筛选
  await popup.fill('#rowFilterInput', '成都');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('筛选后 5 / 40 行'));
  check('行筛选实时更新（成都 = 5 / 40 行）', (await popup.textContent('#previewMeta')).includes('筛选后 5 / 40 行'), await popup.textContent('#previewMeta'));
  const [dlFiltered] = await Promise.all([popup.waitForEvent('download'), popup.click('#exportXlsxBtn')]);
  const xlsxFiltered = join(artifacts, 'orders-filtered.xlsx');
  await dlFiltered.saveAs(xlsxFiltered);
  const vf = validateXlsx(xlsxFiltered);
  check('行筛选后的 Excel 只导出 5 行，且仍保持 12 列', vf.sheets[0].dataRows === 5 && vf.sheets[0].cols === 12, vf.sheets[0].dataRows + 'x' + vf.sheets[0].cols);
  await popup.fill('#rowFilterInput', '');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 40 行'));

  // 6.2 字段记忆：重新打开面板后 note 仍保持隐藏
  await popup.waitForTimeout(400);
  await popup.reload();
  await popup.waitForSelector('.entry-item', { timeout: 8000 });
  await selectByUrl(popup, 'orders.json');
  const remembered = await popup.locator('.chip').filter({ hasText: /^note$/ }).getAttribute('aria-pressed');
  check('相同接口路径自动记住字段选择（note 隐藏）', remembered === 'false', 'note aria-pressed=' + remembered + '，' + (await popup.textContent('#colCount')));

  // 6.3 独立大屏面板：复用同一目标 tab 与数据
  const fullPageEvent = context.waitForEvent('page');
  await popup.click('#fullBtn');
  const fullPage = await fullPageEvent;
  await fullPage.waitForLoadState('domcontentloaded');
  await fullPage.waitForSelector('.entry-item', { timeout: 8000 });
  const standalone = await fullPage.evaluate(() => ({ cls: document.body.className, width: document.body.getBoundingClientRect().width, groups: document.querySelectorAll('.group-item').length, stat: document.getElementById('statCount').textContent }));
  check('独立面板打开且复用捕获数据', standalone.cls.includes('standalone') && standalone.groups === 8 && standalone.stat === '8' && standalone.width >= 760, JSON.stringify(standalone));
  await selectByUrl(fullPage, 'orders.json');
  await fullPage.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('40'));
  await fullPage.setViewportSize({ width: 1200, height: 800 });
  await fullPage.waitForTimeout(200);
  await fullPage.screenshot({ path: join(root, 'docs', 'screenshot-standalone.png') });
  await fullPage.close();

  // 7. users：嵌套 data.list
  await selectByUrl(popup, 'users.json');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('24'));
  check('users 自动选中的表为 data.list（24 行 × 8 列）', (await popup.inputValue('#tableSelect')) === 'data.list' && (await popup.locator('.chip').count()) === 8, (await popup.inputValue('#tableSelect')) + ' / ' + (await popup.locator('.chip').count()) + ' 列');

  // 8. shops：result.items（XHR 捕获，顶层对象包装）
  await selectByUrl(popup, 'shops.json');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('12'));
  const shopSub = await popup.textContent('#dSub');
  check('shops 为 XHR 捕获，自动表 result.items（12 行 × 7 列）', (await popup.inputValue('#tableSelect')) === 'result.items' && shopSub.includes('XHR'), shopSub + ' / ' + (await popup.locator('.chip').count()) + ' 列');
  await clickAction(popup, 'copyRawBtn');
  await popup.waitForFunction(() => document.getElementById('toast').textContent.includes('完整 JSON 响应'));
  check('可复制未应用表/列/行筛选的完整响应', (await popup.textContent('#toast')).includes('完整 JSON 响应'), await popup.textContent('#toast'));

  // 9. 复制表格（TSV）与复制 JSON
  await popup.click('#copyTsvBtn');
  await popup.waitForFunction(() => document.getElementById('toast').textContent.includes('已复制 12 行'));
  check('复制表格提示成功', (await popup.textContent('#toast')).includes('已复制 12 行'), await popup.textContent('#toast'));
  let clipText = '';
  try {
    clipText = await popup.evaluate(() => navigator.clipboard.readText());
  } catch (e) {}
  if (clipText) {
    const lines = clipText.split('\n');
    check('剪贴板 TSV 可直接粘贴 Excel（13 行 × 8 列）', lines.length === 13 && lines[0].split('\t').length === 8 && lines[1].includes('S2001'), lines[0].slice(0, 80));
  } else {
    console.log('SKIP  剪贴板读取受 headless 限制，已通过提示文案验证写入路径');
  }

  // 10. 批量导出：勾选 orders / users / shops → 3 个 Sheet
  for (const key of ['orders.json', 'users.json', 'shops.json']) {
    await popup.locator('.group-item').filter({ hasText: key }).first().locator('.group-pick').check();
  }
  await popup.waitForFunction(() => document.getElementById('batchInfo').textContent.includes('已勾选 3 个请求'));
  const [dl2] = await Promise.all([popup.waitForEvent('download'), popup.click('#batchExportBtn')]);
  const xlsxBatch = join(artifacts, 'selected-export.xlsx');
  await dl2.saveAs(xlsxBatch);
  const v2 = validateXlsx(xlsxBatch);
  const byName = Object.fromEntries(v2.sheets.map((s) => [s.name, s]));
  check('批量导出为 3 个 Sheet（orders / users / shops）', v2.sheets.length === 3 && ['orders', 'users', 'shops'].every((n) => byName[n]), v2.sheets.map((s) => s.name + ':' + s.dataRows + 'x' + s.cols).join(' | '));
  check('批量 Sheet 沿用各自的字段选择（orders 12 列，users 8 列，shops 7 列）', byName.orders && byName.users && byName.shops && byName.orders.cols === 12 && byName.users.cols === 8 && byName.shops.cols === 7, v2.sheets.map((s) => s.name + ':' + s.cols).join(','));
  check('批量 Sheet 行数正确（40 / 24 / 12）', byName.orders && byName.users && byName.shops && byName.orders.dataRows === 40 && byName.users.dataRows === 24 && byName.shops.dataRows === 12, v2.sheets.map((s) => s.name + ':' + s.dataRows).join(','));

  // 11. 搜索过滤
  await popup.fill('#searchInput', 'shops');
  await popup.waitForTimeout(200);
  check('搜索 shops 后列表只剩 1 条', (await popup.locator('.entry-item').count()) === 1, 'count=' + (await popup.locator('.entry-item').count()));
  await popup.fill('#searchInput', 'post');
  await popup.waitForTimeout(200);
  check('搜索不存在的关键词显示空提示', await popup.locator('.list-empty').isVisible(), await popup.locator('#entryList').innerText());
  await popup.fill('#searchInput', '');
  await popup.waitForTimeout(200);

  // 11.1 删除单条记录
  const beforeRemove = Number(await popup.textContent('#statCount'));
  await expandGroup(popup, 'ping.json');
  const pingItem = popup.locator('.entry-item').filter({ hasText: 'ping.json' }).first();
  await pingItem.hover();
  await pingItem.locator('.entry-remove').click();
  await popup.waitForFunction((n) => Number(document.getElementById('statCount').textContent) === n, beforeRemove - 1);
  check('单条删除只移除目标记录', (await popup.locator('.entry-item').filter({ hasText: 'ping.json' }).count()) === 0 && Number(await popup.textContent('#statCount')) === beforeRemove - 1, beforeRemove + ' -> ' + (await popup.textContent('#statCount')));

  // 12. 暂停 / 继续捕获
  const beforePause = Number(await popup.textContent('#statCount'));
  await popup.click('#pauseBtn');
  await popup.waitForFunction(() => document.getElementById('pauseBtn').textContent.includes('继续捕获'));
  await page.evaluate(() => document.getElementById('again').click());
  await page.waitForTimeout(1500);
  check('暂停后新请求不被记录', Number(await popup.textContent('#statCount')) === beforePause, 'before=' + beforePause + ' now=' + (await popup.textContent('#statCount')));
  await popup.click('#pauseBtn');
  await popup.waitForFunction(() => document.getElementById('pauseBtn').textContent.includes('暂停捕获'));
  await page.evaluate(() => document.getElementById('again').click());
  await popup.waitForFunction((n) => Number(document.getElementById('statCount').textContent) >= n, beforePause + 6, { timeout: 5000 });
  const afterResume = Number(await popup.textContent('#statCount'));
  check('继续捕获后新增 6 条 JSON', afterResume >= beforePause + 6 && afterResume <= beforePause + 7, 'before=' + beforePause + ' after=' + afterResume);

  // 13. POST JSON 与 XHR 按钮
  await page.evaluate(() => document.getElementById('postBtn').click());
  await page.evaluate(() => document.getElementById('xhrBtn').click());
  await popup.waitForFunction((n) => Number(document.getElementById('statCount').textContent) >= n, afterResume + 2, { timeout: 5000 });
  const listAfter = await popup.locator('#entryList').innerText();
  check('POST JSON 被捕获并标记为 POST', listAfter.includes('POST') && listAfter.includes('/api/echo'), listAfter.split('\n').filter((l) => l.includes('echo') || l.includes('POST')).join(' | '));

  // 13.1 同 URL 去重：连续 POST 同一路径只留最新一条
  await popup.click('#settingsBtn');
  await popup.check('#dedupeToggle');
  await page.evaluate(() => document.getElementById('postBtn').click());
  await page.waitForTimeout(300);
  await page.evaluate(() => document.getElementById('postBtn').click());
  await popup.waitForTimeout(1900);
  const echoGroup = popup.locator('.group-item').filter({ hasText: '/api/echo' }).first();
  const echoCountText = await echoGroup.locator('.group-count').textContent();
  check('开启同 URL 去重后 /api/echo 只保留 1 条', echoCountText.includes('1'), 'echoCount=' + echoCountText + '，dedupe=' + (await popup.isChecked('#dedupeToggle')));

  // 13.2b 同接口路径去重：不同 query 也只保留最新
  await popup.evaluate(() => {
    const s = document.getElementById('dedupeMode');
    s.value = 'path';
    s.dispatchEvent(new Event('change', { bubbles: true }));
  });
  popup.once('dialog', (d) => d.accept());
  await popup.click('#clearBtn');
  await popup.waitForFunction(() => document.getElementById('statCount').textContent === '0');
  await page.evaluate(async () => {
    await fetch('/api/orders.json?x=1').then((r) => r.json());
    await fetch('/api/orders.json?x=2').then((r) => r.json());
  });
  await popup.waitForFunction(() => document.getElementById('statCount').textContent === '1', null, { timeout: 5000 });
  await expandGroup(popup, 'orders.json');
  const pathState = await popup.evaluate(() => ({
    stat: document.getElementById('statCount').textContent,
    children: document.querySelectorAll('.entry-item').length,
    firstChild: document.querySelector('.entry-item') ? document.querySelector('.entry-item').textContent.slice(0, 80) : ''
  }));
  check('同接口路径去重忽略 query，只保留最新一条', pathState.children === 1 && pathState.stat === '1', JSON.stringify(pathState));
  await popup.evaluate(() => {
    const s = document.getElementById('dedupeMode');
    s.value = 'url';
    s.dispatchEvent(new Event('change', { bubbles: true }));
  });

  // 13.2 清除字段记忆后，相同接口恢复默认全列
  await selectByUrl(popup, 'orders.json');
  if (await popup.locator('#settingsMenu').isHidden()) await popup.click('#settingsBtn');
  popup.once('dialog', (d) => d.accept());
  await popup.click('#resetPrefsBtn');
  await popup.waitForTimeout(250);
  const noteAfterReset = await popup.locator('.chip').filter({ hasText: /^note$/ }).getAttribute('aria-pressed');
  check('清除记忆后字段恢复默认全选', noteAfterReset === 'true' && (await popup.textContent('#colCount')).includes('13 / 13'), 'note=' + noteAfterReset + '，' + (await popup.textContent('#colCount')));

  // 13.3 全部展开 / 全部收起
  if ((await popup.textContent('#expandAllBtn')) === '全部收起') {
    await popup.click('#expandAllBtn');
    await popup.waitForFunction(() => document.getElementById('expandAllBtn').textContent === '全部展开');
  }
  await popup.click('#expandAllBtn');
  await popup.waitForFunction(() => document.querySelectorAll('.group-item.expanded').length > 0 && document.getElementById('expandAllBtn').textContent === '全部收起');
  const expandedCount = await popup.locator('.group-item.expanded').count();
  const totalGroups = await popup.locator('.group-item').count();
  check('一键展开全部接口分组', expandedCount === totalGroups, 'expanded=' + expandedCount + ' / ' + totalGroups);
  await popup.click('#expandAllBtn');
  await popup.waitForFunction(() => document.getElementById('expandAllBtn').textContent === '全部展开');
  check('一键折叠全部接口分组', (await popup.locator('.entry-item').count()) <= 1, 'children=' + (await popup.locator('.entry-item').count()));

  // 13.3b 展开状态下单击某个分组可单独收起；有选中项时「全部收起」仍能收起全部
  await popup.click('#expandAllBtn');
  await popup.waitForFunction(() => document.getElementById('expandAllBtn').textContent === '全部收起');
  const beforeToggle = await popup.locator('.group-item.expanded').count();
  await popup.locator('.group-item').first().locator('.group-main').click();
  await popup.waitForTimeout(150);
  const afterToggle = await popup.locator('.group-item.expanded').count();
  check('全部展开后单击某个分组可单独收起', afterToggle === beforeToggle - 1, beforeToggle + ' -> ' + afterToggle);
  await popup.locator('.group-item').first().locator('.group-latest').click();
  await popup.waitForTimeout(300);
  const selectedChildren = await popup.locator('.entry-item').count();
  await popup.click('#expandAllBtn');
  await popup.waitForTimeout(200);
  const collapsedChildren = await popup.locator('.entry-item').count();
  check('有选中项时「全部收起」仍能收起全部分组', selectedChildren >= 1 && collapsedChildren === 0 && (await popup.textContent('#expandAllBtn')) === '全部展开', 'before=' + selectedChildren + ' after=' + collapsedChildren);

  // 13.4 按接口 / 按时间切换
  await popup.click('#groupToggleBtn');
  await popup.waitForTimeout(200);
  const flatCount = await popup.locator('.entry-item').count();
  check('切换为时间排列后直接列出请求', (await popup.textContent('#groupToggleBtn')) === '按时间' && flatCount === Number(await popup.textContent('#statCount')), 'flatCount=' + flatCount);
  await popup.click('#groupToggleBtn');
  await popup.waitForTimeout(200);

  // 13.3b 收藏接口、持久化、只看收藏、清除收藏
  const ordersGroup = popup.locator('.group-item').filter({ hasText: 'orders.json' }).first();
  await ordersGroup.locator('.group-star').click();
  await popup.waitForTimeout(300);
  check('点击星标可收藏接口', await ordersGroup.locator('.group-star').evaluate((el) => el.classList.contains('active')));
  await popup.reload();
  await popup.waitForSelector('.group-item', { timeout: 8000 });
  const ordersGroupReload = popup.locator('.group-item').filter({ hasText: 'orders.json' }).first();
  check('收藏跨面板刷新持久保存', await ordersGroupReload.locator('.group-star').evaluate((el) => el.classList.contains('active')));
  await popup.click('#favFilterBtn');
  await popup.waitForTimeout(250);
  const favGroups = await popup.locator('.group-item').count();
  const favText = await popup.locator('#entryList').innerText();
  check('只看收藏时列表仅显示收藏接口', favGroups === 1 && favText.includes('orders.json'), 'favGroups=' + favGroups);
  await popup.click('#favFilterBtn');
  await popup.waitForTimeout(200);
  await popup.click('#settingsBtn');
  popup.once('dialog', (d) => d.accept());
  await popup.click('#resetFavoritesBtn');
  await popup.waitForTimeout(250);
  check('清除收藏后星标恢复未收藏', (await popup.locator('.group-star.active').count()) === 0);

  // 13.4 点选定位：点击页面元素 -> 自动匹配接口与数据行
  await popup.click('#locateBtn');
  await popup.waitForFunction(() => document.getElementById('locateBtn').textContent.includes('定位中'));
  const locateHint = await page.evaluate(() => {
    const h = document.getElementById('jc-locate-hint');
    return h ? { exists: true, text: h.textContent } : { exists: false };
  });
  check('开启定位后页面显示操作提示', locateHint.exists && locateHint.text.includes('点击页面'), JSON.stringify(locateHint));
  await page.click('#locateTarget');
  await popup.waitForFunction(() => document.getElementById('rowFilterInput').value.length > 0 && document.getElementById('dUrl').textContent.includes('orders.json'), null, { timeout: 8000 });
  const highlight = await page.evaluate(() => {
    const el = document.getElementById('locateTarget');
    const label = Array.from(document.querySelectorAll('div')).find((d) => d.textContent.startsWith('来自') && d.style.position === 'fixed');
    return { outlined: el.style.outline.includes('solid') && /rgb\(47,\s*111,\s*79\)/.test(el.style.outlineColor), label: label ? label.textContent : '' };
  });
  check('点击数据后页面元素显示高亮框与接口来源标签', highlight.outlined && highlight.label.includes('/api/orders.json'), JSON.stringify(highlight));
  const located = await popup.evaluate(() => ({
    group: document.querySelector('.group-item.located') ? document.querySelector('.group-item.located').dataset.key : null,
    matchedRows: document.querySelectorAll('#previewTable tbody tr.matched').length
  }));
  check('左侧接口分组已展开并高亮定位', located.group && located.group.includes('/api/orders.json'), JSON.stringify(located));
  check('右侧预览命中的数据行高亮显示', located.matchedRows >= 1, 'matchedRows=' + located.matchedRows);
  const locateFilter = await popup.inputValue('#rowFilterInput');
  check('点选页面元素自动定位到 orders 并填入行筛选', locateFilter.includes('00100007') && (await popup.textContent('#dUrl')).includes('orders.json'), 'rowFilter=' + locateFilter + '，toast=' + (await popup.textContent('#toast')));
  await popup.click('#locateBtn');
  await popup.waitForFunction(() => document.getElementById('locateBtn').textContent === '定位');

  // 13.5 Python requests 代码生成
  await page.evaluate(() => document.getElementById('postBtn').click());
  await popup.waitForFunction(() => Array.from(document.querySelectorAll('.group-item')).some((g) => g.textContent.includes('/api/echo')), null, { timeout: 5000 });
  await selectByUrl(popup, '/api/echo');
  const pyCode = await popup.evaluate(async (tabId) => {
    const meta = await chrome.tabs.sendMessage(tabId, { type: 'JC_GET_META' });
    const e = meta.entries.find((x) => x.url.includes('/api/echo'));
    const d = await chrome.tabs.sendMessage(tabId, { type: 'JC_GET_ENTRY', id: e.id });
    return window.JCPython.buildRequestCode(d.request);
  }, autoTab);
  const pyPath = join(artifacts, 'request.py');
  writeFileSync(pyPath, pyCode);
  execFileSync('python3', ['-c', 'import ast,sys; ast.parse(open(sys.argv[1],encoding="utf8").read()); print("ok")', pyPath]);
  check('Python 代码语法合法且包含捕获的请求头/JSON 体', pyCode.includes('import requests') && pyCode.includes('x-test-header') && pyCode.includes('json=payload') && pyCode.includes('"hello": "world"'), pyCode.split('\n').slice(0, 6).join(' | '));
  await clickAction(popup, 'pythonBtn');
  await popup.waitForFunction(() => document.getElementById('toast').textContent.includes('Python requests'));
  check('一键复制 Python 请求提示成功', (await popup.textContent('#toast')).includes('Python requests'), await popup.textContent('#toast'));

  // 13.6 页面浮窗开关
  await popup.click('#floatBtn');
  await page.waitForFunction(() => !!document.getElementById('jc-float-host'), null, { timeout: 5000 });
  const floatInfo = await page.evaluate(() => {
    const host = document.getElementById('jc-float-host');
    const iframe = host && host.shadowRoot && host.shadowRoot.querySelector('iframe');
    return { exists: !!host, src: iframe ? iframe.src : '' };
  });
  check('页面浮窗已注入且加载扩展面板', floatInfo.exists && floatInfo.src.includes('popup.html?float=1'), JSON.stringify(floatInfo));
  await popup.click('#floatBtn');
  await page.waitForFunction(() => !document.getElementById('jc-float-host'), null, { timeout: 5000 });
  check('再次点击可关闭页面浮窗', true);

  // 13.7 窄屏 Side Panel 响应式（上下布局）
  const narrow = await context.newPage();
  await narrow.setViewportSize({ width: 420, height: 720 });
  await narrow.goto('chrome-extension://' + extId + '/src/popup.html?tabId=' + autoTab);
  await narrow.waitForSelector('.group-item', { timeout: 8000 });
  const narrowLayout = await narrow.evaluate(() => ({
    cls: document.body.className,
    dir: getComputedStyle(document.querySelector('.layout')).flexDirection,
  }));
  check('窄屏侧栏自动切换为上下布局', narrowLayout.cls.includes('sidepanel') && narrowLayout.dir === 'column', JSON.stringify(narrowLayout));
  await narrow.close();

  // 13.7 HTML 文档表格捕获与导出
  await page.evaluate(() => fetch('/api/table.html').then((r) => r.text()));
  await popup.waitForFunction(() => Array.from(document.querySelectorAll('.group-item')).some((g) => g.textContent.includes('/api/table.html')), null, { timeout: 5000 });
  await selectByUrl(popup, 'table.html');
  const htmlTable = await popup.evaluate(() => ({
    path: document.getElementById('tableSelect').value,
    rows: document.getElementById('previewMeta').textContent,
    chips: Array.from(document.querySelectorAll('.chip .txt')).map((x) => x.textContent)
  }));
  check('HTML 表格识别表头（Name / Price / Stock），表头行不进数据（2 行 × 3 列）', htmlTable.path === 'table[0]' && htmlTable.rows.includes('共 2 行') && htmlTable.chips.join(',') === 'Name,Price,Stock', JSON.stringify(htmlTable));
  const [dlHtml] = await Promise.all([popup.waitForEvent('download'), popup.click('#exportXlsxBtn')]);
  const xlsxHtml = join(artifacts, 'html-table.xlsx');
  await dlHtml.saveAs(xlsxHtml);
  const vHtml = validateXlsx(xlsxHtml);
  check('HTML 表格可导出 Excel（2 行 × 3 列，表头为 Name / Price / Stock）', vHtml.sheets[0].dataRows === 2 && vHtml.sheets[0].cols === 3 && vHtml.sheets[0].header.includes('Name'), JSON.stringify(vHtml.sheets[0]));

  // 13.8 空列默认隐藏，可通过「隐藏空列」恢复
  await page.evaluate(() => fetch('/api/empty-cols.json').then((r) => r.json()));
  await popup.waitForFunction(() => Array.from(document.querySelectorAll('.group-item')).some((g) => g.textContent.includes('/api/empty-cols.json')), null, { timeout: 5000 });
  await selectByUrl(popup, 'empty-cols.json');
  const emptyCols = await popup.evaluate(() => ({
    chips: Array.from(document.querySelectorAll('.chip.on .txt')).map((x) => x.textContent),
    count: document.getElementById('colCount').textContent,
    checked: document.getElementById('hideEmptyCols').checked
  }));
  check('默认隐藏全部为空的列', emptyCols.checked && !emptyCols.chips.includes('empty_col') && emptyCols.chips.includes('name'), JSON.stringify(emptyCols));
  await popup.evaluate(() => { document.getElementById('hideEmptyCols').checked = false; document.getElementById('hideEmptyCols').dispatchEvent(new Event('change')); });
  const shownCols = await popup.evaluate(() => Array.from(document.querySelectorAll('.chip.on .txt')).map((x) => x.textContent));
  check('关闭「隐藏空列」后可显示空列', shownCols.includes('empty_col') && shownCols.includes('name'), JSON.stringify(shownCols));

  // 14. 清空（确认弹窗）
  popup.once('dialog', (d) => d.accept());
  await popup.click('#clearBtn');
  await popup.waitForFunction(() => document.getElementById('statCount').textContent === '0');
  await popup.waitForSelector('#emptyDetail:not([hidden])');
  check('清空后列表为空并显示引导', (await popup.locator('.entry-item').count()) === 0 && (await popup.locator('#emptyDetail').innerText()).includes('还没有捕获到 JSON'), (await popup.locator('#emptyDetail').innerText()).replace(/\n/g, ' ').slice(0, 60));
  await popup.waitForTimeout(500); // 等内容脚本 180ms 节流后的角标消息
  const badgeAfter = await popup.evaluate((tabId) => chrome.action.getBadgeText({ tabId }), autoTab);
  check('清空后角标归零', badgeAfter === '', 'badge=' + JSON.stringify(badgeAfter));
  await popup.screenshot({ path: join(artifacts, 'popup-empty.png') });

  console.log('\n结果：' + results.filter((r) => r.ok).length + ' / ' + results.length + ' 通过');
  failed = results.some((r) => !r.ok);
} catch (e) {
  failed = true;
  console.error('\nE2E 异常：', e);
  try {
    const pages = context.pages();
    for (const p of pages) console.error('page:', p.url());
  } catch (e2) {}
} finally {
  await context.close();
  await server.close();
}
process.exit(failed ? 1 : 0);