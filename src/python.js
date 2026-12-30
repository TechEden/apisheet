/*
 * ApiSheet · Python requests 代码生成
 * 纯函数：把捕获到的请求（URL / method / headers / body）转成可直接运行的 requests 代码。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.JCPython = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function pyString(s) {
    // JSON 字符串字面量与 Python 双引号字符串基本兼容（\n、\t、\"、\\、\uXXXX）
    return JSON.stringify(String(s == null ? '' : s));
  }

  function pyLiteral(value, indent, level) {
    indent = indent || '    ';
    level = level || 0;
    var pad = indent.repeat(level);
    var padIn = indent.repeat(level + 1);
    if (value === null || value === undefined) return 'None';
    if (typeof value === 'boolean') return value ? 'True' : 'False';
    if (typeof value === 'number') return isFinite(value) ? String(value) : 'None';
    if (typeof value === 'string') return pyString(value);
    if (Array.isArray(value)) {
      if (!value.length) return '[]';
      return '[\n' + value.map(function (v) {
        return padIn + pyLiteral(v, indent, level + 1);
      }).join(',\n') + '\n' + pad + ']';
    }
    if (typeof value === 'object') {
      var keys = Object.keys(value);
      if (!keys.length) return '{}';
      return '{\n' + keys.map(function (k) {
        return padIn + pyString(k) + ': ' + pyLiteral(value[k], indent, level + 1);
      }).join(',\n') + '\n' + pad + '}';
    }
    return pyString(String(value));
  }

  function isJsonBody(req) {
    if (req.bodyType === 'json') return true;
    if (typeof req.body !== 'string') return false;
    var ct = '';
    var headers = req.headers || {};
    Object.keys(headers).forEach(function (k) {
      if (k.toLowerCase() === 'content-type') ct = String(headers[k]);
    });
    if (/json/i.test(ct)) return true;
    var t = req.body.trim();
    return (t.charAt(0) === '{' && t.charAt(t.length - 1) === '}') ||
      (t.charAt(0) === '[' && t.charAt(t.length - 1) === ']');
  }

  function buildRequestCode(req, opts) {
    req = req || {};
    opts = opts || {};
    var method = String(req.method || 'GET').toUpperCase();
    var url = String(req.url || '');
    var headers = req.headers && typeof req.headers === 'object' ? req.headers : {};
    var lines = [];
    lines.push('# 由 ApiSheet生成。请求头可能包含登录凭据，请勿公开分享。');
    lines.push('# 依赖：pip install requests');
    lines.push('import requests');
    lines.push('');
    lines.push('url = ' + pyString(url));
    lines.push('headers = ' + pyLiteral(headers, '    ', 0));

    var kw = [];
    var hasBody = method !== 'GET' && method !== 'HEAD' && req.body != null && req.body !== '';
    if (hasBody) {
      if (req.bodyType === 'form' && typeof req.body === 'object') {
        lines.push('');
        lines.push('data = ' + pyLiteral(req.body, '    ', 0));
        kw.push('data=data');
      } else if (isJsonBody(req)) {
        var parsed = null;
        try {
          parsed = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
        } catch (e) {}
        lines.push('');
        if (parsed !== null && typeof parsed === 'object') {
          lines.push('payload = ' + pyLiteral(parsed, '    ', 0));
          kw.push('json=payload');
        } else {
          lines.push('data = ' + pyString(req.body));
          kw.push('data=data');
        }
      } else if (req.bodyType === 'unsupported') {
        lines.push('');
        lines.push('# 原始请求体为 Blob / ArrayBuffer / 文件等，未能自动序列化，请手动补充 data=...');
        lines.push('data = None  # TODO: 补充请求体');
        kw.push('data=data');
      } else {
        lines.push('');
        lines.push('data = ' + pyString(req.body));
        kw.push('data=data');
      }
    }
    if (req.bodyType === 'unsupported' && !hasBody) {
      lines.push('');
      lines.push('# 原始请求体未能自动序列化，请手动补充 data=...');
    }

    lines.push('');
    var callArgs = [pyString(method), 'url', 'headers=headers'].concat(kw, ['timeout=' + (opts.timeout || 30)]);
    lines.push('response = requests.request(' + callArgs.join(', ') + ')');
    lines.push('response.raise_for_status()');
    lines.push('print(response.status_code)');
    lines.push('print(response.text)');
    lines.push('');
    return lines.join('\n');
  }

  function shellQuote(s) {
    return "'" + String(s == null ? '' : s).replace(/'/g, "'\\''") + "'";
  }

  function bodyForReplay(req) {
    var method = String(req.method || 'GET').toUpperCase();
    if (method === 'GET' || method === 'HEAD') return null;
    if (req.body === null || req.body === undefined || req.body === '') return null;
    if (req.bodyType === 'form' && typeof req.body === 'object') {
      try {
        return new URLSearchParams(req.body).toString();
      } catch (e) {
        return '';
      }
    }
    if (typeof req.body === 'object') {
      try {
        return JSON.stringify(req.body);
      } catch (e) {
        return String(req.body);
      }
    }
    return String(req.body);
  }

  function buildCurl(req, opts) {
    req = req || {};
    opts = opts || {};
    var method = String(req.method || 'GET').toUpperCase();
    var url = String(req.url || '');
    var headers = req.headers && typeof req.headers === 'object' ? req.headers : {};
    var parts = ['curl ' + shellQuote(url)];
    if (method !== 'GET') parts.push('  -X ' + method);
    Object.keys(headers).forEach(function (k) {
      parts.push('  -H ' + shellQuote(k + ': ' + headers[k]));
    });
    var body = bodyForReplay(req);
    if (body !== null) parts.push('  --data-raw ' + shellQuote(body));
    if (req.bodyType === 'unsupported') {
      parts.push('  # 原始请求体为 Blob / ArrayBuffer / 文件等，未能自动序列化，请手动补充 --data-raw');
    }
    if (opts.compressed !== false) parts.push('  --compressed');
    return parts.join(' \\\n') + '\n';
  }

  function buildFetch(req, opts) {
    req = req || {};
    opts = opts || {};
    var method = String(req.method || 'GET').toUpperCase();
    var url = String(req.url || '');
    var headers = req.headers && typeof req.headers === 'object' ? req.headers : {};
    var lines = [];
    lines.push('// 由 ApiSheet生成；可在浏览器控制台或 Node 18+ 中运行。');
    lines.push('const res = await fetch(' + JSON.stringify(url) + ', {');
    lines.push('  method: ' + JSON.stringify(method) + ',');
    lines.push('  headers: ' + JSON.stringify(headers, null, 2).replace(/\n/g, '\n  ') + ',');
    var body = bodyForReplay(req);
    if (body !== null) {
      var bodyType = req.bodyType || 'string';
      var isJson = bodyType === 'json' || bodyType === 'string' && isJsonBody(req);
      if (isJson) {
        var parsed = null;
        try { parsed = typeof req.body === 'string' ? JSON.parse(req.body) : req.body; } catch (e) {}
        if (parsed !== null && typeof parsed === 'object') {
          lines.push('  body: JSON.stringify(' + JSON.stringify(parsed, null, 2).replace(/\n/g, '\n  ') + '),');
        } else {
          lines.push('  body: ' + JSON.stringify(body) + ',');
        }
      } else {
        lines.push('  body: ' + JSON.stringify(body) + ',');
      }
    } else if (req.bodyType === 'unsupported') {
      lines.push('  // 原始请求体为 Blob / ArrayBuffer / 文件等，未能自动序列化，请手动补充 body');
    }
    lines.push('  credentials: ' + JSON.stringify(opts.credentials || 'include') + ',');
    lines.push('});');
    lines.push('console.log(res.status, await res.text());');
    lines.push('');
    return lines.join('\n');
  }

  return {
    buildRequestCode: buildRequestCode,
    buildCurl: buildCurl,
    buildFetch: buildFetch,
    pyLiteral: pyLiteral,
    pyString: pyString
  };
});