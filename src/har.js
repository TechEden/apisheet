/*
 * ApiSheet · HAR 1.2 导出 / 导入
 * 纯函数：build(entries, opts) -> HAR 对象；parse(text) -> 原始条目数组。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.JCHar = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function headerValue(headers, name) {
    if (!headers || typeof headers !== 'object') return '';
    var lower = String(name).toLowerCase();
    var keys = Object.keys(headers);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].toLowerCase() === lower) return String(headers[keys[i]]);
    }
    return '';
  }

  function headersToArray(headers) {
    if (!headers || typeof headers !== 'object') return [];
    return Object.keys(headers).map(function (k) {
      return { name: k, value: String(headers[k]) };
    });
  }

  function queryToArray(url) {
    var out = [];
    try {
      new URL(url).searchParams.forEach(function (v, k) {
        out.push({ name: k, value: v });
      });
    } catch (e) {}
    return out;
  }

  function bodyToText(body) {
    if (body === null || body === undefined) return '';
    if (typeof body === 'string') return body;
    try {
      return JSON.stringify(body);
    } catch (e) {
      return String(body);
    }
  }

  function build(entries, opts) {
    opts = opts || {};
    var S = opts.redact ? opts.sanitize : null;
    var har = {
      log: {
        version: '1.2',
        creator: { name: 'ApiSheet', version: String(opts.version || '1.16.0') },
        entries: []
      }
    };
    (entries || []).forEach(function (e) {
      if (!e) return;
      var req = e.request && e.request.url ? e.request : { method: e.method || 'GET', url: e.url || '', headers: {} };
      if (S && S.redactRequest) req = S.redactRequest(req);
      var url = req.url || e.url || '';

      var respText = '';
      if (e.kind === 'html' && typeof e.html === 'string') {
        respText = e.html;
      } else if (e.json !== undefined && e.json !== null) {
        var jsonOut = S && S.redactValue ? S.redactValue(e.json) : e.json;
        try {
          respText = JSON.stringify(jsonOut);
        } catch (err) {
          respText = '';
        }
      }

      var bodyText = bodyToText(req.body);
      var reqHeaders = req.headers || {};
      var postData;
      if (bodyText) {
        var mime = headerValue(reqHeaders, 'content-type') ||
          (req.bodyType === 'form' || req.bodyType === 'form-urlencoded' ? 'application/x-www-form-urlencoded' : 'application/json');
        postData = { mimeType: mime, text: bodyText };
      }
      var respHeaders = [];
      if (e.contentType) respHeaders.push({ name: 'content-type', value: String(e.contentType) });
      var mimeType = e.contentType || (e.kind === 'html' ? 'text/html' : 'application/json');

      har.log.entries.push({
        startedDateTime: new Date(e.time || Date.now()).toISOString(),
        time: 0,
        request: {
          method: String(req.method || e.method || 'GET').toUpperCase(),
          url: url,
          httpVersion: 'HTTP/1.1',
          cookies: [],
          headers: headersToArray(reqHeaders),
          queryString: queryToArray(url),
          postData: postData,
          headersSize: -1,
          bodySize: bodyText.length
        },
        response: {
          status: Number(e.status) || 200,
          statusText: '',
          httpVersion: 'HTTP/1.1',
          cookies: [],
          headers: respHeaders,
          content: {
            size: respText.length,
            mimeType: mimeType,
            text: respText
          },
          redirectURL: '',
          headersSize: -1,
          bodySize: respText.length
        },
        cache: {},
        timings: { send: 0, wait: 0, receive: 0 }
      });
    });
    return har;
  }

  function decodeBase64Utf8(s) {
    try {
      var bin = atob(String(s));
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      if (typeof TextDecoder !== 'undefined') return new TextDecoder('utf-8').decode(bytes);
      return decodeURIComponent(escape(bin));
    } catch (e) {
      return '';
    }
  }

  function parse(text) {
    var har;
    try {
      har = JSON.parse(String(text || ''));
    } catch (e) {
      throw new Error('不是合法的 HAR / JSON 文件');
    }
    var list = har && har.log && Array.isArray(har.log.entries) ? har.log.entries : null;
    if (!list) throw new Error('缺少 log.entries，可能不是 HAR 文件');
    var out = [];
    list.forEach(function (en, idx) {
      if (!en || !en.request) return;
      var req = en.request || {};
      var resp = en.response || {};
      var content = resp.content || {};
      var mime = content.mimeType || headerValue2(resp.headers, 'content-type') || '';
      var body = content.text != null ? String(content.text) : '';
      if (content.encoding === 'base64' && body) body = decodeBase64Utf8(body);
      var headers = {};
      (Array.isArray(req.headers) ? req.headers : []).forEach(function (h) {
        if (h && h.name) headers[h.name] = h.value == null ? '' : String(h.value);
      });
      var postBody = null;
      var bodyType = null;
      if (req.postData) {
        if (req.postData.text != null) {
          postBody = String(req.postData.text);
          bodyType = /x-www-form-urlencoded/i.test(req.postData.mimeType || '') ? 'form-urlencoded' : 'string';
        } else if (Array.isArray(req.postData.params) && req.postData.params.length) {
          postBody = req.postData.params.map(function (p) {
            return encodeURIComponent(p.name || '') + '=' + encodeURIComponent(p.value == null ? '' : p.value);
          }).join('&');
          bodyType = 'form-urlencoded';
        }
      }
      var url = String(req.url || '');
      var kind = /html/i.test(mime) ? 'html' : 'json';
      out.push({
        index: idx,
        url: url,
        method: String(req.method || 'GET').toUpperCase(),
        status: Number(resp.status) || 0,
        contentType: mime,
        time: Date.parse(en.startedDateTime) || Date.now(),
        kind: kind,
        text: body,
        request: {
          method: String(req.method || 'GET').toUpperCase(),
          url: url,
          headers: headers,
          body: postBody,
          bodyType: bodyType
        }
      });
    });
    return out;
  }

  function headerValue2(arr, name) {
    if (!Array.isArray(arr)) return '';
    var lower = String(name).toLowerCase();
    for (var i = 0; i < arr.length; i++) {
      if (arr[i] && String(arr[i].name || '').toLowerCase() === lower) return String(arr[i].value || '');
    }
    return '';
  }

  return { build: build, parse: parse };
});
