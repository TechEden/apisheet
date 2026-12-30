/*
 * ApiSheet · 数据规整模块
 * 纯函数，无 DOM 依赖：探测 JSON 里的「表格」（对象数组）、扁平化列、CSV / TSV / JSON 输出。
 * 在 content script（隔离世界）与 popup 页面中通过全局 JCFlatten 使用。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.JCFlatten = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MAX_DEPTH = 6;
  var SAMPLE_ROWS = 80;

  function isObj(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  function safeStringify(v) {
    try {
      var s = JSON.stringify(v);
      return s === undefined ? '' : s;
    } catch (e) {
      return String(v);
    }
  }

  function joinPath(prefix, key) {
    return prefix ? prefix + '.' + key : key;
  }

  function getByPath(root, path) {
    if (path === '$' || path === '' || path == null) return root;
    var cur = root;
    var segs = String(path).split('.');
    for (var i = 0; i < segs.length; i++) {
      if (cur == null || typeof cur !== 'object') return undefined;
      cur = cur[segs[i]];
    }
    return cur;
  }

  function walkInto(value, prefix, out, depth) {
    if (isObj(value)) {
      if (depth >= MAX_DEPTH) {
        out[prefix || 'value'] = safeStringify(value);
        return;
      }
      var keys = Object.keys(value);
      if (keys.length === 0) {
        out[prefix || 'value'] = '';
        return;
      }
      for (var i = 0; i < keys.length; i++) {
        walkInto(value[keys[i]], joinPath(prefix, keys[i]), out, depth + 1);
      }
    } else if (Array.isArray(value)) {
      out[prefix || 'value'] = safeStringify(value);
    } else {
      out[prefix || 'value'] = value === undefined || value === null ? '' : value;
    }
  }

  function flattenRow(row) {
    var out = {};
    if (isObj(row)) {
      var keys = Object.keys(row);
      for (var i = 0; i < keys.length; i++) {
        walkInto(row[keys[i]], keys[i], out, 1);
      }
    } else if (Array.isArray(row)) {
      out.value = safeStringify(row);
    } else {
      out.value = row === undefined || row === null ? '' : row;
    }
    return out;
  }

  /* 取某个路径对应的行数组 */
  function rowsAt(json, path) {
    var node = getByPath(json, path);
    if (node === undefined || node === null) return [];
    if (Array.isArray(node)) return node;
    return [node];
  }

  /* 把一组行（对象 / 标量 / 数组）展开为 { columns, rows } 的二维表 */
  function flattenRows(rows) {
    var colSet = Object.create(null);
    var columns = [];
    var flatRows = new Array(rows.length);
    var isMatrix = rows.length > 0 && Array.isArray(rows[0]);
    var width = 0;
    if (isMatrix) {
      for (var w = 0; w < rows.length; w++) width = Math.max(width, (rows[w] || []).length);
      for (var c = 0; c < width; c++) columns.push('列 ' + (c + 1));
      for (var i = 0; i < rows.length; i++) {
        var src = rows[i] || [];
        var line = new Array(width);
        for (var c2 = 0; c2 < width; c2++) line[c2] = src[c2] === undefined || src[c2] === null ? '' : src[c2];
        flatRows[i] = line;
      }
      return { columns: columns, rows: flatRows };
    }
    for (var i = 0; i < rows.length; i++) {
      var f = flattenRow(rows[i]);
      flatRows[i] = f;
      for (var k in f) {
        if (colSet[k] === undefined) {
          colSet[k] = true;
          columns.push(k);
        }
      }
    }
    var width = columns.length;
    var matrix = new Array(flatRows.length);
    for (var r = 0; r < flatRows.length; r++) {
      var src = flatRows[r];
      var line = new Array(width);
      for (var c = 0; c < width; c++) {
        var v = src[columns[c]];
        line[c] = v === undefined || v === null ? '' : v;
      }
      matrix[r] = line;
    }
    return { columns: columns, rows: matrix };
  }

  /* 只看采样行，估算列数（用于给候选表打分，避免大数组全量扫描） */
  function estimateCols(rows) {
    var probe = rows.slice(0, Math.min(rows.length, SAMPLE_ROWS));
    var keys = Object.create(null);
    var n = 0;
    for (var i = 0; i < probe.length; i++) {
      var f = flattenRow(probe[i]);
      for (var k in f) {
        if (keys[k] === undefined) {
          keys[k] = true;
          n++;
        }
      }
    }
    return n;
  }

  function isScalarArray(arr) {
    for (var i = 0; i < arr.length; i++) {
      if (arr[i] !== null && typeof arr[i] === 'object') return false;
    }
    return true;
  }

  /*
   * 探测 JSON 中可作为表格导出的候选节点。
   * 返回 [{ path, rows, cols, kind, score }]，按推荐度降序，最多 12 个。
   */
  function detectTables(json) {
    var found = [];
    var seen = Object.create(null);

    function add(path, rows, kind) {
      if (seen[path] || !rows || rows.length === 0) return;
      seen[path] = true;
      var cols = estimateCols(rows);
      if (cols === 0) return;
      var score = rows.length * Math.max(cols, 1);
      if (path === '$') score *= 1.25;
      if (kind === 'scalar') score *= 0.5;
      found.push({
        path: path,
        rows: rows.length,
        cols: cols,
        kind: kind,
        score: score
      });
    }

    if (json === null || typeof json !== 'object') return [];

    if (Array.isArray(json)) {
      if (json.length > 0) {
        add('$', json, isScalarArray(json) ? 'scalar' : 'objects');
      }
    } else {
      var scan = function (node, path, depth) {
        if (depth > MAX_DEPTH || node === null || typeof node !== 'object') return;
        if (Array.isArray(node)) return;
        var keys = Object.keys(node);
        for (var i = 0; i < keys.length; i++) {
          var k = keys[i];
          var v = node[k];
          var p = joinPath(path, k);
          if (Array.isArray(v)) {
            if (v.length > 0) add(p, v, isScalarArray(v) ? 'scalar' : 'objects');
          } else if (isObj(v)) {
            scan(v, p, depth + 1);
          }
        }
      };
      scan(json, '', 0);
      if (found.length === 0) add('$', [json], 'object');
    }

    found.sort(function (a, b) {
      return b.score - a.score;
    });
    return found.slice(0, 12);
  }

  /* 解析 HTML 文档中的 <table>，返回与 JSON 表结构一致的候选表 */
  function extractHtmlTables(text) {
    if (typeof DOMParser === 'undefined' || typeof text !== 'string') return [];
    var doc;
    try { doc = new DOMParser().parseFromString(text, 'text/html'); } catch (e) { return []; }
    var tables = doc.querySelectorAll('table');
    var out = [];
    for (var t = 0; t < tables.length && out.length < 20; t++) {
      var rows = [];
      var trs = tables[t].querySelectorAll('tr');
      for (var r = 0; r < trs.length; r++) {
        var cells = trs[r].querySelectorAll('td,th');
        if (!cells.length) continue;
        var row = [];
        for (var c = 0; c < cells.length; c++) row.push((cells[c].textContent || '').replace(/\s+/g, ' ').trim());
        if (row.some(function (v) { return v !== ''; })) rows.push(row);
      }
      if (!rows.length) continue;
      var cols = rows.reduce(function (m, row) { return Math.max(m, row.length); }, 0);
      var score = rows.length * Math.max(cols, 1);
      out.push({ path: 'table[' + t + ']', rows: rows.length, cols: cols, kind: 'html', score: score, data: rows });
    }
    out.sort(function (a, b) { return b.score - a.score; });
    return out.slice(0, 12);
  }

  var MAX_SAFE = 9007199254740991n;

  /*
   * 大整数保真的 JSON 解析：
   * 扫描字符串之外的裸数字，把超出 JS 安全整数范围（> 2^53-1）的整数改写为字符串再 parse，
   * 避免订单号、雪花 ID 等被改写精度。
   */
  function parseJsonLossless(text) {
    if (typeof text !== 'string') return JSON.parse(text);
    var chunks = [];
    var last = 0;
    var i = 0;
    var n = text.length;
    var inStr = false;
    var esc = false;
    var replaced = 0;
    while (i < n) {
      var ch = text.charCodeAt(i);
      if (inStr) {
        if (esc) esc = false;
        else if (ch === 92) esc = true;
        else if (ch === 34) inStr = false;
        i++;
        continue;
      }
      if (ch === 34) { inStr = true; i++; continue; }
      if (ch === 45 || (ch >= 48 && ch <= 57)) {
        var prev = i - 1;
        while (prev >= 0) {
          var pc0 = text.charCodeAt(prev);
          if (pc0 === 32 || pc0 === 9 || pc0 === 10 || pc0 === 13) prev--;
          else break;
        }
        var prevCh = prev >= 0 ? text.charAt(prev) : '';
        if (prevCh === '' || prevCh === ':' || prevCh === ',' || prevCh === '[') {
          var j = i + 1;
          while (j < n) {
            var c = text.charAt(j);
            if ((c >= '0' && c <= '9') || c === '-' || c === '+' || c === '.' || c === 'e' || c === 'E') j++;
            else break;
          }
          var tok = text.slice(i, j);
          if (/^-?\d+$/.test(tok) && tok.length >= 16) {
            var big = null;
            try { big = BigInt(tok); } catch (e) { big = null; }
            if (big !== null && (big > MAX_SAFE || big < -MAX_SAFE)) {
              chunks.push(text.slice(last, i), '"', tok, '"');
              last = j;
              replaced++;
            }
          }
          i = j;
          continue;
        }
      }
      i++;
    }
    if (!replaced) return JSON.parse(text);
    chunks.push(text.slice(last));
    return JSON.parse(chunks.join(''));
  }

  function csvCell(v, excelSafe) {
    if (v === null || v === undefined) return '';
    var s = typeof v === 'object' ? safeStringify(v) : String(v);
    if (excelSafe && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
    if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  /* CSV 带 BOM，默认对 = + - @ 开头的内容加前导单引号，避免被 Excel 当成公式 */
  function toCSV(columns, rows, opts) {
    var excelSafe = !opts || opts.excelSafe !== false;
    var lines = [columns.map(function (c) {
      return csvCell(c, excelSafe);
    }).join(',')];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      var cells = new Array(r.length);
      for (var c = 0; c < r.length; c++) cells[c] = csvCell(r[c], excelSafe);
      lines.push(cells.join(','));
    }
    return '\uFEFF' + lines.join('\r\n') + '\r\n';
  }

  function tsvCell(v) {
    if (v === null || v === undefined) return '';
    var s = typeof v === 'object' ? safeStringify(v) : String(v);
    return s.replace(/\t/g, ' ').replace(/\r\n|\r|\n/g, ' ');
  }

  /* TSV 可直接粘贴进 Excel 自动分列；制表符与换行会替换成空格 */
  function toTSV(columns, rows) {
    var lines = [columns.map(tsvCell).join('\t')];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      var cells = new Array(r.length);
      for (var c = 0; c < r.length; c++) cells[c] = tsvCell(r[c]);
      lines.push(cells.join('\t'));
    }
    return lines.join('\n');
  }

  function tableToJSON(columns, rows) {
    var out = new Array(rows.length);
    for (var i = 0; i < rows.length; i++) {
      var o = {};
      for (var c = 0; c < columns.length; c++) {
        var v = rows[i][c];
        o[columns[c]] = v === undefined || v === null ? '' : v;
      }
      out[i] = o;
    }
    return out;
  }

  return {
    MAX_DEPTH: MAX_DEPTH,
    isObj: isObj,
    safeStringify: safeStringify,
    getByPath: getByPath,
    rowsAt: rowsAt,
    flattenRow: flattenRow,
    flattenRows: flattenRows,
    detectTables: detectTables,
    parseJsonLossless: parseJsonLossless,
    extractHtmlTables: extractHtmlTables,
    toCSV: toCSV,
    toTSV: toTSV,
    tableToJSON: tableToJSON
  };
});