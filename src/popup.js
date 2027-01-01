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
  var XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  var KNOWN_METHODS = { GET: 1, POST: 1, PUT: 1, DELETE: 1, PATCH: 1 };
  var PREVIEW_ROWS = 60;
  var PREFS_KEY = 'jc:prefs:v1';
  var MAX_PROFILES = 200;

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
    prefs: { dedupe: false, profiles: {}, plans: {}, favorites: {}, dedupeMode: 'url', redact: true, cookies: true, persist: false, filterRules: {}, blocked: {}, theme: 'green' },
    localEntries: [], // 翻页合并 / HAR 导入产生的本地条目
    siteHost: '',
    filterRules: { include: '', exclude: '', sameHost: false },
    compiledRules: { include: [], exclude: [] },
    replayCandidates: [],
    replayAbort: null,
    replayRunning: false,
    replaySeq: 0,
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
              theme: ['green', 'blue', 'violet', 'amber'].indexOf(saved.theme) !== -1 ? saved.theme : 'green'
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

  function savePrefs(immediate) {
    clearTimeout(state.prefTimer);
    var write = function () {
      try {
        var payload = {};
        payload[PREFS_KEY] = state.prefs;
        chrome.storage.local.set(payload, function () {
          void chrome.runtime.lastError;
        });
      } catch (e) {}
    };
    if (immediate) write();
    else state.prefTimer = setTimeout(write, 250);
  }

  var THEMES = ['green', 'blue', 'violet', 'amber'];

  function applyTheme(theme) {
    var t = THEMES.indexOf(theme) !== -1 ? theme : 'green';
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
    var t = THEMES.indexOf(theme) !== -1 ? theme : 'green';
    state.prefs.theme = t;
    applyTheme(t);
    savePrefs(true);
  }

  function closeMenus() {
    var pops = document.querySelectorAll('.menu-pop');
    for (var i = 0; i < pops.length; i++) pops[i].hidden = true;
    var triggers = document.querySelectorAll('.menu-trigger');
    for (var j = 0; j < triggers.length; j++) triggers[j].setAttribute('aria-expanded', 'false');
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
    renderList(true);
    toast(isFavorite(key) ? '已收藏该接口，可点「只看收藏」筛选' : '已取消收藏');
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

    if (tabId == null || !isFinite(tabId)) {
      tabId = null;
      try {
        var tabs = await chrome.tabs.query({ active: true, currentWindow: true });
        var active = tabs[0] || null;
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
    bindEvents();
    $('dedupeToggle').checked = state.prefs.dedupe;
    $('redactToggle').checked = !!state.prefs.redact;
    $('cookieToggle').checked = !!state.prefs.cookies;
    $('persistToggle').checked = !!state.prefs.persist;
    loadSiteRules();
    await loadMeta(true);

    clearInterval(state.pollTimer);
    state.pollTimer = setInterval(function () {
      loadMeta(false);
    }, 1500);
    window.addEventListener('unload', function () {
      clearInterval(state.pollTimer);
    });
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

  async function loadMeta(first) {
    var res;
    try {
      res = await sendToTab({ type: 'JC_GET_META' });
      state.connected = !!(res && Array.isArray(res.entries));
    } catch (e) {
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
      return;
    }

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

    renderTop();
    renderList(!first && !changed);
    renderBatch();
    updatePauseBtn();

    if (first) {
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
    cb.title = '勾选后可在底部批量导出';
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
    remove.title = '从列表删除这条记录';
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
    if (e.replayPages) parts.push({ text: '合并 ' + e.replayPages + ' 页' });
    if (e.harImported) parts.push({ text: 'HAR' });
    if (e.status && e.status >= 400) parts.push({ text: 'HTTP ' + e.status, err: true });
    parts.push({ text: fmtSize(e.size) });
    parts.push({ text: fmtTime(e.time) });
    parts.forEach(function (p) {
      line2.appendChild(el('span', 'sep', '·'));
      line2.appendChild(el('span', p.err ? 'err' : '', p.text));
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
    cb.title = '勾选该接口下全部请求';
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
    star.title = fav ? '取消收藏该接口' : '收藏该接口（持久保存）';
    star.setAttribute('aria-label', fav ? '取消收藏' : '收藏接口');
    star.addEventListener('click', function (ev) {
      ev.stopPropagation();
      toggleFavorite(g.key);
    });

    var latestBtn = el('button', 'group-latest', '›');
    latestBtn.type = 'button';
    latestBtn.title = '查看该接口最新一次响应';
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
    blk.title = '屏蔽该接口（不再捕获，可在设置里取消）';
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
      if (!matchesFilter(e, f)) continue;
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
      else text = '没有匹配的请求';
      list.appendChild(el('div', 'list-empty', text));
    }

    var foot = $('listFoot');
    if (!state.connected) {
      foot.textContent = '请切换到普通网页后刷新';
    } else if (state.entries.length) {
      var favCount = Object.keys(state.prefs.favorites || {}).length;
      var suffix = favCount ? ' · 收藏 ' + favCount : '';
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

  function ensureConfig() {
    var cur = state.current;
    if (!cur) return null;
    var cfg = state.configs.get(cur.id);
    var tables = cur.tables || [];
    if (!cfg) {
      var meta = findEntry(cur.id);
      var saved = meta ? state.prefs.profiles[profileKey(meta.url)] : null;
      cfg = {
        path: saved && saved.path ? saved.path : tables[0] ? tables[0].path : '$',
        hidden: new Set(saved && Array.isArray(saved.hidden) ? saved.hidden : []),
        rowFilter: saved && saved.rowFilter ? String(saved.rowFilter) : '',
        emptyShown: emptyShownSet(saved),
        sort: saved && saved.sort && saved.sort.key ? { key: saved.sort.key, dir: saved.sort.dir === 'desc' ? 'desc' : 'asc' } : null,
        renames: saved && saved.renames && typeof saved.renames === 'object' ? Object.assign({}, saved.renames) : {},
        order: saved && Array.isArray(saved.order) ? saved.order.slice() : null,
        widths: saved && saved.widths && typeof saved.widths === 'object' ? Object.assign({}, saved.widths) : {}
      };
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
      cfg.emptyShown = new Set();
      cfg.sort = null;
      cfg.renames = {};
      cfg.order = null;
      cfg.widths = {};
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

  function computeView() {
    var cfg = currentConfig();
    if (!state.current || !cfg) {
      state.view = null;
      return;
    }
    try {
      state.view = tableView(state.current, cfg.path);
    } catch (e) {
      state.view = { columns: [], rows: [] };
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

  /* 按配置裁剪扁平表：隐藏列 → 列顺序 → 列重命名 → 行筛选 → 排序 */
  function applyConfigToFlat(view, cfg) {
    if (!view || !cfg) return { columns: [], keys: [], rows: [] };
    var empty = emptyColumnNames(view);
    var indices = [];
    view.columns.forEach(function (name, i) {
      if (!isEffectivelyHidden(name, cfg, empty)) indices.push(i);
    });
    if (Array.isArray(cfg.order) && cfg.order.length) {
      var pos = new Map();
      cfg.order.forEach(function (k, i) { pos.set(k, i); });
      var fallback = 1e6;
      indices.sort(function (a, b) {
        var pa = pos.has(view.columns[a]) ? pos.get(view.columns[a]) : fallback + a;
        var pb = pos.has(view.columns[b]) ? pos.get(view.columns[b]) : fallback + b;
        return pa - pb;
      });
    }
    var keys = indices.map(function (i) { return view.columns[i]; });
    var cols = keys.map(function (k) {
      return cfg.renames && cfg.renames[k] ? String(cfg.renames[k]) : k;
    });
    var rows = view.rows.map(function (r) {
      return indices.map(function (i) { return r[i]; });
    });
    rows = filterRowsByTerms(cols, rows, cfg.rowFilter);
    if (cfg.sort && cfg.sort.key) {
      var si = keys.indexOf(cfg.sort.key);
      if (si !== -1) {
        var dir = cfg.sort.dir === 'desc' ? -1 : 1;
        rows = rows.slice().sort(function (ra, rb) {
          return compareCells(ra[si], rb[si]) * dir;
        });
      }
    }
    return { columns: cols, keys: keys, rows: rows };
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
        replayPath: local.replayPath || ''
      };
      state.currentMetaTime = local.time || 0;
      ensureConfig();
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
    if (!state.connected) {
      box.appendChild(emptyArt());
      box.appendChild(el('h3', '', '当前页面无法连接'));
      box.appendChild(el('p', '', '请切换到普通网页（http / https）后刷新页面，再重新点开插件。浏览器内置页面（chrome://、扩展商店等）不支持捕获。'));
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
    if ($('rowFilterInput').value !== (cfg.rowFilter || '')) $('rowFilterInput').value = cfg.rowFilter || '';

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
    renderPreview();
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
    var empty = $('previewEmpty');
    var t = visibleTable();
    var totalRows = state.view ? state.view.rows.length : 0;

    var cfg = currentConfig();
    var filtering = !!(cfg && String(cfg.rowFilter || '').trim());
    if (!t.columns.length || totalRows === 0 || t.rows.length === 0) {
      empty.hidden = false;
      empty.textContent = totalRows === 0
        ? '当前数据表没有数据行'
        : !t.columns.length
          ? '没有可显示的列（请至少保留一列）'
          : '没有匹配行筛选条件的数据';
      $('previewMeta').textContent = filtering && totalRows > 0 ? '筛选后 0 / ' + totalRows.toLocaleString() + ' 行' : '';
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
    for (var r = 0; r < n; r++) {
      var row = t.rows[r];
      var tr = document.createElement('tr');
      if (filtering) tr.className = 'matched';
      for (var c = 0; c < row.length; c++) {
        var v = row[c];
        var text;
        if (v === '' || v === null || v === undefined) text = '';
        else if (typeof v === 'object') text = FLAT.safeStringify(v);
        else text = String(v);
        var td = el('td', typeof v === 'number' ? 'num' : '', text);
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);

    var countText = filtering
      ? '筛选后 ' + t.rows.length.toLocaleString() + ' / ' + totalRows.toLocaleString() + ' 行'
      : '共 ' + totalRows.toLocaleString() + ' 行';
    $('previewMeta').textContent = t.rows.length > PREVIEW_ROWS
      ? '预览前 ' + PREVIEW_ROWS + ' 行 · ' + countText
      : countText;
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
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      URL.revokeObjectURL(url);
      a.remove();
    }, 2000);
  }

  function generateWorkbook(sheets) {
    return new Promise(function (resolve, reject) {
      var settled = false;
      var fallback = function () {
        if (settled) return;
        settled = true;
        try {
          resolve(XLSX.buildWorkbook(sheets));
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
          resolve(new Uint8Array(data.buffer));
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
      var bytes = await generateWorkbook([{ name: base, columns: t.columns, rows: t.rows }]);
      downloadBlob(new Blob([bytes], { type: XLSX_MIME }), 'apisheet-' + safeFilePart(base) + '-' + stamp() + '.xlsx');
      toast('已导出 Excel · ' + t.rows.length + ' 行 × ' + t.columns.length + ' 列');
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
            if (saved) {
              cfg = {
                path: saved.path || '$',
                hidden: new Set(Array.isArray(saved.hidden) ? saved.hidden : []),
                rowFilter: saved.rowFilter ? String(saved.rowFilter) : '',
                emptyShown: emptyShownSet(saved),
                sort: saved.sort || null,
                renames: saved.renames && typeof saved.renames === 'object' ? saved.renames : {},
                order: Array.isArray(saved.order) ? saved.order : null,
                widths: saved.widths && typeof saved.widths === 'object' ? saved.widths : {}
              };
            }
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
      var bytes = await generateWorkbook(sheets);
      downloadBlob(new Blob([bytes], { type: XLSX_MIME }), 'apisheet-selected-' + sheets.length + '-' + stamp() + '.xlsx');
      toast('已导出 ' + sheets.length + ' 个工作表' + (skipped ? '，跳过 ' + skipped + ' 个无数据的请求' : ''));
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
    var har = HAR.build(full, { redact: redact, sanitize: SAN });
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

  /* ---------------- 请求重放 / 自动翻页合并 ---------------- */
  var PAGE_KEYS = /^(page|p|pn|pageNum|pageNo|page_no|page_num|pageIndex|page_index|current|currentPage|curPage|pageNumber|page_number)$/i;
  var OFFSET_KEYS = /^(offset|start|skip|from)$/i;
  var LIMIT_KEYS = /^(size|pageSize|page_size|limit|per_page|perPage|rows|ps)$/i;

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

  function detectPaging(req) {
    var out = [];
    if (!req || !req.url) return out;
    var u;
    try { u = new URL(req.url); } catch (e) { return out; }
    var limit = 0;
    u.searchParams.forEach(function (v, k) {
      if (LIMIT_KEYS.test(k) && /^\d+$/.test(v)) limit = Math.max(limit, Number(v));
    });
    u.searchParams.forEach(function (v, k) {
      if (!/^-?\d+$/.test(v)) return;
      if (PAGE_KEYS.test(k)) out.push({ where: 'query', key: k, mode: 'page', value: Number(v), step: 1 });
      else if (OFFSET_KEYS.test(k)) out.push({ where: 'query', key: k, mode: 'offset', value: Number(v), step: limit || 0 });
    });
    var body = req.body;
    var bodyObj = null;
    var formBody = isFormBody(req);
    if (body && req.bodyType !== 'form' && !formBody) {
      try {
        bodyObj = typeof body === 'string' ? FLAT.parseJsonLossless(body) : body;
      } catch (e) {}
    }
    if (bodyObj && typeof bodyObj === 'object' && !Array.isArray(bodyObj)) {
      var blimit = 0;
      Object.keys(bodyObj).forEach(function (k) {
        if (LIMIT_KEYS.test(k) && typeof bodyObj[k] === 'number') blimit = Math.max(blimit, bodyObj[k]);
      });
      Object.keys(bodyObj).forEach(function (k) {
        var v = bodyObj[k];
        if (typeof v !== 'number' || !isFinite(v)) return;
        if (PAGE_KEYS.test(k)) out.push({ where: 'body', key: k, mode: 'page', value: v, step: 1 });
        else if (OFFSET_KEYS.test(k)) out.push({ where: 'body', key: k, mode: 'offset', value: v, step: blimit || 0 });
      });
    }
    if (formBody) {
      try {
        var sp = new URLSearchParams(body);
        var flimit = 0;
        sp.forEach(function (v, k) {
          if (LIMIT_KEYS.test(k) && /^\d+$/.test(v)) flimit = Math.max(flimit, Number(v));
        });
        sp.forEach(function (v, k) {
          if (!/^-?\d+$/.test(v)) return;
          if (PAGE_KEYS.test(k)) out.push({ where: 'form', key: k, mode: 'page', value: Number(v), step: 1 });
          else if (OFFSET_KEYS.test(k)) out.push({ where: 'form', key: k, mode: 'offset', value: Number(v), step: flimit || 0 });
        });
      } catch (e) {}
    }
    var seen = new Set();
    return out.filter(function (c) {
      var id = c.where + ':' + c.key;
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  }

  /* 识别「每页数量」类参数（size / pageSize / limit / rows ...），用于重新发包时修改返回数量 */
  function detectPageSize(req) {
    var out = [];
    if (!req || !req.url) return out;
    var u;
    try { u = new URL(req.url); } catch (e) { return out; }
    u.searchParams.forEach(function (v, k) {
      if (LIMIT_KEYS.test(k) && /^\d+$/.test(v) && Number(v) > 0) out.push({ where: 'query', key: k, value: Number(v) });
    });
    var body = req.body;
    var formBody = isFormBody(req);
    if (body && req.bodyType !== 'form' && !formBody) {
      var obj = null;
      try { obj = typeof body === 'string' ? FLAT.parseJsonLossless(body) : body; } catch (e) {}
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        Object.keys(obj).forEach(function (k) {
          if (!LIMIT_KEYS.test(k)) return;
          var v = obj[k];
          if (typeof v === 'number' && v > 0) out.push({ where: 'body', key: k, value: v });
          else if (typeof v === 'string' && /^\d+$/.test(v) && Number(v) > 0) out.push({ where: 'body', key: k, value: Number(v) });
        });
      }
    }
    if (formBody) {
      try {
        var sp = new URLSearchParams(body);
        sp.forEach(function (v, k) {
          if (LIMIT_KEYS.test(k) && /^\d+$/.test(v) && Number(v) > 0) out.push({ where: 'form', key: k, value: Number(v) });
        });
      } catch (e) {}
    }
    return out;
  }

  function whereLabel(where) {
    return where === 'query' ? 'URL' : where === 'body' ? 'JSON 体' : '表单体';
  }

  /* 抓取方案：按接口路径记住页码 / 每页数量 / 间隔等，下次一键重抓 */
  function planOfUrl(url) {
    if (!url) return null;
    var plans = state.prefs.plans || {};
    return plans[profileKey(url)] || null;
  }

  function saveReplayPlan(url, cand, start, step, max, sizeVal, delay, force) {
    if (!url) return;
    if (!state.prefs.plans) state.prefs.plans = {};
    state.prefs.plans[profileKey(url)] = {
      param: cand ? { where: cand.where, key: cand.key, mode: cand.mode } : null,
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

  function openReplayPanel() {
    if (!state.current || !state.current.request || !state.current.request.url) {
      toast('该记录没有捕获到请求信息，无法重放');
      return;
    }
    var cands = detectPaging(state.current.request);
    state.replayCandidates = cands;
    var sel = $('replayParam');
    sel.textContent = '';
    cands.forEach(function (c, i) {
      var opt = el('option', '', whereLabel(c.where) + ' ' + c.key + '（' + (c.mode === 'offset' ? '偏移' : '页码') + '，当前 ' + c.value + '）');
      opt.value = String(i);
      sel.appendChild(opt);
    });
    if (!cands.length) {
      var opt0 = el('option', '', '（未识别到分页参数，可只重放一次）');
      opt0.value = '';
      sel.appendChild(opt0);
    }
    var first = cands[0] || null;
    sel.value = first ? '0' : '';
    $('replayStart').value = first ? String(first.value) : '1';
    $('replayStep').value = String(first && first.step ? first.step : 1);
    $('replayMax').value = cands.length ? '10' : '1';
    $('replayDelay').value = '300';
    $('replayForce').checked = false;
    var sizeCands = detectPageSize(state.current.request);
    state.replaySizes = sizeCands;
    state.replaySize = sizeCands[0] || null;
    if (state.replaySize) {
      $('replaySizeRow').hidden = false;
      $('replaySize').value = String(state.replaySize.value);
      $('replaySizeKey').textContent = whereLabel(state.replaySize.where) + ' ' + state.replaySize.key;
    } else {
      $('replaySizeRow').hidden = true;
      $('replaySize').value = '';
      $('replaySizeKey').textContent = '';
    }

    /* 载入上次保存的方案（翻页参数 / 起始 / 步长 / 页数 / 每页数量 / 间隔 / 重复页继续） */
    var meta = findEntry(state.currentId);
    var plan = planOfUrl((meta && meta.url) || state.current.request.url);
    var planMatched = false;
    if (plan) {
      if (plan.param && cands.length) {
        for (var pi = 0; pi < cands.length; pi++) {
          if (cands[pi].where === plan.param.where && cands[pi].key === plan.param.key) {
            sel.value = String(pi);
            planMatched = true;
            break;
          }
        }
      }
      if (planMatched) {
        if (plan.start != null && isFinite(Number(plan.start))) $('replayStart').value = String(plan.start);
        if (plan.step != null && isFinite(Number(plan.step)) && Number(plan.step) !== 0) $('replayStep').value = String(plan.step);
      }
      if (plan.max != null && isFinite(Number(plan.max)) && Number(plan.max) >= 1) $('replayMax').value = String(Math.min(100, Math.trunc(Number(plan.max))));
      if (state.replaySize && plan.size != null && isFinite(Number(plan.size)) && Number(plan.size) > 0) $('replaySize').value = String(plan.size);
      if (plan.delay != null && isFinite(Number(plan.delay)) && Number(plan.delay) >= 0) $('replayDelay').value = String(Math.min(5000, Math.trunc(Number(plan.delay))));
      $('replayForce').checked = !!plan.force;
    }
    $('replayPlanBtn').hidden = !plan;

    var kind = state.current.kind || 'json';
    var hint = cands.length
      ? '将按参数递增请求多页并自动合并；每页失败自动重试 2 次，失败页跳过继续，遇到空页 / 重复页 / 不足一页自动停止。页数填 1 即只重放一次。'
      : '未识别到 page / offset 等分页参数：页数填 1 可重放当前请求一次。';
    if (kind === 'html' || kind === 'hybrid') hint += ' 当前为 HTML 表格 / 混合响应，将按所选数据表解析每页表格后合并。';
    if (state.replaySize) hint += ' 可修改「每页数量」后重新发包（例如改成 100）。';
    if (plan) hint += ' 已载入上次方案' + (planMatched || !plan.param ? '' : '（翻页参数已变化）') + '，可点「按方案抓取并导出」。';
    $('replayHint').textContent = hint;
    $('replayStatus').textContent = '';
    $('replayPanel').hidden = false;
  }

  function buildReplayRequest(req, cand, val, sizeCand, sizeVal) {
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
      if (c.where === 'query') { url.searchParams.set(c.key, String(v)); return; }
      if (c.where === 'body' && jsonObj) {
        var orig = jsonObj[c.key];
        if (typeof orig === 'number') jsonObj[c.key] = Number(v);
        else if (typeof orig === 'string') jsonObj[c.key] = String(v);
        else jsonObj[c.key] = typeof v === 'number' ? v : String(v);
        return;
      }
      if (c.where === 'form' && formParams) formParams.set(c.key, String(v));
    };
    apply(cand, val);
    apply(sizeCand, sizeVal);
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
      /* 路径对不上时：优先第一个 HTML 表，其次最大表（兼容翻页合并条目与原表 path 变化） */
      for (i = 0; i < tables.length; i++) {
        if (tables[i].kind === 'html') { wanted = tables[i]; break; }
      }
      if (!wanted) wanted = tables[0];
    }
    if (!wanted) return { rows: [], columns: null, kind: 'none' };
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
    var selVal = $('replayParam').value;
    var cand = selVal !== '' && state.replayCandidates[Number(selVal)] ? state.replayCandidates[Number(selVal)] : null;
    var start = parseInt($('replayStart').value, 10);
    if (!isFinite(start)) start = cand ? cand.value : 1;
    var step = parseInt($('replayStep').value, 10);
    if (!isFinite(step) || step === 0) step = cand && cand.step ? cand.step : 1;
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
    var cfg = currentConfig();
    /* 从「翻页合并」生成的条目再次重放时，沿用合并前的数据表路径 */
    var path = (state.current && state.current.replayPath) || (cfg ? cfg.path : '$');
    var meta = findEntry(state.currentId);
    saveReplayPlan((meta && meta.url) || req.url, cand, start, step, max, sizeVal, delay, force);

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
    var firstCount = 0;
    var stopReason = '';
    var seenSig = new Set();
    var anyHtml = false;
    var MAX_RETRY = 2;
    try {
      for (var i = 0; i < max; i++) {
        if (controller.signal.aborted) { stopReason = '已取消'; break; }
        var val = start + i * step;
        var built = buildReplayRequest(req, cand, val, sizeCand, sizeVal);
        var label = '第 ' + (i + 1) + ' / ' + max + ' 页' + (cand ? '（' + cand.key + '=' + val + '）' : '（重放）');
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
          $('replayStatus').textContent = '第 ' + (i + 1) + ' 页失败（' + lastErr + '），' + wait + 'ms 后重试（' + attempt + ' / ' + MAX_RETRY + '）…';
          await replaySleep(wait, controller.signal);
          if (controller.signal.aborted) { lastErr = '已取消'; break; }
        }
        if (controller.signal.aborted || lastErr === '已取消') { stopReason = '已取消'; break; }
        if (!page) {
          failedPages++;
          failedStreak++;
          if (failedStreak >= 3) { stopReason = '连续 ' + failedStreak + ' 页失败（' + lastErr + '），已停止'; break; }
          if (!cand || i + 1 >= max) {
            stopReason = i > 0 ? '第 ' + (i + 1) + ' 页失败（' + lastErr + '）' : '请求失败：' + lastErr;
            break;
          }
          /* 失败页跳过，继续抓下一页 */
          continue;
        }
        if (!page.rows.length) { stopReason = page.reason || ('第 ' + (i + 1) + ' 页没有数据行'); break; }
        var sig = pageSignature(page.rows, page.columns);
        if (seenSig.has(sig) && !force) {
          stopReason = '第 ' + (i + 1) + ' 页内容与前面重复（接口可能忽略分页参数；可勾选「重复页也继续」）';
          break;
        }
        seenSig.add(sig);
        failedStreak = 0;
        if (page.kind === 'html') anyHtml = true;
        if (i === 0) firstCount = page.rows.length;
        rows = rows.concat(page.rows);
        pages++;
        if (!cand) { stopReason = '已重放一次'; break; }
        if (i > 0 && page.rows.length < firstCount) { stopReason = '已到最后一页'; break; }
        if (max === 1) { stopReason = '已抓取 1 页'; break; }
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
      toast('翻页抓取未获得数据：' + (stopReason || '未知原因'));
      return false;
    }
    var failNote = failedPages ? '，失败 ' + failedPages + ' 页' : '';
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
      replayPath: '$',
      sourcePath: path
    };
    state.localEntries.push(entry);
    state.entries = mergeEntries(state.entries);
    $('replayStatus').textContent = '完成：' + pages + ' 页，共 ' + rows.length + ' 行' + failNote + (stopReason ? '（' + stopReason + '）' : '');
    renderAll();
    await selectEntry(entry.id);
    toast('已合并 ' + pages + ' 页共 ' + rows.length + ' 行' + failNote + (stopReason ? ' · ' + stopReason : ''));
    return true;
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
      if (ev.key === 'Escape') { closeMenus(); return; }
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
      renderList(false);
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
      if (!window.confirm('清空当前页面已捕获的 ' + state.entries.length + ' 条数据？已导出的文件不受影响。')) return;
      try {
        await sendToTab({ type: 'JC_CLEAR' });
      } catch (e) {
        /* 页面可能已刷新，直接清本地状态 */
      }
      state.entries = [];
      state.selectedIds.clear();
      state.currentId = null;
      state.current = null;
      state.view = null;
      state.currentMetaTime = 0;
      state.dropped = 0;
      state.entriesSignature = '';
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
    $('replayParam').addEventListener('change', function (ev) {
      var c = ev.target.value !== '' ? state.replayCandidates[Number(ev.target.value)] : null;
      if (c) {
        $('replayStart').value = String(c.value);
        $('replayStep').value = String(c.step || 1);
      }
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

    $('rowFilterInput').addEventListener('input', function (ev) {
      var cfg = currentConfig();
      if (!cfg) return;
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
      if (opening) renderBlockedList();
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
      if (!window.confirm('清除全部接口收藏？捕获的数据不会删除。')) return;
      state.prefs.favorites = {};
      savePrefs(true);
      renderList(true);
      closeSettings();
      toast('已清除全部接口收藏');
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
      cfg.sort = null;
      cfg.renames = {};
      cfg.order = null;
      cfg.widths = {};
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
      if (cfg.hidden.has(key)) {
        cfg.hidden.delete(key);
        cfg.emptyShown.delete(key);
      } else {
        var visibleCount = state.view.columns.filter(function (c) { return !isEffectivelyHidden(c, cfg, empty); }).length;
        if (visibleCount <= 1) {
          toast('至少保留一列');
          return;
        }
        if (hideEmptyEnabled() && empty.has(key)) cfg.emptyShown.add(key);
        else cfg.hidden.add(key);
      }
      var on = !cfg.hidden.has(key);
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
      if (cfg.hidden.size === 0) return;
      cfg.hidden = new Set();
      cfg.emptyShown = new Set();
      renderDetail();
      persistConfig();
    });

    $('invertColsBtn').addEventListener('click', function () {
      var cfg = currentConfig();
      if (!cfg || !state.view || !state.view.columns.length) return;
      if (cfg.hidden.size === 0) {
        toast('当前已是全选列');
        return;
      }
      cfg.hidden = new Set(state.view.columns.filter(function (c) {
        return !cfg.hidden.has(c);
      }));
      if (cfg.hidden.size >= state.view.columns.length) cfg.hidden.delete(state.view.columns[0]);
      renderDetail();
      persistConfig();
    });
  }

  function renderAll() {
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