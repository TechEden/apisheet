/*
 * ApiSheet · 表格导入（粘贴 / CSV / TSV / XLSX 读取）
 * 零依赖：
 *   - parseDelimited(text, opts)    解析粘贴或 CSV / TSV 文本（支持引号、跨行单元格、自动识别分隔符）
 *   - parseXlsx(arrayBuffer)        读取 .xlsx（ZIP 中央目录 + DecompressionStream('deflate-raw') + 轻量 XML 提取）
 *   - decodeText(arrayBuffer)       UTF-8 / GBK 自动解码（Excel 中文版导出的 CSV 常见 GBK 编码）
 *   - tableFromRows(rows, hasHeader) 转成 { headers, rows }，表头去重 / 缺列补「列 A、列 B…」
 *   - colName(idx)                  0 -> A，25 -> Z，26 -> AA
 * 解析规则参考了 PapaParse（CSV 引号 / 分隔符）与 SheetJS（xlsx 工作簿结构）的公开文档，
 * 代码为本项目自写，不引入任何第三方库。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.JCSheetImport = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var DELIMS = ['\t', ',', ';', '|'];

  /* ---------- 列名 ---------- */
  function colName(idx) {
    var n = Number(idx) + 1;
    var s = '';
    while (n > 0) {
      var m = (n - 1) % 26;
      s = String.fromCharCode(65 + m) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s || 'A';
  }

  function colIndex(letters) {
    var s = String(letters || '').toUpperCase();
    var n = 0;
    for (var i = 0; i < s.length; i++) n = n * 26 + (s.charCodeAt(i) - 64);
    return n - 1;
  }

  /* ---------- 分隔符识别（制表符 / 逗号 / 分号 / 竖线） ---------- */
  function countDelim(line, d) {
    var n = 0;
    var inQ = false;
    for (var i = 0; i < line.length; i++) {
      var ch = line[i];
      if (ch === '"') {
        if (inQ && line[i + 1] === '"') i++;
        else inQ = !inQ;
      } else if (ch === d && !inQ) {
        n++;
      }
    }
    return n;
  }

  function sniffDelimiter(text) {
    var lines = String(text || '').split(/\r?\n/).filter(function (l) { return l.trim() !== ''; }).slice(0, 30);
    if (!lines.length) return '\t';
    var best = '';
    var bestScore = 0;
    DELIMS.forEach(function (d) {
      var hits = 0;
      var total = 0;
      var counts = [];
      lines.forEach(function (l) {
        var c = countDelim(l, d);
        if (c > 0) { hits++; total += c; counts.push(c); }
      });
      if (!hits) return;
      /* 出现分隔符的行占比越高、每行数量越一致、分隔符总数越多越可信 */
      var same = counts.filter(function (c) { return c === counts[0]; }).length;
      var score = (hits / lines.length) * 40 + (same / lines.length) * 30 + Math.min(total, 60);
      if (hits >= Math.max(1, Math.ceil(lines.length * 0.5)) && score > bestScore) {
        bestScore = score;
        best = d;
      }
    });
    return best || '\t';
  }

  /* ---------- 文本解析为二维数组 ---------- */
  function parseRows(text, delim) {
    var s = String(text == null ? '' : text);
    if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
    var raw = [];
    var row = [];
    var cell = '';
    var inQ = false;
    var i = 0;
    var n = s.length;
    while (i < n) {
      var ch = s[i];
      if (inQ) {
        if (ch === '"') {
          if (s[i + 1] === '"') { cell += '"'; i += 2; continue; }
          inQ = false; i++; continue;
        }
        cell += ch; i++; continue;
      }
      if (ch === '"' && cell === '') { inQ = true; i++; continue; }
      if (ch === delim) { row.push(cell); cell = ''; i++; continue; }
      if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && s[i + 1] === '\n') i++;
        row.push(cell); raw.push(row); row = []; cell = ''; i++; continue;
      }
      cell += ch; i++;
    }
    if (cell !== '' || row.length) { row.push(cell); raw.push(row); }

    /* 去首尾空白；整行为空的行直接丢掉（避免把空条件发出去） */
    var out = [];
    for (var r = 0; r < raw.length; r++) {
      var line = [];
      var hasVal = false;
      for (var c = 0; c < raw[r].length; c++) {
        var v = String(raw[r][c] == null ? '' : raw[r][c]).replace(/^[\s\u3000]+|[\s\u3000]+$/g, '');
        if (v !== '') hasVal = true;
        line.push(v);
      }
      if (hasVal) out.push(line);
    }
    return out;
  }

  function parseDelimited(text, opts) {
    var s = String(text == null ? '' : text);
    var delim = (opts && opts.delimiter) || sniffDelimiter(s);
    return { delimiter: delim, rows: parseRows(s, delim) };
  }

  /* ---------- 文本解码：UTF-8 / UTF-16 BOM / GBK 回退 ---------- */
  function decodeText(buf) {
    var u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    if (u8.length >= 3 && u8[0] === 0xef && u8[1] === 0xbb && u8[2] === 0xbf) {
      return new TextDecoder('utf-8').decode(u8.subarray(3));
    }
    if (u8.length >= 2 && u8[0] === 0xff && u8[1] === 0xfe) return new TextDecoder('utf-16le').decode(u8.subarray(2));
    if (u8.length >= 2 && u8[0] === 0xfe && u8[1] === 0xff) return new TextDecoder('utf-16be').decode(u8.subarray(2));
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(u8);
    } catch (e) {}
    try {
      return new TextDecoder('gbk').decode(u8);
    } catch (e2) {}
    return new TextDecoder('utf-8').decode(u8);
  }

  /* ---------- 二维数组 -> { headers, rows } ---------- */
  function tableFromRows(rows, hasHeader) {
    var src = [];
    for (var i = 0; i < (rows || []).length; i++) {
      var r = rows[i] || [];
      var hasVal = false;
      for (var j = 0; j < r.length; j++) {
        if (String(r[j] == null ? '' : r[j]) !== '') { hasVal = true; break; }
      }
      if (hasVal) src.push(r);
    }
    if (!src.length) return { headers: [], rows: [] };
    var width = 0;
    src.forEach(function (r) { if (r.length > width) width = r.length; });

    var headerRow = hasHeader ? src[0] : [];
    var data = hasHeader ? src.slice(1) : src;
    var used = Object.create(null);
    var headers = [];
    for (var c = 0; c < width; c++) {
      var h = String(headerRow[c] == null ? '' : headerRow[c]).trim();
      if (!h) h = colName(c);
      var base = h;
      var k = 2;
      while (used[h]) { h = base + '_' + (k++); }
      used[h] = true;
      headers.push(h);
    }
    var outRows = data.map(function (r) {
      var line = [];
      for (var ci = 0; ci < width; ci++) line.push(r[ci] == null ? '' : String(r[ci]));
      return line;
    });
    return { headers: headers, rows: outRows };
  }

  /* ---------- XML 小工具（只处理 Excel 生成的规整片段） ---------- */
  function decodeXml(s) {
    return String(s == null ? '' : s)
      .replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, function (m, g) {
        if (g === 'amp') return '&';
        if (g === 'lt') return '<';
        if (g === 'gt') return '>';
        if (g === 'quot') return '"';
        if (g === 'apos') return "'";
        var code = g[1] === 'x' ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10);
        if (!isFinite(code) || code < 0 || code > 0x10ffff) return '';
        try { return String.fromCodePoint(code); } catch (e) { return ''; }
      })
      /* Excel 会把控制字符写成 _x000D_ 这种形式 */
      .replace(/_x([0-9A-Fa-f]{4})_/g, function (m, h) { return String.fromCharCode(parseInt(h, 16)); });
  }

  function parseAttrs(s) {
    var o = {};
    var re = /([A-Za-z_][\w:.-]*)\s*=\s*"([^"]*)"/g;
    var m;
    while ((m = re.exec(String(s || '')))) o[m[1]] = decodeXml(m[2]);
    return o;
  }

  /* ---------- xlsx 各部件解析 ---------- */
  function parseWorkbookSheets(xml) {
    var out = [];
    var re = /<sheet\b([^>]*?)\/?>/g;
    var m;
    while ((m = re.exec(String(xml || '')))) {
      var a = parseAttrs(m[1]);
      out.push({ name: a.name || ('Sheet' + (out.length + 1)), rid: a['r:id'] || a.id || '' });
    }
    return out;
  }

  function parseRels(xml) {
    var map = {};
    var re = /<Relationship\b([^>]*?)\/?>/g;
    var m;
    while ((m = re.exec(String(xml || '')))) {
      var a = parseAttrs(m[1]);
      if (a.Id) map[a.Id] = a.Target || '';
    }
    return map;
  }

  function collectTextRuns(inner) {
    var clean = String(inner || '').replace(/<rPh\b[\s\S]*?<\/rPh>/g, '');
    var out = [];
    var re = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
    var m;
    while ((m = re.exec(clean))) out.push(decodeXml(m[1]));
    return out.join('');
  }

  function parseSharedStrings(xml) {
    var out = [];
    var re = /<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g;
    var m;
    while ((m = re.exec(String(xml || '')))) out.push(m[1] ? collectTextRuns(m[1]) : '');
    return out;
  }

  function parseStyles(xml) {
    var src = String(xml || '');
    var custom = {};
    var re = /<numFmt\b([^>]*?)\/?>/g;
    var m;
    while ((m = re.exec(src))) {
      var a = parseAttrs(m[1]);
      var id = parseInt(a.numFmtId, 10);
      if (isFinite(id)) custom[id] = a.formatCode || '';
    }
    var xfs = [];
    var blk = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(src);
    if (blk) {
      var xre = /<xf\b([^>]*?)(?:\/>|>[\s\S]*?<\/xf>)/g;
      var xm;
      while ((xm = xre.exec(blk[1]))) {
        var xa = parseAttrs(xm[1]);
        var nf = parseInt(xa.numFmtId || '0', 10);
        xfs.push(isFinite(nf) ? nf : 0);
      }
    }
    return { custom: custom, xfs: xfs };
  }

  /* 内置日期格式编号（含部分亚洲区日期格式） */
  var BUILTIN_DATE_IDS = {};
  [14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]
    .forEach(function (id) { BUILTIN_DATE_IDS[id] = true; });

  function isDateFormatCode(code) {
    if (!code) return false;
    var s = String(code).replace(/"[^"]*"/g, '').replace(/\\./g, '').replace(/\[[^\]]*\]/g, '');
    if (/general/i.test(s)) return false;
    return /[ymdhs]/i.test(s);
  }

  /* Excel 日期序列号 -> 文本（UTC 计算，避免时区偏差） */
  function serialToText(serial, is1904) {
    if (!isFinite(serial)) return '';
    var ms = Math.round(serial * 86400000);
    var epoch = Date.UTC(is1904 ? 1904 : 1899, is1904 ? 0 : 11, is1904 ? 1 : 30);
    var d = new Date(epoch + ms);
    function p(n) { return String(n).padStart(2, '0'); }
    var time = p(d.getUTCHours()) + ':' + p(d.getUTCMinutes()) + ':' + p(d.getUTCSeconds());
    var frac = serial - Math.floor(serial);
    var hasTime = Math.abs(frac) > 1e-9;
    if (serial < 1 && hasTime) return time;
    var date = d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate());
    return hasTime ? date + ' ' + time : date;
  }

  function numToText(num, raw) {
    if (!isFinite(num)) return String(raw == null ? '' : raw);
    var rawStr = String(raw == null ? '' : raw).trim();
    /* 超过 15 位的纯整数（订单号 / 手机号等）直接保留原始数字串，避免浮点丢精度 */
    if (/^-?\d+$/.test(rawStr) && rawStr.replace(/^-/, '').length > 15) return rawStr;
    return String(num);
  }

  /* 解析 worksheet：按单元格引用 A1 / AB12 定位列，支持共享字符串 / 内联字符串 / 布尔 / 公式缓存值 / 日期 */
  function parseSheet(xml, shared, styles, date1904) {
    var src = String(xml || '');
    var rowsOut = [];
    var rowRe = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
    var rm;
    var rowSeq = 0;
    var cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    while ((rm = rowRe.exec(src))) {
      var ra = parseAttrs(rm[1] || '');
      var rowIdx = ra.r ? Math.max(0, parseInt(ra.r, 10) - 1) : rowSeq;
      if (!isFinite(rowIdx)) rowIdx = rowSeq;
      rowSeq = rowIdx + 1;
      var inner = rm[2] || '';
      var row = [];
      var cm;
      var colSeq = 0;
      cellRe.lastIndex = 0;
      while ((cm = cellRe.exec(inner))) {
        var ca = parseAttrs(cm[1] || '');
        var col = colSeq;
        if (ca.r) {
          var letters = /^([A-Za-z]+)/.exec(ca.r);
          if (letters) col = colIndex(letters[1]);
        }
        if (col < 0) col = colSeq;
        colSeq = col + 1;
        var cinner = cm[2] || '';
        var t = ca.t || '';
        var val = '';
        if (t === 'inlineStr') {
          var isM = /<is\b[^>]*>([\s\S]*?)<\/is>/.exec(cinner);
          val = isM ? collectTextRuns(isM[1]) : collectTextRuns(cinner);
        } else {
          var vm = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(cinner);
          var raw = vm ? decodeXml(vm[1]) : '';
          if (t === 's') {
            var si = parseInt(raw, 10);
            val = isFinite(si) && shared && shared[si] != null ? shared[si] : '';
          } else if (t === 'b') {
            val = raw === '1' ? 'TRUE' : (raw === '0' ? 'FALSE' : raw);
          } else if (t === 'str' || t === 'e') {
            val = raw;
          } else if (raw === '') {
            val = '';
          } else {
            var styleIdx = parseInt(ca.s || '0', 10);
            var fmtId = 0;
            if (styles && isFinite(styleIdx) && styles.xfs[styleIdx] != null) fmtId = styles.xfs[styleIdx];
            var fmtCode = styles && styles.custom[fmtId];
            var isDate = !!(BUILTIN_DATE_IDS[fmtId] || (fmtCode && isDateFormatCode(fmtCode)));
            var num = Number(raw);
            if (isDate && isFinite(num)) val = serialToText(num, date1904);
            else if (isFinite(num)) val = numToText(num, raw);
            else val = raw;
          }
        }
        while (row.length < col) row.push('');
        row[col] = val;
      }
      while (rowsOut.length < rowIdx) rowsOut.push([]);
      rowsOut[rowIdx] = row;
    }
    /* 去空行、去每行尾部空单元格 */
    var out = [];
    for (var i = 0; i < rowsOut.length; i++) {
      var r = rowsOut[i] || [];
      var last = r.length - 1;
      while (last >= 0 && (r[last] === '' || r[last] == null)) last--;
      if (last < 0) continue;
      var line = [];
      for (var j = 0; j <= last; j++) line.push(r[j] == null ? '' : String(r[j]));
      out.push(line);
    }
    return out;
  }

  /* ---------- ZIP 读取 ---------- */
  function u16(b, o) { return b[o] | (b[o + 1] << 8); }
  function u32(b, o) { return ((b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0); }

  function readCentralDirectory(u8) {
    var eocd = -1;
    var min = Math.max(0, u8.length - 22 - 65535);
    for (var i = u8.length - 22; i >= min; i--) {
      if (u8[i] === 0x50 && u8[i + 1] === 0x4b && u8[i + 2] === 0x05 && u8[i + 3] === 0x06) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('不是有效的 xlsx / zip 文件');
    var total = u16(u8, eocd + 10);
    var cdOff = u32(u8, eocd + 16);
    if (total === 0xffff || cdOff === 0xffffffff) throw new Error('不支持 zip64 格式的 xlsx');
    var entries = [];
    var dec = new TextDecoder('utf-8');
    var p = cdOff;
    for (var k = 0; k < total; k++) {
      if (u32(u8, p) !== 0x02014b50) break;
      var method = u16(u8, p + 10);
      var compSize = u32(u8, p + 20);
      var nameLen = u16(u8, p + 28);
      var extraLen = u16(u8, p + 30);
      var commentLen = u16(u8, p + 32);
      var lho = u32(u8, p + 42);
      var name = dec.decode(u8.subarray(p + 46, p + 46 + nameLen)).replace(/\\/g, '/');
      entries.push({ name: name, method: method, compSize: compSize, offset: lho });
      p += 46 + nameLen + extraLen + commentLen;
    }
    return entries;
  }

  async function inflateRaw(u8) {
    if (typeof DecompressionStream !== 'function') throw new Error('当前浏览器不支持解压 xlsx（需要 DecompressionStream）');
    var stream = new Blob([u8]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    var ab = await new Response(stream).arrayBuffer();
    return new Uint8Array(ab);
  }

  async function readEntry(u8, ent) {
    if (!ent) throw new Error('缺少文件条目');
    var nlen = u16(u8, ent.offset + 26);
    var elen = u16(u8, ent.offset + 28);
    var start = ent.offset + 30 + nlen + elen;
    var raw = u8.subarray(start, start + ent.compSize);
    if (ent.method === 0) return raw;
    if (ent.method === 8) return await inflateRaw(raw);
    throw new Error('xlsx 内含不支持的压缩方式：' + ent.method);
  }

  function normalizePath(p) {
    var out = [];
    String(p || '').split('/').forEach(function (seg) {
      if (!seg || seg === '.') return;
      if (seg === '..') out.pop();
      else out.push(seg);
    });
    return out.join('/');
  }

  function resolveTarget(base, target) {
    var t = String(target || '');
    if (!t) return '';
    if (t.charAt(0) === '/') return normalizePath(t.slice(1));
    return normalizePath(base + t);
  }

  /* ---------- xlsx 主入口 ---------- */
  async function parseXlsx(buffer) {
    var u8 = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    if (u8.length < 22 || u8[0] !== 0x50 || u8[1] !== 0x4b) throw new Error('不是有效的 xlsx 文件');
    var entries = readCentralDirectory(u8);
    var byName = Object.create(null);
    entries.forEach(function (e) { byName[e.name] = e; });
    var wbEnt = byName['xl/workbook.xml'];
    if (!wbEnt) throw new Error('xlsx 里找不到 xl/workbook.xml，可能不是 Excel / WPS 生成的表格');
    var dec = new TextDecoder('utf-8');

    var wbXml = dec.decode(await readEntry(u8, wbEnt));
    var date1904 = /<workbookPr\b[^>]*date1904="(?:1|true)"/.test(wbXml);
    var sheets = parseWorkbookSheets(wbXml);
    var rels = {};
    if (byName['xl/_rels/workbook.xml.rels']) {
      rels = parseRels(dec.decode(await readEntry(u8, byName['xl/_rels/workbook.xml.rels'])));
    }
    var shared = [];
    if (byName['xl/sharedStrings.xml']) {
      shared = parseSharedStrings(dec.decode(await readEntry(u8, byName['xl/sharedStrings.xml'])));
    }
    var styles = { custom: {}, xfs: [] };
    if (byName['xl/styles.xml']) {
      styles = parseStyles(dec.decode(await readEntry(u8, byName['xl/styles.xml'])));
    }

    var out = [];
    for (var i = 0; i < sheets.length; i++) {
      var target = rels[sheets[i].rid] || '';
      var path = target ? resolveTarget('xl/', target) : '';
      var ent = path ? byName[path] : null;
      if (!ent) ent = byName['xl/worksheets/sheet' + (i + 1) + '.xml'] || null;
      if (!ent) continue;
      var sxml = dec.decode(await readEntry(u8, ent));
      out.push({ name: sheets[i].name, rows: parseSheet(sxml, shared, styles, date1904) });
    }
    if (!out.length) {
      var names = entries.map(function (e) { return e.name; })
        .filter(function (nm) { return /^xl\/worksheets\/sheet\d+\.xml$/.test(nm); })
        .sort();
      for (var j = 0; j < names.length; j++) {
        var sxml2 = dec.decode(await readEntry(u8, byName[names[j]]));
        out.push({ name: 'Sheet' + (j + 1), rows: parseSheet(sxml2, shared, styles, date1904) });
      }
    }
    if (!out.length) throw new Error('xlsx 里没有可读取的工作表');
    return { sheets: out };
  }

  return {
    colName: colName,
    colIndex: colIndex,
    sniffDelimiter: sniffDelimiter,
    parseDelimited: parseDelimited,
    decodeText: decodeText,
    tableFromRows: tableFromRows,
    parseXlsx: parseXlsx,
    _internal: {
      parseRows: parseRows,
      parseSheet: parseSheet,
      parseSharedStrings: parseSharedStrings,
      parseStyles: parseStyles,
      parseWorkbookSheets: parseWorkbookSheets,
      parseRels: parseRels,
      resolveTarget: resolveTarget,
      serialToText: serialToText,
      isDateFormatCode: isDateFormatCode,
      decodeXml: decodeXml
    }
  };
});
