/*
 * ApiSheet · 导出 Worker
 * 在独立线程生成并压缩 xlsx，避免大表导出时卡住弹窗；失败时 popup 会回退到主线程。
 */
importScripts('flatten.js', 'xlsx.js');

self.onmessage = async function (ev) {
  var data = ev.data || {};
  try {
    var built = await self.JCXlsx.buildWorkbookWithStatsAsync(data.sheets, { compress: data.compress !== false });
    var bytes = built.bytes;
    self.postMessage({ id: data.id, buffer: bytes.buffer, stats: built.stats }, [bytes.buffer]);
  } catch (e) {
    self.postMessage({ id: data.id, error: e && e.message ? e.message : String(e) });
  }
};