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

  /*
   * 识别「单元格值本身是嵌套 JSON」：对象 / 数组，或包着 JSON 对象的字符串。
   * 用于预览表里的「下钻查看」：返回解析后的对象 / 数组，不是则返回 null。
   */
  function parseNestedJson(v) {
    if (v === null || v === undefined) return null;
    if (typeof v === 'object') return v;
    if (typeof v !== 'string') return null;
    var s = v.trim();
    if (s.length < 2 || s.length > 2000000) return null;
    var first = s.charAt(0);
    var last = s.charAt(s.length - 1);
    if (!((first === '{' && last === '}') || (first === '[' && last === ']'))) return null;
    try {
      var parsed = parseJsonLossless(s);
      return parsed !== null && typeof parsed === 'object' ? parsed : null;
    } catch (e) {
      return null;
    }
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

  /* 取某个路径对应的行数组（数组直接返回；键值映射展开为行；其他对象当成单行） */
  function rowsAt(json, path) {
    var node = getByPath(json, path);
    if (node === undefined || node === null) return [];
    if (Array.isArray(node)) return node;
    if (isMapObject(node)) return mapRows(node);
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

  /*
   * 「全部展开」：把整张表的每一行递归摊开（类似 pandas json_normalize + explode）
   *  - 嵌套对象 → 父键.子键 列（同一行，列变多）
   *  - 对象数组 → 每项展开成一行，其余列复制（行变多）；数组内对象字段同样加前缀，如 sections.sectionName
   *  - 标量数组（如 ["a","b"]）→ 保留 JSON 文本，不拆行
   *  - 值是 JSON 字符串（以 { 或 [ 开头结尾且可解析）→ 先解析，再按上面规则展开
   *  - 空数组 / 空对象 → '' / '[]' / '{}' 占位，保证列存在
   * 返回 { columns, rows, truncated, sourceRows }；超过 maxRows 行时截断并标记 truncated
   */
  var MAX_FLATTEN_ROWS = 5000;

  function combineVariants(a, b) {
    var out = [];
    for (var i = 0; i < a.length; i++) {
      for (var j = 0; j < b.length; j++) {
        var rec = {};
        var x = a[i];
        var y = b[j];
        var k;
        for (k in x) rec[k] = x[k];
        for (k in y) rec[k] = y[k];
        out.push(rec);
      }
    }
    return out;
  }

  /* 把一个值展开成若干条「记录片段」：对象/对象数组会产出多条，标量/标量数组只产出一条 */
  function deepFlattenVariants(value, prefix, depth) {
    var key = prefix || 'value';
    if (value === null || value === undefined) {
      var oNull = {}; oNull[key] = ''; return [oNull];
    }
    if (typeof value === 'string') {
      var nested = depth < 8 ? parseNestedJson(value) : null;
      if (nested) return deepFlattenVariants(nested, prefix, depth + 1);
      var oStr = {}; oStr[key] = value; return [oStr];
    }
    if (Array.isArray(value)) {
      if (!value.length) {
        var oEmpty = {}; oEmpty[key] = '[]'; return [oEmpty];
      }
      var allObj = true;
      for (var a = 0; a < value.length; a++) {
        if (!isObj(value[a])) { allObj = false; break; }
      }
      if (!allObj) {
        var oArr = {}; oArr[key] = safeStringify(value); return [oArr];
      }
      var rowsOut = [];
      for (var i = 0; i < value.length; i++) {
        var item = value[i];
        var ikeys = Object.keys(item);
        if (!ikeys.length) {
          var oEmptyObj = {}; oEmptyObj[key] = '{}'; rowsOut.push(oEmptyObj);
          continue;
        }
        var itemVars = [{}];
        for (var ki = 0; ki < ikeys.length; ki++) {
          var ik = ikeys[ki];
          var sub = deepFlattenVariants(item[ik], joinPath(prefix, ik), depth + 1);
          itemVars = combineVariants(itemVars, sub);
        }
        for (var r = 0; r < itemVars.length; r++) rowsOut.push(itemVars[r]);
      }
      return rowsOut;
    }
    if (isObj(value)) {
      var keys = Object.keys(value);
      if (!keys.length) {
        var oEmptyO = {}; oEmptyO[key] = '{}'; return [oEmptyO];
      }
      var vars = [{}];
      for (var k = 0; k < keys.length; k++) {
        var kk = keys[k];
        var subV = deepFlattenVariants(value[kk], joinPath(prefix, kk), depth + 1);
        vars = combineVariants(vars, subV);
        if (vars.length > MAX_FLATTEN_ROWS * 4) { vars = vars.slice(0, MAX_FLATTEN_ROWS * 4); break; }
      }
      return vars;
    }
    var oScalar = {}; oScalar[key] = value; return [oScalar];
  }

  function flattenAllRows(rows, opts) {
    opts = opts || {};
    var maxRows = opts.maxRows > 0 ? opts.maxRows : MAX_FLATTEN_ROWS;
    var columns = [];
    var colSet = Object.create(null);
    var out = [];
    var truncated = false;
    var sourceRows = rows ? rows.length : 0;
    for (var r = 0; r < (rows ? rows.length : 0); r++) {
      if (out.length >= maxRows) { truncated = true; break; }
      var row = rows[r];
      var variants;
      if (isObj(row)) {
        var keys = Object.keys(row);
        if (!keys.length) {
          variants = [{}];
        } else {
          variants = [{}];
          for (var i = 0; i < keys.length; i++) {
            var k = keys[i];
            var sub = deepFlattenVariants(row[k], k, 1);
            variants = combineVariants(variants, sub);
            if (variants.length > maxRows) {
              variants = variants.slice(0, maxRows);
              truncated = true;
            }
          }
        }
      } else if (Array.isArray(row)) {
        variants = [{ value: safeStringify(row) }];
      } else {
        var os = {};
        os.value = row === null || row === undefined ? '' : row;
        variants = [os];
      }
      for (var v = 0; v < variants.length; v++) {
        if (out.length >= maxRows) { truncated = true; break; }
        var rec = variants[v];
        for (var c in rec) {
          if (colSet[c] === undefined) { colSet[c] = true; columns.push(c); }
        }
        out.push(rec);
      }
    }
    var width = columns.length;
    var matrix = new Array(out.length);
    for (var m = 0; m < out.length; m++) {
      var src = out[m];
      var line = new Array(width);
      for (var ci = 0; ci < width; ci++) {
        var val = src[columns[ci]];
        line[ci] = val === undefined || val === null ? '' : val;
      }
      matrix[m] = line;
    }
    return { columns: columns, rows: matrix, truncated: truncated, sourceRows: sourceRows };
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

  /* 对象映射（如 { "demo-01": { id, text, ... }, ... }）：键是动态 ID，值是结构相似的对象 */
  function isMapObject(node) {
    if (!isObj(node)) return false;
    var keys = Object.keys(node);
    if (keys.length < 2) return false;
    var firstKeys = Object.create(null);
    var i, j;
    for (i = 0; i < keys.length; i++) {
      var v = node[keys[i]];
      if (!isObj(v)) return false;
      if (i === 0) {
        var fk = Object.keys(v);
        if (!fk.length) return false;
        for (j = 0; j < fk.length; j++) firstKeys[fk[j]] = true;
      }
    }
    var shared = 0;
    for (i = 0; i < keys.length; i++) {
      var ks = Object.keys(node[keys[i]]);
      if (!ks.length) return false;
      for (j = 0; j < ks.length; j++) {
        if (firstKeys[ks[j]]) { shared++; break; }
      }
    }
    if (shared === keys.length) return true;
    /* 字段结构不一致时，只接受键看起来像 ID 的映射 */
    for (i = 0; i < keys.length; i++) {
      if (!/^\d+$/.test(keys[i]) && !/^[0-9a-fA-F-]{6,}$/.test(keys[i])) return false;
    }
    return true;
  }

  /* 把映射展开成行：键写入 _key 列，值对象的字段展开为普通列 */
  function mapRows(node) {
    var keys = Object.keys(node);
    var rows = new Array(keys.length);
    for (var i = 0; i < keys.length; i++) {
      var v = node[keys[i]];
      var row = { _key: keys[i] };
      if (isObj(v)) {
        var ks = Object.keys(v);
        for (var j = 0; j < ks.length; j++) {
          row[ks[j] === '_key' ? '_key_' : ks[j]] = v[ks[j]];
        }
      } else {
        row.value = v;
      }
      rows[i] = row;
    }
    return rows;
  }

  /*
   * 探测 JSON 中可作为表格导出的候选节点。
   * 返回 [{ path, rows, cols, kind, score }]，按推荐度降序，最多 12 个。
   * kind：objects（对象数组）/ scalar（标量数组）/ map（键值映射）/ object（单条记录）
   */
  function detectTables(json) {
    var found = [];
    var seen = Object.create(null);
    var structured = 0;

    function add(path, rows, kind) {
      if (seen[path] || !rows || rows.length === 0) return null;
      seen[path] = true;
      var cols = estimateCols(rows);
      if (cols === 0) return null;
      var score = rows.length * Math.max(cols, 1);
      if (path === '$') score *= 1.25;
      if (kind === 'scalar') score *= 0.5;
      var item = { path: path, rows: rows.length, cols: cols, kind: kind, score: score };
      found.push(item);
      if (kind !== 'object') structured++;
      return item;
    }

    if (json === null || typeof json !== 'object') return [];

    if (Array.isArray(json)) {
      if (json.length > 0) {
        add('$', json, isScalarArray(json) ? 'scalar' : 'objects');
      }
    } else if (isMapObject(json)) {
      add('$', mapRows(json), 'map');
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
            if (isMapObject(v)) add(p, mapRows(v), 'map');
            else scan(v, p, depth + 1);
          }
        }
      };
      scan(json, '', 0);
      if (structured === 0) {
        /* 没有任何数组 / 映射：按「单条记录」处理，优先取字段最多的顶层子对象（如 data），否则整体 $ */
        var bestChild = null;
        var bestCols = 0;
        var topKeys = Object.keys(json);
        for (var ti = 0; ti < topKeys.length; ti++) {
          var tv = json[topKeys[ti]];
          if (!isObj(tv)) continue;
          var childCols = estimateCols([tv]);
          if (childCols === 0) continue;
          add(topKeys[ti], [tv], 'object');
          if (childCols > bestCols) { bestCols = childCols; bestChild = topKeys[ti]; }
        }
        var rootItem = add('$', [json], 'object');
        if (bestChild && rootItem) {
          var child = null;
          for (var fi = 0; fi < found.length; fi++) if (found[fi].path === bestChild) child = found[fi];
          if (child && rootItem.score >= child.score) rootItem.score = child.score * 0.9;
        }
      }
    }

    found.sort(function (a, b) {
      return b.score - a.score;
    });
    return found.slice(0, 12);
  }

  function normText(s) {
    return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  }

  /* 把 <table> 展开为二维网格，处理 colspan / rowspan，并保留 th 表头标记与 col 属性 */
  function tableGrid(table) {
    var trs = [];
    try { trs = Array.prototype.slice.call(table.rows || table.querySelectorAll('tr')); } catch (e) { trs = []; }
    var grid = [];
    var spans = [];
    for (var r = 0; r < trs.length; r++) {
      var tr = trs[r];
      var cells = [];
      try { cells = Array.prototype.slice.call(tr.cells || tr.querySelectorAll('th,td')); } catch (e) { cells = []; }
      var row = [];
      var col = 0;
      var take = function () {
        for (var s = 0; s < spans.length; s++) {
          if (spans[s].col === col && spans[s].left > 0) {
            row[col] = { text: spans[s].text, header: spans[s].header, colName: spans[s].colName };
            spans[s].left--;
            col++;
            return true;
          }
        }
        return false;
      };
      for (var c = 0; c < cells.length; c++) {
        while (take()) {}
        var cell = cells[c];
        var isHead = String(cell.tagName || '').toUpperCase() === 'TH';
        var text = normText(cell.textContent);
        var colName = (cell.getAttribute && cell.getAttribute('col')) || '';
        var colspan = parseInt(cell.getAttribute && cell.getAttribute('colspan'), 10);
        var rowspan = parseInt(cell.getAttribute && cell.getAttribute('rowspan'), 10);
        if (!(colspan > 0)) colspan = 1;
        if (!(rowspan > 0)) rowspan = 1;
        for (var k = 0; k < colspan; k++) {
          while (take()) {}
          var t = k === 0 ? text : '';
          var cn = k === 0 ? colName : '';
          row[col] = { text: t, header: isHead, colName: cn };
          if (rowspan > 1) spans.push({ col: col, text: t, header: isHead, colName: cn, left: rowspan - 1 });
          col++;
        }
      }
      while (take()) {}
      var inHead = false;
      try { inHead = !!tr.parentNode && String(tr.parentNode.tagName || '').toUpperCase() === 'THEAD'; } catch (e) {}
      grid.push({ cells: row, inHead: inHead });
    }
    return grid;
  }

  function cellText(c) {
    return c ? c.text : '';
  }

  /*
   * 解析 HTML 文档中的 <table>，返回与 JSON 表结构一致的候选表。
   * - 识别 thead / 全 th 的首行作为表头：表头文本作为列名，表头行不再进入数据
   * - 没有表头时列名回退为「列 1 / 列 2 …」
   * - 同名表头优先用 th[col] 区分，否则追加 (2) / (3)
   * - 只有表头、没有数据行的空表（模板壳）直接跳过
   * 返回 { path, rows, cols, kind:'html', score, columns, data, name }
   */
  function extractHtmlTables(text) {
    if (typeof DOMParser === 'undefined' || typeof text !== 'string') return [];
    var doc;
    try { doc = new DOMParser().parseFromString(text, 'text/html'); } catch (e) { return []; }
    var tables = doc.querySelectorAll('table');
    var out = [];
    for (var t = 0; t < tables.length && t < 80; t++) {
      var table = tables[t];
      var grid = tableGrid(table);
      if (!grid.length) continue;
      var headRows = [];
      var bodyRows = [];
      for (var g = 0; g < grid.length; g++) {
        var hasText = grid[g].cells.some(function (c) { return c && c.text !== ''; });
        if (!hasText) continue;
        if (grid[g].inHead) headRows.push(grid[g]);
        else bodyRows.push(grid[g]);
      }
      if (!headRows.length && bodyRows.length) {
        var first = bodyRows[0];
        var allTh = first.cells.some(function (c) { return c && c.header; }) &&
          first.cells.every(function (c) { return !c || c.header || c.text === ''; });
        if (allTh) {
          headRows.push(first);
          bodyRows = bodyRows.slice(1);
        }
      }
      if (!bodyRows.length) continue;
      var width = 0;
      var i, c2;
      for (i = 0; i < headRows.length; i++) width = Math.max(width, headRows[i].cells.length);
      for (i = 0; i < bodyRows.length; i++) width = Math.max(width, bodyRows[i].cells.length);
      if (!width) continue;

      var columns = [];
      var used = Object.create(null);
      for (c2 = 0; c2 < width; c2++) {
        var label = '';
        var colName = '';
        for (i = 0; i < headRows.length; i++) {
          var hc = headRows[i].cells[c2];
          if (hc && hc.text) {
            if (!label) label = hc.text;
            else if (label !== hc.text) label += ' / ' + hc.text;
          }
          if (!colName && hc && hc.colName) colName = hc.colName;
        }
        var name = label || ('列 ' + (c2 + 1));
        if (used[name] && colName) {
          var alt = name + ' (' + colName + ')';
          if (!used[alt]) name = alt;
        }
        var base = name;
        var dup = 2;
        while (used[name]) { name = base + ' (' + dup + ')'; dup++; }
        used[name] = true;
        columns.push(name);
      }

      var data = [];
      for (i = 0; i < bodyRows.length; i++) {
        var line = new Array(width);
        var rowCells = bodyRows[i].cells;
        for (c2 = 0; c2 < width; c2++) line[c2] = cellText(rowCells[c2]);
        data.push(line);
      }
      if (!data.length) continue;
      var tname = '';
      try { tname = table.getAttribute('id') || table.getAttribute('name') || ''; } catch (e) {}
      out.push({
        path: 'table[' + t + ']',
        rows: data.length,
        cols: width,
        kind: 'html',
        score: data.length * width,
        columns: columns,
        data: data,
        name: tname
      });
    }
    out.sort(function (a, b) { return b.score - a.score; });
    return out.slice(0, 12);
  }

  /*
   * 部分渲染（partial render）响应常把 HTML 片段和一段 JSON 拼在一起：
   *   <__part_xxx> …html… </__part_xxx>\n{"context":…,"data":…}
   * 从尾部反向尝试解析出这段 JSON；找不到返回 null。
   */
  function extractEmbeddedJson(text) {
    if (typeof text !== 'string' || !text.length) return null;
    var end = text.length;
    while (end > 0) {
      var cc = text.charCodeAt(end - 1);
      if (cc === 32 || cc === 9 || cc === 10 || cc === 13 || cc === 0xfeff || cc === 0xa0) end--;
      else break;
    }
    var last = text.charAt(end - 1);
    if (last !== '}' && last !== ']') return null;
    var tries = 0;
    for (var i = end - 1; i >= 0 && tries < 300; i--) {
      var ch = text.charAt(i);
      if (ch !== '{' && ch !== '[') continue;
      tries++;
      var cand = text.slice(i, end);
      if (cand.length > 4 * 1024 * 1024) break;
      try {
        var v = parseJsonLossless(cand);
        if (v !== null && typeof v === 'object') return v;
      } catch (e) {}
    }
    return null;
  }

  /*
   * 统一分析响应原文，返回 { kind, json, html, tables }：
   * - 以 { / [ 开头 → JSON，探测数组 / 映射 / 单条记录
   * - 否则按 HTML 处理：解析 <table>，并从尾部提取拼接的 JSON（混合响应）
   *   · HTML 里已经拿到数据表时，尾部 JSON 只保留结构化数组 / 映射（过滤 context、COUNT 等协议噪音）
   *   · HTML 里没有数据表时，使用尾部 JSON 的表格（例如 HTML 只是表单壳、数据全在 JSON 里）
   */
  function analyzeText(text) {
    var res = { kind: 'json', json: null, html: null, tables: [] };
    if (typeof text !== 'string' || !text) return res;
    var i = 0;
    var n = text.length;
    while (i < n && i < 256) {
      var c = text.charCodeAt(i);
      if (c === 32 || c === 9 || c === 10 || c === 13 || c === 0xfeff || c === 0xa0) i++;
      else break;
    }
    var first = text.charAt(i);
    if (first === '{' || first === '[') {
      var json;
      try { json = parseJsonLossless(text); } catch (e) { return res; }
      if (json === null || typeof json !== 'object') return res;
      res.json = json;
      try { res.tables = detectTables(json); } catch (e) { res.tables = []; }
      return res;
    }

    var htmlTables = [];
    if (/<table[\s>]/i.test(text)) {
      try { htmlTables = extractHtmlTables(text); } catch (e) { htmlTables = []; }
    }
    var embedded = extractEmbeddedJson(text);
    var jsonTables = [];
    if (embedded) {
      try { jsonTables = detectTables(embedded); } catch (e) { jsonTables = []; }
    }
    var structured = jsonTables.filter(function (t) { return t.kind !== 'object'; });
    jsonTables = (htmlTables.length || structured.length) ? structured : jsonTables;
    var tables = jsonTables.concat(htmlTables).sort(function (a, b) { return b.score - a.score; }).slice(0, 12);
    if (!tables.length) return res;
    if (jsonTables.length) res.json = embedded;
    if (htmlTables.length) res.html = text;
    res.kind = htmlTables.length && jsonTables.length ? 'hybrid' : (htmlTables.length ? 'html' : 'json');
    res.tables = tables;
    return res;
  }

  /* 只保留表的元数据，供列表 / 下拉框使用（不携带完整数据行） */
  function slimTables(tables) {
    var out = [];
    for (var i = 0; i < (tables || []).length; i++) {
      var t = tables[i];
      out.push({ path: t.path, rows: t.rows, cols: t.cols, kind: t.kind, score: t.score, name: t.name || '' });
    }
    return out;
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

  /* 是否可能被 Excel / WPS 当成公式：= / @ 开头，或 + / - 开头但不是普通数字（如 -1+2、"=cmd|..."） */
  function formulaRisk(s) {
    if (!s) return false;
    var first = s.charAt(0);
    if (first === '=' || first === '@') return true;
    if (first === '+' || first === '-') {
      return !/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(s.trim());
    }
    return first === '\t' || first === '\r';
  }

  function csvCell(v, excelSafe) {
    if (v === null || v === undefined) return '';
    var s = typeof v === 'object' ? safeStringify(v) : String(v);
    if (excelSafe && formulaRisk(s)) s = "'" + s;
    if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  /* CSV 带 BOM，默认对可能被当成公式的内容加前导单引号（普通负数 / 正数保持不变） */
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

  function tsvCell(v, excelSafe) {
    if (v === null || v === undefined) return '';
    var s = typeof v === 'object' ? safeStringify(v) : String(v);
    if (excelSafe && formulaRisk(s)) s = "'" + s;
    return s.replace(/\t/g, ' ').replace(/\r\n|\r|\n/g, ' ');
  }

  /* TSV 可直接粘贴进 Excel 自动分列；制表符与换行会替换成空格；默认对公式风险内容加前导单引号 */
  function toTSV(columns, rows, opts) {
    var excelSafe = !opts || opts.excelSafe !== false;
    var lines = [columns.map(function (c) { return tsvCell(c, excelSafe); }).join('\t')];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i];
      var cells = new Array(r.length);
      for (var c = 0; c < r.length; c++) cells[c] = tsvCell(r[c], excelSafe);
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
    isMapObject: isMapObject,
    mapRows: mapRows,
    flattenRow: flattenRow,
    flattenRows: flattenRows,
    detectTables: detectTables,
    parseJsonLossless: parseJsonLossless,
    parseNestedJson: parseNestedJson,
    flattenAllRows: flattenAllRows,
    MAX_FLATTEN_ROWS: MAX_FLATTEN_ROWS,
    extractHtmlTables: extractHtmlTables,
    extractEmbeddedJson: extractEmbeddedJson,
    analyzeText: analyzeText,
    slimTables: slimTables,
    toCSV: toCSV,
    toTSV: toTSV,
    tableToJSON: tableToJSON
  };
});