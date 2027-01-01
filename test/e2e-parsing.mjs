/*
 * ApiSheet · 解析能力端到端测试
 * 覆盖：HTML 表格 + 尾部 JSON 的混合响应（text/html 与 text/plain）、
 * 表单壳 HTML + 尾部 JSON（数据在 JSON 里）、键值映射 JSON（{ id: {...} }）。
 * 用法：CHROME_PATH=/path/to/chromium node e2e-parsing.mjs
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
const workDir = join(root, '.temp', 'jc-test-parsing');
const artifacts = join(workDir, 'artifacts');
mkdirSync(artifacts, { recursive: true });
const profileDir = mkdtempSync(join(tmpdir(), 'jc-profile-parsing-'));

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
  await page.waitForFunction(() => !document.getElementById('loadingDetail') || document.getElementById('loadingDetail').hidden !== false, null, { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(250);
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
console.log('测试页：' + server.url + '/test-parsing.html');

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
  await page.goto(server.url + '/test-parsing.html', { waitUntil: 'load' });
  await page.waitForFunction(() => {
    const t = document.getElementById('log').textContent;
    return t.includes('hybrid-table') && t.includes('hybrid-plain') && t.includes('hybrid-detail') && t.includes('map-data');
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
    const t = tabs.find((x) => (x.url || '').includes('/test-parsing.html'));
    return t ? t.id : null;
  });
  await popup.goto('chrome-extension://' + extId + '/src/popup.html?tabId=' + tabId);
  await popup.waitForSelector('.group-item', { timeout: 8000 });
  await popup.waitForFunction(() => document.getElementById('statCount').textContent === '4', null, { timeout: 8000 });

  /* 1. 四个响应都被自动识别并捕获 */
  const listText = await popup.locator('#entryList').innerText();
  check('自动捕获混合响应与映射 JSON（共 4 个接口）',
    ['hybrid-table.html', 'hybrid-plain', 'hybrid-detail.html', 'map-data.json'].every((s) => listText.includes(s)),
    listText.replace(/\s+/g, ' ').slice(0, 160));

  /* 2. HTML 表格 + 尾部 JSON（text/html）：表头作为列名，表头行不进数据，协议 JSON 不产生噪音表 */
  await selectByUrl(popup, 'hybrid-table.html');
  const ht = await popup.evaluate(() => ({
    path: document.getElementById('tableSelect').value,
    options: Array.from(document.querySelectorAll('#tableSelect option')).map((o) => o.value),
    meta: document.getElementById('previewMeta').textContent,
    chips: Array.from(document.querySelectorAll('.chip .txt')).map((x) => x.textContent),
    firstRow: Array.from(document.querySelectorAll('#previewTable tbody tr')[0].querySelectorAll('td')).map((td) => td.textContent),
    bodyRows: document.querySelectorAll('#previewTable tbody tr').length
  }));
  check('HTML 表格识别表头列名（th 文本 + 同名用 col 属性区分）',
    ht.path === 'table[0]' && ht.chips.length === 5 && ht.chips[0] === '名称' && ht.chips.includes('状态 (STATUS_DESC)'),
    JSON.stringify(ht.chips));
  check('表头行不进入数据（2 行数据 × 5 列）', ht.meta.includes('共 2 行') && ht.bodyRows === 2 && ht.firstRow[0] === '示例条目一', ht.meta + ' | ' + JSON.stringify(ht.firstRow));
  check('尾部 JSON 的 context / COUNT 协议字段不产生噪音候选表', ht.options.length === 1 && ht.options[0] === 'table[0]', JSON.stringify(ht.options));

  /* 3. 复制完整响应：HTML 条目复制 HTML 原文 */
  await clickAction(popup, 'copyRawBtn');
  await popup.waitForTimeout(150);
  const copiedHtml = await popup.evaluate(() => (window.__copied || []).slice(-1)[0] || '');
  check('HTML 条目「完整响应」复制的是 HTML 原文', copiedHtml.includes('<table>') && copiedHtml.includes('</__part_demoTablePart>'), copiedHtml.slice(0, 80).replace(/\s+/g, ' '));

  /* 4. HTML 表格导出 Excel：使用中文表头，2 行数据 */
  {
    const [dl] = await Promise.all([popup.waitForEvent('download'), popup.click('#exportXlsxBtn')]);
    const out = join(artifacts, 'hybrid-table.xlsx');
    await dl.saveAs(out);
    const v = validateXlsx(out);
    const s = v.sheets[0];
    check('HTML 表格导出 Excel：中文表头 + 2 行数据 × 5 列',
      s.dataRows === 2 && s.cols === 5 && s.header.includes('名称') && s.header.includes('状态'),
      JSON.stringify(s.header) + ' rows=' + s.dataRows);
  }

  /* 5. Content-Type 为 text/plain 的混合响应也能按内容嗅探到 */
  await selectByUrl(popup, 'hybrid-plain');
  const hp = await popup.evaluate(() => ({
    path: document.getElementById('tableSelect').value,
    meta: document.getElementById('previewMeta').textContent,
    chips: Array.from(document.querySelectorAll('.chip .txt')).map((x) => x.textContent)
  }));
  check('Content-Type 为 text/plain 的混合响应同样识别（按内容嗅探）',
    hp.path === 'table[0]' && hp.meta.includes('共 2 行') && hp.chips.includes('名称'),
    JSON.stringify(hp));

  /* 6. 表单壳 HTML + 尾部 JSON：HTML 里的空模板表被跳过，数据取自尾部 JSON 的 data */
  await selectByUrl(popup, 'hybrid-detail.html');
  const hd = await popup.evaluate(() => ({
    path: document.getElementById('tableSelect').value,
    options: Array.from(document.querySelectorAll('#tableSelect option')).map((o) => o.value),
    meta: document.getElementById('previewMeta').textContent,
    chips: Array.from(document.querySelectorAll('.chip .txt')).map((x) => x.textContent),
    text: document.getElementById('previewTable').innerText
  }));
  check('空模板表被跳过，默认选中尾部 JSON 的 data 单条记录',
    hd.path === 'data' && hd.options[0] === 'data' && hd.meta.includes('共 1 行') && hd.chips.includes('NAME') && hd.chips.includes('ORG'),
    JSON.stringify({ path: hd.path, options: hd.options, meta: hd.meta, n: hd.chips.length }));
  check('单条记录预览包含实际字段值', hd.text.includes('示例条目一') && hd.text.includes('示例部门') && hd.text.includes('2021-01-01 00:00:00'), hd.text.replace(/\s+/g, ' ').slice(0, 120));
  {
    const [dl] = await Promise.all([popup.waitForEvent('download'), popup.click('#exportXlsxBtn')]);
    const out = join(artifacts, 'hybrid-detail.xlsx');
    await dl.saveAs(out);
    const v = validateXlsx(out);
    const s = v.sheets[0];
    check('单条记录可导出 Excel（1 行，空列默认隐藏后 9 列）', s.dataRows === 1 && s.cols === 9 && s.header.includes('NAME') && s.header.includes('ORG'), 'cols=' + s.cols + ' rows=' + s.dataRows);
  }

  /* 7. 键值映射 JSON：{ id: {...} } 展开为多行，键写入 _key 列 */
  await selectByUrl(popup, 'map-data.json');
  const mp = await popup.evaluate(() => ({
    path: document.getElementById('tableSelect').value,
    options: Array.from(document.querySelectorAll('#tableSelect option')).map((o) => o.value),
    meta: document.getElementById('previewMeta').textContent,
    chips: Array.from(document.querySelectorAll('.chip .txt')).map((x) => x.textContent),
    firstRow: Array.from(document.querySelectorAll('#previewTable tbody tr')[0].querySelectorAll('td')).map((td) => td.textContent),
    text: document.getElementById('previewTable').innerText
  }));
  check('键值映射自动展开为 4 行，默认选中 data',
    mp.path === 'data' && mp.meta.includes('共 4 行') && mp.chips.includes('_key') && mp.chips.includes('text') && mp.chips.includes('value'),
    JSON.stringify({ path: mp.path, meta: mp.meta, chips: mp.chips.slice(0, 6) }));
  check('映射键与对象字段正确对应', mp.firstRow[0] === 'demo-01' && mp.text.includes('示例节点二') && mp.text.includes('CERT-0002'), JSON.stringify(mp.firstRow.slice(0, 4)));
  {
    const [dl] = await Promise.all([popup.waitForEvent('download'), popup.click('#exportXlsxBtn')]);
    const out = join(artifacts, 'map-data.xlsx');
    await dl.saveAs(out);
    const v = validateXlsx(out);
    const s = v.sheets[0];
    check('映射 JSON 导出 Excel（4 行数据，含 _key 列）', s.dataRows === 4 && s.header.includes('_key') && s.header.includes('text'), JSON.stringify(s.header.slice(0, 6)) + ' rows=' + s.dataRows);
  }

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
