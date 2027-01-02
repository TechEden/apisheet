/*
 * ApiSheet · 纯函数单元测试（Node，无浏览器依赖）
 * 覆盖：大整数保真、脱敏、cURL / fetch 生成、HAR 导出导入。
 * 用法：node test/unit.mjs
 */
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const FLAT = require(resolve(here, '../src/flatten.js'));
const SAN = require(resolve(here, '../src/sanitize.js'));
const PY = require(resolve(here, '../src/python.js'));
const HAR = require(resolve(here, '../src/har.js'));
const IMP = require(resolve(here, '../src/sheet-import.js'));
const XLSX = require(resolve(here, '../src/xlsx.js'));

let failed = 0;
function check(name, cond, detail = '') {
  console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (detail ? '  — ' + detail : ''));
  if (!cond) failed++;
}

/* 1. 大整数保真 */
const raw = '{"id":1234567890123456789,"safe":42,"neg":-9007199254740993,"str":"12345678901234567890","f":1.5,"arr":[9007199254740993,1]}';
const parsed = FLAT.parseJsonLossless(raw);
check('超过 2^53 的整数保持原样（转字符串）', parsed.id === '1234567890123456789', typeof parsed.id + ' ' + parsed.id);
check('负数大整数保真', parsed.neg === '-9007199254740993', parsed.neg);
check('字符串内数字不被改写', parsed.str === '12345678901234567890');
check('安全整数与小数保持数值类型', parsed.safe === 42 && parsed.f === 1.5 && parsed.arr[1] === 1);
check('数组内大整数保真', parsed.arr[0] === '9007199254740993', String(parsed.arr[0]));
check('普通 JSON 与原生 parse 一致', JSON.stringify(FLAT.parseJsonLossless('{"a":[1,2,{"b":true}]}')) === JSON.stringify(JSON.parse('{"a":[1,2,{"b":true}]}')));

/* 2. 脱敏 */
const req = {
  method: 'POST',
  url: 'https://api.example.com/orders?page=1&token=abc123&keyword=book',
  headers: {
    authorization: 'Bearer secret-token',
    Cookie: 'sid=xyz',
    'content-type': 'application/json',
    'x-test-header': 'apisheet',
    'x-api-key': 'k-123'
  },
  body: JSON.stringify({ hello: 'world', password: 'p@ss', nested: { access_token: 't' }, n: 42 }),
  bodyType: 'string'
};
const red = SAN.redactRequest(req);
check('URL query 中的 token 被脱敏、普通参数保留', !red.url.includes('abc123') && red.url.includes('page=1') && red.url.includes('keyword=book'), red.url);
check('敏感请求头被脱敏、普通头保留', red.headers.authorization.includes('REDACTED') && red.headers.Cookie.includes('REDACTED') && red.headers['x-api-key'].includes('REDACTED') && red.headers['x-test-header'] === 'apisheet', JSON.stringify(red.headers));
const redBody = JSON.parse(red.body);
check('JSON 体内敏感字段被脱敏、普通字段保留', redBody.hello === 'world' && redBody.password.includes('REDACTED') && redBody.nested.access_token.includes('REDACTED') && redBody.n === 42, red.body);
check('redactValue 不修改原对象', req.headers.authorization === 'Bearer secret-token');

/* 3. cURL / fetch */
const curl = PY.buildCurl(req);
check('cURL 含 URL / 方法 / 请求头 / 请求体', curl.includes("curl 'https://api.example.com/orders") && curl.includes('-X POST') && curl.includes("-H 'x-test-header: apisheet'") && curl.includes('--data-raw'), curl.split('\n').slice(0, 3).join(' | '));
const fetchCode = PY.buildFetch(req);
check('fetch 代码含 URL / 方法 / JSON body', fetchCode.includes('await fetch("https://api.example.com/orders') && fetchCode.includes('method: "POST"') && fetchCode.includes('JSON.stringify') && fetchCode.includes('credentials: "include"'), fetchCode.split('\n').slice(0, 4).join(' | '));
const curlRed = PY.buildCurl(SAN.redactRequest(req));
check('脱敏后的 cURL 不含原始凭据', !curlRed.includes('secret-token') && !curlRed.includes('sid=xyz') && !curlRed.includes('abc123'), curlRed.split('\n').slice(0, 2).join(' | '));

/* 4. HAR 导出 / 导入 */
const entry = {
  url: req.url,
  method: 'POST',
  status: 200,
  contentType: 'application/json; charset=utf-8',
  time: Date.parse('2026-12-30T10:00:00Z'),
  kind: 'json',
  json: { ok: true, list: [{ id: '1234567890123456789', name: 'A' }] },
  request: req
};
const har = HAR.build([entry], { redact: true, sanitize: SAN });
const harEntry = har.log.entries[0];
check('HAR 结构合法（log.version / entries）', har.log.version === '1.2' && har.log.entries.length === 1 && harEntry.request.method === 'POST');
check('HAR 请求头与响应内容完整', harEntry.request.headers.some((h) => h.name === 'x-test-header' && h.value === 'apisheet') && JSON.parse(harEntry.response.content.text).ok === true);
check('HAR 导出脱敏生效', !JSON.stringify(har).includes('secret-token') && !JSON.stringify(har).includes('abc123'), harEntry.request.url);
const back = HAR.parse(JSON.stringify(har));
check('HAR 可重新导入并解析出请求与响应', back.length === 1 && back[0].url.includes('/orders') && back[0].kind === 'json' && FLAT.parseJsonLossless(back[0].text).ok === true);
check('HAR 导入后仍可探测到数据表', FLAT.detectTables(FLAT.parseJsonLossless(back[0].text)).some((t) => t.path === 'list' && t.rows === 1));

/* 5. 键值映射 JSON（{ id: { ... } }）与尾部拼接 JSON */
const mapJson = {
  context: { x_resultcode: '0', version: '0' },
  data: {
    'demo-01': { id: 'demo-01', text: 'A', value: 'CERT-1', order: '1' },
    'demo-02': { id: 'demo-02', text: 'B', value: 'CERT-2', order: '3' },
    'demo-03': { id: 'demo-03', text: 'C', value: 'CERT-3', order: '0' }
  }
};
const mapTables = FLAT.detectTables(mapJson);
check('键值映射自动识别为 data 表（3 行）', mapTables[0].path === 'data' && mapTables[0].rows === 3 && mapTables[0].kind === 'map', JSON.stringify(mapTables[0]));
const mapFlat = FLAT.flattenRows(FLAT.rowsAt(mapJson, 'data'));
check('映射展开后包含 _key 列与对象字段', mapFlat.columns[0] === '_key' && mapFlat.columns.includes('text') && mapFlat.rows[0][0] === 'demo-01', mapFlat.columns.slice(0, 4).join(','));
check('普通包装对象（context / data）不会被误判为映射', FLAT.detectTables({ context: { a: 1, b: 2 }, data: { c: 3 } }).every((t) => t.kind !== 'map'));
const single = FLAT.detectTables({ code: 0, msg: 'ok', data: { NAME: 'X', CODE: '1', CITY: '北京' } });
check('无数组的单条记录优先取字段最多的子对象 data', single[0].path === 'data' && single[0].rows === 1 && single[0].kind === 'object', JSON.stringify(single[0]));

const hybrid = '<__part_x> <div>html</div> </__part_x>\n{"context":{"version":"0"},"data":{"list":[{"id":1,"name":"A"},{"id":2,"name":"B"}]}}';
const embedded = FLAT.extractEmbeddedJson(hybrid);
check('可从 HTML 片段尾部提取拼接的 JSON', embedded && embedded.data && embedded.data.list.length === 2, JSON.stringify(embedded));
check('纯 JSON 文本不会被误判为尾部拼接', FLAT.extractEmbeddedJson('{"a":1}').a === 1 && FLAT.extractEmbeddedJson('<div>no json</div>') === null);
const analyzed = FLAT.analyzeText('{"data":{"list":[{"id":1}]}}');
check('analyzeText 解析 JSON 并探测到 list 表', analyzed.kind === 'json' && analyzed.tables.some((t) => t.path === 'data.list'), JSON.stringify(analyzed.tables));
const slim = FLAT.slimTables(mapTables);
check('slimTables 只保留元数据', slim[0].path === 'data' && slim[0].rows === 3 && slim[0].data === undefined && slim[0].columns === undefined);

/* 6. 单元格嵌套 JSON 下钻识别 */
const nestedObj = FLAT.parseNestedJson('{"owner":{"name":"张三"},"items":[{"sku":"S1"}]}');
check('字符串形式的 JSON 对象可识别为下钻值', nestedObj && nestedObj.owner.name === '张三' && Array.isArray(nestedObj.items), JSON.stringify(nestedObj));
const nestedArr = FLAT.parseNestedJson('["重点", "续约"]');
check('字符串形式的 JSON 数组可识别为下钻值', Array.isArray(nestedArr) && nestedArr[1] === '续约', JSON.stringify(nestedArr));
check('普通文本 / 数字 / 空值不会误判为 JSON', FLAT.parseNestedJson('普通文本') === null && FLAT.parseNestedJson('123') === null && FLAT.parseNestedJson('') === null && FLAT.parseNestedJson(null) === null && FLAT.parseNestedJson(42) === null);
check('残缺 JSON 字符串不会误判', FLAT.parseNestedJson('{"a":1') === null && FLAT.parseNestedJson('[1,2') === null && FLAT.parseNestedJson('{不是 JSON}') === null);
check('已是对象 / 数组的值原样返回', FLAT.parseNestedJson({ a: 1 }).a === 1 && FLAT.parseNestedJson([1, 2]).length === 2);
const nestedBig = FLAT.parseNestedJson('{"orderNo":1234567890123456789}');
check('下钻识别保留大整数字符串精度', nestedBig.orderNo === '1234567890123456789', String(nestedBig.orderNo));

/* 6.1 主表「全部展开」（flattenAllRows：类似 pandas json_normalize + explode） */
const faRows = [
  { id: 'C1', ext: { level: 'A', tags: ['重点', '续约'] }, detail: '{"owner":{"name":"张三"},"items":[{"sku":"S1","qty":2},{"sku":"S2","qty":1}]}', memo: 'x' },
  { id: 'C2', ext: { level: 'B', tags: ['新签'] }, detail: '{"owner":{"name":"李四"},"items":[{"sku":"S3","qty":5}]}', memo: 'y' }
];
const fa = FLAT.flattenAllRows(faRows);
check('全部展开：嵌套对象/JSON 字符串拆成点路径列，对象数组每项一行',
  fa.columns.join(',') === 'id,ext.level,ext.tags,detail.owner.name,detail.items.sku,detail.items.qty,memo' &&
  fa.rows.length === 3 && fa.rows[0][0] === 'C1' && fa.rows[0][3] === '张三' &&
  fa.rows[0][4] === 'S1' && fa.rows[1][4] === 'S2' && fa.rows[2][4] === 'S3',
  JSON.stringify(fa.columns) + ' rows=' + fa.rows.length);
check('全部展开：标量数组保留 JSON 文本不拆行', fa.rows[0][2] === '["重点","续约"]' && fa.rows[2][2] === '["新签"]', String(fa.rows[0][2]));
const faEmpty = FLAT.flattenAllRows([{ a: [], b: {}, c: null, d: [{ x: 1 }, {}] }]);
check('全部展开：空数组/空对象/空值占位且对象数组空项不丢行',
  faEmpty.rows.length === 2 && faEmpty.rows[0][0] === '[]' && faEmpty.rows[0][1] === '{}' &&
  faEmpty.rows[0][2] === '' && faEmpty.rows[0][3] === 1 && faEmpty.rows[1][3] === '',
  JSON.stringify(faEmpty));
const faBig = FLAT.flattenAllRows([{ n: '1234567890123456789' }]);
check('全部展开：大整数字符串保真', faBig.rows[0][0] === '1234567890123456789', String(faBig.rows[0][0]));
const faCap = FLAT.flattenAllRows([{ id: 1, list: [{ a: 1 }, { a: 2 }, { a: 3 }] }, { id: 2, list: [{ a: 4 }] }], { maxRows: 2 });
check('全部展开：超过行上限时截断并标记 truncated', faCap.rows.length === 2 && faCap.truncated === true && faCap.sourceRows === 2, JSON.stringify({ rows: faCap.rows.length, truncated: faCap.truncated }));

/* 6.2 从表格批量导入（粘贴 / CSV / XLSX 解析，1.16.0） */
const tsv = IMP.parseDelimited('svc\tregion\tlimitCount\r\nSVC-2002\t华东\t2\r\n\r\nSVC-3003\t"华,南"\t3\n');
check('粘贴 TSV：自动识别制表符、去掉空行、支持带引号与逗号的单元格',
  tsv.delimiter === '\t' && tsv.rows.length === 3 && tsv.rows[0].join(',') === 'svc,region,limitCount' &&
  tsv.rows[1].join(',') === 'SVC-2002,华东,2' && tsv.rows[2][1] === '华,南', JSON.stringify(tsv));
const csv = IMP.parseDelimited('\ufeffname,note\n"张,三","第一行\n第二行"\n"a""b",c\n');
check('粘贴 CSV：自动识别逗号、支持引号内逗号 / 换行 / 双引号转义、去 BOM',
  csv.delimiter === ',' && csv.rows.length === 3 && csv.rows[1][0] === '张,三' &&
  csv.rows[1][1] === '第一行\n第二行' && csv.rows[2][0] === 'a"b', JSON.stringify(csv.rows));
const semi = IMP.parseDelimited('a;b;c\n1;2;3');
check('分号分隔也能识别', semi.delimiter === ';' && semi.rows[1].join('|') === '1|2|3');
const oneCol = IMP.parseDelimited('SVC-1001\nSVC-2002\nSVC-3003\n');
check('只贴一列值：单列解析、保持顺序', oneCol.rows.length === 3 && oneCol.rows.every((r) => r.length === 1) && oneCol.rows[2][0] === 'SVC-3003');
const tbl = IMP.tableFromRows([['svc', '', 'svc', 'svc'], ['A', '1', 'x', 'y'], ['B', '2']], true);
check('tableFromRows：空表头补列名、重名表头加 _2 / _3、短行补空单元格',
  tbl.headers.join(',') === 'svc,B,svc_2,svc_3' && tbl.rows.length === 2 &&
  tbl.rows[1].join('|') === 'B|2||', JSON.stringify(tbl));
const tblNoHead = IMP.tableFromRows([['SVC-1', '华北'], ['SVC-2', '华东']], false);
check('tableFromRows：不把第一行当表头时表头为列 A / 列 B，所有行都是数据',
  tblNoHead.headers.join(',') === 'A,B' && tblNoHead.rows.length === 2 && tblNoHead.rows[0][0] === 'SVC-1');
check('decodeText：GBK 编码的中文 CSV 自动识别，UTF-8 正常解码',
  IMP.decodeText(Uint8Array.from([0xd6, 0xd0, 0xce, 0xc4])) === '中文' &&
  IMP.decodeText(new TextEncoder().encode('中文abc')) === '中文abc');
check('colName / colIndex 互转（A / Z / AA / AB）',
  IMP.colName(0) === 'A' && IMP.colName(25) === 'Z' && IMP.colName(26) === 'AA' && IMP.colName(27) === 'AB' &&
  IMP.colIndex('A') === 0 && IMP.colIndex('AA') === 26 && IMP.colIndex('AB') === 27);

const sheetXml = '<sheetData>' +
  '<row r="1"><c r="A1" t="inlineStr"><is><t>svc</t></is></c><c r="B1" t="s"><v>0</v></c><c r="D1" t="inlineStr"><is><t>date</t></is></c></row>' +
  '<row r="2"><c r="A2" t="s"><v>1</v></c><c r="C2" t="b"><v>1</v></c><c r="D2" s="1"><v>45292</v></c></row>' +
  '<row r="3"><c r="B3"><v>1234567890123456</v></c><c r="C3" t="inlineStr"><is><t>a &amp; b</t></is></c><c r="D3" s="2"><v>45292.5</v></c></row>' +
  '<row r="4"></row>' +
  '</sheetData>';
const styles = IMP._internal.parseStyles('<styleSheet><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts>' +
  '<cellXfs count="3"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/></cellXfs></styleSheet>');
const shared = IMP._internal.parseSharedStrings('<sst><si><t>区域</t></si><si><r><t>SVC-</t></r><r><t>2002</t></r></si></sst>');
const sheet = IMP._internal.parseSheet(sheetXml, shared, styles, false);
check('worksheet 解析：共享字符串（含富文本分段）/ 内联字符串 / 布尔 / 空单元格占位 / XML 实体 / 去掉空行',
  sheet.length === 3 && sheet[0].join('|') === 'svc|区域||date' &&
  sheet[1].join('|') === 'SVC-2002||TRUE|2024-01-01' && sheet[2].join('|') === '|1234567890123456|a & b|2024-01-01 12:00:00',
  JSON.stringify(sheet));
check('样式解析：内置日期格式（14）与自定义格式（yyyy-mm-dd）识别为日期，普通格式不误判',
  IMP._internal.isDateFormatCode('yyyy-mm-dd') && IMP._internal.isDateFormatCode('yyyy"年"m"月"d"日"') &&
  !IMP._internal.isDateFormatCode('0.00') && !IMP._internal.isDateFormatCode('General') &&
  IMP._internal.serialToText(45292, false) === '2024-01-01' && IMP._internal.serialToText(45292.5, false) === '2024-01-01 12:00:00' &&
  styles.xfs.join(',') === '0,14,164' && styles.custom[164] === 'yyyy-mm-dd');

/* XLSX 往返：内置写出器生成（deflate 压缩 与 store 不压缩两种），再解析回来 */
const sheetsIn = [
  { name: '查询条件', columns: ['svc', 'region', 'limitCount', 'flag'], rows: [['SVC-2002', '华东', 2, true], ['SVC-3003', '华南', 10.5, false], ['00123', '', 0, null]] },
  { name: '第二张', columns: ['a'], rows: [['x']] }
];
const xlsxBytes = await XLSX.buildWorkbookAsync(sheetsIn);
const parsedX = await IMP.parseXlsx(xlsxBytes);
check('XLSX 解析（deflate 压缩）：读取多个工作表、中文表头与内容、数值 / 布尔 / 空值、丢掉尾部空单元格',
  parsedX.sheets.length === 2 && parsedX.sheets[0].name === '查询条件' && parsedX.sheets[1].name === '第二张' &&
  parsedX.sheets[0].rows.length === 4 &&
  parsedX.sheets[0].rows[0].join('|') === 'svc|region|limitCount|flag' &&
  parsedX.sheets[0].rows[1].join('|') === 'SVC-2002|华东|2|TRUE' &&
  parsedX.sheets[0].rows[2].join('|') === 'SVC-3003|华南|10.5|FALSE' &&
  parsedX.sheets[0].rows[3].join('|') === '00123||0' && parsedX.sheets[1].rows[1][0] === 'x',
  JSON.stringify(parsedX).slice(0, 420));
const parsedStore = await IMP.parseXlsx(XLSX.buildWorkbook(sheetsIn));
check('XLSX 解析（store 不压缩）：结果一致，超过 15 位的整数保持原始数字串',
  parsedStore.sheets[0].rows.length === 4 && parsedStore.sheets[0].rows[1][2] === '2' &&
  (await IMP.parseXlsx(XLSX.buildWorkbook([{ name: 'S', columns: ['n'], rows: [[1234567890123456]] }]))).sheets[0].rows[1][0] === '1234567890123456');
let badXlsx = '';
try { await IMP.parseXlsx(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23])); } catch (e) { badXlsx = e.message; }
check('非 xlsx 文件给出明确错误', badXlsx.includes('不是有效的 xlsx'), badXlsx);

/* 6.3 导出安全与截断统计（本轮优化） */
const tsvSafe = FLAT.toTSV(['a', 'b', 'c', 'd'], [['=SUM(A1)', '-5.2', '+123', '@cmd'], ['-1+2', '普通', '+1+2', '=1']]).split('\n');
const tsvCells = tsvSafe[1].split('\t');
check('TSV 复制：公式风险内容加前导单引号，普通负数 / 正数保持原样',
  tsvCells[0] === "'=SUM(A1)" && tsvCells[1] === '-5.2' && tsvCells[2] === '+123' && tsvCells[3] === "'@cmd" &&
  tsvSafe[2].split('\t')[0] === "'-1+2" && tsvSafe[2].split('\t')[1] === '普通' &&
  tsvSafe[2].split('\t')[2] === "'+1+2" && tsvSafe[2].split('\t')[3] === "'=1",
  JSON.stringify(tsvSafe));
const csvSafe = FLAT.toCSV(['v'], [['=1+1'], ['-5'], ['-1+2'], ['@cmd']]);
check('CSV 导出：公式风险内容加前导单引号，普通负数保持数值',
  csvSafe.includes("'=1+1") && csvSafe.includes('\r\n-5\r\n') && csvSafe.includes("'-1+2") && csvSafe.includes("'@cmd"),
  JSON.stringify(csvSafe));
const harVer = HAR.build([{ url: 'https://x.example/a', method: 'GET', status: 200, kind: 'json', json: { a: 1 }, request: { method: 'GET', url: 'https://x.example/a', headers: {} } }], { version: '1.16.0' });
check('HAR creator 版本跟随传入版本（不再硬编码 1.15.0）', harVer.log.creator.version === '1.16.0', harVer.log.creator.version);
const manySheets = [];
for (let i = 0; i < 260; i++) manySheets.push({ name: 'S' + i, columns: ['a'], rows: [[i]] });
const manyBuilt = XLSX.buildWorkbookWithStats(manySheets);
check('XLSX 截断统计：超过 255 个工作表只导出前 255 个并计数',
  manyBuilt.stats.sheetsTotal === 260 && manyBuilt.stats.sheetsWritten === 255 && manyBuilt.stats.rowsWritten === 255 && manyBuilt.stats.cellsTruncated === 0,
  JSON.stringify(manyBuilt.stats));
const longBuilt = XLSX.buildWorkbookWithStats([{ name: 'L', columns: ['c'], rows: [['x'.repeat(33000)], ['ok']] }]);
const longParsed = await IMP.parseXlsx(longBuilt.bytes);
check('XLSX 截断统计：超过 32,767 字符的单元格截断并计数，读回长度为 32,767',
  longBuilt.stats.cellsTruncated === 1 && longBuilt.stats.rowsWritten === 2 && longParsed.sheets[0].rows[1][0].length === 32767,
  JSON.stringify({ stats: longBuilt.stats, len: longParsed.sheets[0].rows[1][0].length }));
const okBuilt = XLSX.buildWorkbookWithStats([{ name: 'OK', columns: ['c'], rows: [[1], [2]] }]);
check('XLSX 截断统计：正常数据无截断（供导出前提示判断）',
  okBuilt.stats.sheetsTotal === 1 && okBuilt.stats.sheetsWritten === 1 && okBuilt.stats.rowsTotal === 2 && okBuilt.stats.rowsWritten === 2 &&
  okBuilt.stats.colsTotal === 1 && okBuilt.stats.colsWritten === 1 && okBuilt.stats.colsTruncated === 0 && okBuilt.stats.cellsTruncated === 0,
  JSON.stringify(okBuilt.stats));

/* 7. 分页参数识别（popup 内逻辑的纯函数等价验证由 e2e 覆盖） */
console.log(failed ? '\n有 ' + failed + ' 项失败' : '\n全部通过');
process.exit(failed ? 1 : 0);
