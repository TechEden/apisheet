/*
 * ApiSheet · 1.11.0 改参数重发 / 悬浮提示 / 配置导入导出 端到端测试
 * 覆盖：按钮与面板文案、原请求 → 改后请求实时预览与改动摘要、默认发送 1 次、
 *       改每页数量重发、连续发送次数变化时按钮文案、自定义悬浮提示（收藏 / 屏蔽 / 最新）、
 *       更多菜单收藏项、导出配置（下载 JSON）、导入配置（合并、开关生效、非法文件提示）。
 * 用法：CHROME_PATH=/path/to/chromium node e2e-v110.mjs
 */
import { chromium } from 'playwright-core';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from './server.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const extDir = resolve(here, '..');
const root = resolve(here, '..');
const workDir = join(root, '.temp', 'jc-test-v110');
const artifacts = join(workDir, 'artifacts');
mkdirSync(artifacts, { recursive: true });
const profileDir = mkdtempSync(join(tmpdir(), 'jc-profile-v110-'));

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: !!cond, detail });
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (detail ? '  — ' + detail : ''));
}

async function selectByUrl(page, part) {
  const group = page.locator('.group-item').filter({ hasText: part }).first();
  await group.locator('.group-latest').click();
  await page.waitForFunction((p) => document.getElementById('dUrl') && document.getElementById('dUrl').textContent.includes(p), part, { timeout: 8000 });
  await page.waitForTimeout(250);
}

async function openReplay(page) {
  if (await page.locator('#replayPanel').isHidden()) await page.click('#replayBtn');
  await page.waitForSelector('#replayPanel:not([hidden])', { timeout: 5000 });
  await page.waitForTimeout(150);
}

async function openSettings(page) {
  if (await page.locator('#settingsMenu').isHidden()) await page.click('#settingsBtn');
  await page.waitForSelector('#settingsMenu:not([hidden])', { timeout: 4000 });
  await page.waitForTimeout(120);
}

const server = await startServer(0);
const host = new URL(server.url).host;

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
  await page.evaluate(() => fetch('/api/paged.json?page=1&size=5').then((r) => r.text()));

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
  await popup.waitForFunction(() => document.getElementById('entryList').textContent.includes('paged.json'), null, { timeout: 8000 });

  await selectByUrl(popup, 'paged.json');
  await popup.waitForFunction(() => document.getElementById('previewMeta').textContent.includes('共 5 行'), null, { timeout: 8000 });

  /* 1. 入口按钮：改为「改参数重发」，面板默认只重发 1 次，带原请求 → 改后实时预览 */
  const btnText = await popup.textContent('#replayBtn');
  check('入口按钮改为「改参数重发」', btnText.trim() === '改参数重发', btnText);

  await openReplay(popup);
  const initial = await popup.evaluate(() => ({
    panelVisible: !document.getElementById('replayPanel').hidden,
    from: document.getElementById('replayFrom').textContent,
    to: document.getElementById('replayTo').textContent,
    diff: document.getElementById('replayDiff').textContent,
    max: document.getElementById('replayMax').value,
    runLabel: document.getElementById('replayRunBtn').textContent,
    title: (document.querySelector('.replay-title') || {}).textContent || '',
    hasSize: !document.getElementById('replaySizeRow').hidden
  }));
  check('面板打开即展示「原请求 → 改后请求」预览，默认发送 1 次、按钮为「重新发送」',
    initial.panelVisible && initial.from.includes('GET http://' + host + '/api/paged.json?page=1&size=5') &&
    initial.to.includes('/api/paged.json?page=1&size=5') && initial.diff.includes('page：1（不变）') &&
    initial.diff.includes('size：5（不变）') && initial.max === '1' && initial.runLabel.trim() === '重新发送' &&
    initial.title.includes('修改请求参数后重新发送') && initial.hasSize,
    JSON.stringify(initial));

  /* 2. 实时预览：改每页数量 5 → 10，预览里的改后地址与改动摘要同步变化 */
  await popup.fill('#replaySize', '10');
  await popup.waitForTimeout(120);
  const afterSize = await popup.evaluate(() => ({
    to: document.getElementById('replayTo').textContent,
    diff: document.getElementById('replayDiff').textContent,
    changed: Array.from(document.querySelectorAll('#replayDiff .replay-diff-chip.changed')).map((x) => x.textContent),
    runLabel: document.getElementById('replayRunBtn').textContent
  }));
  check('每页数量改为 10 后，改后请求与改动摘要实时更新',
    afterSize.to.includes('size=10') && afterSize.to.includes('page=1') &&
    afterSize.diff.includes('size：5 → 10') && afterSize.changed.some((t) => t.includes('size：5 → 10')) &&
    afterSize.runLabel.trim() === '重新发送',
    JSON.stringify(afterSize));

  /* 3. 发送次数改为 3：预览提示页码范围、按钮变「连续发送 3 次并合并」 */
  await popup.fill('#replayMax', '3');
  await popup.waitForTimeout(120);
  const afterMax = await popup.evaluate(() => ({
    to: document.getElementById('replayTo').textContent,
    diff: document.getElementById('replayDiff').textContent,
    runLabel: document.getElementById('replayRunBtn').textContent
  }));
  check('发送次数改为 3 时，预览显示页码范围并提示合并',
    afterMax.diff.includes('page：1 → 3（共 3 次）') && afterMax.runLabel.trim() === '连续发送 3 次并合并' &&
    afterMax.to.includes('size=10'),
    JSON.stringify(afterMax));

  /* 4. 改回发送 1 次 + 每页数量 5 → 10 重新发送，返回 10 行（单次改参数重发） */
  await popup.fill('#replayMax', '1');
  await popup.waitForTimeout(100);
  await popup.click('#replayRunBtn');
  await popup.waitForFunction(() => document.getElementById('replayStatus').textContent.includes('完成'), null, { timeout: 10000 });
  await popup.waitForTimeout(300);
  const single = await popup.evaluate(() => ({
    status: document.getElementById('replayStatus').textContent,
    meta: document.getElementById('previewMeta').textContent,
    label: document.getElementById('replayRunBtn').textContent
  }));
  check('改每页数量为 10 后点「重新发送」，一次返回 10 行',
    single.status.includes('1 页') && single.status.includes('10 行') && single.meta.includes('共 10 行') && single.label.trim() === '重新发送',
    JSON.stringify(single));

  /* 5. 连续发送：重选原接口，发送次数 2、每页数量 5 → 2 页 10 行 */
  await selectByUrl(popup, 'paged.json');
  await openReplay(popup);
  await popup.fill('#replaySize', '5');
  await popup.fill('#replayMax', '2');
  await popup.fill('#replayDelay', '50');
  await popup.waitForTimeout(120);
  await popup.click('#replayRunBtn');
  await popup.waitForFunction(() => document.getElementById('replayStatus').textContent.includes('完成'), null, { timeout: 15000 });
  await popup.waitForTimeout(300);
  const multi = await popup.evaluate(() => ({
    status: document.getElementById('replayStatus').textContent,
    meta: document.getElementById('previewMeta').textContent,
    list: document.getElementById('entryList').textContent
  }));
  check('连续发送 2 次（每页 5）自动合并为 10 行',
    multi.status.includes('2 页') && multi.status.includes('10 行') && multi.meta.includes('共 10 行') && multi.list.includes('合并 2 页'),
    JSON.stringify(multi));

  /* 6. 自定义悬浮提示：收藏 / 屏蔽 / 最新 */
  const pagedGroup = popup.locator('.group-item').filter({ hasText: 'paged.json' }).first();
  await pagedGroup.locator('.group-star').hover();
  await popup.waitForTimeout(150);
  const tipStar = await popup.evaluate(() => {
    const t = document.getElementById('tooltip');
    const r = t.getBoundingClientRect();
    return { hidden: t.hidden, text: t.textContent, inViewport: r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth + 1 };
  });
  check('悬浮「☆」显示收藏提示（自定义提示框，位置在视口内）',
    !tipStar.hidden && tipStar.text.includes('收藏该接口') && tipStar.inViewport,
    JSON.stringify(tipStar));

  await pagedGroup.locator('.group-block').hover();
  await popup.waitForTimeout(150);
  const tipBlock = await popup.evaluate(() => {
    const t = document.getElementById('tooltip');
    return { hidden: t.hidden, text: t.textContent };
  });
  check('悬浮「⊘」显示屏蔽提示并说明可在设置里取消',
    !tipBlock.hidden && tipBlock.text.includes('屏蔽该接口') && tipBlock.text.includes('设置'),
    JSON.stringify(tipBlock));

  await pagedGroup.locator('.group-latest').hover();
  await popup.waitForTimeout(150);
  const tipLatest = await popup.evaluate(() => document.getElementById('tooltip').textContent);
  check('悬浮「›」显示查看最新响应提示', tipLatest.includes('最新一次响应'), tipLatest);

  await popup.mouse.move(450, 760);
  await popup.waitForTimeout(120);
  const tipGone = await popup.evaluate(() => ({ hidden: document.getElementById('tooltip').hidden }));
  check('鼠标移开后提示自动隐藏', tipGone.hidden, JSON.stringify(tipGone));

  /* 7. 顶栏图标按钮（无文字）也有悬浮提示 */
  await popup.hover('#settingsBtn');
  await popup.waitForTimeout(150);
  const tipSettings = await popup.evaluate(() => ({ hidden: document.getElementById('tooltip').hidden, text: document.getElementById('tooltip').textContent }));
  check('顶栏设置图标悬浮提示（设置：外观、捕获、过滤规则与配置备份）',
    !tipSettings.hidden && tipSettings.text.includes('设置'), JSON.stringify(tipSettings));
  await popup.mouse.move(450, 760);
  await popup.waitForTimeout(100);

  /* 8. 更多菜单新增「收藏此接口」，点击后星标点亮、菜单文案变化 */
  await selectByUrl(popup, 'paged.json');
  await popup.click('#moreMenu .menu-trigger');
  await popup.waitForSelector('#moreMenu .menu-pop:not([hidden])', { timeout: 3000 });
  const favBefore = await popup.textContent('#favBtn');
  await popup.click('#favBtn');
  await popup.waitForFunction(() => document.getElementById('toast').textContent.includes('已收藏该接口'), null, { timeout: 4000 });
  await popup.waitForTimeout(250);
  const favAfter = await popup.evaluate(() => ({
    toast: document.getElementById('toast').textContent,
    activeStars: document.querySelectorAll('.group-star.active').length,
    favLabel: document.getElementById('favBtn').textContent
  }));
  check('更多菜单可收藏此接口（星标点亮、文案变为取消收藏）',
    favBefore.trim() === '收藏此接口' && favAfter.toast.includes('已收藏该接口') &&
    favAfter.activeStars >= 1 && favAfter.favLabel.trim() === '取消收藏此接口',
    JSON.stringify({ favBefore, favAfter }));

  /* 9. 导出配置：设置里点导出，下载 JSON 含 format / 各配置项 */
  /* 先改一下列（隐藏最后一列），让接口产生一条字段记忆配置 */
  await popup.locator('#colChips .chip').last().click();
  await popup.waitForTimeout(300);
  await openSettings(popup);
  const [dl] = await Promise.all([
    popup.waitForEvent('download', { timeout: 10000 }),
    popup.click('#exportConfigBtn')
  ]);
  const cfgPath = join(artifacts, 'exported-config.json');
  await dl.saveAs(cfgPath);
  const exported = JSON.parse(readFileSync(cfgPath, 'utf8'));
  const exportToast = await popup.textContent('#toast');
  const p = exported.prefs || {};
  check('导出配置得到 apisheet-config JSON（v2，含字段记忆 / 抓取方案 / 收藏 / 站点分类）',
    exported.format === 'apisheet-config' && exported.version === 2 && exported.scope === 'all' && !!p.profiles && Object.keys(p.profiles).some((k) => k.endsWith('/api/paged.json')) &&
    !!p.plans && Object.keys(p.plans).some((k) => k.endsWith('/api/paged.json')) &&
    !!p.favorites && Object.keys(p.favorites).some((k) => k.includes('/api/paged.json')) &&
    !!p.siteMeta && Array.isArray(p.siteCats) &&
    exportToast.includes('已导出配置') && dl.suggestedFilename().endsWith('.json'),
    JSON.stringify({ file: dl.suggestedFilename(), toast: exportToast, keys: Object.keys(p) }));

  /* 10. 导入配置：合并收藏 / 屏蔽 / 规则 / 方案，应用主题与开关 */
  await popup.click('#themePicker [data-theme-value="blue"]');
  await popup.waitForTimeout(150);
  const themeBeforeImport = await popup.evaluate(() => document.documentElement.getAttribute('data-theme'));

  const importPath = join(artifacts, 'import-config.json');
  writeFileSync(importPath, JSON.stringify({
    format: 'apisheet-config',
    version: 1,
    app: 'ApiSheet',
    exportedAt: '2027-01-01T10:00:00.000Z',
    prefs: {
      dedupe: true,
      dedupeMode: 'path',
      redact: false,
      cookies: true,
      persist: false,
      theme: 'amber',
      profiles: { [host + '/api/paged.json']: { path: 'data.list', hidden: ['createdAt'], rowFilter: '', sort: null, renames: {}, order: null, widths: {}, updated: 1 } },
      plans: { [host + '/api/paged.json']: { param: { where: 'query', key: 'page', mode: 'page' }, start: 1, step: 1, max: 2, size: 5, delay: 50, force: false, updated: 1 } },
      favorites: { ['GET http://' + host + '/api/shops.json']: 1700000000000 },
      blocked: { ['GET http://' + host + '/api/ping.json']: { method: 'GET', host: host, path: '/api/ping.json', time: 1700000000000 } },
      filterRules: { [host]: { include: 'api', exclude: 'ping', sameHost: true } }
    }
  }, null, 2), 'utf8');

  let importMsg = '';
  popup.once('dialog', (d) => {
    importMsg = d.message();
    d.accept();
  });
  await popup.setInputFiles('#configFileInput', importPath);
  await popup.waitForFunction(() => document.getElementById('toast').textContent.includes('配置已导入'), null, { timeout: 8000 });
  await popup.waitForTimeout(400);

  const afterImport = await popup.evaluate(async () => {
    const r = await chrome.storage.local.get('jc:prefs:v1');
    const sp = (r && r['jc:prefs:v1']) || {};
    return {
      dedupe: sp.dedupe, dedupeMode: sp.dedupeMode, redact: sp.redact, theme: sp.theme,
      favKeys: Object.keys(sp.favorites || {}),
      blockedKeys: Object.keys(sp.blocked || {}),
      rules: sp.filterRules || {},
      plan: (Object.values(sp.plans || {}).find((x) => x && x.max === 2)) || null,
      profileHidden: (Object.values(sp.profiles || {}).find((x) => x && Array.isArray(x.hidden) && x.hidden.includes('createdAt'))) ? true : false,
      themeAttr: document.documentElement.getAttribute('data-theme'),
      settingsHidden: document.getElementById('settingsMenu').hidden,
      redactChecked: document.getElementById('redactToggle').checked,
      dedupeModeUi: document.getElementById('dedupeMode').value,
      toast: document.getElementById('toast').textContent,
      faveActive: document.querySelectorAll('.group-star.active').length
    };
  });
  check('导入配置前提示合并摘要并可取消确认（含数量与「不影响已捕获数据」）',
    importMsg.includes('导入配置') && importMsg.includes('收藏 1 个') && importMsg.includes('屏蔽接口 1 个') && importMsg.includes('不受影响'),
    importMsg.replace(/\n/g, ' '));
  check('导入后合并收藏 / 屏蔽 / 过滤规则 / 方案，并应用主题与开关',
    afterImport.theme === 'amber' && afterImport.themeAttr === 'amber' &&
    afterImport.favKeys.some((k) => k.includes('/api/paged.json')) && afterImport.favKeys.some((k) => k.includes('/api/shops.json')) &&
    afterImport.blockedKeys.some((k) => k.includes('/api/ping.json')) &&
    afterImport.rules[host] && afterImport.rules[host].exclude === 'ping' &&
    !!afterImport.plan && afterImport.profileHidden &&
    afterImport.dedupe === true && afterImport.dedupeMode === 'path' && afterImport.redact === false &&
    afterImport.dedupeModeUi === 'path' && afterImport.redactChecked === false &&
    afterImport.settingsHidden === true && afterImport.faveActive >= 1 && afterImport.toast.includes('配置已导入'),
    JSON.stringify(afterImport));
  check('切换过的配色（蓝）被导入文件里的琥珀橙覆盖', themeBeforeImport === 'blue' && afterImport.themeAttr === 'amber', String(themeBeforeImport));

  /* 11. 非法配置文件的提示 */
  const badPath = join(artifacts, 'bad-config.json');
  writeFileSync(badPath, '这不是 JSON', 'utf8');
  await popup.setInputFiles('#configFileInput', badPath);
  await popup.waitForFunction(() => document.getElementById('toast').textContent.includes('不是合法的 JSON'), null, { timeout: 4000 });
  const badToast = await popup.textContent('#toast');
  check('导入非 JSON 文件给出提示', badToast.includes('不是合法的 JSON'), badToast);

  const wrongPath = join(artifacts, 'wrong-config.json');
  writeFileSync(wrongPath, JSON.stringify({ hello: 'world' }), 'utf8');
  await popup.setInputFiles('#configFileInput', wrongPath);
  await popup.waitForFunction(() => document.getElementById('toast').textContent.includes('缺少 prefs 字段'), null, { timeout: 4000 });
  const wrongToast = await popup.textContent('#toast');
  check('导入结构不对的 JSON 给出提示', wrongToast.includes('缺少 prefs 字段'), wrongToast);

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
