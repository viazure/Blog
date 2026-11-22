/**
 * 足迹页交互：全部到访时间流、深链、选中与地图联动、焦点返回。
 *
 * 数据来源：static/data/footprints/all.json（scripts/build_footprints.py 产出）。
 * SSR 已渲染全部 visits；本文件负责交互与深链，并广播 footprints:data-loaded。
 *
 * SSR/JS 必须同步：layouts/_partials/footprints-visit-row.html ↔ renderVisit，
 * 字段对照见 docs/ssr-js-fields.md。
 */

function visitCoversYear(visit, year) {
  var when = visit && visit.when ? visit.when : null;
  if (!when || when.precision === "unknown") return false;
  var start = when.start ? String(when.start) : "";
  if (!start) return false;
  var startYear = parseInt(start.slice(0, 4), 10);
  if (!startYear) return false;
  var endYear = startYear;
  if (when.end) {
    var parsedEnd = parseInt(String(when.end).slice(0, 4), 10);
    if (parsedEnd) endYear = parsedEnd;
  }
  var y = parseInt(String(year), 10);
  if (!y) return false;
  return y >= startYear && y <= endYear;
}

function visitRecencyParts(visit) {
  var when = visit && visit.when ? visit.when : {};
  return {
    point: String(when.end || when.start || ""),
    id: String((visit && visit.id) || ""),
  };
}

function isMoreRecentVisit(candidate, current) {
  var a = visitRecencyParts(candidate);
  var b = visitRecencyParts(current);
  if (a.point !== b.point) return a.point > b.point;
  return a.id > b.id;
}

function pickVisitForPlaceYear(visits, placeId, year) {
  var list = visits || [];
  var best = null;
  for (var i = 0; i < list.length; i++) {
    var visit = list[i];
    if (!visit || visit.place_id !== placeId) continue;
    if (!visitCoversYear(visit, year)) continue;
    if (!best || isMoreRecentVisit(visit, best)) best = visit;
  }
  return best ? best.id : "";
}

var FootprintsDeepLink = {
  visitCoversYear: visitCoversYear,
  pickVisitForPlaceYear: pickVisitForPlaceYear,
};

if (typeof module !== "undefined" && module.exports) {
  module.exports = FootprintsDeepLink;
}

(function () {
  "use strict";

  if (typeof document === "undefined") return;

  var cfgEl = document.getElementById("fp-config");
  if (!cfgEl) return;

  var CFG = {};
  try {
    CFG = JSON.parse(cfgEl.textContent || "{}");
  } catch (e) {
    return;
  }

  var BASE = CFG.base || "data/footprints/";
  var INDEX = CFG.index || {};
  var ALL = CFG.all || null;
  var ARTICLES = CFG.articles || {};
  var TEXT = CFG.text || {};

  var rowsHost = document.querySelector("[data-fp-rows]");
  var statusEl = document.querySelector("[data-fp-status]");
  var stage = document.querySelector(".fp-stage");
  if (!rowsHost) return;

  var motionQuery = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
  var selectedVisitId = "";

  function reduceMotion() {
    return !!(motionQuery && motionQuery.matches);
  }

  function text(key, fallback) {
    var value = TEXT[key];
    return value ? String(value) : fallback || "";
  }

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function setStatus(html) {
    if (!statusEl) return;
    statusEl.innerHTML = html || "";
    statusEl.hidden = !html;
  }

  function setListOpen(on) {
    if (!stage) return;
    if (on) stage.setAttribute("data-fp-list-open", "");
    else stage.removeAttribute("data-fp-list-open");
    var toggle = document.querySelector("[data-fp-list-toggle]");
    if (toggle) {
      toggle.hidden = !!on;
      toggle.setAttribute("aria-expanded", on ? "true" : "false");
    }
  }

  /* ------------------------------------------------------------- 渲染 */

  function renderVisit(row) {
    var photos = row.photos || [];
    var links = row.articles || [];
    var date = row.date || "";
    var show = 3;
    var extra = photos.length > show ? photos.length - show : 0;
    var visible = photos.slice(0, show);
    var html =
      '<li class="fp-row" id="fp-visit-' +
      esc(row.id) +
      '" data-fp-row data-fp-visit="' +
      esc(row.id) +
      '" data-fp-place="' +
      esc(row.place_id) +
      '" tabindex="0">';
    html += '<div class="fp-item fp-item-flat">';
    html +=
      '<span class="fp-head"><span class="fp-name">' +
      esc(row.name) +
      "</span>" +
      (date ? '<span class="fp-when">' + esc(date) + "</span>" : "") +
      "</span>";
    if (row.region) html += '<span class="fp-region">' + esc(row.region) + "</span>";
    if (row.note) html += '<p class="fp-note">' + esc(row.note) + "</p>";
    if (photos.length) {
      html += '<div class="fp-shots">';
      visible.forEach(function (p, i) {
        var alt = p.caption || row.name;
        var more = extra > 0 && i === visible.length - 1;
        html +=
          '<span class="fp-shot-wrap' +
          (more ? " fp-shot-more" : "") +
          '"><img class="fp-shot" src="' +
          esc(p.asset) +
          '" alt="' +
          esc(alt) +
          '"' +
          (p.caption ? ' title="' + esc(p.caption) + '"' : "") +
          ' width="96" height="96" loading="lazy" decoding="async" tabindex="0" role="button"' +
          ' aria-label="' +
          esc(text("photo_open", "打开照片") + "：" + alt) +
          '" data-fp-shot-index="' +
          i +
          '">';
        if (more) html += '<span class="fp-shot-badge" aria-hidden="true">+' + extra + "</span>";
        html += "</span>";
      });
      if (extra > 0) {
        photos.slice(show).forEach(function (p, i) {
          var alt = p.caption || row.name;
          html +=
            '<img class="fp-shot fp-shot-hidden" src="' +
            esc(p.asset) +
            '" alt="' +
            esc(alt) +
            '"' +
            (p.caption ? ' title="' + esc(p.caption) + '"' : "") +
            ' width="96" height="96" loading="lazy" decoding="async" hidden data-fp-shot-index="' +
            (show + i) +
            '">';
        });
      }
      html += "</div>";
    }
    if (links.length) {
      html += '<ul class="fp-articles">';
      links.forEach(function (a) {
        var href = ARTICLES[a.article_ref];
        if (!href) return;
        html +=
          '<li><a class="fp-article" href="' +
          esc(href) +
          "#" +
          esc(a.fragment) +
          '">' +
          esc(a.title || a.article_ref) +
          "</a></li>";
      });
      html += "</ul>";
    }
    html += "</div></li>";
    return html;
  }

  function renderAll(data) {
    var visits = (data && data.visits) || [];
    if (!visits.length) {
      rowsHost.innerHTML =
        '<li class="fp-empty" data-fp-empty>' +
        esc(text("list_empty", "还没有记录。")) +
        "</li>";
      return;
    }
    rowsHost.innerHTML = visits.map(renderVisit).join("");
  }

  /* ------------------------------------------------------------- 数据 */

  function loadAll() {
    if (ALL && ALL.visits) return Promise.resolve(ALL);
    return fetch(BASE + "all.json")
      .then(function (res) {
        if (!res.ok) throw new Error("bad status");
        return res.json();
      })
      .then(function (json) {
        ALL = json;
        return json;
      })
      .catch(function () {
        return null;
      });
  }

  function broadcastData(data) {
    document.dispatchEvent(
      new CustomEvent("footprints:data-loaded", { detail: { data: data } })
    );
  }

  /* ------------------------------------------------------------- 选中 / 定位 */

  function findVisitRow(visitId) {
    return document.getElementById("fp-visit-" + visitId);
  }

  function setSelected(visitId, opts) {
    opts = opts || {};
    selectedVisitId = visitId || "";
    var rows = rowsHost.querySelectorAll("[data-fp-row]");
    for (var i = 0; i < rows.length; i++) {
      var on = rows[i].getAttribute("data-fp-visit") === selectedVisitId;
      rows[i].classList.toggle("is-selected", on);
      if (on) rows[i].setAttribute("aria-current", "true");
      else rows[i].removeAttribute("aria-current");
    }
    document.dispatchEvent(
      new CustomEvent("footprints:select-visit", {
        detail: {
          visitId: selectedVisitId,
          placeId: opts.placeId || "",
          locate: !!opts.locate,
          openLightbox: !!opts.openLightbox,
          lightboxStart: opts.lightboxStart || 0,
          returnFocus: opts.returnFocus || null,
        },
      })
    );
  }

  function isMobileDocFlow() {
    return !!(window.matchMedia && window.matchMedia("(max-width: 768px)").matches);
  }

  /**
   * 窄屏文档流：地图在列表上方。block:center 会把地图滚出视口，定位动画/钉看不见。
   * 先 nearest 露出行，再把地图拉回视口，保证地图与钉仍可见。
   */
  function keepMapVisibleForLocate() {
    var map = document.querySelector("[data-fp-map]");
    if (!map) return;
    var mr = map.getBoundingClientRect();
    var vh = window.innerHeight || 0;
    if (vh < 1) return;
    var visible = Math.max(0, Math.min(mr.bottom, vh) - Math.max(mr.top, 0));
    var minVisible = Math.min(mr.height * 0.55, Math.max(180, vh * 0.4));
    if (visible >= minVisible && mr.top <= vh * 0.15) return;
    var behavior = reduceMotion() ? "auto" : "smooth";
    try {
      map.scrollIntoView({ block: "start", behavior: behavior });
    } catch (e) {
      map.scrollIntoView(true);
    }
  }

  function scrollToVisit(visitId, focusEl) {
    var row = findVisitRow(visitId);
    if (!row) return null;
    setListOpen(true);
    var behavior = reduceMotion() ? "auto" : "smooth";
    if (isMobileDocFlow()) {
      row.scrollIntoView({ block: "nearest", behavior: behavior });
      // 等 nearest 滚动落地后再钳地图，避免被随后的居中滚带走。
      window.requestAnimationFrame(function () {
        keepMapVisibleForLocate();
      });
    } else {
      row.scrollIntoView({ block: "center", behavior: behavior });
    }
    var target = focusEl || row;
    if (target && target.focus) {
      try {
        target.focus({ preventScroll: true });
      } catch (e) {
        /* ignore */
      }
    }
    return row;
  }

  function selectVisit(visitId, opts) {
    opts = opts || {};
    if (!visitId) return;
    var row = findVisitRow(visitId);
    var placeId = row ? row.getAttribute("data-fp-place") : opts.placeId || "";
    // 已选中再点：保持高亮，仍通知地图（地图侧自行避免夸张缩放）。
    setSelected(visitId, {
      placeId: placeId,
      locate: opts.locate !== false,
      openLightbox: !!opts.openLightbox,
      lightboxStart: opts.lightboxStart || 0,
      returnFocus: opts.returnFocus || null,
    });
    scrollToVisit(visitId, opts.returnFocus || row);
    writeState({ visit: visitId, place: placeId || null });
  }

  /* ------------------------------------------------------------- 深链 */

  function readParams() {
    var q = new URLSearchParams(window.location.search);
    return { place: q.get("place"), visit: q.get("visit"), year: q.get("year") };
  }

  function writeState(state) {
    try {
      var prev = history.state && history.state.fp ? history.state.fp : {};
      var next = Object.assign({}, prev, state);
      var q = new URLSearchParams(window.location.search);
      ["place", "visit"].forEach(function (key) {
        if (next[key]) q.set(key, next[key]);
        else q.delete(key);
      });
      // 旧年分片深链参数不再作为主入口，写回时清掉。
      q.delete("year");
      var search = q.toString();
      var url = window.location.pathname + (search ? "?" + search : "") + window.location.hash;
      history.replaceState({ fp: next }, "", url);
    } catch (e) {
      /* file:// 或无痕模式下可能失败，忽略。 */
    }
  }

  function applyDeepLink(data) {
    var params = readParams();
    var visit = params.visit;
    var place = params.place;
    if (!visit && !place) return;

    if (visit) {
      var row = findVisitRow(visit);
      if (!row) {
        setStatus(esc(text("invalid_visit", "没有找到这条记录。")));
        return;
      }
      selectVisit(visit, { locate: true });
      return;
    }

    if (place) {
      var places = (data && data.places) || [];
      var pin = null;
      for (var i = 0; i < places.length; i++) {
        if (places[i].id === place) {
          pin = places[i];
          break;
        }
      }
      if (!pin) {
        setStatus(esc(text("invalid_place", "没有找到这个地点。")));
        return;
      }
      var target = pin.cover_visit_id || pin.latest_visit_id;
      var year = params.year;
      if (year) {
        var visits = (data && data.visits) || [];
        var found = pickVisitForPlaceYear(visits, place, year);
        if (!found) {
          setStatus(esc(text("invalid_year", "没有这一年的记录。")));
          return;
        }
        target = found;
      }
      if (!target || !findVisitRow(target)) {
        setStatus(esc(text("invalid_place", "没有找到这个地点。")));
        return;
      }
      selectVisit(target, { locate: true, placeId: place });
    }
  }

  /* ------------------------------------------------------------- 交互 */

  rowsHost.addEventListener("click", function (ev) {
    var target = ev.target;
    if (!target || !target.closest) return;
    if (target.closest("a.fp-article")) {
      // 文章链只导航，不定位、不开灯箱。
      return;
    }
    var shot = target.closest(".fp-shot, .fp-shot-wrap, .fp-shot-badge");
    var row = target.closest("[data-fp-row]");
    if (!row) return;
    var visitId = row.getAttribute("data-fp-visit");
    if (shot) {
      var img = shot.classList && shot.classList.contains("fp-shot")
        ? shot
        : (shot.querySelector && shot.querySelector(".fp-shot")) ||
          row.querySelector(".fp-shot");
      // +N / 外壳点按：转成缩略图 click，交给全站灯箱。
      if (img && shot !== img) {
        selectVisit(visitId, { locate: true, returnFocus: img });
        img.click();
        return;
      }
      // 灯箱由 lightbox-init 接管 .fp-shot click；这里只做选中与定位。
      selectVisit(visitId, { locate: true, returnFocus: img || row });
      return;
    }
    selectVisit(visitId, { locate: true, returnFocus: row });
  });

  rowsHost.addEventListener("keydown", function (ev) {
    if (ev.key !== "Enter" && ev.key !== " ") return;
    var el = ev.target;
    if (!el) return;
    if (el.classList && el.classList.contains("fp-shot")) {
      // 缩略图：交给灯箱（模拟 click），同时选中行。
      ev.preventDefault();
      el.click();
      return;
    }
    var row = el.closest ? el.closest("[data-fp-row]") : null;
    if (!row || el !== row) return;
    ev.preventDefault();
    selectVisit(row.getAttribute("data-fp-visit"), { locate: true, returnFocus: row });
  });

  // 地图钉 / 聚合请求选中某条到访。
  document.addEventListener("footprints:focus-visit", function (ev) {
    var detail = (ev && ev.detail) || {};
    if (!detail.visitId) return;
    selectVisit(detail.visitId, {
      locate: !!detail.locate,
      openLightbox: !!detail.openLightbox,
      lightboxStart: detail.lightboxStart || 0,
      returnFocus: detail.returnFocus || null,
      placeId: detail.placeId || "",
    });
  });

  window.addEventListener("popstate", function (ev) {
    var state = ev.state && ev.state.fp;
    if (!state) return;
    setStatus("");
    if (state.visit) selectVisit(String(state.visit), { locate: true });
  });

  /* --------------------------------------------------------- 标题栏胶囊 */

  (function initFpNav() {
    var nav = document.querySelector("[data-fp-nav]");
    if (!nav) return;

    var collapseBtn = nav.querySelector("[data-fp-nav-collapse]");
    var expandBtn = nav.querySelector("[data-fp-nav-expand]");
    var menuTrigger = nav.querySelector("#menu-trigger");
    var manualCompact = false;
    var mqMobile = window.matchMedia && window.matchMedia("(max-width: 768px)");

    function isMobile() {
      return !!(mqMobile && mqMobile.matches);
    }

    function setMode(mode) {
      nav.setAttribute("data-fp-nav-mode", mode);
      if (collapseBtn) collapseBtn.setAttribute("aria-expanded", mode === "expanded" ? "true" : "false");
      if (expandBtn) expandBtn.setAttribute("aria-expanded", mode === "expanded" ? "true" : "false");
    }

    function measureNeedsCompact() {
      void nav.offsetWidth;
      if (nav.scrollWidth > nav.clientWidth + 2) return true;
      var links = nav.querySelector(".trigger-container");
      if (!links) return false;
      if (links.scrollHeight > 56) return true;
      var kids = links.children;
      if (!kids || kids.length < 2) return false;
      var rowTop = kids[0].offsetTop;
      for (var i = 1; i < kids.length; i++) {
        if (Math.abs(kids[i].offsetTop - rowTop) > 16) return true;
      }
      return false;
    }

    function syncMode() {
      if (isMobile()) {
        setMode("compact");
        return;
      }
      if (manualCompact) {
        setMode("compact");
        return;
      }
      setMode("expanded");
      window.requestAnimationFrame(function () {
        if (manualCompact || isMobile()) return;
        if (measureNeedsCompact()) setMode("compact");
      });
    }

    if (collapseBtn) {
      collapseBtn.addEventListener("click", function () {
        manualCompact = true;
        setMode("compact");
      });
    }
    if (expandBtn) {
      expandBtn.addEventListener("click", function () {
        manualCompact = false;
        setMode("expanded");
        window.requestAnimationFrame(function () {
          if (measureNeedsCompact()) setMode("compact");
        });
      });
    }

    document.addEventListener("keydown", function (ev) {
      if (ev.key !== "Escape" || !menuTrigger || !menuTrigger.checked) return;
      menuTrigger.checked = false;
      var label = nav.querySelector("label[for='menu-trigger']");
      if (label) label.focus();
    });

    if (stage && typeof MutationObserver === "function") {
      var mo = new MutationObserver(syncMode);
      mo.observe(stage, { attributes: true, attributeFilter: ["data-fp-list-open"] });
    }
    window.addEventListener("resize", syncMode);
    if (mqMobile) {
      if (mqMobile.addEventListener) mqMobile.addEventListener("change", syncMode);
      else if (mqMobile.addListener) mqMobile.addListener(syncMode);
    }
    syncMode();
  })();

  /* ------------------------------------------------------------- 启动 */

  loadAll().then(function (data) {
    if (!data) {
      rowsHost.innerHTML =
        '<li class="fp-fail" role="alert">' +
        esc(text("load_failed", "加载失败，请重试。")) +
        "</li>";
      return;
    }
    // SSR 已出列表时不必整表重绘，只广播给地图。
    if (!rowsHost.querySelector("[data-fp-row]")) {
      renderAll(data);
    }
    broadcastData(data);
    applyDeepLink(data);
  });
})();
