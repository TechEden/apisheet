/*
 * ApiSheet · v1.6 端到端测试
 * 覆盖：大整数保真、XHR blob/arraybuffer、HttpOnly Cookie、脱敏、cURL/fetch、
 * 列排序/重命名/拖动/列宽记忆、翻页合并（query 与 JSON body）、HAR 导出导入、
 * 站点过滤规则、刷新不丢持久化。
 * 用法：CHROME_PATH=/path/to/chromium node e2e-v16.mjs
 */
import { chromium } from 'playwright-core';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { startServer } from './server.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const extDir = resolve(here, '..');
const root = resolve(here, '..');
const workDir = join(root, '.temp', 'jc-test-v16');
const artifacts = join(workDir, 'artifacts');
mkdirSync(artifacts, { recursive: true });
const profileDir = mkdtempSync(join(tmpdir(), 'jc-profile-v16-'));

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
  if (groupCount) {
    const group = page.locator('.group-item').filter({ hasText: part }).first();
    await group.locator('.group-latest').click();
  } else {
    await page.locator('.entry-item').filter({ hasText: part }).first().click();
  }
  await page.waitForFunction((p) => document.getElementById('dUrl') && document.getElementById('dUrl').textContent.includes(p), part, { timeout: 8000 });
}

async function openSettings(page) {
  if (await page.locator('#settingsMenu').isHidden()) await page.click('#settingsBtn');
}

async function closeSettings(page) {
  if (await page.locator('#settingsMenu').isVisible()) await page.click('body', { position: { x: 5, y: 200 } });
}

async function lastCopied(page) {
  return page.evaluate(() => {
    const arr = window.__copied || [];
    return arr[arr.length - 1] || '';
  });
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
console.log('测试页：' + server.url + '/test-v16.html');

const context = await chromium.launchPersistentContext(profileDir, {
  headless: true,
  executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
  viewport: { width: 900, height: 700 },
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
  await page.goto(server.url + '/test-v16.html', { waitUntil: 'load' });
  await page.waitForFunction(() => {
    const t = document.getElementById('log').textContent;
    return t.includes('bigint') && t.includes('paged') && t.includes('cookie') && t.includes('blob') && t.includes('ab') && t.includes('bodypage') && t.includes('echo');
  }, null, { timeout: 8000 });
  await page.waitForTimeout(500);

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
    const t = tabs.find((x) => (x.url || '').includes('/test-v16.html'));
    return t ? t.id : null;
  });
  await popup.goto('chrome-extension://' + extId + '/src/popup.html?tabId=' + tabId);
  await popup.waitForSelector('.group-item', { timeout: 8000 });
  await popup.waitForFunction(() => document.getElementById('statCount').textContent === '7', null, { timeout: 8000 });

  /* 1. 捕获 */
  const groupCount = await popup.locator('.group-item').count();
  const listText = await popup.locator('#entryList').innerText();
  check('捕获 7 个接口（含大整数 / 分页 / Cookie / blob / arraybuffer / body 分页 / echo）',
    groupCount === 7 && ['bigint.json', 'paged.json', 'cookie.json', 'blob.json', 'ab.json', 'bodypage', 'echo'].every((s) => listText.includes(s)),
    'groups=' + groupCount);
  check('XHR blob 与 arraybuffer 响应被解码捕获', listText.includes('blob.json') && listText.includes('ab.json'));

  /* 2. 大整数保真 */
  await selectByUrl(popup, 'bigint.json');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('2'));
  const bigPreview = await popup.locator('#previewTable').innerText();
  check('预览保留 19 位订单号原值', bigPreview.includes('1234567890123456789') && bigPreview.includes('9007199254740993'), bigPreview.replace(/\s+/g, ' ').slice(0, 140));
  await clickAction(popup, 'copyRawBtn');
  await popup.waitForTimeout(150);
  const rawBig = await lastCopied(popup);
  check('复制完整响应时大整数以字符串保真', rawBig.includes('"orderNo": "1234567890123456789"') && rawBig.includes('"orderNo": "9007199254740993"'), rawBig.slice(0, 160));
  {
    const [dl] = await Promise.all([popup.waitForEvent('download'), popup.click('#exportXlsxBtn')]);
    const bigXlsx = join(artifacts, 'bigint.xlsx');
    await dl.saveAs(bigXlsx);
    const v = validateXlsx(bigXlsx);
    const first = v.sheets[0].first || [];
    check('Excel 中订单号保持完整文本', (first[0] || []).includes('1234567890123456789') && (first[1] || []).includes('9007199254740993'), JSON.stringify(first));
  }

  /* 3. XHR blob / arraybuffer */
  await selectByUrl(popup, 'blob.json');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('2'));
  const blobRows = await popup.locator('#previewTable').innerText();
  check('XHR responseType=blob 的 JSON 可预览', blobRows.includes('blob') && (await popup.textContent('#dSub')).includes('XHR'), (await popup.textContent('#previewMeta')));
  await selectByUrl(popup, 'ab.json');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('2'));
  const abRows = await popup.locator('#previewTable').innerText();
  check('XHR responseType=arraybuffer 的 JSON 可预览', abRows.includes('arraybuffer'), (await popup.textContent('#previewMeta')));

  /* 4. HttpOnly Cookie 注入代码（关闭脱敏以验证 Cookie 实际被附带） */
  await selectByUrl(popup, 'cookie.json');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('2'));
  await openSettings(popup);
  await popup.uncheck('#redactToggle');
  await closeSettings(popup);
  await clickAction(popup, 'pythonBtn');
  await popup.waitForFunction(() => document.getElementById('toast').textContent.includes('Python requests'));
  const pyCookie = await lastCopied(popup);
  check('Python 代码附带 HttpOnly Cookie', pyCookie.includes('jc_sid=httponly123') && pyCookie.includes('import requests'), pyCookie.split('\n').filter((l) => l.includes('cookie')).join(' | ').slice(0, 120));
  await openSettings(popup);
  await popup.check('#redactToggle');
  await closeSettings(popup);

  /* 5. 脱敏 */
  await selectByUrl(popup, '/api/echo');
  await popup.waitForFunction(() => document.getElementById('dUrl').textContent.includes('/api/echo'));
  await clickAction(popup, 'pythonBtn');
  await popup.waitForTimeout(200);
  const pyRedacted = await lastCopied(popup);
  check('默认脱敏：Python 代码不含 Authorization 与密码明文',
    !pyRedacted.includes('topsecret-token') && !pyRedacted.includes('p@ss') && pyRedacted.includes('REDACTED'),
    pyRedacted.split('\n').filter((l) => l.includes('REDACTED')).join(' | ').slice(0, 160));
  await clickAction(popup, 'copyRawBtn');
  await popup.waitForTimeout(200);
  const rawRedacted = await lastCopied(popup);
  check('默认脱敏：复制完整 JSON 时敏感字段被替换', !rawRedacted.includes('p@ss') && rawRedacted.includes('REDACTED:password'), rawRedacted.slice(0, 200));
  await clickAction(popup, 'curlBtn');
  await popup.waitForTimeout(200);
  const curlRedacted = await lastCopied(popup);
  check('cURL 可复制且默认脱敏', curlRedacted.startsWith('curl ') && curlRedacted.includes('-X POST') && !curlRedacted.includes('topsecret-token') && curlRedacted.includes('x-test-header'), curlRedacted.split('\n').slice(0, 3).join(' | ').slice(0, 140));
  await clickAction(popup, 'fetchBtn');
  await popup.waitForTimeout(200);
  const fetchRedacted = await lastCopied(popup);
  check('fetch 代码可复制且默认脱敏', fetchRedacted.includes('await fetch(') && fetchRedacted.includes('"method": "POST"'.replace('"method": ', 'method: ')) && !fetchRedacted.includes('topsecret-token'), fetchRedacted.split('\n').slice(1, 3).join(' | ').slice(0, 140));

  await openSettings(popup);
  await popup.uncheck('#redactToggle');
  await popup.waitForTimeout(150);
  await closeSettings(popup);
  await clickAction(popup, 'pythonBtn');
  await popup.waitForTimeout(200);
  const pyPlain = await lastCopied(popup);
  check('关闭脱敏后代码包含原始凭据', pyPlain.includes('topsecret-token') && pyPlain.includes('p@ss'), pyPlain.split('\n').filter((l) => l.includes('topsecret')).join(' | ').slice(0, 100));
  await openSettings(popup);
  await popup.check('#redactToggle');
  await closeSettings(popup);

  /* 6. 表格体验：排序 / 重命名 / 拖动 / 列宽 */
  await selectByUrl(popup, 'paged.json');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 5 行'));
  const colValues = async (key) => popup.evaluate((k) => {
    const ths = Array.from(document.querySelectorAll('#previewTable th'));
    const idx = ths.findIndex((th) => th.dataset.key === k);
    return Array.from(document.querySelectorAll('#previewTable tbody tr')).map((tr) => tr.children[idx] ? tr.children[idx].textContent : '');
  }, key);
  await popup.click('#previewTable th[data-key="amount"]');
  await popup.waitForTimeout(350);
  let vals = await colValues('amount');
  const ascOk = vals[0] === '10.5' && vals[vals.length - 1] === '52.5';
  const ascClass = await popup.locator('#previewTable th[data-key="amount"]').evaluate((el) => el.classList.contains('sort-asc'));
  check('点击列头升序排序', ascOk && ascClass, vals.join(','));
  await popup.click('#previewTable th[data-key="amount"]');
  await popup.waitForTimeout(350);
  vals = await colValues('amount');
  check('再次点击降序排序', vals[0] === '52.5' && vals[vals.length - 1] === '10.5', vals.join(','));
  await popup.click('#previewTable th[data-key="amount"]');
  await popup.waitForTimeout(350);
  check('第三次点击取消排序', (await popup.locator('#previewTable th[data-key="amount"]').evaluate((el) => el.classList.contains('sort-asc') || el.classList.contains('sort-desc'))) === false);

  popup.once('dialog', (d) => d.accept('金额'));
  await popup.dblclick('#previewTable th[data-key="amount"]');
  await popup.waitForFunction(() => document.querySelector('#previewTable th[data-key="amount"]').textContent.includes('金额'), null, { timeout: 8000 });
  const renamedHeader = await popup.locator('#previewTable th[data-key="amount"]').innerText();
  const renamedChip = await popup.locator('.chip[data-key="amount"] .txt').innerText();
  check('双击表头重命名列（表头与列标签同步）', renamedHeader.includes('金额') && renamedChip.includes('金额'), renamedHeader + ' / ' + renamedChip);

  await popup.evaluate(() => {
    const src = document.querySelector('.chip[data-key="amount"]');
    const dst = document.querySelector('.chip[data-key="id"]');
    const dt = new DataTransfer();
    src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
    dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    src.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
  });
  await popup.waitForTimeout(200);
  const orderAfterDrag = await popup.evaluate(() => Array.from(document.querySelectorAll('#previewTable th')).map((th) => th.dataset.key));
  check('拖动列标签调整列顺序', orderAfterDrag[0] === 'amount' && orderAfterDrag[1] === 'id', orderAfterDrag.join(','));

  const thBox = await popup.locator('#previewTable th[data-key="name"]').boundingBox();
  const beforeW = thBox.width;
  await popup.mouse.move(thBox.x + thBox.width - 3, thBox.y + thBox.height / 2);
  await popup.mouse.down();
  await popup.mouse.move(thBox.x + thBox.width + 60, thBox.y + thBox.height / 2, { steps: 4 });
  await popup.mouse.up();
  await popup.waitForTimeout(200);
  const afterW = (await popup.locator('#previewTable th[data-key="name"]').boundingBox()).width;
  const colW = await popup.evaluate(() => {
    const ths = Array.from(document.querySelectorAll('#previewTable th'));
    const idx = ths.findIndex((th) => th.dataset.key === 'name');
    const col = document.querySelector('#previewTable colgroup col:nth-child(' + (idx + 1) + ')');
    return col ? parseFloat(col.style.width) : 0;
  });
  check('拖动表头右边缘调整列宽并记忆', afterW > beforeW + 30 && colW > 0, beforeW.toFixed(0) + ' -> ' + afterW.toFixed(0) + 'px, col=' + colW);

  await popup.reload();
  await popup.waitForSelector('.group-item', { timeout: 8000 });
  await selectByUrl(popup, 'paged.json');
  await popup.waitForFunction(() => document.querySelector('#previewTable th[data-key="amount"]'));
  const persisted = await popup.evaluate(() => ({
    keys: Array.from(document.querySelectorAll('#previewTable th')).map((th) => th.dataset.key),
    amountText: document.querySelector('#previewTable th[data-key="amount"]').textContent,
    colW: (() => {
      const ths = Array.from(document.querySelectorAll('#previewTable th'));
      const idx = ths.findIndex((th) => th.dataset.key === 'name');
      const col = document.querySelector('#previewTable colgroup col:nth-child(' + (idx + 1) + ')');
      return col ? parseFloat(col.style.width) : 0;
    })()
  }));
  check('列顺序 / 别名 / 列宽跨面板刷新记忆', persisted.keys[0] === 'amount' && persisted.amountText.includes('金额') && persisted.colW > 0, JSON.stringify(persisted));

  /* 7. 翻页抓取（URL query 分页） */
  await popup.click('#replayBtn');
  await popup.waitForSelector('#replayPanel:not([hidden])');
  const opts = await popup.locator('#replayParam option').allInnerTexts();
  const defParam = await popup.evaluate(() => {
    const s = document.getElementById('replayParam');
    return s.selectedOptions[0] ? s.selectedOptions[0].textContent : '';
  });
  check('自动识别 URL 分页参数 page 为默认项，size 归为每页数量（不当作页码）',
    defParam.includes('URL page') && defParam.includes('页码') &&
    opts.some((o) => o.includes('URL size') && o.includes('每页')),
    'default=' + defParam + ' | ' + opts.join(' | '));
  await popup.fill('#replayMax', '10');
  await popup.click('#replayRunBtn');
  await popup.waitForFunction(() => document.getElementById('toast').textContent.includes('已合并 5 页共 23 行'), null, { timeout: 15000 });
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 23 行'));
  const replayStatus = await popup.textContent('#replayStatus');
  const replayList = await popup.locator('#entryList').innerText();
  check('翻页抓取自动合并 5 页 23 行并生成合并条目', (await popup.textContent('#previewMeta')).includes('共 23 行') && replayList.includes('合并 5 页') && replayStatus.includes('5 页'), replayStatus);
  {
    const [dl] = await Promise.all([popup.waitForEvent('download'), popup.click('#exportXlsxBtn')]);
    const pagedXlsx = join(artifacts, 'paged-merged.xlsx');
    await dl.saveAs(pagedXlsx);
    const v = validateXlsx(pagedXlsx);
    check('合并后的表可导出 Excel（23 行）', v.sheets[0].dataRows === 23, JSON.stringify({ rows: v.sheets[0].dataRows, header: v.sheets[0].header }));
  }

  /* 8. 翻页抓取（POST JSON body 分页） */
  await selectByUrl(popup, '/api/bodypage');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 4 行'));
  await popup.click('#replayBtn');
  await popup.waitForSelector('#replayPanel:not([hidden])');
  const opts2 = await popup.locator('#replayParam option').allInnerTexts();
  await popup.fill('#replayMax', '10');
  await popup.click('#replayRunBtn');
  await popup.waitForFunction(() => document.getElementById('toast').textContent.includes('已合并 3 页共 10 行'), null, { timeout: 15000 });
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 10 行'));
  check('POST JSON 体分页参数自动递增合并（3 页 10 行）', opts2.some((o) => o.includes('JSON 体 page')) && (await popup.textContent('#previewMeta')).includes('共 10 行'), opts2.join(' | '));

  /* 9. HAR 导出 / 导入 */
  await openSettings(popup);
  const [dlHar] = await Promise.all([popup.waitForEvent('download'), popup.click('#exportHarBtn')]);
  const harPath = join(artifacts, 'capture.har');
  await dlHar.saveAs(harPath);
  const har = JSON.parse(readFileSync(harPath, 'utf8'));
  const harText = JSON.stringify(har);
  check('导出 HAR 1.2 且包含全部捕获与响应内容',
    har.log && har.log.version === '1.2' && har.log.entries.length >= 9 && har.log.entries.every((e) => e.response && e.response.content && typeof e.response.content.text === 'string'),
    'entries=' + (har.log ? har.log.entries.length : 0));
  check('HAR 导出遵循脱敏开关（不含原始凭据）', !harText.includes('topsecret-token') && !harText.includes('jc_sid=httponly123'), harText.includes('REDACTED') ? '含 REDACTED' : '');

  const statBeforeImport = Number(await popup.textContent('#statCount'));
  await popup.setInputFiles('#harFileInput', harPath);
  await popup.waitForFunction((n) => Number(document.getElementById('statCount').textContent) > n, statBeforeImport, { timeout: 8000 });
  await popup.waitForTimeout(300);
  const statAfterImport = Number(await popup.textContent('#statCount'));
  const listAfterImport = await popup.locator('#entryList').innerText();
  check('导入 HAR 后生成可浏览的本地条目', statAfterImport > statBeforeImport && listAfterImport.includes('HAR') && (await popup.locator('#previewTable tbody tr').count()) > 0, statBeforeImport + ' -> ' + statAfterImport);

  /* 10. 站点过滤规则（正则，按站点保存） */
  await openSettings(popup);
  await popup.fill('#ruleInclude', 'paged|bigint');
  await popup.waitForTimeout(400);
  await closeSettings(popup);
  await popup.waitForTimeout(200);
  const ruleGroups1 = await popup.locator('.group-item').allInnerTexts();
  check('包含正则过滤：只保留匹配接口', ruleGroups1.length === 2 && ruleGroups1.every((t) => /paged\.json|bigint\.json/.test(t)), 'groups=' + ruleGroups1.length + ' ' + ruleGroups1.map((t) => t.replace(/\s+/g, ' ').slice(0, 30)).join(' | '));
  await openSettings(popup);
  await popup.fill('#ruleExclude', 'bigint');
  await popup.waitForTimeout(400);
  await closeSettings(popup);
  const ruleGroups2 = await popup.locator('.group-item').allInnerTexts();
  check('排除正则过滤：排除 bigint 后只剩 paged', ruleGroups2.length === 1 && ruleGroups2[0].includes('paged.json'), 'groups=' + ruleGroups2.length);
  await popup.reload();
  await popup.waitForSelector('.group-item', { timeout: 8000 });
  await popup.waitForTimeout(400);
  const ruleGroups3 = await popup.locator('.group-item').allInnerTexts();
  check('过滤规则按站点持久保存（面板刷新后仍生效）', ruleGroups3.length === 1 && ruleGroups3[0].includes('paged.json'), 'groups=' + ruleGroups3.length);
  await openSettings(popup);
  const savedInc = await popup.inputValue('#ruleInclude');
  const savedExc = await popup.inputValue('#ruleExclude');
  await popup.click('#ruleClearBtn');
  await popup.waitForTimeout(300);
  await closeSettings(popup);
  const ruleGroups4 = await popup.locator('.group-item').count();
  check('规则输入框恢复已保存的值且可一键清除', savedInc === 'paged|bigint' && savedExc === 'bigint' && ruleGroups4 >= 7, savedInc + ' / ' + savedExc + ' / groups=' + ruleGroups4);

  /* 11. 刷新不丢（IndexedDB 持久化） */
  await openSettings(popup);
  await popup.check('#persistToggle');
  await popup.waitForTimeout(400);
  await closeSettings(popup);
  await page.click('#onceBtn');
  await popup.waitForFunction(() => Array.from(document.querySelectorAll('.group-item')).some((g) => g.textContent.includes('once.json')), null, { timeout: 8000 });
  await popup.waitForTimeout(500);
  const statBeforeReload = Number(await popup.textContent('#statCount'));
  await page.reload({ waitUntil: 'load' });
  await page.waitForTimeout(600);
  await popup.waitForFunction((n) => Number(document.getElementById('statCount').textContent) >= n, statBeforeReload, { timeout: 10000 });
  await popup.waitForTimeout(600);
  const afterReloadText = await popup.locator('#entryList').innerText();
  const statAfterReload = Number(await popup.textContent('#statCount'));
  check('开启刷新不丢后，页面刷新仍恢复刷新前捕获的接口', afterReloadText.includes('once.json') && statAfterReload >= statBeforeReload, 'before=' + statBeforeReload + ' after=' + statAfterReload);

  await openSettings(popup);
  await popup.uncheck('#persistToggle');
  await popup.waitForTimeout(400);
  await closeSettings(popup);
  await page.reload({ waitUntil: 'load' });
  await page.waitForTimeout(1000);
  await popup.waitForTimeout(1800);
  const afterClearText = await popup.locator('#entryList').innerText();
  check('关闭刷新不丢后清除持久化数据，刷新不再恢复', !afterClearText.includes('once.json'), afterClearText.replace(/\s+/g, ' ').slice(0, 120));

  console.log('\n结果：' + results.filter((r) => r.ok).length + ' / ' + results.length + ' 通过');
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
