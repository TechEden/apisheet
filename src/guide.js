/*
 * ApiSheet · 使用说明页脚本
 * 填版本号 + 目录高亮当前章节（纯本地，无网络请求）
 */
(function () {
  'use strict';

  try {
    var ver = chrome.runtime.getManifest().version;
    var el = document.getElementById('guideVersion');
    if (el && ver) el.textContent = 'v' + ver;
  } catch (e) {}

  var links = Array.prototype.slice.call(document.querySelectorAll('.g-toc a'));
  if (!links.length || typeof IntersectionObserver === 'undefined') return;

  var byId = {};
  var sections = [];
  links.forEach(function (a) {
    var id = (a.getAttribute('href') || '').replace(/^#/, '');
    var sec = id && document.getElementById(id);
    if (!sec) return;
    byId[id] = a;
    sections.push(sec);
  });

  var setActive = function (id) {
    links.forEach(function (a) {
      var on = a === byId[id];
      a.classList.toggle('active', on);
      if (on) {
        a.style.borderColor = 'var(--accent)';
        a.style.background = 'var(--accent-weak)';
        a.style.color = 'var(--accent-ink)';
      } else {
        a.style.borderColor = '';
        a.style.background = '';
        a.style.color = '';
      }
    });
  };

  var io = new IntersectionObserver(function (entries) {
    var visible = entries.filter(function (en) { return en.isIntersecting; });
    if (!visible.length) return;
    visible.sort(function (a, b) { return a.boundingClientRect.top - b.boundingClientRect.top; });
    setActive(visible[0].target.id);
  }, { rootMargin: '-70px 0px -65% 0px', threshold: 0 });

  sections.forEach(function (s) { io.observe(s); });
})();
