/*
 * ApiSheet · 1.16.0 从表格批量导入查询条件 端到端测试
 * 覆盖：
 *   1) 改参数重发面板新增「从表格导入」入口，弹窗初始状态与按钮禁用
 *   2) 粘贴多列 TSV（含表头）：自动把表头对应到参数、预览、去重、空行提示
 *   3) 应用后：面板切换为「已导入表格」卡片、手填区隐藏、实时预览按第一行示例、按钮文案
 *   4) 逐行发送并合并：来源列带上映射参数、无数据不报错、重复行只发一次、列表标注「表格批量」
 *   5) 「改回手填」恢复原来的手动改参数面板
 *   6) 只贴一列值：自动识别为值列表（不把第一行当表头）、自动对应到当前选中的参数、批量查询
 *   7) 选择 .csv 文件（表头顺序与参数不同也能按表头自动对应）
 *   8) 选择 .xlsx 文件（多工作表可选、数值列解析、按行查询）
 * 用法：CHROME_PATH=/path/to/chromium node e2e-v116.mjs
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
const workDir = join(root, '.temp', 'jc-test-v116');
mkdirSync(workDir, { recursive: true });
const profileDir = mkdtempSync(join(tmpdir(), 'jc-profile-v116-'));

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

async function openReplay(page) {
  if (await page.locator('#replayPanel').isHidden()) await page.click('#replayBtn');
  await page.waitForSelector('#replayPanel:not([hidden])', { timeout: 5000 });
  await page.waitForTimeout(150);
}

async function previewCells(page) {
  return page.evaluate(() => ({
    chips: Array.from(document.querySelectorAll('.chip .txt')).map((x) => x.textContent),
    rows: Array.from(document.querySelectorAll('#previewTable tbody tr')).slice(0, 8).map((tr) => Array.from(tr.querySelectorAll('td')).map((td) => td.textContent)),
    meta: document.getElementById('previewMeta').textContent
  }));
}

async function importState(page) {
  return page.evaluate(() => {
    const o = document.getElementById('importOverlay');
    const mapping = {};
    document.querySelectorAll('#importMapList .imp-col').forEach((sel) => {
      const key = sel.getAttribute('data-param');
      const opt = sel.options[sel.selectedIndex];
      mapping[key] = sel.value === '' ? '' : (opt ? opt.textContent : '');
    });
    return {
      overlayHidden: o.hidden,
      applyDisabled: document.getElementById('importApplyBtn').disabled,
      previewInfo: document.getElementById('importPreviewInfo').textContent,
      foot: document.getElementById('importFootInfo').textContent,
      headerChecked: document.getElementById('importHeader').checked,
      fileInfo: document.getElementById('importFileInfo').textContent,
      mapping: mapping,
      sheetHidden: document.getElementById('importSheet').hidden,
      sheetOptions: Array.from(document.getElementById('importSheet').options).map((x) => x.textContent),
      mapEmpty: (document.querySelector('#importMapList .imp-empty') || {}).textContent || ''
    };
  });
}

async function clearTableIfAny(page) {
  const visible = await page.evaluate(() => {
    const card = document.getElementById('replayTableCard');
    return card && !card.hidden;
  });
  if (visible) {
    await page.click('#replayTableClearBtn');
    await page.waitForFunction(() => document.getElementById('replayTableCard').hidden === true, null, POLL);
  }
}

const server = await startServer(0);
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
  await page.goto(server.url + '/test.html', { waitUntil: 'load' });
  await page.waitForTimeout(1200);
  /* 触发多参数接口：svc / region / limitCount 都在表单体里 */
  await page.evaluate(() => {
    const body = new URLSearchParams({ svc: 'SVC-1001', region: '华北', limitCount: '2' }).toString();
    return fetch('/api/search-multi', {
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
    const t = tabs.find((x) => (x.url || '').includes('/test.html'));
    return t ? t.id : null;
  });
  await popup.goto('chrome-extension://' + extId + '/src/popup.html?tabId=' + tabId);
  await popup.waitForSelector('.group-item', { timeout: 8000 });
  await popup.waitForFunction(() => document.getElementById('entryList').textContent.includes('search-multi'), null, POLL);

  await selectByUrl(popup, 'search-multi');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 2 行'), null, POLL);
  await openReplay(popup);

  /* 1. 入口按钮 + 弹窗初始状态 */
  const entry = await popup.evaluate(() => ({
    importBtn: (document.getElementById('replayImportBtn') || {}).textContent || '',
    importBtnVisible: !!document.getElementById('replayImportBtn') && !document.getElementById('replayImportBtn').hidden,
    cardHidden: document.getElementById('replayTableCard').hidden
  }));
  await popup.click('#replayImportBtn');
  await popup.waitForSelector('#importOverlay:not([hidden])', { timeout: 4000 });
  const init = await importState(popup);
  check('改参数重发面板有「从表格导入」入口，点开弹窗默认无数据、应用按钮禁用、给出映射区占位提示',
    entry.importBtn.trim() === '从表格导入' && entry.importBtnVisible && entry.cardHidden &&
    init.overlayHidden === false && init.applyDisabled === true && init.previewInfo.includes('还没有数据') &&
    init.mapEmpty.includes('粘贴表格或选择文件') && init.headerChecked === true,
    JSON.stringify({ entry, init: { previewInfo: init.previewInfo, mapEmpty: init.mapEmpty.slice(0, 30), applyDisabled: init.applyDisabled } }));

  /* 2. 粘贴多列 TSV（带表头）+ 重复行 */
  const tsv = ['svc\tregion\tlimitCount', 'SVC-2002\t华东\t2', 'SVC-3003\t华南\t3', 'SVC-2001\t华北\t1', 'SVC-2002\t华东\t2'].join('\n');
  await popup.fill('#importPaste', tsv);
  await popup.waitForTimeout(250);
  const pasted = await importState(popup);
  check('粘贴多列 TSV 后自动把表头对应到参数（svc / region / limitCount），预览 3 列 × 4 行，重复行提示已合并',
    pasted.overlayHidden === false && pasted.applyDisabled === false &&
    pasted.previewInfo.includes('共 3 列 × 4 行数据') &&
    pasted.fileInfo.includes('粘贴') &&
    pasted.mapping['form:svc'].includes('列 A：svc') &&
    pasted.mapping['form:region'].includes('列 B：region') &&
    pasted.mapping['form:limitCount'].includes('列 C：limitCount') &&
    pasted.foot.includes('将发送 3 行') && pasted.foot.includes('重复 1 行已合并'),
    JSON.stringify({ previewInfo: pasted.previewInfo, foot: pasted.foot, mapping: pasted.mapping }));

  /* 2.1 取消勾选「第一行是表头」：表头变成数据行，自动映射清空，需手动对应 */
  await popup.uncheck('#importHeader');
  await popup.waitForTimeout(200);
  const noHeader = await importState(popup);
  check('取消勾选「第一行是表头」后变成 5 行数据、自动对应清空（选项变为列 A/B/C）',
    noHeader.previewInfo.includes('共 3 列 × 5 行数据') && noHeader.mapping['form:svc'] === '' &&
    noHeader.applyDisabled === true && noHeader.foot.includes('请至少给一个参数选择表格列'),
    JSON.stringify({ previewInfo: noHeader.previewInfo, foot: noHeader.foot, mapping: noHeader.mapping }));
  await popup.check('#importHeader');
  await popup.waitForTimeout(200);

  /* 2.2 手动把 limitCount 改成「不使用」后：只发送 svc + region 两列条件（原始 limitCount 保持不变） */
  await popup.evaluate(() => {
    const sel = document.querySelector('#importMapList .imp-col[data-param="form:limitCount"]');
    const opt = Array.from(sel.options).find((o) => o.value === '');
    sel.value = opt ? opt.value : '';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await popup.waitForTimeout(150);
  const unmapped = await importState(popup);
  check('手动把某个参数改为「不使用」后，映射与提示同步更新',
    unmapped.mapping['form:limitCount'] === '' && unmapped.mapping['form:svc'].includes('svc') &&
    unmapped.foot.includes('将发送 3 行'),
    JSON.stringify({ mapping: unmapped.mapping, foot: unmapped.foot }));
  /* 恢复 limitCount → limitCount 列 */
  await popup.evaluate(() => {
    const sel = document.querySelector('#importMapList .imp-col[data-param="form:limitCount"]');
    const opt = Array.from(sel.options).find((o) => o.value === '2');
    sel.value = opt ? opt.value : '';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await popup.waitForTimeout(150);

  /* 3. 应用映射：回到重发面板，切换成「已导入表格」卡片 */
  await popup.click('#importApplyBtn');
  await popup.waitForFunction(() => document.getElementById('importOverlay').hidden === true, null, POLL);
  await popup.waitForTimeout(200);
  const applied = await popup.evaluate(() => ({
    overlayHidden: document.getElementById('importOverlay').hidden,
    cardHidden: document.getElementById('replayTableCard').hidden,
    paramSecHidden: document.getElementById('replayParamSec').hidden,
    info: document.getElementById('replayTableInfo').textContent,
    map: document.getElementById('replayTableMap').textContent,
    diff: document.getElementById('replayDiff').textContent,
    to: document.getElementById('replayTo').textContent,
    runLabel: document.getElementById('replayRunBtn').textContent.trim(),
    startDisabled: document.getElementById('replayStart').disabled
  }));
  check('应用后回到重发面板：显示已导入表格卡片、隐藏手填参数区、按第一行示例预览、按钮为「按表格批量查询 3 行并合并」',
    applied.overlayHidden === true && applied.cardHidden === false && applied.paramSecHidden === true &&
    applied.info.includes('粘贴的表格') && applied.info.includes('表格 4 行') && applied.info.includes('将发送 3 行') &&
    applied.map.includes('svc') && applied.map.includes('limitCount') &&
    applied.diff.includes('按表格逐行发送 3 组条件') && applied.diff.includes('svc') &&
    applied.to.includes('svc=SVC-2002') && applied.to.includes('region=%E5%8D%8E%E4%B8%9C') && applied.to.includes('limitCount=2') &&
    applied.runLabel === '按表格批量查询 3 行并合并' && applied.startDisabled === true,
    JSON.stringify(applied).slice(0, 400));

  /* 4. 逐行发送并合并：SVC-2002 给 2 行、SVC-3003 给 3 行、SVC-2001 无数据、重复的 SVC-2002 只发一次 → 5 行 */
  await popup.fill('#replayDelay', '20');
  await popup.click('#replayRunBtn');
  await popup.waitForFunction(() => {
    const t = document.getElementById('replayStatus').textContent;
    return t.includes('完成') && t.includes('表格 3 行条件');
  }, null, POLL);
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 5 行'), null, POLL);
  await popup.waitForTimeout(250);
  const runRes = await previewCells(popup);
  const runExtra = await popup.evaluate(() => ({
    status: document.getElementById('replayStatus').textContent,
    list: document.getElementById('entryList').textContent,
    toast: document.getElementById('toast').textContent
  }));
  check('按表格逐行发送并合并：3 组条件（1 组无数据）共 5 行，来源列带 svc / region / limitCount，列表标注「表格批量 3 行」',
    runRes.chips.join(',') === 'svc,region,limitCount,区域,服务,序号,备注' &&
    runRes.rows.length === 5 && runRes.meta.includes('共 5 行') &&
    runRes.rows[0][0] === 'SVC-2002' && runRes.rows[0][1] === '华东' && runRes.rows[0][2] === '2' &&
    runRes.rows[0][4] === 'SVC-2002' && runRes.rows[0][6].includes('华东 / SVC-2002 / 第 1 条') &&
    runRes.rows[2][0] === 'SVC-3003' && runRes.rows[2][1] === '华南' && runRes.rows[2][2] === '3' &&
    runRes.rows[4][0] === 'SVC-3003' &&
    runExtra.status.includes('完成：表格 3 行条件 → 2 行有数据，共 5 行') && runExtra.status.includes('无数据 1 行') &&
    runExtra.list.includes('表格批量 3 行') && runExtra.toast.includes('已合并表格 3 行条件') && runExtra.toast.includes('无数据 1 行'),
    JSON.stringify({ chips: runRes.chips, meta: runRes.meta, rows: runRes.rows.slice(0, 3), status: runExtra.status, list: runExtra.list.slice(-80), toast: runExtra.toast }).slice(0, 420));

  /* 5. 改回手填 */
  await popup.click('#replayTableClearBtn');
  await popup.waitForFunction(() => document.getElementById('replayTableCard').hidden === true, null, POLL);
  await popup.waitForTimeout(200);
  const cleared = await popup.evaluate(() => ({
    cardHidden: document.getElementById('replayTableCard').hidden,
    paramSecHidden: document.getElementById('replayParamSec').hidden,
    diff: document.getElementById('replayDiff').textContent,
    runLabel: document.getElementById('replayRunBtn').textContent.trim(),
    startDisabled: document.getElementById('replayStart').disabled
  }));
  check('点「改回手填」后恢复手动改参数面板（参数区显示、预览回到手动模式）',
    cleared.cardHidden === true && cleared.paramSecHidden === false &&
    !cleared.diff.includes('按表格逐行发送') && cleared.diff.includes('svc') &&
    cleared.runLabel !== '按表格批量查询 3 行并合并',
    JSON.stringify(cleared).slice(0, 240));

  /* 6. 只贴一列值：自动识别为纯值列表（不把第一行当表头），自动对应到当前选中的参数 svc */
  await popup.click('#replayImportBtn');
  await popup.waitForSelector('#importOverlay:not([hidden])', { timeout: 4000 });
  await popup.fill('#importPaste', 'SVC-1001\nSVC-2002');
  await popup.waitForTimeout(250);
  const single = await importState(popup);
  check('只贴一列值：自动取消「第一行是表头」，2 行都是数据，自动对应到当前选中的参数 svc',
    single.headerChecked === false && single.previewInfo.includes('共 1 列 × 2 行数据') &&
    single.mapping['form:svc'].includes('列 A') && single.mapping['form:region'] === '' &&
    single.foot.includes('将发送 2 行') && single.applyDisabled === false,
    JSON.stringify({ headerChecked: single.headerChecked, previewInfo: single.previewInfo, mapping: single.mapping, foot: single.foot }));
  await popup.click('#importApplyBtn');
  await popup.waitForFunction(() => document.getElementById('importOverlay').hidden === true, null, POLL);
  await popup.waitForTimeout(200);
  const singleLabel = (await popup.textContent('#replayRunBtn')).trim();
  await popup.fill('#replayDelay', '20');
  await popup.click('#replayRunBtn');
  await popup.waitForFunction(() => {
    const t = document.getElementById('replayStatus').textContent;
    return t.includes('完成') && t.includes('表格 2 行条件');
  }, null, POLL);
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 4 行'), null, POLL);
  await popup.waitForTimeout(250);
  const singleRes = await previewCells(popup);
  check('单列值列表逐行查询：2 行条件（limitCount 保持原值 2）各返回 2 行，共 4 行，带 svc 来源列',
    singleLabel === '按表格批量查询 2 行并合并' &&
    singleRes.chips.join(',') === 'svc,区域,服务,序号,备注' &&
    singleRes.rows.length === 4 && singleRes.meta.includes('共 4 行') &&
    singleRes.rows.every((r) => r[0].startsWith('SVC-')),
    JSON.stringify({ singleLabel, chips: singleRes.chips, meta: singleRes.meta, first: singleRes.rows[0] }));

  /* 7. CSV 文件：表头顺序与参数顺序不同（region,svc），按表头自动对应 */
  await clearTableIfAny(popup);
  const csvPath = join(workDir, 'conds.csv');
  writeFileSync(csvPath, 'region,svc\n华东,SVC-1001\n华南,SVC-2002\n', 'utf8');
  await popup.click('#replayImportBtn');
  await popup.waitForSelector('#importOverlay:not([hidden])', { timeout: 4000 });
  await popup.setInputFiles('#importFileInput', csvPath);
  await popup.waitForFunction(() => document.getElementById('importFileInfo').textContent.includes('conds.csv'), null, POLL);
  await popup.waitForTimeout(200);
  const csvSt = await importState(popup);
  const csvMap = await popup.evaluate(() => {
    const o = {};
    document.querySelectorAll('#importMapList .imp-col').forEach((sel) => {
      o[sel.getAttribute('data-param')] = sel.value;
    });
    return o;
  });
  check('选择 CSV 文件：按表头把 region→第 1 列、svc→第 2 列自动对应（与参数顺序无关）',
    csvSt.previewInfo.includes('共 2 列 × 2 行数据') && csvSt.fileInfo.includes('conds.csv') &&
    csvMap['form:region'] === '0' && csvMap['form:svc'] === '1' && csvMap['form:limitCount'] === '' &&
    csvSt.foot.includes('将发送 2 行'),
    JSON.stringify({ previewInfo: csvSt.previewInfo, csvMap, foot: csvSt.foot }));
  await popup.click('#importApplyBtn');
  await popup.waitForFunction(() => document.getElementById('importOverlay').hidden === true, null, POLL);
  await popup.waitForTimeout(200);
  const csvTo = await popup.textContent('#replayTo');
  await popup.fill('#replayDelay', '20');
  await popup.click('#replayRunBtn');
  await popup.waitForFunction(() => {
    const t = document.getElementById('replayStatus').textContent;
    return t.includes('完成') && t.includes('表格 2 行条件') &&
      document.getElementById('previewMeta').textContent.includes('共 4 行') &&
      document.getElementById('previewTable').textContent.includes('华南');
  }, null, POLL);
  await popup.waitForTimeout(250);
  const csvRes = await previewCells(popup);
  check('CSV 导入后按行查询并合并：2 行条件（limitCount 未对应，保持原值 2）共 4 行结果，来源列为 svc 与 region',
    csvTo.includes('region=%E5%8D%8E%E4%B8%9C') && csvTo.includes('svc=SVC-1001') &&
    csvRes.chips.join(',') === 'svc,region,区域,服务,序号,备注' &&
    csvRes.rows.length === 4 && csvRes.rows[0][0] === 'SVC-1001' && csvRes.rows[0][1] === '华东' && csvRes.rows[2][0] === 'SVC-2002',
    JSON.stringify({ csvTo: csvTo.slice(0, 140), chips: csvRes.chips, meta: csvRes.meta }).slice(0, 300));

  /* 8. XLSX 文件：在弹窗页用内置写出器生成多工作表 xlsx，再作为文件导入 */
  await clearTableIfAny(popup);
  const b64 = await popup.evaluate(async () => {
    const bytes = await JCXlsx.buildWorkbookAsync([
      { name: '查询条件', columns: ['svc', 'region', 'limitCount'], rows: [['SVC-3003', '华中', 2], ['SVC-2002', '西南', 1]] },
      { name: '空表', columns: ['a'], rows: [] }
    ]);
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s);
  });
  const xlsxPath = join(workDir, 'conds.xlsx');
  writeFileSync(xlsxPath, Buffer.from(b64, 'base64'));
  await popup.click('#replayImportBtn');
  await popup.waitForSelector('#importOverlay:not([hidden])', { timeout: 4000 });
  await popup.setInputFiles('#importFileInput', xlsxPath);
  await popup.waitForFunction(() => document.getElementById('importFileInfo').textContent.includes('conds.xlsx'), null, POLL);
  await popup.waitForTimeout(250);
  const xlsxSt = await importState(popup);
  const xlsxMap = await popup.evaluate(() => {
    const o = {};
    document.querySelectorAll('#importMapList .imp-col').forEach((sel) => {
      o[sel.getAttribute('data-param')] = sel.value;
    });
    const rows = Array.from(document.querySelectorAll('#importPreview tbody tr')).map((tr) => Array.from(tr.querySelectorAll('td')).map((td) => td.textContent));
    return { map: o, rows, headerOpts: Array.from(document.querySelectorAll('#importMapList .imp-col[data-param="form:svc"] option')).map((x) => x.textContent) };
  });
  check('选择 XLSX 文件：读取工作表（多表可切换）、解析数值列、表头自动对应三个参数，预览 3 列 × 2 行',
    xlsxSt.previewInfo.includes('共 3 列 × 2 行数据') && xlsxSt.sheetHidden === false &&
    xlsxSt.sheetOptions.length === 2 && xlsxSt.sheetOptions[0].includes('查询条件') && xlsxSt.sheetOptions[1].includes('空表') &&
    xlsxMap.map['form:svc'] === '0' && xlsxMap.map['form:region'] === '1' && xlsxMap.map['form:limitCount'] === '2' &&
    xlsxMap.rows.length === 2 && xlsxMap.rows[0][1] === 'SVC-3003' && xlsxMap.rows[0][2] === '华中' && xlsxMap.rows[0][3] === '2' &&
    xlsxMap.rows[1][3] === '1',
    JSON.stringify({ previewInfo: xlsxSt.previewInfo, sheetOptions: xlsxSt.sheetOptions, xlsxMap }).slice(0, 360));
  await popup.click('#importApplyBtn');
  await popup.waitForFunction(() => document.getElementById('importOverlay').hidden === true, null, POLL);
  await popup.waitForTimeout(200);
  await popup.fill('#replayDelay', '20');
  await popup.click('#replayRunBtn');
  await popup.waitForFunction(() => {
    const t = document.getElementById('replayStatus').textContent;
    return t.includes('完成') && t.includes('表格 2 行条件') &&
      document.getElementById('previewMeta').textContent.includes('共 3 行') &&
      document.getElementById('previewTable').textContent.includes('西南');
  }, null, POLL);
  await popup.waitForTimeout(250);
  const xlsxRes = await previewCells(popup);
  check('XLSX 导入后按行查询并合并：SVC-3003（limitCount=2）+ SVC-2002（limitCount=1）→ 3 行',
    xlsxRes.chips.join(',') === 'svc,region,limitCount,区域,服务,序号,备注' &&
    xlsxRes.rows.length === 3 && xlsxRes.rows[0][0] === 'SVC-3003' && xlsxRes.rows[0][3] === '华中' &&
    xlsxRes.rows[2][0] === 'SVC-2002' && xlsxRes.rows[2][3] === '西南',
    JSON.stringify({ chips: xlsxRes.chips, rows: xlsxRes.rows }).slice(0, 360));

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
