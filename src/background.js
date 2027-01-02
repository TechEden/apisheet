/*
 * ApiSheet · 后台 Service Worker
 * 更新图标角标；让工具栏图标默认打开浏览器右侧 Side Panel；
 * 用 IndexedDB 为「刷新不丢」保存当前标签页的捕获记录。
 */
function enableSidePanel() {
  try {
    if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
      var p = chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
      if (p && typeof p.catch === 'function') p.catch(function () {});
    }
  } catch (e) {}
}
/*
 * 扩展安装 / 更新 / 重载后，已经打开的标签页不会自动注入新的内容脚本，
 * 这里主动给所有 http(s) 标签页补注入一次（主世界钩子 + 隔离世界脚本），
 * 这样用户更新扩展后不用刷新页面，直接点页面里的查询也能捕获。
 */
function injectIntoTab(tab) {
  if (!tab || tab.id == null || !/^https?:/i.test(tab.url || '')) return Promise.resolve();
  if (!chrome.scripting || !chrome.scripting.executeScript) return Promise.resolve();
  var target = { tabId: tab.id, allFrames: true };
  return chrome.scripting.executeScript({ target: target, files: ['src/main-world.js'], world: 'MAIN' })
    .catch(function () {})
    .then(function () {
      return chrome.scripting.executeScript({ target: target, files: ['src/flatten.js', 'src/content.js'] });
    })
    .catch(function () {});
}

function injectIntoExistingTabs() {
  try {
    if (!chrome.scripting || !chrome.scripting.executeScript) return;
    chrome.tabs.query({}, function (tabs) {
      (tabs || []).forEach(function (tab) { injectIntoTab(tab); });
    });
  } catch (e) {}
}

chrome.runtime.onInstalled.addListener(function () {
  enableSidePanel();
  injectIntoExistingTabs();
});
chrome.runtime.onStartup.addListener(function () {
  enableSidePanel();
  injectIntoExistingTabs();
});
enableSidePanel();

/* ---------------- IndexedDB ---------------- */
var DB_NAME = 'jc-session';
var STORE = 'entries';
var dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise(function (resolve, reject) {
    try {
      var req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(STORE)) {
          var store = db.createObjectStore(STORE, { keyPath: 'key' });
          store.createIndex('tabId', 'tabId', { unique: false });
        }
      };
      req.onsuccess = function () {
        var db = req.result;
        db.onversionchange = function () {
          try { db.close(); } catch (e) {}
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = function () {
        dbPromise = null;
        reject(req.error);
      };
    } catch (e) {
      dbPromise = null;
      reject(e);
    }
  });
  return dbPromise;
}

function txDone(tx) {
  return new Promise(function (resolve, reject) {
    tx.oncomplete = function () { resolve(); };
    tx.onerror = function () { reject(tx.error); };
    tx.onabort = function () { reject(tx.error); };
  });
}

async function persistPut(tabId, origin, entry) {
  if (tabId == null || !entry || !entry.id) return;
  var db = await openDb();
  var tx = db.transaction(STORE, 'readwrite');
  tx.objectStore(STORE).put({
    key: tabId + ':' + entry.id,
    tabId: tabId,
    origin: String(origin || ''),
    time: Number(entry.time) || Date.now(),
    entry: entry
  });
  await txDone(tx);
}

async function persistDel(tabId, id) {
  if (tabId == null || !id) return;
  var db = await openDb();
  var tx = db.transaction(STORE, 'readwrite');
  tx.objectStore(STORE).delete(tabId + ':' + id);
  await txDone(tx);
}

async function persistGet(tabId, origin) {
  if (tabId == null) return [];
  var db = await openDb();
  return new Promise(function (resolve, reject) {
    var out = [];
    var tx = db.transaction(STORE, 'readonly');
    var idx = tx.objectStore(STORE).index('tabId');
    var req = idx.openCursor(IDBKeyRange.only(tabId));
    req.onsuccess = function () {
      var cur = req.result;
      if (!cur) { resolve(out); return; }
      var rec = cur.value;
      if (rec && (!origin || rec.origin === origin)) out.push(rec.entry);
      cur.continue();
    };
    req.onerror = function () { reject(req.error); };
  });
}

async function persistClear(tabId, origin) {
  if (tabId == null) return;
  var db = await openDb();
  var tx = db.transaction(STORE, 'readwrite');
  var store = tx.objectStore(STORE);
  if (origin) {
    var idx = store.index('tabId');
    var req = idx.openCursor(IDBKeyRange.only(tabId));
    req.onsuccess = function () {
      var cur = req.result;
      if (!cur) return;
      if (cur.value && cur.value.origin === origin) cur.delete();
      cur.continue();
    };
  } else {
    var req2 = store.index('tabId').openKeyCursor(IDBKeyRange.only(tabId));
    req2.onsuccess = function () {
      var cur = req2.result;
      if (!cur) return;
      store.delete(cur.primaryKey);
      cur.continue();
    };
  }
  await txDone(tx);
}

function clearTab(tabId) {
  persistClear(tabId, null).catch(function () {});
}

chrome.tabs.onRemoved.addListener(function (tabId) {
  clearTab(tabId);
});

chrome.tabs.onUpdated.addListener(function (tabId, changeInfo) {
  // 刷新（URL 不变）时保留；导航到新地址时清掉旧页面数据
  if (changeInfo && changeInfo.url) clearTab(tabId);
});

/* ---------------- 消息 ---------------- */
chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (!msg || typeof msg.type !== 'string') return;

  if (msg.type === 'JC_BADGE') {
    var tab = sender && sender.tab;
    if (!tab || tab.id == null) return;
    var n = Number(msg.count) || 0;
    var text = n <= 0 ? '' : n > 99 ? '99+' : String(n);
    try {
      chrome.action.setBadgeText({ tabId: tab.id, text: text });
      if (n > 0) {
        chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: '#2f6f4f' });
        if (chrome.action.setBadgeTextColor) {
          chrome.action.setBadgeTextColor({ tabId: tab.id, color: '#ffffff' });
        }
      }
    } catch (e) {}
    return;
  }

  /* iframe 子 frame 的捕获：经后台中继给该标签页顶层 frame 的内容脚本（不经过页面 window.postMessage） */
  if (msg.type === 'JC_FRAME_CAPTURE') {
    var relayTab = sender && sender.tab;
    if (!relayTab || relayTab.id == null) return;
    try {
      var p = chrome.tabs.sendMessage(relayTab.id, {
        type: 'JC_FRAME_CAPTURE',
        captureType: msg.captureType,
        payload: msg.payload,
        frameUrl: msg.frameUrl || ''
      }, { frameId: 0 }, function () { void chrome.runtime.lastError; });
      if (p && typeof p.catch === 'function') p.catch(function () {});
    } catch (e) {}
    return;
  }

  var tabId = sender && sender.tab && sender.tab.id != null ? sender.tab.id : null;

  if (msg.type === 'JC_PERSIST_PUT') {
    if (tabId == null) { sendResponse({ ok: false }); return; }
    persistPut(tabId, msg.origin, msg.entry).then(function () {
      sendResponse({ ok: true });
    }, function () {
      sendResponse({ ok: false });
    });
    return true;
  }
  if (msg.type === 'JC_PERSIST_DEL') {
    if (tabId == null) { sendResponse({ ok: false }); return; }
    persistDel(tabId, msg.id).then(function () {
      sendResponse({ ok: true });
    }, function () {
      sendResponse({ ok: false });
    });
    return true;
  }
  if (msg.type === 'JC_PERSIST_CLEAR') {
    if (tabId == null) { sendResponse({ ok: false }); return; }
    persistClear(tabId, msg.origin || null).then(function () {
      sendResponse({ ok: true });
    }, function () {
      sendResponse({ ok: false });
    });
    return true;
  }
  if (msg.type === 'JC_PERSIST_GET') {
    if (tabId == null) { sendResponse({ entries: [] }); return; }
    persistGet(tabId, msg.origin).then(function (list) {
      sendResponse({ entries: list });
    }, function () {
      sendResponse({ entries: [] });
    });
    return true;
  }
});
