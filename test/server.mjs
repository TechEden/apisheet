/*
 * ApiSheet · 本地测试服务器（纯 Node，无依赖）
 * 用法：node server.mjs [port]  然后访问 http://127.0.0.1:<port>/test.html
 */
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

const FIXTURES = {
  '/api/orders.json': 'orders.json',
  '/api/users.json': 'users.json',
  '/api/shops.json': 'shops.json',
  '/api/config.json': 'config.json',
  '/api/tags.json': 'tags.json',
  '/api/ping.json': 'ping.json',
  '/api/error.json': 'error.json',
  '/api/empty.json': 'empty.json',
  '/api/empty-cols.json': 'empty-cols.json',
  '/api/map-data.json': 'map-data.json',
  '/api/table.html': 'table.html',
  '/api/hybrid-table.html': 'hybrid-table.html',
  '/api/hybrid-detail.html': 'hybrid-detail.html'
};

export function startServer(port = 0) {
  let flakyPage2Failures = 1;
  const htmlTable = (title, rows) => '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>' + title + '</title></head><body>' +
    '<table id="cust"><thead><tr><th>客户名称</th><th>状态</th><th>金额</th><th>地区</th></tr></thead><tbody>' +
    rows.join('') + '</tbody></table></body></html>';
  const custRow = (k) => '<tr><td>客户 ' + String(k).padStart(2, '0') + '</td><td>' + (k % 2 === 0 ? '停用' : '正常') + '</td><td>' + (k * 100) + '</td><td>北京</td></tr>';
  const server = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url, 'http://127.0.0.1');
      const p = u.pathname;

      if (p === '/' || p === '/test.html') {
        const html = await readFile(join(here, 'test-page.html'));
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }

      if (p === '/test-parsing.html') {
        const html = await readFile(join(here, 'test-page-parsing.html'));
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }

      /* iframe 测试页：?frame= 指定要嵌入的地址（可指向另一个端口的 server，用于跨域 iframe 测试） */
      if (p === '/test-iframe.html') {
        const frameSrc = u.searchParams.get('frame') || '/test-frame.html';
        const html = '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>ApiSheet · iframe 测试页</title></head>' +
          '<body><h1>iframe 测试页</h1><p>业务页面在下面的 iframe 里，由 iframe 发出接口请求。</p>' +
          '<iframe id="biz" src="' + frameSrc.replace(/"/g, '&quot;') + '" width="640" height="320"></iframe></body></html>';
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }

      if (p === '/test-frame.html') {
        const html = await readFile(join(here, 'test-frame.html'));
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }

      if (p === '/api/echo' && req.method === 'POST') {
        let body = '';
        for await (const chunk of req) body += chunk;
        let parsed = null;
        try {
          parsed = JSON.parse(body || '{}');
        } catch (e) {}
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: true, received: parsed, time: new Date().toISOString() }));
        return;
      }

      if (p === '/test-v16.html') {
        const html = await readFile(join(here, 'test-page-v16.html'));
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(html);
        return;
      }

      if (p === '/api/bigint.json') {
        // 原始文本返回：订单号超过 2^53，验证大整数保真
        const raw = '{"data":{"list":[{"orderNo":1234567890123456789,"name":"大整数订单","amount":99.5,"safe":42},{"orderNo":9007199254740993,"name":"边界订单","amount":12,"safe":7}]}}';
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(raw);
        return;
      }

      if (p === '/api/paged.json') {
        const page = Math.max(1, Number(u.searchParams.get('page') || 1));
        const size = Math.max(1, Number(u.searchParams.get('size') || 5));
        const total = 23;
        const start = (page - 1) * size;
        const list = [];
        for (let i = start; i < Math.min(total, start + size); i++) {
          list.push({ id: i + 1, name: '分页商品 ' + String(i + 1).padStart(2, '0'), amount: (i + 1) * 10.5, createdAt: '2026-12-' + String((i % 28) + 1).padStart(2, '0') });
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ code: 0, data: { list, total, page, size } }));
        return;
      }

      /* 支持自定义每页数量的接口：GET query 传 size，POST 表单传 pageSize */
      if (p === '/api/sized.json') {
        const page = Math.max(1, Number(u.searchParams.get('page') || 1));
        const size = Math.max(1, Number(u.searchParams.get('size') || 3));
        const total = 25;
        const start = (page - 1) * size;
        const list = [];
        for (let i = start; i < Math.min(total, start + size); i++) {
          list.push({ id: i + 1, name: '条目 ' + String(i + 1).padStart(2, '0') });
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ code: 0, data: { list, total, page, size } }));
        return;
      }

      if (p === '/api/sized-form' && req.method === 'POST') {
        let raw = '';
        for await (const chunk of req) raw += chunk;
        const sp = new URLSearchParams(raw);
        const page = Math.max(1, Number(sp.get('page') || 1));
        const size = Math.max(1, Number(sp.get('pageSize') || 4));
        const total = 25;
        const start = (page - 1) * size;
        const list = [];
        for (let i = start; i < Math.min(total, start + size); i++) {
          list.push({ id: i + 1, name: '表单条目 ' + String(i + 1).padStart(2, '0') });
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ code: 0, data: { list, total, page, size } }));
        return;
      }

      if (p === '/api/cookie.json') {
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'set-cookie': 'jc_sid=httponly123; HttpOnly; Path=/'
        });
        res.end(JSON.stringify({ data: { list: [{ id: 1, name: '带 Cookie 的数据' }, { id: 2, name: '第二行' }] } }));
        return;
      }

      if (p === '/api/blob.json' || p === '/api/ab.json') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ data: { list: [{ id: 1, kind: p.includes('blob') ? 'blob' : 'arraybuffer' }, { id: 2, kind: 'ok' }] } }));
        return;
      }

      if (p === '/api/bodypage' && req.method === 'POST') {
        let body = '';
        for await (const chunk of req) body += chunk;
        let parsed = {};
        try { parsed = JSON.parse(body || '{}'); } catch (e) {}
        const page = Math.max(1, Number(parsed.page || 1));
        const size = Math.max(1, Number(parsed.size || 4));
        const total = 10;
        const start = (page - 1) * size;
        const list = [];
        for (let i = start; i < Math.min(total, start + size); i++) {
          list.push({ id: i + 1, title: '正文分页 ' + (i + 1) });
        }
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ code: 0, data: { list, total, page, size } }));
        return;
      }

      if (p === '/api/once.json') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify([{ id: 'once-1', label: '只请求一次' }]));
        return;
      }

      if (p === '/api/table.html') {
        const data = await readFile(join(here, 'fixtures', 'table.html'));
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(data);
        return;
      }

      /* HTML 表格分页（17 条，size 默认 5）：验证 HTML 响应翻页抓取 */
      if (p === '/api/paged.html') {
        const page = Math.max(1, Number(u.searchParams.get('page') || 1));
        const size = Math.max(1, Number(u.searchParams.get('size') || 5));
        const total = 17;
        const start = (page - 1) * size;
        const rows = [];
        for (let k = start + 1; k <= Math.min(total, start + size); k++) rows.push(custRow(k));
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(htmlTable('paged', rows));
        return;
      }

      /* HTML 片段 + 尾部 JSON 的混合响应（text/plain 嗅探）分页：7 条，size 默认 3 */
      if (p === '/api/paged-hybrid') {
        const page = Math.max(1, Number(u.searchParams.get('page') || 1));
        const size = Math.max(1, Number(u.searchParams.get('size') || 3));
        const total = 7;
        const start = (page - 1) * size;
        const rows = [];
        for (let k = start + 1; k <= Math.min(total, start + size); k++) rows.push(custRow(k));
        const part = '<__part_ab12>' + htmlTable('hybrid', rows) + '</__part_ab12>';
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
        res.end(part + '\n{"context":{"version":"1"},"COUNT":' + total + '}');
        return;
      }

      /* 第 2 页首次请求返回 500，重试后成功：验证重试机制（10 条，size 默认 4） */
      if (p === '/api/flaky.html') {
        const page = Math.max(1, Number(u.searchParams.get('page') || 1));
        const size = Math.max(1, Number(u.searchParams.get('size') || 4));
        if (page === 2 && flakyPage2Failures > 0) {
          flakyPage2Failures--;
          res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
          res.end('temporary error');
          return;
        }
        const total = 10;
        const start = (page - 1) * size;
        const rows = [];
        for (let k = start + 1; k <= Math.min(total, start + size); k++) rows.push(custRow(k));
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(htmlTable('flaky', rows));
        return;
      }

      /* 第 2 页总是 503：验证失败页跳过并继续抓取（9 条，size 默认 3） */
      if (p === '/api/paged-skip.html') {
        const page = Math.max(1, Number(u.searchParams.get('page') || 1));
        if (page === 2) {
          res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' });
          res.end('page unavailable');
          return;
        }
        const size = Math.max(1, Number(u.searchParams.get('size') || 3));
        const total = 9;
        const start = (page - 1) * size;
        const rows = [];
        for (let k = start + 1; k <= Math.min(total, start + size); k++) rows.push(custRow(k));
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(htmlTable('skip', rows));
        return;
      }

      /* 忽略 page 参数，永远返回同一页：验证整页签名判重（可勾选「重复页也继续」强制抓取） */
      if (p === '/api/stuck.html') {
        const rows = ['<tr><td>固定客户 A</td><td>正常</td><td>100</td><td>北京</td></tr>', '<tr><td>固定客户 B</td><td>正常</td><td>200</td><td>北京</td></tr>'];
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(htmlTable('stuck', rows));
        return;
      }

      /* 混合响应但 Content-Type 是 text/plain：验证按内容嗅探而不是只看响应头 */
      if (p === '/api/hybrid-plain') {
        const data = await readFile(join(here, 'fixtures', 'hybrid-table.html'));
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
        res.end(data);
        return;
      }

      if (FIXTURES[p]) {
        // ping 在首轮延迟返回，模拟慢接口
        if (p === '/api/ping.json' && (u.searchParams.get('round') || '').startsWith('init')) {
          await new Promise((r) => setTimeout(r, 700));
        }
        const data = await readFile(join(here, 'fixtures', FIXTURES[p]));
        const status = p === '/api/error.json' ? 404 : 200;
        const isHtml = p.endsWith('.html');
        res.writeHead(status, { 'content-type': (isHtml ? 'text/html' : 'application/json') + '; charset=utf-8' });
        res.end(data);
        return;
      }

      if (p === '/api/not-json') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><body>这不是 JSON，只是网页片段</body></html>');
        return;
      }

      if (p === '/api/plain.json') {
        // 不规范但常见的接口：text/plain 返回 JSON
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
        res.end(JSON.stringify([{ a: 1, b: 'x' }, { a: 2, b: 'y' }]));
        return;
      }

      res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'not found' }));
    } catch (e) {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('server error: ' + e.message);
    }
  });

  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      const actual = server.address().port;
      resolve({
        server,
        port: actual,
        url: 'http://127.0.0.1:' + actual,
        close: () => new Promise((r) => server.close(r))
      });
    });
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.argv[2] || 8787);
  const s = await startServer(port);
  console.log('测试服务器已启动：' + s.url + '/test.html');
}