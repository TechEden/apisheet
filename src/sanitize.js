/*
 * ApiSheet · 敏感信息脱敏
 * 纯函数：对请求头 / URL query / 请求体 / JSON 数据中的凭据字段做占位替换。
 * 用于复制 Python / cURL / fetch 代码、复制 JSON 与导出 HAR。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.JCSanitize = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var EXACT_KEYS = /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api-key|apikey|api_key|token|access_token|access-token|accesstoken|refresh_token|refresh-token|id_token|session|sessionid|session_id|jsessionid|password|passwd|pwd|secret|client_secret|clientsecret|csrf|xsrf|xsrf-token|x-csrf-token|x-xsrf-token|sign|signature|sig)$/i;
  var LOOSE_KEYS = /(token|secret|password|passwd|cookie|authorization|api[-_]?key|credential|private[-_]?key)/i;

  function isSensitiveKey(key) {
    var k = String(key == null ? '' : key).trim();
    if (!k) return false;
    if (EXACT_KEYS.test(k)) return true;
    // 形如 x-auth-token / accessToken / user_password / session_id 的字段
    return LOOSE_KEYS.test(k);
  }

  function mask(key) {
    return '[REDACTED' + (key ? ':' + key : '') + ']';
  }

  function redactHeaders(headers) {
    var out = {};
    if (!headers || typeof headers !== 'object') return out;
    Object.keys(headers).forEach(function (k) {
      out[k] = isSensitiveKey(k) ? mask(k) : headers[k];
    });
    return out;
  }

  function redactUrl(url) {
    var s = String(url || '');
    try {
      var u = new URL(s);
      var changed = false;
      u.searchParams.forEach(function (v, k) {
        if (isSensitiveKey(k)) {
          u.searchParams.set(k, mask(k));
          changed = true;
        }
      });
      if (!changed) return s;
      return u.href;
    } catch (e) {
      return s;
    }
  }

  function redactValue(value, depth) {
    depth = depth || 0;
    if (depth > 12) return value;
    if (value === null || value === undefined) return value;
    if (typeof value !== 'object') return value;
    if (Array.isArray(value)) {
      return value.map(function (v) { return redactValue(v, depth + 1); });
    }
    var out = {};
    Object.keys(value).forEach(function (k) {
      out[k] = isSensitiveKey(k) ? mask(k) : redactValue(value[k], depth + 1);
    });
    return out;
  }

  function redactFormString(body) {
    try {
      var params = new URLSearchParams(String(body));
      var changed = false;
      params.forEach(function (v, k) {
        if (isSensitiveKey(k)) {
          params.set(k, mask(k));
          changed = true;
        }
      });
      return changed ? params.toString() : body;
    } catch (e) {
      return body;
    }
  }

  function redactBody(body, bodyType) {
    if (body === null || body === undefined) return body;
    if (typeof body === 'object') return redactValue(body);
    var s = String(body);
    if (bodyType === 'form-urlencoded') return redactFormString(s);
    var t = s.trim();
    if (t && (t.charAt(0) === '{' || t.charAt(0) === '[')) {
      try {
        var parsed = JSON.parse(s);
        return JSON.stringify(redactValue(parsed));
      } catch (e) {}
    }
    return s;
  }

  function redactRequest(req) {
    req = req || {};
    return {
      method: req.method,
      url: redactUrl(req.url),
      headers: redactHeaders(req.headers),
      body: redactBody(req.body, req.bodyType),
      bodyType: req.bodyType
    };
  }

  return {
    isSensitiveKey: isSensitiveKey,
    redactHeaders: redactHeaders,
    redactUrl: redactUrl,
    redactValue: redactValue,
    redactBody: redactBody,
    redactRequest: redactRequest
  };
});
