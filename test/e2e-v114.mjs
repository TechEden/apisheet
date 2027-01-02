/*
 * ApiSheet · 1.14.0 侧边面板自动跟随标签页 + 改任意参数 / 批量值循环查询 端到端测试
 * 覆盖：
 *   1) 面板先打开、页面后加载：自动连接并显示捕获结果；切换标签页自动跟随（不需要重新点开插件）
 *   2) 请求参数全量列出（URL / 表单体 / JSON 体），带前缀的页码 / 每页数量参数自动识别
 *   3) 修改单个参数值重发（表单字段 searchInfo_CUST_SERVICE_ID）
 *   4) 粘贴一列多个值：去重、逐个请求、合并成一张表并带上来源参数列、无数据的值跳过
 *   5) HTML 表格响应也能按批量值逐个查询合并
 *   6) 「起始值」与「新值」同步、批量值提示与按钮文案
 * 用法：CHROME_PATH=/path/to/chromium node e2e-v114.mjs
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
const workDir = join(root, '.temp', 'jc-test-v114');
mkdirSync(workDir, { recursive: true });
const profileDir = mkdtempSync(join(tmpdir(), 'jc-profile-v114-'));

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail });
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (detail ? '  — ' + detail : ''));
}

/* 面板所在标签页可能在后台（用户切到业务页），用定时轮询而不是 rAF 等待 */
const POLL = { polling: 200, timeout: 15000 };

async function waitStat(popup, n) {
  await popup.waitForFunction((v) => document.getElementById('statCount').textContent === String(v), n, POLL);
}

async function selectByUrl(page, part) {
  const group = page.locator('.group-item').filter({ hasText: part }).first();
  await group.locator('.group-latest').click();
  await page.waitForFunction((p) => document.getElementById('dUrl') && document.getElementById('dUrl').textContent.includes(p), part, POLL);
  await page.waitForTimeout(250);
}

async function openReplay(page) {
  if (await page.locator('#replayPanel').isHidden()) await page.click('#replayBtn');
  await page.waitForSelector('#replayPanel:not([hidden])', { timeout: 5000 });
  await page.waitForTimeout(120);
}

async function pickParam(page, part) {
  await page.evaluate((p) => {
    const sel = document.getElementById('replayParam');
    const opt = Array.from(sel.options).find((o) => o.textContent.includes(p));
    if (opt) {
      sel.value = opt.value;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }, part);
  await page.waitForTimeout(150);
}

async function previewCells(page) {
  return page.evaluate(() => ({
    chips: Array.from(document.querySelectorAll('.chip .txt')).map((x) => x.textContent),
    rows: Array.from(document.querySelectorAll('#previewTable tbody tr')).slice(0, 6).map((tr) => Array.from(tr.querySelectorAll('td')).map((td) => td.textContent)),
    meta: document.getElementById('previewMeta').textContent
  }));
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

  /* 标签页 A：正常业务页，先加载好（7 条捕获） */
  const pageA = context.pages()[0] || (await context.newPage());
  await pageA.goto(server.url + '/test-v16.html', { waitUntil: 'load' });
  await pageA.waitForTimeout(1400);

  /* 标签页 B：空白页（模拟「面板先打开、页面还没打开」） */
  const pageB = await context.newPage();
  await pageB.goto('about:blank');

  /* 面板标签页：autoTab=1 等价于真实 Side Panel 的自动跟随模式（不传 tabId） */
  const popup = await context.newPage();
  await popup.goto('chrome-extension://' + extId + '/src/popup.html?autoTab=1');
  await popup.waitForTimeout(900);
  const initial = await popup.evaluate(() => ({
    count: document.getElementById('statCount').textContent,
    empty: document.getElementById('emptyDetail').textContent
  }));
  check('面板先打开时（激活页是空白页）显示未连接、不误绑到别的标签页',
    initial.count === '0' && initial.empty.includes('无法连接'), JSON.stringify(initial).slice(0, 140));

  /* 1. 切到已加载的标签页 A：面板自动连接并显示 7 条捕获 */
  await pageA.bringToFront();
  await waitStat(popup, 7);
  const afterA = await popup.evaluate(() => ({
    count: document.getElementById('statCount').textContent,
    list: document.getElementById('entryList').textContent,
    url: location.href
  }));
  check('切到已打开的标签页 A，面板自动连接并显示 7 条捕获（无需重新打开插件）',
    afterA.count === '7' && afterA.list.includes('paged.json') && afterA.url.includes('autoTab=1'),
    afterA.list.replace(/\s+/g, ' ').slice(0, 120));

  /* 2. 切到空白标签页 B：面板跟着切过去（0 条、未连接） */
  await pageB.bringToFront();
  await popup.waitForFunction(() => document.getElementById('statCount').textContent === '0', null, POLL);
  check('切到空白标签页 B，面板自动跟随并显示未连接', (await popup.textContent('#statCount')) === '0');

  /* 3. 在标签页 B 里打开业务页面：面板不用重新打开就自动连上并显示捕获 */
  await pageB.goto(server.url + '/test-v16.html', { waitUntil: 'load' });
  await waitStat(popup, 7);
  const afterB = await popup.locator('#entryList').innerText();
  check('面板打开后再加载网页：页面加载完成后自动捕获并显示 7 条（修复「上面 46 个下面不显示」）',
    afterB.includes('paged.json') && (await popup.textContent('#statCount')) === '7',
    afterB.replace(/\s+/g, ' ').slice(0, 120));

  /* 4. 在标签页 B 触发类 CRM 的表单查询接口（带前缀的页码 / 每页数量参数） */
  await pageB.evaluate(() => fetch('/api/search-form', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
    body: 'searchInfo_CUST_SERVICE_ID=SVC-1001&searchInfo_CUST_NAME=&custInfoNavBar_current=1&custInfoNavBar_pagesize=2'
  }).then((r) => r.json()));
  await waitStat(popup, 8);

  /* 5. 切回标签页 A 再切回 B：面板内容随激活标签页切换（A=7，B=8） */
  await pageA.bringToFront();
  await waitStat(popup, 7);
  await pageB.bringToFront();
  await waitStat(popup, 8);
  check('来回切换标签页时面板自动跟随（A 7 条 / B 8 条）', true, 'A=7, B=8');

  /* 6. 选中 search-form 接口，打开改参数重发面板 */
  await selectByUrl(popup, 'search-form');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 2 行'), null, POLL);
  await openReplay(popup);
  const panelInfo = await popup.evaluate(() => {
    const sel = document.getElementById('replayParam');
    return {
      options: Array.from(sel.options).map((o) => o.textContent),
      selected: sel.selectedOptions[0] ? sel.selectedOptions[0].textContent : '',
      values: document.getElementById('replayValues').value,
      orig: document.getElementById('replayOrigValue').textContent,
      sizeVal: document.getElementById('replaySize').value,
      sizeKey: document.getElementById('replaySizeKey').textContent,
      startDisabled: document.getElementById('replayStart').disabled,
      paramCount: document.getElementById('replayParamCount').textContent,
      diff: document.getElementById('replayDiff').textContent
    };
  });
  check('参数下拉列出全部 4 个参数（URL / 表单体），并标注页码与每页数量',
    panelInfo.options.length === 4 && panelInfo.paramCount.includes('4') &&
    panelInfo.options.some((o) => o.includes('表单体 searchInfo_CUST_SERVICE_ID = SVC-1001')) &&
    panelInfo.options.some((o) => o.includes('表单体 custInfoNavBar_current') && o.includes('页码')) &&
    panelInfo.options.some((o) => o.includes('表单体 custInfoNavBar_pagesize') && o.includes('每页')) &&
    panelInfo.options.some((o) => o.includes('searchInfo_CUST_NAME') && o.includes('空')),
    panelInfo.options.join(' | '));
  check('带前缀的页码 / 每页数量参数被自动识别：默认选中 custInfoNavBar_current，每页数量回填 2',
    panelInfo.selected.includes('custInfoNavBar_current') && panelInfo.values === '1' && panelInfo.orig === '1' &&
    panelInfo.sizeVal === '2' && panelInfo.sizeKey.includes('表单体') && panelInfo.sizeKey.includes('custInfoNavBar_pagesize') &&
    panelInfo.startDisabled === false,
    JSON.stringify({ sel: panelInfo.selected, size: panelInfo.sizeVal, key: panelInfo.sizeKey }));

  /* 7. 选择普通参数 searchInfo_CUST_SERVICE_ID：回填原值，翻页范围输入禁用并给出提示 */
  await pickParam(popup, 'searchInfo_CUST_SERVICE_ID');
  const picked = await popup.evaluate(() => ({
    values: document.getElementById('replayValues').value,
    orig: document.getElementById('replayOrigValue').textContent,
    startDisabled: document.getElementById('replayStart').disabled,
    maxDisabled: document.getElementById('replayMax').disabled,
    rangeOff: document.getElementById('replayRangeSec').classList.contains('is-off'),
    rangeHint: document.getElementById('replayRangeHint').textContent,
    info: document.getElementById('replayValuesInfo').textContent,
    diff: document.getElementById('replayDiff').textContent,
    runLabel: document.getElementById('replayRunBtn').textContent.trim()
  }));
  check('切到普通参数：回填原值 SVC-1001，翻页输入禁用并提示用「新值」批量填写',
    picked.values === 'SVC-1001' && picked.orig === 'SVC-1001' && picked.startDisabled && picked.maxDisabled &&
    picked.rangeOff && picked.rangeHint.includes('不是页码参数') &&
    picked.info.includes('与原值相同') && picked.diff.includes('searchInfo_CUST_SERVICE_ID：SVC-1001（不变）') &&
    picked.runLabel === '重新发送',
    JSON.stringify(picked));

  /* 8. 单个值：改为 SVC-2002，实时预览改后请求体，重发后得到该业务的数据 */
  await popup.fill('#replayValues', 'SVC-2002');
  await popup.waitForTimeout(150);
  const singlePreview = await popup.evaluate(() => ({
    to: document.getElementById('replayTo').textContent,
    diff: document.getElementById('replayDiff').textContent,
    info: document.getElementById('replayValuesInfo').textContent,
    runLabel: document.getElementById('replayRunBtn').textContent.trim()
  }));
  check('改单个值：预览显示改后请求体 searchInfo_CUST_SERVICE_ID=SVC-2002，按钮仍为「重新发送」',
    singlePreview.to.includes('searchInfo_CUST_SERVICE_ID=SVC-2002') &&
    singlePreview.diff.includes('searchInfo_CUST_SERVICE_ID：SVC-1001 → SVC-2002') &&
    singlePreview.info.includes('将把 searchInfo_CUST_SERVICE_ID 改为 SVC-2002') &&
    singlePreview.runLabel === '重新发送',
    JSON.stringify(singlePreview).slice(0, 200));

  await popup.click('#replayRunBtn');
  await popup.waitForFunction(() => document.getElementById('replayStatus').textContent.includes('完成'), null, POLL);
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 2 行'), null, POLL);
  await popup.waitForTimeout(300);
  const singleRes = await previewCells(popup);
  const singleStatus = await popup.textContent('#replayStatus');
  check('单个值重发成功：2 行，结果带来源参数列 searchInfo_CUST_SERVICE_ID=SVC-2002',
    singleRes.chips[0].startsWith('searchInfo_CUST_SERVICE') && singleRes.chips.includes('名称') &&
    singleRes.rows.length === 2 && singleRes.rows.every((r) => r[0] === 'SVC-2002' && r[2].includes('业务 SVC-2002')),
    JSON.stringify(singleRes).slice(0, 220) + ' | ' + singleStatus);

  /* 9. 批量值：粘贴一列（含重复）→ 去重、逐个查询、合并成一张表 */
  await popup.fill('#replayValues', 'SVC-2002\nSVC-3003\nSVC-2002');
  await popup.waitForTimeout(200);
  const batchPreview = await popup.evaluate(() => ({
    info: document.getElementById('replayValuesInfo').textContent,
    badge: (document.querySelector('#replayValuesInfo .rv-badge') || {}).textContent || '',
    diff: document.getElementById('replayDiff').textContent,
    runLabel: document.getElementById('replayRunBtn').textContent.trim(),
    height: document.getElementById('replayValues').getBoundingClientRect().height
  }));
  check('批量值：识别 2 个值（已去重 1 个），提示逐个发送并合并，按钮变为「批量查询 2 个值并合并」',
    batchPreview.badge.includes('共 2 个值') && batchPreview.badge.includes('已去重 1 个') &&
    batchPreview.info.includes('将依次发送 2 次并合并') &&
    batchPreview.diff.includes('searchInfo_CUST_SERVICE_ID：SVC-1001 → 2 个值') &&
    batchPreview.runLabel === '批量查询 2 个值并合并' && batchPreview.height >= 48,
    JSON.stringify(batchPreview));

  await popup.click('#replayRunBtn');
  await popup.waitForFunction(() => document.getElementById('replayStatus').textContent.includes('个值'), null, POLL);
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 4 行'), null, POLL);
  await popup.waitForTimeout(300);
  const batchRes = await previewCells(popup);
  const batchStatus = await popup.textContent('#replayStatus');
  const batchToast = await popup.textContent('#toast');
  const batchList = await popup.locator('#entryList').innerText();
  check('批量查询 2 个值合并为 4 行，每行带对应的来源参数值（先 SVC-2002 两行，再 SVC-3003 两行）',
    batchRes.rows.length === 4 &&
    batchRes.rows.slice(0, 2).every((r) => r[0] === 'SVC-2002' && r[2].includes('业务 SVC-2002')) &&
    batchRes.rows.slice(2, 4).every((r) => r[0] === 'SVC-3003' && r[2].includes('业务 SVC-3003')) &&
    batchRes.chips[0].startsWith('searchInfo_CUST_SERVICE') && batchRes.chips.slice(1).join(',') === '序号,名称,状态',
    JSON.stringify(batchRes).slice(0, 260));
  check('批量结果状态 / 提示 / 列表标注「批量 2 值」',
    batchStatus.includes('2 / 2 个值') && batchStatus.includes('共 4 行') &&
    batchToast.includes('已合并 2 个值共 4 行') && batchList.includes('批量 2 值'),
    batchStatus + ' | ' + batchToast);

  /* 10. 批量里有没有数据 / 查询不到的值：跳过并继续，最后汇总无数据个数 */
  await popup.fill('#replayValues', 'SVC-2002\nSVC-NONE\nSVC-3003');
  await popup.waitForTimeout(200);
  await popup.click('#replayRunBtn');
  await popup.waitForFunction(() => {
    const t = document.getElementById('replayStatus').textContent;
    return t.includes('完成') && t.includes('无数据');
  }, null, POLL);
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 4 行'), null, POLL);
  await popup.waitForTimeout(250);
  const skipStatus = await popup.textContent('#replayStatus');
  const skipRes = await previewCells(popup);
  check('批量中查询不到数据的值自动跳过：2 / 3 个值、无数据 1 个值、仍合并 4 行',
    skipStatus.includes('2 / 3 个值') && skipStatus.includes('无数据 1 个值') && skipStatus.includes('共 4 行') && skipRes.rows.length === 4,
    skipStatus);

  /* 11. HTML 表格响应也能按批量值逐个查询合并（page = 1 / 2 / 3） */
  const beforePaged = Number(await popup.textContent('#statCount'));
  await pageB.evaluate(() => fetch('/api/paged.html?page=1&size=5').then((r) => r.text()));
  await waitStat(popup, beforePaged + 1);
  await selectByUrl(popup, 'paged.html');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 5 行'), null, POLL);
  await openReplay(popup);
  const pagedDefault = await popup.evaluate(() => ({
    values: document.getElementById('replayValues').value,
    selected: document.getElementById('replayParam').selectedOptions[0] ? document.getElementById('replayParam').selectedOptions[0].textContent : '',
    diff: document.getElementById('replayDiff').textContent
  }));
  check('HTML 分页接口默认选中 page，起始值 / 新值都是 1，预览显示 page：1（不变）',
    pagedDefault.selected.includes('URL page') && pagedDefault.values === '1' && pagedDefault.diff.includes('page：1（不变）'),
    JSON.stringify(pagedDefault));

  /* 起始值 与 新值 双向同步 */
  await popup.fill('#replayStart', '2');
  await popup.waitForTimeout(120);
  const sync1 = await popup.evaluate(() => ({ values: document.getElementById('replayValues').value, diff: document.getElementById('replayDiff').textContent }));
  await popup.fill('#replayValues', '3');
  await popup.waitForTimeout(120);
  const sync2 = await popup.evaluate(() => ({ start: document.getElementById('replayStart').value, diff: document.getElementById('replayDiff').textContent }));
  check('「起始值」与「新值」单行时双向同步（起始值 2 → 新值 2；新值 3 → 起始值 3）',
    sync1.values === '2' && sync1.diff.includes('page：1 → 2') && sync2.start === '3' && sync2.diff.includes('page：1 → 3'),
    JSON.stringify({ sync1, sync2 }));

  await popup.fill('#replayValues', '1\n2\n3');
  await popup.waitForTimeout(200);
  const htmlBatchLabel = await popup.textContent('#replayRunBtn');
  await popup.click('#replayRunBtn');
  await popup.waitForFunction(() => {
    const t = document.getElementById('replayStatus').textContent;
    return t.includes('完成') && t.includes('3 / 3 个值');
  }, null, POLL);
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 15 行'), null, POLL);
  await popup.waitForTimeout(300);
  const htmlBatch = await previewCells(popup);
  check('HTML 表格按 page=1/2/3 批量查询合并 15 行，表头保留原列名并带 page 来源列',
    htmlBatchLabel.trim() === '批量查询 3 个值并合并' && htmlBatch.rows.length === 6 &&
    htmlBatch.chips.join(',') === 'page,客户名称,状态,金额,地区' &&
    htmlBatch.rows[0][0] === '1' && htmlBatch.rows[0][1] === '客户 01' &&
    htmlBatch.rows[4][0] === '1' && htmlBatch.rows[4][1] === '客户 05' &&
    htmlBatch.rows[5][0] === '2' && htmlBatch.rows[5][1] === '客户 06' &&
    htmlBatch.meta.includes('共 15 行'),
    JSON.stringify(htmlBatch).slice(0, 260));

  /* 12. 扩展安装 / 重载前就打开的旧页面没有内容脚本：面板连不上时自动补注入并重试，无需刷新页面 */
  const popup3 = await context.newPage();
  await popup3.addInitScript(() => {
    const orig = chrome.tabs.sendMessage.bind(chrome.tabs);
    window.__jcSendFailOnce = true;
    chrome.tabs.sendMessage = function (tabId, msg, cb) {
      if (window.__jcSendFailOnce && msg && msg.type === 'JC_GET_META') {
        window.__jcSendFailOnce = false;
        setTimeout(() => { try { if (cb) cb(undefined); } catch (e) {} }, 0);
        return;
      }
      return orig(tabId, msg, cb);
    };
  });
  await pageA.bringToFront();
  await popup3.goto('chrome-extension://' + extId + '/src/popup.html?autoTab=1');
  await waitStat(popup3, 7);
  const retryInfo = await popup3.evaluate(() => ({
    failOnce: window.__jcSendFailOnce,
    count: document.getElementById('statCount').textContent,
    manifestScripting: !!(chrome.scripting && chrome.scripting.executeScript)
  }));
  check('面板连不上旧页面时自动补注入内容脚本并重试成功（无需刷新页面）',
    retryInfo.failOnce === false && retryInfo.count === '7' && retryInfo.manifestScripting,
    JSON.stringify(retryInfo));
  await pageA.evaluate(() => fetch('/api/orders.json').then((r) => r.json()));
  await waitStat(popup3, 8);
  check('补注入后旧页面里新触发的查询请求立即被捕获',
    (await popup3.locator('#entryList').innerText()).includes('orders.json') && (await popup3.textContent('#statCount')) === '8');

  /* 13. 一次改多个参数（「再改一个参数」）：每页数量没被识别出来时手动加参数兜底 + 多参数一起生效 */
  await pageB.bringToFront();
  await pageB.evaluate(() => {
    const body = new URLSearchParams({ svc: 'SVC-1001', region: '华北', limitCount: '2' }).toString();
    return fetch('/api/search-multi', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
      body
    }).then((r) => r.json());
  });
  await popup.waitForFunction(() => document.getElementById('entryList').textContent.includes('search-multi'), null, POLL);
  await selectByUrl(popup, 'search-multi');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 2 行'), null, POLL);
  await openReplay(popup);
  const multi0 = await popup.evaluate(() => ({
    sizeHidden: document.getElementById('replaySizeRow').hidden,
    addVisible: !document.getElementById('replayAddParamBtn').hidden,
    extraCount: document.querySelectorAll('#replayExtraRows .replay-param-row').length,
    selected: document.getElementById('replayParam').selectedOptions[0] ? document.getElementById('replayParam').selectedOptions[0].textContent : '',
    options: Array.from(document.getElementById('replayParam').options).map((o) => o.textContent)
  }));
  check('未按每页数量命名的 limitCount 不会被自动识别，默认改第一个普通参数 svc；「再改一个参数」按钮可用',
    multi0.sizeHidden === true && multi0.addVisible === true && multi0.extraCount === 0 &&
    multi0.selected.includes('svc') && multi0.options.some((o) => o.includes('limitCount')),
    JSON.stringify(multi0).slice(0, 220));

  /* 13.1 添加一行：默认选下一个未用参数（region），改成 limitCount = 4 与 svc 一起生效 */
  await popup.click('#replayAddParamBtn');
  await popup.waitForSelector('#replayExtraRows .replay-param-row', { timeout: 3000 });
  const extra1 = await popup.evaluate(() => {
    const row = document.querySelector('#replayExtraRows .replay-param-row');
    return {
      count: document.querySelectorAll('#replayExtraRows .replay-param-row').length,
      selected: row.querySelector('.replay-extra-param').selectedOptions[0] ? row.querySelector('.replay-extra-param').selectedOptions[0].textContent : '',
      orig: row.querySelector('.replay-extra-orig').textContent,
      value: row.querySelector('.replay-extra-values').value
    };
  });
  check('点「再改一个参数」新增一行，默认选中下一个未用参数并回填原值',
    extra1.count === 1 && extra1.selected.includes('region') && extra1.orig === '华北' && extra1.value === '华北',
    JSON.stringify(extra1));
  await popup.evaluate(() => {
    const row = document.querySelector('#replayExtraRows .replay-param-row');
    const sel = row.querySelector('.replay-extra-param');
    const opt = Array.from(sel.options).find((o) => o.textContent.includes('limitCount'));
    sel.value = opt.value;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await popup.waitForTimeout(150);
  await popup.fill('#replayExtraRows .replay-param-row .replay-extra-values', '4');
  await popup.waitForTimeout(150);
  const multiPreview = await popup.evaluate(() => ({
    orig: document.querySelector('#replayExtraRows .replay-extra-orig').textContent,
    diff: document.getElementById('replayDiff').textContent,
    to: document.getElementById('replayTo').textContent,
    runLabel: document.getElementById('replayRunBtn').textContent.trim()
  }));
  check('附加参数改为 limitCount=4：预览显示 limitCount：2 → 4，改后请求体同时带 svc 与 limitCount',
    multiPreview.orig === '2' && multiPreview.diff.includes('limitCount：2 → 4') &&
    multiPreview.to.includes('limitCount=4') && multiPreview.to.includes('svc=SVC-1001') &&
    multiPreview.runLabel === '重新发送',
    JSON.stringify(multiPreview).slice(0, 240));

  /* 13.2 svc 批量 2 个值 + limitCount=4 一起生效：每个值返回 4 行，共 8 行 */
  await popup.fill('#replayValues', 'SVC-2002\nSVC-3003');
  await popup.waitForTimeout(200);
  const multiBatchLabel = (await popup.textContent('#replayRunBtn')).trim();
  await popup.click('#replayRunBtn');
  await popup.waitForFunction(() => {
    const t = document.getElementById('replayStatus').textContent;
    return t.includes('完成') && t.includes('2 / 2 个值');
  }, null, POLL);
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 8 行'), null, POLL);
  await popup.waitForTimeout(250);
  const multiRes = await previewCells(popup);
  check('多个参数一起生效：svc 批量 2 个值 × limitCount=4 → 8 行，每行带 svc 来源列',
    multiBatchLabel === '批量查询 2 个值并合并' && multiRes.rows.length === 6 &&
    multiRes.chips.join(',') === 'svc,区域,服务,序号,备注' &&
    multiRes.rows.slice(0, 2).every((r) => r[0] === 'SVC-2002' && r[1] === '华北' && r[4].includes('第')) &&
    multiRes.meta.includes('共 8 行'),
    JSON.stringify(multiRes).slice(0, 240));

  /* 13.3 再加一行（region = 华东）→ 两个附加参数同时生效 */
  await popup.click('#replayAddParamBtn');
  await popup.waitForFunction(() => document.querySelectorAll('#replayExtraRows .replay-param-row').length === 2, null, POLL);
  await popup.evaluate(() => {
    const rows = document.querySelectorAll('#replayExtraRows .replay-param-row');
    const sel = rows[1].querySelector('.replay-extra-param');
    const opt = Array.from(sel.options).find((o) => o.textContent.includes('region'));
    sel.value = opt.value;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await popup.waitForTimeout(150);
  await popup.fill('#replayExtraRows .replay-param-row:nth-child(2) .replay-extra-values', '华东');
  await popup.waitForTimeout(150);
  const threePreview = await popup.evaluate(() => ({
    diff: document.getElementById('replayDiff').textContent,
    to: document.getElementById('replayTo').textContent,
    rows: document.querySelectorAll('#replayExtraRows .replay-param-row').length
  }));
  check('再添加第二个附加参数 region=华东：3 个参数同时改动，预览体带 svc / limitCount / region',
    threePreview.rows === 2 && threePreview.diff.includes('limitCount：2 → 4') && threePreview.diff.includes('region：华北 → 华东') &&
    threePreview.to.includes('region=%E5%8D%8E%E4%B8%9C') && threePreview.to.includes('limitCount=4'),
    JSON.stringify(threePreview).slice(0, 240));

  await popup.click('#replayRunBtn');
  await popup.waitForFunction(() => {
    const t = document.getElementById('replayStatus').textContent;
    return t.includes('完成') && t.includes('2 / 2 个值');
  }, null, POLL);
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 8 行'), null, POLL);
  await popup.waitForTimeout(250);
  const threeRes = await previewCells(popup);
  check('三个参数一起生效：区域变为华东，仍为 2 个 svc × 4 行 = 8 行',
    threeRes.rows.length === 6 && threeRes.rows.every((r) => r[1] === '华东' && r[0].startsWith('SVC-')),
    JSON.stringify(threeRes).slice(0, 200));

  /* 13.4 两个批量行（svc 与 limitCount 都填多行）→ 按组合（笛卡尔积）发送 */
  await popup.fill('#replayExtraRows .replay-param-row:nth-child(1) .replay-extra-values', '1\n2');
  await popup.waitForTimeout(200);
  const cartLabel = (await popup.textContent('#replayRunBtn')).trim();
  const cartDiff = await popup.textContent('#replayDiff');
  await popup.click('#replayRunBtn');
  await popup.waitForFunction(() => {
    const t = document.getElementById('replayStatus').textContent;
    return t.includes('完成') && t.includes('4 / 4 组');
  }, null, POLL);
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 6 行'), null, POLL);
  await popup.waitForTimeout(250);
  const cartRes = await previewCells(popup);
  check('两个参数都填多行时按组合（笛卡尔积）发送：svc 2 个值 × limitCount 1/2 → 4 组 6 行，带两列来源列',
    cartLabel === '批量查询 4 组并合并' &&
    cartDiff.includes('svc：SVC-1001 → 2 个值') && cartDiff.includes('limitCount：2 → 2 个值') &&
    cartRes.chips.join(',') === 'svc,limitCount,区域,服务,序号,备注' &&
    cartRes.rows.length === 6 && cartRes.meta.includes('共 6 行'),
    JSON.stringify({ cartLabel, chips: cartRes.chips, meta: cartRes.meta }));

  /* 13.5 移除附加行 + 抓取方案记住附加参数 */
  await popup.evaluate(() => {
    const rows = document.querySelectorAll('#replayExtraRows .replay-param-row');
    rows[1].querySelector('.replay-row-remove').click();
  });
  await popup.waitForFunction(() => document.querySelectorAll('#replayExtraRows .replay-param-row').length === 1, null, POLL);
  await popup.reload();
  await popup.waitForSelector('.group-item', { timeout: 8000 });
  await selectByUrl(popup, 'search-multi');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 2 行'), null, POLL);
  await openReplay(popup);
  const restored = await popup.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('#replayExtraRows .replay-param-row'));
    return {
      count: rows.length,
      keys: rows.map((r) => (r.querySelector('.replay-extra-param').selectedOptions[0] || {}).textContent || ''),
      vals: rows.map((r) => r.querySelector('.replay-extra-values').value)
    };
  });
  check('移除附加行生效；抓取方案记住附加参数行，重新打开面板后恢复（limitCount / region）',
    restored.count === 2 && restored.keys.some((k) => k.includes('limitCount')) && restored.keys.some((k) => k.includes('region')) &&
    restored.vals.every((v) => v !== ''),
    JSON.stringify(restored));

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
