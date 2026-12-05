/**
 * 带 #锚点 进入长文（尤其游记）时：懒加载图撑开会把首次滚动顶偏。
 * 在 load / 正文图 load / 短时 ResizeObserver 后重贴目标标题。
 */
(function () {
  "use strict";

  function targetId() {
    var raw = location.hash || "";
    if (raw.length < 2) return "";
    try {
      return decodeURIComponent(raw.slice(1));
    } catch (e) {
      return raw.slice(1);
    }
  }

  function snap() {
    var id = targetId();
    if (!id) return;
    var el = document.getElementById(id);
    if (!el || typeof el.scrollIntoView !== "function") return;
    el.scrollIntoView({ block: "start" });
  }

  function boot() {
    if (!targetId()) return;

    var quietTimer = 0;
    var stopTimer = 0;
    var content = document.querySelector("article .page-content") || document.body;
    var ro = null;

    function schedule() {
      if (quietTimer) window.clearTimeout(quietTimer);
      quietTimer = window.setTimeout(function () {
        quietTimer = 0;
        snap();
      }, 200);
    }

    snap();
    window.addEventListener("load", snap);

    var imgs = content.querySelectorAll("img");
    for (var i = 0; i < imgs.length; i++) {
      if (imgs[i].complete) continue;
      imgs[i].addEventListener("load", schedule, { once: true });
      imgs[i].addEventListener("error", schedule, { once: true });
    }

    if (typeof ResizeObserver === "function") {
      ro = new ResizeObserver(schedule);
      ro.observe(content);
    }

    stopTimer = window.setTimeout(function () {
      if (quietTimer) window.clearTimeout(quietTimer);
      if (ro) ro.disconnect();
    }, 3000);

    window.addEventListener(
      "hashchange",
      function () {
        if (stopTimer) window.clearTimeout(stopTimer);
        if (quietTimer) window.clearTimeout(quietTimer);
        if (ro) ro.disconnect();
        boot();
      },
      { once: true }
    );
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
