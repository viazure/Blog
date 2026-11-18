/**
 * 足迹页交互：年份切换、深链、展开互斥、焦点返回。
 *
 * 数据来源：static/data/footprints/ 分片（scripts/build_footprints.py 产出）。
 * SSR 只渲染默认年份；其余年份切到才 fetch。
 *
 * SSR/JS 必须同步：layouts/_partials/footprints-place-row.html ↔ 本文件的 renderRow，
 * 字段对照见 docs/ssr-js-fields.md。改 markup 或字段请两边一起改。
 */
(function () {
  "use strict";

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
  var ARTICLES = CFG.articles || {};
  var TEXT = CFG.text || {};
  var DEFAULT_CHIP = CFG.defaultChip || "";

  var rowsHost = document.querySelector("[data-fp-rows]");
  var statusEl = document.querySelector("[data-fp-status]");
  var litEl = document.querySelector("[data-fp-lit]");
  var unknownNote = document.querySelector("[data-fp-unknown-note]");
  if (!rowsHost) return;

  var cache = Object.create(null);
  var motionQuery = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;
  var currentChip = DEFAULT_CHIP;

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

  function photosLabel(count) {
    return text("photos_count", "{n} 张照片").replace("{n}", String(count));
  }

  function checkedChip() {
    var radio = document.querySelector('input[name="fpyear"]:checked');
    return radio ? radio.value : DEFAULT_CHIP;
  }

  function setChecked(chip) {
    var radio = document.getElementById("fp-year-" + chip);
    if (radio) radio.checked = true;
    // 溢出下拉里的年份被选中时，标题换成该年份；选回 chips 里的年份就还原「更多年份」。
    var more = document.querySelector("[data-fp-more]");
    var label = document.querySelector("[data-fp-more-label]");
    if (!more || !label) return;
    var picked = more.querySelector('input[name="fpyear"][value="' + chip + '"]');
    if (!picked) {
      label.textContent = text("more_years", "更多年份");
      more.removeAttribute("data-fp-picked");
      return;
    }
    var pickedLabel = more.querySelector('label[for="' + picked.id + '"]');
    label.textContent = pickedLabel ? pickedLabel.textContent : chip;
    more.setAttribute("data-fp-picked", "1");
  }

  /* ------------------------------------------------------------- 渲染 */

  /** 单行，结构与 layouts/_partials/footprints-place-row.html 一致。 */
  function renderRow(row, unknown) {
    var visits = row.visits || [];
    var photos = row.photos || [];
    var links = row.articles || [];
    var when = unknown ? row.region || "" : row.visited_at || "";
    var titles = [];
    links.forEach(function (a) {
      if (a.title && titles.indexOf(a.title) < 0) titles.push(a.title);
    });
    var expandable = photos.length > 0 || links.length > 0 || visits.length > 1;
    var visitIDs = visits
      .map(function (v) {
        return v.id;
      })
      .join(" ");
    var html =
      '<li class="fp-row" id="fp-place-' +
      esc(row.id) +
      '" data-fp-row data-fp-place="' +
      esc(row.id) +
      '" data-fp-visits="' +
      esc(visitIDs) +
      '">';
    var head =
      '<span class="fp-head"><span class="fp-name">' +
      esc(row.name) +
      "</span>" +
      (when ? '<span class="fp-when">' + esc(when) + "</span>" : "") +
      "</span>";
    if (!expandable) {
      return html + '<div class="fp-item fp-item-flat">' + head + "</div></li>";
    }
    var parts = [];
    if (photos.length) parts.push(photosLabel(photos.length));
    parts = parts.concat(titles);
    html +=
      '<details class="fp-item" data-fp-detail><summary class="fp-sum" data-fp-sum>' +
      head +
      '<span class="fp-sub">' +
      esc(parts.join(" · ")) +
      "</span></summary>";
    html += '<div class="fp-body">';
    if (visits.length) {
      html += '<ul class="fp-visits">';
      visits.forEach(function (v) {
        html +=
          '<li id="fp-visit-' +
          esc(v.id) +
          '" data-fp-visit="' +
          esc(v.id) +
          '"><span class="fp-visit-when">' +
          esc(v.span || v.label || "") +
          "</span>" +
          (v.note ? '<span class="fp-visit-note">' + esc(v.note) + "</span>" : "") +
          "</li>";
      });
      html += "</ul>";
    }
    if (photos.length) {
      html += '<div class="fp-shots">';
      photos.forEach(function (p) {
        var alt = p.caption || row.name;
        html +=
          '<img class="fp-shot" src="' +
          esc(p.asset) +
          '" alt="' +
          esc(alt) +
          '"' +
          (p.caption ? ' title="' + esc(p.caption) + '"' : "") +
          ' width="96" height="96" loading="lazy" decoding="async" tabindex="0" role="button"' +
          ' aria-label="' +
          esc(text("photo_open", "打开照片") + "：" + alt) +
          '">';
      });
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
    html += "</div></details></li>";
    return html;
  }

  function renderShard(shard) {
    var unknown = !shard.year && shard.year !== 0;
    var rows = shard.places || [];
    rowsHost.innerHTML = rows
      .map(function (row) {
        return renderRow(row, unknown);
      })
      .join("");
    renderLit(shard.lit);
    if (unknownNote) unknownNote.hidden = !unknown;
    if (reduceMotion()) {
      rowsHost.classList.remove("fp-enter");
      return;
    }
    rowsHost.classList.remove("fp-enter");
    void rowsHost.offsetWidth;
    rowsHost.classList.add("fp-enter");
  }

  function renderLit(lit) {
    if (!litEl) return;
    var names = (lit && lit.short) || [];
    if (!names.length) {
      litEl.hidden = true;
      litEl.textContent = "";
      return;
    }
    litEl.hidden = false;
    litEl.textContent = text("lit_prefix", "本年去过") + "：" + names.join("、");
  }

  function setStatus(html) {
    if (!statusEl) return;
    statusEl.innerHTML = html || "";
    statusEl.hidden = !html;
  }

  /* ------------------------------------------------------------- 数据 */

  function loadChip(chip) {
    if (!chip) return Promise.resolve(null);
    if (Object.prototype.hasOwnProperty.call(cache, chip)) return Promise.resolve(cache[chip]);
    return fetch(BASE + "year-" + chip + ".json")
      .then(function (res) {
        if (!res.ok) throw new Error("bad status");
        return res.json();
      })
      .then(function (json) {
        if (!json) throw new Error("empty");
        cache[chip] = json;
        return json;
      })
      .catch(function () {
        cache[chip] = null;
        return null;
      });
  }

  function showChip(chip, done) {
    if (!chip) return;
    currentChip = chip;
    setChecked(chip);
    loadChip(chip).then(function (shard) {
      if (!shard) {
        rowsHost.innerHTML =
          '<li class="fp-fail" role="alert">' +
          esc(text("load_failed", "加载失败，请重试。")) +
          ' <button type="button" data-fp-retry="' +
          esc(chip) +
          '">' +
          esc(text("retry", "重试")) +
          "</button></li>";
        renderLit(null);
        if (unknownNote) unknownNote.hidden = true;
        if (done) done(false);
        return;
      }
      renderShard(shard);
      // 地图（阶段 C）靠这个事件拿当年前片；页面没有地图时没人监听，无副作用。
      document.dispatchEvent(
        new CustomEvent("footprints:year-loaded", { detail: { chip: chip, shard: shard } })
      );
      if (done) done(true);
    });
  }

  /* ------------------------------------------------------------- 深链 */

  function readParams() {
    var q = new URLSearchParams(window.location.search);
    return { year: q.get("year"), place: q.get("place"), visit: q.get("visit") };
  }

  function writeState(state) {
    try {
      var prev = history.state && history.state.fp ? history.state.fp : {};
      var next = Object.assign({}, prev, state);
      // URL 与 history.state 一起回写：分享链接可用，但用 replaceState 不污染后退栈。
      var q = new URLSearchParams(window.location.search);
      ["year", "place", "visit"].forEach(function (key) {
        if (next[key]) q.set(key, next[key]);
        else q.delete(key);
      });
      var search = q.toString();
      var url = window.location.pathname + (search ? "?" + search : "") + window.location.hash;
      history.replaceState({ fp: next }, "", url);
    } catch (e) {
      /* file:// 或无痕模式下可能失败，忽略。 */
    }
  }

  function scrollToRow(row) {
    if (!row) return;
    var detail = row.querySelector("details[data-fp-detail]");
    if (detail && !detail.open) detail.open = true;
    row.scrollIntoView({ block: "center", behavior: reduceMotion() ? "auto" : "smooth" });
    var summary = row.querySelector("summary[data-fp-sum]");
    if (summary) summary.focus({ preventScroll: true });
  }

  function indexPlace(placeId) {
    var places = INDEX.places || [];
    for (var i = 0; i < places.length; i++) {
      if (places[i].id === placeId) return places[i];
    }
    return null;
  }

  function knownYear(chip) {
    if (chip === "unknown") return !!(INDEX && INDEX.unknown);
    var years = (INDEX && INDEX.years) || [];
    return years.indexOf(Number(chip)) >= 0;
  }

  function applyDeepLink() {
    var params = readParams();
    var year = params.year;
    var place = params.place;
    var visit = params.visit;
    if (!year && !place && !visit) return;

    // 只有地点、没有年份：给该地点出现过的年份清单，不猜最近一年。
    if (place && !year) {
      var entry = indexPlace(place);
      showChip(DEFAULT_CHIP, function () {
        if (!entry) {
          setStatus(esc(text("invalid_place", "没有找到这个地点。")));
          return;
        }
        var links = ((entry.years || [])).map(function (y) {
          return (
            '<a href="?year=' +
            encodeURIComponent(y) +
            "&place=" +
            encodeURIComponent(place) +
            '">' +
            y +
            "</a>"
          );
        });
        if (entry.unknown) {
          links.push(
            '<a href="?year=unknown&place=' +
              encodeURIComponent(place) +
              '">' +
              esc(text("year_unknown", "年份未定")) +
              "</a>"
          );
        }
        setStatus(
          links.length
            ? esc(text("place_years", "这个地点出现在：")) + links.join("、")
            : esc(text("invalid_place", "没有找到这个地点。"))
        );
      });
      return;
    }

    var chip = String(year);
    if (!knownYear(chip)) {
      // 无效年份不静默跳走：留在默认年份，顶部给一行提示。
      setStatus(esc(text("invalid_year", "没有这一年的记录。")));
      return;
    }

    showChip(chip, function (ok) {
      if (!ok) return;
      var row = null;
      if (place) {
        row = document.getElementById("fp-place-" + place);
      } else if (visit) {
        row = document.querySelector('[data-fp-visits~="' + visit + '"]');
      }
      if (!row) {
        if (place || visit) setStatus(esc(text("invalid_place", "没有找到这个地点。")));
        return;
      }
      scrollToRow(row);
    });
  }

  /* ------------------------------------------------------------- 交互 */

  // 展开互斥：同时只开一处。toggle 不冒泡，用捕获阶段接。
  document.addEventListener(
    "toggle",
    function (ev) {
      var detail = ev.target;
      if (!detail || !detail.matches || !detail.matches("details[data-fp-detail]") || !detail.open) {
        return;
      }
      var open = rowsHost.querySelectorAll("details[data-fp-detail][open]");
      for (var i = 0; i < open.length; i++) {
        if (open[i] !== detail) open[i].open = false;
      }
      var row = detail.closest("[data-fp-row]");
      if (row) {
        writeState({ year: currentChip, place: row.getAttribute("data-fp-place"), visit: null });
      }
    },
    true
  );

  document.addEventListener("change", function (ev) {
    var radio = ev.target;
    if (!radio || !radio.matches || !radio.matches('input[name="fpyear"]')) return;
    setStatus("");
    writeState({ year: radio.value, place: null, visit: null });
    // 从溢出下拉里选完就收起，不等点空白处。
    var open = document.querySelector("[data-fp-more][open]");
    if (open) open.removeAttribute("open");
    showChip(radio.value);
  });

  document.addEventListener("click", function (ev) {
    var retry = ev.target && ev.target.closest && ev.target.closest("[data-fp-retry]");
    if (!retry) return;
    var chip = retry.getAttribute("data-fp-retry");
    delete cache[chip];
    showChip(chip);
  });

  // 缩略图是 role=button 的 <img>：键盘 Enter/Space 转成 click 交给灯箱。
  document.addEventListener("keydown", function (ev) {
    if (ev.key !== "Enter" && ev.key !== " ") return;
    var el = ev.target;
    if (!el || !el.classList || !el.classList.contains("fp-shot")) return;
    ev.preventDefault();
    el.click();
  });

  window.addEventListener("popstate", function (ev) {
    var state = ev.state && ev.state.fp;
    if (!state || !state.year) return;
    setStatus("");
    showChip(String(state.year), function (ok) {
      if (!ok || !state.place) return;
      scrollToRow(document.getElementById("fp-place-" + state.place));
    });
  });

  applyDeepLink();

  /* --------------------------------------------------------- 标题栏胶囊 */

  (function initFpNav() {
    var nav = document.querySelector("[data-fp-nav]");
    if (!nav) return;

    var collapseBtn = nav.querySelector("[data-fp-nav-collapse]");
    var expandBtn = nav.querySelector("[data-fp-nav-expand]");
    var menuTrigger = nav.querySelector("#menu-trigger");
    var stage = document.querySelector(".fp-stage");
    var manualCompact = false;
    var mqMobile =
      window.matchMedia && window.matchMedia("(max-width: 768px)");

    function isMobile() {
      return !!(mqMobile && mqMobile.matches);
    }

    function setMode(mode) {
      nav.setAttribute("data-fp-nav-mode", mode);
      if (collapseBtn) collapseBtn.setAttribute("aria-expanded", mode === "expanded" ? "true" : "false");
      if (expandBtn) expandBtn.setAttribute("aria-expanded", mode === "expanded" ? "true" : "false");
    }

    /** 假定当前已是 expanded；量是否装得下单行大胶囊。 */
    function measureNeedsCompact() {
      void nav.offsetWidth;
      if (nav.scrollWidth > nav.clientWidth + 2) return true;
      var links = nav.querySelector(".trigger-container");
      if (!links) return false;
      // 高度明显超过单行（含内边距）才算折行；子项 offsetTop 差几 px 是基线对齐，不算。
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
      // 等一帧再量，避免刚切 expanded 时宽度还是紧凑态的。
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

    // 窄屏：Escape 关全屏菜单，焦点回菜单标签。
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
})();
