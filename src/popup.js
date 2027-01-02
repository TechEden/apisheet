/*
 * ApiSheet · popup 界面逻辑
 * 左：捕获列表（最新在上）；右：数据表 / 字段选择 / 预览 / 导出与复制。
 */
(function () {
  'use strict';

  var FLAT = window.JCFlatten;
  var XLSX = window.JCXlsx;
  var PY = window.JCPython;
  var SAN = window.JCSanitize;
  var HAR = window.JCHar;
  var IMP = window.JCSheetImport;
  var XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  var KNOWN_METHODS = { GET: 1, POST: 1, PUT: 1, DELETE: 1, PATCH: 1 };
  var PREVIEW_ROWS = 60;
  var DRILL_ROWS = 200;
  var PREFS_KEY = 'jc:prefs:v1';
  var MAX_PROFILES = 200;
  var MAX_IMPORT_ROWS = 300; // 从表格批量导入时单次最多发送的行数
  var DEFAULT_SITE_CATS = ['工作', '测试', '财务', '其他'];
  var COND_OPS = [
    ['contains', '包含'],
    ['notcontains', '不包含'],
    ['eq', '等于'],
    ['neq', '不等于'],
    ['gt', '大于'],
    ['gte', '大于等于'],
    ['lt', '小于'],
    ['lte', '小于等于'],
    ['empty', '为空'],
    ['notempty', '不为空']
  ];

  function $(id) {
    return document.getElementById(id);
  }

  var state = {
    tabId: null,
    connected: false,
    entries: [],
    paused: false,
    dropped: 0,
    filter: '',
    currentId: null,
    current: null, // { id, json, tables }
    view: null, // { columns, rows } 全部列
    configs: new Map(), // id -> { path, hidden: Set, rowFilter, emptyShown: Set, sort, renames, order, widths }
    prefs: { dedupe: false, profiles: {}, plans: {}, favorites: {}, dedupeMode: 'url', redact: true, cookies: true, persist: false, filterRules: {}, blocked: {}, theme: 'blue', onboarded: false, siteMeta: {}, siteCats: DEFAULT_SITE_CATS.slice(), layout: {} },
    localEntries: [], // 翻页合并 / HAR 导入产生的本地条目
    siteHost: '',
    catFilter: '',
    tagFilter: '',
    siteMetaHost: '',
    advOpen: false,
    contentHits: new Map(), // 搜索结果内容命中的条目：id -> { rows, tables }
    contentSearching: false,
    searchTimer: null,
    searchSeq: 0,
    searchIndex: null, // { sig, map: id -> { json, html, lower } }
    filterRules: { include: '', exclude: '', sameHost: false },
    compiledRules: { include: [], exclude: [] },
    replayCandidates: [],
    replayParams: [], // 当前请求的全部可改参数
    replayParamList: [], // 下拉里展示顺序（页码/偏移 → 每页数量 → 非空 → 空）
    replayExtraRows: [], // 附加参数行：[{ paramId, text }]（「再改一个参数」）
    replayTable: null, // 从表格批量导入的按行查询：{ maps:[{param,col,header}], pairs:[{assigns}], total, dup, truncated, fileName }
    importState: null, // 导入弹窗状态：{ sheets:[{name,rows}], sheetIdx, hasHeader, mapping:{paramId:col}, table, fileName, fromPaste }
    replayAbort: null,
    replayRunning: false,
    replaySeq: 0,
    autoTab: false, // 右侧 Side Panel：自动跟随当前窗口的激活标签页
    windowId: null,
    rebinding: false,
    lastRebindAt: 0,
    chipDragKey: null,
    suppressChipClick: false,
    suppressThClick: false,
    favoritesOnly: false,
    dedupeMode: 'url',
    groupExpandAll: false,
    dedupe: false,
    prefTimer: null,
    rowFilterTimer: null,
    currentMetaTime: 0,
    workerSeq: 0,
    grouped: true,
    expandedGroups: new Set(),
    locate: false,
    floatOpen: false,
    lastLocateSeq: 0,
    mode: 'sidepanel',
    drill: null, // { stack: [{ value, label }] } JSON 单元格下钻
    flatten: false, // 主表「全部展开」：把 JSON 单元格摊平成 父键.子键 列 / 对象数组每项一行
    flattenInfo: null, // { truncated, sourceRows }
    preview: null, // 当前预览表格 { rows, keys, columns }，供下钻定位
    selectedIds: new Set(),
    loadingEntry: false,
    selectToken: 0,
    pollTimer: null,
    toastTimer: null,
    entriesSignature: ''
  };

  /* ---------------- 基础工具 ---------------- */
  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function fmtSize(bytes) {
    if (!bytes || bytes < 0) return '0 B';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(bytes < 10240 ? 1 : 0) + ' KB';
    return (bytes / 1024 / 1024).toFixed(1) + ' MB';
  }

  function fmtTime(ts) {
    var d = new Date(ts);
    var p = function (n) {
      return String(n).padStart(2, '0');
    };
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }

  function stamp() {
    var d = new Date();
    var p = function (n) {
      return String(n).padStart(2, '0');
    };
    return '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
  }

  function safeFilePart(s) {
    return String(s || 'table')
      .replace(/[\\/:*?"<>|\s]+/g, '_')
      .slice(0, 40) || 'table';
  }

  function hostOf(url) {
    try {
      return new URL(url).host;
    } catch (e) {
      return '';
    }
  }

  function displayPath(url) {
    try {
      var u = new URL(url);
      var p = u.pathname || '/';
      if (p.length > 58) p = '…' + p.slice(-57);
      if (u.search) p += u.search.length > 24 ? u.search.slice(0, 24) + '…' : u.search;
      return p;
    } catch (e) {
      return url.length > 60 ? url.slice(0, 57) + '…' : url;
    }
  }

  function methodBadge(method) {
    var up = String(method || 'GET').toUpperCase();
    var cls = 'method' + (KNOWN_METHODS[up] ? ' ' + up.toLowerCase() : '');
    return el('span', cls, up);
  }

  function findEntry(id) {
    for (var i = 0; i < state.entries.length; i++) {
      if (state.entries[i].id === id) return state.entries[i];
    }
    return null;
  }

  function isEmptyValue(v) {
    return v === null || v === undefined || v === '' ||
      (typeof v === 'string' && v.trim() === '');
  }

  function emptyColumnNames(view) {
    if (!view || !view.columns.length) return new Set();
    var empty = new Set();
    var allEmpty = new Array(view.columns.length).fill(true);
    for (var r = 0; r < view.rows.length; r++) {
      var row = view.rows[r] || [];
      for (var c = 0; c < view.columns.length; c++) {
        if (!isEmptyValue(row[c])) allEmpty[c] = false;
      }
    }
    view.columns.forEach(function (name, c) {
      if (allEmpty[c]) empty.add(name);
    });
    return empty;
  }

  function hideEmptyEnabled() {
    var box = $('hideEmptyCols');
    return !box || box.checked;
  }

  function isEffectivelyHidden(column, cfg, empty) {
    if (!cfg) return false;
    if (cfg.hidden.has(column)) return true;
    return hideEmptyEnabled() && empty.has(column) && !cfg.emptyShown.has(column);
  }

  function currentConfig() {
    if (!state.currentId) return null;
    return state.configs.get(state.currentId) || null;
  }

  function toast(msg) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function () {
      t.classList.remove('show');
    }, 2400);
  }

  /* ---------------- 偏好与字段记忆 ---------------- */
  function loadPrefs() {
    return new Promise(function (resolve) {
      try {
        chrome.storage.local.get(PREFS_KEY, function (result) {
          void chrome.runtime.lastError;
          var saved = result && result[PREFS_KEY];
          if (saved && typeof saved === 'object') {
            state.prefs = {
              dedupe: !!saved.dedupe,
              profiles: saved.profiles && typeof saved.profiles === 'object' ? saved.profiles : {},
              plans: saved.plans && typeof saved.plans === 'object' ? saved.plans : {},
              favorites: saved.favorites && typeof saved.favorites === 'object' ? saved.favorites : {},
              dedupeMode: saved.dedupeMode === 'path' ? 'path' : 'url',
              redact: saved.redact !== false,
              cookies: saved.cookies !== false,
              persist: !!saved.persist,
              filterRules: saved.filterRules && typeof saved.filterRules === 'object' ? saved.filterRules : {},
              blocked: saved.blocked && typeof saved.blocked === 'object' ? saved.blocked : {},
              theme: ['blue', 'green', 'violet', 'amber'].indexOf(saved.theme) !== -1 ? saved.theme : 'blue',
              onboarded: !!saved.onboarded,
              siteMeta: saved.siteMeta && typeof saved.siteMeta === 'object' && !Array.isArray(saved.siteMeta) ? saved.siteMeta : {},
              siteCats: Array.isArray(saved.siteCats) && saved.siteCats.length
                ? saved.siteCats.filter(function (s) { return typeof s === 'string' && s.trim(); }).map(function (s) { return s.trim(); })
                : DEFAULT_SITE_CATS.slice(),
              layout: saved.layout && typeof saved.layout === 'object'
                ? { listW: Math.max(0, Number(saved.layout.listW) || 0), listH: Math.max(0, Number(saved.layout.listH) || 0) }
                : {}
            };
          }
          state.dedupe = state.prefs.dedupe;
          state.dedupeMode = state.prefs.dedupeMode;
          $('dedupeMode').value = state.dedupeMode;
          resolve();
        });
      } catch (e) {
        resolve();
      }
    });
  }

  function writePrefsNow() {
    try {
      var payload = {};
      payload[PREFS_KEY] = state.prefs;
      chrome.storage.local.set(payload, function () {
        void chrome.runtime.lastError;
      });
    } catch (e) {}
  }

  function savePrefs(immediate) {
    clearTimeout(state.prefTimer);
    state.prefTimer = null;
    if (immediate) writePrefsNow();
    else {
      state.prefTimer = setTimeout(function () {
        state.prefTimer = null;
        writePrefsNow();
      }, 250);
    }
  }

  function flushPendingPrefs() {
    if (state.prefTimer) {
      clearTimeout(state.prefTimer);
      state.prefTimer = null;
      writePrefsNow();
    }
  }

  var THEMES = ['blue', 'green', 'violet', 'amber'];
  var DEFAULT_THEME = 'blue';

  function applyTheme(theme) {
    var t = THEMES.indexOf(theme) !== -1 ? theme : DEFAULT_THEME;
    if (t === 'green') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', t);
    var swatches = document.querySelectorAll('#themePicker .theme-swatch');
    for (var i = 0; i < swatches.length; i++) {
      var on = swatches[i].getAttribute('data-theme-value') === t;
      swatches[i].classList.toggle('active', on);
      swatches[i].setAttribute('aria-checked', on ? 'true' : 'false');
    }
  }

  function setTheme(theme) {
    var t = THEMES.indexOf(theme) !== -1 ? theme : DEFAULT_THEME;
    state.prefs.theme = t;
    applyTheme(t);
    savePrefs(true);
  }

  /* ---------------- 使用说明 / 新手指引 ---------------- */
  function openGuide() {
    try {
      chrome.tabs.create({ url: chrome.runtime.getURL('src/guide.html') });
    } catch (e) {
      try { window.open(chrome.runtime.getURL('src/guide.html'), '_blank'); } catch (e2) {}
    }
  }

  function updateOnboardBar() {
    var bar = $('onboardBar');
    if (bar) bar.hidden = !!state.prefs.onboarded;
  }

  function closeMenus() {
    var pops = document.querySelectorAll('.menu-pop');
    for (var i = 0; i < pops.length; i++) pops[i].hidden = true;
    var triggers = document.querySelectorAll('.menu-trigger');
    for (var j = 0; j < triggers.length; j++) triggers[j].setAttribute('aria-expanded', 'false');
  }

  function closeSettingsMenu() {
    if ($('settingsMenu')) $('settingsMenu').hidden = true;
    if ($('settingsBtn')) $('settingsBtn').setAttribute('aria-expanded', 'false');
    closeMenus();
  }

  function profileKey(url) {
    try {
      var u = new URL(url);
      return u.host + u.pathname;
    } catch (e) {
      return String(url || '').split('?')[0];
    }
  }

  function persistConfig() {
    var cfg = currentConfig();
    var meta = findEntry(state.currentId);
    if (!cfg || !meta) return;
    var key = profileKey(meta.url);
    /* 翻页合并条目的数据表根路径是 $，保存时写回原接口的表路径，避免污染原接口记忆 */
    var keepPath = (meta && meta.sourcePath) ? meta.sourcePath : cfg.path;
    state.prefs.profiles[key] = {
      path: keepPath,
      hidden: Array.from(cfg.hidden),
      emptyShown: Array.from(cfg.emptyShown || []),
      rowFilter: cfg.rowFilter || '',
      sort: cfg.sort || null,
      renames: cfg.renames || {},
      order: Array.isArray(cfg.order) ? cfg.order : null,
      widths: cfg.widths || {},
      conds: normalizeConds(cfg.conds),
      dedupe: cfg.dedupe && cfg.dedupe.key ? { key: cfg.dedupe.key, keep: cfg.dedupe.keep === 'last' ? 'last' : 'first' } : null,
      updated: Date.now()
    };
    var keys = Object.keys(state.prefs.profiles);
    if (keys.length > MAX_PROFILES) {
      keys.sort(function (a, b) {
        return (state.prefs.profiles[a].updated || 0) - (state.prefs.profiles[b].updated || 0);
      });
      for (var i = 0; i < keys.length - MAX_PROFILES; i++) delete state.prefs.profiles[keys[i]];
    }
    savePrefs(false);
  }

  function isFavorite(key) {
    return !!(state.prefs.favorites && state.prefs.favorites[key]);
  }

  function toggleFavorite(key) {
    if (!state.prefs.favorites) state.prefs.favorites = {};
    if (state.prefs.favorites[key]) delete state.prefs.favorites[key];
    else state.prefs.favorites[key] = Date.now();
    savePrefs(true);
    renderSiteFilters();
    renderList(true);
    if (!$('settingsMenu').hidden) renderSiteMgr();
    toast(isFavorite(key) ? '已收藏该接口，可点「只看收藏」筛选，或「更多 → 站点分类与标签…」归类' : '已取消收藏');
  }

  /* ---------------- 站点分类与标签（1.17） ---------------- */
  function getSiteMeta(host) {
    var m = state.prefs.siteMeta && state.prefs.siteMeta[host];
    return {
      cat: m && typeof m.cat === 'string' ? m.cat : '',
      tags: m && Array.isArray(m.tags) ? m.tags.filter(function (t) { return typeof t === 'string' && t; }) : []
    };
  }

  function allSiteTags() {
    var set = {};
    var map = state.prefs.siteMeta || {};
    Object.keys(map).forEach(function (h) {
      var tags = map[h] && Array.isArray(map[h].tags) ? map[h].tags : [];
      tags.forEach(function (t) { if (t) set[t] = 1; });
    });
    return Object.keys(set).sort(function (a, b) { return a.localeCompare(b, 'zh-CN'); });
  }

  function siteMetaCount() {
    var map = state.prefs.siteMeta || {};
    return Object.keys(map).filter(function (h) {
      var m = map[h];
      return m && ((m.cat && String(m.cat).trim()) || (Array.isArray(m.tags) && m.tags.length));
    }).length;
  }

  function siteMatchesFilter(host) {
    var catF = state.catFilter || '';
    var tagF = state.tagFilter || '';
    if (!catF && !tagF) return true;
    var meta = getSiteMeta(host);
    if (catF === '__none') {
      if (meta.cat) return false;
    } else if (catF) {
      if (meta.cat !== catF) return false;
    }
    if (tagF && meta.tags.indexOf(tagF) === -1) return false;
    return true;
  }

  function setSiteMeta(host, meta) {
    if (!host) return;
    if (!state.prefs.siteMeta) state.prefs.siteMeta = {};
    var cat = meta && meta.cat ? String(meta.cat).trim() : '';
    var tags = [];
    if (meta && Array.isArray(meta.tags)) {
      meta.tags.forEach(function (t) {
        var s = String(t || '').trim();
        if (s && tags.indexOf(s) === -1) tags.push(s);
      });
    }
    if (!cat && !tags.length) delete state.prefs.siteMeta[host];
    else state.prefs.siteMeta[host] = { cat: cat, tags: tags };
    savePrefs(true);
    renderSiteFilters();
    renderSiteMgr();
    renderList(true);
    if (state.current) renderDetail();
  }

  function fillSelectOptions(sel, items, value) {
    if (!sel) return;
    sel.textContent = '';
    items.forEach(function (it) {
      var opt = el('option', '', it.label);
      opt.value = it.value;
      sel.appendChild(opt);
    });
    var has = items.some(function (it) { return it.value === value; });
    sel.value = has ? value : (items[0] ? items[0].value : '');
  }

  function renderSiteFilters() {
    var wrap = $('siteFilters');
    if (!wrap) return;
    var favN = Object.keys(state.prefs.favorites || {}).length;
    var metaN = siteMetaCount();
    wrap.hidden = !(favN || metaN);
    var cats = state.prefs.siteCats || [];
    var catItems = [{ value: '', label: '全部分类' }];
    cats.forEach(function (c) { catItems.push({ value: c, label: c }); });
    catItems.push({ value: '__none', label: '未分类' });
    if (state.catFilter && state.catFilter !== '__none' && cats.indexOf(state.catFilter) === -1) state.catFilter = '';
    fillSelectOptions($('siteCatFilter'), catItems, state.catFilter || '');
    var tags = allSiteTags();
    if (state.tagFilter && tags.indexOf(state.tagFilter) === -1) state.tagFilter = '';
    var tagItems = [{ value: '', label: '全部标签' }];
    tags.forEach(function (t) { tagItems.push({ value: t, label: '#' + t }); });
    fillSelectOptions($('siteTagFilter'), tagItems, state.tagFilter || '');
    $('siteCatFilter').classList.toggle('active', !!state.catFilter);
    $('siteTagFilter').classList.toggle('active', !!state.tagFilter);
  }

  function renderSiteCats() {
    var box = $('siteCatList');
    if (!box) return;
    box.textContent = '';
    var cats = state.prefs.siteCats || [];
    if (!cats.length) {
      box.appendChild(el('span', 'site-cat-empty', '暂无分类，可在右侧添加'));
      return;
    }
    cats.forEach(function (c) {
      var chip = el('span', 'site-cat-chip');
      chip.appendChild(el('span', '', c));
      var x = el('button', '', '×');
      x.type = 'button';
      x.title = '删除分类「' + c + '」（已用该分类的站点会变为未分类，标签保留）';
      x.setAttribute('aria-label', '删除分类 ' + c);
      x.addEventListener('click', function (ev) {
        ev.stopPropagation();
        removeSiteCat(c);
      });
      chip.appendChild(x);
      box.appendChild(chip);
    });
  }

  function addSiteCat() {
    var input = $('siteCatAddInput');
    var name = String(input && input.value || '').replace(/\s+/g, ' ').trim().slice(0, 12);
    if (!name) {
      toast('请输入分类名称');
      return;
    }
    if (!state.prefs.siteCats) state.prefs.siteCats = [];
    if (state.prefs.siteCats.indexOf(name) !== -1) {
      toast('分类「' + name + '」已存在');
      return;
    }
    state.prefs.siteCats.push(name);
    savePrefs(true);
    if (input) input.value = '';
    renderSiteCats();
    renderSiteFilters();
    renderSiteMgr();
    toast('已添加分类：' + name);
  }

  function removeSiteCat(name) {
    state.prefs.siteCats = (state.prefs.siteCats || []).filter(function (c) { return c !== name; });
    var map = state.prefs.siteMeta || {};
    Object.keys(map).forEach(function (h) {
      if (map[h] && map[h].cat === name) {
        map[h].cat = '';
        if (!map[h].tags || !map[h].tags.length) delete map[h];
      }
    });
    if (state.catFilter === name) state.catFilter = '';
    savePrefs(true);
    renderSiteCats();
    renderSiteFilters();
    renderSiteMgr();
    renderList(true);
    if (state.current) renderDetail();
    toast('已删除分类：' + name);
  }

  function siteHostFromKey(key) {
    // 收藏 key 形如 'GET https://host/path'
    var m = /^[A-Z]+\s+(https?:\/\/[^/]+)/i.exec(String(key || ''));
    if (m) {
      try { return new URL(m[1]).host; } catch (e) {}
    }
    try { return new URL(String(key || '').split(' ').pop()).host; } catch (e) { return ''; }
  }

  function siteFavoriteCounts() {
    var out = {};
    Object.keys(state.prefs.favorites || {}).forEach(function (k) {
      var h = siteHostFromKey(k);
      if (h) out[h] = (out[h] || 0) + 1;
    });
    return out;
  }

  function renderSiteMgr() {
    var box = $('siteMgrList');
    if (!box) return;
    box.textContent = '';
    var counts = siteFavoriteCounts();
    var hosts = {};
    Object.keys(counts).forEach(function (h) { hosts[h] = true; });
    Object.keys(state.prefs.siteMeta || {}).forEach(function (h) { hosts[h] = true; });
    var list = Object.keys(hosts).sort(function (a, b) {
      var d = (counts[b] || 0) - (counts[a] || 0);
      return d !== 0 ? d : a.localeCompare(b);
    });
    if (!list.length) {
      box.appendChild(el('div', 'blocked-empty', '暂无收藏站点。收藏接口后可在这里按域名设置分类与标签'));
      return;
    }
    var cats = state.prefs.siteCats || [];
    list.forEach(function (host) {
      var meta = getSiteMeta(host);
      var row = el('div', 'site-mgr-item');
      row.dataset.host = host;
      var l1 = el('div', 'site-mgr-line');
      var hostEl = el('span', 'site-mgr-host', host);
      hostEl.title = host;
      l1.appendChild(hostEl);
      l1.appendChild(el('span', 'site-mgr-count', (counts[host] || 0) + ' 个收藏'));
      row.appendChild(l1);
      var l2 = el('div', 'site-mgr-line');
      var sel = el('select', 'sm-cat-sel');
      sel.dataset.host = host;
      sel.title = '修改该站点的分类（单选）';
      var catItems = [{ value: '', label: '未分类' }];
      cats.forEach(function (c) { catItems.push({ value: c, label: c }); });
      if (meta.cat && cats.indexOf(meta.cat) === -1) catItems.push({ value: meta.cat, label: meta.cat });
      fillSelectOptions(sel, catItems, meta.cat || '');
      sel.addEventListener('click', function (ev) { ev.stopPropagation(); });
      sel.addEventListener('change', function () {
        var cur = getSiteMeta(host);
        setSiteMeta(host, { cat: sel.value, tags: cur.tags });
        toast(sel.value ? '已将 ' + host + ' 归为「' + sel.value + '」' : '已取消 ' + host + ' 的分类');
      });
      l2.appendChild(sel);
      var tagsBox = el('span', 'site-mgr-tags');
      meta.tags.forEach(function (t) {
        var chip = el('span', 'site-chip tag', '#' + t);
        chip.title = '标签：' + t;
        tagsBox.appendChild(chip);
      });
      l2.appendChild(tagsBox);
      var editBtn = el('button', 'sm-edit-btn', '编辑');
      editBtn.type = 'button';
      editBtn.title = '编辑该站点的分类与标签';
      editBtn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        openSiteMeta(host);
      });
      l2.appendChild(editBtn);
      row.appendChild(l2);
      box.appendChild(row);
    });
  }

  function parseTagText(text) {
    var out = [];
    String(text || '').split(/[,，;；、\s]+/).forEach(function (t) {
      var s = t.trim();
      if (s && out.indexOf(s) === -1) out.push(s);
    });
    return out;
  }

  function renderSiteTagSuggestions() {
    var box = $('smTagSug');
    if (!box) return;
    box.textContent = '';
    var tags = allSiteTags();
    tags.slice(0, 12).forEach(function (t) {
      var b = el('button', 'sm-tag-btn', '#' + t);
      b.type = 'button';
      b.title = '点击加入 / 移除标签：' + t;
      b.addEventListener('click', function () {
        var cur = parseTagText($('smTags').value);
        var i = cur.indexOf(t);
        if (i === -1) cur.push(t); else cur.splice(i, 1);
        $('smTags').value = cur.join(', ');
      });
      box.appendChild(b);
    });
  }

  function openSiteMeta(host) {
    if (!host) {
      toast('没有可用的站点');
      return;
    }
    state.siteMetaHost = host;
    var meta = getSiteMeta(host);
    $('smHost').textContent = host;
    var cats = state.prefs.siteCats || [];
    var items = [{ value: '', label: '未分类' }];
    cats.forEach(function (c) { items.push({ value: c, label: c }); });
    if (meta.cat && cats.indexOf(meta.cat) === -1) items.push({ value: meta.cat, label: meta.cat });
    fillSelectOptions($('smCat'), items, meta.cat || '');
    $('smTags').value = meta.tags.join(', ');
    renderSiteTagSuggestions();
    $('siteMetaOverlay').hidden = false;
    try { $('smCat').focus(); } catch (e) {}
  }

  function closeSiteMeta() {
    state.siteMetaHost = '';
    $('siteMetaOverlay').hidden = true;
  }

  function saveSiteMeta() {
    var host = state.siteMetaHost;
    if (!host) { closeSiteMeta(); return; }
    var cat = $('smCat').value || '';
    var tags = parseTagText($('smTags').value);
    setSiteMeta(host, { cat: cat, tags: tags });
    closeSiteMeta();
    var bits = [];
    if (cat) bits.push('分类「' + cat + '」');
    if (tags.length) bits.push('标签 ' + tags.length + ' 个');
    toast(bits.length ? '已保存 ' + host + '：' + bits.join(' · ') : '已清除 ' + host + ' 的分类与标签');
  }

  function clearSiteMeta() {
    var host = state.siteMetaHost;
    if (!host) { closeSiteMeta(); return; }
    setSiteMeta(host, { cat: '', tags: [] });
    closeSiteMeta();
    toast('已清除 ' + host + ' 的分类与标签');
  }

  /* ---------------- 屏蔽接口 ---------------- */
  function isBlocked(key) {
    return !!(state.prefs.blocked && state.prefs.blocked[key]);
  }

  async function blockInterface(key, meta) {
    if (!state.prefs.blocked) state.prefs.blocked = {};
    state.prefs.blocked[key] = {
      method: (meta && meta.method) || '',
      host: (meta && meta.host) || '',
      path: (meta && meta.path) || key,
      time: Date.now()
    };
    var keys = Object.keys(state.prefs.blocked);
    if (keys.length > 300) {
      keys.sort(function (a, b) {
        return (state.prefs.blocked[a].time || 0) - (state.prefs.blocked[b].time || 0);
      });
      for (var i = 0; i < keys.length - 300; i++) delete state.prefs.blocked[keys[i]];
    }
    savePrefs(true);
    var removedIds = [];
    state.entries = state.entries.filter(function (e) {
      if (groupKey(e) === key) { removedIds.push(e.id); return false; }
      return true;
    });
    state.localEntries = state.localEntries.filter(function (e) { return groupKey(e) !== key; });
    removedIds.forEach(function (id) {
      state.selectedIds.delete(id);
      state.configs.delete(id);
      if (state.currentId === id) {
        state.currentId = null;
        state.current = null;
        state.view = null;
      }
    });
    try {
      await sendToTab({ type: 'JC_SET_BLOCKED', blocked: state.prefs.blocked });
    } catch (e) {}
    state.entriesSignature = '';
    renderAll();
    renderBlockedList();
    toast('已屏蔽该接口，不再捕获（可在设置里取消）');
  }

  async function unblockInterface(key) {
    if (state.prefs.blocked && state.prefs.blocked[key]) delete state.prefs.blocked[key];
    savePrefs(true);
    try {
      await sendToTab({ type: 'JC_SET_BLOCKED', blocked: state.prefs.blocked });
    } catch (e) {}
    renderBlockedList();
    loadMeta(false);
    toast('已取消屏蔽，刷新或再次触发请求后会重新捕获');
  }

  function renderBlockedList() {
    var box = $('blockedList');
    if (!box) return;
    box.textContent = '';
    var map = state.prefs.blocked || {};
    var keys = Object.keys(map);
    if (!keys.length) {
      box.appendChild(el('div', 'blocked-empty', '暂无屏蔽接口。在分组右侧点 ⊘ 即可屏蔽'));
      return;
    }
    keys.sort(function (a, b) {
      return (map[b].time || 0) - (map[a].time || 0);
    });
    keys.forEach(function (k) {
      var info = map[k] || {};
      var item = el('div', 'blocked-item');
      var txt = el('span', 'blocked-text', (info.method ? info.method + ' ' : '') + (info.path || k));
      txt.title = (info.host ? info.host : '') + (info.path || k);
      var btn = el('button', 'blocked-remove', '取消');
      btn.type = 'button';
      btn.title = '取消屏蔽该接口';
      btn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        unblockInterface(k);
      });
      item.appendChild(txt);
      item.appendChild(btn);
      box.appendChild(item);
    });
  }

  /* ---------------- 与内容脚本通信 ---------------- */
  function sendToTab(msg) {
    return new Promise(function (resolve, reject) {
      if (state.tabId == null) {
        reject(new Error('没有可用的标签页'));
        return;
      }
      try {
        chrome.tabs.sendMessage(state.tabId, msg, function (resp) {
          var err = chrome.runtime.lastError;
          if (err) {
            reject(new Error(err.message || '页面未响应'));
            return;
          }
          resolve(resp);
        });
      } catch (e) {
        reject(e);
      }
    });
  }

  /* ---------------- 初始化 ---------------- */
  async function init() {
    var params = new URLSearchParams(location.search);
    var embedded = params.get('float') === '1' || window.top !== window.self;
    if (params.get('standalone') === '1') {
      state.mode = 'standalone';
      document.body.classList.add('standalone');
    } else if (embedded) {
      state.mode = 'embedded';
      document.body.classList.add('embedded');
    } else {
      state.mode = 'sidepanel';
      document.body.classList.add('sidepanel');
    }
    var tabId = params.get('tabId') ? Number(params.get('tabId')) : null;
    var explicitTab = tabId != null && isFinite(tabId);
    if (!explicitTab) tabId = null;

    /* 真正的右侧 Side Panel 不是标签页（tabs.getCurrent() 为空）：绑定当前窗口的激活标签页，
       并在用户切换标签页 / 页面跳转后自动重连；popup.html 被当普通标签页打开时仍走「最近访问的 http 页面」回退 */
    var selfTab = null;
    try { selfTab = await chrome.tabs.getCurrent(); } catch (e) {}
    state.autoTab = !explicitTab && (params.get('autoTab') === '1' || (state.mode === 'sidepanel' && !selfTab));
    if (state.autoTab) {
      try {
        var win = await chrome.windows.getCurrent();
        state.windowId = win && win.id != null ? win.id : null;
      } catch (e) {
        state.windowId = null;
      }
    }

    if (tabId == null) {
      try {
        var tabs = await chrome.tabs.query({ active: true, currentWindow: true });
        var active = tabs[0] || null;
        if (!state.autoTab) {
          var selfPrefix = chrome.runtime.getURL('');
          // 如果当前激活页是扩展自身（或拿不到 URL），改找最近访问的 http(s) 页面
          if (!active || !active.url || active.url.indexOf(selfPrefix) === 0) {
            var all = await chrome.tabs.query({});
            var cands = all.filter(function (t) {
              return /^https?:/i.test(t.url || '');
            });
            cands.sort(function (a, b) {
              return (b.lastAccessed || 0) - (a.lastAccessed || 0);
            });
            if (cands[0]) active = cands[0];
          }
        }
        tabId = active && active.id != null ? active.id : null;
      } catch (e) {
        tabId = null;
      }
    }
    state.tabId = tabId;

    if (tabId != null) {
      try {
        var tabInfo = await chrome.tabs.get(tabId);
        state.siteHost = hostOf(tabInfo && tabInfo.url);
      } catch (e) {
        state.siteHost = '';
      }
    }

    await loadPrefs();
    applyTheme(state.prefs.theme);
    updateOnboardBar();
    bindEvents();
    initTooltips();
    if (state.autoTab) bindTabTracking();
    $('dedupeToggle').checked = state.prefs.dedupe;
    $('redactToggle').checked = !!state.prefs.redact;
    $('cookieToggle').checked = !!state.prefs.cookies;
    $('persistToggle').checked = !!state.prefs.persist;
    loadSiteRules();
    initSplitter();
    renderSiteCats();
    renderSiteFilters();
    renderSiteMgr();
    await loadMeta(true);

    clearInterval(state.pollTimer);
    state.pollTimer = setInterval(function () {
      loadMeta(false);
    }, 1500);
    window.addEventListener('unload', function () {
      clearInterval(state.pollTimer);
    });
    window.addEventListener('pagehide', flushPendingPrefs);
    window.addEventListener('beforeunload', flushPendingPrefs);
  }

  function mergeEntries(remote) {
    var map = new Map();
    (remote || []).forEach(function (e) {
      if (e && e.id) map.set(e.id, e);
    });
    (state.localEntries || []).forEach(function (e) {
      if (e && e.id) map.set(e.id, e);
    });
    var out = Array.from(map.values());
    out.sort(function (a, b) {
      return (a.time || 0) - (b.time || 0);
    });
    return out;
  }

  function findLocalEntry(id) {
    for (var i = 0; i < state.localEntries.length; i++) {
      if (state.localEntries[i].id === id) return state.localEntries[i];
    }
    return null;
  }

  /* ---------------- 站点过滤规则 ---------------- */
  function compileRuleLines(text) {
    var out = [];
    String(text || '').split(/\r?\n/).forEach(function (line) {
      var s = line.trim();
      if (!s) return;
      try { out.push(new RegExp(s, 'i')); } catch (e) {}
    });
    return out;
  }

  function loadSiteRules() {
    var saved = (state.prefs.filterRules || {})[state.siteHost] || null;
    state.filterRules = {
      include: saved && saved.include ? String(saved.include) : '',
      exclude: saved && saved.exclude ? String(saved.exclude) : '',
      sameHost: !!(saved && saved.sameHost)
    };
    $('ruleInclude').value = state.filterRules.include;
    $('ruleExclude').value = state.filterRules.exclude;
    $('ruleSameHost').checked = state.filterRules.sameHost;
    state.compiledRules = {
      include: compileRuleLines(state.filterRules.include),
      exclude: compileRuleLines(state.filterRules.exclude)
    };
  }

  function saveSiteRules() {
    if (!state.prefs.filterRules) state.prefs.filterRules = {};
    var key = state.siteHost || '';
    var rule = {
      include: state.filterRules.include,
      exclude: state.filterRules.exclude,
      sameHost: state.filterRules.sameHost
    };
    if (rule.include || rule.exclude || rule.sameHost) state.prefs.filterRules[key] = rule;
    else delete state.prefs.filterRules[key];
    savePrefs(true);
    state.compiledRules = {
      include: compileRuleLines(rule.include),
      exclude: compileRuleLines(rule.exclude)
    };
    renderList(false);
  }

  function matchesRules(e) {
    var r = state.filterRules;
    if (!r) return true;
    if (r.sameHost && state.siteHost && hostOf(e.url) !== state.siteHost) return false;
    var target = String(e.url || '') + ' ' + String(e.method || '');
    var inc = state.compiledRules.include;
    if (inc.length && !inc.some(function (re) { return re.test(target); })) return false;
    var exc = state.compiledRules.exclude;
    if (exc.length && exc.some(function (re) { return re.test(target); })) return false;
    return true;
  }

  /* ---------------- 侧边面板：自动跟随当前标签页 ---------------- */
  function resetTabState() {
    state.connected = false;
    state.entries = [];
    state.entriesSignature = '';
    state.paused = false;
    state.dropped = 0;
    state.currentId = null;
    state.current = null;
    state.view = null;
    state.currentMetaTime = 0;
    state.selectedIds.clear();
    state.configs.clear();
    state.expandedGroups.clear();
    state.contentHits = new Map();
    state.contentSearching = false;
    state.searchIndex = null;
    clearTimeout(state.searchTimer);
    if (state.replayRunning && state.replayAbort) { try { state.replayAbort.abort(); } catch (e) {} }
    if (!$('replayPanel').hidden && !state.replayRunning) $('replayPanel').hidden = true;
  }

  async function switchTab(tabId) {
    if (tabId == null || tabId === state.tabId) return;
    state.tabId = tabId;
    resetTabState();
    try {
      var tab = await chrome.tabs.get(tabId);
      state.siteHost = hostOf(tab && tab.url);
    } catch (e) {
      state.siteHost = '';
    }
    loadSiteRules();
    renderAll();
    await loadMeta(true);
  }

  async function refreshActiveTab(force) {
    if (!state.autoTab || state.rebinding) return;
    var now = Date.now();
    if (!force && now - state.lastRebindAt < 1000) return;
    state.lastRebindAt = now;
    state.rebinding = true;
    try {
      var cur = await chrome.tabs.query({ active: true, currentWindow: true });
      var active = cur[0] || null;
      if (active && active.id != null && active.id !== state.tabId) {
        state.rebinding = false;
        await switchTab(active.id);
      }
    } catch (e) {
    } finally {
      state.rebinding = false;
    }
  }

  var metaReloadTimer = null;
  function scheduleMetaReload(delay, first) {
    if (metaReloadTimer) clearTimeout(metaReloadTimer);
    metaReloadTimer = setTimeout(function () {
      metaReloadTimer = null;
      loadMeta(!!first);
    }, delay);
  }

  function bindTabTracking() {
    try {
      chrome.tabs.onActivated.addListener(function (info) {
        if (state.windowId != null && info.windowId != null && info.windowId !== state.windowId) return;
        switchTab(info.tabId);
      });
      chrome.tabs.onUpdated.addListener(function (tabId, changeInfo, tab) {
        if (tabId !== state.tabId) return;
        if (changeInfo.status === 'loading') {
          /* 标签页刷新 / 跳转：旧文档的捕获已清空，先重置，等新文档注入后再连 */
          if (tab && tab.url) state.siteHost = hostOf(tab.url);
          resetTabState();
          renderAll();
          scheduleMetaReload(450, true);
        } else if (changeInfo.url && tab) {
          /* SPA 改地址（pushState / hash）：文档没重载，只更新站点规则，不清空已捕获记录 */
          state.siteHost = hostOf(tab.url);
          loadSiteRules();
        } else if (changeInfo.status === 'complete') {
          scheduleMetaReload(250, !state.connected);
        }
      });
      chrome.tabs.onRemoved.addListener(function (tabId) {
        if (tabId !== state.tabId) return;
        state.tabId = null;
        resetTabState();
        renderAll();
        refreshActiveTab(true);
      });
    } catch (e) {}
  }

  /*
   * 扩展安装 / 重载之前就打开的旧页面没有内容脚本（旧脚本已随扩展失效），
   * 面板连不上时按需补注入一次，然后重试；这样用户不必刷新页面。
   * 同一标签页 2.5 秒内只尝试一次，chrome:// 等不允许注入的页面会静默失败。
   */
  var injectTriedAt = Object.create(null);

  async function ensureContentScript(tabId) {
    if (tabId == null || !chrome.scripting || !chrome.scripting.executeScript) return false;
    var now = Date.now();
    if (injectTriedAt[tabId] && now - injectTriedAt[tabId] < 2500) return false;
    injectTriedAt[tabId] = now;
    var target = { tabId: tabId, allFrames: true };
    try {
      await chrome.scripting.executeScript({ target: target, files: ['src/main-world.js'], world: 'MAIN' });
    } catch (e) {
      /* 页面受限或主世界钩子已存在（旧页面主世界仍保留 __JC_HOOKED__ 钩子），继续尝试隔离世界脚本 */
    }
    try {
      await chrome.scripting.executeScript({ target: target, files: ['src/flatten.js', 'src/content.js'] });
      return true;
    } catch (e) {
      return false;
    }
  }

  async function loadMeta(first) {
    var res = null;
    var prevConnected = state.connected;
    try {
      res = await sendToTab({ type: 'JC_GET_META' });
    } catch (e) {
      res = null;
    }
    if (!res || !Array.isArray(res.entries)) {
      /* 旧页面没有内容脚本：补注入后重试一次 */
      var injected = false;
      try { injected = await ensureContentScript(state.tabId); } catch (err) { injected = false; }
      if (injected) {
        await new Promise(function (r) { setTimeout(r, 60); });
        try { res = await sendToTab({ type: 'JC_GET_META' }); } catch (e2) { res = null; }
      }
    }
    if (!res || !Array.isArray(res.entries)) {
      state.connected = false;
      state.entries = mergeEntries([]);
      state.paused = false;
      state.dropped = 0;
      state.entriesSignature = '';
      if (!state.localEntries.length) {
        state.currentId = null;
        state.current = null;
        state.view = null;
        state.currentMetaTime = 0;
      }
      renderAll();
      if (state.autoTab) refreshActiveTab(false);
      return;
    }
    state.connected = true;

    var entries = mergeEntries(res.entries || []);
    state.entries = entries;
    state.paused = !!res.paused;
    state.dropped = res.dropped || 0;
    state.dedupe = !!res.dedupe;
    state.dedupeMode = res.dedupeMode === 'path' ? 'path' : 'url';
    if ($('persistToggle') && $('persistToggle').checked !== !!res.persist) $('persistToggle').checked = !!res.persist;
    if ($('dedupeMode').value !== state.dedupeMode) {
      $('dedupeMode').value = state.dedupeMode;
      try { void sendToTab({ type: 'JC_SET_DEDUPE_MODE', mode: state.dedupeMode }); } catch (e) {}
    }
    state.locate = !!res.locate;
    state.floatOpen = !!res.floatOpen;
    if ($('dedupeToggle').checked !== state.dedupe) $('dedupeToggle').checked = state.dedupe;
    updateLocateBtn();
    updateFloatBtn();
    if (res.lastLocate && res.lastLocate.seq !== state.lastLocateSeq) {
      state.lastLocateSeq = res.lastLocate.seq;
      applyLocate(res.lastLocate);
    }

    var alive = new Set(entries.map(function (e) {
      return e.id;
    }));
    state.selectedIds.forEach(function (id) {
      if (!alive.has(id)) state.selectedIds.delete(id);
    });
    if (state.currentId && !alive.has(state.currentId)) {
      state.currentId = null;
      state.current = null;
      state.view = null;
      state.currentMetaTime = 0;
    }

    var sig = entries.map(function (e) {
      return e.id + ':' + e.time;
    }).join('|');
    var changed = sig !== state.entriesSignature;
    state.entriesSignature = sig;
    if (changed && state.filter.trim().length >= 2) {
      /* 捕获列表变化时，同步刷新「按结果搜索」的命中 */
      scheduleContentSearch(260);
    }

    renderTop();
    renderList(!first && !changed);
    renderBatch();
    updatePauseBtn();

    if (first || (state.connected && !prevConnected)) {
      /* 首次加载 / 断线后重新连上（标签页加载完成）：自动选中最新一条 */
      if (entries.length && !state.currentId) {
        selectEntry(entries[entries.length - 1].id);
      } else if (!entries.length) {
        renderDetail();
      }
    } else if (!state.currentId) {
      renderDetail();
    }

    // 去重模式下同 URL 新响应会复用原 id；若内容更新时间变了，自动刷新当前详情
    var currentMeta = state.currentId ? findEntry(state.currentId) : null;
    if (!first && currentMeta && state.current && !state.loadingEntry && currentMeta.time !== state.currentMetaTime) {
      state.current = null;
      state.view = null;
      selectEntry(state.currentId);
    }
  }

  /* ---------------- 顶栏 / 列表 ---------------- */
  function renderTop() {
    $('statCount').textContent = String(state.entries.length);
    var dropped = $('statDropped');
    if (state.dropped > 0) {
      dropped.hidden = false;
      dropped.textContent = '（已忽略 ' + state.dropped + ' 条）';
    } else {
      dropped.hidden = true;
      dropped.textContent = '';
    }
  }

  function updatePauseBtn() {
    var b = $('pauseBtn');
    b.textContent = state.paused ? '继续捕获' : '暂停捕获';
    b.classList.toggle('active', state.paused);
    b.title = state.paused ? '已暂停：新的响应不会被记录，已捕获的保留' : '暂停记录新的响应（已捕获的保留）';
  }

  function updateLocateBtn() {
    var b = $('locateBtn');
    b.classList.toggle('active', state.locate);
    b.textContent = state.locate ? '定位中' : '定位';
    b.title = state.locate ? '定位模式已开启：点击页面元素匹配接口数据；再次点击关闭' : '开启后点击页面元素，自动匹配包含该文本的接口与数据行';
  }

  function updateFloatBtn() {
    $('floatBtn').classList.toggle('active', state.floatOpen);
  }

  function matchesFilter(e, f) {
    if (!f) return true;
    if (e.url && e.url.toLowerCase().indexOf(f) !== -1) return true;
    if (e.method && e.method.toLowerCase().indexOf(f) !== -1) return true;
    if (String(e.status) === f) return true;
    return false;
  }

  function makeItem(e, child) {
    var item = el('div', 'entry-item' + (child ? ' child' : ''));
    item.dataset.id = e.id;
    if (e.id === state.currentId) item.classList.add('active');

    var cb = el('input', 'pick');
    cb.type = 'checkbox';
    cb.checked = state.selectedIds.has(e.id);
    cb.setAttribute('data-tip', '勾选后可在底部批量导出');
    cb.setAttribute('aria-label', '选择该请求');
    cb.addEventListener('click', function (ev) {
      ev.stopPropagation();
    });
    cb.addEventListener('change', function () {
      if (cb.checked) state.selectedIds.add(e.id);
      else state.selectedIds.delete(e.id);
      renderBatch();
    });

    var main = el('div', 'entry-main');
    var line1 = el('div', 'entry-line1');
    line1.appendChild(methodBadge(e.method));
    var name = el('span', 'entry-name', displayPath(e.url));
    name.title = e.url;
    line1.appendChild(name);
    var best = e.tables && e.tables[0];
    line1.appendChild(el('span', 'entry-rows', best ? best.rows + ' 行' : '—'));
    var remove = el('button', 'entry-remove', '×');
    remove.type = 'button';
    remove.setAttribute('data-tip', '从列表删除这条记录');
    remove.setAttribute('aria-label', '删除该请求');
    remove.addEventListener('click', function (ev) {
      ev.stopPropagation();
      removeEntry(e.id);
    });
    line1.appendChild(remove);

    var line2 = el('div', 'entry-line2');
    var host = el('span', 'entry-host', hostOf(e.url));
    host.title = e.url;
    line2.appendChild(host);
    var parts = [];
    if (best) parts.push({ text: best.cols + ' 列' });
    var ch = state.contentHits && state.contentHits.get(e.id);
    if (ch) parts.push({ text: ch.rows > 0 ? '数据命中 ' + ch.rows + ' 行' : '结果命中', hit: true });
    if (e.replayPages) parts.push({ text: e.replayTableRows ? '表格批量 ' + e.replayTableRows + ' 行' : (e.replayBatch ? '批量 ' + e.replayPages + ' 值' : '合并 ' + e.replayPages + ' 页') });
    if (e.harImported) parts.push({ text: 'HAR' });
    if (e.status && e.status >= 400) parts.push({ text: 'HTTP ' + e.status, err: true });
    parts.push({ text: fmtSize(e.size) });
    parts.push({ text: fmtTime(e.time) });
    parts.forEach(function (p) {
      line2.appendChild(el('span', 'sep', '·'));
      line2.appendChild(el('span', p.err ? 'err' : (p.hit ? 'hit' : ''), p.text));
    });

    main.appendChild(line1);
    main.appendChild(line2);
    item.appendChild(cb);
    item.appendChild(main);
    item.addEventListener('click', function () {
      selectEntry(e.id);
    });
    return item;
  }

  function groupKey(e) {
    try {
      var u = new URL(e.url);
      return e.method + ' ' + u.origin + u.pathname;
    } catch (err) {
      return e.method + ' ' + String(e.url || '').split('?')[0];
    }
  }

  function groupPath(e) {
    try {
      var u = new URL(e.url);
      return u.pathname || '/';
    } catch (err) {
      return String(e.url || '').split('?')[0];
    }
  }

  function buildGroups(list) {
    var map = new Map();
    list.forEach(function (e) {
      var key = groupKey(e);
      if (!map.has(key)) {
        map.set(key, { key: key, method: e.method, path: groupPath(e), host: hostOf(e.url), entries: [] });
      }
      map.get(key).entries.push(e);
    });
    var groups = Array.from(map.values());
    groups.sort(function (a, b) {
      var fa = isFavorite(a.key) ? 1 : 0;
      var fb = isFavorite(b.key) ? 1 : 0;
      if (fa !== fb) return fb - fa;
      return (b.entries[0].time || 0) - (a.entries[0].time || 0);
    });
    return groups;
  }

  function makeGroupHeader(g) {
    var filterActive = !!state.filter.trim();
    var expanded = filterActive || state.expandedGroups.has(g.key);
    var header = el('div', 'group-item' + (expanded ? ' expanded' : ''));
    header.dataset.key = g.key;

    var cb = el('input', 'group-pick');
    cb.type = 'checkbox';
    var picked = g.entries.filter(function (e) { return state.selectedIds.has(e.id); }).length;
    cb.checked = picked === g.entries.length && picked > 0;
    cb.indeterminate = picked > 0 && picked < g.entries.length;
    cb.setAttribute('data-tip', '勾选该接口下全部请求（用于底部批量导出）');
    cb.addEventListener('click', function (ev) { ev.stopPropagation(); });
    cb.addEventListener('change', function () {
      g.entries.forEach(function (e) {
        if (cb.checked) state.selectedIds.add(e.id);
        else state.selectedIds.delete(e.id);
      });
      renderList(true);
      renderBatch();
    });

    var arrow = el('span', 'group-arrow', expanded ? '▾' : '▸');
    var main = el('div', 'group-main');
    var line1 = el('div', 'group-line1');
    line1.appendChild(methodBadge(g.method));
    var path = el('span', 'group-path', g.path);
    path.title = g.host + g.path;
    line1.appendChild(path);
    var latest = g.entries[0];
    var best = latest.tables && latest.tables[0];
    var line2 = el('div', 'group-line2');
    line2.appendChild(el('span', 'entry-host', g.host));
    var sm = getSiteMeta(g.host);
    if (sm.cat) {
      var catChip = el('button', 'site-chip', sm.cat);
      catChip.type = 'button';
      catChip.title = '站点分类：' + sm.cat + '（点击修改分类与标签）';
      catChip.addEventListener('click', function (ev) {
        ev.stopPropagation();
        openSiteMeta(g.host);
      });
      line2.appendChild(catChip);
    }
    sm.tags.slice(0, 2).forEach(function (t) {
      var tagChip = el('button', 'site-chip tag', '#' + t);
      tagChip.type = 'button';
      tagChip.title = '站点标签：' + t + '（点击修改分类与标签）';
      tagChip.addEventListener('click', function (ev) {
        ev.stopPropagation();
        openSiteMeta(g.host);
      });
      line2.appendChild(tagChip);
    });
    if (sm.tags.length > 2) line2.appendChild(el('span', 'entry-host', '+' + (sm.tags.length - 2)));
    if (sm.cat || sm.tags.length) line2.classList.add('has-meta');
    line2.appendChild(el('span', 'sep', '·'));
    line2.appendChild(el('span', '', best ? best.rows + ' 行' : '—'));
    line2.appendChild(el('span', 'sep', '·'));
    line2.appendChild(el('span', 'group-count', g.entries.length + ' 次'));
    line2.appendChild(el('span', 'sep', '·'));
    line2.appendChild(el('span', '', fmtTime(latest.time)));
    main.appendChild(line1);
    main.appendChild(line2);

    var fav = isFavorite(g.key);
    var star = el('button', 'group-star' + (fav ? ' active' : ''), fav ? '★' : '☆');
    star.type = 'button';
    star.setAttribute('data-tip', fav ? '取消收藏该接口' : '收藏该接口：收藏后可点顶部「只看收藏」快速筛出来');
    star.setAttribute('aria-label', fav ? '取消收藏' : '收藏接口');
    star.addEventListener('click', function (ev) {
      ev.stopPropagation();
      toggleFavorite(g.key);
    });

    var latestBtn = el('button', 'group-latest', '›');
    latestBtn.type = 'button';
    latestBtn.setAttribute('data-tip', '查看该接口最新一次响应');
    latestBtn.setAttribute('aria-label', '查看最新一次响应');
    latestBtn.addEventListener('click', function (ev) {
      ev.stopPropagation();
      state.expandedGroups.add(g.key);
      selectEntry(latest.id);
      renderList(true);
    });

    header.appendChild(cb);
    header.appendChild(arrow);
    header.appendChild(main);
    var blk = el('button', 'group-block', '⊘');
    blk.type = 'button';
    blk.setAttribute('data-tip', '屏蔽该接口：不再捕获它的响应（可在 设置 → 已屏蔽的接口 里取消）');
    blk.setAttribute('aria-label', '屏蔽接口');
    blk.addEventListener('click', function (ev) {
      ev.stopPropagation();
      blockInterface(g.key, { method: g.method, host: g.host, path: g.path });
    });

    header.appendChild(blk);
    header.appendChild(star);
    header.appendChild(latestBtn);
    header.addEventListener('click', function () {
      if (state.expandedGroups.has(g.key)) state.expandedGroups.delete(g.key);
      else state.expandedGroups.add(g.key);
      renderList(true);
    });
    return header;
  }

  function collectVisibleEntries() {
    var f = state.filter.trim().toLowerCase();
    var out = [];
    for (var i = state.entries.length - 1; i >= 0; i--) {
      var e = state.entries[i];
      if (!matchesRules(e)) continue;
      var urlHit = matchesFilter(e, f);
      var dataHit = !!(f && state.contentHits && state.contentHits.has(e.id));
      if (!urlHit && !dataHit) continue;
      if (!siteMatchesFilter(hostOf(e.url))) continue;
      if (state.favoritesOnly && !isFavorite(groupKey(e))) continue;
      out.push(e);
    }
    return out;
  }

  function renderList(keepScroll) {
    var list = $('entryList');
    var prevScroll = keepScroll ? list.scrollTop : 0;
    list.textContent = '';

    var f = state.filter.trim().toLowerCase();
    var filtered = collectVisibleEntries();

    var shown = 0;
    var groupCount = 0;
    var allExpanded = false;
    if (state.grouped) {
      var groups = buildGroups(filtered);
      groupCount = groups.length;
      allExpanded = groups.length > 0 && groups.every(function (g) { return !!f || state.expandedGroups.has(g.key); });
      groups.forEach(function (g) {
        list.appendChild(makeGroupHeader(g));
        var expanded = !!f || state.expandedGroups.has(g.key);
        if (expanded) {
          var childWrap = el('div', 'group-children');
          var cap = el('div', 'children-caption');
          cap.appendChild(el('span', 'children-caption-line'));
          cap.appendChild(el('span', 'children-caption-text', '该接口的 ' + g.entries.length + ' 次请求' + (f ? ' · 筛选命中' : '')));
          childWrap.appendChild(cap);
          g.entries.forEach(function (e) {
            childWrap.appendChild(makeItem(e, true));
            shown++;
          });
          list.appendChild(childWrap);
        } else {
          shown += g.entries.length;
        }
      });
    } else {
      filtered.forEach(function (e) { list.appendChild(makeItem(e, false)); shown++; });
    }

    if (!filtered.length) {
      var text;
      if (!state.connected) text = '未连接到当前页面';
      else if (!state.entries.length) text = '还没有捕获到 JSON 响应';
      else if (state.favoritesOnly) text = '还没有收藏接口，点击分组右侧星标收藏';
      else if (state.contentSearching) text = '正在搜索结果内容…';
      else text = '没有匹配的请求或结果内容';
      list.appendChild(el('div', 'list-empty', text));
    }

    var foot = $('listFoot');
    if (!state.connected) {
      foot.textContent = state.autoTab ? '请切换到普通网页，面板会自动连接' : '请切换到普通网页后刷新';
    } else if (state.entries.length) {
      var favCount = Object.keys(state.prefs.favorites || {}).length;
      var suffix = favCount ? ' · 收藏 ' + favCount : '';
      if (f && state.contentHits.size) suffix += ' · 结果命中 ' + state.contentHits.size + ' 个接口';
      if (f && state.contentSearching) suffix += ' · 正在搜结果内容…';
      foot.textContent = state.grouped
        ? '共 ' + state.entries.length + ' 个请求 · ' + groupCount + ' 个接口' + suffix + ' · 最多保留 300 条'
        : '共 ' + state.entries.length + ' 个请求 · 最新在上' + suffix + ' · 最多保留 300 条';
    } else {
      foot.textContent = '刷新页面后，JSON 接口会出现在这里';
    }

    var expandBtn = $('expandAllBtn');
    expandBtn.hidden = !state.grouped;
    expandBtn.textContent = allExpanded ? '全部收起' : '全部展开';
    expandBtn.classList.toggle('active', allExpanded);
    expandBtn.title = allExpanded ? '收起所有接口下的请求列表' : '展开所有接口下的请求列表';
    state.groupExpandAll = allExpanded;

    if (keepScroll) list.scrollTop = prevScroll;
  }

  /* ---------------- 按结果搜索：在已捕获的响应内容里找对应接口 ---------------- */
  function searchIndexSig() {
    return state.entriesSignature + '|' + state.localEntries.map(function (e) {
      return e.id + ':' + (e.time || 0);
    }).join(',');
  }

  function ensureSearchIndex() {
    var sig = searchIndexSig();
    if (state.searchIndex && state.searchIndex.sig === sig) return Promise.resolve(state.searchIndex);
    var remote = sendToTab({ type: 'JC_GET_ALL_FULL' }).then(function (res) {
      return (res && Array.isArray(res.entries)) ? res.entries : [];
    }).catch(function () { return []; });
    var local = state.localEntries.map(function (le) {
      return { id: le.id, json: le.json || null, html: le.html || null };
    });
    return remote.then(function (list) {
      var map = new Map();
      var all = list.concat(local);
      all.forEach(function (x) {
        if (!x || !x.id) return;
        var lower = '';
        if (x.json) {
          try { lower += JSON.stringify(x.json).toLowerCase(); } catch (e) {}
        }
        if (x.html) lower += '\n' + String(x.html).toLowerCase();
        map.set(x.id, { json: x.json || null, html: x.html || null, lower: lower });
      });
      var idx = { sig: sig, map: map };
      state.searchIndex = idx;
      return idx;
    });
  }

  function computeContentHits(q) {
    var hits = new Map();
    var terms = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length || !state.searchIndex) return hits;
    var map = state.searchIndex.map;
    state.entries.forEach(function (e) {
      var item = map.get(e.id);
      if (!item || !item.lower) return;
      if (!terms.every(function (t) { return item.lower.indexOf(t) !== -1; })) return;
      var cur = { json: item.json, html: item.html, tables: e.tables || [] };
      var rowsHit = 0;
      var tablesHit = [];
      (e.tables || []).forEach(function (tb) {
        if (!tb || !tb.rows) return;
        var view = tableView(cur, tb.path);
        if (!view.columns.length) return;
        var matched = filterRowsByTerms(view.columns, view.rows, q).length;
        if (matched > 0) {
          rowsHit += matched;
          tablesHit.push({ path: tb.path, rows: matched });
        }
      });
      if (!tablesHit.length && (!e.tables || !e.tables.length || rowsHit === 0)) {
        var firstPath = e.tables && e.tables[0] ? e.tables[0].path : '$';
        tablesHit.push({ path: firstPath, rows: 0 });
      }
      hits.set(e.id, { rows: rowsHit, tables: tablesHit });
    });
    return hits;
  }

  function clearContentSearch() {
    clearTimeout(state.searchTimer);
    state.searchSeq++;
    state.contentSearching = false;
    if (state.contentHits.size) {
      state.contentHits = new Map();
      renderList(true);
    }
  }

  /* 清空搜索时移除所有接口上由结果搜索临时写入行筛选的关键词，恢复各接口自己的行筛选 */
  function resetSearchTerms() {
    var changed = false;
    state.configs.forEach(function (cfg) {
      if (cfg && cfg.searchTerm) {
        cfg.searchTerm = '';
        changed = true;
      }
    });
    if (changed && state.current && $('detail') && !$('detail').hidden) renderDetail();
  }

  function runContentSearchNow() {
    var q = state.filter.trim();
    var seq = ++state.searchSeq;
    if (q.length < 2) {
      state.contentSearching = false;
      if (state.contentHits.size) state.contentHits = new Map();
      resetSearchTerms();
      renderList(true);
      return;
    }
    if (!state.connected && !state.localEntries.length) {
      state.contentSearching = false;
      renderList(true);
      return;
    }
    state.contentSearching = true;
    var itemsBefore = state.contentHits.size;
    if (itemsBefore) state.contentHits = new Map();
    renderList(true);
    ensureSearchIndex().then(function (idx) {
      if (seq !== state.searchSeq) return;
      if (String(state.filter).trim() !== q) return;
      state.contentHits = computeContentHits(q);
      state.contentSearching = false;
      // 当前打开的接口正好被内容命中（且 URL 没命中）：自动把关键词填进行筛选，立刻看到命中行（临时，不写入记忆配置）
      var meta = state.currentId ? findEntry(state.currentId) : null;
      if (meta && state.current && state.contentHits.has(meta.id) && !matchesFilter(meta, q.toLowerCase())) {
        var cfg = currentConfig();
        if (cfg && currentRowFilter(cfg) !== q) {
          cfg.searchTerm = q;
          if ($('rowFilterInput')) $('rowFilterInput').value = q;
          renderPreview();
        }
      }
      renderList(true);
    }).catch(function () {
      if (seq !== state.searchSeq) return;
      state.contentSearching = false;
      renderList(true);
    });
  }

  function scheduleContentSearch(delay) {
    clearTimeout(state.searchTimer);
    var q = String(state.filter || '').trim();
    if (q.length < 2) {
      state.searchSeq++;
      state.contentSearching = false;
      if (state.contentHits.size) {
        state.contentHits = new Map();
        renderList(true);
      }
      resetSearchTerms();
      return;
    }
    state.contentSearching = true;
    state.searchTimer = setTimeout(runContentSearchNow, delay == null ? 220 : delay);
  }

  /* 从结果搜索点开的接口：把关键词临时填进「筛选行」，高亮命中行（不写入记忆配置） */
  function applyContentSearchFilter(id) {
    var q = state.filter.trim();
    if (q.length < 2) return;
    var meta = findEntry(id);
    if (!meta) return;
    if (matchesFilter(meta, q.toLowerCase())) return;
    if (!state.contentHits || !state.contentHits.has(id)) return;
    var cfg = currentConfig();
    if (cfg && currentRowFilter(cfg) !== q) cfg.searchTerm = q;
  }

  function updateActiveHighlight() {
    var items = $('entryList').querySelectorAll('.entry-item');
    for (var i = 0; i < items.length; i++) {
      items[i].classList.toggle('active', items[i].dataset.id === state.currentId);
    }
  }

  function syncPickBoxes() {
    var items = $('entryList').querySelectorAll('.entry-item');
    for (var i = 0; i < items.length; i++) {
      var cb = items[i].querySelector('input.pick');
      if (cb) cb.checked = state.selectedIds.has(items[i].dataset.id);
    }
  }

  function renderBatch() {
    var n = state.selectedIds.size;
    var info = $('batchInfo');
    if (n === 0) {
      info.textContent = '勾选左侧方框，可把多个请求导出成一个 Excel 的多个 Sheet';
    } else {
      var rows = 0;
      state.entries.forEach(function (e) {
        if (state.selectedIds.has(e.id) && e.tables && e.tables[0]) rows += e.tables[0].rows;
      });
      info.textContent = '已勾选 ' + n + ' 个请求 · 约 ' + rows + ' 行 · 每个请求一个 Sheet';
    }
    $('batchExportBtn').disabled = n === 0;

    var all = $('batchAll');
    var ids = state.entries.map(function (e) {
      return e.id;
    });
    var picked = ids.filter(function (id) {
      return state.selectedIds.has(id);
    }).length;
    all.disabled = ids.length === 0;
    all.checked = ids.length > 0 && picked === ids.length;
    all.indeterminate = picked > 0 && picked < ids.length;
  }

  /* ---------------- 详情 ---------------- */
  function emptyShownSet(saved) {
    return new Set(saved && Array.isArray(saved.emptyShown) ? saved.emptyShown : []);
  }

  function normalizeConds(list) {
    if (!Array.isArray(list)) return [];
    var validOps = {};
    COND_OPS.forEach(function (o) { validOps[o[0]] = 1; });
    var out = [];
    list.forEach(function (c) {
      if (!c || typeof c !== 'object') return;
      var col = c.col == null ? '' : String(c.col);
      if (!col) return;
      var op = validOps[c.op] ? c.op : 'contains';
      out.push({ col: col, op: op, val: c.val == null ? '' : String(c.val) });
    });
    return out;
  }

  function defaultDedupe() {
    return { key: '', keep: 'first' };
  }

  function normalizeDedupe(saved) {
    if (saved && typeof saved === 'object' && saved.key) {
      return { key: String(saved.key), keep: saved.keep === 'last' ? 'last' : 'first' };
    }
    return defaultDedupe();
  }

  /* 从字段记忆（profile）还原一份 cfg，配置面板未打开时批量导出等场景复用 */
  function cfgFromSaved(saved) {
    return {
      path: saved.path || '$',
      hidden: new Set(Array.isArray(saved.hidden) ? saved.hidden : []),
      rowFilter: saved.rowFilter ? String(saved.rowFilter) : '',
      emptyShown: emptyShownSet(saved),
      sort: saved.sort && saved.sort.key ? { key: saved.sort.key, dir: saved.sort.dir === 'desc' ? 'desc' : 'asc' } : null,
      renames: saved.renames && typeof saved.renames === 'object' ? Object.assign({}, saved.renames) : {},
      order: Array.isArray(saved.order) ? saved.order.slice() : null,
      widths: saved.widths && typeof saved.widths === 'object' ? Object.assign({}, saved.widths) : {},
      conds: normalizeConds(saved.conds),
      dedupe: normalizeDedupe(saved.dedupe)
    };
  }

  function ensureConfig() {
    var cur = state.current;
    if (!cur) return null;
    var cfg = state.configs.get(cur.id);
    var tables = cur.tables || [];
    if (!cfg) {
      var meta = findEntry(cur.id);
      var saved = meta ? state.prefs.profiles[profileKey(meta.url)] : null;
      cfg = saved && typeof saved === 'object' ? cfgFromSaved(saved) : {
        path: tables[0] ? tables[0].path : '$',
        hidden: new Set(),
        rowFilter: '',
        emptyShown: new Set(),
        sort: null,
        renames: {},
        order: null,
        widths: {},
        conds: [],
        dedupe: defaultDedupe()
      };
      if (!Array.isArray(cfg.conds)) cfg.conds = [];
      if (!cfg.dedupe) cfg.dedupe = defaultDedupe();
      if (saved && !saved.path && tables[0]) cfg.path = tables[0].path;
      /* 翻页合并条目：数据表根路径变成 $，沿用原接口保存的选表 / 列设置与行筛选 */
      if (saved && saved.path && !tables.some(function (t) {
        return t.path === cfg.path;
      })) {
        if (cur.replayPath && tables.some(function (t) {
          return t.path === cur.replayPath;
        })) {
          cfg.path = cur.replayPath;
        } else if (saved.path === '$' && tables.length && tables[0].kind === 'html') {
          /* 极端情况：合并条目曾把 $ 写回配置，打开原 HTML 表格条目时回落到第一个 HTML 表 */
          cfg.path = tables[0].path;
        }
      }
      state.configs.set(cur.id, cfg);
    }
    if (!tables.some(function (t) {
      return t.path === cfg.path;
    })) {
      cfg.path = tables[0] ? tables[0].path : '$';
      cfg.hidden = new Set();
      cfg.rowFilter = '';
      cfg.searchTerm = '';
      cfg.emptyShown = new Set();
      cfg.sort = null;
      cfg.renames = {};
      cfg.order = null;
      cfg.widths = {};
      cfg.conds = [];
      cfg.dedupe = defaultDedupe();
    }
    return cfg;
  }

  /* 按条目与表路径得到二维视图：HTML 表用表头列名 + 数据行，JSON 表按路径展开 */
  function tableView(cur, path) {
    if (!cur) return { columns: [], rows: [] };
    var tables = cur.tables || [];
    var meta = null;
    for (var i = 0; i < tables.length; i++) {
      if (tables[i].path === path) { meta = tables[i]; break; }
    }
    if (meta && meta.kind === 'html') {
      var htmlTables = typeof cur.html === 'string' ? FLAT.extractHtmlTables(cur.html) : [];
      for (var j = 0; j < htmlTables.length; j++) {
        if (htmlTables[j].path === path) {
          return {
            columns: htmlTables[j].columns.slice(),
            rows: htmlTables[j].data.map(function (r) { return r.slice(); })
          };
        }
      }
      return { columns: [], rows: [] };
    }
    try {
      return FLAT.flattenRows(FLAT.rowsAt(cur.json, path));
    } catch (e) {
      return { columns: [], rows: [] };
    }
  }

  /* 当前数据表是否可「全部展开」（HTML 表格 / 矩阵没有 JSON 字段可摊） */
  function tableMetaOf(cur, path) {
    var tables = (cur && cur.tables) || [];
    for (var i = 0; i < tables.length; i++) {
      if (tables[i].path === path) return tables[i];
    }
    return null;
  }

  function canFlattenTable(cur, path) {
    var meta = tableMetaOf(cur, path);
    if (!meta || meta.kind === 'html') return false;
    return !!(cur && cur.json);
  }

  /* 「全部展开」：把原始行按 FLAT.flattenAllRows 递归摊开（对象→点路径列，对象数组→每项一行） */
  function flattenTableView(cur, path) {
    try {
      var raw = FLAT.rowsAt(cur.json, path);
      var res = FLAT.flattenAllRows(raw);
      return { columns: res.columns, rows: res.rows, truncated: res.truncated, sourceRows: res.sourceRows };
    } catch (e) {
      return null;
    }
  }

  function computeView() {
    var cfg = currentConfig();
    if (!state.current || !cfg) {
      state.view = null;
      return;
    }
    state.flattenInfo = null;
    try {
      if (state.flatten) {
        var fv = flattenTableView(state.current, cfg.path);
        if (fv) {
          state.view = { columns: fv.columns, rows: fv.rows };
          state.flattenInfo = { truncated: !!fv.truncated, sourceRows: fv.sourceRows };
          return;
        }
        state.flatten = false;
      }
      state.view = tableView(state.current, cfg.path);
    } catch (e) {
      state.view = { columns: [], rows: [] };
    }
  }

  /* 切换主表「全部展开 / 恢复原表」 */
  function toggleFlattenAll() {
    var cfg = currentConfig();
    if (!state.current || !cfg || !state.view) return;
    if (!state.flatten && !canFlattenTable(state.current, cfg.path)) {
      toast('当前数据表是 HTML 表格，没有可展开的 JSON 字段');
      return;
    }
    state.flatten = !state.flatten;
    computeView();
    renderDetail();
    if (state.flatten) {
      var rows = state.view ? state.view.rows.length : 0;
      var cols = state.view ? state.view.columns.length : 0;
      var msg = '已全部展开：' + rows.toLocaleString() + ' 行 × ' + cols + ' 列';
      if (state.flattenInfo && state.flattenInfo.truncated) msg += '（超过 ' + FLAT.MAX_FLATTEN_ROWS + ' 行已截断）';
      toast(msg);
    } else {
      toast('已恢复原表');
    }
  }

  function rowCellText(v) {
    if (v === null || v === undefined) return '';
    return typeof v === 'object' ? FLAT.safeStringify(v) : String(v);
  }

  /* 行筛选：对可见列做不区分大小写的包含匹配，多个空格关键词为 AND */
  function filterRowsByTerms(columns, rows, filter) {
    var terms = String(filter || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return rows;
    return rows.filter(function (row) {
      var text = row.map(rowCellText).join(' ').toLowerCase();
      return terms.every(function (term) {
        return text.indexOf(term) !== -1;
      });
    });
  }

  /* 重复关键词过滤（与 filterRowsByTerms 一致，供带原始行引用的筛选复用） */
  function filterPairsByTerms(pairs, filter) {
    var terms = String(filter || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return pairs;
    return pairs.filter(function (p) {
      var text = p.row.map(rowCellText).join(' ').toLowerCase();
      return terms.every(function (term) {
        return text.indexOf(term) !== -1;
      });
    });
  }

  /* 列条件筛选（1.18）：按列 + 操作符 + 值过滤，多条条件同时满足 */
  function condOpLabel(op) {
    for (var i = 0; i < COND_OPS.length; i++) {
      if (COND_OPS[i][0] === op) return COND_OPS[i][1];
    }
    return op;
  }

  function condNeedsValue(op) {
    return op !== 'empty' && op !== 'notempty';
  }

  function condNum(v) {
    if (typeof v === 'number') return isFinite(v) ? v : null;
    var s = v === null || v === undefined ? '' : String(v).trim();
    if (s === '' || !isFinite(Number(s))) return null;
    return Number(s);
  }

  function cmpCondValues(a, b) {
    var na = condNum(a);
    var nb = condNum(b);
    if (na !== null && nb !== null) return na - nb;
    return String(a === null || a === undefined ? '' : a).localeCompare(String(b === null || b === undefined ? '' : b), 'zh-CN', { numeric: true, sensitivity: 'base' });
  }

  function matchCondition(v, cond) {
    var op = cond.op || 'contains';
    var val = cond.val === null || cond.val === undefined ? '' : String(cond.val);
    if (op === 'empty') return isEmptyValue(v);
    if (op === 'notempty') return !isEmptyValue(v);
    var text = rowCellText(v).trim();
    var lower = text.toLowerCase();
    var q = val.trim().toLowerCase();
    if (op === 'contains') return q === '' ? true : lower.indexOf(q) !== -1;
    if (op === 'notcontains') return q === '' ? true : lower.indexOf(q) === -1;
    if (op === 'eq') return lower === q;
    if (op === 'neq') return lower !== q;
    if (q === '') return true;
    var c = cmpCondValues(v, val);
    if (op === 'gt') return c > 0;
    if (op === 'gte') return c >= 0;
    if (op === 'lt') return c < 0;
    if (op === 'lte') return c <= 0;
    return true;
  }

  function activeCondList(cfg, keys) {
    if (!cfg || !Array.isArray(cfg.conds)) return [];
    return cfg.conds.filter(function (c) {
      return c && c.col && keys.indexOf(c.col) !== -1;
    });
  }

  /* 主键去重：按某列值判重（空值不参与去重，全部保留），保留首条或末条；items 为 { raw, row } 结构 */
  function applyDedupe(keys, items, dedupe) {
    if (!dedupe || !dedupe.key) return { rows: items, removed: 0 };
    var ki = keys.indexOf(dedupe.key);
    if (ki === -1) return { rows: items, removed: 0 };
    var keepLast = dedupe.keep === 'last';
    var seen = new Set();
    var kept = [];
    var valOf = function (it) { return rowCellText(it.raw[ki]); };
    if (!keepLast) {
      items.forEach(function (it) {
        var k = valOf(it);
        if (k === '') { kept.push(it); return; }
        if (seen.has(k)) return;
        seen.add(k);
        kept.push(it);
      });
    } else {
      var drop = new Set();
      for (var i = items.length - 1; i >= 0; i--) {
        var k2 = valOf(items[i]);
        if (k2 === '') continue;
        if (seen.has(k2)) drop.add(i);
        else seen.add(k2);
      }
      items.forEach(function (it, idx) {
        if (!drop.has(idx)) kept.push(it);
      });
    }
    return { rows: kept, removed: items.length - kept.length };
  }

  /* 当前生效的行筛选关键词：按结果搜索临时写入的 searchTerm 优先，不写入字段记忆 */
  function currentRowFilter(cfg) {
    if (!cfg) return '';
    if (cfg.searchTerm) return String(cfg.searchTerm);
    return cfg.rowFilter ? String(cfg.rowFilter) : '';
  }

  function compareCells(a, b) {
    var ea = isEmptyValue(a);
    var eb = isEmptyValue(b);
    if (ea && eb) return 0;
    if (ea) return 1; // 空值始终排在最后（升序时）
    if (eb) return -1;
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    var sa = String(a);
    var sb = String(b);
    var na = Number(sa);
    var nb = Number(sb);
    if (sa.trim() !== '' && sb.trim() !== '' && isFinite(na) && isFinite(nb)) return na - nb;
    return sa.localeCompare(sb, 'zh-CN', { numeric: true, sensitivity: 'base' });
  }

  /* 按配置裁剪扁平表：行筛选（可见列）→ 条件筛选 / 去重（原表全部列，隐藏列不失效）→ 列裁剪 → 排序 */
  function applyConfigToFlat(view, cfg) {
    if (!view || !cfg) return { columns: [], keys: [], rows: [] };
    var allKeys = view.columns;
    var empty = emptyColumnNames(view);
    var indices = [];
    allKeys.forEach(function (name, i) {
      if (!isEffectivelyHidden(name, cfg, empty)) indices.push(i);
    });
    if (Array.isArray(cfg.order) && cfg.order.length) {
      var pos = new Map();
      cfg.order.forEach(function (k, i) { pos.set(k, i); });
      var fallback = 1e6;
      indices.sort(function (a, b) {
        var pa = pos.has(allKeys[a]) ? pos.get(allKeys[a]) : fallback + a;
        var pb = pos.has(allKeys[b]) ? pos.get(allKeys[b]) : fallback + b;
        return pa - pb;
      });
    }
    var keys = indices.map(function (i) { return allKeys[i]; });
    var cols = keys.map(function (k) {
      return cfg.renames && cfg.renames[k] ? String(cfg.renames[k]) : k;
    });
    /* 保留原始行引用：行筛选只匹配可见列，条件与去重始终按原表全部列判断 */
    var pairs = view.rows.map(function (r) {
      return { raw: r, row: indices.map(function (i) { return r[i]; }) };
    });
    pairs = filterPairsByTerms(pairs, currentRowFilter(cfg));
    var condActive = activeCondList(cfg, allKeys);
    if (condActive.length) {
      pairs = pairs.filter(function (p) {
        return condActive.every(function (c) {
          return matchCondition(p.raw[allKeys.indexOf(c.col)], c);
        });
      });
    }
    var filteredCount = pairs.length;
    var ded = applyDedupe(allKeys, pairs, cfg.dedupe);
    var rows = ded.rows.map(function (p) { return p.row; });
    if (cfg.sort && cfg.sort.key) {
      var si = keys.indexOf(cfg.sort.key);
      if (si !== -1) {
        var dir = cfg.sort.dir === 'desc' ? -1 : 1;
        rows = rows.slice().sort(function (ra, rb) {
          return compareCells(ra[si], rb[si]) * dir;
        });
      }
    }
    return {
      columns: cols,
      keys: keys,
      rows: rows,
      stats: {
        total: view.rows.length,
        filtered: filteredCount,
        dedupeRemoved: ded.removed,
        condCount: condActive.length,
        hasDedupe: !!(cfg.dedupe && cfg.dedupe.key && allKeys.indexOf(cfg.dedupe.key) !== -1)
      }
    };
  }

  /* 预览区计数文案：筛选后 / 去重后 / 共 N 行（各状态可叠加） */
  function previewCountText(cfg, t, totalRows) {
    var st = t && t.stats ? t.stats : { filtered: t ? t.rows.length : 0, dedupeRemoved: 0, condCount: 0, hasDedupe: false };
    var filtered = !!(cfg && String(currentRowFilter(cfg) || '').trim()) || st.condCount > 0;
    var txt = filtered
      ? '筛选后 ' + st.filtered.toLocaleString() + ' / ' + totalRows.toLocaleString() + ' 行'
      : '共 ' + totalRows.toLocaleString() + ' 行';
    if (st.hasDedupe) {
      txt += ' · 去重后 ' + (t ? t.rows.length : 0).toLocaleString() + ' 行（去掉 ' + st.dedupeRemoved.toLocaleString() + ' 行）';
    }
    return { text: txt, filtering: filtered };
  }

  function visibleTable() {
    var cfg = currentConfig();
    if (!state.view || !cfg) return { columns: [], keys: [], rows: [] };
    return applyConfigToFlat(state.view, cfg);
  }

  async function selectEntry(id) {
    if (state.currentId === id && state.current && state.current.id === id) {
      updateActiveHighlight();
      return;
    }
    var token = ++state.selectToken;
    state.flatten = false;
    state.flattenInfo = null;
    if (state.drill) closeDrill();
    if (!$('replayPanel').hidden && !state.replayRunning) $('replayPanel').hidden = true;
    state.currentId = id;
    var metaForGroup = findEntry(id);
    if (metaForGroup) state.expandedGroups.add(groupKey(metaForGroup));
    state.current = null;
    state.view = null;
    state.loadingEntry = true;
    updateActiveHighlight();
    renderDetail();

    var local = findLocalEntry(id);
    if (local) {
      state.loadingEntry = false;
      if (token !== state.selectToken) return;
      state.current = {
        id: id, json: local.json || null, html: local.html || null,
        kind: local.kind || 'json', tables: local.tables || [], request: local.request || null,
        replayPath: local.replayPath || '', sourcePath: local.sourcePath || ''
      };
      state.currentMetaTime = local.time || 0;
      ensureConfig();
      applyContentSearchFilter(id);
      computeView();
      renderDetail();
      return;
    }

    var d;
    try {
      d = await sendToTab({ type: 'JC_GET_ENTRY', id: id });
    } catch (e) {
      if (token !== state.selectToken) return;
      state.loadingEntry = false;
      state.current = null;
      state.currentId = null;
      state.view = null;
      renderDetail();
      renderList(false);
      toast('读取失败：' + (e && e.message ? e.message : '页面未响应'));
      return;
    }
    if (token !== state.selectToken) return;
    state.loadingEntry = false;
    if (!d || d.error) {
      state.current = null;
      state.currentId = null;
      state.view = null;
      renderDetail();
      renderList(false);
      toast((d && d.error) || '这条记录已不存在');
      return;
    }
    state.current = { id: id, json: d.json || null, html: d.html || null, kind: d.kind || 'json', tables: d.tables || [], request: d.request || null };
    state.currentMetaTime = (findEntry(id) || {}).time || 0;
    ensureConfig();
    applyContentSearchFilter(id);
    computeView();
    renderDetail();
  }

  async function removeEntry(id) {
    if (findLocalEntry(id)) {
      state.localEntries = state.localEntries.filter(function (e) { return e.id !== id; });
    } else {
      try {
        await sendToTab({ type: 'JC_REMOVE', id: id });
      } catch (e) {}
    }
    state.entries = state.entries.filter(function (e) {
      return e.id !== id;
    });
    state.selectedIds.delete(id);
    state.configs.delete(id);
    if (state.currentId === id) {
      state.currentId = null;
      state.current = null;
      state.view = null;
      state.currentMetaTime = 0;
    }
    state.entriesSignature = state.entries.map(function (e) {
      return e.id + ':' + e.time;
    }).join('|');
    renderAll();
  }

  function renderEmptyState() {
    var box = $('emptyDetail');
    box.textContent = '';

    if (state.loadingEntry) {
      box.appendChild(el('p', '', '正在读取接口数据…'));
      return;
    }
    var addGuideLink = function () {
      var btn = el('button', 'btn ghost xs empty-guide-btn', '查看使用说明');
      btn.type = 'button';
      btn.title = '打开完整使用说明（新标签页）';
      btn.addEventListener('click', openGuide);
      box.appendChild(btn);
    };
    if (!state.connected) {
      box.appendChild(emptyArt());
      box.appendChild(el('h3', '', '当前页面无法连接'));
      box.appendChild(el('p', '', '请切换到普通网页（http / https）：面板会自动连接当前标签页，并给已打开的页面补注入捕获脚本，无需刷新。浏览器内置页面（chrome://、扩展商店等）不支持捕获。'));
      addGuideLink();
      return;
    }
    if (!state.entries.length) {
      box.appendChild(emptyArt());
      box.appendChild(el('h3', '', '还没有捕获到 JSON 响应'));
      var ol = document.createElement('ol');
      ['刷新当前页面，或触发一次会加载数据的操作', '页面（含 iframe）发出的接口响应会自动出现在左侧', '选中一个请求 → 勾选要的列 → 导出 Excel 或复制表格'].forEach(function (s) {
        ol.appendChild(el('li', '', s));
      });
      box.appendChild(ol);
      box.appendChild(el('p', 'empty-tip', '记录 JSON、HTML 表格与「HTML + 尾部 JSON」混合响应；静态资源会被忽略。数据仅保存在本机内存，刷新即开始新的一批，最多 300 条。'));
      addGuideLink();
      return;
    }
    box.appendChild(el('p', '', '从左侧选择一个接口查看数据'));
  }

  function emptyArt() {
    var wrap = document.createElement('div');
    wrap.className = 'empty-art';
    wrap.innerHTML =
      '<svg width="72" height="72" viewBox="0 0 72 72" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<rect x="7" y="10" width="58" height="44" rx="7"/>' +
      '<path d="M7 22h58"/>' +
      '<path d="M36 28v15"/>' +
      '<path d="M31 38l5 5 5-5"/>' +
      '<path d="M22 63h28"/>' +
      '</svg>';
    return wrap;
  }

  function renderDetail() {
    var emptyBox = $('emptyDetail');
    var detail = $('detail');

    if (!state.current) {
      detail.hidden = true;
      emptyBox.hidden = false;
      renderEmptyState();
      return;
    }
    emptyBox.hidden = true;
    detail.hidden = false;

    var cur = state.current;
    var meta = findEntry(state.currentId) || {};
    var cfg = ensureConfig() || { path: '$', hidden: new Set(), rowFilter: '' };

    $('dMethod').textContent = meta.method || 'GET';
    $('dMethod').className = 'method' + (KNOWN_METHODS[meta.method] ? ' ' + String(meta.method).toLowerCase() : '');
    var url = meta.url || '';
    $('dUrl').textContent = url;
    $('dUrl').title = url;
    if ($('favBtn')) $('favBtn').textContent = isFavorite(groupKey(meta)) ? '取消收藏此接口' : '收藏此接口';

    var sub = [];
    if (meta.status) sub.push('HTTP ' + meta.status);
    sub.push(fmtSize(meta.size));
    if (meta.transport) sub.push(meta.transport === 'xhr' ? 'XHR' : meta.transport);
    if (meta.time) sub.push(fmtTime(meta.time));
    if (meta.contentType) sub.push(String(meta.contentType).split(';')[0]);
    if (meta.frame) {
      try {
        var fu = new URL(meta.frame);
        sub.push('iframe: ' + fu.host + fu.pathname);
      } catch (e) {
        sub.push('iframe');
      }
    }
    $('dSub').textContent = sub.join(' · ');
    $('dSub').title = sub.join(' · ') + (meta.frame ? '\n来源 frame: ' + meta.frame : '');

    var sel = $('tableSelect');
    sel.textContent = '';
    var tables = cur.tables || [];
    tables.forEach(function (t) {
      var kindLabel = t.kind === 'html' ? ' · HTML' : t.kind === 'map' ? ' · 键值映射' : t.kind === 'object' ? ' · 单条记录' : '';
      var label = (t.path === '$' ? '$ 根节点' : t.path) + ' · ' + t.rows + ' 行 · ' + t.cols + ' 列' + kindLabel + (t.name ? ' · ' + t.name : '');
      var opt = el('option', '', label);
      opt.value = t.path;
      sel.appendChild(opt);
    });
    if (!tables.length) {
      var opt0 = el('option', '', '（没有可用的表）');
      opt0.value = '$';
      sel.appendChild(opt0);
    }
    sel.value = cfg.path;
    var rfShown = currentRowFilter(cfg);
    if ($('rowFilterInput').value !== rfShown) $('rowFilterInput').value = rfShown;

    /* 主表「全部展开」按钮：仅 JSON 数据表可用；展开后按钮变成「恢复原表」 */
    var fbtn = $('flattenBtn');
    if (fbtn) {
      var canFlat = canFlattenTable(cur, cfg.path);
      fbtn.hidden = !canFlat;
      fbtn.disabled = !canFlat || !state.view || !state.view.columns.length;
      fbtn.classList.toggle('active', !!state.flatten);
      fbtn.setAttribute('aria-pressed', state.flatten ? 'true' : 'false');
      fbtn.textContent = state.flatten ? '恢复原表' : '全部展开';
      fbtn.setAttribute('data-tip', state.flatten
        ? '当前是「全部展开」后的表（对象拆成 父键.子键 列，对象数组每项一行）；再点一次恢复原来的表'
        : '全部展开：把表里值为 JSON 的单元格（对象 / 对象数组）摊平成 父键.子键 列，对象数组每项展成一行（类似 pandas json_normalize）；导出 / 复制都会用展开后的表');
    }

    var chips = $('colChips');
    chips.textContent = '';
    var cols = state.view ? state.view.columns.slice() : [];
    if (cfg.order && cfg.order.length) {
      var cpos = new Map();
      cfg.order.forEach(function (k, i) { cpos.set(k, i); });
      cols.sort(function (a, b) {
        var pa = cpos.has(a) ? cpos.get(a) : 1e6 + state.view.columns.indexOf(a);
        var pb = cpos.has(b) ? cpos.get(b) : 1e6 + state.view.columns.indexOf(b);
        return pa - pb;
      });
    }
    var empty = state.view ? emptyColumnNames(state.view) : new Set();
    cols.forEach(function (c) {
      var on = !isEffectivelyHidden(c, cfg, empty);
      var b = el('button', 'chip' + (on ? ' on' : ''));
      b.type = 'button';
      b.dataset.key = c;
      b.draggable = true;
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      var alias = cfg.renames && cfg.renames[c] ? String(cfg.renames[c]) : '';
      b.title = (on ? '点击隐藏列：' : '点击显示列：') + c + (alias ? '（别名：' + alias + '）' : '') + ' · 拖动可调整列顺序';
      b.appendChild(el('span', 'dot'));
      var label = alias || c;
      b.appendChild(el('span', 'txt', label.length > 24 ? label.slice(0, 23) + '…' : label));
      chips.appendChild(b);
    });

    updateColCount();
    renderAdvPanel();
    renderPreview();
  }

  /* 列条件筛选 / 主键去重面板（1.18）：只重建面板控件，不改动筛选状态 */
  function renderAdvPanel() {
    var btn = $('advFilterBtn');
    var panel = $('advFilterPanel');
    var cfg = currentConfig();
    if (!btn || !panel) return;
    var keys = state.view ? state.view.columns.slice() : [];
    var aliases = (cfg && cfg.renames) || {};
    var conds = (cfg && Array.isArray(cfg.conds)) ? cfg.conds : [];
    var validConds = cfg ? activeCondList(cfg, keys) : [];
    var dedupe = (cfg && cfg.dedupe) || defaultDedupe();
    var hasDedupe = !!(dedupe.key && keys.indexOf(dedupe.key) !== -1);
    var totalActive = validConds.length + (hasDedupe ? 1 : 0);
    btn.textContent = '条件 / 去重' + (totalActive ? '（' + totalActive + '）' : '');
    btn.classList.toggle('active', state.advOpen || totalActive > 0);
    btn.setAttribute('aria-expanded', state.advOpen ? 'true' : 'false');
    panel.hidden = !state.advOpen;
    if (!state.advOpen) return;
    if (!cfg) {
      panel.hidden = true;
      return;
    }

    /* 列条件 */
    var listBox = $('condList');
    listBox.textContent = '';
    $('condHint').textContent = !keys.length
      ? ''
      : (conds.length ? '已启用 ' + validConds.length + ' 条条件（同时满足）' : '可叠加多条，和关键词筛选同时生效');
    if (!keys.length) {
      listBox.appendChild(el('div', 'cond-empty', '当前没有可筛选的列'));
    } else if (!conds.length) {
      listBox.appendChild(el('div', 'cond-empty', '还没有条件：点「＋ 添加条件」按列筛选，如 金额 大于 1000、状态 包含 正常、备注 不为空；只影响预览与导出，不改原始数据。'));
    }
    conds.forEach(function (cond, idx) {
      var row = el('div', 'cond-row');
      row.dataset.idx = String(idx);
      var colSel = el('select', 'adv-select cond-col');
      colSel.title = '选择要筛选的列';
      var colItems = keys.map(function (k) {
        return { value: k, label: aliases[k] ? aliases[k] + '（' + k + '）' : k };
      });
      if (cond.col && keys.indexOf(cond.col) === -1) colItems.push({ value: cond.col, label: cond.col + '（当前表无此列）' });
      fillSelectOptions(colSel, colItems, cond.col || keys[0] || '');
      colSel.addEventListener('change', function () {
        cond.col = colSel.value;
        renderAdvPanel();
        renderPreview();
        persistConfig();
      });
      var opSel = el('select', 'adv-select cond-op');
      opSel.title = '选择判断方式';
      fillSelectOptions(opSel, COND_OPS.map(function (o) { return { value: o[0], label: o[1] }; }), cond.op || 'contains');
      opSel.addEventListener('change', function () {
        cond.op = opSel.value;
        renderAdvPanel();
        renderPreview();
        persistConfig();
      });
      var valInput = el('input', 'cond-val');
      valInput.type = 'text';
      valInput.placeholder = condNeedsValue(cond.op || 'contains') ? '输入比较值，如 1000 / 华北 / 正常' : '此条件不需要填值';
      valInput.value = cond.val || '';
      valInput.disabled = !condNeedsValue(cond.op || 'contains');
      valInput.setAttribute('aria-label', '条件比较值');
      valInput.addEventListener('input', function () {
        cond.val = valInput.value;
        renderPreview();
        persistConfig();
      });
      var del = el('button', 'cond-del', '×');
      del.type = 'button';
      del.title = '删除这条条件';
      del.setAttribute('aria-label', '删除条件');
      del.addEventListener('click', function () {
        cfg.conds.splice(idx, 1);
        renderAdvPanel();
        renderPreview();
        persistConfig();
      });
      row.appendChild(colSel);
      row.appendChild(opSel);
      row.appendChild(valInput);
      row.appendChild(del);
      listBox.appendChild(row);
    });

    /* 主键去重 */
    var keySel = $('dedupeKeySel');
    var keyItems = [{ value: '', label: '不去重' }];
    keys.forEach(function (k) {
      keyItems.push({ value: k, label: aliases[k] ? aliases[k] + '（' + k + '）' : k });
    });
    if (dedupe.key && keys.indexOf(dedupe.key) === -1) keyItems.push({ value: dedupe.key, label: dedupe.key + '（当前表无此列）' });
    fillSelectOptions(keySel, keyItems, hasDedupe ? dedupe.key : '');
    $('dedupeKeepSel').value = dedupe.keep === 'last' ? 'last' : 'first';
    $('dedupeKeepSel').disabled = !hasDedupe;
    $('dedupeHint').textContent = hasDedupe
      ? '按「' + (aliases[dedupe.key] || dedupe.key) + '」判重，相同值只保留' + (dedupe.keep === 'last' ? '最后' : '最先') + '一条（空值不去重）'
      : '按某一列判断重复（空值不去重），只影响预览与导出';
  }

  function updateColCount() {
    var total = state.view ? state.view.columns.length : 0;
    var cfg = currentConfig();
    var empty = cfg && state.view ? emptyColumnNames(state.view) : new Set();
    var hidden = cfg && state.view
      ? state.view.columns.filter(function (c) { return isEffectivelyHidden(c, cfg, empty); }).length
      : 0;
    $('colCount').textContent = '已选 ' + Math.max(total - hidden, 0) + ' / ' + total + ' 列';
  }

  function renderPreview() {
    var table = $('previewTable');
    table.textContent = '';
    table.style.tableLayout = '';
    table.style.width = '';
    state.preview = null;
    var empty = $('previewEmpty');
    var t = visibleTable();
    var totalRows = state.view ? state.view.rows.length : 0;

    var cfg = currentConfig();
    var countInfo = previewCountText(cfg, t, totalRows);
    var filtering = countInfo.filtering;
    var flatSuffix = state.flatten
      ? ' · 已全部展开' + (state.flattenInfo && state.flattenInfo.truncated ? '（超过 ' + FLAT.MAX_FLATTEN_ROWS + ' 行已截断）' : '')
      : '';
    if (!t.columns.length || totalRows === 0 || t.rows.length === 0) {
      empty.hidden = false;
      empty.textContent = totalRows === 0
        ? '当前数据表没有数据行'
        : !t.columns.length
          ? '没有可显示的列（请至少保留一列）'
          : '没有匹配筛选条件的数据（请调整关键词、列条件或去重设置）';
      $('previewMeta').textContent = (totalRows > 0 && t.columns.length ? countInfo.text : '') + flatSuffix;
      return;
    }
    empty.hidden = true;

    /* 列宽：有记忆宽度时使用固定布局 + colgroup */
    var widths = t.keys.map(function (k) { return cfg && cfg.widths ? Number(cfg.widths[k]) || 0 : 0; });
    if (widths.some(function (w) { return w > 0; })) {
      var total = 0;
      var colgroup = document.createElement('colgroup');
      t.keys.forEach(function (k, i) {
        var w = widths[i] > 0 ? widths[i] : 140;
        total += w;
        var col = document.createElement('col');
        col.style.width = w + 'px';
        colgroup.appendChild(col);
      });
      table.appendChild(colgroup);
      table.style.tableLayout = 'fixed';
      table.style.width = total + 'px';
    }

    var thead = document.createElement('thead');
    var htr = document.createElement('tr');
    var sortState = cfg && cfg.sort ? cfg.sort : null;
    t.columns.forEach(function (c, ci) {
      var key = t.keys[ci];
      var th = el('th', '', c);
      th.dataset.key = key;
      var sorted = sortState && sortState.key === key ? sortState.dir : '';
      if (sorted) th.classList.add(sorted === 'desc' ? 'sort-desc' : 'sort-asc');
      if (cfg && cfg.widths && cfg.widths[key]) th.style.width = cfg.widths[key] + 'px';
      th.draggable = true;
      th.title = c + (key !== c ? '（原字段：' + key + '）' : '') + '\n点击排序 · 双击重命名 · 拖动调整顺序 · 拖动右边缘调列宽';
      if (sorted) {
        var arrow = el('span', 'sort-ind', sorted === 'desc' ? '▼' : '▲');
        th.appendChild(arrow);
      }
      htr.appendChild(th);
    });
    thead.appendChild(htr);
    table.appendChild(thead);

    var tbody = document.createElement('tbody');
    var n = Math.min(t.rows.length, PREVIEW_ROWS);
    var shownRows = t.rows.slice(0, n);
    state.preview = { rows: shownRows, keys: t.keys.slice(), columns: t.columns.slice() };
    for (var r = 0; r < shownRows.length; r++) {
      var row = shownRows[r];
      var tr = document.createElement('tr');
      if (filtering) tr.className = 'matched';
      for (var c = 0; c < row.length; c++) {
        var v = row[c];
        var text;
        if (v === '' || v === null || v === undefined) text = '';
        else if (typeof v === 'object') text = FLAT.safeStringify(v);
        else text = String(v);
        var td;
        if (FLAT.parseNestedJson(v)) {
          td = el('td', 'json-cell');
          td.dataset.r = String(r);
          td.dataset.c = String(c);
          td.title = '点击下钻查看该字段里的 JSON';
          var drillBtn = el('button', 'cell-drill');
          drillBtn.type = 'button';
          drillBtn.appendChild(el('span', 'drill-tag', '下钻'));
          drillBtn.appendChild(el('span', 'json-preview', text));
          td.appendChild(drillBtn);
        } else {
          td = el('td', typeof v === 'number' ? 'num' : '', text);
        }
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);

    var countText = countInfo.text;
    $('previewMeta').textContent = (t.rows.length > PREVIEW_ROWS
      ? '预览前 ' + PREVIEW_ROWS + ' 行 · ' + countText
      : countText) + flatSuffix;
  }

  /* ---------------- JSON 单元格下钻 ---------------- */
  function openDrill(value, info) {
    if (value === null || typeof value !== 'object') return;
    state.drill = {
      stack: [{ value: value, label: info && info.label ? String(info.label) : '值' }]
    };
    $('drillOverlay').hidden = false;
    renderDrill();
    try { $('drillCloseBtn').focus(); } catch (e) {}
  }

  function closeDrill() {
    if (!state.drill) return;
    state.drill = null;
    $('drillOverlay').hidden = true;
    $('drillBody').textContent = '';
  }

  function drillValueText(v) {
    if (v === null || v === undefined) return '';
    return typeof v === 'object' ? FLAT.safeStringify(v) : String(v);
  }

  function drillKindLabel(value) {
    if (Array.isArray(value)) return '数组 · ' + value.length + ' 项';
    return '对象 · ' + Object.keys(value).length + ' 个字段';
  }

  /* 当前下钻层转成二维表（全量数据，不受预览行数限制），供「复制表格」使用 */
  function drillTable(value) {
    if (Array.isArray(value)) {
      var flat = FLAT.flattenRows(value);
      var scalarOnly = value.every(function (x) { return x === null || typeof x !== 'object'; });
      var cols = ['#'].concat(scalarOnly ? ['值'] : flat.columns);
      var rows = flat.rows.map(function (r, i) { return [i + 1].concat(r); });
      return { columns: cols, rows: rows };
    }
    var keys = Object.keys(value || {});
    return {
      columns: ['字段', '值'],
      rows: keys.map(function (k) { return [k, value[k]]; })
    };
  }

  function drillCopyTable() {
    if (!state.drill) return;
    var top = state.drill.stack[state.drill.stack.length - 1];
    var t = drillTable(top.value);
    if (!t.rows.length) {
      toast(Array.isArray(top.value) ? '当前层是空数组，没有可复制的数据' : '当前层是空对象，没有可复制的数据');
      return;
    }
    /* 下钻里的嵌套对象 / 数组保留为 JSON 文本，大整数不丢精度 */
    copyText(FLAT.toTSV(t.columns, t.rows), '已复制当前层表格（' + t.rows.length + ' 行 × ' + t.columns.length + ' 列），可直接粘贴到 Excel / WPS');
  }

  function pushDrill(value, label) {
    if (!state.drill || value === null || typeof value !== 'object') return;
    state.drill.stack.push({ value: value, label: label });
    renderDrill();
  }

  /* 下钻表格里的单元格：值仍是 JSON 时可继续点击下钻 */
  function drillCell(v, label, cls) {
    var td = el('td', cls || '');
    var text = drillValueText(v);
    var nested = FLAT.parseNestedJson(v);
    if (!nested) {
      td.textContent = text;
      if (text.length > 80) td.title = text;
      return td;
    }
    td.className = (td.className ? td.className + ' ' : '') + 'json-cell';
    td.title = '点击下钻查看此 JSON';
    var btn = el('button', 'cell-drill');
    btn.type = 'button';
    btn.appendChild(el('span', 'drill-tag', '下钻'));
    btn.appendChild(el('span', 'json-preview', text));
    btn.addEventListener('click', function () {
      pushDrill(nested, label);
    });
    td.appendChild(btn);
    return td;
  }

  function renderDrillObject(value, body) {
    var keys = Object.keys(value);
    if (!keys.length) {
      body.appendChild(el('p', 'drill-empty', '空对象（{}）'));
      return;
    }
    var table = el('table', 'drill-table');
    var thead = document.createElement('thead');
    var htr = document.createElement('tr');
    htr.appendChild(el('th', '', '字段'));
    htr.appendChild(el('th', '', '值'));
    thead.appendChild(htr);
    table.appendChild(thead);
    var tbody = document.createElement('tbody');
    keys.forEach(function (k) {
      var tr = document.createElement('tr');
      tr.appendChild(el('td', 'drill-key', k));
      tr.appendChild(drillCell(value[k], k));
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    body.appendChild(table);
  }

  function renderDrillArray(arr, body) {
    if (!arr.length) {
      body.appendChild(el('p', 'drill-empty', '空数组（[]）'));
      return;
    }
    var flat = FLAT.flattenRows(arr);
    var scalarOnly = arr.every(function (x) { return x === null || typeof x !== 'object'; });
    var table = el('table', 'drill-table');
    var thead = document.createElement('thead');
    var htr = document.createElement('tr');
    htr.appendChild(el('th', 'drill-idx', '#'));
    flat.columns.forEach(function (c, i) {
      htr.appendChild(el('th', '', scalarOnly && i === 0 ? '值' : c));
    });
    thead.appendChild(htr);
    table.appendChild(thead);
    var tbody = document.createElement('tbody');
    var shown = Math.min(flat.rows.length, DRILL_ROWS);
    for (var r = 0; r < shown; r++) {
      var tr = document.createElement('tr');
      tr.appendChild(el('td', 'drill-idx', String(r + 1)));
      for (var c = 0; c < flat.columns.length; c++) {
        tr.appendChild(drillCell(flat.rows[r][c], '[' + r + '].' + flat.columns[c]));
      }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    body.appendChild(table);
    if (flat.rows.length > shown) {
      body.appendChild(el('p', 'drill-note', '仅展示前 ' + shown + ' 项，共 ' + flat.rows.length + ' 项；点击「复制 JSON」可复制当前层全部内容。'));
    }
  }

  function renderDrill() {
    var st = state.drill;
    if (!st) return;
    var top = st.stack[st.stack.length - 1];
    var value = top.value;
    $('drillTitle').textContent = '下钻查看 · ' + drillKindLabel(value);
    $('drillCrumb').textContent = st.stack.map(function (s) { return s.label; }).join(' › ');
    $('drillBackBtn').disabled = st.stack.length <= 1;
    var body = $('drillBody');
    body.textContent = '';
    if (Array.isArray(value)) renderDrillArray(value, body);
    else renderDrillObject(value, body);
    body.scrollTop = 0;
  }

  function setSort(key) {
    var cfg = currentConfig();
    if (!cfg) return;
    if (!cfg.sort || cfg.sort.key !== key) cfg.sort = { key: key, dir: 'asc' };
    else if (cfg.sort.dir === 'asc') cfg.sort = { key: key, dir: 'desc' };
    else cfg.sort = null;
    persistConfig();
    renderPreview();
  }

  function renameColumn(key) {
    var cfg = currentConfig();
    if (!cfg) return;
    var current = cfg.renames && cfg.renames[key] ? cfg.renames[key] : '';
    var next = window.prompt('重命名列「' + key + '」\n留空恢复原字段名', current || key);
    if (next === null) return;
    next = String(next).trim();
    if (!cfg.renames) cfg.renames = {};
    if (!next || next === key) delete cfg.renames[key];
    else cfg.renames[key] = next;
    persistConfig();
    renderDetail();
  }

  function moveColumn(dragKey, targetKey) {
    if (!dragKey || !targetKey || dragKey === targetKey) return;
    var cfg = currentConfig();
    var view = state.view;
    if (!cfg || !view) return;
    var order = Array.isArray(cfg.order) && cfg.order.length ? cfg.order.filter(function (k) {
      return view.columns.indexOf(k) !== -1;
    }) : view.columns.slice();
    view.columns.forEach(function (k) {
      if (order.indexOf(k) === -1) order.push(k);
    });
    var from = order.indexOf(dragKey);
    var to = order.indexOf(targetKey);
    if (from === -1 || to === -1) return;
    order.splice(from, 1);
    order.splice(order.indexOf(targetKey) + (from < to ? 0 : 0), 0, dragKey);
    // 插到目标列之前或之后：统一插到目标位置
    cfg.order = order;
    persistConfig();
    renderDetail();
  }

  function startColumnResize(th, startX) {
    var key = th.dataset.key;
    var cfg = currentConfig();
    if (!cfg || !key) return;
    var startW = th.getBoundingClientRect().width || 120;
    var moved = false;
    var onMove = function (ev) {
      var w = Math.max(48, Math.round(startW + ev.clientX - startX));
      moved = true;
      th.style.width = w + 'px';
      if (cfg.widths) cfg.widths[key] = w;
      var table = $('previewTable');
      var cols = table.querySelectorAll('colgroup col');
      var keys = visibleTable().keys;
      var idx = keys.indexOf(key);
      if (cols[idx]) cols[idx].style.width = w + 'px';
    };
    var onUp = function () {
      document.removeEventListener('mousemove', onMove, true);
      document.removeEventListener('mouseup', onUp, true);
      document.body.classList.remove('col-resizing');
      setTimeout(function () { state.suppressThClick = false; }, 60);
      if (moved) {
        if (!cfg.widths) cfg.widths = {};
        if (!cfg.widths[key]) cfg.widths[key] = Math.round(startW);
        persistConfig();
        renderPreview();
      }
    };
    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('mouseup', onUp, true);
    document.body.classList.add('col-resizing');
  }

  /* ---------------- 导出 / 复制 ---------------- */
  function downloadBlob(blob, name) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.style.display = 'none';
    /* 阻止冒泡：避免导出下载时把设置菜单误关掉 */
    a.addEventListener('click', function (ev) { ev.stopPropagation(); });
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      URL.revokeObjectURL(url);
      a.remove();
    }, 2000);
  }

  /* 生成并压缩 xlsx：返回 { bytes, stats }（stats 记录超出 Excel 上限被截断的数量） */
  function generateWorkbook(sheets) {
    return new Promise(function (resolve, reject) {
      var settled = false;
      var fallback = function () {
        if (settled) return;
        settled = true;
        try {
          resolve(XLSX.buildWorkbookWithStats(sheets));
        } catch (e) {
          reject(e);
        }
      };
      if (typeof Worker !== 'function') {
        fallback();
        return;
      }
      var worker;
      try {
        worker = new Worker('export-worker.js');
      } catch (e) {
        fallback();
        return;
      }
      var id = ++state.workerSeq;
      var finish = function () {
        try {
          worker.terminate();
        } catch (e) {}
      };
      worker.onmessage = function (ev) {
        var data = ev.data || {};
        if (data.id !== id || settled) return;
        settled = true;
        finish();
        if (data.error) {
          // Worker 内失败时再用主线程同步生成，尽量保证导出可用
          settled = false;
          fallback();
          return;
        }
        try {
          resolve({ bytes: new Uint8Array(data.buffer), stats: data.stats || null });
        } catch (e) {
          reject(e);
        }
      };
      worker.onerror = function (ev) {
        if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
        finish();
        fallback();
      };
      try {
        worker.postMessage({ id: id, sheets: sheets, compress: true });
      } catch (e) {
        finish();
        fallback();
      }
    });
  }

  /* 把 xlsx 截断统计转成提示文案；没有截断时返回空字符串 */
  function xlsxTruncText(stats) {
    if (!stats) return '';
    var parts = [];
    if (stats.sheetsTotal > stats.sheetsWritten) {
      parts.push('工作表超出 255 个上限：仅导出前 ' + stats.sheetsWritten + ' 个（少 ' + (stats.sheetsTotal - stats.sheetsWritten) + ' 个）');
    }
    if (stats.rowsTotal > stats.rowsWritten) {
      parts.push('行数超出 Excel 单表上限：仅写入前 ' + stats.rowsWritten.toLocaleString() + ' 行（少 ' + (stats.rowsTotal - stats.rowsWritten).toLocaleString() + ' 行）');
    }
    if (stats.colsTruncated > 0) {
      parts.push('有 ' + stats.colsTruncated + ' 个工作表列数超出 16,384 列上限（超出列未写入）');
    }
    if (stats.cellsTruncated > 0) {
      parts.push(stats.cellsTruncated.toLocaleString() + ' 个单元格内容超过 32,767 字符（已截断）');
    }
    return parts.join('；');
  }

  async function withBusy(btn, label, fn) {
    var prev = btn.textContent;
    btn.disabled = true;
    btn.textContent = label;
    try {
      await new Promise(function (r) {
        setTimeout(r, 20);
      });
      await fn();
    } catch (e) {
      toast('导出失败：' + (e && e.message ? e.message : '未知错误'));
    } finally {
      btn.disabled = false;
      btn.textContent = prev;
    }
  }

  async function copyText(text, okMsg) {
    try {
      await navigator.clipboard.writeText(text);
      toast(okMsg);
      return;
    } catch (e) {
      /* 回退到 execCommand */
    }
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand('copy');
      ta.remove();
      if (ok) {
        toast(okMsg);
        return;
      }
    } catch (e) {}
    toast('复制失败，请重试');
  }

  async function exportXlsx() {
    var meta = findEntry(state.currentId);
    if (!meta || !state.view) return;
    var t = visibleTable();
    if (!t.columns.length) {
      toast('没有可导出的列');
      return;
    }
    if (!t.rows.length) {
      toast('当前数据表没有数据行');
      return;
    }
    var base = XLSX.suggestSheetName(meta.url);
    await withBusy($('exportXlsxBtn'), '正在后台生成并压缩 Excel…', async function () {
      var built = await generateWorkbook([{ name: base, columns: t.columns, rows: t.rows }]);
      var warn = xlsxTruncText(built.stats);
      if (warn && !window.confirm('导出内容超出 Excel 上限：\n' + warn + '\n\n是否继续导出已写入的部分？')) {
        toast('已取消导出（内容超出 Excel 上限）');
        return;
      }
      downloadBlob(new Blob([built.bytes], { type: XLSX_MIME }), 'apisheet-' + safeFilePart(base) + '-' + stamp() + '.xlsx');
      var st = built.stats;
      if (warn) {
        toast('已导出 Excel：实际写入 ' + st.rowsWritten.toLocaleString() + ' 行 × ' + st.colsWritten + ' 列（部分内容超出上限未导出）');
      } else {
        toast('已导出 Excel · ' + t.rows.length + ' 行 × ' + t.columns.length + ' 列');
      }
    });
  }

  function exportCsv() {
    var meta = findEntry(state.currentId);
    if (!meta || !state.view) return;
    var t = visibleTable();
    if (!t.columns.length) {
      toast('没有可导出的列');
      return;
    }
    if (!t.rows.length) {
      toast('当前数据表没有数据行');
      return;
    }
    var csv = FLAT.toCSV(t.columns, t.rows, { excelSafe: true });
    var base = XLSX.suggestSheetName(meta.url);
    downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), 'apisheet-' + safeFilePart(base) + '-' + stamp() + '.csv');
    toast('已导出 CSV · ' + t.rows.length + ' 行 × ' + t.columns.length + ' 列');
  }

  function copyTableTsv() {
    if (!state.view) return;
    var t = visibleTable();
    if (!t.columns.length || !t.rows.length) {
      toast('当前没有可复制的数据');
      return;
    }
    copyText(FLAT.toTSV(t.columns, t.rows), '已复制 ' + t.rows.length + ' 行，可直接粘贴到 Excel');
  }

  function copyTableJson() {
    if (!state.view) return;
    var t = visibleTable();
    if (!t.columns.length || !t.rows.length) {
      toast('当前没有可复制的数据');
      return;
    }
    var arr = FLAT.tableToJSON(t.columns, t.rows);
    var redact = !!state.prefs.redact;
    if (redact) arr = SAN.redactValue(arr);
    copyText(JSON.stringify(arr, null, 2), '已复制 ' + arr.length + ' 行 JSON' + (redact ? '（已脱敏敏感字段）' : ''));
  }

  function copyRawJson() {
    if (!state.current) return;
    if (!state.current.json && typeof state.current.html === 'string') {
      copyText(state.current.html, '已复制该接口的完整 HTML 响应（未应用筛选）');
      return;
    }
    var text;
    var redact = !!state.prefs.redact;
    try {
      var obj = redact ? SAN.redactValue(state.current.json) : state.current.json;
      text = JSON.stringify(obj, null, 2);
    } catch (e) {
      toast('完整响应序列化失败');
      return;
    }
    copyText(text, '已复制该接口的完整 JSON 响应（未应用筛选）' + (redact ? '，已脱敏敏感字段' : ''));
  }

  async function applyLocate(res) {
    if (!res || res.error) {
      toast((res && res.error) || '定位失败');
      return;
    }
    var meta = findEntry(res.entryId);
    if (!meta) {
      toast('定位到的接口已不存在');
      return;
    }
    state.expandedGroups.add(groupKey(meta));
    await selectEntry(res.entryId);
    var cfg = currentConfig();
    if (cfg && state.current) {
      if (res.path) cfg.path = res.path;
      cfg.rowFilter = res.rowFilter || '';
      cfg.searchTerm = '';
      computeView();
      renderDetail();
      persistConfig();
    }
    renderList(true);
    var groupEl = document.querySelector('.group-item[data-key="' + groupKey(meta) + '"]');
    if (groupEl) {
      groupEl.classList.add('located');
      try { groupEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) {}
    }
    var matchText = res.matchedRows ? ' · 匹配 ' + res.matchedRows + ' 行' : '';
    toast('已定位到 ' + displayPath(meta.url) + (res.rowFilter ? ' · 关键词「' + res.rowFilter + '」' : '') + matchText);

    setTimeout(function () {
      var firstMatched = document.querySelector('#previewTable tbody tr.matched');
      if (firstMatched) {
        try { firstMatched.scrollIntoView({ block: 'nearest' }); } catch (e) {}
      }
    }, 60);
  }

  /* 读取当前接口域名的全部 Cookie（含 HttpOnly），合并进请求头副本 */
  function getBrowserCookieHeader(url) {
    return new Promise(function (resolve) {
      try {
        if (!chrome.cookies || typeof chrome.cookies.getAll !== 'function') { resolve(''); return; }
        chrome.cookies.getAll({ url: url }, function (list) {
          void chrome.runtime.lastError;
          if (!list || !list.length) { resolve(''); return; }
          resolve(list.map(function (c) { return c.name + '=' + c.value; }).join('; '));
        });
      } catch (e) {
        resolve('');
      }
    });
  }

  async function requestForCode() {
    if (!state.current) return null;
    var req = state.current.request;
    if (!req || !req.url) {
      toast('该记录没有捕获到请求信息（可能是旧版本捕获的数据）');
      return null;
    }
    var out = {
      method: req.method,
      url: req.url,
      headers: Object.assign({}, req.headers || {}),
      body: req.body,
      bodyType: req.bodyType
    };
    if (state.prefs.cookies) {
      var cookie = await getBrowserCookieHeader(req.url);
      if (cookie) {
        // 移除已有的 cookie 头（可能大小写不同），替换为完整 Cookie
        Object.keys(out.headers).forEach(function (k) {
          if (k.toLowerCase() === 'cookie') delete out.headers[k];
        });
        out.headers.cookie = cookie;
      }
    }
    return out;
  }

  async function copyPython() {
    if (!state.current) return;
    var req = await requestForCode();
    if (!req) return;
    var redact = !!state.prefs.redact;
    var code;
    try {
      code = PY.buildRequestCode(redact ? SAN.redactRequest(req) : req);
    } catch (e) {
      toast('生成 Python 代码失败：' + (e && e.message ? e.message : e));
      return;
    }
    copyText(code, '已复制 Python requests 代码，可直接粘贴运行' + (redact ? '（已脱敏凭据）' : ''));
  }

  async function copyCurl() {
    if (!state.current) return;
    var req = await requestForCode();
    if (!req) return;
    var redact = !!state.prefs.redact;
    try {
      copyText(PY.buildCurl(redact ? SAN.redactRequest(req) : req), '已复制 cURL 命令' + (redact ? '（已脱敏凭据）' : ''));
    } catch (e) {
      toast('生成 cURL 失败：' + (e && e.message ? e.message : e));
    }
  }

  async function copyFetch() {
    if (!state.current) return;
    var req = await requestForCode();
    if (!req) return;
    var redact = !!state.prefs.redact;
    try {
      copyText(PY.buildFetch(redact ? SAN.redactRequest(req) : req), '已复制 fetch 代码' + (redact ? '（已脱敏凭据）' : ''));
    } catch (e) {
      toast('生成 fetch 代码失败：' + (e && e.message ? e.message : e));
    }
  }

  async function exportBatch() {
    var ids = state.entries.filter(function (e) {
      return state.selectedIds.has(e.id);
    }).map(function (e) {
      return e.id;
    });
    if (!ids.length) return;

    await withBusy($('batchExportBtn'), '正在整理多个请求…', async function () {
      var sheets = [];
      var skipped = 0;

      for (var i = 0; i < ids.length; i++) {
        var id = ids[i];
        var meta = findEntry(id);
        if (!meta) {
          skipped++;
          continue;
        }
        var columns = [];
        var rows = [];

        if (state.current && state.current.id === id && state.view) {
          var t = visibleTable();
          columns = t.columns;
          rows = t.rows;
        } else {
          var d = null;
          var local = findLocalEntry(id);
          if (local) {
            d = { json: local.json || null, html: local.html || null, kind: local.kind || 'json', tables: local.tables || [] };
          } else {
            try {
              d = await sendToTab({ type: 'JC_GET_ENTRY', id: id });
            } catch (e) {
              skipped++;
              continue;
            }
          }
          if (!d || d.error) {
            skipped++;
            continue;
          }
          var cfg = state.configs.get(id);
          if (!cfg) {
            var saved = state.prefs.profiles[profileKey(meta.url)];
            if (saved && typeof saved === 'object') cfg = cfgFromSaved(saved);
          }
          var tables = d.tables || [];
          var hasPath = cfg && tables.some(function (x) {
            return x.path === cfg.path;
          });
          var path = hasPath ? cfg.path : tables[0] ? tables[0].path : '$';
          var flat = tableView({ json: d.json || null, html: d.html || null, kind: d.kind || 'json', tables: tables }, path);
          if (hasPath && cfg) {
            var applied = applyConfigToFlat(flat, cfg);
            columns = applied.columns;
            rows = applied.rows;
          } else {
            columns = flat.columns;
            rows = flat.rows;
          }
        }

        if (!columns.length || !rows.length) {
          skipped++;
          continue;
        }
        sheets.push({
          name: XLSX.suggestSheetName(meta.url),
          columns: columns,
          rows: rows
        });
      }

      if (!sheets.length) {
        toast(skipped ? '所选请求没有可导出的数据' : '请先勾选要导出的请求');
        return;
      }
      if (sheets.length > 255 && !window.confirm('已选 ' + sheets.length + ' 个可导出的接口，Excel 最多支持 255 个工作表，仅导出前 255 个，是否继续？')) {
        toast('已取消导出（超出 255 个工作表上限）');
        return;
      }
      var built = await generateWorkbook(sheets);
      var warn = xlsxTruncText(built.stats);
      if (warn && !window.confirm('导出内容超出 Excel 上限：\n' + warn + '\n\n是否继续导出已写入的部分？')) {
        toast('已取消导出（内容超出 Excel 上限）');
        return;
      }
      downloadBlob(new Blob([built.bytes], { type: XLSX_MIME }), 'apisheet-selected-' + built.stats.sheetsWritten + '-' + stamp() + '.xlsx');
      toast('已导出 ' + built.stats.sheetsWritten + ' 个工作表 · ' + built.stats.rowsWritten.toLocaleString() + ' 行' +
        (skipped ? '，跳过 ' + skipped + ' 个无数据的请求' : '') + (warn ? '（超出上限部分未导出）' : ''));
    });
  }

  /* ---------------- HAR 导出 / 导入 ---------------- */
  async function exportHar() {
    var full = [];
    try {
      var res = await sendToTab({ type: 'JC_GET_ALL_FULL' });
      if (res && Array.isArray(res.entries)) full = res.entries.slice();
    } catch (e) {}
    state.localEntries.forEach(function (le) {
      full.push({
        id: le.id, url: le.url, method: le.method, status: le.status, contentType: le.contentType,
        time: le.time, kind: le.kind, json: le.json, html: le.html, request: le.request
      });
    });
    if (!full.length) {
      toast('还没有可导出的捕获数据');
      return;
    }
    var redact = !!state.prefs.redact;
    var ver = '';
    try { ver = chrome.runtime.getManifest().version; } catch (e) {}
    var har = HAR.build(full, { redact: redact, sanitize: SAN, version: ver });
    var blob = new Blob([JSON.stringify(har)], { type: 'application/json' });
    var host = safeFilePart(state.siteHost || 'capture');
    downloadBlob(blob, 'apisheet-' + host + '-' + stamp() + '.har');
    toast('已导出 HAR · ' + full.length + ' 条请求' + (redact ? '（已脱敏凭据）' : ''));
  }

  async function importHarFile(file) {
    if (!file) return;
    var text;
    try {
      text = await file.text();
    } catch (e) {
      toast('读取 HAR 文件失败');
      return;
    }
    var parsed;
    try {
      parsed = HAR.parse(text);
    } catch (e) {
      toast('HAR 解析失败：' + (e && e.message ? e.message : e));
      return;
    }
    var added = 0;
    var skipped = 0;
    var lastId = null;
    parsed.forEach(function (item, idx) {
      var analysis = null;
      try {
        analysis = FLAT.analyzeText(item.text || '');
      } catch (e) {
        analysis = null;
      }
      if (!analysis || !analysis.tables.length) {
        skipped++;
        return;
      }
      var entry = {
        id: 'h' + Date.now().toString(36) + '-' + idx,
        url: item.url,
        method: item.method,
        status: item.status,
        contentType: item.contentType,
        size: (item.text || '').length,
        transport: 'har',
        time: item.time || Date.now(),
        kind: analysis.kind,
        json: analysis.json || null,
        html: analysis.html || null,
        tables: FLAT.slimTables(analysis.tables),
        request: item.request || null,
        local: true,
        harImported: true
      };
      state.localEntries.push(entry);
      lastId = entry.id;
      added++;
    });
    if (!added) {
      toast('HAR 里没有可用的 JSON / HTML 表格响应' + (skipped ? '（跳过 ' + skipped + ' 条）' : ''));
      return;
    }
    state.entries = mergeEntries(state.entries);
    renderAll();
    toast('已从 HAR 导入 ' + added + ' 条' + (skipped ? '，跳过 ' + skipped + ' 条' : ''));
    if (lastId) await selectEntry(lastId);
  }

  /* ---------------- 改参数重发 / 批量值查询 / 自动翻页合并 ---------------- */
  var PAGE_KEYS = /^(page|p|pn|pageNum|pageNo|page_no|page_num|pageIndex|page_index|current|currentPage|curPage|pageNumber|page_number)$/i;
  var PAGE_SUFFIX = /(^|_)(page|pageNum|pageNo|pageIndex|pageNumber|current|currentPage|curPage)$/i;
  var OFFSET_KEYS = /^(offset|start|skip|from)$/i;
  var LIMIT_KEYS = /^(size|pageSize|page_size|limit|per_page|perPage|rows|ps)$/i;
  var LIMIT_SUFFIX = /(^|_)(pagesize|page_size|per_page|perpage|limit|rows|ps)$/i;

  function isPageKey(k) { return PAGE_KEYS.test(k) || PAGE_SUFFIX.test(k); }
  function isLimitKey(k) { return LIMIT_KEYS.test(k) || LIMIT_SUFFIX.test(k); }

  /* 判断请求体是否为 x-www-form-urlencoded：兼容 bodyType 未标记、但 Content-Type 是表单的情况 */
  function isFormBody(req) {
    if (!req || typeof req.body !== 'string') return false;
    if (req.bodyType === 'form-urlencoded') return true;
    var hs = req.headers || {};
    for (var k in hs) {
      if (!Object.prototype.hasOwnProperty.call(hs, k)) continue;
      if (String(k).toLowerCase() === 'content-type' && /x-www-form-urlencoded/i.test(String(hs[k] || ''))) return true;
    }
    return false;
  }

  /*
   * 收集请求里所有可修改的参数：URL query、表单体、JSON 体顶层字段。
   * kind：page（页码）/ offset（偏移）/ size（每页数量）/ param（普通参数，含空值参数）
   * 页码与每页数量同时兼容带前缀的命名（如 custInfoNavBar_current / custInfoNavBar_pagesize）
   */
  function detectAllParams(req) {
    var out = [];
    if (!req || !req.url) return out;
    var u;
    try { u = new URL(req.url); } catch (e) { return out; }
    var seen = Object.create(null);
    var push = function (where, key, value, valueType) {
      var id = where + ':' + key;
      if (seen[id]) return;
      seen[id] = true;
      var str = value === null || value === undefined ? '' : String(value);
      var numeric = /^-?\d+$/.test(str);
      var kind = 'param';
      if (isPageKey(key) && numeric) kind = 'page';
      else if (OFFSET_KEYS.test(key) && numeric) kind = 'offset';
      else if (isLimitKey(key) && /^\d+$/.test(str) && Number(str) > 0) kind = 'size';
      out.push({ where: where, key: key, value: str, valueType: valueType || 'string', kind: kind, numeric: numeric, step: 0 });
    };
    u.searchParams.forEach(function (v, k) { push('query', k, v, 'string'); });
    var body = req.body;
    var formBody = isFormBody(req);
    if (formBody) {
      try {
        var sp = new URLSearchParams(body);
        sp.forEach(function (v, k) { push('form', k, v, 'string'); });
      } catch (e) {}
    } else if (body) {
      var obj = null;
      try { obj = typeof body === 'string' ? FLAT.parseJsonLossless(body) : body; } catch (e) {}
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        Object.keys(obj).forEach(function (k) {
          var v = obj[k];
          if (v === null || v === undefined) push('body', k, '', 'string');
          else if (typeof v === 'object') push('body', k, JSON.stringify(v), 'json');
          else push('body', k, v, typeof v);
        });
      }
    }
    /* 偏移类参数的默认步长 = 每页数量（若存在） */
    var limit = 0;
    out.forEach(function (p) { if (p.kind === 'size') limit = Math.max(limit, Number(p.value) || 0); });
    out.forEach(function (p) {
      if (p.kind === 'page') p.step = 1;
      else if (p.kind === 'offset') p.step = limit || 0;
    });
    return out;
  }

  function detectPaging(req) {
    return detectAllParams(req).filter(function (p) { return p.kind === 'page' || p.kind === 'offset'; });
  }

  function detectPageSize(req) {
    return detectAllParams(req).filter(function (p) { return p.kind === 'size'; });
  }

  function whereLabel(where) {
    return where === 'query' ? 'URL' : where === 'body' ? 'JSON 体' : '表单体';
  }

  function shortValue(v, max) {
    var s = String(v === null || v === undefined ? '' : v).replace(/\s+/g, ' ');
    var m = max || 24;
    return s.length > m ? s.slice(0, m - 1) + '…' : s;
  }

  function paramOptionLabel(p) {
    var prefix = whereLabel(p.where) + ' ' + p.key;
    if (p.kind === 'page') return prefix + '（页码 ' + p.value + '）';
    if (p.kind === 'offset') return prefix + '（偏移 ' + p.value + '）';
    if (p.kind === 'size') return prefix + '（每页 ' + p.value + '）';
    if (p.value === '') return prefix + '（空）';
    return prefix + ' = ' + shortValue(p.value, 26);
  }

  function sameParam(a, b) {
    return !!(a && b && a.where === b.where && a.key === b.key);
  }

  /* 值框解析：每行一个值，去掉空行并按原顺序去重 */
  function parseReplayValues(text) {
    var seen = Object.create(null);
    var out = [];
    String(text == null ? '' : text).split(/\r?\n/).forEach(function (line) {
      var s = line.trim();
      if (!s) return;
      if (seen[s]) return;
      seen[s] = true;
      out.push(s);
    });
    return out;
  }

  function rawReplayLines(text) {
    return String(text == null ? '' : text).split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
  }

  /* 抓取方案：按接口路径记住参数 / 页码 / 每页数量 / 间隔等，下次一键重发 */
  function planOfUrl(url) {
    if (!url) return null;
    var plans = state.prefs.plans || {};
    return plans[profileKey(url)] || null;
  }

  function saveReplayPlan(url, cand, start, step, max, sizeVal, delay, force, extras) {
    if (!url) return;
    if (!state.prefs.plans) state.prefs.plans = {};
    state.prefs.plans[profileKey(url)] = {
      param: cand ? { where: cand.where, key: cand.key, mode: cand.mode || cand.kind } : null,
      extra: (extras || []).map(function (r) {
        return { where: r.param.where, key: r.param.key, value: r.single };
      }),
      start: start,
      step: step,
      max: max,
      size: sizeVal,
      delay: delay,
      force: !!force,
      updated: Date.now()
    };
    var keys = Object.keys(state.prefs.plans);
    if (keys.length > MAX_PROFILES) {
      keys.sort(function (a, b) {
        return (state.prefs.plans[a].updated || 0) - (state.prefs.plans[b].updated || 0);
      });
      for (var i = 0; i < keys.length - MAX_PROFILES; i++) delete state.prefs.plans[keys[i]];
    }
    savePrefs(false);
  }

  function selectedReplayParam() {
    var selVal = $('replayParam').value;
    if (selVal === '') return null;
    return state.replayParamList[Number(selVal)] || null;
  }

  function isPagingParam(p) {
    return !!(p && (p.kind === 'page' || p.kind === 'offset'));
  }

  function paramIdOf(p) {
    return p ? p.where + ':' + p.key : '';
  }

  function findParamById(id) {
    if (!id) return null;
    for (var i = 0; i < state.replayParamList.length; i++) {
      if (paramIdOf(state.replayParamList[i]) === id) return state.replayParamList[i];
    }
    return null;
  }

  function autoSizeTextarea(ta) {
    if (!ta) return;
    ta.style.height = 'auto';
    var h = Math.min(104, Math.max(32, ta.scrollHeight));
    ta.style.height = h + 'px';
  }

  function autoSizeReplayValues() {
    autoSizeTextarea($('replayValues'));
  }

  /* 值框下方的一行说明：与原值相同 / 将改成什么 / 共 N 个值（去重） */
  function renderValuesInfoInto(box, p, text) {
    if (!box) return;
    var raw = rawReplayLines(text);
    var uniq = parseReplayValues(text);
    box.textContent = '';
    if (!p) {
      box.appendChild(el('span', 'rv-hint', '该请求没有可修改的参数，将原样重新发送一次'));
      return;
    }
    if (uniq.length > 1) {
      var dup = raw.length - uniq.length;
      box.appendChild(el('span', 'rv-badge changed', '共 ' + uniq.length + ' 个值' + (dup > 0 ? '（已去重 ' + dup + ' 个）' : '')));
      box.appendChild(el('span', 'rv-hint', '将依次发送 ' + uniq.length + ' 次并合并为一张表'));
      return;
    }
    var v = uniq[0];
    if (v === undefined || v === '') {
      box.appendChild(el('span', 'rv-hint', '填 1 个值 = 发送 1 次；每行 1 个值 = 批量逐个查询并合并'));
      return;
    }
    if (String(v) === String(p.value)) {
      box.appendChild(el('span', 'rv-hint', '与原值相同，将原样发送 1 次' + (isPagingParam(p) ? '；可调大「发送次数」连续翻页' : '')));
    } else {
      box.appendChild(el('span', 'rv-badge changed', '将把 ' + p.key + ' 改为 ' + shortValue(v, 26)));
      box.appendChild(el('span', 'rv-hint', isPagingParam(p) ? '发送 1 次；调大「发送次数」可按步长连续翻页' : '发送 1 次'));
    }
  }

  function updateReplayValuesInfo() {
    var ta = $('replayValues');
    renderValuesInfoInto($('replayValuesInfo'), selectedReplayParam(), ta ? ta.value : '');
  }

  /* 已经被主参数 / 其他附加行占用的参数 id 集合 */
  function usedParamIds(exceptRow) {
    var used = Object.create(null);
    if (exceptRow !== 'primary') {
      var prim = selectedReplayParam();
      if (prim) used[paramIdOf(prim)] = true;
    }
    state.replayExtraRows.forEach(function (r) {
      if (r === exceptRow) return;
      used[r.paramId] = true;
    });
    return used;
  }

  /* 附加参数行（「再改一个参数」）：默认 1 行，可继续添加，用于一次改多个参数 / 每页数量没识别出来时兜底 */
  function renderExtraRows() {
    var box = $('replayExtraRows');
    if (!box) return;
    box.textContent = '';
    state.replayExtraRows.forEach(function (row, idx) {
      var p = findParamById(row.paramId);
      var wrap = el('div', 'replay-param-row');
      wrap.dataset.idx = String(idx);

      var selRow = el('div', 'replay-field');
      selRow.appendChild(el('span', 'lbl', '参数'));
      var sel = el('select', 'replay-select replay-extra-param');
      sel.title = '再选一个要修改的参数（同一参数不能重复）';
      var used = usedParamIds(row);
      state.replayParamList.forEach(function (pp) {
        var opt = el('option', '', paramOptionLabel(pp));
        opt.value = paramIdOf(pp);
        if (used[paramIdOf(pp)]) opt.disabled = true;
        sel.appendChild(opt);
      });
      if (row.paramId) sel.value = row.paramId;
      sel.addEventListener('change', function () {
        row.paramId = sel.value;
        var np = findParamById(row.paramId);
        row.text = np ? np.value : '';
        renderExtraRows();
        updateReplayPreview();
      });
      selRow.appendChild(sel);
      var rm = el('button', 'replay-row-remove', '×');
      rm.type = 'button';
      rm.title = '移除这个参数';
      rm.setAttribute('aria-label', '移除这个参数');
      rm.addEventListener('click', function () {
        state.replayExtraRows.splice(idx, 1);
        renderExtraRows();
        updateReplayPreview();
      });
      selRow.appendChild(rm);
      wrap.appendChild(selRow);

      var origRow = el('div', 'replay-field');
      origRow.appendChild(el('span', 'lbl', '原值'));
      var orig = el('code', 'replay-orig replay-extra-orig' + (!p || p.value === '' ? ' empty' : ''), p ? (p.value === '' ? '（空）' : p.value) : '—');
      orig.title = p ? '原值：' + (p.value === '' ? '（空）' : p.value) + '；点击恢复为原值' : '';
      orig.addEventListener('click', function () {
        if (!p) return;
        row.text = p.value;
        renderExtraRows();
        updateReplayPreview();
      });
      origRow.appendChild(orig);
      wrap.appendChild(origRow);

      var valRow = el('div', 'replay-field top');
      valRow.appendChild(el('span', 'lbl', '新值'));
      var vwrap = el('div', 'replay-values-wrap');
      var ta = el('textarea', 'replay-values replay-extra-values');
      ta.rows = 1;
      ta.spellcheck = false;
      ta.placeholder = '新值；每行一个值 = 批量逐个查询并合并';
      ta.value = row.text != null ? row.text : (p ? p.value : '');
      ta.title = '填 1 个值：只改这个值重新发送；每行 1 个值：依次用每个值请求并合并成一张表（Ctrl / ⌘ + Enter 直接发送）';
      var info = el('div', 'replay-values-info');
      ta.addEventListener('input', function () {
        row.text = ta.value;
        autoSizeTextarea(ta);
        renderValuesInfoInto(info, p, ta.value);
        updateReplayPreview();
      });
      ta.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) {
          ev.preventDefault();
          runReplay();
        }
      });
      vwrap.appendChild(ta);
      vwrap.appendChild(info);
      valRow.appendChild(vwrap);
      wrap.appendChild(valRow);

      box.appendChild(wrap);
      autoSizeTextarea(ta);
      renderValuesInfoInto(info, p, ta.value);
    });
    var addBtn = $('replayAddParamBtn');
    if (addBtn) {
      var usedAll = usedParamIds(null);
      var left = state.replayParamList.filter(function (pp) { return !usedAll[paramIdOf(pp)]; });
      addBtn.hidden = !left.length;
      addBtn.title = left.length
        ? '一次改多个参数（例如每页数量没被自动识别时，在这里再加一个参数手动改）'
        : '所有参数都已经在修改列表里了';
    }
  }

  /* 添加一行附加参数：优先选未使用的每页数量参数，其次第一个非空参数，再其次第一个参数 */
  function addExtraParamRow() {
    var used = usedParamIds(null);
    var left = state.replayParamList.filter(function (pp) { return !used[paramIdOf(pp)]; });
    if (!left.length) {
      toast('所有参数都已经在修改列表里了');
      return;
    }
    var pick = null;
    for (var i = 0; i < left.length; i++) { if (left[i].kind === 'size') { pick = left[i]; break; } }
    if (!pick) {
      for (var j = 0; j < left.length; j++) { if (left[j].value !== '') { pick = left[j]; break; } }
    }
    if (!pick) pick = left[0];
    state.replayExtraRows.push({ paramId: paramIdOf(pick), text: pick.value });
    renderExtraRows();
    updateReplayPreview();
    var tas = document.querySelectorAll('#replayExtraRows .replay-extra-values');
    if (tas.length) {
      try { tas[tas.length - 1].focus(); } catch (e) {}
    }
  }

  /* 把选中的参数回填到「原值 / 新值 / 起始值 / 步长」，并按是否页码参数切换翻页输入是否可用 */
  function fillReplayParamUi(resetValues) {
    var p = selectedReplayParam();
    var paging = isPagingParam(p);
    var orig = $('replayOrigValue');
    if (orig) {
      orig.textContent = p ? (p.value === '' ? '（空）' : p.value) : '—';
      orig.title = p ? '原值：' + (p.value === '' ? '（空）' : p.value) + '；点击恢复为原值' : '';
      orig.classList.toggle('empty', !p || p.value === '');
    }
    if (resetValues) {
      if ($('replayValues')) $('replayValues').value = p ? p.value : '';
      if (paging) {
        $('replayStart').value = p && /^-?\d+$/.test(p.value) ? p.value : '1';
        $('replayStep').value = String(p && p.step ? p.step : 1);
      } else {
        $('replayStart').value = '1';
        $('replayStep').value = '1';
      }
    }
    ['replayStart', 'replayStep', 'replayMax'].forEach(function (id) {
      var input = $(id);
      if (input) input.disabled = !paging;
    });
    var sec = $('replayRangeSec');
    if (sec) sec.classList.toggle('is-off', !paging);
    var hint = $('replayRangeHint');
    if (hint) hint.textContent = paging
      ? '仅对页码 / 偏移参数生效'
      : (p ? '当前参数不是页码参数：直接在「新值」里填，多行 = 批量' : '没有可修改的参数');
    autoSizeReplayValues();
    updateReplayValuesInfo();
    renderExtraRows();
  }

  /* ---------------- 从表格批量导入（粘贴 / CSV / XLSX，每行 = 一组查询条件） ---------------- */
  function importParams() {
    return state.replayParamList || [];
  }

  function tableFromRowsSafe(rows, hasHeader) {
    try {
      if (IMP && typeof IMP.tableFromRows === 'function') return IMP.tableFromRows(rows, hasHeader);
    } catch (e) {}
    return { headers: [], rows: [] };
  }

  function importSheet() {
    var st = state.importState;
    if (!st || !st.sheets || !st.sheets.length) return null;
    return st.sheets[st.sheetIdx] || st.sheets[0];
  }

  /* 单列且第一格不是参数名 → 当成纯值列表（所有行都是数据）；否则默认第一行是表头 */
  function guessImportHeader(rows) {
    var first = (rows && rows[0]) || [];
    if (first.length <= 1) {
      var cell = String(first[0] == null ? '' : first[0]).trim().toLowerCase();
      if (!cell) return true;
      var params = importParams();
      for (var i = 0; i < params.length; i++) {
        if (String(params[i].key).toLowerCase() === cell) return true;
      }
      return false;
    }
    return true;
  }

  function refreshImportTable(remap) {
    var st = state.importState;
    if (!st) return;
    var sh = importSheet();
    st.table = sh ? tableFromRowsSafe(sh.rows, st.hasHeader) : { headers: [], rows: [] };
    if (remap) autoImportMapping();
    renderImportMeta();
    renderImportPreview();
    renderImportMapping();
    updateImportFooter();
  }

  function beginImportSheets(sheets, name) {
    var st = state.importState;
    if (!st) return;
    var idx = 0;
    for (var i = 0; i < sheets.length; i++) {
      if (sheets[i].rows && sheets[i].rows.length) { idx = i; break; }
    }
    st.sheets = sheets;
    st.sheetIdx = idx;
    st.fileName = name || '';
    st.fromPaste = false;
    st.mapping = {};
    st.hasHeader = guessImportHeader((sheets[idx] || {}).rows);
    $('importHeader').checked = !!st.hasHeader;
    refreshImportTable(true);
  }

  function autoImportMapping() {
    var st = state.importState;
    if (!st) return;
    var tbl = st.table || { headers: [], rows: [] };
    var params = importParams();
    var map = {};
    var usedCols = {};
    /* 1) 表头名 = 参数名（忽略大小写和前后空格）自动对应 */
    params.forEach(function (p) {
      var key = String(p.key).toLowerCase();
      for (var c = 0; c < tbl.headers.length; c++) {
        if (usedCols[c]) continue;
        if (String(tbl.headers[c]).trim().toLowerCase() === key) { map[paramIdOf(p)] = c; usedCols[c] = true; break; }
      }
    });
    /* 2) 只有一列：对应到面板当前选中的参数（没选就第一个参数） */
    if (tbl.headers.length === 1 && !Object.keys(map).length) {
      var prim = selectedReplayParam() || params[0];
      if (prim) map[paramIdOf(prim)] = 0;
    }
    st.mapping = map;
  }

  /* 把导入弹窗当前的表格式映射算成可发送的计划（按行配对 + 去重 + 空行跳过 + 上限截断） */
  function importPlan() {
    var st = state.importState;
    if (!st || !st.table || !st.table.headers.length) return { ok: false, reason: '先粘贴表格或选择文件' };
    var tbl = st.table;
    var params = importParams();
    if (!params.length) return { ok: false, reason: '该请求没有可修改的参数' };
    var maps = [];
    params.forEach(function (p) {
      var col = st.mapping ? st.mapping[paramIdOf(p)] : undefined;
      if (col == null || col < 0 || col >= tbl.headers.length) return;
      maps.push({ param: p, col: Number(col), header: tbl.headers[col] });
    });
    if (!maps.length) return { ok: false, reason: '请至少给一个参数选择表格列' };
    var total = tbl.rows.length;
    if (!total) return { ok: false, reason: '表格里没有数据行' };
    var rows = tbl.rows.slice(0, MAX_IMPORT_ROWS);
    var seen = Object.create(null);
    var pairs = [];
    var dup = 0;
    var emptyRows = 0;
    rows.forEach(function (r) {
      var vals = maps.map(function (m) { return r[m.col] == null ? '' : String(r[m.col]); });
      if (vals.every(function (v) { return v === ''; })) { emptyRows++; return; }
      var sig = vals.join('\u0001');
      if (seen[sig]) { dup++; return; }
      seen[sig] = true;
      pairs.push({
        assigns: maps.map(function (m, i) { return { param: m.param, val: vals[i] }; })
      });
    });
    return {
      ok: pairs.length > 0,
      reason: pairs.length ? '' : '没有有效的条件行',
      maps: maps, pairs: pairs, dup: dup, emptyRows: emptyRows,
      total: total, truncated: total > MAX_IMPORT_ROWS
    };
  }

  function renderImportMeta() {
    var st = state.importState;
    if (!st) return;
    var sel = $('importSheet');
    if (sel) {
      if (st.sheets && st.sheets.length > 1) {
        sel.hidden = false;
        sel.textContent = '';
        st.sheets.forEach(function (s, i) {
          var o = el('option', '', (s.name || ('Sheet' + (i + 1))) + '（' + ((s.rows && s.rows.length) || 0) + ' 行）');
          o.value = String(i);
          sel.appendChild(o);
        });
        sel.value = String(st.sheetIdx || 0);
      } else {
        sel.hidden = true;
        sel.textContent = '';
      }
    }
    var info = $('importFileInfo');
    if (info) {
      info.textContent = st.fromPaste ? '来源：粘贴内容' : (st.fileName ? '来源：' + st.fileName : '');
    }
    if ($('importHeader')) $('importHeader').checked = !!st.hasHeader;
  }

  function renderImportPreview() {
    var st = state.importState;
    var table = $('importPreview');
    if (!st || !table) return;
    var tbl = st.table || { headers: [], rows: [] };
    var params = importParams();
    var colUse = {};
    params.forEach(function (p) {
      var c = st.mapping ? st.mapping[paramIdOf(p)] : undefined;
      if (c != null && c >= 0) (colUse[c] = colUse[c] || []).push(p.key);
    });
    table.textContent = '';
    var thead = el('thead');
    var htr = el('tr');
    htr.appendChild(el('th', 'imp-idx', '#'));
    tbl.headers.forEach(function (h, c) {
      var th = el('th', '');
      var col = el('span', 'imp-col-letter', IMP.colName(c));
      th.appendChild(col);
      th.appendChild(document.createTextNode(h));
      if (colUse[c]) {
        var use = el('span', 'imp-used', '→ ' + colUse[c].join(' / '));
        th.appendChild(use);
        th.classList.add('is-used');
      }
      th.title = '第 ' + IMP.colName(c) + ' 列：' + h;
      htr.appendChild(th);
    });
    thead.appendChild(htr);
    table.appendChild(thead);
    if (tbl.headers.length) {
      var tbody = el('tbody');
      tbl.rows.slice(0, 6).forEach(function (r, i) {
        var tr = el('tr');
        tr.appendChild(el('td', 'imp-idx', String(i + 1)));
        for (var c = 0; c < tbl.headers.length; c++) {
          var v = r[c] == null ? '' : String(r[c]);
          var td = el('td', '', v === '' ? '（空）' : shortValue(v, 22));
          if (v === '') td.classList.add('imp-empty-cell');
          td.title = v;
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
    }
    var pvInfo = $('importPreviewInfo');
    if (pvInfo) {
      if (!tbl.headers.length) {
        pvInfo.textContent = '还没有数据：在上面粘贴表格（含表头）或选择 .xlsx / .csv 文件';
      } else {
        var txt = '共 ' + tbl.headers.length + ' 列 × ' + tbl.rows.length + ' 行数据' + (tbl.rows.length > 6 ? '（预览前 6 行）' : '');
        if (tbl.rows.length > MAX_IMPORT_ROWS) txt += ' · 超过上限 ' + MAX_IMPORT_ROWS + ' 行，只发送前 ' + MAX_IMPORT_ROWS + ' 行';
        pvInfo.textContent = txt;
      }
    }
  }

  function renderImportMapping() {
    var st = state.importState;
    var box = $('importMapList');
    if (!st || !box) return;
    box.textContent = '';
    var params = importParams();
    var tbl = st.table || { headers: [], rows: [] };
    var hint = $('importMapHint');
    if (!params.length) {
      box.appendChild(el('div', 'imp-empty', '该请求没有可修改的参数，无法按表格改参数'));
      if (hint) hint.textContent = '';
      return;
    }
    if (!tbl.headers.length) {
      box.appendChild(el('div', 'imp-empty', '粘贴表格或选择文件后，这里会列出「参数 ← 表格列」的对应关系，可直接逐个改'));
      if (hint) hint.textContent = '';
      return;
    }
    params.forEach(function (p) {
      var id = paramIdOf(p);
      var row = el('div', 'import-map-row');
      var left = el('span', 'imp-param');
      left.appendChild(el('span', 'imp-where', whereLabel(p.where)));
      left.appendChild(el('code', 'imp-key', p.key));
      left.appendChild(el('span', 'imp-orig', '原值 ' + (p.value === '' ? '（空）' : shortValue(p.value, 14))));
      row.appendChild(left);
      var sel = el('select', 'replay-select imp-col');
      sel.title = '选择表格里哪一列作为参数 ' + p.key + ' 的新值';
      sel.setAttribute('data-param', id);
      var o0 = el('option', '', '不使用');
      o0.value = '';
      sel.appendChild(o0);
      tbl.headers.forEach(function (h, c) {
        var o = el('option', '', '列 ' + IMP.colName(c) + (h && h !== IMP.colName(c) ? '：' + h : ''));
        o.value = String(c);
        sel.appendChild(o);
      });
      var cur = st.mapping ? st.mapping[id] : undefined;
      sel.value = cur == null ? '' : String(cur);
      sel.addEventListener('change', function () {
        if (sel.value === '') delete st.mapping[id];
        else st.mapping[id] = Number(sel.value);
        renderImportPreview();
        updateImportFooter();
      });
      row.appendChild(sel);
      box.appendChild(row);
    });
    var used = Object.keys(st.mapping || {}).length;
    if (hint) hint.textContent = '已对应 ' + used + ' 个参数；表头名与参数名一致的会自动对应';
  }

  function updateImportFooter() {
    var btn = $('importApplyBtn');
    var info = $('importFootInfo');
    if (!btn || !info) return;
    var st = state.importState;
    if (!st || !st.table || !st.table.headers.length || !st.table.rows.length) {
      btn.disabled = true;
      info.textContent = '先粘贴表格或选择文件';
      return;
    }
    var plan = importPlan();
    if (!plan.ok) {
      btn.disabled = true;
      info.textContent = plan.reason || '';
      return;
    }
    btn.disabled = false;
    var parts = ['将发送 ' + plan.pairs.length + ' 行'];
    if (plan.dup) parts.push('重复 ' + plan.dup + ' 行已合并');
    if (plan.emptyRows) parts.push('跳过空行 ' + plan.emptyRows);
    if (plan.truncated) parts.push('超过上限 ' + MAX_IMPORT_ROWS + ' 行，只取前 ' + MAX_IMPORT_ROWS + ' 行');
    info.textContent = parts.join(' · ');
  }

  function openImportModal() {
    if (!state.current || !state.current.request) {
      toast('该记录没有捕获到请求信息');
      return;
    }
    if (!state.replayParamList.length) {
      toast('该请求没有可修改的参数，无法按表格改参数');
      return;
    }
    state.importState = {
      sheets: [], sheetIdx: 0, hasHeader: true, mapping: {}, table: null, fileName: '', fromPaste: false
    };
    if ($('importPaste')) $('importPaste').value = '';
    if ($('importFileInput')) $('importFileInput').value = '';
    if ($('importHeader')) $('importHeader').checked = true;
    refreshImportTable(true);
    $('importOverlay').hidden = false;
    try { $('importPaste').focus(); } catch (e) {}
  }

  function closeImportModal() {
    if ($('importOverlay')) $('importOverlay').hidden = true;
  }

  function applyImportTable() {
    var st = state.importState;
    var plan = importPlan();
    if (!st || !plan.ok) {
      toast(plan.reason || '还没有可用的表格数据');
      return;
    }
    state.replayTable = {
      maps: plan.maps,
      pairs: plan.pairs,
      dup: plan.dup,
      emptyRows: plan.emptyRows,
      truncated: plan.truncated,
      total: plan.total,
      fileName: st.fromPaste ? '粘贴的表格' : (st.fileName || '表格')
    };
    closeImportModal();
    syncReplayTableUi();
    updateReplayPreview();
    toast('已按表格生成 ' + plan.pairs.length + ' 行查询条件，点「' + $('replayRunBtn').textContent + '」开始');
  }

  function renderReplayTableCard() {
    var t = state.replayTable;
    if (!t) return;
    var info = $('replayTableInfo');
    if (info) {
      info.textContent = t.fileName + ' · 表格 ' + t.total + ' 行' +
        (t.dup ? '，重复 ' + t.dup + ' 行已合并' : '') +
        (t.truncated ? '，只取前 ' + MAX_IMPORT_ROWS + ' 行' : '') +
        ' → 将发送 ' + t.pairs.length + ' 行';
    }
    var map = $('replayTableMap');
    if (!map) return;
    map.textContent = '';
    t.maps.forEach(function (m) {
      var chip = el('span', 'rtc-chip');
      chip.appendChild(el('code', '', m.param.key));
      chip.appendChild(document.createTextNode(' ← 列 ' + IMP.colName(m.col) + ' ' + m.header));
      chip.title = whereLabel(m.param.where) + ' ' + m.param.key + ' 取自表格第 ' + IMP.colName(m.col) + ' 列（' + m.header + '）';
      map.appendChild(chip);
    });
    map.appendChild(el('span', 'rtc-hint', '表格每一行 = 一组条件；结果合并成一张表，并带上这些参数作为来源列'));
  }

  /* 表格模式与手填模式的界面切换 */
  function syncReplayTableUi() {
    var t = state.replayTable;
    var card = $('replayTableCard');
    var sec = $('replayParamSec');
    if (card) card.hidden = !t;
    if (sec) sec.hidden = !!t;
    if (!t) return;
    renderReplayTableCard();
    ['replayStart', 'replayStep', 'replayMax', 'replaySize'].forEach(function (id) {
      if ($(id)) $(id).disabled = true;
    });
    if ($('replayHint')) {
      $('replayHint').textContent = '已导入表格：每行一组条件，逐行发送并合并成一张表；「每次间隔」可调慢避免接口限流，失败会自动跳过。';
    }
    if ($('replayRangeHint')) $('replayRangeHint').textContent = '表格模式不使用翻页设置，「每次间隔」仍生效';
  }

  function clearReplayTable() {
    if (!state.replayTable) return;
    state.replayTable = null;
    openReplayPanel();
    toast('已改回手动填参数');
  }

  /* 表格模式下的「原请求 → 改后请求」预览：用第一行条件做示例 */
  function updateReplayTablePreview(req) {
    var t = state.replayTable;
    var fromEl = $('replayFrom');
    var toEl = $('replayTo');
    var diffEl = $('replayDiff');
    if (!fromEl || !toEl || !diffEl) return;
    var origMethod = String(req.method || 'GET').toUpperCase();
    var sizeCand = state.replaySize || null;
    var sizeVal = null;
    if (sizeCand && !$('replaySizeRow').hidden) {
      var sv = parseInt($('replaySize').value, 10);
      if (isFinite(sv) && sv > 0) sizeVal = sv;
    }
    var first = t.pairs[0] || { assigns: [] };
    var built = buildReplayRequest(req, first.assigns, sizeCand, sizeVal);
    fromEl.textContent = shortReqLabel(origMethod, req.url);
    fromEl.title = origMethod + ' ' + req.url;
    var toLabel = shortReqLabel(built.method, built.url);
    if (built.body && built.method !== 'GET' && built.method !== 'HEAD') {
      var bodyText = String(built.body);
      toLabel += ' · 体 ' + (bodyText.length > 90 ? bodyText.slice(0, 89) + '…' : bodyText);
    }
    toEl.textContent = toLabel;
    toEl.title = built.method + ' ' + built.url + (built.body && built.method !== 'GET' && built.method !== 'HEAD' ? '\n请求体：' + built.body : '');
    diffEl.textContent = '';
    diffEl.appendChild(el('span', 'replay-diff-chip changed', '按表格逐行发送 ' + t.pairs.length + ' 组条件（第 1 行示例）'));
    t.maps.forEach(function (m) {
      var sample = '';
      first.assigns.forEach(function (a) {
        if (sameParam(a.param, m.param)) sample = a.val;
      });
      diffEl.appendChild(el('span', 'replay-diff-chip', m.param.key + ' ← 列 ' + IMP.colName(m.col) +
        (sample !== '' ? '（' + shortValue(sample, 18) + '）' : '')));
    });
    if (t.truncated) diffEl.appendChild(el('span', 'replay-diff-none', '· 超过 ' + MAX_IMPORT_ROWS + ' 行，只发送前 ' + MAX_IMPORT_ROWS + ' 行'));
    $('replayRunBtn').textContent = '按表格批量查询 ' + t.pairs.length + ' 行并合并';
  }

  function openReplayPanel() {
    if (!state.current || !state.current.request || !state.current.request.url) {
      toast('该记录没有捕获到请求信息，无法重放');
      return;
    }
    var req = state.current.request;
    var all = detectAllParams(req);
    state.replayParams = all;
    state.replayCandidates = all.filter(function (p) { return p.kind === 'page' || p.kind === 'offset'; });
    var sizeCands = all.filter(function (p) { return p.kind === 'size'; });
    state.replaySizes = sizeCands;
    state.replaySize = sizeCands[0] || null;
    state.replayExtraRows = [];
    state.replayTable = null;
    closeImportModal();

    /* 下拉排序：页码 / 偏移 → 每页数量 → 有值参数 → 空值参数（同组保持请求里的原始顺序） */
    var rank = function (p) {
      if (p.kind === 'page' || p.kind === 'offset') return 0;
      if (p.kind === 'size') return 1;
      return p.value !== '' ? 2 : 3;
    };
    var ordered = all.map(function (p, i) { return { p: p, i: i }; }).sort(function (a, b) {
      return (rank(a.p) - rank(b.p)) || (a.i - b.i);
    }).map(function (x) { return x.p; });
    state.replayParamList = ordered;

    var sel = $('replayParam');
    sel.textContent = '';
    ordered.forEach(function (p, i) {
      var opt = el('option', '', paramOptionLabel(p));
      opt.value = String(i);
      sel.appendChild(opt);
    });
    if (!ordered.length) {
      var opt0 = el('option', '', '（没有可修改的参数，将原样重发）');
      opt0.value = '';
      sel.appendChild(opt0);
    }
    if ($('replayParamCount')) $('replayParamCount').textContent = ordered.length ? '共 ' + ordered.length + ' 个参数' : '';

    /* 默认选中：页码 / 偏移参数 → 第一个非空普通参数 → 第一个参数 */
    var defIdx = -1;
    var i;
    for (i = 0; i < ordered.length; i++) {
      if (ordered[i].kind === 'page' || ordered[i].kind === 'offset') { defIdx = i; break; }
    }
    if (defIdx === -1) {
      for (i = 0; i < ordered.length; i++) {
        if (ordered[i].kind !== 'size' && ordered[i].value !== '') { defIdx = i; break; }
      }
    }
    if (defIdx === -1 && ordered.length) defIdx = 0;
    sel.value = defIdx >= 0 ? String(defIdx) : '';

    $('replayMax').value = '1';
    $('replayDelay').value = '300';
    $('replayForce').checked = false;

    if (state.replaySize) {
      $('replaySizeRow').hidden = false;
      $('replaySize').value = String(state.replaySize.value);
      $('replaySizeKey').textContent = whereLabel(state.replaySize.where) + ' ' + state.replaySize.key;
    } else {
      $('replaySizeRow').hidden = true;
      $('replaySize').value = '';
      $('replaySizeKey').textContent = '';
    }

    fillReplayParamUi(true);

    /* 载入上次保存的方案（参数 / 附加参数 / 起始 / 步长 / 次数 / 每页数量 / 间隔 / 重复页继续） */
    var meta = findEntry(state.currentId);
    var plan = planOfUrl((meta && meta.url) || req.url);
    var planMatched = false;
    if (plan) {
      if (plan.param && ordered.length) {
        for (var pi = 0; pi < ordered.length; pi++) {
          if (ordered[pi].where === plan.param.where && ordered[pi].key === plan.param.key) {
            sel.value = String(pi);
            planMatched = true;
            break;
          }
        }
      }
      if (planMatched) {
        fillReplayParamUi(true);
        var pp = ordered[Number(sel.value)];
        if (isPagingParam(pp)) {
          if (plan.start != null && isFinite(Number(plan.start))) $('replayStart').value = String(plan.start);
          if (plan.step != null && isFinite(Number(plan.step)) && Number(plan.step) !== 0) $('replayStep').value = String(plan.step);
          if ($('replayValues') && plan.start != null && isFinite(Number(plan.start))) $('replayValues').value = String(plan.start);
        }
      }
      if (Array.isArray(plan.extra) && plan.extra.length) {
        var primNow = selectedReplayParam();
        plan.extra.forEach(function (ex) {
          var ep = findParamById(ex.where + ':' + ex.key);
          if (!ep || sameParam(ep, primNow)) return;
          if (state.replayExtraRows.some(function (r) { return r.paramId === paramIdOf(ep); })) return;
          state.replayExtraRows.push({ paramId: paramIdOf(ep), text: ex.value != null ? String(ex.value) : ep.value });
        });
      }
      if (plan.max != null && isFinite(Number(plan.max)) && Number(plan.max) >= 1) $('replayMax').value = String(Math.min(100, Math.trunc(Number(plan.max))));
      if (state.replaySize && plan.size != null && isFinite(Number(plan.size)) && Number(plan.size) > 0) $('replaySize').value = String(plan.size);
      if (plan.delay != null && isFinite(Number(plan.delay)) && Number(plan.delay) >= 0) $('replayDelay').value = String(Math.min(5000, Math.trunc(Number(plan.delay))));
      $('replayForce').checked = !!plan.force;
    }
    $('replayPlanBtn').hidden = !plan;

    fillReplayParamUi(false);
    syncReplayTableUi();

    var kind = state.current.kind || 'json';
    var hint = '';
    if (ordered.length > 1) hint += '在「参数」里选要改的参数：填 1 个值发 1 次；每行 1 个值会依次查询并合并成一张表；点「再改一个参数」可一次改多个。';
    else if (!ordered.length) hint += '该请求没有可修改的参数：可直接重新发送当前请求一次。';
    if (ordered.length) hint += ' 点「从表格导入」可粘贴 Excel 或选择 xlsx / CSV：每行一组条件，按行批量查询。';
    if (state.replaySize) hint += ' 改「每页数量」可一次拿更多行（例如 10 → 100）。';
    if (kind === 'html' || kind === 'hybrid') hint += ' 当前为 HTML 表格 / 混合响应，按所选数据表解析后合并。';
    if (plan) hint += ' 已载入上次方案' + (planMatched || !plan.param ? '' : '（参数已变化）') + '，可点「按方案重发并导出」。';
    $('replayHint').textContent = hint;
    $('replayStatus').textContent = '';
    $('replayPanel').hidden = false;
    autoSizeReplayValues();
    updateReplayValuesInfo();
    updateReplayPreview();
  }

  /*
   * 收集当前要改的「参数行」：主行（#replayParam + #replayValues）在前，附加行在后。
   * 每行：{ param, primary, paging, values:[...], single, batch }
   */
  function collectReplayRows() {
    var rows = [];
    var prim = selectedReplayParam();
    if (prim) {
      var text = $('replayValues') ? $('replayValues').value : '';
      var vals = parseReplayValues(text);
      var paging = isPagingParam(prim);
      var single = vals.length ? vals[0] : '';
      if (paging && single === '') single = String($('replayStart').value || '1');
      rows.push({
        param: prim, primary: true, paging: paging,
        values: vals.length > 1 ? vals : [single], single: single, batch: vals.length > 1
      });
    }
    state.replayExtraRows.forEach(function (r) {
      var p = findParamById(r.paramId);
      if (!p) return;
      var vals = parseReplayValues(r.text || '');
      var single = vals.length ? vals[0] : '';
      if (single === '') single = p.value;
      rows.push({
        param: p, primary: false, paging: false,
        values: vals.length > 1 ? vals : [single], single: single, batch: vals.length > 1
      });
    });
    return rows;
  }

  /* 读取面板里当前的参数值（打开预览与真正发送共用同一套兜底逻辑） */
  function replayFormValues() {
    var rows = collectReplayRows();
    var param = selectedReplayParam();
    var prim = rows.length ? rows[0] : null;
    var paging = !!(param && isPagingParam(param));
    var start = parseInt($('replayStart').value, 10);
    if (!isFinite(start)) start = param && /^-?\d+$/.test(param.value) ? Number(param.value) : 1;
    var step = parseInt($('replayStep').value, 10);
    if (!isFinite(step) || step === 0) step = param && param.step ? param.step : 1;
    var max = parseInt($('replayMax').value, 10);
    if (!isFinite(max) || max < 1) max = 1;
    if (max > 100) max = 100;
    var delay = parseInt($('replayDelay') ? $('replayDelay').value : '300', 10);
    if (!isFinite(delay) || delay < 0) delay = 300;
    if (delay > 5000) delay = 5000;
    var force = !!($('replayForce') && $('replayForce').checked);
    var sizeCand = state.replaySize || null;
    var sizeVal = null;
    if (sizeCand && !$('replaySizeRow').hidden) {
      var sv = parseInt($('replaySize').value, 10);
      if (isFinite(sv) && sv > 0) sizeVal = sv;
    }
    var primaryBatch = !!(prim && prim.batch);
    var single = prim ? prim.single : '';
    var numeric = /^-?\d+$/.test(single);
    if (paging && !primaryBatch && numeric) start = Number(single);
    var batchRows = rows.filter(function (r) { return r.batch; });
    return {
      rows: rows, param: param, cand: param, paging: paging,
      batch: batchRows.length > 0, batchRows: batchRows,
      values: prim ? prim.values : [],
      single: single, numeric: numeric,
      start: start, step: step, max: max, delay: delay, force: force,
      sizeCand: sizeCand, sizeVal: sizeVal
    };
  }

  /* 批量查询的总次数：单个批量行 = 值的个数；多个批量行 = 笛卡尔积（上限 100） */
  function replayBatchTotal(f) {
    if (!f.batchRows.length) return 0;
    var total = 1;
    f.batchRows.forEach(function (r) { total *= r.values.length; });
    return Math.min(100, total);
  }

  /* 预览里的短地址：只留 方法 + 地址 */
  function shortReqLabel(method, url) {
    var label = method + ' ' + String(url || '');
    if (label.length > 120) label = label.slice(0, 117) + '…';
    return label;
  }

  /*
   * 实时预览「原请求 → 改后请求」以及改动了哪些参数，
   * 让「改参数重发」所见即所得，不用先发出去才知道改成了什么。
   */
  function updateReplayPreview() {
    if (!state.current || !state.current.request) return;
    var req = state.current.request;
    if (state.replayTable) { updateReplayTablePreview(req); return; }
    var f = replayFormValues();
    var fromEl = $('replayFrom');
    var toEl = $('replayTo');
    var diffEl = $('replayDiff');
    if (!fromEl || !toEl || !diffEl) return;
    var origMethod = String(req.method || 'GET').toUpperCase();

    /* 第一次发送会用到的参数值（批量行取第一个值） */
    var firstAssigns = f.rows.map(function (r) {
      var v = r.batch ? r.values[0] : (r.primary && f.paging && f.numeric && !f.batch ? f.start : r.single);
      return { param: r.param, val: v };
    });
    var built = buildReplayRequest(req, firstAssigns, f.sizeCand, f.sizeVal);
    fromEl.textContent = shortReqLabel(origMethod, req.url);
    fromEl.title = origMethod + ' ' + req.url;
    var toLabel = shortReqLabel(built.method, built.url);
    if (built.body && built.method !== 'GET' && built.method !== 'HEAD') {
      var bodyText = String(built.body);
      toLabel += ' · 体 ' + (bodyText.length > 90 ? bodyText.slice(0, 89) + '…' : bodyText);
    } else if (origMethod !== built.method) {
      toLabel += ' · 体已清空';
    }
    toEl.textContent = toLabel;
    toEl.title = built.method + ' ' + built.url + (built.body && built.method !== 'GET' && built.method !== 'HEAD' ? '\n请求体：' + built.body : '');

    diffEl.textContent = '';
    var chips = [];
    var changed = false;
    if (f.sizeCand && f.sizeVal != null && !f.rows.some(function (r) { return sameParam(r.param, f.sizeCand); })) {
      var sizeSame = Number(f.sizeCand.value) === Number(f.sizeVal);
      chips.push({ text: '每页数量 ' + f.sizeCand.key + '：' + f.sizeCand.value + (sizeSame ? '（不变）' : ' → ' + f.sizeVal), changed: !sizeSame });
      if (!sizeSame) changed = true;
    }
    f.rows.forEach(function (r) {
      var origVal = r.param.value === '' ? '（空）' : r.param.value;
      if (r.batch) {
        chips.push({ text: r.param.key + '：' + origVal + ' → ' + r.values.length + ' 个值（逐个发送并合并）', changed: true });
        changed = true;
      } else if (r.primary && f.paging && f.numeric) {
        if (f.max > 1) {
          var last = f.start + (f.max - 1) * f.step;
          chips.push({ text: r.param.key + '：' + f.start + ' → ' + last + '（共 ' + f.max + ' 次）', changed: true });
          changed = true;
        } else {
          var pSame = Number(r.param.value) === Number(f.start);
          chips.push({ text: r.param.key + '：' + origVal + (pSame ? '（不变）' : ' → ' + f.start), changed: !pSame });
          if (!pSame) changed = true;
        }
      } else {
        var vSame = String(r.param.value) === String(r.single);
        chips.push({ text: r.param.key + '：' + origVal + (vSame ? '（不变）' : ' → ' + shortValue(r.single, 32)), changed: !vSame });
        if (!vSame) changed = true;
      }
    });
    if (!chips.length) {
      diffEl.appendChild(el('span', 'replay-diff-none', '没有可修改的参数，将原样重新发送一次'));
    } else if (!changed && f.max === 1) {
      chips.forEach(function (c) { diffEl.appendChild(el('span', 'replay-diff-chip', c.text)); });
      diffEl.appendChild(el('span', 'replay-diff-none', '· 参数未改动，将原样重发一次'));
    } else {
      chips.forEach(function (c) {
        diffEl.appendChild(el('span', 'replay-diff-chip' + (c.changed ? ' changed' : ''), c.text));
      });
    }
    var batchCount = replayBatchTotal(f);
    $('replayRunBtn').textContent = f.batch
      ? '批量查询 ' + batchCount + (f.batchRows.length > 1 ? ' 组' : ' 个值') + '并合并'
      : (f.paging && f.max > 1 ? '连续发送 ' + f.max + ' 次并合并' : '重新发送');
  }

  /* assigns: [{ param, val }] —— 一次请求要改的若干参数（参数行 1 行或多行） */
  function buildReplayRequest(req, assigns, sizeCand, sizeVal) {
    var url = new URL(req.url);
    var method = String(req.method || 'GET').toUpperCase();
    var headers = {};
    var src = req.headers || {};
    Object.keys(src).forEach(function (k) {
      var lk = k.toLowerCase();
      if (lk === 'cookie' || lk === 'content-length' || lk === 'host' || lk === 'connection' || lk === 'accept-encoding' || lk === 'origin' || lk === 'referer') return;
      headers[k] = src[k];
    });
    var body = req.body;
    var isForm = isFormBody(req);
    var formParams = isForm ? new URLSearchParams(body) : null;
    var jsonObj = null;
    if (!isForm && body) {
      try {
        var parsed = typeof body === 'string' ? FLAT.parseJsonLossless(body) : JSON.parse(JSON.stringify(body));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) jsonObj = parsed;
      } catch (e) {}
    }
    var apply = function (c, v) {
      if (!c || v === undefined || v === null) return;
      var str = String(v);
      if (c.where === 'query') { url.searchParams.set(c.key, str); return; }
      if (c.where === 'body' && jsonObj) {
        var orig = jsonObj[c.key];
        if (typeof orig === 'number') jsonObj[c.key] = Number(str);
        else if (typeof orig === 'boolean') jsonObj[c.key] = (str === 'true' || str === '1');
        else if (orig && typeof orig === 'object') {
          try { jsonObj[c.key] = JSON.parse(str); } catch (e) { jsonObj[c.key] = str; }
        } else jsonObj[c.key] = str;
        return;
      }
      if (c.where === 'form' && formParams) formParams.set(c.key, str);
    };
    var usedSize = false;
    (assigns || []).forEach(function (a) {
      if (!a || !a.param) return;
      if (sameParam(a.param, sizeCand)) usedSize = true;
      apply(a.param, a.val);
    });
    if (!usedSize) apply(sizeCand, sizeVal);
    if (jsonObj) body = JSON.stringify(jsonObj);
    else if (formParams) body = formParams.toString();
    if (method === 'GET' || method === 'HEAD') body = undefined;
    return { url: url.href, method: method, headers: headers, body: body };
  }

  /* 短字符串哈希（FNV-1a），用于整页签名 */
  function hashStr(s) {
    s = String(s == null ? '' : s);
    var h = 2166136261;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }

  /* 整页签名：行数 + 首行 / 中间行 / 末行 + 列名哈希，避免只看首行误判重复页 */
  function pageSignature(rows, columns) {
    var n = rows.length;
    var first = '';
    var mid = '';
    var last = '';
    try {
      first = JSON.stringify(rows[0]);
      last = JSON.stringify(rows[n - 1]);
      mid = n > 2 ? JSON.stringify(rows[Math.floor(n / 2)]) : '';
    } catch (e) {
      first = String(rows[0]);
      last = String(rows[n - 1]);
    }
    return n + ':' + hashStr(first) + ':' + hashStr(mid) + ':' + hashStr(last) + ':' + hashStr((columns || []).join('|'));
  }

  /* 可被 AbortController 打断的等待 */
  function replaySleep(ms, signal) {
    return new Promise(function (resolve) {
      var done = false;
      var timer = null;
      var finish = function () {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve();
      };
      var onAbort = function () { finish(); };
      timer = setTimeout(finish, Math.max(0, ms || 0));
      if (signal) {
        if (signal.aborted) { finish(); return; }
        signal.addEventListener('abort', onAbort, { once: true });
      }
    });
  }

  /*
   * 解析一页响应：JSON、HTML 表格、以及 HTML + 尾部 JSON 混合响应都走 analyzeText，
   * 按数据表路径（如 data.list / table[0]）取出这一页的数据行。
   * HTML 表格转成以列名为键的对象数组，便于和 JSON 页统一合并。
   */
  function extractReplayPage(text, path) {
    var analysis = null;
    try { analysis = FLAT.analyzeText(text); } catch (e) { analysis = null; }
    if (!analysis || !analysis.tables || !analysis.tables.length) return { rows: [], columns: null, kind: 'none' };
    var tables = analysis.tables;
    var wanted = null;
    var i;
    for (i = 0; i < tables.length; i++) {
      if (tables[i].path === path) { wanted = tables[i]; break; }
    }
    if (!wanted) {
      /* 路径对不上时：优先第一个 HTML 表，其次最大表（兼容合并条目与原表 path 变化） */
      for (i = 0; i < tables.length; i++) {
        if (tables[i].kind === 'html') { wanted = tables[i]; break; }
      }
      if (!wanted) wanted = tables[0];
    }
    if (!wanted) return { rows: [], columns: null, kind: 'none' };
    /* 单条记录兜底表（kind=object）：只有原表路径与它一致时才当数据；
       否则说明本次响应里没有原表（例如列表为空），返回空行而不是把整个对象当一行 */
    if (wanted.kind === 'object' && path && path !== wanted.path) {
      return { rows: [], columns: null, kind: 'none' };
    }
    if (wanted.kind === 'html') {
      var cols = (wanted.columns || []).slice();
      var objs = (wanted.data || []).map(function (line) {
        var o = {};
        for (var ci = 0; ci < cols.length; ci++) {
          o[cols[ci]] = line[ci] === undefined || line[ci] === null ? '' : line[ci];
        }
        return o;
      });
      return { rows: objs, columns: cols, kind: 'html' };
    }
    if (!analysis.json) return { rows: [], columns: null, kind: 'none' };
    var rows = [];
    try { rows = FLAT.rowsAt(analysis.json, wanted.path); } catch (e) { rows = []; }
    if ((!rows || !rows.length) && path && path !== wanted.path) {
      try { rows = FLAT.rowsAt(analysis.json, path); } catch (e) { rows = []; }
    }
    return { rows: rows || [], columns: null, kind: 'json' };
  }

  async function runReplay() {
    if (state.replayRunning || !state.current) return false;
    var req = state.current.request;
    if (!req || !req.url) {
      toast('该记录没有捕获到请求信息');
      return false;
    }
    var fv = replayFormValues();
    var param = fv.param;
    var delay = fv.delay;
    var force = fv.force;
    var sizeCand = fv.sizeCand;
    var sizeVal = fv.sizeVal;
    var cfg = currentConfig();
    /* 从「翻页合并 / 批量合并」生成的条目再次重发时，沿用合并前的数据表路径（sourcePath） */
    var path = (state.current && (state.current.sourcePath || state.current.replayPath)) || (cfg ? cfg.path : '$');
    var meta = findEntry(state.currentId);
    var table = state.replayTable;
    /* 表格模式的查询条件来自导入的表格，不覆盖手填参数的抓取方案 */
    if (!table) {
      saveReplayPlan((meta && meta.url) || req.url, param, fv.start, fv.step, fv.max, sizeVal, delay, force,
        fv.rows.filter(function (r) { return !r.primary; }));
    }

    /*
     * 生成要依次发送的请求序列，每项 { assigns: [{ param, val }], label }：
     *   表格模式：导入的每一行 = 一组参数值，逐行发送；
     *   页码模式：主参数按 起始值 + i × 步长 递增，附加参数固定为各自的单值；
     *   批量值：每行一个值，按行取值的组合依次发送（多行都批量时按笛卡尔积，上限 100）；
     *   单次：所有参数行各取单值发 1 次。
     */
    var batchMode = fv.batch || !!table;
    var batchUnit = table ? '行' : (fv.batchRows.length > 1 ? '组' : '个值');
    var seq = [];
    var seqCapped = false;
    var srcRows = [];
    if (table) {
      table.pairs.forEach(function (tp, ti) {
        var rowLabel = '第 ' + (ti + 1) + ' / ' + table.pairs.length + ' 行（' + tp.assigns.map(function (a) {
          return a.param.key + '=' + shortValue(a.val, 14);
        }).join(' · ') + '）';
        seq.push({ assigns: tp.assigns, label: rowLabel });
      });
      srcRows = table.maps.map(function (m) { return { param: m.param }; });
    } else if (fv.paging && fv.numeric && !batchMode) {
      for (var si = 0; si < fv.max; si++) {
        var pv = fv.start + si * fv.step;
        var pagingAssigns = fv.rows.map(function (r) {
          return { param: r.param, val: r.primary ? pv : r.single };
        });
        seq.push({ assigns: pagingAssigns, label: '第 ' + (si + 1) + ' / ' + fv.max + ' 页（' + param.key + '=' + pv + '）' });
      }
    } else if (batchMode) {
      var lists = fv.rows.map(function (r) { return r.batch ? r.values : [r.single]; });
      var totalAll = 1;
      for (var li = 0; li < lists.length; li++) totalAll *= lists[li].length;
      var count = Math.min(100, totalAll);
      seqCapped = totalAll > 100;
      for (var ci = 0; ci < count; ci++) {
        var rem = ci;
        var combo = [];
        for (var k = lists.length - 1; k >= 0; k--) {
          combo[k] = lists[k][rem % lists[k].length];
          rem = Math.floor(rem / lists[k].length);
        }
        var batchAssigns = fv.rows.map(function (r, ri) { return { param: r.param, val: combo[ri] }; });
        var label;
        if (fv.batchRows.length === 1) {
          var bIdx = fv.rows.indexOf(fv.batchRows[0]);
          label = '第 ' + (ci + 1) + ' / ' + count + ' 个值（' + fv.batchRows[0].param.key + '=' + shortValue(combo[bIdx], 22) + '）';
        } else {
          label = '第 ' + (ci + 1) + ' / ' + count + ' 组（' + fv.rows.map(function (r, ri) {
            return r.param.key + '=' + shortValue(combo[ri], 14);
          }).join(' · ') + '）';
        }
        seq.push({ assigns: batchAssigns, label: label });
      }
    } else {
      var singleAssigns = fv.rows.map(function (r) { return { param: r.param, val: r.single }; });
      seq.push({
        assigns: singleAssigns,
        label: fv.rows.length ? fv.rows.map(function (r) { return r.param.key + '=' + shortValue(r.single, 28); }).join(' · ') : '重放'
      });
    }
    var total = seq.length;

    /* 合并结果里要作为「来源列」的参数：表格模式用映射的参数列；批量行全部带上；单次重发只改了主参数时也带上 */
    if (!table) {
      if (batchMode) {
        srcRows = fv.rows.filter(function (r) { return r.batch; });
      } else if (!fv.paging && param) {
        srcRows = fv.rows.filter(function (r) { return r.primary && String(r.single) !== String(r.param.value); });
      }
    }

    var controller = new AbortController();
    state.replayAbort = controller;
    state.replayRunning = true;
    $('replayRunBtn').disabled = true;
    $('replayCancelBtn').disabled = false;
    $('replayPlanBtn').hidden = false;
    $('replayPlanBtn').disabled = true;
    $('replayStatus').textContent = '准备请求…';

    var rows = [];
    var pages = 0;
    var failedPages = 0;
    var failedStreak = 0;
    var emptyValues = 0;
    var firstCount = 0;
    var stopReason = '';
    var seenSig = new Set();
    var anyHtml = false;
    var MAX_RETRY = 2;
    try {
      for (var i = 0; i < total; i++) {
        if (controller.signal.aborted) { stopReason = '已取消'; break; }
        var item = seq[i];
        var built = buildReplayRequest(req, item.assigns, sizeCand, sizeVal);
        var label = item.label;
        if (i > 0 && delay > 0) {
          $('replayStatus').textContent = '等待 ' + delay + 'ms 后抓取' + label + '… 已合并 ' + rows.length + ' 行';
          await replaySleep(delay, controller.signal);
          if (controller.signal.aborted) { stopReason = '已取消'; break; }
        }
        var page = null;
        var lastErr = '';
        var attempt = 0;
        while (attempt <= MAX_RETRY) {
          $('replayStatus').textContent = '正在抓取' + label + (attempt ? ' · 第 ' + attempt + ' 次重试' : '') + '… 已合并 ' + rows.length + ' 行';
          try {
            var resp = await fetch(built.url, {
              method: built.method,
              headers: built.headers,
              body: built.body,
              credentials: 'include',
              cache: 'no-store',
              signal: controller.signal
            });
            if (!resp.ok) {
              lastErr = 'HTTP ' + resp.status;
              /* 5xx / 429 / 408 重试；4xx 直接判定失败 */
              if (!(resp.status >= 500 || resp.status === 429 || resp.status === 408)) break;
            } else {
              var text = await resp.text();
              var parsed = extractReplayPage(text, path);
              if (!parsed.rows.length) {
                page = { rows: [], columns: parsed.columns, reason: '第 ' + (i + 1) + ' 页没有数据行' };
                break;
              }
              page = parsed;
              lastErr = '';
              break;
            }
          } catch (err) {
            if (err && err.name === 'AbortError') { lastErr = '已取消'; break; }
            lastErr = '请求失败：' + (err && err.message ? err.message : err);
          }
          attempt++;
          if (attempt > MAX_RETRY) break;
          var wait = 300 * attempt + 200;
          $('replayStatus').textContent = '第 ' + (i + 1) + ' 次失败（' + lastErr + '），' + wait + 'ms 后重试（' + attempt + ' / ' + MAX_RETRY + '）…';
          await replaySleep(wait, controller.signal);
          if (controller.signal.aborted) { lastErr = '已取消'; break; }
        }
        if (controller.signal.aborted || lastErr === '已取消') { stopReason = '已取消'; break; }
        if (!page) {
          failedPages++;
          failedStreak++;
          if (failedStreak >= 3) { stopReason = '连续 ' + failedStreak + ' 次失败（' + lastErr + '），已停止'; break; }
          if (!batchMode && (!param || i + 1 >= total)) {
            stopReason = i > 0 ? '第 ' + (i + 1) + ' 页失败（' + lastErr + '）' : '请求失败：' + lastErr;
            break;
          }
          /* 失败跳过，继续下一个值 / 下一页 */
          continue;
        }
        if (!page.rows.length) {
          if (batchMode) { emptyValues++; failedStreak = 0; continue; }
          stopReason = page.reason || ('第 ' + (i + 1) + ' 页没有数据行');
          break;
        }
        var sig = pageSignature(page.rows, page.columns);
        if (!batchMode && seenSig.has(sig) && !force) {
          stopReason = '第 ' + (i + 1) + ' 页内容与前面重复（接口可能忽略分页参数；可勾选「重复页也继续」）';
          break;
        }
        seenSig.add(sig);
        failedStreak = 0;
        if (page.kind === 'html') anyHtml = true;
        if (i === 0) firstCount = page.rows.length;
        var addRows = page.rows;
        if (srcRows.length) {
          addRows = page.rows.map(function (r) {
            var o = {};
            srcRows.forEach(function (sr) {
              var sv = '';
              item.assigns.forEach(function (a) {
                if (sameParam(a.param, sr.param)) sv = a.val;
              });
              o[sr.param.key] = sv;
            });
            if (r && typeof r === 'object' && !Array.isArray(r)) {
              for (var k in r) {
                if (!Object.prototype.hasOwnProperty.call(r, k) || Object.prototype.hasOwnProperty.call(o, k)) continue;
                o[k] = r[k];
              }
            } else {
              o.value = r;
            }
            return o;
          });
        }
        rows = rows.concat(addRows);
        pages++;
        if (!batchMode) {
          if (!param) { stopReason = '已重放一次'; break; }
          if (i > 0 && page.rows.length < firstCount) { stopReason = '已到最后一页'; break; }
          if (total === 1) { stopReason = fv.paging ? '已抓取 1 页' : '已重放一次'; break; }
        }
      }
    } finally {
      state.replayRunning = false;
      state.replayAbort = null;
      $('replayRunBtn').disabled = false;
      $('replayCancelBtn').disabled = true;
      $('replayPlanBtn').disabled = false;
    }

    if (!rows.length) {
      $('replayStatus').textContent = '未抓到数据：' + (stopReason || '未知原因');
      toast('重发未获得数据：' + (stopReason || '未知原因'));
      return false;
    }
    var failNote = failedPages ? '，失败 ' + failedPages + (batchMode ? ' ' + batchUnit : ' 页') : '';
    var statusText;
    var toastText;
    if (table) {
      statusText = '完成：表格 ' + total + ' 行条件 → ' + pages + ' 行有数据，共 ' + rows.length + ' 行' +
        (emptyValues ? '（无数据 ' + emptyValues + ' 行）' : '') + failNote + (stopReason ? '（' + stopReason + '）' : '');
      toastText = '已合并表格 ' + total + ' 行条件：' + pages + ' 行有数据，共 ' + rows.length + ' 行' +
        (emptyValues ? '，无数据 ' + emptyValues + ' 行' : '') + failNote + (stopReason ? ' · ' + stopReason : '');
    } else if (batchMode) {
      statusText = '完成：' + pages + ' / ' + total + ' ' + batchUnit + '，共 ' + rows.length + ' 行' +
        (emptyValues ? '（无数据 ' + emptyValues + ' ' + batchUnit + '）' : '') +
        (seqCapped ? '（超过 100 ' + batchUnit + '，已截断）' : '') +
        failNote + (stopReason ? '（' + stopReason + '）' : '');
      toastText = '已合并 ' + pages + ' ' + batchUnit + '共 ' + rows.length + ' 行' +
        (emptyValues ? '，无数据 ' + emptyValues + ' ' + batchUnit : '') + failNote + (stopReason ? ' · ' + stopReason : '');
    } else {
      statusText = '完成：' + pages + (fv.paging || !param ? ' 页' : ' 次') + '，共 ' + rows.length + ' 行' + failNote + (stopReason ? '（' + stopReason + '）' : '');
      toastText = '已合并 ' + pages + ' 页共 ' + rows.length + ' 行' + failNote + (stopReason ? ' · ' + stopReason : '');
    }
    var entry = {
      id: 'r' + (++state.replaySeq) + '-' + Date.now().toString(36),
      url: req.url,
      method: req.method,
      status: 200,
      contentType: anyHtml ? 'text/html' : 'application/json',
      size: JSON.stringify(rows).length,
      transport: 'replay',
      time: Date.now(),
      kind: 'json',
      json: rows,
      tables: FLAT.detectTables(rows),
      request: req,
      local: true,
      replayPages: pages,
      replayFailed: failedPages,
      replayBatch: batchMode ? total : 0,
      replayTableRows: table ? total : 0,
      replayParamKey: param ? param.key : '',
      replayPath: '$',
      sourcePath: path
    };
    state.localEntries.push(entry);
    state.entries = mergeEntries(state.entries);
    $('replayStatus').textContent = statusText;
    renderAll();
    await selectEntry(entry.id);
    /* 重发完成后保持面板打开，方便看着结果继续改参数再发 */
    if (!state.replayRunning && state.current && state.current.id === entry.id) {
      $('replayPanel').hidden = false;
      autoSizeReplayValues();
      syncReplayTableUi();
      updateReplayPreview();
    }
    toast(toastText);
    return true;
  }

  /* ---------------- 悬浮提示（自定义，替代慢半拍的原生 title） ---------------- */
  function showTip(target) {
    var tip = $('tooltip');
    if (!tip || !target) return;
    var text = target.getAttribute('data-tip');
    if (!text) return;
    tip.textContent = text;
    tip.hidden = false;
    var r = target.getBoundingClientRect();
    var tw = tip.offsetWidth;
    var th = tip.offsetHeight;
    var vw = window.innerWidth || 360;
    var vh = window.innerHeight || 640;
    var left = r.left + r.width / 2 - tw / 2;
    if (left < 8) left = 8;
    if (left + tw > vw - 8) left = Math.max(8, vw - 8 - tw);
    /* 默认显示在目标下方（避免挡住正在看的这一行），下方放不下再翻到上方 */
    var below = true;
    var top = r.bottom + 8;
    if (top + th > vh - 6) {
      below = false;
      top = r.top - th - 8;
    }
    if (top < 6) top = 6;
    tip.style.left = Math.round(left) + 'px';
    tip.style.top = Math.round(top) + 'px';
    tip.classList.toggle('below', below);
  }

  function hideTip() {
    var tip = $('tooltip');
    if (tip && !tip.hidden) tip.hidden = true;
  }

  function initTooltips() {
    var current = null;
    var find = function (node) {
      return node && node.closest ? node.closest('[data-tip]') : null;
    };
    document.addEventListener('mouseover', function (ev) {
      var t = find(ev.target);
      if (!t) { current = null; hideTip(); return; }
      if (t === current) return;
      current = t;
      showTip(t);
    });
    document.addEventListener('mouseout', function (ev) {
      if (!current) return;
      var to = ev.relatedTarget;
      if (to && current.contains && current.contains(to)) return;
      current = null;
      hideTip();
    });
    document.addEventListener('focusin', function (ev) {
      var t = find(ev.target);
      if (t) { current = t; showTip(t); }
    });
    document.addEventListener('focusout', function () {
      current = null;
      hideTip();
    });
    window.addEventListener('scroll', hideTip, true);
    window.addEventListener('resize', hideTip);
    document.addEventListener('click', function () {
      current = null;
      hideTip();
    }, true);
  }

  /* ---------------- 配置导出 / 导入 ---------------- */
  var CONFIG_FORMAT = 'apisheet-config';
  var CONFIG_VERSION = 2;
  var EXPORT_SCOPES = {
    all: '全部配置',
    fav: '仅收藏与站点分类',
    memory: '仅字段记忆与抓取方案',
    rules: '仅屏蔽接口与过滤规则',
    prefs: '仅偏好开关与配色'
  };

  function countKeys(o) {
    return o && typeof o === 'object' ? Object.keys(o).length : 0;
  }

  /* 只保留普通对象的键值，挡掉 __proto__ 之类的键 */
  function cleanMap(obj) {
    var out = {};
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return out;
    Object.keys(obj).forEach(function (k) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') return;
      var v = obj[k];
      if (v === null || v === undefined) return;
      out[k] = v;
    });
    return out;
  }

  function mergeMap(dst, src) {
    var out = cleanMap(dst);
    var add = cleanMap(src);
    Object.keys(add).forEach(function (k) { out[k] = add[k]; });
    return out;
  }

  /* 配置导出（v2）：可按范围只导出其中一类；旧版 v1 文件仍可导入 */
  function buildConfigExport(scope) {
    var p = state.prefs;
    var sc = EXPORT_SCOPES[scope] ? scope : 'all';
    var all = sc === 'all';
    var out = {};
    if (all || sc === 'fav') {
      out.favorites = p.favorites || {};
      out.siteMeta = p.siteMeta || {};
      out.siteCats = (p.siteCats || []).slice();
    }
    if (all || sc === 'memory') {
      out.profiles = p.profiles || {};
      out.plans = p.plans || {};
    }
    if (all || sc === 'rules') {
      out.blocked = p.blocked || {};
      out.filterRules = p.filterRules || {};
    }
    if (all || sc === 'prefs') {
      out.dedupe = !!p.dedupe;
      out.dedupeMode = p.dedupeMode === 'path' ? 'path' : 'url';
      out.redact = p.redact !== false;
      out.cookies = p.cookies !== false;
      out.persist = !!p.persist;
      out.theme = THEMES.indexOf(p.theme) !== -1 ? p.theme : DEFAULT_THEME;
    }
    return {
      format: CONFIG_FORMAT,
      version: CONFIG_VERSION,
      scope: sc,
      app: 'ApiSheet',
      exportedAt: new Date().toISOString(),
      prefs: out
    };
  }

  /* 把 state.prefs 同步到设置面板控件（导入配置或重置后调用） */
  function syncPrefsToUi() {
    applyTheme(state.prefs.theme);
    if ($('dedupeToggle')) $('dedupeToggle').checked = !!state.prefs.dedupe;
    if ($('dedupeMode')) $('dedupeMode').value = state.prefs.dedupeMode === 'path' ? 'path' : 'url';
    if ($('redactToggle')) $('redactToggle').checked = state.prefs.redact !== false;
    if ($('cookieToggle')) $('cookieToggle').checked = state.prefs.cookies !== false;
    if ($('persistToggle')) $('persistToggle').checked = !!state.prefs.persist;
  }

  function exportConfig() {
    var sel = $('exportScope');
    var scope = sel && EXPORT_SCOPES[sel.value] ? sel.value : 'all';
    var data = buildConfigExport(scope);
    var blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
    var fname = 'apisheet-config-' + (scope !== 'all' ? scope + '-' : '') + stamp() + '.json';
    downloadBlob(blob, fname);
    var p = data.prefs;
    if (scope === 'all') {
      toast('已导出配置：字段记忆 ' + countKeys(p.profiles) + ' · 抓取方案 ' + countKeys(p.plans) + ' · 收藏 ' + countKeys(p.favorites) + ' · 站点分类 ' + countKeys(p.siteMeta) + ' · 屏蔽 ' + countKeys(p.blocked));
    } else if (scope === 'fav') {
      toast('已导出' + EXPORT_SCOPES.fav + '：收藏 ' + countKeys(p.favorites) + ' · 站点分类 ' + countKeys(p.siteMeta) + ' · 分类标签 ' + (p.siteCats || []).length);
    } else if (scope === 'memory') {
      toast('已导出' + EXPORT_SCOPES.memory + '：字段记忆 ' + countKeys(p.profiles) + ' · 抓取方案 ' + countKeys(p.plans));
    } else if (scope === 'rules') {
      toast('已导出' + EXPORT_SCOPES.rules + '：屏蔽 ' + countKeys(p.blocked) + ' · 站点规则 ' + countKeys(p.filterRules));
    } else {
      toast('已导出' + EXPORT_SCOPES.prefs);
    }
  }

  async function importConfigFile(file) {
    var text;
    try {
      text = await file.text();
    } catch (e) {
      toast('读取配置文件失败');
      return;
    }
    var data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      toast('配置文件不是合法的 JSON');
      return;
    }
    var src = data && typeof data === 'object' && data.prefs && typeof data.prefs === 'object' && !Array.isArray(data.prefs) ? data.prefs : null;
    if (!src) {
      toast('配置文件格式不对：缺少 prefs 字段（请用「导出配置」生成的文件）');
      return;
    }
    var incProfiles = cleanMap(src.profiles);
    var incPlans = cleanMap(src.plans);
    var incFavs = cleanMap(src.favorites);
    var incBlocked = cleanMap(src.blocked);
    var incRules = cleanMap(src.filterRules);
    var incSiteMeta = cleanMap(src.siteMeta);
    var incSiteCats = Array.isArray(src.siteCats)
      ? src.siteCats.filter(function (s) { return typeof s === 'string' && s.trim(); }).map(function (s) { return s.trim().slice(0, 12); })
      : null;
    if (incSiteCats && !incSiteCats.length) incSiteCats = null;
    var hasSwitch = typeof src.dedupe === 'boolean' || typeof src.redact === 'boolean' || typeof src.cookies === 'boolean' ||
      typeof src.persist === 'boolean' || src.dedupeMode === 'path' || src.dedupeMode === 'url' || THEMES.indexOf(src.theme) !== -1;
    if (!countKeys(incProfiles) && !countKeys(incPlans) && !countKeys(incFavs) && !countKeys(incBlocked) && !countKeys(incRules) &&
      !countKeys(incSiteMeta) && !incSiteCats && !hasSwitch) {
      toast('配置文件里没有可导入的内容');
      return;
    }
    var when = data.exportedAt ? String(data.exportedAt).replace('T', ' ').slice(0, 16) : '';
    var msg = '导入配置' + (when ? '（导出于 ' + when + '）' : '') + '？\n\n' +
      '会合并：字段 / 选表记忆 ' + countKeys(incProfiles) + ' 个、抓取方案 ' + countKeys(incPlans) + ' 个、收藏 ' + countKeys(incFavs) +
      ' 个、站点分类 ' + (countKeys(incSiteMeta) + (incSiteCats ? incSiteCats.length : 0)) +
      ' 项、屏蔽接口 ' + countKeys(incBlocked) + ' 个、站点过滤规则 ' + countKeys(incRules) + ' 条' +
      (hasSwitch ? '，并应用文件里的开关与配色' : '') + '。\n' +
      '同名接口以导入文件为准；当前已捕获的数据不受影响。';
    if (!window.confirm(msg)) return;

    var p = state.prefs;
    p.profiles = mergeMap(p.profiles, incProfiles);
    p.plans = mergeMap(p.plans, incPlans);
    p.favorites = mergeMap(p.favorites, incFavs);
    p.blocked = mergeMap(p.blocked, incBlocked);
    p.filterRules = mergeMap(p.filterRules, incRules);
    if (countKeys(incSiteMeta)) p.siteMeta = mergeMap(p.siteMeta, incSiteMeta);
    if (incSiteCats) {
      if (!Array.isArray(p.siteCats)) p.siteCats = DEFAULT_SITE_CATS.slice();
      incSiteCats.forEach(function (c) {
        if (p.siteCats.indexOf(c) === -1) p.siteCats.push(c);
      });
    }
    if (typeof src.dedupe === 'boolean') p.dedupe = src.dedupe;
    if (src.dedupeMode === 'path' || src.dedupeMode === 'url') p.dedupeMode = src.dedupeMode;
    if (typeof src.redact === 'boolean') p.redact = src.redact;
    if (typeof src.cookies === 'boolean') p.cookies = src.cookies;
    if (typeof src.persist === 'boolean') p.persist = src.persist;
    if (THEMES.indexOf(src.theme) !== -1) p.theme = src.theme;
    state.dedupe = !!p.dedupe;
    state.dedupeMode = p.dedupeMode === 'path' ? 'path' : 'url';
    savePrefs(true);
    syncPrefsToUi();
    try { await sendToTab({ type: 'JC_SET_BLOCKED', blocked: p.blocked }); } catch (e) {}
    try { await sendToTab({ type: 'JC_SET_DEDUPE', dedupe: !!p.dedupe }); } catch (e) {}
    try { await sendToTab({ type: 'JC_SET_DEDUPE_MODE', mode: state.dedupeMode }); } catch (e) {}
    try { await sendToTab({ type: 'JC_SET_PERSIST', persist: !!p.persist }); } catch (e) {}
    state.configs.clear();
    renderBlockedList();
    renderSiteCats();
    renderSiteFilters();
    renderSiteMgr();
    loadSiteRules();
    if (state.current) {
      ensureConfig();
      computeView();
      renderDetail();
    }
    renderList(true);
    if (!$('replayPanel').hidden && !state.replayRunning) openReplayPanel();
    closeSettingsMenu();
    toast('配置已导入：字段记忆 ' + countKeys(incProfiles) + ' · 抓取方案 ' + countKeys(incPlans) + ' · 收藏 ' + countKeys(incFavs) + ' · 站点分类 ' + countKeys(incSiteMeta) + ' · 屏蔽 ' + countKeys(incBlocked));
  }

  /* ---------------- 列表 / 详情分隔条：上下、左右自由调整大小 ---------------- */
  function isColumnLayout() {
    var layout = document.querySelector('.layout');
    if (!layout) return false;
    try { return getComputedStyle(layout).flexDirection === 'column'; } catch (e) { return false; }
  }

  function clampNum(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function applyListSize() {
    var layout = document.querySelector('.layout');
    var pane = document.querySelector('.list-pane');
    var sp = $('paneSplitter');
    if (!layout || !pane) return;
    var lay = state.prefs.layout || {};
    var col = isColumnLayout();
    if (col) {
      pane.style.width = '';
      if (lay.listH > 0) {
        var maxH = Math.max(120, layout.clientHeight - 150);
        var h = clampNum(lay.listH, 90, maxH);
        pane.style.flex = '0 0 ' + Math.round(h) + 'px';
        pane.style.height = Math.round(h) + 'px';
      } else {
        pane.style.flex = '';
        pane.style.height = '';
      }
    } else {
      pane.style.height = '';
      if (lay.listW > 0) {
        var maxW = Math.max(200, layout.clientWidth - 250);
        var w = clampNum(lay.listW, 180, maxW);
        pane.style.flex = '0 0 ' + Math.round(w) + 'px';
        pane.style.width = Math.round(w) + 'px';
      } else {
        pane.style.flex = '';
        pane.style.width = '';
      }
    }
    if (sp) sp.setAttribute('aria-orientation', col ? 'horizontal' : 'vertical');
  }

  function initSplitter() {
    var sp = $('paneSplitter');
    var layout = document.querySelector('.layout');
    if (!sp || !layout) return;
    var drag = null;
    sp.addEventListener('pointerdown', function (ev) {
      if (ev.button !== undefined && ev.button !== 0) return;
      ev.preventDefault();
      var col = isColumnLayout();
      var rect = layout.getBoundingClientRect();
      drag = { col: col, left: rect.left, top: rect.top, w: rect.width, h: rect.height };
      try { sp.setPointerCapture(ev.pointerId); } catch (e) {}
      document.body.classList.add(col ? 'pane-resizing-col' : 'pane-resizing');
      hideTip();
    });
    sp.addEventListener('pointermove', function (ev) {
      if (!drag) return;
      if (!state.prefs.layout) state.prefs.layout = {};
      if (drag.col) {
        state.prefs.layout.listH = Math.round(clampNum(ev.clientY - drag.top, 90, Math.max(120, drag.h - 150)));
      } else {
        state.prefs.layout.listW = Math.round(clampNum(ev.clientX - drag.left, 180, Math.max(200, drag.w - 250)));
      }
      applyListSize();
    });
    var endDrag = function (ev) {
      if (!drag) return;
      drag = null;
      document.body.classList.remove('pane-resizing', 'pane-resizing-col');
      try { if (ev && ev.pointerId != null) sp.releasePointerCapture(ev.pointerId); } catch (e) {}
      savePrefs(true);
    };
    sp.addEventListener('pointerup', endDrag);
    sp.addEventListener('pointercancel', endDrag);
    sp.addEventListener('dblclick', function () {
      state.prefs.layout = {};
      savePrefs(true);
      applyListSize();
      toast('已恢复默认大小');
    });
    window.addEventListener('resize', function () { applyListSize(); });
    applyListSize();
  }

  /* ---------------- 事件 ---------------- */
  function bindEvents() {
    /* 下拉菜单（复制代码 / 更多） */
    document.querySelectorAll('.menu-trigger').forEach(function (btn) {
      btn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        var menu = document.getElementById(btn.getAttribute('data-menu'));
        var pop = menu && menu.querySelector('.menu-pop');
        if (!pop) return;
        var opening = pop.hidden;
        closeMenus();
        pop.hidden = !opening;
        btn.setAttribute('aria-expanded', opening ? 'true' : 'false');
      });
    });
    document.querySelectorAll('.menu-pop').forEach(function (pop) {
      pop.addEventListener('click', function (ev) {
        if (ev.target.closest && ev.target.closest('.menu-item')) closeMenus();
      });
    });
    document.addEventListener('click', function (ev) {
      if (ev.target.closest && ev.target.closest('.menu')) return;
      closeMenus();
    });

    /* 主题配色 */
    document.querySelectorAll('#themePicker .theme-swatch').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var t = btn.getAttribute('data-theme-value');
        setTheme(t);
        var names = { green: '森林绿', blue: '移动蓝', violet: '极光紫', amber: '琥珀橙' };
        toast('已切换配色：' + (names[t] || t));
      });
    });

    /* 收藏当前接口（更多菜单，与列表里的 ☆ 等价） */
    $('favBtn').addEventListener('click', function () {
      if (!state.currentId) return;
      var meta = findEntry(state.currentId);
      if (!meta) {
        toast('该记录已不存在');
        return;
      }
      toggleFavorite(groupKey(meta));
      $('favBtn').textContent = isFavorite(groupKey(meta)) ? '取消收藏此接口' : '收藏此接口';
    });

    /* 站点分类与标签弹窗（从「更多」菜单或分组上的分类/标签角标进入；设置里站点管理也可编辑） */
    $('siteMetaBtn').addEventListener('click', function () {
      var meta = state.currentId ? findEntry(state.currentId) : null;
      if (!meta) {
        toast('该记录已不存在');
        return;
      }
      openSiteMeta(hostOf(meta.url));
    });
    $('smCloseBtn').addEventListener('click', closeSiteMeta);
    $('smCancelBtn').addEventListener('click', closeSiteMeta);
    $('smSaveBtn').addEventListener('click', saveSiteMeta);
    $('smClearBtn').addEventListener('click', clearSiteMeta);
    $('siteMetaOverlay').addEventListener('click', function (ev) {
      if (ev.target === $('siteMetaOverlay')) closeSiteMeta();
    });
    /* 弹窗内点击不冒泡到 document，避免把「设置」菜单一起关掉 */
    $('siteMetaModal').addEventListener('click', function (ev) {
      ev.stopPropagation();
    });
    $('smTags').addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        saveSiteMeta();
      }
    });

    /* 左侧按站点分类 / 标签筛选 */
    $('siteCatFilter').addEventListener('change', function (ev) {
      state.catFilter = ev.target.value || '';
      renderSiteFilters();
      renderList(false);
    });
    $('siteTagFilter').addEventListener('change', function (ev) {
      state.tagFilter = ev.target.value || '';
      renderSiteFilters();
      renderList(false);
    });

    /* 设置 → 站点分类与标签：增删分类 */
    $('siteCatAddBtn').addEventListener('click', addSiteCat);
    $('siteCatAddInput').addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        addSiteCat();
      }
    });

    /* 屏蔽当前接口（更多菜单） */
    $('blockBtn').addEventListener('click', function () {
      if (!state.currentId) return;
      var meta = findEntry(state.currentId);
      if (!meta) {
        toast('该记录已不存在');
        return;
      }
      blockInterface(groupKey(meta), { method: meta.method, host: hostOf(meta.url), path: groupPath(meta) });
    });

    /* 键盘快捷键：/ 聚焦搜索，Esc 关闭菜单 */
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') {
        if (!$('siteMetaOverlay').hidden) { closeSiteMeta(); return; }
        if (!$('importOverlay').hidden) { closeImportModal(); return; }
        if (state.drill) { closeDrill(); return; }
        closeMenus();
        return;
      }
      if (ev.key !== '/' || ev.metaKey || ev.ctrlKey || ev.altKey) return;
      var t = ev.target;
      var tag = t && t.tagName ? String(t.tagName).toUpperCase() : '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (t && t.isContentEditable)) return;
      ev.preventDefault();
      $('searchInput').focus();
      $('searchInput').select();
    });

    $('searchInput').addEventListener('input', function (ev) {
      state.filter = ev.target.value || '';
      var q = state.filter.trim();
      state.searchSeq++;
      if (q.length < 2) {
        clearTimeout(state.searchTimer);
        state.contentSearching = false;
        if (state.contentHits.size) state.contentHits = new Map();
        resetSearchTerms();
        renderList(false);
        return;
      }
      state.contentHits = new Map();
      state.contentSearching = true;
      renderList(false);
      scheduleContentSearch(220);
    });

    $('pauseBtn').addEventListener('click', async function () {
      try {
        var res = await sendToTab({ type: 'JC_SET_PAUSED', paused: !state.paused });
        state.paused = !!(res && res.paused);
        updatePauseBtn();
        toast(state.paused ? '已暂停捕获，已捕获的数据保留' : '已继续捕获');
      } catch (e) {
        toast('操作失败：' + (e && e.message ? e.message : '页面未响应'));
      }
    });

    $('clearBtn').addEventListener('click', async function () {
      if (!state.entries.length) {
        toast('当前没有可清空的数据');
        return;
      }
      var localCount = (state.localEntries || []).length;
      var msg = '清空当前页面已捕获的 ' + state.entries.length + ' 条数据？已导出的文件不受影响。';
      if (localCount) msg = '清空当前页面已捕获的 ' + state.entries.length + ' 条数据（含重发合并 / HAR 导入的 ' + localCount + ' 条本地条目）？已导出的文件不受影响。';
      if (!window.confirm(msg)) return;
      try {
        await sendToTab({ type: 'JC_CLEAR' });
      } catch (e) {
        /* 页面可能已刷新，直接清本地状态 */
      }
      state.entries = [];
      state.localEntries = [];
      state.selectedIds.clear();
      state.currentId = null;
      state.current = null;
      state.view = null;
      state.currentMetaTime = 0;
      state.dropped = 0;
      state.entriesSignature = '';
      state.contentHits = new Map();
      state.contentSearching = false;
      state.searchIndex = null;
      state.searchSeq++;
      renderAll();
      toast('已清空');
    });

    $('batchAll').addEventListener('change', function (ev) {
      if (ev.target.checked) {
        state.entries.forEach(function (e) {
          state.selectedIds.add(e.id);
        });
      } else {
        state.selectedIds.clear();
      }
      syncPickBoxes();
      renderBatch();
    });

    $('batchExportBtn').addEventListener('click', exportBatch);
    $('exportXlsxBtn').addEventListener('click', exportXlsx);
    $('exportCsvBtn').addEventListener('click', exportCsv);
    $('copyTsvBtn').addEventListener('click', copyTableTsv);
    $('copyJsonBtn').addEventListener('click', copyTableJson);
    $('copyRawBtn').addEventListener('click', copyRawJson);
    $('pythonBtn').addEventListener('click', copyPython);
    $('curlBtn').addEventListener('click', copyCurl);
    $('fetchBtn').addEventListener('click', copyFetch);

    /* 翻页抓取面板 */
    $('replayBtn').addEventListener('click', function () {
      if ($('replayPanel').hidden) openReplayPanel();
      else $('replayPanel').hidden = true;
    });
    $('flattenBtn').addEventListener('click', toggleFlattenAll);
    $('replayCloseBtn').addEventListener('click', function () {
      if (!state.replayRunning) $('replayPanel').hidden = true;
    });
    $('replayCancelBtn').addEventListener('click', function () {
      if (state.replayAbort) state.replayAbort.abort();
    });
    $('replayRunBtn').addEventListener('click', runReplay);
    $('replayPlanBtn').addEventListener('click', async function () {
      if (state.replayRunning) return;
      var ok = await runReplay();
      if (ok) await exportXlsx();
    });
    /* 使用说明 / 新手指引 */
    $('guideBtn').addEventListener('click', function () {
      openGuide();
      closeSettingsMenu();
    });
    $('onboardGuideBtn').addEventListener('click', openGuide);
    $('onboardCloseBtn').addEventListener('click', function () {
      state.prefs.onboarded = true;
      savePrefs(true);
      updateOnboardBar();
      toast('已关闭新手指引，可随时在 设置 → 使用说明 里查看');
    });
    $('onboardBtn').addEventListener('click', function () {
      state.prefs.onboarded = false;
      savePrefs(true);
      updateOnboardBar();
      closeSettingsMenu();
      toast('已重新显示新手指引');
    });

    /* 改参数重发：再添加一行要修改的参数 */
    $('replayAddParamBtn').addEventListener('click', addExtraParamRow);

    /* 从表格批量导入（粘贴 / xlsx / csv） */
    $('replayImportBtn').addEventListener('click', openImportModal);
    $('replayTableClearBtn').addEventListener('click', clearReplayTable);
    $('replayTableReimportBtn').addEventListener('click', openImportModal);
    $('importCloseBtn').addEventListener('click', closeImportModal);
    $('importCancelBtn').addEventListener('click', closeImportModal);
    $('importApplyBtn').addEventListener('click', applyImportTable);
    $('importFileBtn').addEventListener('click', function () {
      $('importFileInput').click();
    });
    $('importOverlay').addEventListener('click', function (ev) {
      if (ev.target === $('importOverlay')) closeImportModal();
    });
    $('importHeader').addEventListener('change', function () {
      var st = state.importState;
      if (!st) return;
      st.hasHeader = !!$('importHeader').checked;
      st.mapping = {};
      refreshImportTable(true);
    });
    $('importSheet').addEventListener('change', function () {
      var st = state.importState;
      if (!st) return;
      st.sheetIdx = Number($('importSheet').value) || 0;
      st.mapping = {};
      st.hasHeader = guessImportHeader((importSheet() || {}).rows);
      $('importHeader').checked = !!st.hasHeader;
      refreshImportTable(true);
    });
    $('importPaste').addEventListener('input', function () {
      var st = state.importState;
      if (!st) return;
      var text = $('importPaste').value;
      if (!text.trim()) {
        st.sheets = [];
        st.sheetIdx = 0;
        st.fileName = '';
        st.fromPaste = false;
        st.mapping = {};
        refreshImportTable(true);
        return;
      }
      var parsed = { rows: [] };
      try { parsed = IMP.parseDelimited(text); } catch (e) { parsed = { rows: [] }; }
      st.sheets = [{ name: '粘贴的表格', rows: parsed.rows }];
      st.sheetIdx = 0;
      st.fileName = '';
      st.fromPaste = true;
      st.mapping = {};
      st.hasHeader = guessImportHeader(parsed.rows);
      $('importHeader').checked = !!st.hasHeader;
      refreshImportTable(true);
    });
    $('importFileInput').addEventListener('change', async function () {
      var file = $('importFileInput').files && $('importFileInput').files[0];
      $('importFileInput').value = '';
      if (!file || !state.importState) return;
      try {
        var buf = await file.arrayBuffer();
        var sheets = [];
        if (/\.xlsx$/i.test(file.name || '')) {
          var parsed = await IMP.parseXlsx(buf);
          sheets = parsed.sheets || [];
        } else if (/\.xls$/i.test(file.name || '')) {
          toast('不支持旧版 .xls 格式：请在 Excel / WPS 中另存为 .xlsx 或 .csv 后再导入');
          return;
        } else {
          var text = IMP.decodeText(buf);
          var pd = IMP.parseDelimited(text);
          sheets = [{ name: file.name || '表格', rows: pd.rows }];
        }
        if (!sheets.length || !sheets.some(function (s) { return s.rows && s.rows.length; })) {
          toast('文件里没有读到数据：' + (file.name || ''));
          return;
        }
        if ($('importPaste')) $('importPaste').value = '';
        beginImportSheets(sheets, file.name || '表格');
        toast('已读取 ' + (file.name || '表格') + '：' + (importSheet().rows.length) + ' 行');
      } catch (err) {
        toast('读取表格失败：' + (err && err.message ? err.message : err));
      }
    });

    /* 收起 / 展开「翻页与每页数量」 */
    $('replayRangeToggle').addEventListener('click', function () {
      var body = $('replayRangeBody');
      var next = body.hidden;
      body.hidden = !next;
      $('replayRangeSec').classList.toggle('collapsed', !next);
      $('replayRangeToggle').setAttribute('aria-expanded', next ? 'true' : 'false');
    });

    /* 改哪个参数：切换参数时回填原值 / 新值 / 起始值 / 步长，并刷新预览 */
    $('replayParam').addEventListener('change', function () {
      fillReplayParamUi(true);
      updateReplayPreview();
    });

    /* 新值输入：单行数字且选中的是页码参数时，同步「起始值」；若是每页数量参数，同步「每页数量」 */
    $('replayValues').addEventListener('input', function () {
      var ta = $('replayValues');
      var lines = parseReplayValues(ta.value);
      if (lines.length <= 1) {
        var single = lines.length ? lines[0] : '';
        var p = selectedReplayParam();
        if (isPagingParam(p) && /^-?\d+$/.test(single)) $('replayStart').value = single;
        if (sameParam(p, state.replaySize) && /^\d+$/.test(single) && $('replaySize')) $('replaySize').value = single;
      }
      autoSizeReplayValues();
      updateReplayValuesInfo();
    });

    /* 起始值：与「新值」保持一致（单行时） */
    $('replayStart').addEventListener('input', function () {
      var v = $('replayStart').value;
      var ta = $('replayValues');
      if (ta && v !== '' && ta.value.indexOf('\n') === -1) ta.value = v;
      autoSizeReplayValues();
      updateReplayValuesInfo();
    });

    /* 每页数量：若当前选中的就是该参数，同步回「新值」 */
    $('replaySize').addEventListener('input', function () {
      var p = selectedReplayParam();
      if (!sameParam(p, state.replaySize)) return;
      var v = $('replaySize').value;
      var ta = $('replayValues');
      if (ta && v !== '' && ta.value.indexOf('\n') === -1) ta.value = v;
      autoSizeReplayValues();
      updateReplayValuesInfo();
    });

    /* 点击「原值」恢复原值 */
    $('replayOrigValue').addEventListener('click', function () {
      var p = selectedReplayParam();
      if (!p) return;
      $('replayValues').value = p.value;
      if (isPagingParam(p) && /^-?\d+$/.test(p.value)) $('replayStart').value = p.value;
      if (sameParam(p, state.replaySize)) $('replaySize').value = p.value;
      autoSizeReplayValues();
      updateReplayValuesInfo();
      updateReplayPreview();
    });

    /* 新值框里 Ctrl / ⌘ + Enter 直接发送 */
    $('replayValues').addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' && (ev.metaKey || ev.ctrlKey)) {
        ev.preventDefault();
        runReplay();
      }
    });

    /* 改参数重发：任一输入变化都实时刷新「原请求 → 改后请求」预览与按钮文案 */
    ['input', 'change'].forEach(function (evt) {
      $('replayPanel').addEventListener(evt, function (ev) {
        var id = ev.target && ev.target.id ? ev.target.id : '';
        if (id.indexOf('replay') !== 0) return;
        if (id === 'replayParam' || id === 'replayOrigValue' || id === 'replayValuesInfo') return;
        if (id === 'replayCloseBtn' || id === 'replayCancelBtn' || id === 'replayRunBtn' || id === 'replayPlanBtn' || id === 'replaySizeRow') return;
        updateReplayPreview();
      });
    });

    /* 设置：脱敏 / Cookie / 持久化 / 过滤规则 / HAR */
    $('redactToggle').addEventListener('change', function (ev) {
      state.prefs.redact = !!ev.target.checked;
      savePrefs(true);
      toast(state.prefs.redact ? '已开启：复制代码 / JSON 与导出 HAR 时脱敏凭据' : '已关闭脱敏，复制的代码与 JSON 将包含原始凭据');
    });
    $('cookieToggle').addEventListener('change', function (ev) {
      state.prefs.cookies = !!ev.target.checked;
      savePrefs(true);
      toast(state.prefs.cookies ? '生成代码时会附带浏览器 Cookie（含 HttpOnly）' : '生成代码时不再附带浏览器 Cookie');
    });
    $('persistToggle').addEventListener('change', async function (ev) {
      var on = !!ev.target.checked;
      state.prefs.persist = on;
      savePrefs(true);
      try {
        await sendToTab({ type: 'JC_SET_PERSIST', persist: on });
        toast(on ? '已开启：刷新页面后自动恢复当前标签页的捕获' : '已关闭刷新不丢，并清除已保存的捕获');
      } catch (e) {
        toast('当前页面未响应，设置已保存，刷新页面后生效');
      }
    });

    var ruleTimer = null;
    var onRuleInput = function () {
      state.filterRules.include = $('ruleInclude').value || '';
      state.filterRules.exclude = $('ruleExclude').value || '';
      state.filterRules.sameHost = !!$('ruleSameHost').checked;
      clearTimeout(ruleTimer);
      ruleTimer = setTimeout(saveSiteRules, 200);
    };
    $('ruleInclude').addEventListener('input', onRuleInput);
    $('ruleExclude').addEventListener('input', onRuleInput);
    $('ruleSameHost').addEventListener('change', onRuleInput);
    $('ruleClearBtn').addEventListener('click', function () {
      state.filterRules = { include: '', exclude: '', sameHost: false };
      $('ruleInclude').value = '';
      $('ruleExclude').value = '';
      $('ruleSameHost').checked = false;
      saveSiteRules();
      toast('已清除当前站点的过滤规则');
    });

    $('exportHarBtn').addEventListener('click', exportHar);
    $('exportConfigBtn').addEventListener('click', exportConfig);
    $('importConfigBtn').addEventListener('click', function () {
      $('configFileInput').click();
    });
    $('configFileInput').addEventListener('change', function (ev) {
      var file = ev.target.files && ev.target.files[0];
      ev.target.value = '';
      if (file) importConfigFile(file);
    });
    $('drillCloseBtn').addEventListener('click', closeDrill);
    $('drillBackBtn').addEventListener('click', function () {
      if (state.drill && state.drill.stack.length > 1) {
        state.drill.stack.pop();
        renderDrill();
      }
    });
    $('drillCopyTableBtn').addEventListener('click', drillCopyTable);
    $('drillCopyBtn').addEventListener('click', function () {
      if (!state.drill) return;
      var top = state.drill.stack[state.drill.stack.length - 1];
      copyText(JSON.stringify(top.value, null, 2), '已复制当前层 JSON');
    });
    $('drillOverlay').addEventListener('click', function (ev) {
      if (ev.target === $('drillOverlay')) closeDrill();
    });
    $('importHarBtn').addEventListener('click', function () {
      $('harFileInput').click();
    });
    $('harFileInput').addEventListener('change', function (ev) {
      var file = ev.target.files && ev.target.files[0];
      ev.target.value = '';
      if (file) importHarFile(file);
    });

    /* 表头：点击排序 / 双击重命名 / 拖动调序 / 右边缘拖动调列宽
       单击延迟执行，避免双击重命名时先触发两次排序重绘 */
    var thClickTimer = null;
    $('previewTable').addEventListener('click', function (ev) {
      var cell = ev.target.closest('td.json-cell');
      if (cell) {
        var pv = state.preview;
        if (!pv) return;
        var rIdx = Number(cell.dataset.r);
        var cIdx = Number(cell.dataset.c);
        var rawVal = pv.rows[rIdx] ? pv.rows[rIdx][cIdx] : undefined;
        var parsed = FLAT.parseNestedJson(rawVal);
        if (!parsed) {
          toast('该单元格不是合法 JSON，无法下钻');
          return;
        }
        var key = pv.keys[cIdx] || '';
        var colName = pv.columns[cIdx] || key;
        var label = (key && colName !== key ? colName + '（' + key + '）' : (key || colName)) + ' · 第 ' + (rIdx + 1) + ' 行';
        openDrill(parsed, { label: label });
        return;
      }
      var th = ev.target.closest('th');
      if (!th || !th.dataset.key) return;
      if (state.suppressThClick) return;
      var key = th.dataset.key;
      clearTimeout(thClickTimer);
      thClickTimer = setTimeout(function () {
        thClickTimer = null;
        setSort(key);
      }, 200);
    });
    $('previewTable').addEventListener('dblclick', function (ev) {
      var th = ev.target.closest('th');
      if (!th || !th.dataset.key) return;
      clearTimeout(thClickTimer);
      thClickTimer = null;
      renameColumn(th.dataset.key);
    });
    $('previewTable').addEventListener('mousedown', function (ev) {
      var th = ev.target.closest('th');
      if (!th || !th.dataset.key) return;
      var rect = th.getBoundingClientRect();
      if (rect.right - ev.clientX <= 7) {
        ev.preventDefault();
        ev.stopPropagation();
        state.suppressThClick = true;
        startColumnResize(th, ev.clientX);
      }
    });
    $('previewTable').addEventListener('dragstart', function (ev) {
      var th = ev.target.closest('th');
      if (!th || !th.dataset.key) return;
      state.chipDragKey = th.dataset.key;
      state.suppressThClick = true;
      try { ev.dataTransfer.setData('text/plain', th.dataset.key); } catch (e) {}
      try { ev.dataTransfer.effectAllowed = 'move'; } catch (e) {}
      th.classList.add('dragging');
    });
    $('previewTable').addEventListener('dragend', function (ev) {
      var th = ev.target.closest('th');
      if (th) th.classList.remove('dragging');
      state.chipDragKey = null;
      setTimeout(function () { state.suppressThClick = false; }, 60);
    });
    $('previewTable').addEventListener('dragover', function (ev) {
      if (state.chipDragKey && ev.target.closest('th')) ev.preventDefault();
    });
    $('previewTable').addEventListener('drop', function (ev) {
      var th = ev.target.closest('th');
      if (!th || !th.dataset.key || !state.chipDragKey) return;
      ev.preventDefault();
      var dragKey = state.chipDragKey;
      state.chipDragKey = null;
      moveColumn(dragKey, th.dataset.key);
    });

    /* 列标签：拖动调整列顺序 */
    $('colChips').addEventListener('dragstart', function (ev) {
      var chip = ev.target.closest('.chip');
      if (!chip) return;
      state.chipDragKey = chip.dataset.key;
      state.suppressChipClick = true;
      try { ev.dataTransfer.setData('text/plain', chip.dataset.key); } catch (e) {}
      try { ev.dataTransfer.effectAllowed = 'move'; } catch (e) {}
      chip.classList.add('dragging');
    });
    $('colChips').addEventListener('dragend', function (ev) {
      var chip = ev.target.closest('.chip');
      if (chip) chip.classList.remove('dragging');
      state.chipDragKey = null;
      setTimeout(function () { state.suppressChipClick = false; }, 60);
    });
    $('colChips').addEventListener('dragover', function (ev) {
      if (state.chipDragKey && ev.target.closest('.chip')) ev.preventDefault();
    });
    $('colChips').addEventListener('drop', function (ev) {
      var chip = ev.target.closest('.chip');
      if (!chip || !chip.dataset.key || !state.chipDragKey) return;
      ev.preventDefault();
      var dragKey = state.chipDragKey;
      state.chipDragKey = null;
      moveColumn(dragKey, chip.dataset.key);
    });

    $('expandAllBtn').addEventListener('click', function () {
      var f = state.filter.trim();
      var groups = buildGroups(collectVisibleEntries());
      var allExpanded = groups.length > 0 && groups.every(function (g) { return !!f || state.expandedGroups.has(g.key); });
      if (allExpanded) state.expandedGroups.clear();
      else groups.forEach(function (g) { state.expandedGroups.add(g.key); });
      renderList(true);
    });

    $('dedupeMode').addEventListener('change', async function (ev) {
      state.dedupeMode = ev.target.value === 'path' ? 'path' : 'url';
      state.prefs.dedupeMode = state.dedupeMode;
      savePrefs(true);
      try { await sendToTab({ type: 'JC_SET_DEDUPE_MODE', mode: state.dedupeMode }); } catch (e) {}
      toast(state.dedupeMode === 'path' ? '已切换为同接口路径去重' : '已切换为同完整 URL 去重');
    });

    $('favFilterBtn').addEventListener('click', function () {
      state.favoritesOnly = !state.favoritesOnly;
      $('favFilterBtn').classList.toggle('active', state.favoritesOnly);
      $('favFilterBtn').setAttribute('aria-pressed', state.favoritesOnly ? 'true' : 'false');
      $('favFilterBtn').title = state.favoritesOnly ? '正在只看收藏，点击显示全部接口' : '只看已收藏的接口，再次点击显示全部';
      renderList(false);
    });

    $('groupToggleBtn').addEventListener('click', function () {
      state.grouped = !state.grouped;
      $('groupToggleBtn').textContent = state.grouped ? '按接口' : '按时间';
      $('groupToggleBtn').classList.toggle('active', !state.grouped);
      $('groupToggleBtn').title = state.grouped ? '当前按接口分组显示，点击切换为按时间排列' : '当前按捕获时间排列，点击切换为按接口分组';
      renderList(false);
    });

    $('locateBtn').addEventListener('click', async function () {
      try {
        var res = await sendToTab({ type: 'JC_SET_LOCATE', locate: !state.locate });
        state.locate = !!(res && res.locate);
        updateLocateBtn();
        toast(state.locate ? '定位模式已开启：点击页面元素即可匹配接口数据' : '已关闭定位模式');
      } catch (e) {
        toast('操作失败：' + (e && e.message ? e.message : '页面未响应'));
      }
    });

    $('floatBtn').addEventListener('click', async function () {
      try {
        var res = await sendToTab({ type: 'JC_TOGGLE_FLOAT', mode: state.floatOpen ? null : 'float' });
        state.floatOpen = !!(res && res.open);
        updateFloatBtn();
        toast(state.floatOpen ? '已在页面打开浮窗，可拖动或切换靠右' : '已关闭页面浮窗');
      } catch (e) {
        toast('操作失败：' + (e && e.message ? e.message : '页面未响应'));
      }
    });

    chrome.runtime.onMessage.addListener(function (msg) {
      if (msg && msg.type === 'JC_LOCATE') applyLocate(msg);
    });

    /* 列条件筛选 / 主键去重（1.18） */
    $('advFilterBtn').addEventListener('click', function () {
      state.advOpen = !state.advOpen;
      renderAdvPanel();
    });
    $('condAddBtn').addEventListener('click', function () {
      var cfg = currentConfig();
      if (!cfg || !state.view || !state.view.columns.length) {
        toast('当前没有可筛选的列');
        return;
      }
      if (!Array.isArray(cfg.conds)) cfg.conds = [];
      if (cfg.conds.length >= 12) {
        toast('条件最多 12 条');
        return;
      }
      var keys = state.view.columns;
      var unused = keys.filter(function (k) {
        return !cfg.conds.some(function (c) { return c.col === k; });
      });
      cfg.conds.push({ col: unused[0] || keys[0], op: 'contains', val: '' });
      renderAdvPanel();
      renderPreview();
      persistConfig();
      var inputs = document.querySelectorAll('#condList .cond-val');
      var last = inputs[inputs.length - 1];
      if (last && !last.disabled) { try { last.focus(); } catch (e) {} }
    });
    $('condClearBtn').addEventListener('click', function () {
      var cfg = currentConfig();
      if (!cfg || !cfg.conds || !cfg.conds.length) return;
      cfg.conds = [];
      renderAdvPanel();
      renderPreview();
      persistConfig();
      toast('已清空列条件');
    });
    $('dedupeKeySel').addEventListener('change', function (ev) {
      var cfg = currentConfig();
      if (!cfg) return;
      var key = ev.target.value || '';
      cfg.dedupe = { key: key, keep: $('dedupeKeepSel').value === 'last' ? 'last' : 'first' };
      renderAdvPanel();
      renderPreview();
      persistConfig();
      toast(key ? '已按「' + key + '」去重：相同值只保留' + (cfg.dedupe.keep === 'last' ? '最后' : '最先') + '一条' : '已关闭主键去重');
    });
    $('dedupeKeepSel').addEventListener('change', function (ev) {
      var cfg = currentConfig();
      if (!cfg || !cfg.dedupe || !cfg.dedupe.key) return;
      cfg.dedupe.keep = ev.target.value === 'last' ? 'last' : 'first';
      renderAdvPanel();
      renderPreview();
      persistConfig();
    });
    $('dedupeClearBtn').addEventListener('click', function () {
      var cfg = currentConfig();
      if (!cfg) return;
      cfg.dedupe = defaultDedupe();
      renderAdvPanel();
      renderPreview();
      persistConfig();
      toast('已关闭主键去重');
    });

    $('rowFilterInput').addEventListener('input', function (ev) {
      var cfg = currentConfig();
      if (!cfg) return;
      /* 用户手动改行筛选：退出结果搜索的临时筛选，按用户输入持久保存 */
      cfg.searchTerm = '';
      cfg.rowFilter = ev.target.value || '';
      clearTimeout(state.rowFilterTimer);
      state.rowFilterTimer = setTimeout(function () {
        renderPreview();
        persistConfig();
      }, 120);
    });

    $('fullBtn').addEventListener('click', function () {
      if (state.tabId == null) {
        toast('没有可关联的标签页');
        return;
      }
      var url = chrome.runtime.getURL('src/popup.html') + '?standalone=1&tabId=' + state.tabId;
      chrome.tabs.create({ url: url }, function () {
        void chrome.runtime.lastError;
      });
    });

    var closeSettings = function () {
      $('settingsMenu').hidden = true;
      $('settingsBtn').setAttribute('aria-expanded', 'false');
      closeMenus();
    };
    $('settingsBtn').addEventListener('click', function (ev) {
      ev.stopPropagation();
      var opening = $('settingsMenu').hidden;
      $('settingsMenu').hidden = !opening;
      $('settingsBtn').setAttribute('aria-expanded', opening ? 'true' : 'false');
      if (opening) {
        renderBlockedList();
        renderSiteCats();
        renderSiteMgr();
      }
    });
    $('settingsMenu').addEventListener('click', function (ev) {
      ev.stopPropagation();
    });
    document.addEventListener('click', closeSettings);
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') closeSettings();
    });

    $('dedupeToggle').addEventListener('change', async function (ev) {
      var enabled = !!ev.target.checked;
      state.dedupe = enabled;
      state.prefs.dedupe = enabled;
      savePrefs(true);
      try {
        await sendToTab({ type: 'JC_SET_DEDUPE', dedupe: enabled });
      } catch (e) {}
      await loadMeta(false);
      toast(enabled ? '已开启：同方法、同完整 URL 只保留最新响应' : '已关闭同 URL 去重');
    });

    $('clearBlockedBtn').addEventListener('click', async function () {
      if (!Object.keys(state.prefs.blocked || {}).length) {
        toast('当前没有屏蔽的接口');
        return;
      }
      state.prefs.blocked = {};
      savePrefs(true);
      try {
        await sendToTab({ type: 'JC_SET_BLOCKED', blocked: {} });
      } catch (e) {}
      renderBlockedList();
      loadMeta(false);
      toast('已清除全部屏蔽');
    });

    $('resetFavoritesBtn').addEventListener('click', function () {
      if (!window.confirm('清除全部接口收藏，以及站点的分类与标签？捕获的数据不会删除。')) return;
      state.prefs.favorites = {};
      state.prefs.siteMeta = {};
      state.catFilter = '';
      state.tagFilter = '';
      savePrefs(true);
      renderSiteFilters();
      renderSiteMgr();
      renderList(true);
      if (state.current) renderDetail();
      closeSettings();
      toast('已清除全部接口收藏与站点分类');
    });

    $('resetPrefsBtn').addEventListener('click', function () {
      if (!window.confirm('清除所有接口已记住的数据表与字段选择、以及翻页抓取方案？捕获的数据不会删除。')) return;
      state.prefs.profiles = {};
      state.prefs.plans = {};
      state.configs.clear();
      savePrefs(true);
      if (state.current) {
        ensureConfig();
        computeView();
        renderDetail();
      }
      /* 面板开着时同步恢复默认值（参数、次数、间隔、方案按钮） */
      if (!$('replayPanel').hidden && !state.replayRunning) openReplayPanel();
      closeSettings();
      toast('已清除字段、数据表与抓取方案记忆');
    });

    $('copyUrlBtn').addEventListener('click', function () {
      var meta = findEntry(state.currentId);
      if (meta && meta.url) copyText(meta.url, '已复制接口地址');
    });

    $('tableSelect').addEventListener('change', function (ev) {
      var cfg = currentConfig();
      if (!cfg) return;
      cfg.path = ev.target.value;
      cfg.hidden = new Set();
      cfg.rowFilter = '';
      cfg.searchTerm = '';
      cfg.sort = null;
      cfg.renames = {};
      cfg.order = null;
      cfg.widths = {};
      cfg.conds = [];
      cfg.dedupe = defaultDedupe();
      state.flatten = false;
      state.flattenInfo = null;
      computeView();
      renderDetail();
      persistConfig();
    });

    $('colChips').addEventListener('click', function (ev) {
      if (state.suppressChipClick) return;
      var chip = ev.target.closest('.chip');
      if (!chip) return;
      var cfg = currentConfig();
      if (!cfg || !state.view) return;
      var key = chip.dataset.key;
      var empty = emptyColumnNames(state.view);
      var wasHidden = isEffectivelyHidden(key, cfg, empty);
      if (wasHidden) {
        cfg.hidden.delete(key);
        if (hideEmptyEnabled() && empty.has(key)) cfg.emptyShown.add(key);
      } else {
        var visibleCount = state.view.columns.filter(function (c) { return !isEffectivelyHidden(c, cfg, empty); }).length;
        if (visibleCount <= 1) {
          toast('至少保留一列');
          return;
        }
        if (hideEmptyEnabled() && empty.has(key)) {
          if (cfg.emptyShown.has(key)) cfg.emptyShown.delete(key);
          else cfg.hidden.add(key);
        } else {
          cfg.hidden.add(key);
        }
      }
      var on = !isEffectivelyHidden(key, cfg, empty);
      chip.classList.toggle('on', on);
      chip.setAttribute('aria-pressed', on ? 'true' : 'false');
      chip.title = (on ? '点击隐藏列：' : '点击显示列：') + key;
      updateColCount();
      renderPreview();
      persistConfig();
    });

    $('hideEmptyCols').addEventListener('change', function () {
      renderDetail();
    });

    $('allColsBtn').addEventListener('click', function () {
      var cfg = currentConfig();
      if (!cfg || !state.view) return;
      var empty = emptyColumnNames(state.view);
      var anyHidden = state.view.columns.some(function (c) { return isEffectivelyHidden(c, cfg, empty); });
      if (!anyHidden) {
        toast('当前已是全选列');
        return;
      }
      cfg.hidden = new Set();
      /* 全选列：空列也强制显示 */
      cfg.emptyShown = new Set(empty);
      renderDetail();
      persistConfig();
    });

    $('invertColsBtn').addEventListener('click', function () {
      var cfg = currentConfig();
      if (!cfg || !state.view || !state.view.columns.length) return;
      var cols = state.view.columns;
      var empty = emptyColumnNames(state.view);
      var anyHidden = cols.some(function (c) { return isEffectivelyHidden(c, cfg, empty); });
      if (!anyHidden) {
        toast('当前已是全选列');
        return;
      }
      var newHidden = new Set();
      var newEmptyShown = new Set();
      cols.forEach(function (c) {
        if (isEffectivelyHidden(c, cfg, empty)) newEmptyShown.add(c); // 原隐藏 → 显示
        else newHidden.add(c); // 原显示 → 隐藏
      });
      if (newHidden.size >= cols.length) newHidden.delete(cols[0]);
      cfg.hidden = newHidden;
      cfg.emptyShown = newEmptyShown;
      renderDetail();
      persistConfig();
    });
  }

  function renderAll() {
    updateOnboardBar();
    renderTop();
    renderList(false);
    renderBatch();
    updatePauseBtn();
    renderDetail();
  }

  init().catch(function (e) {
    document.body.appendChild(el('div', 'list-empty', '初始化失败：' + (e && e.message ? e.message : e)));
  });
})();