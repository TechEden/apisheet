/*
 * ApiSheet · 页面主世界钩子
 * 包装 fetch / XMLHttpRequest，旁路记录请求头、请求体与 JSON 响应原文，
 * 通过 window.postMessage 交给隔离世界的 content.js。不改写页面请求与响应。
 */
(function () {
  'use strict';

  if (window.__JC_HOOKED__) return;
  try {
    Object.defineProperty(window, '__JC_HOOKED__', { value: true, configurable: false, enumerable: false, writable: false });
  } catch (e) {
    window.__JC_HOOKED__ = true;
  }

  var MAX_TEXT = 12 * 1024 * 1024;
  var MAX_HTML = 5 * 1024 * 1024;
  var MAX_BODY = 1024 * 1024;
  var IGNORE_TYPE = /(octet-stream|image\/|audio\/|video\/|font\/|event-stream|javascript|text\/css)/i;

  function absUrl(u) {
    try { return new URL(String(u), location.href).href; } catch (e) { return String(u || ''); }
  }

  function looksJsonType(ct) {
    if (!ct) return true;
    if (IGNORE_TYPE.test(ct)) return false;
    if (/json/i.test(ct)) return true;
    if (/^text\/plain\b/i.test(ct)) return true;
    return false;
  }

  function headersToObj(h) {
    var o = {};
    if (!h) return o;
    try {
      if (typeof Headers !== 'undefined' && h instanceof Headers) {
        h.forEach(function (v, k) { o[k] = v; });
      } else if (Array.isArray(h)) {
        h.forEach(function (pair) { if (pair && pair.length >= 2) o[String(pair[0])] = String(pair[1]); });
      } else if (typeof h === 'object') {
        Object.keys(h).forEach(function (k) { o[k] = String(h[k]); });
      }
    } catch (e) {}
    return o;
  }

  function addCookie(headers, url) {
    try {
      var u = new URL(url);
      var has = Object.keys(headers).some(function (k) { return k.toLowerCase() === 'cookie'; });
      if (u.origin === location.origin && document.cookie && !has) headers.cookie = document.cookie;
    } catch (e) {}
    return headers;
  }

  function serializeBody(body) {
    if (body == null) return Promise.resolve({ body: null, bodyType: null });
    if (typeof body === 'string') return Promise.resolve({ body: body, bodyType: 'string' });
    try {
      if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
        return Promise.resolve({ body: body.toString(), bodyType: 'form-urlencoded' });
      }
      if (typeof FormData !== 'undefined' && body instanceof FormData) {
        var o = {};
        body.forEach(function (v, k) { o[k] = typeof v === 'string' ? v : '[File]'; });
        return Promise.resolve({ body: o, bodyType: 'form' });
      }
      if (typeof Blob !== 'undefined' && body instanceof Blob) {
        return body.text().then(function (t) {
          return t.length > MAX_TEXT ? { body: null, bodyType: 'unsupported' } : { body: t, bodyType: 'string' };
        }).catch(function () { return { body: null, bodyType: 'unsupported' }; });
      }
      if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
        return Promise.resolve({ body: null, bodyType: 'unsupported' });
      }
    } catch (e) {}
    return Promise.resolve({ body: String(body), bodyType: 'string' });
  }

  /* 判断响应尾部是否拼了一段 JSON（部分渲染响应：HTML 片段 + 尾部 JSON） */
  function hasTrailingJson(text) {
    if (typeof text !== 'string' || !text.length) return false;
    var end = text.length;
    while (end > 0) {
      var c = text.charCodeAt(end - 1);
      if (c === 32 || c === 9 || c === 10 || c === 13 || c === 0xfeff || c === 0xa0) end--;
      else break;
    }
    var last = text.charAt(end - 1);
    if (last !== '}' && last !== ']') return false;
    var tries = 0;
    for (var i = end - 1; i >= 0 && tries < 120; i--) {
      var ch = text.charAt(i);
      if (ch !== '{' && ch !== '[') continue;
      tries++;
      var cand = text.slice(i, end);
      if (cand.length > 2 * 1024 * 1024) break;
      try {
        var v = JSON.parse(cand);
        if (v !== null && typeof v === 'object') return true;
      } catch (e) {}
    }
    return false;
  }

  function maybeEmitHtml(meta, text) {
    if (typeof text !== 'string' || text.length === 0 || text.length > MAX_HTML) return;
    /* 含 <table> 的 HTML，或 HTML 片段后面拼了 JSON 的部分渲染响应 */
    if (!/<table[\s>]/i.test(text) && !hasTrailingJson(text)) return;
    try {
      window.postMessage({
        __jc: true, v: 1, type: 'CAPTURE_HTML',
        payload: {
          url: meta.url || '', method: meta.method || 'GET', status: meta.status || 0,
          contentType: meta.contentType || '', transport: meta.transport || '', text: text,
          request: meta.request || null
        }
      }, '*');
    } catch (e) {}
  }

  /* 按内容而不是仅按 Content-Type 分发：JSON 看首字符，HTML 看是否以 < 开头 */
  function dispatchText(meta, text) {
    if (typeof text !== 'string' || text.length === 0 || text.length > MAX_TEXT) return;
    if (IGNORE_TYPE.test(meta.contentType || '')) return;
    var i = 0;
    while (i < text.length && i < 256) {
      var c = text.charCodeAt(i);
      if (c === 32 || c === 9 || c === 10 || c === 13 || c === 0xfeff || c === 0xa0) i++;
      else break;
    }
    var first = text.charAt(i);
    if (first === '{' || first === '[') { maybeEmit(meta, text); return; }
    if (first === '<') maybeEmitHtml(meta, text);
  }

  function maybeEmit(meta, text) {
    if (typeof text !== 'string' || text.length === 0 || text.length > MAX_TEXT) return;
    var i = 0;
    while (i < text.length && i < 64) {
      var c = text.charCodeAt(i);
      if (c === 32 || c === 9 || c === 10 || c === 13 || c === 0xfeff || c === 0x00a0) i++;
      else break;
    }
    var first = text.charAt(i);
    if (first !== '{' && first !== '[') return;
    try {
      window.postMessage({
        __jc: true,
        v: 1,
        type: 'CAPTURE',
        payload: {
          url: meta.url || '',
          method: meta.method || 'GET',
          status: meta.status || 0,
          contentType: meta.contentType || '',
          transport: meta.transport || '',
          request: meta.request || null,
          text: text
        }
      }, '*');
    } catch (e) {}
  }

  /* ---------- fetch ---------- */
  var nativeFetch = window.fetch;
  if (typeof nativeFetch === 'function') {
    var wrappedFetch = function (input, init) {
      var url = '';
      var method = 'GET';
      var reqHeaders = {};
      var bodyPromise = Promise.resolve({ body: null, bodyType: null });
      try {
        if (typeof input === 'string') {
          url = input;
        } else if (input && typeof input === 'object') {
          url = input.url || String(input);
          if (input.method) method = input.method;
          if (input.headers) reqHeaders = headersToObj(input.headers);
          if (input.body && typeof input.clone === 'function') {
            try {
              bodyPromise = input.clone().text().then(function (t) {
                return { body: t, bodyType: 'string' };
              }).catch(function () { return { body: null, bodyType: 'unsupported' }; });
            } catch (e) {}
          }
        }
        if (init) {
          if (init.method) method = init.method;
          if (init.headers) {
            var h = headersToObj(init.headers);
            Object.keys(h).forEach(function (k) { reqHeaders[k] = h[k]; });
          }
          if (init.body !== undefined && init.body !== null) bodyPromise = serializeBody(init.body).then(function (b) {
          return b.body !== null && b.body !== '' && b.bodyType === 'string' && b.body.length > MAX_BODY
            ? { body: null, bodyType: 'unsupported' }
            : b;
        });
        }
        url = absUrl(url);
        method = String(method || 'GET').toUpperCase();
      } catch (e) {}

      var promise = nativeFetch.apply(this, arguments);
      try {
        promise.then(function (res) {
          try {
            if (!res || typeof res.clone !== 'function') return;
            var ct = '';
            try { ct = res.headers.get('content-type') || ''; } catch (e) {}
            var len = 0;
            try { len = Number(res.headers.get('content-length') || 0); } catch (e) {}
            if (len > MAX_TEXT) return;
            var finalUrl = res.url || url;
            res.clone().text().then(function (text) {
              Promise.resolve(bodyPromise).then(function (b) {
                var headers = addCookie(reqHeaders, finalUrl);
                dispatchText({
                  url: finalUrl,
                  method: method,
                  status: res.status,
                  contentType: ct,
                  transport: 'fetch',
                  request: { method: method, url: finalUrl, headers: headers, body: b.body, bodyType: b.bodyType }
                }, text);
              }).catch(function () {});
            }).catch(function () {});
          } catch (e) {}
        }, function () {});
      } catch (e) {}
      return promise;
    };
    try {
      Object.defineProperty(window, 'fetch', { value: wrappedFetch, writable: true, configurable: true, enumerable: true });
    } catch (e) {
      window.fetch = wrappedFetch;
    }
  }

  /* ---------- XMLHttpRequest ---------- */
  var XHR = window.XMLHttpRequest;
  if (XHR && XHR.prototype) {
    var origOpen = XHR.prototype.open;
    var origSend = XHR.prototype.send;
    var origSetHeader = XHR.prototype.setRequestHeader;

    XHR.prototype.open = function (method, url) {
      try {
        Object.defineProperty(this, '__jc_meta', {
          value: { method: String(method || 'GET').toUpperCase(), url: absUrl(url), headers: {}, body: null, bodyType: null },
          configurable: true, enumerable: false, writable: true
        });
      } catch (e) {}
      return origOpen.apply(this, arguments);
    };

    if (origSetHeader) {
      XHR.prototype.setRequestHeader = function (name, value) {
        try {
          if (this.__jc_meta && this.__jc_meta.headers) this.__jc_meta.headers[String(name)] = String(value);
        } catch (e) {}
        return origSetHeader.apply(this, arguments);
      };
    }

    XHR.prototype.send = function (body) {
      try {
        var xhr = this;
        serializeBody(body).then(function (b) {
          try {
            if (xhr.__jc_meta) {
              xhr.__jc_meta.body = b.body;
              xhr.__jc_meta.bodyType = b.bodyType;
            }
          } catch (e) {}
        });
        xhr.addEventListener('load', function () {
          try {
            var rt = xhr.responseType;
            var ct = '';
            try { ct = xhr.getResponseHeader('content-type') || ''; } catch (e) {}
            var m = xhr.__jc_meta || {};
            var finalUrl = xhr.responseURL || m.url || '';
            var handleText = function (text) {
              try {
                if (typeof text !== 'string' || text.length === 0 || text.length > MAX_TEXT) return;
                var headers = addCookie(m.headers || {}, finalUrl);
                dispatchText({
                  url: finalUrl,
                  method: m.method || 'GET',
                  status: xhr.status,
                  contentType: ct,
                  transport: 'xhr',
                  request: { method: m.method || 'GET', url: finalUrl, headers: headers, body: m.body, bodyType: m.bodyType }
                }, text);
              } catch (e) {}
            };
            if (rt === '' || rt === 'text') {
              handleText(xhr.responseText);
            } else if (rt === 'json') {
              handleText(xhr.response == null ? '' : JSON.stringify(xhr.response));
            } else if (rt === 'blob' && xhr.response && typeof xhr.response.text === 'function') {
              xhr.response.text().then(handleText).catch(function () {});
            } else if (rt === 'arraybuffer' && xhr.response) {
              try {
                handleText(new TextDecoder('utf-8').decode(xhr.response));
              } catch (e) {}
            }
          } catch (e) {}
        });
      } catch (e) {}
      return origSend.apply(this, arguments);
    };
  }
})();