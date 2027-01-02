/*
 * ApiSheet · 主表「全部展开」端到端测试
 * 覆盖：主表工具栏按钮（更多右侧）、类似 pandas json_normalize 的展开（嵌套对象 → 父键.子键 列，
 *       对象数组 → 每项一行）、复制表格 TSV、再点恢复原表、JSON 字符串 payload 多层嵌套、切换接口后重置。
 * 用法：CHROME_PATH=/path/to/chromium node e2e-flatten.mjs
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
const workDir = join(root, '.temp', 'jc-test-flatten');
mkdirSync(workDir, { recursive: true });
const profileDir = mkdtempSync(join(tmpdir(), 'jc-profile-flatten-'));

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail });
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (detail ? '  — ' + detail : ''));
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

  await popup.locator('.group-item').filter({ hasText: 'nested.json' }).first().locator('.group-latest').click();
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 2 行'), null, { timeout: 8000 });
  await popup.waitForTimeout(300);

  /* 1. 按钮位置与初始状态：在「更多」右侧，未按下，文案「全部展开」 */
  const btn = await popup.evaluate(() => {
    const b = document.getElementById('flattenBtn');
    const kids = Array.from(document.querySelectorAll('.head-actions > *'));
    return {
      exists: !!b,
      hidden: b ? b.hidden : null,
      text: b ? b.textContent.trim() : '',
      pressed: b ? b.getAttribute('aria-pressed') : '',
      active: b ? b.classList.contains('active') : null,
      tip: b ? b.getAttribute('data-tip') : '',
      order: kids.map((x) => x.id || x.className),
      index: kids.indexOf(b)
    };
  });
  check('主表工具栏在「更多」右侧出现「全部展开」按钮（初始未按下）',
    btn.exists && btn.hidden === false && btn.text === '全部展开' && btn.pressed === 'false' &&
    btn.active === false && btn.tip.includes('json_normalize') &&
    btn.index === btn.order.length - 1 && btn.order[btn.index - 1] === 'moreMenu',
    JSON.stringify(btn));

  /* 2. 点击「全部展开」：嵌套对象 → 点路径列，对象数组 detail.items → 每项一行 */
  const before = await popup.evaluate(() => ({
    headers: Array.from(document.querySelectorAll('#previewTable thead th')).map((x) => x.textContent),
    rows: document.querySelectorAll('#previewTable tbody tr').length
  }));
  check('展开前是原表（6 列 / 2 行）',
    before.headers.join(',') === 'id,name,ext.level,ext.tags,detail,memo' && before.rows === 2,
    JSON.stringify(before));

  await popup.click('#flattenBtn');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('已全部展开'), null, { timeout: 4000 });
  await popup.waitForTimeout(250);
  const flat = await popup.evaluate(() => ({
    headers: Array.from(document.querySelectorAll('#previewTable thead th')).map((x) => x.textContent),
    rows: Array.from(document.querySelectorAll('#previewTable tbody tr')).map((tr) => Array.from(tr.querySelectorAll('td')).map((td) => td.textContent)),
    meta: document.getElementById('previewMeta').textContent,
    chipCount: document.querySelectorAll('#colChips .chip').length,
    text: document.getElementById('flattenBtn').textContent.trim(),
    pressed: document.getElementById('flattenBtn').getAttribute('aria-pressed'),
    active: document.getElementById('flattenBtn').classList.contains('active'),
    toast: document.getElementById('toast').textContent
  }));
  check('点「全部展开」后：对象拆成点路径列、对象数组 detail.items 每项一行（3 行 × 9 列）',
    flat.headers.join(',') === 'id,name,ext.level,ext.tags,detail.owner.name,detail.owner.phone,detail.items.sku,detail.items.qty,memo' &&
    flat.rows.length === 3 &&
    flat.rows[0][0] === 'C001' && flat.rows[0][1] === '客户甲' && flat.rows[0][2] === 'A' &&
    flat.rows[0][3].includes('["重点","续约"]') &&
    flat.rows[0].slice(4).join('|') === '张三|13800000000|S1|2|普通文本' &&
    flat.rows[1].slice(4).join('|') === '张三|13800000000|S2|1|普通文本' &&
    flat.rows[2][0] === 'C002' && flat.rows[2][1] === '客户乙' && flat.rows[2][2] === 'B' &&
    flat.rows[2][3].includes('["新签"]') &&
    flat.rows[2].slice(4).join('|') === '李四|13900000000|S3|5|普通文本 2' &&
    flat.chipCount === 9 && flat.meta.includes('共 3 行') &&
    flat.text === '恢复原表' && flat.pressed === 'true' && flat.active === true &&
    flat.toast.includes('已全部展开'),
    JSON.stringify(flat));

  /* 3. 展开后的「复制表格」输出点路径表头 TSV（导出 Excel / CSV 用的是同一份可见表） */
  await popup.click('#copyTsvBtn');
  await popup.waitForFunction(() => document.getElementById('toast').textContent.includes('已复制'), null, { timeout: 3000 });
  const tsv = await popup.evaluate(() => (window.__copied || []).slice(-1)[0] || '');
  check('展开后「复制表格」为点路径表头 TSV（含 3 行数据）',
    tsv.split('\n')[0] === 'id\tname\text.level\text.tags\tdetail.owner.name\tdetail.owner.phone\tdetail.items.sku\tdetail.items.qty\tmemo' &&
    tsv.split('\n').length === 4 && tsv.includes('C001\t客户甲\tA\t["重点","续约"]\t张三\t13800000000\tS1\t2\t普通文本'),
    JSON.stringify(tsv));

  /* 4. 再点一次恢复原表 */
  await popup.click('#flattenBtn');
  await popup.waitForTimeout(300);
  const restored = await popup.evaluate(() => ({
    headers: Array.from(document.querySelectorAll('#previewTable thead th')).map((x) => x.textContent),
    rows: document.querySelectorAll('#previewTable tbody tr').length,
    meta: document.getElementById('previewMeta').textContent,
    text: document.getElementById('flattenBtn').textContent.trim(),
    pressed: document.getElementById('flattenBtn').getAttribute('aria-pressed'),
    active: document.getElementById('flattenBtn').classList.contains('active')
  }));
  check('再点「恢复原表」回到 6 列 / 2 行的原表',
    restored.headers.join(',') === 'id,name,ext.level,ext.tags,detail,memo' && restored.rows === 2 &&
    !restored.meta.includes('已全部展开') && restored.text === '全部展开' &&
    restored.pressed === 'false' && restored.active === false,
    JSON.stringify(restored));

  /* 5. JSON 字符串 payload（多层对象 + 对象数组）同样展开 */
  await page.evaluate(() => fetch('/api/nested-flat.json').then((r) => r.text()));
  await popup.waitForFunction(() => document.getElementById('entryList').textContent.includes('nested-flat.json'), null, { timeout: 8000 });
  await popup.locator('.group-item').filter({ hasText: 'nested-flat.json' }).first().locator('.group-latest').click();
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 1 行'), null, { timeout: 8000 });
  await popup.waitForTimeout(300);
  const preFlat2 = await popup.evaluate(() => ({
    headers: Array.from(document.querySelectorAll('#previewTable thead th')).map((x) => x.textContent),
    text: document.getElementById('flattenBtn').textContent.trim()
  }));
  check('切换接口后「全部展开」重置为未展开（原表 id / payload）',
    preFlat2.headers.join(',') === 'id,payload' && preFlat2.text === '全部展开',
    JSON.stringify(preFlat2));

  await popup.click('#flattenBtn');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('已全部展开'), null, { timeout: 4000 });
  await popup.waitForTimeout(250);
  const flat2 = await popup.evaluate(() => ({
    headers: Array.from(document.querySelectorAll('#previewTable thead th')).map((x) => x.textContent),
    rows: Array.from(document.querySelectorAll('#previewTable tbody tr')).map((tr) => Array.from(tr.querySelectorAll('td')).map((td) => td.textContent))
  }));
  check('JSON 字符串 payload 展开为点路径列：payload.user.addr.geo.lat、payload.orders.item.sku 等（1 行）',
    flat2.headers.join(',') === 'id,payload.user.name,payload.user.addr.city,payload.user.addr.geo.lat,payload.user.addr.geo.lng,payload.tags,payload.orders.no,payload.orders.item.sku' &&
    flat2.rows.length === 1 &&
    flat2.rows[0].slice(0, 5).join('|') === '1|甲|北京|39.9|116.4' &&
    flat2.rows[0][5].includes('["a","b"]') &&
    flat2.rows[0].slice(6).join('|') === 'A1|x',
    JSON.stringify(flat2));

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
