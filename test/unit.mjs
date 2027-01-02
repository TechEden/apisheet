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

/* 7. 分页参数识别（popup 内逻辑的纯函数等价验证由 e2e 覆盖） */
console.log(failed ? '\n有 ' + failed + ' 项失败' : '\n全部通过');
process.exit(failed ? 1 : 0);
