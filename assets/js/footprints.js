/**
 * 足迹页交互：路径三态（总览 / 年 / 地点 / 年+地点）、面板、选中与地图联动。
 *
 * 数据来源：static/data/footprints/all.json + index.json（scripts/build_footprints.py）。
 * SSR 已按当前路径渲染行；本文件负责同构重绘、pushState、sessionStorage。
 *
 * SSR/JS 必须同步：layouts/_partials/footprints-visit-row.html ↔ renderVisit，
 * footprints-panel-head.html ↔ setPanelHead；对照见 docs/ssr-js-fields.md。
 */

/**
 * 已解码的缩略图 / 钉图按 URL 收回复用。切年会拆掉列表和地图钉，
 * 若每次新建 <img> 再设 src，浏览器往往重新取图、解码，并卡住地图动画。
 */
(function (root) {
  var pool = Object.create(null);
  var MAX_PER_URL = 8;

  function harvest(rootEl) {
    if (!rootEl || !rootEl.querySelectorAll) return;
    var imgs = rootEl.querySelectorAll("img.fp-pin-img, img.fp-shot");
    for (var i = 0; i < imgs.length; i++) {
      var img = imgs[i];
      var url = img.getAttribute("src") || "";
      if (!url) continue;
      if (img.parentNode) img.parentNode.removeChild(img);
      if (!pool[url]) pool[url] = [];
      if (pool[url].length < MAX_PER_URL) pool[url].push(img);
    }
  }

  function take(url) {
    var list = url ? pool[url] : null;
    if (!list || !list.length) return null;
    return list.pop();
  }

  function acquire(url, className) {
    var img = take(url);
    if (!img) {
      img = document.createElement("img");
      if (url) img.src = url;
    } else if (url && img.getAttribute("src") !== url) {
      img.src = url;
    }
    img.className = className || "";
    if (!img.alt) img.alt = "";
    img.draggable = false;
    img.decoding = "async";
    return img;
  }

  root.FootprintsImgPool = { harvest: harvest, take: take, acquire: acquire };
})(typeof window !== "undefined" ? window : this);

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

function filterVisitsByYear(visits, year) {
  var list = visits || [];
  var y = year ? parseInt(String(year), 10) : 0;
  if (!y) return list.slice();
  return list.filter(function (v) {
    if (v && Array.isArray(v.years) && v.years.length) {
      return v.years.indexOf(y) !== -1 || v.years.indexOf(String(y)) !== -1;
    }
    return visitCoversYear(v, y);
  });
}

function firstVisitYear(placeRow) {
  if (!placeRow) return 0;
  var years = placeRow.years || [];
  if (!years.length) return 0;
  var min = Infinity;
  for (var i = 0; i < years.length; i++) {
    var y = parseInt(String(years[i]), 10);
    if (y && y < min) min = y;
  }
  return min === Infinity ? 0 : min;
}

/**
 * 解析 /footprints/、/footprints/2024/、/footprints/place/{id}/、
 * /footprints/2024/place/{id}/。非法段也原样返回，由调用方对照 index 校验。
 */
function parseFootprintsPath(pathname) {
  var path = String(pathname || "");
  try {
    path = decodeURIComponent(path);
  } catch (e) {
    /* 保持原串 */
  }
  var m = path.match(/\/footprints\/?(.*)$/i);
  var rest = m ? String(m[1] || "").replace(/^\/+|\/+$/g, "") : "";
  if (!rest) return { year: 0, place: "" };
  var parts = rest.split("/").filter(Boolean);
  var year = 0;
  var place = "";
  if (/^\d{4}$/.test(parts[0])) {
    year = parseInt(parts[0], 10);
    parts = parts.slice(1);
  }
  if (parts[0] === "place" && parts[1]) {
    place = parts[1];
  }
  return { year: year, place: place };
}

function buildFootprintsPath(state) {
  var year = state && state.year ? parseInt(String(state.year), 10) : 0;
  var place = state && state.place ? String(state.place) : "";
  var base = "/footprints/";
  if (year && place) return base + year + "/place/" + place + "/";
  if (place) return base + "place/" + place + "/";
  if (year) return base + year + "/";
  return base;
}

var FootprintsDeepLink = {
  visitCoversYear: visitCoversYear,
  pickVisitForPlaceYear: pickVisitForPlaceYear,
  filterVisitsByYear: filterVisitsByYear,
  firstVisitYear: firstVisitYear,
  parseFootprintsPath: parseFootprintsPath,
  buildFootprintsPath: buildFootprintsPath,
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
  var STORAGE_KEY = "fp-stage-v1";

  var page = document.querySelector(".fp-page");
  var rowsHost = document.querySelector("[data-fp-rows]");
  var statusEl = document.querySelector("[data-fp-status]");
  var stage = document.querySelector(".fp-stage");
  var panel = document.querySelector("[data-fp-panel]");
  var panelExtra = document.querySelector("[data-fp-panel-extra]");
  var titleEl = document.querySelector("[data-fp-panel-title]");
  var subEl = document.querySelector("[data-fp-panel-sub]");
  if (!rowsHost || !page) return;

  var motionQuery = window.matchMedia
    ? window.matchMedia("(prefers-reduced-motion: reduce)")
    : null;
  var selectedVisitId = "";
  var current = { year: 0, place: "" };
  var navigating = false;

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

  function indexYears() {
    return (INDEX.years || []).map(function (y) {
      return parseInt(String(y), 10);
    });
  }

  function indexPlace(placeId) {
    var places = INDEX.places || [];
    for (var i = 0; i < places.length; i++) {
      if (places[i] && places[i].id === placeId) return places[i];
    }
    return null;
  }

  function hasMappablePoints(data) {
    var places = (data && data.places) || [];
    for (var i = 0; i < places.length; i++) {
      var loc = places[i] && places[i].public_location;
      if (loc && String(loc.crs || "") === "WGS84") return true;
    }
    return false;
  }

  var listChromeTimer = 0;
  var SHEET_CLOSE_MS = 260; // 对齐窄屏 sheet transform 0.24s，略留余量

  function isNarrowSheet() {
    return !!(window.matchMedia && window.matchMedia("(max-width: 768px)").matches);
  }

  function scheduleListChromeSettled(fn) {
    if (listChromeTimer) {
      window.clearTimeout(listChromeTimer);
      listChromeTimer = 0;
    }
    var delay = reduceMotion() ? 0 : isNarrowSheet() ? SHEET_CLOSE_MS : 40;
    if (delay <= 0) {
      fn();
      return;
    }
    listChromeTimer = window.setTimeout(function () {
      listChromeTimer = 0;
      fn();
    }, delay);
  }

  function setListOpen(on) {
    if (!stage) return;
    var wasOpen = stage.hasAttribute("data-fp-list-open");
    var open = !!on;
    if (panel) {
      panel.setAttribute("aria-hidden", open ? "false" : "true");
      if ("inert" in panel) panel.inert = !open;
    }
    if (open === wasOpen) {
      var t0 = document.querySelector("[data-fp-list-toggle]");
      if (t0) {
        t0.hidden = open;
        t0.setAttribute("aria-expanded", open ? "true" : "false");
      }
      return;
    }
    if (open) {
      stage.setAttribute("data-fp-list-open", "");
      window.requestAnimationFrame(function () {
        var el = panel || stage.querySelector("[data-fp-panel], .fp-panel");
        var h = el ? el.getBoundingClientRect().height : 0;
        if (h > 0) stage.style.setProperty("--fp-overlay-sheet-h", Math.round(h) + "px");
      });
    } else {
      stage.removeAttribute("data-fp-list-open");
      if (!stage.hasAttribute("data-fp-settings-open")) {
        stage.style.removeProperty("--fp-overlay-sheet-h");
      }
    }
    var toggle = document.querySelector("[data-fp-list-toggle]");
    if (toggle) {
      toggle.hidden = open;
      toggle.setAttribute("aria-expanded", open ? "true" : "false");
    }
    // 窄屏地图是 inset:0 叠层，sheet 缩回不改容器尺寸；动画中打 resize 会和
    // transform / 相机归位抢主线程，体感卡顿。窄屏跳过；桌面等面板落稳再 resize。
    if (isNarrowSheet()) return;
    scheduleListChromeSettled(function () {
      window.dispatchEvent(new Event("resize"));
    });
  }

  function setPanelHead(title, sub, titleHref) {
    if (titleEl) {
      if (titleHref) {
        titleEl.innerHTML =
          '<a class="fp-jump" href="' + esc(titleHref) + '">' + esc(title || "") + "</a>";
      } else {
        titleEl.textContent = title || "";
      }
    }
    if (subEl) {
      if (sub) {
        subEl.textContent = sub;
        subEl.hidden = false;
      } else {
        subEl.textContent = "";
        subEl.hidden = true;
      }
    }
  }

  function syncYearChips(year) {
    var nav = document.querySelector("[data-fp-years]");
    if (!nav) return;
    var chips = nav.querySelectorAll("[data-fp-year-link]");
    var y = year ? String(year) : "";
    for (var i = 0; i < chips.length; i++) {
      var chip = chips[i];
      var val = chip.getAttribute("data-fp-year-link") || "";
      var on = val === y;
      chip.classList.toggle("is-active", on);
      if (on) chip.setAttribute("aria-current", "page");
      else chip.removeAttribute("aria-current");
      // 地点态下换年仍带 place。
      var place = current.place;
      var href = "/footprints/";
      if (val && place) href = "/footprints/" + val + "/place/" + place + "/";
      else if (val) href = "/footprints/" + val + "/";
      else if (place) href = "/footprints/place/" + place + "/";
      chip.setAttribute("href", href);
    }
  }

  /* ------------------------------------------------------------- 渲染 */


  /** 到访/地点小标题跳游记小节：优先 fragment===地点名，否则首条有效 href。 */
  function pickArticleJump(links, preferredFragment) {
    var first = "";
    var i;
    for (i = 0; i < (links || []).length; i++) {
      var a = links[i];
      if (!a) continue;
      var base = ARTICLES[a.article_ref];
      if (!base) continue;
      var href = base + "#" + String(a.fragment || "");
      if (!first) first = href;
      if (preferredFragment && String(a.fragment || "") === String(preferredFragment)) {
        return href;
      }
    }
    return first;
  }

  function renderVisit(row, opts) {
    opts = opts || {};
    var compact = !!opts.compact;
    var photos = row.photos || [];
    var links = row.articles || [];
    var date = row.date || "";
    var html =
      '<li class="fp-row" id="fp-visit-' +
      esc(row.id) +
      '" data-fp-row data-fp-visit="' +
      esc(row.id) +
      '" data-fp-place="' +
      esc(row.place_id) +
      '" tabindex="0">';
    html += '<div class="fp-item fp-item-flat">';
    // 地点态：面板头已有地名/区划，行内只留日期，避免重复。
    if (compact) {
      if (date) html += '<span class="fp-when fp-when-solo">' + esc(date) + "</span>";
    } else {
      var placeTitle = row.region || row.name || "";
      var hasSeparateRegion = !!(row.region && row.name && row.region !== row.name);
      var jumpPreferred = hasSeparateRegion ? row.name : placeTitle;
      var jumpHref = pickArticleJump(links, jumpPreferred);
      function jumpText(label) {
        if (!jumpHref) return esc(label);
        return (
          '<a class="fp-jump" href="' +
          esc(jumpHref) +
          '">' +
          esc(label) +
          "</a>"
        );
      }
      html +=
        '<span class="fp-head"><span class="fp-name">' +
        (hasSeparateRegion ? esc(placeTitle) : jumpText(placeTitle)) +
        "</span>" +
        (date ? '<span class="fp-when">' + esc(date) + "</span>" : "") +
        "</span>";
      if (hasSeparateRegion) {
        html += '<span class="fp-region">' + jumpText(row.name) + "</span>";
      }
    }
    // 同一次到访（游记子标题）下的照片全部展示，不截成第一张 / 前三张。
    if (photos.length) {
      html += '<div class="fp-shots">';
      photos.forEach(function (p, i) {
        var alt = p.caption || row.name;
        html +=
          '<span class="fp-shot-wrap"><img class="fp-shot" src="' +
          esc(p.asset) +
          '" alt="' +
          esc(alt) +
          '"' +
          (p.caption ? ' title="' + esc(p.caption) + '"' : "") +
          (p.video ? ' data-lightbox-video="' + esc(p.video) + '"' : "") +
          ' width="128" height="128" loading="lazy" decoding="async" draggable="false" tabindex="0" role="button"' +
          ' aria-label="' +
          esc(text("photo_open", "打开照片") + "：" + alt) +
          '" data-fp-shot-index="' +
          i +
          '"></span>';
      });
      html += "</div>";
    }
    // 文章跳转改挂在小标题 / 地点名上，行内不再列「游记标题」链。
    html += "</div></li>";
    return html;
  }

  function renderRows(visits, opts) {
    opts = opts || {};
    if (!visits || !visits.length) {
      rowsHost.dataset.fpRowsSig = "";
      rowsHost.innerHTML =
        '<li class="fp-empty" data-fp-empty>' +
        esc(text("list_empty", "还没有记录。")) +
        "</li>";
      return;
    }
    // 同批到访不重绘：避免切面板/重复 applyView 时整列缩略图卸载再加载闪一下。
    var sig =
      (opts.compact ? "c|" : "f|") +
      visits
        .map(function (row) {
          var photos = row.photos || [];
          return (
            row.id +
            ":" +
            photos
              .map(function (p) {
                if (!p || !p.asset) return "";
                return p.video ? p.asset + "|" + p.video : p.asset;
              })
              .join(",")
          );
        })
        .join(";");
    if (rowsHost.dataset.fpRowsSig === sig && rowsHost.querySelector("[data-fp-row]")) {
      return;
    }
    var pool = typeof window !== "undefined" ? window.FootprintsImgPool : null;
    if (pool && pool.harvest) pool.harvest(rowsHost);
    rowsHost.dataset.fpRowsSig = sig;
    rowsHost.innerHTML = visits
      .map(function (row) {
        return renderVisit(row, opts);
      })
      .join("");
    adoptCachedShots(rowsHost);
  }

  /** 把刚写入的缩略图换成池里已解码的节点，避免切年时照片闪一下再下一次。 */
  function adoptCachedShots(host) {
    var pool = typeof window !== "undefined" ? window.FootprintsImgPool : null;
    if (!pool || !pool.take || !host) return;
    var shots = host.querySelectorAll("img.fp-shot");
    for (var i = 0; i < shots.length; i++) {
      var fresh = shots[i];
      var url = fresh.getAttribute("src") || "";
      var cached = url ? pool.take(url) : null;
      if (!cached) continue;
      var attrs = fresh.attributes;
      for (var j = 0; j < attrs.length; j++) {
        if (attrs[j].name === "src") continue;
        cached.setAttribute(attrs[j].name, attrs[j].value);
      }
      if (fresh.parentNode) fresh.parentNode.replaceChild(cached, fresh);
    }
  }

  function renderPanelExtra(visits, placeMeta, year) {
    if (!panelExtra) return;
    if (!placeMeta) {
      panelExtra.innerHTML = "";
      return;
    }
    // 文章链已挂到面板标题，这里只保留「其它年份也有到访」。
    var html = "";
    var years = placeMeta.years || [];
    if (year && years.length > 1) {
      html +=
        '<p class="fp-other-years"><a href="' +
        esc(buildFootprintsPath({ place: placeMeta.id })) +
        '">' +
        esc(text("place_more_years", "其它年份也有到访")) +
        "</a></p>";
    }
    panelExtra.innerHTML = html;
  }


  function countCities(visits) {
    var seen = Object.create(null);
    var n = 0;
    (visits || []).forEach(function (v) {
      var region = v && v.region ? String(v.region).trim() : "";
      if (!region || seen[region]) return;
      seen[region] = true;
      n += 1;
    });
    return n;
  }

  function panelVisitsSub(visitCount, cityCount) {
    var n = visitCount || 0;
    var cities = cityCount || 0;
    if (cities > 0) {
      return text("panel_visits_cities", "{n} 次到访 · {cities} 座城市")
        .replace("{n}", String(n))
        .replace("{cities}", String(cities));
    }
    return text("panel_visits", "{n} 次到访").replace("{n}", String(n));
  }

  function panelCopy(year, placeId, visitCount, cityCount) {
    var place = placeId ? indexPlace(placeId) : null;
    if (year && place) {
      return {
        title: place.name || placeId,
        sub:
          text("year_title", "{year} 年").replace("{year}", String(year)) +
          (place.region ? " · " + place.region : ""),
      };
    }
    if (place) {
      return { title: place.name || placeId, sub: place.region || "" };
    }
    if (year) {
      return {
        title: text("year_title", "{year} 年").replace("{year}", String(year)),
        // 有图到访次数与列表一致；城市数按范围内全部到访的 region 去重（含无图）。
        sub: panelVisitsSub(visitCount, cityCount),
      };
    }
    return {
      title: text("panel_all", "全部记录"),
      sub: panelVisitsSub(visitCount, cityCount),
    };
  }

  function applyView(year, placeId, opts) {
    opts = opts || {};
    var years = indexYears();
    var validYear = !!(year && years.indexOf(year) !== -1);
    var place = placeId ? indexPlace(placeId) : null;
    var validPlace = !!place;
    var invalid = !!(year || placeId) && (!(!year || validYear) || !(!placeId || validPlace));
    // 非法段：保留 URL，只提示，不跳转。
    if (invalid && !opts.force) {
      page.setAttribute("data-fp-state", "invalid");
      setStatus(esc(text("invalid_path", "这个地址对应的年份或地点不在清单里。")));
      setListOpen(true);
      broadcastState({ year: 0, placeId: "", visitId: "", locate: false });
      return;
    }

    var activeYear = validYear ? year : 0;
    var activePlace = validPlace ? placeId : "";
    current = { year: activeYear, place: activePlace };

    var stateName = "overview";
    if (activeYear && activePlace) stateName = "year-place";
    else if (activePlace) stateName = "place";
    else if (activeYear) stateName = "year";
    page.setAttribute("data-fp-state", stateName);
    if (activeYear) page.setAttribute("data-fp-year", String(activeYear));
    else page.removeAttribute("data-fp-year");
    if (activePlace) page.setAttribute("data-fp-place", activePlace);
    else page.removeAttribute("data-fp-place");

    var scopeVisits = filterVisitsByYear((ALL && ALL.visits) || [], activeYear);
    var cityCount = 0;
    var visits;
    if (activePlace) {
      visits = scopeVisits.filter(function (v) {
        return v && v.place_id === activePlace;
      });
    } else {
      // 城市数：范围内全部到访的 region 去重（含无图，避免漏铜仁等）。
      cityCount = countCities(scopeVisits);
      // 总览/按年：只列有照片的到访，避免无图空标题。
      visits = scopeVisits.filter(function (v) {
        return v && v.photos && v.photos.length;
      });
    }

    var copy = panelCopy(activeYear, activePlace, visits.length, cityCount);
    var titleHref = "";
    if (place) {
      var allLinks = [];
      visits.forEach(function (v) {
        (v.articles || []).forEach(function (a) {
          allLinks.push(a);
        });
      });
      titleHref = pickArticleJump(allLinks, place.name || copy.title);
    }
    setPanelHead(copy.title, copy.sub, titleHref);
    renderRows(visits, { compact: !!activePlace });
    renderPanelExtra(visits, place, activeYear);
    syncYearChips(activeYear);
    setStatus("");

    var openPanel = stateName !== "overview" || !hasMappablePoints(ALL);
    if (opts.listOpen === false) openPanel = false;
    else if (opts.listOpen === true) openPanel = true;
    setListOpen(openPanel);

    if (opts.visitId) {
      selectVisit(opts.visitId, {
        locate: !!opts.locate,
        placeId: activePlace,
        skipNav: true,
        focus: false,
      });
    } else if (opts.clearSelection) {
      setSelected("", {});
    } else {
      restoreSelectionHighlight();
    }

    broadcastState({
      year: activeYear,
      placeId: activePlace,
      visitId: selectedVisitId,
      locate: !!opts.locate,
    });
    persistSession();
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

  function broadcastState(detail) {
    document.dispatchEvent(
      new CustomEvent("footprints:state-change", { detail: detail || {} })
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

  function restoreSelectionHighlight() {
    if (!selectedVisitId) return;
    var row = findVisitRow(selectedVisitId);
    if (!row) {
      selectedVisitId = "";
      return;
    }
    row.classList.add("is-selected");
    row.setAttribute("aria-current", "true");
  }

  function isMobileDocFlow() {
    return !!(window.matchMedia && window.matchMedia("(max-width: 768px)").matches);
  }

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

  function scrollToVisit(visitId, focusEl, opts) {
    opts = opts || {};
    var row = findVisitRow(visitId);
    if (!row) return null;
    setListOpen(true);
    var behavior = reduceMotion() ? "auto" : "smooth";
    if (isMobileDocFlow()) {
      row.scrollIntoView({ block: "nearest", behavior: behavior });
      window.requestAnimationFrame(function () {
        keepMapVisibleForLocate();
      });
    } else {
      row.scrollIntoView({ block: "center", behavior: behavior });
    }
    // 深链进入不要强行 focus 行：程序聚焦会冒出蓝框，抢走地图焦点。
    if (opts.focus === false) return row;
    var target = focusEl || null;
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
    setSelected(visitId, {
      placeId: placeId,
      locate: opts.locate !== false,
      openLightbox: !!opts.openLightbox,
      lightboxStart: opts.lightboxStart || 0,
      returnFocus: opts.returnFocus || null,
    });
    // 仅当调用方显式给了 returnFocus，或 focus:true 时才聚焦；深链进入不抢焦点、不冒蓝框。
    scrollToVisit(visitId, opts.returnFocus || null, {
      focus: opts.focus === true || !!opts.returnFocus,
    });
    if (!opts.skipNav && placeId) {
      // 已在该地点态：只选中/定位，别再 push 同一路径。
      if (current.place === placeId) {
        persistSession();
        return;
      }
      // 行点击进入地点态（保留当前年筛选）。
      navigateTo({ year: current.year || 0, place: placeId }, { visitId: visitId, locate: true });
    } else {
      persistSession();
    }
  }

  /* ------------------------------------------------------------- 路径导航 */

  function readQueryLegacy() {
    var q = new URLSearchParams(window.location.search);
    return {
      place: q.get("place") || "",
      visit: q.get("visit") || "",
      year: q.get("year") || "",
    };
  }

  function navigateTo(state, opts) {
    opts = opts || {};
    var path = buildFootprintsPath(state);
    var url = path;
    if (opts.visitId) {
      url += (url.indexOf("?") >= 0 ? "&" : "?") + "visit=" + encodeURIComponent(opts.visitId);
    }
    navigating = true;
    try {
      if (opts.replace) history.replaceState({ fp: state }, "", url);
      else history.pushState({ fp: state }, "", url);
    } catch (e) {
      /* file:// 等 */
    }
    navigating = false;
    var clearSelection =
      opts.clearSelection != null ? !!opts.clearSelection : !opts.visitId;
    applyView(state.year || 0, state.place || "", {
      visitId: opts.visitId || "",
      locate: !!opts.locate,
      clearSelection: clearSelection,
      listOpen: opts.listOpen,
    });
  }

  function closePanel() {
    // 地点态：回到年/总览地图选点，不要再弹年份时间流；保留钉选中；地图恢复点开前视野。
    // 年态或总览：只收起面板（否则叉按了像没反应）。
    if (current.place) {
      var y = current.year || 0;
      navigateTo(
        { year: y, place: "" },
        { clearSelection: false, listOpen: false, locate: false }
      );
      setListOpen(false);
      // state-change 会 restore；再发一次兜底，避免 visit 仍在时 place 状态未清干净。
      document.dispatchEvent(new CustomEvent("footprints:restore-camera"));
      return;
    }
    setListOpen(false);
  }

  function persistSession() {
    try {
      sessionStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          path: window.location.pathname,
          selectedVisitId: selectedVisitId,
          panelScrollTop: panel ? panel.scrollTop : 0,
        })
      );
    } catch (e) {
      /* ignore */
    }
  }

  function restoreSession() {
    try {
      var raw = sessionStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch (e) {
      return null;
    }
  }

  function migrateLegacyQuery() {
    var q = readQueryLegacy();
    if (!q.year && !q.place) return null;
    var year = q.year ? parseInt(String(q.year), 10) : 0;
    var place = q.place || "";
    var path = buildFootprintsPath({ year: year, place: place });
    var url = path;
    if (q.visit) url += "?visit=" + encodeURIComponent(q.visit);
    try {
      history.replaceState({ fp: { year: year, place: place } }, "", url);
    } catch (e) {
      /* ignore */
    }
    return { year: year, place: place, visit: q.visit || "" };
  }

  /* ------------------------------------------------------------- 交互 */

  rowsHost.addEventListener("click", function (ev) {
    var target = ev.target;
    if (!target || !target.closest) return;
    if (target.closest("a.fp-article, a.fp-jump")) return;
    var shot = target.closest(".fp-shot, .fp-shot-wrap, .fp-shot-badge");
    var row = target.closest("[data-fp-row]");
    if (!row) return;
    var visitId = row.getAttribute("data-fp-visit");
    if (shot) {
      var img =
        shot.classList && shot.classList.contains("fp-shot")
          ? shot
          : (shot.querySelector && shot.querySelector(".fp-shot")) ||
            row.querySelector(".fp-shot");
      if (img && shot !== img) {
        selectVisit(visitId, { locate: true, returnFocus: img, skipNav: true });
        img.click();
        return;
      }
      selectVisit(visitId, { locate: true, returnFocus: img || row, skipNav: true });
      return;
    }
    selectVisit(visitId, { locate: true, returnFocus: row });
  });

  rowsHost.addEventListener("keydown", function (ev) {
    if (ev.key !== "Enter" && ev.key !== " ") return;
    var el = ev.target;
    if (!el) return;
    if (el.classList && el.classList.contains("fp-shot")) {
      ev.preventDefault();
      el.click();
      return;
    }
    var row = el.closest ? el.closest("[data-fp-row]") : null;
    if (!row || el !== row) return;
    ev.preventDefault();
    selectVisit(row.getAttribute("data-fp-visit"), { locate: true, returnFocus: row });
  });

  document.addEventListener("click", function (ev) {
    var target = ev.target;
    if (!target || !target.closest) return;

    var closeBtn = target.closest("[data-fp-panel-close]");
    if (closeBtn) {
      ev.preventDefault();
      closePanel();
      return;
    }

    var toggle = target.closest("[data-fp-list-toggle]");
    if (toggle) {
      ev.preventDefault();
      setListOpen(true);
      if (panel && panel.focus) panel.focus();
      return;
    }

    var yearLink = target.closest("[data-fp-year-link]");
    if (yearLink && yearLink.closest("[data-fp-years]")) {
      ev.preventDefault();
      var yAttr = yearLink.getAttribute("data-fp-year-link") || "";
      var y = yAttr ? parseInt(yAttr, 10) : 0;
      navigateTo({ year: y || 0, place: current.place || "" }, { clearSelection: true });
      // 窄屏：点图例即打开记录 sheet（「全部」在总览也会打开）。
      if (window.matchMedia && window.matchMedia("(max-width: 768px)").matches) {
        setListOpen(true);
      }
      return;
    }

    var other = target.closest(".fp-other-years a");
    if (other) {
      ev.preventDefault();
      if (current.place) {
        navigateTo({ year: 0, place: current.place }, { clearSelection: false });
      }
    }
  });

  document.addEventListener("footprints:focus-visit", function (ev) {
    var detail = (ev && ev.detail) || {};
    if (!detail.visitId) return;
    selectVisit(detail.visitId, {
      locate: !!detail.locate,
      openLightbox: !!detail.openLightbox,
      lightboxStart: detail.lightboxStart || 0,
      returnFocus: detail.returnFocus || null,
      placeId: detail.placeId || "",
      skipNav: !!detail.skipNav,
    });
  });

  document.addEventListener("footprints:navigate-place", function (ev) {
    var detail = (ev && ev.detail) || {};
    if (!detail.placeId) return;
    navigateTo(
      { year: detail.year != null ? detail.year : current.year || 0, place: detail.placeId },
      { visitId: detail.visitId || "", locate: detail.locate !== false }
    );
  });

  window.addEventListener("popstate", function () {
    if (navigating) return;
    setStatus("");
    var parsed = parseFootprintsPath(window.location.pathname);
    var q = readQueryLegacy();
    applyView(parsed.year || 0, parsed.place || "", {
      visitId: q.visit || "",
      locate: !!q.visit,
    });
  });

  if (panel) {
    panel.addEventListener(
      "scroll",
      function () {
        persistSession();
      },
      { passive: true }
    );
  }

  /* --------------------------------------------------------- 标题栏胶囊 */

  (function initFpNav() {
    var nav = document.querySelector("[data-fp-nav]");
    if (!nav) return;

    var collapseBtn = nav.querySelector("[data-fp-nav-collapse]");
    var expandBtn = nav.querySelector("[data-fp-nav-expand]");
    var menuTrigger = nav.querySelector("#menu-trigger");
    // SSR 默认 compact；避免 syncMode 首帧又撑开。
    var manualCompact = true;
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
        if (isMobile()) {
          if (menuTrigger) menuTrigger.checked = !menuTrigger.checked;
          return;
        }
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


  /* Esc：先关设置，再清选中，再关面板 */
  document.addEventListener("keydown", function (ev) {
    if (ev.key !== "Escape") return;
    var settingsPanel = document.querySelector("[data-fp-map-settings-panel]");
    var settingsBtn = document.querySelector("[data-fp-map-settings]");
    if (settingsPanel && !settingsPanel.hidden) {
      settingsPanel.hidden = true;
      if (settingsBtn) settingsBtn.setAttribute("aria-expanded", "false");
      if (stage) {
        stage.removeAttribute("data-fp-settings-open");
        if (!stage.hasAttribute("data-fp-list-open")) {
          stage.style.removeProperty("--fp-overlay-sheet-h");
        }
      }
      ev.preventDefault();
      return;
    }
    if (selectedVisitId) {
      setSelected("", {});
      ev.preventDefault();
      return;
    }
    if (stage && stage.hasAttribute("data-fp-list-open")) {
      closePanel();
      ev.preventDefault();
    }
  });

  /* 窄屏 sheet：从标题栏（短横杠）下拉，面板跟着走，松手再关闭或回弹。 */
  (function bindSheetSwipe() {
    if (!panel || !stage) return;
    var startY = 0;
    var startX = 0;
    var startH = 0;
    var lastY = 0;
    var lastT = 0;
    var velocity = 0;
    var tracking = false;
    var dragging = false;
    var swallowClick = false;

    function clearDragStyle() {
      panel.style.transform = "";
      panel.style.transition = "";
      panel.style.opacity = "";
      panel.removeAttribute("data-fp-sheet-dragging");
    }

    function onStart(ev) {
      if (!stage.hasAttribute("data-fp-list-open")) return;
      if (!isNarrowSheet()) return;
      var head = panel.querySelector("[data-fp-panel-head], .fp-panel-head");
      if (!head || !ev.touches || !ev.touches[0]) return;
      if (!head.contains(ev.target)) return;
      if (ev.target.closest && ev.target.closest("[data-fp-panel-close], .fp-panel-close")) return;
      tracking = true;
      dragging = false;
      velocity = 0;
      startY = ev.touches[0].clientY;
      startX = ev.touches[0].clientX;
      lastY = startY;
      lastT = ev.timeStamp || Date.now();
      startH = panel.offsetHeight || 0;
    }

    function onMove(ev) {
      if (!tracking || !ev.touches || !ev.touches[0]) return;
      var y = ev.touches[0].clientY;
      var x = ev.touches[0].clientX;
      var dy = y - startY;
      var dx = x - startX;
      if (!dragging) {
        if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy)) {
          tracking = false;
          return;
        }
        if (dy <= 8) return;
        dragging = true;
        swallowClick = true;
        panel.setAttribute("data-fp-sheet-dragging", "");
        panel.style.transition = "none";
      }
      if (dy < 0) dy = 0;
      ev.preventDefault();
      var now = ev.timeStamp || Date.now();
      var dt = now - lastT;
      if (dt > 0) velocity = (y - lastY) / dt;
      lastY = y;
      lastT = now;
      panel.style.transform = "translate3d(0, " + dy + "px, 0)";
      var fade = startH ? Math.min(0.4, dy / startH) : 0;
      panel.style.opacity = String(1 - fade);
      if (startH) {
        stage.style.setProperty("--fp-overlay-sheet-h", Math.round(Math.max(0, startH - dy)) + "px");
      }
    }

    function onEnd() {
      if (!tracking) return;
      tracking = false;
      if (!dragging) return;
      dragging = false;
      var dy = lastY - startY;
      if (dy < 0) dy = 0;
      var threshold = startH ? Math.min(Math.max(80, startH * 0.28), 240) : 80;
      var shouldClose = dy > threshold || velocity > 0.65;
      if (reduceMotion()) {
        clearDragStyle();
        if (shouldClose) closePanel();
        else if (startH) stage.style.setProperty("--fp-overlay-sheet-h", Math.round(startH) + "px");
        return;
      }
      if (shouldClose) {
        panel.style.transition = "transform 0.22s ease-out, opacity 0.22s ease-out";
        panel.style.transform = "translate3d(0, 112%, 0)";
        panel.style.opacity = "0";
        var closed = false;
        function finishClose() {
          if (closed) return;
          closed = true;
          panel.removeEventListener("transitionend", finishClose);
          clearDragStyle();
          closePanel();
        }
        panel.addEventListener("transitionend", finishClose);
        window.setTimeout(finishClose, 280);
        return;
      }
      panel.style.transition = "transform 0.22s ease-out, opacity 0.22s ease-out";
      panel.style.transform = "translate3d(0, 0, 0)";
      panel.style.opacity = "1";
      var snapped = false;
      function finishSnap() {
        if (snapped) return;
        snapped = true;
        panel.removeEventListener("transitionend", finishSnap);
        clearDragStyle();
        var h = panel.getBoundingClientRect().height;
        if (h > 0) stage.style.setProperty("--fp-overlay-sheet-h", Math.round(h) + "px");
      }
      panel.addEventListener("transitionend", finishSnap);
      window.setTimeout(finishSnap, 280);
    }

    panel.addEventListener("click", function (ev) {
      if (!swallowClick) return;
      swallowClick = false;
      ev.preventDefault();
      ev.stopPropagation();
    }, true);
    panel.addEventListener("touchstart", onStart, { passive: true });
    panel.addEventListener("touchmove", onMove, { passive: false });
    panel.addEventListener("touchend", onEnd, { passive: true });
    panel.addEventListener("touchcancel", onEnd, { passive: true });
  })();

  document.addEventListener("footprints:reset-view", function () {
    navigateTo({ year: 0, place: "" }, { clearSelection: true, replace: true });
    setListOpen(false);
  });


  /* SSR 已带 data-fp-list-open 时补测 sheet 高度，供图例上移 */
  if (stage && stage.hasAttribute("data-fp-list-open") && panel) {
    window.requestAnimationFrame(function () {
      var h = panel.getBoundingClientRect().height;
      if (h > 0) stage.style.setProperty("--fp-overlay-sheet-h", Math.round(h) + "px");
    });
  }

  /* ------------------------------------------------------------- 启动 */

  loadAll().then(function (data) {
    if (!data) {
      rowsHost.innerHTML =
        '<li class="fp-fail" role="alert">' +
        esc(text("load_failed", "加载失败，请重试。")) +
        "</li>";
      return;
    }
    broadcastData(data);

    var migrated = migrateLegacyQuery();
    var parsed = migrated || parseFootprintsPath(window.location.pathname);
    var q = readQueryLegacy();
    var visitId = (migrated && migrated.visit) || q.visit || "";

    var saved = restoreSession();
    if (saved && saved.path === window.location.pathname && saved.selectedVisitId && !visitId) {
      visitId = saved.selectedVisitId;
    }

    // SSR 已按路径画好时，先对齐状态再按需滚动；无行则重绘。
    if (!rowsHost.querySelector("[data-fp-row]")) {
      applyView(parsed.year || 0, parsed.place || "", {
        visitId: visitId,
        locate: !!visitId,
      });
    } else {
      current = { year: parsed.year || 0, place: parsed.place || "" };
      syncYearChips(current.year);
      if (visitId) {
        selectVisit(visitId, { locate: true, skipNav: true, focus: false });
      }
      broadcastState({
        year: current.year,
        placeId: current.place,
        visitId: selectedVisitId,
        locate: !!visitId,
      });
    }

    if (saved && saved.path === window.location.pathname && panel && saved.panelScrollTop) {
      panel.scrollTop = saved.panelScrollTop;
    }
  });
})();
