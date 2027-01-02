/*
 * ApiSheet · 隔离世界内容脚本
 * 分批解析 JSON、探表、去重、缓存；支持页面浮窗、点选定位；响应面板消息。
 */
(function () {
  'use strict';

  if (window.__JC_CONTENT_READY__) return;
  window.__JC_CONTENT_READY__ = true;

  /*
   * 子 frame（iframe）模式：不单独维护列表、不响应面板消息，
   * 只把本 frame 里主世界钩到的响应经后台中继给顶层 frame 的内容脚本，
   * 由顶层统一解析、去重和展示（不再用 window.top.postMessage 转发给页面，
   * 避免跨域 iframe 的接口数据暴露给顶层页面脚本）。
   */
  var IS_SUBFRAME = false;
  try { IS_SUBFRAME = window.top !== window; } catch (e) { IS_SUBFRAME = true; }
  if (IS_SUBFRAME) {
    var relayFrameCapture = function (msg) {
      try {
        var p = chrome.runtime.sendMessage(msg);
        if (p && typeof p.catch === 'function') p.catch(function () {});
      } catch (e) {}
    };
    window.addEventListener('message', function (ev) {
      if (ev.source !== window) return;
      var d = ev.data;
      if (!d || d.__jc !== true || d.v !== 1 || (d.type !== 'CAPTURE' && d.type !== 'CAPTURE_HTML')) return;
      var p = d.payload;
      if (!p || typeof p.text !== 'string') return;
      relayFrameCapture({ type: 'JC_FRAME_CAPTURE', captureType: d.type, payload: p, frameUrl: location.href });
    });
    return;
  }

  var MAX_ENTRIES = 300;
  var MAX_TEXT = 12 * 1024 * 1024;
  var MAX_TOTAL = 120 * 1024 * 1024;
  var PREFS_KEY = 'jc:prefs:v1';
  var FLAT = window.JCFlatten;

  var entries = [];
  var byId = new Map();
  var pending = [];
  var processing = false;
  var seq = 0;
  var paused = false;
  var dedupe = false;
  var dropped = 0;
  var totalSize = 0;
  var dedupeMode = 'url';
  var blocked = Object.create(null);
  var locateCache = new Map();
  var badgeTimer = null;
  var badgeLast = -1;
  var persist = false;
  var persistRestored = false;

  /* ---------------- 会话持久化（刷新不丢） ---------------- */
  function sendBg(msg) {
    return new Promise(function (resolve) {
      try {
        chrome.runtime.sendMessage(msg, function (resp) {
          void chrome.runtime.lastError;
          resolve(resp);
        });
      } catch (e) {
        resolve(null);
      }
    });
  }

  function persistEntry(entry) {
    if (!persist || !entry) return;
    try {
      sendBg({ type: 'JC_PERSIST_PUT', origin: location.origin, entry: entry });
    } catch (e) {}
  }

  function persistDelete(id) {
    if (!persist || !id) return;
    try {
      sendBg({ type: 'JC_PERSIST_DEL', id: id });
    } catch (e) {}
  }

  function persistClear() {
    try {
      sendBg({ type: 'JC_PERSIST_CLEAR', origin: location.origin });
    } catch (e) {}
  }

  function persistAll() {
    if (!persist) return;
    for (var i = 0; i < entries.length; i++) persistEntry(entries[i]);
  }

  function restorePersisted() {
    if (persistRestored) return;
    persistRestored = true;
    sendBg({ type: 'JC_PERSIST_GET', origin: location.origin }).then(function (resp) {
      var list = resp && Array.isArray(resp.entries) ? resp.entries : [];
      if (!list.length) return;
      var added = false;
      list.forEach(function (item) {
        if (!item || !item.id || byId.has(item.id)) return;
        var e = {
          id: item.id,
          url: String(item.url || ''),
          method: String(item.method || 'GET').toUpperCase(),
          status: Number(item.status) || 0,
          contentType: String(item.contentType || ''),
          size: Number(item.size) || 0,
          transport: String(item.transport || ''),
          time: Number(item.time) || Date.now(),
          json: item.json || null,
          html: item.html || null,
          kind: item.kind || 'json',
          tables: Array.isArray(item.tables) ? item.tables : [],
          request: item.request || null,
          frame: String(item.frame || '')
        };
        if (!e.tables.length) return;
        if (blocked[groupKey(e)]) return;
        entries.push(e);
        byId.set(e.id, e);
        totalSize += e.size;
        try { locateCache.set(e.id, entrySearchText(e)); } catch (err) {}
        added = true;
      });
      if (!added) return;
      entries.sort(function (a, b) { return (a.time || 0) - (b.time || 0); });
      while (entries.length > MAX_ENTRIES || totalSize > MAX_TOTAL) {
        var removed = entries.shift();
        totalSize -= removed.size;
        locateCache.delete(removed.id);
        byId.delete(removed.id);
        persistDelete(removed.id);
      }
      scheduleBadge();
    });
  }

  function setPersist(value) {
    var next = !!value;
    if (next === persist) return;
    persist = next;
    if (next) {
      persistRestored = true;
      persistAll();
    } else {
      persistClear();
    }
  }

  /* ---------------- 角标 ---------------- */
  function scheduleBadge() {
    if (badgeTimer) return;
    badgeTimer = setTimeout(function () {
      badgeTimer = null;
      var n = entries.length;
      if (n === badgeLast) return;
      badgeLast = n;
      try {
        var p = chrome.runtime.sendMessage({ type: 'JC_BADGE', count: n });
        if (p && typeof p.catch === 'function') p.catch(function () {});
      } catch (e) {}
    }, 180);
  }

  /* ---------------- 去重 ---------------- */
  function entryKey(e) { return e.method + ' ' + e.url; }

  function groupKey(e) {
    try {
      var u = new URL(e.url);
      return e.method + ' ' + u.origin + u.pathname;
    } catch (err) {
      return e.method + ' ' + String(e.url || '').split('?')[0];
    }
  }

  function dedupeKey(e) {
    return dedupeMode === 'path' ? groupKey(e) : entryKey(e);
  }

  function ifaceKeyOf(method, url) {
    try {
      var u = new URL(url);
      return String(method || 'GET').toUpperCase() + ' ' + u.origin + u.pathname;
    } catch (e) {
      return String(method || 'GET').toUpperCase() + ' ' + String(url || '').split('?')[0];
    }
  }

  /* 屏蔽接口：按「方法 + 主机 + 路径」忽略该接口，已捕获的记录一并移除 */
  function setBlocked(map) {
    var next = Object.create(null);
    if (map && typeof map === 'object') {
      Object.keys(map).forEach(function (k) { next[k] = true; });
    }
    blocked = next;
    for (var i = entries.length - 1; i >= 0; i--) {
      if (blocked[groupKey(entries[i])]) removeEntryInternal(entries[i].id);
    }
    scheduleBadge();
  }

  function removeEntryInternal(id) {
    var index = entries.findIndex(function (e) { return e.id === id; });
    if (index === -1) return;
    var removed = entries[index];
    totalSize -= removed.size;
    locateCache.delete(id);
    entries.splice(index, 1);
    byId.delete(id);
    persistDelete(id);
  }

  function applyDedupe() {
    if (!dedupe) return;
    var seen = new Set();
    for (var i = entries.length - 1; i >= 0; i--) {
      var key = dedupeKey(entries[i]);
      if (seen.has(key)) removeEntryInternal(entries[i].id);
      else seen.add(key);
    }
  }

  function setDedupe(value) {
    var next = !!value;
    if (next === dedupe) return;
    dedupe = next;
    applyDedupe();
    scheduleBadge();
  }

  function setDedupeMode(mode) {
    var next = mode === 'path' ? 'path' : 'url';
    if (next === dedupeMode) return;
    dedupeMode = next;
    if (dedupe) applyDedupe();
  }

  /* ---------------- 捕获解析 ---------------- */
  function handlePayload(p) {
    var text = p.text;
    if (blocked[ifaceKeyOf(p.method, p.url)]) return;
    /* 统一按内容分析：JSON、HTML 表格、HTML 片段 + 尾部 JSON 的混合响应都能识别 */
    var analysis;
    try {
      analysis = FLAT.analyzeText(text);
    } catch (e) {
      return;
    }
    var tables = analysis.tables || [];
    if (!tables.length) return;

    var entry = {
      id: 'e' + ++seq + '-' + Date.now().toString(36),
      url: String(p.url || ''),
      method: String(p.method || 'GET').toUpperCase(),
      status: Number(p.status) || 0,
      contentType: String(p.contentType || ''),
      size: text.length,
      transport: String(p.transport || ''),
      time: Date.now(),
      json: analysis.json || null,
      html: analysis.html || null,
      kind: analysis.kind || 'json',
      tables: FLAT.slimTables(tables),
      request: p.request || null,
      frame: String(p.frame || '')
    };

    if (dedupe) {
      for (var i = entries.length - 1; i >= 0; i--) {
        if (dedupeKey(entries[i]) === dedupeKey(entry)) {
          var old = entries[i];
          totalSize -= old.size;
          locateCache.delete(old.id);
          entry.id = old.id;
          byId.delete(old.id);
          entries.splice(i, 1);
          persistDelete(old.id);
          break;
        }
      }
    }

    entries.push(entry);
    byId.set(entry.id, entry);
    totalSize += entry.size;
    try { locateCache.set(entry.id, entrySearchText(entry)); } catch (e) {}
    while (entries.length > MAX_ENTRIES || totalSize > MAX_TOTAL) {
      var removed = entries.shift();
      totalSize -= removed.size;
      locateCache.delete(removed.id);
      byId.delete(removed.id);
      persistDelete(removed.id);
      dropped++;
    }
    persistEntry(entry);
    scheduleBadge();
  }

  function processQueue() {
    if (!pending.length) { processing = false; return; }
    handlePayload(pending.shift());
    setTimeout(processQueue, 0);
  }

  /* 把一条捕获响应放入解析队列（来自本页主世界，或经后台中继的 iframe 内容脚本） */
  function enqueueCapture(type, p, fromChild, frameUrl) {
    if (paused) return;
    if (!p || typeof p.text !== 'string') return;
    if (p.text.length > MAX_TEXT) { dropped++; scheduleBadge(); return; }
    if (blocked[ifaceKeyOf(p.method, p.url)]) return;
    p.kind = type === 'CAPTURE_HTML' ? 'html' : 'json';
    if (fromChild) p.frame = String(frameUrl || '');
    pending.push(p);
    if (!processing) { processing = true; setTimeout(processQueue, 0); }
  }

  window.addEventListener('message', function (ev) {
    /* 只接受本页主世界钩子发来的消息；子 frame 的捕获走 chrome.runtime 中继，不再接收跨窗口 postMessage */
    if (ev.source !== window) return;
    var d = ev.data;
    if (!d || d.__jc !== true || d.v !== 1) return;
    if (d.type !== 'CAPTURE' && d.type !== 'CAPTURE_HTML') return;
    enqueueCapture(d.type, d.payload, false, '');
  });

  function metaOf(e) {
    return {
      id: e.id, url: e.url, method: e.method, status: e.status,
      contentType: e.contentType, size: e.size, transport: e.transport,
      time: e.time, tables: FLAT.slimTables(e.tables), hasRequest: !!e.request, kind: e.kind || 'json',
      frame: e.frame || ''
    };
  }

  /* 点选定位用：把条目的 JSON / HTML 内容拼成可搜索的小写文本 */
  function entrySearchText(e) {
    var parts = [];
    if (e.json) {
      try { parts.push(JSON.stringify(e.json)); } catch (err) {}
    }
    if (e.html) parts.push(String(e.html));
    return parts.join('\n').toLowerCase();
  }

  /* 按当前条目的表元数据取二维视图（HTML 表带表头列名，JSON 表按路径展开） */
  function entryView(e, path) {
    var table = null;
    var tables = e.tables || [];
    for (var i = 0; i < tables.length; i++) {
      if (tables[i].path === path) { table = tables[i]; break; }
    }
    if (table && table.kind === 'html') {
      var hs = [];
      try { hs = FLAT.extractHtmlTables(e.html || ''); } catch (err) { hs = []; }
      for (var j = 0; j < hs.length; j++) {
        if (hs[j].path === path) return { columns: hs[j].columns, rows: hs[j].data };
      }
      return { columns: [], rows: [] };
    }
    try {
      return FLAT.flattenRows(FLAT.rowsAt(e.json, path));
    } catch (err) {
      return { columns: [], rows: [] };
    }
  }

  /* ---------------- 点选定位 ---------------- */
  var locate = false;
  var locateStyle = null;
  var locateHint = null;
  var locateHighlightEl = null;
  var locateLabel = null;
  var hovered = null;
  var lastLocate = null;
  var locateSeq = 0;

  function ensureLocateStyle() {
    if (locateStyle) return;
    locateStyle = document.createElement('style');
    locateStyle.textContent = '[data-jc-locate]{outline:2px solid #2f6f4f!important;outline-offset:1px!important;cursor:crosshair!important;}';
    (document.head || document.documentElement).appendChild(locateStyle);
  }

  function clearHover() {
    if (hovered) { try { hovered.removeAttribute('data-jc-locate'); } catch (e) {} hovered = null; }
  }

  function onLocateOver(ev) {
    var t = ev.target;
    if (!t || t.nodeType !== 1) return;
    if (floatHost && (t === floatHost || floatHost.contains(t))) return;
    if (t === hovered) return;
    clearHover();
    hovered = t;
    try { t.setAttribute('data-jc-locate', '1'); } catch (e) {}
  }

  function onLocateOut(ev) {
    if (ev.target === hovered) clearHover();
  }

  function extractTokens(el) {
    var text = '';
    try { text = (el.innerText || el.textContent || '').trim(); } catch (e) {}
    var attrs = [];
    try {
      ['id', 'class', 'data-id', 'data-key', 'data-name', 'title', 'aria-label'].forEach(function (a) {
        var v = el.getAttribute && el.getAttribute(a);
        if (v) attrs.push(v);
      });
    } catch (e) {}
    var raw = (text + ' ' + attrs.join(' ')).slice(0, 240);
    var tokens = raw.split(/[\s,，;；|/\\()（）\[\]{}:：]+/).map(function (s) { return s.trim(); })
      .filter(function (s) { return s.length >= 2; });
    var uniq = [];
    tokens.forEach(function (t) { if (uniq.indexOf(t) === -1 && uniq.length < 6) uniq.push(t); });
    return { text: raw, tokens: uniq };
  }

  function locateFromElement(el) {
    var info = extractTokens(el);
    if (!info.tokens.length) {
      lastLocate = { seq: ++locateSeq, error: '该元素没有可用于匹配的文本' };
      return;
    }
    var best = null;
    var limit = Math.min(entries.length, 100);
    for (var i = entries.length - 1; i >= entries.length - limit; i--) {
      var e = entries[i];
      var raw = locateCache.get(e.id);
      if (raw === undefined) {
        try { raw = entrySearchText(e); locateCache.set(e.id, raw); } catch (err) { continue; }
      }
      var score = 0;
      var matched = [];
      info.tokens.forEach(function (t) {
        if (raw.indexOf(t.toLowerCase()) !== -1) { score++; matched.push(t); }
      });
      if (score > 0 && (!best || score > best.score || (score === best.score && e.time > best.entry.time))) {
        best = { entry: e, score: score, matched: matched };
      }
    }
    if (!best) {
      lastLocate = { seq: ++locateSeq, error: '未找到包含该文本的接口数据', text: info.text };
      return;
    }
    var e = best.entry;
    var table = e.tables && e.tables[0];
    var path = table ? table.path : '$';
    var rowFilter = best.matched.sort(function (a, b) { return b.length - a.length; })[0] || info.tokens[0];
    var matchedRows = 0;
    try {
      var view = entryView(e, path);
      var lower = rowFilter.toLowerCase();
      matchedRows = view.rows.filter(function (r) {
        return r.join(' ').toLowerCase().indexOf(lower) !== -1;
      }).length;
    } catch (err) {}
    lastLocate = {
      seq: ++locateSeq,
      entryId: e.id,
      path: path,
      rowFilter: rowFilter,
      matchedRows: matchedRows,
      text: info.text
    };
  }

  function onLocateClick(ev) {
    var t = ev.target;
    if (!t || t.nodeType !== 1) return;
    if (floatHost && (t === floatHost || floatHost.contains(t))) return;
    ev.preventDefault();
    ev.stopPropagation();
    locateFromElement(t);
    var labelText = '定位中…';
    if (lastLocate && lastLocate.entryId) {
      var meta = null;
      for (var i = 0; i < entries.length; i++) if (entries[i].id === lastLocate.entryId) { meta = entries[i]; break; }
      if (meta) {
        try { labelText = '来自 ' + new URL(meta.url).pathname; } catch (e) { labelText = '来自 ' + meta.url; }
      }
    } else if (lastLocate && lastLocate.error) {
      labelText = lastLocate.error;
    }
    highlightLocate(t, labelText);
  }

  function ensureLocateHint() {
    if (locateHint) return locateHint;
    locateHint = document.createElement('div');
    locateHint.id = 'jc-locate-hint';
    locateHint.textContent = 'ApiSheet定位中：点击页面上的文字 / 表格单元格，自动匹配它来自哪个接口';
    locateHint.style.cssText = 'position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:2147483646;padding:8px 14px;border-radius:7px;background:#1b1e1a;color:#fff;font:12px/1.4 "Microsoft YaHei",system-ui,sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.25);pointer-events:none;white-space:nowrap;max-width:90vw;overflow:hidden;text-overflow:ellipsis;';
    document.documentElement.appendChild(locateHint);
    return locateHint;
  }

  function removeLocateHint() {
    if (locateHint) { locateHint.remove(); locateHint = null; }
  }

  function clearLocateHighlight() {
    if (locateHighlightEl) { try { locateHighlightEl.style.outline = ''; locateHighlightEl.style.outlineOffset = ''; } catch (e) {} locateHighlightEl = null; }
    if (locateLabel) { locateLabel.remove(); locateLabel = null; }
  }

  function positionLocateLabel() {
    if (!locateLabel || !locateHighlightEl) return;
    var rect = locateHighlightEl.getBoundingClientRect();
    locateLabel.style.left = Math.max(8, Math.min(window.innerWidth - (locateLabel.offsetWidth || 120) - 8, rect.left)) + 'px';
    locateLabel.style.top = Math.max(8, rect.top - 26) + 'px';
  }

  function highlightLocate(el, text) {
    clearLocateHighlight();
    if (!el) return;
    locateHighlightEl = el;
    try { el.style.outline = '3px solid #2f6f4f'; el.style.outlineOffset = '2px'; } catch (e) {}
    locateLabel = document.createElement('div');
    locateLabel.textContent = text;
    locateLabel.style.cssText = 'position:fixed;z-index:2147483645;padding:3px 9px;border-radius:6px;background:#2f6f4f;color:#fff;font:600 11px/1.4 "Microsoft YaHei",system-ui,sans-serif;pointer-events:none;white-space:nowrap;box-shadow:0 3px 10px rgba(0,0,0,.28);max-width:70vw;overflow:hidden;text-overflow:ellipsis;';
    document.documentElement.appendChild(locateLabel);
    positionLocateLabel();
  }

  function onLocateScroll() { if (locate) positionLocateLabel(); }

  function setLocate(on) {
    on = !!on;
    if (on === locate) return;
    locate = on;
    if (on) {
      ensureLocateStyle();
      ensureLocateHint();
      document.addEventListener('mouseover', onLocateOver, true);
      document.addEventListener('mouseout', onLocateOut, true);
      document.addEventListener('click', onLocateClick, true);
      window.addEventListener('scroll', onLocateScroll, true);
      window.addEventListener('resize', onLocateScroll);
    } else {
      document.removeEventListener('mouseover', onLocateOver, true);
      document.removeEventListener('mouseout', onLocateOut, true);
      document.removeEventListener('click', onLocateClick, true);
      window.removeEventListener('scroll', onLocateScroll, true);
      window.removeEventListener('resize', onLocateScroll);
      clearHover();
      removeLocateHint();
      clearLocateHighlight();
    }
  }

  /* ---------------- 页面浮窗 ---------------- */
  var floatHost = null;
  var floatMode = 'dock';
  var dragState = null;

  function buildFloat() {
    if (floatHost) return floatHost;
    floatHost = document.createElement('div');
    floatHost.id = 'jc-float-host';
    var shadow = floatHost.attachShadow({ mode: 'open' });
    shadow.innerHTML =
      '<style>' +
      ':host{all:initial;position:fixed;z-index:2147483647;font-family:"Microsoft YaHei",system-ui,sans-serif;}' +
      '.panel{display:flex;flex-direction:column;background:#fff;border:1px solid #cbd1c6;box-shadow:0 8px 32px rgba(20,30,20,.18);overflow:hidden;}' +
      '.bar{flex:0 0 34px;display:flex;align-items:center;gap:8px;padding:0 10px;background:#f7f8f5;border-bottom:1px solid #e3e6df;cursor:move;user-select:none;}' +
      '.title{font-size:12px;font-weight:600;color:#1b1e1a;flex:1;}' +
      '.bar button{border:1px solid #cbd1c6;background:#fff;border-radius:5px;font-size:11px;padding:2px 8px;cursor:pointer;color:#4c5249;}' +
      '.bar button:hover{border-color:#2f6f4f;color:#1e5138;}' +
      'iframe{flex:1;width:100%;border:0;background:#f2f3ef;}' +
      '</style>' +
      '<div class="panel">' +
      '<div class="bar"><span class="title">ApiSheet</span><button class="mode" type="button">浮窗</button><button class="close" type="button">关闭</button></div>' +
      '<iframe src="' + chrome.runtime.getURL('src/popup.html') + '?float=1" allow="clipboard-write"></iframe>' +
      '</div>';
    var panel = shadow.querySelector('.panel');
    var bar = shadow.querySelector('.bar');
    var modeBtn = shadow.querySelector('.mode');
    var closeBtn = shadow.querySelector('.close');

    function applyMode() {
      if (floatMode === 'dock') {
        floatHost.style.left = 'auto';
        floatHost.style.right = '0';
        floatHost.style.top = '0';
        floatHost.style.width = Math.min(560, Math.max(360, window.innerWidth * 0.42)) + 'px';
        floatHost.style.height = '100vh';
        panel.style.width = '100%';
        panel.style.height = '100%';
        panel.style.borderRadius = '0';
        panel.style.borderLeft = '1px solid #cbd1c6';
        panel.style.borderRight = '0';
        panel.style.borderTop = '0';
        panel.style.borderBottom = '0';
        bar.style.cursor = 'default';
        modeBtn.textContent = '浮窗';
      } else {
        var w = Math.min(640, window.innerWidth - 48);
        var h = Math.min(window.innerHeight - 48, Math.round(window.innerHeight * 0.82));
        floatHost.style.right = 'auto';
        floatHost.style.left = Math.max(12, window.innerWidth - w - 24) + 'px';
        floatHost.style.top = '24px';
        floatHost.style.width = w + 'px';
        floatHost.style.height = h + 'px';
        panel.style.width = '100%';
        panel.style.height = '100%';
        panel.style.borderRadius = '10px';
        panel.style.border = '1px solid #cbd1c6';
        bar.style.cursor = 'move';
        modeBtn.textContent = '靠右';
      }
    }

    modeBtn.addEventListener('click', function () {
      floatMode = floatMode === 'dock' ? 'float' : 'dock';
      applyMode();
    });
    closeBtn.addEventListener('click', function () { removeFloat(); });

    bar.addEventListener('mousedown', function (ev) {
      if (floatMode !== 'float') return;
      if (ev.target.tagName === 'BUTTON') return;
      var rect = floatHost.getBoundingClientRect();
      dragState = { dx: ev.clientX - rect.left, dy: ev.clientY - rect.top };
      ev.preventDefault();
    });
    document.addEventListener('mousemove', function (ev) {
      if (!dragState || !floatHost) return;
      var x = Math.min(Math.max(0, ev.clientX - dragState.dx), window.innerWidth - 80);
      var y = Math.min(Math.max(0, ev.clientY - dragState.dy), window.innerHeight - 40);
      floatHost.style.left = x + 'px';
      floatHost.style.top = y + 'px';
      floatHost.style.right = 'auto';
    });
    document.addEventListener('mouseup', function () { dragState = null; });

    document.documentElement.appendChild(floatHost);
    applyMode();
    return floatHost;
  }

  function removeFloat() {
    if (floatHost) { floatHost.remove(); floatHost = null; }
    dragState = null;
  }

  function toggleFloat(mode) {
    if (floatHost && !mode) { removeFloat(); return { open: false }; }
    if (mode) floatMode = mode;
    buildFloat();
    return { open: true, mode: floatMode };
  }

  /* ---------------- 面板消息 ---------------- */
  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg || typeof msg.type !== 'string') return;
    switch (msg.type) {
      case 'JC_GET_META':
        sendResponse({ paused: paused, dedupe: dedupe, dedupeMode: dedupeMode, dropped: dropped, pending: pending.length, locate: locate, floatOpen: !!floatHost, lastLocate: lastLocate, persist: persist, entries: entries.map(metaOf) });
        return;
      case 'JC_GET_ENTRY': {
        var e = byId.get(msg.id);
        if (!e) { sendResponse({ error: '这条记录已不存在（页面可能已刷新）' }); return; }
        sendResponse({ id: e.id, json: e.json || null, html: e.html || null, kind: e.kind || 'json', tables: e.tables, request: e.request });
        return;
      }
      case 'JC_GET_ALL_FULL':
        sendResponse({ entries: entries.map(function (x) {
          return {
            id: x.id, url: x.url, method: x.method, status: x.status, contentType: x.contentType,
            size: x.size, transport: x.transport, time: x.time, kind: x.kind || 'json',
            json: x.json || null, html: x.html || null, request: x.request || null
          };
        }) });
        return;
      case 'JC_SET_PERSIST':
        setPersist(msg.persist);
        sendResponse({ persist: persist });
        return;
      case 'JC_FRAME_CAPTURE':
        /* 后台中继：iframe 子 frame 内容脚本上报的捕获 */
        enqueueCapture(msg.captureType, msg.payload, true, msg.frameUrl);
        return;
      case 'JC_REMOVE': {
        var target = byId.get(msg.id);
        if (target) {
          removeEntryInternal(msg.id);
          scheduleBadge();
        }
        sendResponse({ ok: true });
        return;
      }
      case 'JC_CLEAR':
        entries.length = 0; byId.clear(); pending.length = 0; dropped = 0; totalSize = 0; locateCache.clear(); badgeLast = -1; persistClear(); scheduleBadge();
        sendResponse({ ok: true });
        return;
      case 'JC_SET_PAUSED':
        paused = !!msg.paused;
        sendResponse({ paused: paused });
        return;
      case 'JC_SET_DEDUPE':
        setDedupe(msg.dedupe);
        sendResponse({ dedupe: dedupe });
        return;
      case 'JC_SET_DEDUPE_MODE':
        setDedupeMode(msg.mode);
        sendResponse({ dedupeMode: dedupeMode });
        return;
      case 'JC_SET_BLOCKED':
        setBlocked(msg.blocked);
        sendResponse({ ok: true, count: entries.length });
        return;
      case 'JC_SET_LOCATE':
        setLocate(msg.locate);
        sendResponse({ locate: locate });
        return;
      case 'JC_TOGGLE_FLOAT':
        sendResponse(toggleFloat(msg.mode));
        return;
      default:
        return;
    }
  });

  /* ---------------- 偏好 ---------------- */
  try {
    chrome.storage.local.get(PREFS_KEY, function (result) {
      var prefs = result && result[PREFS_KEY];
      if (prefs) {
        setBlocked(prefs.blocked);
        setDedupe(prefs.dedupe);
        setDedupeMode(prefs.dedupeMode);
        if (prefs.persist) {
          persist = true;
          restorePersisted();
        }
      }
    });
    chrome.storage.onChanged.addListener(function (changes, area) {
      if (area !== 'local' || !changes[PREFS_KEY]) return;
      var next = changes[PREFS_KEY].newValue;
      setBlocked(next && next.blocked);
      setDedupe(next && next.dedupe);
      setDedupeMode(next && next.dedupeMode);
      /* 「刷新不丢」在其它标签页 / 面板打开时，本页内容脚本同步开关状态 */
      setPersist(next && next.persist);
    });
  } catch (e) {}

  try {
    var p0 = chrome.runtime.sendMessage({ type: 'JC_BADGE', count: 0 });
    if (p0 && typeof p0.catch === 'function') p0.catch(function () {});
  } catch (e) {}
})();