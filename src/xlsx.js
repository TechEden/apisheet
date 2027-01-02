/*
 * ApiSheet · 迷你 XLSX 写出器
 * 零依赖：内置 CRC32 + ZIP(store / DEFLATE) + SpreadsheetML，生成真正的 .xlsx。
 * 支持多工作表、表头加粗底色、冻结首行、自动筛选、按内容估算列宽。
 * 同步：JCXlsx.buildWorkbook(sheets) -> Uint8Array
 * 异步压缩：await JCXlsx.buildWorkbookAsync(sheets) -> Uint8Array
 * 带截断统计：JCXlsx.buildWorkbookWithStats(sheets) / buildWorkbookWithStatsAsync -> { bytes, stats }
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.JCXlsx = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MAX_ROWS = 1048575; // 不含表头
  var MAX_COLS = 16384;
  var MAX_CELL_CHARS = 32767;

  var encoder = new TextEncoder();

  /* ---------- CRC32 ---------- */
  var CRC_TABLE = (function () {
    var t = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    var c = 0xffffffff;
    for (var i = 0; i < bytes.length; i++) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function concat(chunks) {
    var total = 0;
    for (var i = 0; i < chunks.length; i++) total += chunks[i].length;
    var out = new Uint8Array(total);
    var off = 0;
    for (var j = 0; j < chunks.length; j++) {
      out.set(chunks[j], off);
      off += chunks[j].length;
    }
    return out;
  }

  /* ---------- ZIP（store / DEFLATE） ---------- */
  function writeZip(entries) {
    var parts = [];
    var central = [];
    var offset = 0;
    var DOS_TIME = 0;
    var DOS_DATE = 0x21; // 1980-01-01

    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];
      var nameBytes = encoder.encode(entry.name);
      var data = entry.method === 8 ? entry.compressedData : entry.data;
      var crc = entry.crc;
      var size = entry.data.length;
      var compressedSize = data.length;
      var method = entry.method || 0;

      var local = new Uint8Array(30 + nameBytes.length);
      var dv = new DataView(local.buffer);
      dv.setUint32(0, 0x04034b50, true);
      dv.setUint16(4, 20, true);
      dv.setUint16(6, 0x0800, true); // UTF-8 文件名
      dv.setUint16(8, method, true);
      dv.setUint16(10, DOS_TIME, true);
      dv.setUint16(12, DOS_DATE, true);
      dv.setUint32(14, crc, true);
      dv.setUint32(18, compressedSize, true);
      dv.setUint32(22, size, true);
      dv.setUint16(26, nameBytes.length, true);
      dv.setUint16(28, 0, true);
      local.set(nameBytes, 30);
      parts.push(local, data);

      var cd = new Uint8Array(46 + nameBytes.length);
      var cv = new DataView(cd.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, method, true);
      cv.setUint16(12, DOS_TIME, true);
      cv.setUint16(14, DOS_DATE, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, compressedSize, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      cd.set(nameBytes, 46);
      central.push(cd);

      offset += local.length + data.length;
    }

    var cdSize = 0;
    for (var c = 0; c < central.length; c++) cdSize += central[c].length;

    var end = new Uint8Array(22);
    var ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, central.length, true);
    ev.setUint16(10, central.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    return concat(parts.concat(central, [end]));
  }

  function zipStore(files) {
    return writeZip(files.map(function (f) {
      return { name: f.name, data: f.data, crc: crc32(f.data), method: 0, compressedData: null };
    }));
  }

  async function deflateRaw(bytes) {
    if (typeof CompressionStream !== 'function' || typeof Blob !== 'function' || typeof Response !== 'function') {
      throw new Error('CompressionStream unavailable');
    }
    var stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
    var buffer = await new Response(stream).arrayBuffer();
    return new Uint8Array(buffer);
  }

  /* 有原生 deflate-raw 时压缩；不支持或压缩后更大时自动回退 store */
  async function zipCompressed(files) {
    var entries = [];
    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      var entry = { name: f.name, data: f.data, crc: crc32(f.data), method: 0, compressedData: null };
      try {
        var compressed = await deflateRaw(f.data);
        if (compressed.length < f.data.length) {
          entry.method = 8;
          entry.compressedData = compressed;
        }
      } catch (e) {}
      entries.push(entry);
    }
    return writeZip(entries);
  }

  /* ---------- XML 工具 ---------- */
  function esc(s) {
    return String(s)
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function colName(index) {
    var n = index + 1;
    var s = '';
    while (n > 0) {
      var rem = (n - 1) % 26;
      s = String.fromCharCode(65 + rem) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }

  function displayWidth(v) {
    var s = typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v);
    var w = 0;
    for (var i = 0; i < s.length && i < 120; i++) {
      w += s.charCodeAt(i) > 0x2e80 ? 2 : 1;
    }
    return w;
  }

  function sanitizeSheetName(name, used) {
    var s = String(name == null ? '' : name)
      .replace(/[\[\]:*?\/\\]/g, '_')
      .replace(/\s+/g, ' ')
      .trim();
    s = s.replace(/^'+|'+$/g, '');
    if (!s) s = 'Sheet';
    s = s.slice(0, 31);
    var base = s;
    var candidate = s;
    var i = 2;
    while (used && used[candidate.toLowerCase()]) {
      var suffix = ' (' + i + ')';
      candidate = base.slice(0, 31 - suffix.length) + suffix;
      i++;
    }
    if (used) used[candidate.toLowerCase()] = true;
    return candidate;
  }

  function suggestSheetName(url) {
    try {
      var u = new URL(url);
      var segs = u.pathname.split('/').filter(Boolean);
      var last = segs.length ? segs[segs.length - 1] : '';
      last = last.replace(/\.[a-zA-Z0-9]{1,6}$/, '');
      if (last) {
        try {
          last = decodeURIComponent(last);
        } catch (e) {}
      }
      if (!last) last = u.hostname.replace(/^www\./, '');
      return last || 'data';
    } catch (e) {
      return 'data';
    }
  }

  /* ---------- Sheet XML ---------- */
  function buildSheetXml(sheet) {
    var columns = sheet.columns || [];
    var rows = sheet.rows || [];
    var nCols = Math.min(columns.length, MAX_COLS);
    var nRows = Math.min(rows.length, MAX_ROWS);
    var cellsTruncated = 0;
    var widths = new Array(nCols);
    for (var c = 0; c < nCols; c++) widths[c] = displayWidth(columns[c]);
    // 先扫描数据估算列宽（只统计前 500 行，避免超大表拖慢导出）
    var widthSample = Math.min(nRows, 500);
    for (var wr = 0; wr < widthSample; wr++) {
      var wrow = rows[wr] || [];
      var wlen = Math.min(wrow.length, nCols);
      for (var wc = 0; wc < wlen; wc++) {
        var wv = wrow[wc];
        if (wv === null || wv === undefined || wv === '') continue;
        var ww = typeof wv === 'object' ? JSON.stringify(wv).length : String(wv).length;
        if (typeof wv === 'string') ww = displayWidth(wv);
        if (ww > widths[wc]) widths[wc] = ww;
      }
    }

    var xml = [];
    xml.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>');
    xml.push('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">');
    xml.push('<sheetViews><sheetView workbookViewId="0">');
    xml.push('<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>');
    xml.push('</sheetView></sheetViews>');

    if (nCols > 0) {
      xml.push('<cols>');
      for (var c2 = 0; c2 < nCols; c2++) {
        xml.push('<col min="' + (c2 + 1) + '" max="' + (c2 + 1) + '" width="' + Math.min(Math.max(widths[c2] * 0.9 + 2, 8), 48).toFixed(1) + '" customWidth="1"/>');
      }
      xml.push('</cols>');
    }

    xml.push('<sheetData>');

    // 表头
    if (nCols > 0) {
      xml.push('<row r="1" ht="22" customHeight="1">');
      for (var h = 0; h < nCols; h++) {
        xml.push('<c r="' + colName(h) + '1" s="1" t="inlineStr"><is><t xml:space="preserve">' + esc(String(columns[h])) + '</t></is></c>');
      }
      xml.push('</row>');
    }

    // 数据行
    for (var r = 0; r < nRows; r++) {
      var row = rows[r] || [];
      var rowNum = r + 2;
      var line = ['<row r="' + rowNum + '" ht="18" customHeight="1">'];
      var cellCount = Math.min(row.length, nCols);
      var parity = r % 2; // 0=首行数据(浅底)，1=次行(白底)，形成斑马纹
      for (var i = 0; i < cellCount; i++) {
        var v = row[i];
        var ref = colName(i) + rowNum;
        var style;
        if (typeof v === 'number' && isFinite(v)) {
          style = 4 + parity;
          line.push('<c r="' + ref + '" s="' + style + '"><v>' + v + '</v></c>');
        } else if (typeof v === 'boolean') {
          style = 6 + parity;
          line.push('<c r="' + ref + '" s="' + style + '" t="b"><v>' + (v ? 1 : 0) + '</v></c>');
        } else if (v === null || v === undefined || v === '') {
          style = 2 + parity;
          line.push('<c r="' + ref + '" s="' + style + '"/>');
        } else {
          style = 2 + parity;
          var s = typeof v === 'object' ? JSON.stringify(v) : String(v);
          if (typeof s !== 'string') s = '';
          if (s.length > MAX_CELL_CHARS) { s = s.slice(0, MAX_CELL_CHARS); cellsTruncated++; }
          line.push('<c r="' + ref + '" s="' + style + '" t="inlineStr"><is><t xml:space="preserve">' + esc(s) + '</t></is></c>');
        }
      }
      line.push('</row>');
      xml.push(line.join(''));
    }
    xml.push('</sheetData>');

    if (nCols > 0 && nRows > 0) {
      xml.push('<autoFilter ref="A1:' + colName(nCols - 1) + (nRows + 1) + '"/>');
    }
    xml.push('</worksheet>');
    return {
      xml: xml.join(''),
      stats: {
        rowsTotal: rows.length,
        rowsWritten: nRows,
        colsTotal: columns.length,
        colsWritten: nCols,
        cellsTruncated: cellsTruncated
      }
    };
  }

  /* ---------- 其它 XML ---------- */
  function buildStylesXml() {
    return [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
      '<fonts count="2">',
      '<font><sz val="9"/><color rgb="FF1B1E1A"/><name val="Microsoft YaHei"/><family val="2"/></font>',
      '<font><b/><sz val="9"/><color rgb="FFFFFFFF"/><name val="Microsoft YaHei"/><family val="2"/></font>',
      '</fonts>',
      '<fills count="4">',
      '<fill><patternFill patternType="none"/></fill>',
      '<fill><patternFill patternType="gray125"/></fill>',
      '<fill><patternFill patternType="solid"><fgColor rgb="FF2F6F4F"/><bgColor indexed="64"/></patternFill></fill>',
      '<fill><patternFill patternType="solid"><fgColor rgb="FFF4F7F4"/><bgColor indexed="64"/></patternFill></fill>',
      '</fills>',
      '<borders count="3">',
      '<border><left/><right/><top/><bottom/><diagonal/></border>',
      '<border><left/><right style="thin"><color rgb="FFD9E2DC"/></right><top/><bottom style="thin"><color rgb="FFD9E2DC"/></bottom><diagonal/></border>',
      '<border><left/><right/><top/><bottom style="medium"><color rgb="FF255A40"/></bottom><diagonal/></border>',
      '</borders>',
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>',
      '<cellXfs count="8">',
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="center"/></xf>',
      '<xf numFmtId="0" fontId="1" fillId="2" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>',
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>',
      '<xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="left" vertical="center"/></xf>',
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>',
      '<xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>',
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>',
      '<xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>',
      '</cellXfs>',
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>',
      '</styleSheet>'
    ].join('');
  }

  function buildWorkbookXml(sheetNames) {
    var parts = [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
      '<bookViews><workbookView activeTab="0"/></bookViews>',
      '<sheets>'
    ];
    for (var i = 0; i < sheetNames.length; i++) {
      parts.push('<sheet name="' + esc(sheetNames[i]) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>');
    }
    parts.push('</sheets></workbook>');
    return parts.join('');
  }

  function buildWorkbookRels(count) {
    var parts = [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    ];
    for (var i = 0; i < count; i++) {
      parts.push('<Relationship Id="rId' + (i + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>');
    }
    parts.push('<Relationship Id="rId' + (count + 1) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>');
    parts.push('</Relationships>');
    return parts.join('');
  }

  function buildContentTypes(count) {
    var parts = [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
      '<Default Extension="xml" ContentType="application/xml"/>',
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
    ];
    for (var i = 0; i < count; i++) {
      parts.push('<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>');
    }
    parts.push('</Types>');
    return parts.join('');
  }

  var ROOT_RELS = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
    '</Relationships>';

  /* ---------- 对外接口 ---------- */
  function buildWorkbookFiles(sheets) {
    if (!Array.isArray(sheets) || sheets.length === 0) throw new Error('没有可导出的工作表');
    var sheetsTotal = sheets.length;
    if (sheets.length > 255) sheets = sheets.slice(0, 255);
    var stats = {
      sheetsTotal: sheetsTotal,
      sheetsWritten: sheets.length,
      rowsTotal: 0,
      rowsWritten: 0,
      colsTotal: 0,
      colsWritten: 0,
      colsTruncated: 0,
      cellsTruncated: 0
    };

    var used = Object.create(null);
    var names = [];
    for (var i = 0; i < sheets.length; i++) {
      names.push(sanitizeSheetName(sheets[i].name || 'Sheet' + (i + 1), used));
    }

    var files = [];
    files.push({ name: '[Content_Types].xml', data: encoder.encode(buildContentTypes(sheets.length)) });
    files.push({ name: '_rels/.rels', data: encoder.encode(ROOT_RELS) });
    files.push({ name: 'xl/workbook.xml', data: encoder.encode(buildWorkbookXml(names)) });
    files.push({ name: 'xl/_rels/workbook.xml.rels', data: encoder.encode(buildWorkbookRels(sheets.length)) });
    files.push({ name: 'xl/styles.xml', data: encoder.encode(buildStylesXml()) });
    for (var s = 0; s < sheets.length; s++) {
      var built = buildSheetXml(sheets[s]);
      stats.rowsTotal += built.stats.rowsTotal;
      stats.rowsWritten += built.stats.rowsWritten;
      stats.colsTotal += built.stats.colsTotal;
      stats.colsWritten += built.stats.colsWritten;
      if (built.stats.colsTotal > built.stats.colsWritten) stats.colsTruncated++;
      stats.cellsTruncated += built.stats.cellsTruncated;
      files.push({
        name: 'xl/worksheets/sheet' + (s + 1) + '.xml',
        data: encoder.encode(built.xml)
      });
    }
    return { files: files, stats: stats };
  }

  function buildWorkbook(sheets) {
    return zipStore(buildWorkbookFiles(sheets).files);
  }

  async function buildWorkbookAsync(sheets, opts) {
    var built = buildWorkbookFiles(sheets);
    if (opts && opts.compress === false) return zipStore(built.files);
    return zipCompressed(built.files);
  }

  /* 带截断统计的版本：返回 { bytes, stats }，供导出前提示是否超出 Excel 上限 */
  function buildWorkbookWithStats(sheets) {
    var built = buildWorkbookFiles(sheets);
    return { bytes: zipStore(built.files), stats: built.stats };
  }

  async function buildWorkbookWithStatsAsync(sheets, opts) {
    var built = buildWorkbookFiles(sheets);
    var bytes = (opts && opts.compress === false) ? zipStore(built.files) : await zipCompressed(built.files);
    return { bytes: bytes, stats: built.stats };
  }

  return {
    buildWorkbook: buildWorkbook,
    buildWorkbookAsync: buildWorkbookAsync,
    buildWorkbookWithStats: buildWorkbookWithStats,
    buildWorkbookWithStatsAsync: buildWorkbookWithStatsAsync,
    sanitizeSheetName: sanitizeSheetName,
    suggestSheetName: suggestSheetName,
    colName: colName,
    limits: { maxRows: MAX_ROWS, maxCols: MAX_COLS, maxCellChars: MAX_CELL_CHARS, maxSheets: 255 }
  };
});