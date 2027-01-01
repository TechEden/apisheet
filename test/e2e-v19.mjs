/*
 * ApiSheet · 1.9.0 翻页抓取增强端到端测试
 * 覆盖：HTML 表格 / 混合响应翻页合并、整页签名判重、失败重试、失败页跳过、
 *       每页间隔、重复页强制继续、行筛选按接口记忆、抓取方案记忆与「按方案抓取并导出」。
 * 用法：CHROME_PATH=/path/to/chromium node e2e-v19.mjs
 */
import { chromium } from 'playwright-core';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { startServer } from './server.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const extDir = resolve(here, '..');
const root = resolve(here, '..');
const workDir = join(root, '.temp', 'jc-test-v19');
const artifacts = join(workDir, 'artifacts');
mkdirSync(artifacts, { recursive: true });
const profileDir = mkdtempSync(join(tmpdir(), 'jc-profile-v19-'));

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
  const group = page.locator('.group-item').filter({ hasText: part }).first();
  await group.locator('.group-latest').click();
  await page.waitForFunction((p) => document.getElementById('dUrl') && document.getElementById('dUrl').textContent.includes(p), part, { timeout: 8000 });
  await page.waitForTimeout(300);
}

async function openReplay(page) {
  if (await page.locator('#replayPanel').isHidden()) await page.click('#replayBtn');
  await page.waitForSelector('#replayPanel:not([hidden])', { timeout: 5000 });
  await page.waitForTimeout(120);
}

async function waitDone(page, timeout = 20000) {
  await page.waitForFunction(() => document.getElementById('replayStatus').textContent.includes('完成') || document.getElementById('replayStatus').textContent.includes('未抓到'), null, { timeout });
  await page.waitForTimeout(250);
}

const server = await startServer(0);
console.log('测试页：' + server.url + '/test.html');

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
  await page.goto(server.url + '/test.html', { waitUntil: 'load' });
  await page.waitForTimeout(1200);

  /* 触发 5 个新接口的首屏请求（同时作为翻页起点） */
  await page.evaluate(() => {
    fetch('/api/paged.html?page=1&size=5').then((r) => r.text());
    fetch('/api/paged-hybrid?page=1&size=3').then((r) => r.text());
    fetch('/api/flaky.html?page=1&size=4').then((r) => r.text());
    fetch('/api/paged-skip.html?page=1&size=3').then((r) => r.text());
    fetch('/api/stuck.html?page=1&size=2').then((r) => r.text());
  });

  const popup = await context.newPage();
  await popup.goto('chrome-extension://' + extId + '/src/popup.html');
  await popup.waitForSelector('.group-item', { timeout: 8000 });
  const tabId = await popup.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    const t = tabs.find((x) => (x.url || '').includes('/test.html'));
    return t ? t.id : null;
  });
  await popup.goto('chrome-extension://' + extId + '/src/popup.html?tabId=' + tabId);
  await popup.waitForSelector('.group-item', { timeout: 8000 });
  await popup.waitForFunction(() => {
    const t = document.getElementById('entryList').textContent;
    return ['paged.html', 'paged-hybrid', 'flaky.html', 'paged-skip.html', 'stuck.html'].every((s) => t.includes(s));
  }, null, { timeout: 10000 });

  /* 1. HTML 表格响应翻页抓取（4 页 17 行） */
  await selectByUrl(popup, 'paged.html');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 5 行'));
  const htmlCap = await popup.evaluate(() => ({
    path: document.getElementById('tableSelect').value,
    chips: Array.from(document.querySelectorAll('.chip .txt')).map((x) => x.textContent),
    firstRow: Array.from(document.querySelectorAll('#previewTable tbody tr')[0].querySelectorAll('td')).map((td) => td.textContent)
  }));
  check('HTML 表格分页接口首屏识别表头与列名', htmlCap.path === 'table[0]' && htmlCap.chips.join(',') === '客户名称,状态,金额,地区' && htmlCap.firstRow[0] === '客户 01', JSON.stringify(htmlCap));

  await openReplay(popup);
  const htmlHint = await popup.textContent('#replayHint');
  check('HTML 表格响应可打开翻页抓取面板并给出解析提示', htmlHint.includes('HTML 表格') && htmlHint.includes('每页'), htmlHint);
  await popup.fill('#replayDelay', '50');
  await popup.fill('#replayMax', '10');
  await popup.click('#replayRunBtn');
  await popup.waitForFunction(() => document.getElementById('toast').textContent.includes('已合并 4 页共 17 行'), null, { timeout: 20000 });
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 17 行'), null, { timeout: 8000 });
  const htmlReplay = await popup.evaluate(() => ({
    status: document.getElementById('replayStatus').textContent,
    meta: document.getElementById('previewMeta').textContent,
    list: document.getElementById('entryList').textContent,
    chips: Array.from(document.querySelectorAll('.chip .txt')).map((x) => x.textContent),
    firstRow: Array.from(document.querySelectorAll('#previewTable tbody tr')[0].querySelectorAll('td')).map((td) => td.textContent),
    lastRow: Array.from(document.querySelectorAll('#previewTable tbody tr')[16].querySelectorAll('td')).map((td) => td.textContent)
  }));
  check('HTML 表格响应翻页合并 4 页 17 行并保留表头列名',
    htmlReplay.status.includes('4 页') && htmlReplay.status.includes('17 行') && htmlReplay.meta.includes('共 17 行') &&
    htmlReplay.list.includes('合并 4 页') && htmlReplay.chips.join(',') === '客户名称,状态,金额,地区' &&
    htmlReplay.firstRow[0] === '客户 01' && htmlReplay.lastRow[0] === '客户 17',
    JSON.stringify({ status: htmlReplay.status, first: htmlReplay.firstRow, last: htmlReplay.lastRow }));
  {
    const [dl] = await Promise.all([popup.waitForEvent('download'), popup.click('#exportXlsxBtn')]);
    const p = join(artifacts, 'paged-html-merged.xlsx');
    await dl.saveAs(p);
    const v = validateXlsx(p);
    check('HTML 翻页合并结果可导出 Excel（17 行 × 4 列，表头正确）',
      v.sheets[0].dataRows === 17 && v.sheets[0].cols === 4 && v.sheets[0].header.join(',') === '客户名称,状态,金额,地区',
      JSON.stringify(v.sheets[0]));
  }

  /* 2. HTML 片段 + 尾部 JSON 混合响应翻页（3 页 7 行） */
  await selectByUrl(popup, 'paged-hybrid');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 3 行'));
  await openReplay(popup);
  await popup.fill('#replayDelay', '50');
  await popup.fill('#replayMax', '10');
  await popup.click('#replayRunBtn');
  await popup.waitForFunction(() => document.getElementById('toast').textContent.includes('已合并 3 页共 7 行'), null, { timeout: 20000 });
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 7 行'), null, { timeout: 8000 });
  const hybridReplay = await popup.evaluate(() => ({
    status: document.getElementById('replayStatus').textContent,
    meta: document.getElementById('previewMeta').textContent
  }));
  check('混合响应（HTML 片段 + 尾部 JSON）翻页合并 3 页 7 行',
    hybridReplay.status.includes('3 页') && hybridReplay.status.includes('7 行') && hybridReplay.meta.includes('共 7 行'),
    JSON.stringify(hybridReplay));

  /* 3. 每页间隔生效（250ms × 2 次等待） → 同时保存 paged 方案：max=3 delay=250 */
  await selectByUrl(popup, 'paged.html');
  await openReplay(popup);
  await popup.fill('#replayDelay', '250');
  await popup.fill('#replayMax', '3');
  const t0 = Date.now();
  await popup.click('#replayRunBtn');
  await waitDone(popup);
  const elapsed = Date.now() - t0;
  const delayInfo = await popup.evaluate(() => ({
    status: document.getElementById('replayStatus').textContent,
    meta: document.getElementById('previewMeta').textContent
  }));
  check('每页间隔生效（2 次等待 250ms，实测 ≥ 450ms）', elapsed >= 450, 'elapsed=' + elapsed + 'ms');
  check('上限 3 页抓满 15 行', delayInfo.status.includes('3 页') && delayInfo.status.includes('15 行') && delayInfo.meta.includes('共 15 行'), JSON.stringify(delayInfo));

  /* 4. 失败重试：flaky 第 2 页首次 500，重试后成功（3 页 10 行） */
  await selectByUrl(popup, 'flaky.html');
  await openReplay(popup);
  await popup.fill('#replayDelay', '50');
  await popup.fill('#replayMax', '10');
  await popup.click('#replayRunBtn');
  await waitDone(popup);
  const flaky = await popup.evaluate(() => ({
    status: document.getElementById('replayStatus').textContent,
    meta: document.getElementById('previewMeta').textContent
  }));
  check('单页失败自动重试后成功（3 页 10 行，无失败页）',
    flaky.status.includes('3 页') && flaky.status.includes('10 行') && !flaky.status.includes('失败') && flaky.meta.includes('共 10 行'),
    JSON.stringify(flaky));

  /* 5. 失败页跳过继续：paged-skip 第 2 页总是 503，抓第 1、3 页（2 页 6 行，失败 1 页） */
  await selectByUrl(popup, 'paged-skip.html');
  await openReplay(popup);
  await popup.fill('#replayDelay', '50');
  await popup.fill('#replayMax', '3');
  await popup.click('#replayRunBtn');
  await waitDone(popup);
  const skip = await popup.evaluate(() => ({
    status: document.getElementById('replayStatus').textContent,
    meta: document.getElementById('previewMeta').textContent,
    firstRow: Array.from(document.querySelectorAll('#previewTable tbody tr')[0].querySelectorAll('td')).map((td) => td.textContent),
    lastRow: Array.from(document.querySelectorAll('#previewTable tbody tr')[5].querySelectorAll('td')).map((td) => td.textContent)
  }));
  check('失败页跳过并继续抓取下一页（2 页 6 行，失败 1 页）',
    skip.status.includes('2 页') && skip.status.includes('6 行') && skip.status.includes('失败 1 页') && skip.meta.includes('共 6 行') && skip.firstRow[0] === '客户 01' && skip.lastRow[0] === '客户 09',
    JSON.stringify(skip));

  /* 6. 整页签名判重：stuck 忽略 page 参数，默认遇到重复页停止 */
  await selectByUrl(popup, 'stuck.html');
  await openReplay(popup);
  await popup.fill('#replayDelay', '30');
  await popup.fill('#replayMax', '4');
  await popup.click('#replayRunBtn');
  await waitDone(popup);
  const stuckStop = await popup.evaluate(() => ({
    status: document.getElementById('replayStatus').textContent,
    meta: document.getElementById('previewMeta').textContent
  }));
  check('重复页自动停止（1 页 2 行，提示内容重复）',
    stuckStop.status.includes('1 页') && stuckStop.status.includes('2 行') && stuckStop.status.includes('重复') && stuckStop.meta.includes('共 2 行'),
    JSON.stringify(stuckStop));

  /* 7. 勾选「重复页也继续」后按页数强制抓取（3 页 6 行） */
  await openReplay(popup);
  await popup.check('#replayForce');
  await popup.fill('#replayMax', '3');
  await popup.click('#replayRunBtn');
  await waitDone(popup);
  const stuckForce = await popup.evaluate(() => ({
    status: document.getElementById('replayStatus').textContent,
    meta: document.getElementById('previewMeta').textContent
  }));
  check('勾选「重复页也继续」后强制抓取 3 页 6 行',
    stuckForce.status.includes('3 页') && stuckForce.status.includes('6 行') && stuckForce.meta.includes('共 6 行'),
    JSON.stringify(stuckForce));

  /* 8. 行筛选按接口记忆 + 面板刷新后恢复 */
  await selectByUrl(popup, 'paged.html');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 15 行'));
  await popup.fill('#rowFilterInput', '停用');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('筛选后 7 / 15 行'), null, { timeout: 5000 });
  await popup.waitForTimeout(700);

  /* 9. 抓取方案已保存（参数 / 起始 / 步长 / 页数 / 每页数量 / 间隔） */
  const stored = await popup.evaluate(async () => {
    const r = await chrome.storage.local.get('jc:prefs:v1');
    return (r && r['jc:prefs:v1']) || {};
  });
  const pagedKey = Object.keys(stored.plans || {}).find((k) => k.endsWith('/api/paged.html'));
  const pagedPlan = pagedKey ? stored.plans[pagedKey] : null;
  const pagedProfile = pagedKey ? stored.profiles[pagedKey] : null;
  check('抓取方案按接口持久保存（page / 起始 1 / 步长 1 / 3 页 / 每页 5 / 间隔 250）',
    !!pagedPlan && pagedPlan.param && pagedPlan.param.key === 'page' && pagedPlan.start === 1 && pagedPlan.step === 1 && pagedPlan.max === 3 && pagedPlan.size === 5 && pagedPlan.delay === 250,
    JSON.stringify(pagedPlan));
  check('行筛选随接口配置持久保存', !!pagedProfile && pagedProfile.rowFilter === '停用', JSON.stringify(pagedProfile && pagedProfile.rowFilter));

  /* 10. 面板刷新后：行筛选自动恢复 + 方案回填 + 「按方案抓取并导出」 */
  await popup.reload();
  await popup.waitForSelector('.group-item', { timeout: 8000 });
  await popup.waitForTimeout(400);
  await selectByUrl(popup, 'paged.html');
  await popup.waitForFunction(() => document.getElementById('rowFilterInput').value === '停用', null, { timeout: 8000 });
  const restoredFilter = await popup.evaluate(() => ({
    meta: document.getElementById('previewMeta').textContent,
    value: document.getElementById('rowFilterInput').value
  }));
  check('面板刷新后行筛选按接口自动恢复（5 行中筛选出 2 行）',
    restoredFilter.value === '停用' && restoredFilter.meta.includes('筛选后 2 / 5 行'),
    JSON.stringify(restoredFilter));

  await openReplay(popup);
  const prefilled = await popup.evaluate(() => ({
    start: document.getElementById('replayStart').value,
    step: document.getElementById('replayStep').value,
    max: document.getElementById('replayMax').value,
    size: document.getElementById('replaySize').value,
    delay: document.getElementById('replayDelay').value,
    planVisible: !document.getElementById('replayPlanBtn').hidden,
    param: document.getElementById('replayParam').selectedOptions[0] ? document.getElementById('replayParam').selectedOptions[0].textContent : '',
    hint: document.getElementById('replayHint').textContent
  }));
  check('重新打开翻页面板自动回填方案并显示「按方案抓取并导出」',
    prefilled.max === '3' && prefilled.delay === '250' && prefilled.start === '1' && prefilled.step === '1' && prefilled.size === '5' &&
    prefilled.param.includes('page') && prefilled.planVisible && prefilled.hint.includes('已载入上次方案'),
    JSON.stringify(prefilled));

  {
    const [dlPlan] = await Promise.all([
      popup.waitForEvent('download', { timeout: 25000 }),
      popup.click('#replayPlanBtn')
    ]);
    const planXlsx = join(artifacts, 'plan-export.xlsx');
    await dlPlan.saveAs(planXlsx);
    await popup.waitForFunction(() => document.getElementById('replayStatus').textContent.includes('3 页'), null, { timeout: 15000 });
    const planRun = await popup.evaluate(() => ({
      status: document.getElementById('replayStatus').textContent,
      meta: document.getElementById('previewMeta').textContent,
      list: document.getElementById('entryList').textContent
    }));
    const v = validateXlsx(planXlsx);
    check('「按方案抓取并导出」一键完成：3 页 15 行、套用行筛选导出 7 行 Excel',
      planRun.status.includes('3 页') && planRun.status.includes('15 行') && planRun.meta.includes('筛选后 7 / 15 行') &&
      v.sheets[0].dataRows === 7 && v.sheets[0].header.join(',') === '客户名称,状态,金额,地区',
      JSON.stringify({ run: planRun, sheet: v.sheets[0] }));
  }

  /* 11. 清除记忆：方案与行筛选一起被清除 */
  await popup.click('#settingsBtn');
  await popup.waitForSelector('#settingsMenu:not([hidden])');
  popup.once('dialog', (d) => d.accept());
  await popup.click('#resetPrefsBtn');
  await popup.waitForTimeout(400);
  const cleared = await popup.evaluate(async () => {
    const r = await chrome.storage.local.get('jc:prefs:v1');
    const p = (r && r['jc:prefs:v1']) || {};
    return { profiles: Object.keys(p.profiles || {}).length, plans: Object.keys(p.plans || {}).length };
  });
  await openReplay(popup);
  const afterReset = await popup.evaluate(() => ({
    max: document.getElementById('replayMax').value,
    delay: document.getElementById('replayDelay').value,
    planHidden: document.getElementById('replayPlanBtn').hidden
  }));
  check('清除记忆后抓取方案与字段配置一并清空，面板恢复默认值',
    cleared.profiles === 0 && cleared.plans === 0 && afterReset.planHidden && afterReset.max === '10' && afterReset.delay === '300',
    JSON.stringify({ cleared, afterReset }));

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
