/**
 * 足迹地图适配层：腾讯位置服务 JavaScript API GL 为主，Mapbox GL JS 单向降级备用。
 *
 * 边界：
 *   - 清单里的坐标一律 WGS84。腾讯底图是 GCJ-02，所以**只在腾讯路径**里用
 *     assets/js/gcj02.js 转一次（点位与边界都是）；Mapbox 路径直接用 WGS84，不转。
 *   - 底图是页面/会话级选择，不是年份级：默认腾讯；腾讯脚本/初始化失败才单向降级
 *     Mapbox，同一会话不再回退腾讯。切年只重画点位/边界，不重选 provider、不重建底图。
 *   - 不因「有境外点」改走 Mapbox；源坐标不改，渲染按当前 provider 转显示坐标。
 *   - 不调用 PlaceSearch / Geocoder，也不加载腾讯的 service 库（额度与隐私都不需要）。
 *   - 页面里不写死 Key；两个 Key 都没有时保持失败态，不请求外部脚本、不发坐标。
 *   - 区划浅底只用自己托管的 GeoJSON，不用厂商边界接口。
 *
 * 交互：
 *   - 滚轮永不劫持页面：腾讯 scrollable=false；Mapbox scrollZoom 关闭。
 *   - 触摸端默认锁住拖动，地图内右下角一颗 ≥44px 的 pill 切换「启用地图拖动 / 锁定地图」；
 *     桌面不出现这颗按钮（鼠标直接拖），另有放大/缩小按钮（滚轮仍不劫持页面）。
 *   - 照片钉开灯箱并选中封面到访；水滴钉只选中最近到访，不再靠气泡做主路径。
 *   - 深色：腾讯用内置主题 DARK（setMapStyleId），Mapbox 换官方 dark 样式（setStyle）；
 *     html.dark 与系统暗色都切，切主题只改样式不重挂地图。
 *   - 两家的官方 LOGO / 版权标识都保留，不隐藏。
 *   - 加载失败或超时 → 一行「地图加载失败，重试」，不留 260/420 空白框。
 *   - 钉子定位 transform 与悬停 scale 分开，避免 replan 时从远处飞入。
 */

/** 官方 DEFAULT_CONTROL_ID 只有 SCALE、ZOOM、ROTATION。去掉默认 Zoom 和旋转，保留比例尺。 */
function tencentDefaultControlIdsToRemove() {
  return ["ZOOM", "ROTATION"];
}

function removeTencentDefaultControls(map, TMap) {
  if (!map || !TMap || !TMap.constants || !TMap.constants.DEFAULT_CONTROL_ID) return;
  var ids = TMap.constants.DEFAULT_CONTROL_ID;
  tencentDefaultControlIdsToRemove().forEach(function (name) {
    try {
      if (ids[name]) map.removeControl(ids[name]);
    } catch (err) {
      /* 旧 SDK 无此控件时忽略 */
    }
  });
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    tencentDefaultControlIdsToRemove: tencentDefaultControlIdsToRemove,
    removeTencentDefaultControls: removeTencentDefaultControls,
  };
}

(function () {
  "use strict";

  if (typeof document === "undefined") return;

  var host = document.querySelector("[data-fp-map]");
  if (!host) return;

  var TENCENT_KEY = host.getAttribute("data-tencent-key") || "";
  var MAPBOX_TOKEN = host.getAttribute("data-mapbox-token") || "";
  var GEO_BASE = host.getAttribute("data-geo-base") || "";
  var GEO_ASSET = host.getAttribute("data-geo-asset") || "";
  var FAILED_TEXT = host.getAttribute("data-text-failed") || "地图加载失败";
  var TEXT = {
    retry: host.getAttribute("data-text-retry") || "重试",
    inList: host.getAttribute("data-text-inlist") || "在列表中查看",
    dragOn: host.getAttribute("data-text-drag") || "启用地图拖动",
    dragOff: host.getAttribute("data-text-lock") || "锁定地图",
    close: host.getAttribute("data-text-close") || "关闭地图气泡",
  };

  // 腾讯内置主题与 key 无关，不必在控制台绑定自定义样式；浅色取更安静的 LIGHT。
  var TENCENT_DARK_STYLE = "DARK";
  var TENCENT_LIGHT_STYLE = "LIGHT";
  var TENCENT_SRC = "https://map.qq.com/api/gljs?v=1.exp&key=";
  var MAPBOX_VERSION = "v3.35.0";
  var MAPBOX_JS = "https://api.mapbox.com/mapbox-gl-js/" + MAPBOX_VERSION + "/mapbox-gl.js";
  var MAPBOX_CSS = "https://api.mapbox.com/mapbox-gl-js/" + MAPBOX_VERSION + "/mapbox-gl.css";
  var MAPBOX_LIGHT_STYLE = "mapbox://styles/mapbox/streets-v12";
  var MAPBOX_DARK_STYLE = "mapbox://styles/mapbox/dark-v11";
  // Mapbox GL JS 体积大，本机偶发要十几秒；12s 会把成功请求误判成失败。
  var SCRIPT_TIMEOUT = 45000;
  var canvas = host.querySelector("[data-fp-map-canvas]");
  var failBox = host.querySelector("[data-fp-map-fail]");
  var loadingBox = host.querySelector("[data-fp-map-loading]");
  var grip = host.querySelector("[data-fp-map-grip]");
  var zoomBox = host.querySelector("[data-fp-map-zoom]");
  var zoomInBtn = host.querySelector("[data-fp-zoom-in]");
  var zoomOutBtn = host.querySelector("[data-fp-zoom-out]");
  var stage = host.closest(".fp-stage");
  var listToggle = document.querySelector("[data-fp-list-toggle]");
  var listClose = document.querySelector("[data-fp-list-close]");
  var gcj = window.FootprintsGcj;

  var planApi = window.FootprintsMapPlan;
  var state = {
    map: null,
    provider: "", // "" | "tencent" | "mapbox"
    // 选路原因：default | fallback-error（调试用，不影响切年重画）
    providerReason: "default",
    data: null,
    rows: Object.create(null), // placeId → place pin row
    visits: Object.create(null), // visitId → visit row
    points: [],
    markers: [],
    markerLayer: null,
    boundaryLayer: null,
    infoWindow: null,
    popup: null,
    DomOverlay: null,
    selectedVisitId: "",
    selectedPlaceId: "",
    // 腾讯脚本失败过一次就别再试它，免得每次重试都先等超时；同一会话不再回退腾讯。
    tencentBroken: false,
    pinSyncBound: false,
  };

  var booting = false;
  var chain = Promise.resolve();
  var scriptPool = Object.create(null);

  // 两个 Key 都没有、没有容器或没拿到转换模块：保持一行失败态，不请求外部、不发坐标。
  if ((!TENCENT_KEY && !MAPBOX_TOKEN) || !canvas || !gcj) {
    if (loadingBox) loadingBox.hidden = true;
    if (failBox) failBox.hidden = false;
    if (canvas) canvas.hidden = true;
    if (grip) grip.hidden = true;
    if (zoomBox) zoomBox.hidden = true;
    host.setAttribute("data-fp-map-state", "failed");
    var deadRetry = failBox && failBox.querySelector("[data-fp-map-retry]");
    if (deadRetry) deadRetry.disabled = true;
    return;
  }

  /* ------------------------------------------------------------- 环境 */

  function reducedMotion() {
    return (
      window.matchMedia &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  }

  function isDark() {
    var root = document.documentElement;
    if (root.classList.contains("dark")) return true;
    if (root.classList.contains("light")) return false;
    return !!(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  }

  function isTouch() {
    return !!(window.matchMedia && window.matchMedia("(hover: none) and (pointer: coarse)").matches);
  }

  function cssVar(name) {
    var cs = window.getComputedStyle(host);
    return (cs.getPropertyValue(name) || "").trim();
  }

  /** 区划浅底的填充/描边（含透明度）由 SCSS 下发，脚本不另写色值。 */
  function boundaryColors() {
    return { fill: cssVar("--fp-map-fill"), stroke: cssVar("--fp-map-stroke") };
  }

  /* --------------------------------------------------------- 失败与容器 */

  function showLoading() {
    if (failBox) failBox.hidden = true;
    if (loadingBox) loadingBox.hidden = false;
    // 加载中仍留着画布：脚本起来后直接画进去，别先收成空框。
    if (canvas) canvas.hidden = false;
    host.setAttribute("data-fp-map-state", "loading");
  }

  function hideLoading() {
    if (loadingBox) loadingBox.hidden = true;
  }

  function showFail() {
    hideLoading();
    if (canvas) canvas.hidden = true;
    if (grip) grip.hidden = true;
    if (zoomBox) zoomBox.hidden = true;
    if (failBox) {
      failBox.hidden = false;
      // 文案统一为一行「地图加载失败，重试」，重试按钮可点。
      var btn = failBox.querySelector("[data-fp-map-retry]");
      if (btn) btn.disabled = false;
    }
    host.setAttribute("data-fp-map-state", "failed");
    if (FAILED_TEXT && failBox) {
      var textNode = failBox.firstChild;
      if (textNode && textNode.nodeType === 3) textNode.textContent = FAILED_TEXT + " ";
    }
  }

  function hideFail() {
    hideLoading();
    if (failBox) failBox.hidden = true;
    if (canvas) canvas.hidden = false;
    host.setAttribute("data-fp-map-state", "ready");
  }

  /* --------------------------------------------------------- 脚本加载 */

  function loadScript(src, isReady) {
    if (isReady()) return Promise.resolve();
    if (scriptPool[src]) return scriptPool[src];
    scriptPool[src] = new Promise(function (resolve, reject) {
      var settled = false;
      var timer = setTimeout(function () {
        settle(reject, new Error("script timeout"));
      }, SCRIPT_TIMEOUT);

      function settle(fn, arg) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        // 失败不缓存，重试时会重新请求。
        if (fn === reject) delete scriptPool[src];
        fn(arg);
      }

      var el = document.createElement("script");
      el.src = src;
      el.async = true;
      el.onload = function () {
        if (!isReady()) {
          settle(reject, new Error("script missing global"));
          return;
        }
        settle(resolve);
      };
      el.onerror = function () {
        settle(reject, new Error("script error"));
      };
      document.head.appendChild(el);
    });
    return scriptPool[src];
  }

  function loadMapboxCss() {
    if (document.querySelector("[data-fp-mapbox-css]")) return;
    var link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = MAPBOX_CSS;
    link.setAttribute("data-fp-mapbox-css", "");
    document.head.appendChild(link);
  }

  /* ------------------------------------------------------------- 选路 */

  /** 页面/会话级选路：有腾讯 Key 且未失败 → tencent；否则有 Mapbox → mapbox。
      不看点是否境外；切年不得调用此函数重选（见 ensureMap）。 */
  function planProvider() {
    if (TENCENT_KEY && !state.tencentBroken) return "tencent";
    if (MAPBOX_TOKEN) return "mapbox";
    return "";
  }

  /* ------------------------------------------------------------- 地图 */


  function syncEmptyHint(points) {
    var el = document.querySelector("[data-fp-map-empty]");
    if (!el) return;
    var has = (points || []).length > 0;
    if (has) el.setAttribute("hidden", "");
    else el.removeAttribute("hidden");
  }

  function createTencentMap() {
    var TMap = window.TMap;
    var touch = isTouch();
    if (!canvas.id) canvas.id = "fp-map-canvas";
    state.map = new TMap.Map(canvas.id, {
      center: new TMap.LatLng(35.5, 104.2),
      zoom: 4,
      // 索引图保持 2D：俯仰 0、不旋转。
      viewMode: "2D",
      pitch: 0,
      rotation: 0,
      // 滚轮永不劫持页面；触摸端默认锁住拖动，靠 pill 显式开。
      scrollable: false,
      draggable: !touch,
      touchZoomable: !touch,
      doubleClickZoom: !touch,
      mapStyleId: isDark() ? TENCENT_DARK_STYLE : TENCENT_LIGHT_STYLE,
    });
    // 只用自定义 +/-，并去掉默认旋转控件；保留 LOGO / 版权 / 比例尺。
    removeTencentDefaultControls(state.map, TMap);
    state.provider = "tencent";
    return whenMapIdle();
  }

  function createMapboxMap() {
    var mapboxgl = window.mapboxgl;
    mapboxgl.accessToken = MAPBOX_TOKEN;
    var touch = isTouch();
    state.map = new mapboxgl.Map({
      container: canvas,
      style: isDark() ? MAPBOX_DARK_STYLE : MAPBOX_LIGHT_STYLE,
      center: [104.2, 35.5],
      zoom: 3.2,
      pitch: 0,
      bearing: 0,
      // 2D 索引图：不要倾斜、不要旋转；滚轮不劫持页面。
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      scrollZoom: false,
      dragPan: !touch,
      touchZoomRotate: !touch,
      doubleClickZoom: !touch,
      // 官方 attribution 必须保留（Mapbox 的授权要求）。
      attributionControl: true,
    });
    state.provider = "mapbox";
    // 换样式会丢掉图层：浅底在 style.load 里按当前分片重建；DOM 标注不受影响。
    // 容器尺寸若在 style 就绪前是 0，这里补一次 resize，避免首屏只有图钉没有瓦片。
    state.map.on("style.load", function () {
      if (state.provider === "mapbox" && state.shard) drawBoundary(state.shard);
      resizeMap();
    });
    return whenMapIdle();
  }

  /**
   * style / 瓦片就绪后再继续：先 resize，再等 idle（或腾讯 tilesloaded）。
   * 过早 fitBounds 容易画出「有图钉、底图空白」的首屏。
   */
  function whenMapIdle() {
    return new Promise(function (resolve) {
      if (!state.map) {
        resolve();
        return;
      }
      resizeMap();
      var settled = false;
      function finish() {
        if (settled) return;
        settled = true;
        resizeMap();
        resolve();
      }

      if (state.provider === "mapbox") {
        var map = state.map;
        function waitIdle() {
          resizeMap();
          if (typeof map.areTilesLoaded === "function" && map.areTilesLoaded()) {
            finish();
            return;
          }
          map.once("idle", finish);
          // 已经 idle 时 once 不会立刻触发，短延迟再确认一次。
          setTimeout(function () {
            if (typeof map.areTilesLoaded === "function" && map.areTilesLoaded()) finish();
          }, 0);
        }
        if (typeof map.isStyleLoaded === "function" && map.isStyleLoaded()) {
          waitIdle();
        } else {
          map.once("load", waitIdle);
        }
        setTimeout(finish, 8000);
        return;
      }

      var tmap = state.map;
      function onTiles() {
        try {
          if (tmap && typeof tmap.off === "function") tmap.off("tilesloaded", onTiles);
        } catch (e) {
          /* 卸监听失败也不阻塞 */
        }
        finish();
      }
      try {
        if (tmap && typeof tmap.on === "function") tmap.on("tilesloaded", onTiles);
        else {
          finish();
          return;
        }
      } catch (e) {
        finish();
        return;
      }
      setTimeout(onTiles, 2500);
    });
  }

  function resizeMap() {
    if (!state.map) return;
    try {
      if (typeof state.map.resize === "function") state.map.resize();
    } catch (e) {
      /* 容器尺寸变了再试一次即可 */
    }
  }

  function isNarrow() {
    return !!(window.matchMedia && window.matchMedia("(max-width: 768px)").matches);
  }

  /** fitBounds 的边距：避开标题栏、右侧列表/「记录」开关与底部缩放；按照片钉半径留白。 */
  function fitPadding() {
    var pinR = Math.ceil((planApi ? planApi.pinDiameter(isNarrow()) : 62) / 2);
    var base = 56 + pinR;
    var pad = { top: base, right: base, bottom: 72 + pinR, left: base };
    if (window.matchMedia("(min-width: 769px)").matches) {
      if (stage && stage.hasAttribute("data-fp-list-open")) {
        var list = stage.querySelector(".fp-list");
        var w = list ? list.getBoundingClientRect().width : 0;
        pad.right = Math.max(base, Math.round(w + 28 + pinR));
      } else {
        // 列表关闭：右侧按「记录」开关宽度让位，与标题栏避让一致。
        var toggle = document.querySelector("[data-fp-list-toggle]");
        var tw = toggle && !toggle.hidden ? toggle.getBoundingClientRect().width : 72;
        pad.right = Math.max(base, Math.round(tw + 28 + pinR));
      }
    }
    return pad;
  }

  function zoomBy(delta) {
    if (!state.map) return;
    try {
      if (state.provider === "tencent" && typeof state.map.getZoom === "function") {
        state.map.setZoom(state.map.getZoom() + delta);
      } else if (state.provider === "mapbox") {
        if (delta > 0 && state.map.zoomIn) state.map.zoomIn();
        else if (delta < 0 && state.map.zoomOut) state.map.zoomOut();
      }
    } catch (e) {
      /* 缩放失败不打断页面 */
    }
  }

  function setListOpen(on) {
    if (!stage) return;
    if (on) stage.setAttribute("data-fp-list-open", "");
    else stage.removeAttribute("data-fp-list-open");
    if (listToggle) {
      listToggle.hidden = !!on;
      listToggle.setAttribute("aria-expanded", on ? "true" : "false");
    }
    // 列表开合会改可用视野：先 resize，再按新 padding 重 fit（不闪加载中）。
    window.requestAnimationFrame(function () {
      resizeMap();
      if (state.map && state.data) refitCurrent();
    });
  }

  /**
   * 触摸端默认锁拖动：腾讯/Mapbox 画布仍会截获 touch，导致从地图区起滑无法滚页面。
   * data-fp-map-drag=off 时由 CSS 让画布 pointer-events:none，钉与 grip/zoom 保持可点。
   */
  function syncMapDragAttr(dragOn) {
    if (!host) return;
    if (!isTouch()) {
      host.removeAttribute("data-fp-map-drag");
      return;
    }
    host.setAttribute("data-fp-map-drag", dragOn ? "on" : "off");
  }

  function afterMapReady() {
    if (grip && isTouch()) {
      grip.hidden = false;
      grip.textContent = TEXT.dragOn;
      grip.setAttribute("aria-pressed", "false");
      syncMapDragAttr(false);
    }
    if (zoomBox) zoomBox.hidden = false;
    hideFail();
    if (!reducedMotion()) {
      canvas.classList.add("fp-map-fade");
    }
    resizeMap();
  }

  function bootTencent() {
    return loadScript(TENCENT_SRC + encodeURIComponent(TENCENT_KEY), function () {
      return !!window.TMap;
    }).then(function () {
      return createTencentMap();
    });
  }

  function bootMapbox() {
    loadMapboxCss();
    return loadScript(MAPBOX_JS, function () {
      return !!window.mapboxgl;
    }).then(function () {
      return createMapboxMap();
    });
  }

  function destroyMap() {
    if (!state.map) return;
    clearMarkers();
    try {
      if (state.boundaryLayer) state.boundaryLayer.setMap(null);
      if (state.infoWindow) state.infoWindow.destroy();
    } catch (e) {
      /* 销毁失败不阻塞重建 */
    }
    try {
      if (state.popup) state.popup.remove();
    } catch (e) {
      /* 同上 */
    }
    try {
      if (state.provider === "tencent") state.map.destroy();
      else state.map.remove();
    } catch (e) {
      /* 同上 */
    }
    state.map = null;
    state.provider = "";
    state.markers = [];
    state.points = [];
    state.markerLayer = null;
    state.boundaryLayer = null;
    state.infoWindow = null;
    state.popup = null;
    state.DomOverlay = null;
    state.pinSyncBound = false;
    blankClickBound = false;
    if (canvas) {
      canvas.innerHTML = "";
      canvas.removeAttribute("id");
    }
  }

  function ensureMap() {
    // 已有可用地图：切年只重画点位/边界，不重选 provider、不销毁重建底图。
    if (state.map && state.provider) return Promise.resolve();

    var provider = planProvider();
    if (!provider) return Promise.reject(new Error("no map key"));

    destroyMap();
    if (provider === "mapbox") {
      state.providerReason = state.tencentBroken ? "fallback-error" : "default";
      return bootMapbox().then(afterMapReady);
    }

    state.providerReason = "default";
    return bootTencent()
      .then(afterMapReady)
      .catch(function (err) {
        state.tencentBroken = true;
        state.providerReason = "fallback-error";
        if (!MAPBOX_TOKEN) throw err;
        destroyMap();
        return bootMapbox().then(afterMapReady);
      });
  }

  /* ------------------------------------------------------------- 主题 */

  function pinImage() {
    // 颜色同样由 SCSS 下发（--fp-map-pin / --fp-map-pin-ring），脚本只负责拼 SVG。
    var fill = cssVar("--fp-map-pin");
    var ring = cssVar("--fp-map-pin-ring");
    var svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="22" height="28" viewBox="0 0 22 28">' +
      '<path d="M11 26.5C11 26.5 2.2 16.4 2.2 10.1A8.8 8.8 0 0 1 19.8 10.1C19.8 16.4 11 26.5 11 26.5Z" ' +
      'fill="' + fill + '" stroke="' + ring + '" stroke-width="1.4"/>' +
      '<circle cx="11" cy="10" r="3.1" fill="' + ring + '"/></svg>';
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  }

  function syncStyle() {
    if (!state.map) return;
    if (state.provider === "tencent") {
      state.map.setMapStyleId(isDark() ? TENCENT_DARK_STYLE : TENCENT_LIGHT_STYLE);
      // 水滴钉颜色跟着主题走；照片钉白边不变。只换样式，不重挂地图。
      refreshMarkerChrome();
      return;
    }
    state.map.setStyle(isDark() ? MAPBOX_DARK_STYLE : MAPBOX_LIGHT_STYLE);
    refreshMarkerChrome();
  }

  function pinButton(entry) {
    if (!entry) return null;
    if (entry.pin) return entry.pin;
    if (entry.el && entry.el._pin) return entry.el._pin;
    if (entry.el && entry.el.classList && entry.el.classList.contains("fp-pin")) return entry.el;
    return entry.el ? entry.el.querySelector(".fp-pin") : null;
  }

  function refreshMarkerChrome() {
    var pin = pinImage();
    state.markers.forEach(function (entry) {
      var el = pinButton(entry);
      if (!el) return;
      if (el.classList.contains("fp-pin--tear")) {
        el.style.backgroundImage = 'url("' + pin + '")';
      }
    });
    syncLinkedPins();
  }

  /* ------------------------------------------------------------- 点位 */

  function clearMarkers() {
    state.markers.forEach(function (entry) {
      try {
        if (!entry) return;
        if (entry.mb && entry.mb.remove) entry.mb.remove();
        if (entry.overlay && entry.overlay.setMap) entry.overlay.setMap(null);
      } catch (e) {
        /* 卸钉失败不阻塞 */
      }
    });
    state.markers = [];
  }

  function clearOverlays() {
    if (!state.map) return;
    clearMarkers();
    closeInfo();
  }

  function indexData(data) {
    state.rows = Object.create(null);
    state.visits = Object.create(null);
    ((data && data.places) || []).forEach(function (row) {
      if (row && row.id) state.rows[row.id] = row;
    });
    ((data && data.visits) || []).forEach(function (row) {
      if (row && row.id) state.visits[row.id] = row;
    });
  }

  function collectPoints(data) {
    var places = (data && data.places) || [];
    var points = [];
    places.forEach(function (row) {
      if (!row || !row.id) return;
      var loc = row.public_location;
      if (!loc || loc.crs !== "WGS84") return; // 无坐标：不上图，列表里也不提示
      var lng = Number(loc.lng);
      var lat = Number(loc.lat);
      if (!isFinite(lng) || !isFinite(lat)) return;
      points.push({ id: row.id, row: row, lng: lng, lat: lat });
    });
    return points;
  }

  function ensureTencentOverlayClass() {
    if (state.DomOverlay || !window.TMap || !window.TMap.DOMOverlay) return state.DomOverlay;
    var TMap = window.TMap;
    function FpPinOverlay(options) {
      TMap.DOMOverlay.call(this, options);
    }
    FpPinOverlay.prototype = new TMap.DOMOverlay();
    FpPinOverlay.prototype.onInit = function (options) {
      this.position = options.position;
      this.el = options.el;
      this.anchorMode = options.anchorMode || "center";
      this.offsetX = options.offsetX || 0;
      this.offsetY = options.offsetY || 0;
    };
    FpPinOverlay.prototype.createDOM = function () {
      return this.el;
    };
    FpPinOverlay.prototype.updateDOM = function () {
      if (!this.map || !this.dom) return;
      var pixel = this.map.projectToContainer(this.position);
      var w = this.dom.offsetWidth || 62;
      var h = this.dom.offsetHeight || 62;
      var ax = w / 2;
      var ay = this.anchorMode === "bottom" ? h : h / 2;
      // 定位 transform 写在外壳上，悬停 scale 只动内部 .fp-pin，避免互相覆盖与飞入动画。
      this.dom.style.transform =
        "translate(" +
        (pixel.x - ax + this.offsetX) +
        "px, " +
        (pixel.y - ay + this.offsetY) +
        "px)";
    };
    state.DomOverlay = FpPinOverlay;
    return state.DomOverlay;
  }

  function photosLabel(n) {
    return String(n) + " 张照片";
  }

  function createPinElement(plan) {
    // 外壳只负责定位；内部按钮承担悬停 scale，避免与腾讯 overlay 的 translate 打架。
    var wrap = document.createElement("div");
    wrap.className = "fp-pin-wrap";
    wrap.style.zIndex = String(10 + (plan.z || 1));

    var el = document.createElement("button");
    el.type = "button";
    el.className = "fp-pin";
    if (plan.type === "tear") {
      el.classList.add("fp-pin--tear");
      el.setAttribute("aria-label", (plan.row && plan.row.name) || "");
      el.style.backgroundImage = 'url("' + pinImage() + '")';
    } else if (plan.type === "photo") {
      el.classList.add("fp-pin--photo");
      el.setAttribute(
        "aria-label",
        ((plan.row && plan.row.name) || "") + "，" + photosLabel(plan.count || 0)
      );
      var img = document.createElement("img");
      img.className = "fp-pin-img";
      img.src = plan.cover;
      img.alt = "";
      img.draggable = false;
      img.setAttribute("aria-hidden", "true");
      el.appendChild(img);
    } else if (plan.type === "cluster") {
      el.classList.add("fp-pin--cluster");
      el.setAttribute("aria-label", photosLabel(plan.count || 0));
      var cimg = document.createElement("img");
      cimg.className = "fp-pin-img";
      cimg.src = plan.cover || "";
      cimg.alt = "";
      cimg.draggable = false;
      cimg.setAttribute("aria-hidden", "true");
      el.appendChild(cimg);
      var badge = document.createElement("span");
      badge.className = "fp-pin-count";
      badge.textContent = String(plan.count || 0);
      el.appendChild(badge);
    }
    el.addEventListener("click", function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      onPinClick(plan, el);
    });
    el.addEventListener("focus", function () {
      el.classList.add("is-raised");
      syncLinkedPins();
    });
    el.addEventListener("blur", function () {
      el.classList.remove("is-raised");
      syncLinkedPins();
    });
    wrap.appendChild(el);
    wrap._pin = el;
    return wrap;
  }

  function projectPoints(points) {
    var out = [];
    if (!state.map) return out;
    if (state.provider === "tencent") {
      var TMap = window.TMap;
      points.forEach(function (point) {
        var local = gcj.fromPublicLocation(point.row.public_location);
        if (!local) return;
        var position = new TMap.LatLng(local.lat, local.lng);
        var pixel = state.map.projectToContainer(position);
        out.push({
          id: point.id,
          row: point.row,
          lng: point.lng,
          lat: point.lat,
          position: position,
          x: pixel.x,
          y: pixel.y,
        });
      });
      return out;
    }
    points.forEach(function (point) {
      // Mapbox 底图是 WGS84：清单原值直接用，不做加偏。
      var pixel = state.map.project([point.lng, point.lat]);
      out.push({
        id: point.id,
        row: point.row,
        lng: point.lng,
        lat: point.lat,
        position: [point.lng, point.lat],
        x: pixel.x,
        y: pixel.y,
      });
    });
    return out;
  }

  function paintMarkers(planned) {
    clearMarkers();
    if (!state.map || !planned || !planned.length) return;
    if (state.provider === "tencent") {
      var Overlay = ensureTencentOverlayClass();
      if (!Overlay) return;
      planned.forEach(function (plan) {
        var el = createPinElement(plan);
        var member = plan.members && plan.members[0];
        var position = plan.type === "cluster"
          ? (member && member.position) || plan.position
          : (plan.members[0] && plan.members[0].position);
        if (!position && member) {
          var local = gcj.fromPublicLocation(member.row.public_location);
          if (local) position = new window.TMap.LatLng(local.lat, local.lng);
        }
        if (!position) return;
        var overlay = new Overlay({
          map: state.map,
          position: position,
          el: el,
          anchorMode: plan.type === "tear" ? "bottom" : "center",
          offsetX: plan.offsetX || 0,
          offsetY: plan.offsetY || 0,
        });
        state.markers.push({
          el: el,
          pin: el._pin,
          plan: plan,
          overlay: overlay,
          placeId: plan.row && plan.row.id,
        });
      });
      return;
    }
    var mapboxgl = window.mapboxgl;
    planned.forEach(function (plan) {
      var el = createPinElement(plan);
      var lng = plan.lng;
      var lat = plan.lat;
      if (plan.type === "cluster" && plan.members && plan.members[0]) {
        lng = plan.members[plan.members.length - 1].lng;
        lat = plan.members[plan.members.length - 1].lat;
      } else if (plan.members && plan.members[0]) {
        lng = plan.members[0].lng;
        lat = plan.members[0].lat;
      }
      // Mapbox 点位应直接用 WGS84 的 [lng, lat]
      var marker = new mapboxgl.Marker({
        element: el,
        anchor: plan.type === "tear" ? "bottom" : "center",
        offset: [plan.offsetX || 0, plan.offsetY || 0],
      })
        .setLngLat([lng, lat])
        .addTo(state.map);
      state.markers.push({
        el: el,
        pin: el._pin,
        plan: plan,
        mb: marker,
        placeId: plan.row && plan.row.id,
      });
    });
  }

  function replanPins() {
    if (!state.map || !state.points.length || !planApi) return;
    var projected = projectPoints(state.points);
    var planned = planApi.planMarkers(projected, {
      diameter: planApi.pinDiameter(isNarrow()),
      fanPx: 5,
    });
    paintMarkers(planned);
    syncLinkedPins();
  }

  function bindPinSync() {
    if (!state.map || state.pinSyncBound) return;
    state.pinSyncBound = true;
    var repl = function () {
      replanPins();
    };
    if (state.provider === "mapbox") {
      state.map.on("moveend", repl);
      state.map.on("zoomend", repl);
      return;
    }
    try {
      state.map.on("idle", repl);
    } catch (e) {
      /* 旧 SDK */
    }
  }

  function fitToPoints(points) {
    if (!points.length) return Promise.resolve();
    if (state.provider === "tencent") {
      var TMap = window.TMap;
      var bounds = new TMap.LatLngBounds();
      var any = false;
      points.forEach(function (point) {
        var local = gcj.fromPublicLocation(point.row.public_location);
        if (!local) return;
        bounds.extend(new TMap.LatLng(local.lat, local.lng));
        any = true;
      });
      if (!any) return Promise.resolve();
      return whenMapIdle().then(function () {
        if (!state.map || state.provider !== "tencent") return;
        state.map.fitBounds(bounds, { padding: fitPadding(), maxZoom: 12 });
        replanPins();
      });
    }
    var mapboxgl = window.mapboxgl;
    var mbBounds = new mapboxgl.LngLatBounds();
    points.forEach(function (point) {
      mbBounds.extend([point.lng, point.lat]);
    });
    return whenMapIdle().then(function () {
      if (!state.map || state.provider !== "mapbox") return;
      state.map.fitBounds(mbBounds, { padding: fitPadding(), maxZoom: 12 });
      replanPins();
    });
  }

  function drawPoints(points) {
    syncEmptyHint(points);
    state.points = points;
    bindPinSync();
    bindMapBlankClick();
    replanPins();
    return fitToPoints(points);
  }

  function lightboxItemsForVisit(visit) {
    var photos = (visit && visit.photos) || [];
    var placeName = (visit && visit.name) || "";
    return photos
      .filter(function (p) {
        return p && p.asset;
      })
      .map(function (p) {
        return { src: p.asset, title: p.caption || placeName };
      });
  }

  function requestFocusVisit(detail) {
    document.dispatchEvent(new CustomEvent("footprints:focus-visit", { detail: detail || {} }));
  }

  function openVisitLightbox(visitId, startIndex, returnFocus) {
    var visit = state.visits[visitId];
    if (!visit) return;
    var items = lightboxItemsForVisit(visit);
    if (!items.length) return;
    var api = window.SiteLightbox;
    if (!api || typeof api.open !== "function") return;
    var focusEl =
      returnFocus ||
      document.querySelector('#fp-visit-' + visitId + ' .fp-shot') ||
      document.getElementById("fp-visit-" + visitId);
    api.open(items, startIndex || 0, { returnFocus: focusEl });
  }

  function onPinClick(plan) {
    var action = planApi ? planApi.planPinAction(plan) : { action: "none" };
    if (action.action === "lightbox") {
      closeInfo();
      requestFocusVisit({
        visitId: action.visitId,
        placeId: action.placeId,
        locate: true,
        openLightbox: true,
        lightboxStart: action.start || 0,
      });
      return;
    }
    if (action.action === "select") {
      closeInfo();
      requestFocusVisit({
        visitId: action.visitId,
        placeId: action.placeId,
        locate: true,
      });
      return;
    }
    if (action.action === "cluster") {
      handleClusterClick(plan);
    }
  }

  function handleClusterClick(plan) {
    var members = plan.members || [];
    if (!members.length || !state.map) return;
    var zoom = 0;
    try {
      zoom = state.map.getZoom ? state.map.getZoom() : 0;
    } catch (e) {
      zoom = 0;
    }
    if (zoom >= 12 - 0.05) {
      // 已到上限仍分不开：滚到组内最近一条，有照片则开该条灯箱。
      var latest = members[members.length - 1];
      var withPhoto = null;
      for (var i = members.length - 1; i >= 0; i--) {
        var row = members[i].row;
        if (row && row.photos && row.photos.length && row.cover_visit_id) {
          withPhoto = row;
          break;
        }
      }
      var visitId =
        (withPhoto && withPhoto.cover_visit_id) ||
        (latest && latest.row && (latest.row.cover_visit_id || latest.row.latest_visit_id)) ||
        "";
      if (visitId) {
        requestFocusVisit({
          visitId: visitId,
          placeId: (withPhoto || (latest && latest.row) || {}).id || "",
          locate: true,
          openLightbox: !!withPhoto,
          lightboxStart: 0,
        });
      }
      return;
    }
    if (state.provider === "tencent") {
      var TMap = window.TMap;
      var bounds = new TMap.LatLngBounds();
      members.forEach(function (m) {
        if (m.position) bounds.extend(m.position);
      });
      state.map.fitBounds(bounds, { padding: fitPadding(), maxZoom: 12 });
      return;
    }
    var mapboxgl = window.mapboxgl;
    var b = new mapboxgl.LngLatBounds();
    members.forEach(function (m) {
      b.extend([m.lng, m.lat]);
    });
    state.map.fitBounds(b, { padding: fitPadding(), maxZoom: 12 });
  }

  function syncLinkedPins() {
    var openId = state.selectedPlaceId || "";
    state.markers.forEach(function (entry) {
      var pin = pinButton(entry);
      if (!pin) return;
      var linked =
        !!openId &&
        ((entry.placeId && entry.placeId === openId) ||
          (entry.plan &&
            entry.plan.members &&
            entry.plan.members.some(function (m) {
              return m.id === openId;
            })));
      pin.classList.toggle("is-linked", linked);
      if (pin === document.activeElement) pin.classList.add("is-linked");
    });
  }

  var blankClickBound = false;
  function bindMapBlankClick() {
    if (!state.map || blankClickBound) return;
    blankClickBound = true;
    function onBlank() {
      // 灯箱开着时由灯箱自己关；不要连带收列表。
      if (window.SiteLightbox && window.SiteLightbox.isOpen && window.SiteLightbox.isOpen()) return;
      closeInfo();
    }
    if (state.provider === "mapbox") {
      state.map.on("click", onBlank);
      return;
    }
    try {
      state.map.on("click", onBlank);
    } catch (e) {
      /* ignore */
    }
  }

  /* ------------------------------------------------------------- 气泡 */

  function bubbleNode(row) {
    var content = document.createElement("div");
    content.className = "fp-bubble";
    // 两家的气泡壳样式不一样，所以关闭按钮自己做：腾讯用自定义窗体、Mapbox 关掉自带按钮。
    var close = document.createElement("button");
    close.type = "button";
    close.className = "fp-bubble-close";
    close.setAttribute("data-fp-bubble-close", "");
    close.setAttribute("aria-label", TEXT.close);
    close.textContent = "×";
    var title = document.createElement("p");
    title.className = "fp-bubble-title";
    title.textContent = row.name;
    var action = document.createElement("button");
    action.type = "button";
    action.className = "fp-bubble-action";
    // 腾讯气泡是字符串 HTML，绑不到直接监听，所以点击统一在 host 上代理。
    action.setAttribute("data-fp-bubble-action", row.id);
    action.textContent = TEXT.inList;
    content.appendChild(close);
    content.appendChild(title);
    content.appendChild(action);
    return content;
  }

  function openInfo(row, position) {
    if (state.provider === "tencent") {
      var TMap = window.TMap;
      if (!state.infoWindow) {
        state.infoWindow = new TMap.InfoWindow({
          map: state.map,
          position: position,
          offset: { x: 0, y: -30 },
          // 自定义窗体：自带白壳在深色模式下太亮，气泡样式统一交给 .fp-bubble。
          enableCustom: true,
          content: "<div class=\"fp-bubble-slot\"></div>",
        });
        state.infoWindow.close();
      }
      state.infoWindow.setPosition(position);
      state.infoWindow.setContent('<div class="fp-bubble-slot">' + bubbleNode(row).outerHTML + "</div>");
      state.infoWindow.open();
      return;
    }
    var mapboxgl = window.mapboxgl;
    if (!state.popup) {
      state.popup = new mapboxgl.Popup({
        offset: 24,
        // 关闭按钮自己做在 .fp-bubble 里，两家的气泡长得一样。
        closeButton: false,
        className: "fp-popup",
      });
    }
    state.popup.setLngLat(position).setDOMContent(bubbleNode(row)).addTo(state.map);
  }

  function closeInfo() {
    if (state.provider === "tencent" && state.infoWindow) state.infoWindow.close();
    if (state.popup) state.popup.remove();
  }

  /* --------------------------------------------------------- 区划浅底 */

  function litProvinces(shard) {
    var lit = (shard && shard.lit) || {};
    return (lit.provinces || []).map(function (p) {
      return p.code;
    });
  }

  function featuresByCode(geojson, provinces) {
    return ((geojson && geojson.features) || []).filter(function (feature) {
      var code =
        (feature.properties && (feature.properties.code || feature.properties.adcode)) || "";
      return provinces.indexOf(code) >= 0;
    });
  }

  function clearBoundary() {
    if (!state.map) return;
    if (state.provider === "tencent") {
      if (state.boundaryLayer) {
        state.boundaryLayer.setMap(null);
        state.boundaryLayer = null;
      }
      return;
    }
    ["fp-boundary-fill", "fp-boundary-line"].forEach(function (id) {
      if (state.map.getLayer(id)) state.map.removeLayer(id);
    });
    if (state.map.getSource("fp-boundary")) state.map.removeSource("fp-boundary");
  }

  function drawBoundary(shard) {
    if (!state.map) return;
    if (!GEO_ASSET) return; // 没配边界资产就只上点位，不编造底图
    var provinces = litProvinces(shard);
    if (!provinces.length) {
      clearBoundary();
      return;
    }
    var provider = state.provider;
    fetch(GEO_BASE + GEO_ASSET)
      .then(function (res) {
        if (!res.ok) throw new Error("boundary " + res.status);
        return res.json();
      })
      .then(function (geojson) {
        // 视图已经换了底图或销毁：这次结果作废，别往旧地图上铺。
        if (!state.map || state.provider !== provider) return;
        // 腾讯要 GCJ-02，Mapbox 要 WGS84：同一视图只按一条坐标路径铺。
        var local = provider === "tencent" ? gcj.convertGeoJson(geojson) : geojson;
        var features = featuresByCode(local, provinces);
        if (!features.length) {
          clearBoundary();
          return;
        }
        if (provider === "tencent") drawTencentBoundary(features);
        else drawMapboxBoundary(features);
      })
      .catch(function () {
        // 边界失败不阻塞列表与点位：静默放弃浅底即可。
      });
  }

  function drawTencentBoundary(features) {
    var TMap = window.TMap;
    var colors = boundaryColors();
    var geometries = [];
    features.forEach(function (feature, index) {
      var geometry = feature && feature.geometry;
      if (!geometry) return;
      var polygons =
        geometry.type === "MultiPolygon"
          ? geometry.coordinates
          : geometry.type === "Polygon"
            ? [geometry.coordinates]
            : [];
      polygons.forEach(function (rings) {
        var paths = rings.map(function (ring) {
          return ring.map(function (pair) {
            return new TMap.LatLng(Number(pair[1]), Number(pair[0]));
          });
        });
        geometries.push({
          id: "fp-b-" + index + "-" + geometries.length,
          styleId: "fp-boundary",
          paths: paths,
        });
      });
    });
    // 同一视图只留一层浅底：重复调用（切年、切主题）先摘旧的。
    clearBoundary();
    if (!geometries.length || !state.map) return;
    // 单色浅 tint，不按省换色。
    state.boundaryLayer = new TMap.MultiPolygon({
      id: "fp-boundary",
      map: state.map,
      styles: {
        "fp-boundary": new TMap.PolygonStyle({
          color: colors.fill,
          showBorder: true,
          borderColor: colors.stroke,
          borderWidth: 1,
        }),
      },
      geometries: geometries,
    });
  }

  function drawMapboxBoundary(features) {
    var colors = boundaryColors();
    clearBoundary();
    if (!state.map) return;
    state.map.addSource("fp-boundary", {
      type: "geojson",
      data: { type: "FeatureCollection", features: features },
    });
    state.map.addLayer({
      id: "fp-boundary-fill",
      type: "fill",
      source: "fp-boundary",
      paint: { "fill-color": colors.fill, "fill-opacity": 1 },
    });
    state.map.addLayer({
      id: "fp-boundary-line",
      type: "line",
      source: "fp-boundary",
      paint: { "line-color": colors.stroke, "line-width": 1 },
    });
  }

  /* ------------------------------------------------------------- 联动 */

  function draw(data) {
    if (!state.map) return Promise.resolve();
    clearOverlays();
    indexData(data);
    var points = collectPoints(data);
    var painted = drawPoints(points);
    drawBoundary(data);
    syncLinkedPins();
    return Promise.resolve(painted);
  }

  function refitCurrent() {
    if (!state.map || !state.points.length) return;
    fitToPoints(state.points);
  }

  /** 把全部地点铺到地图上；底图只在尚无可用实例时按会话选路，重画不换皮肤。 */
  function applyData(opts) {
    opts = opts || {};
    var data = state.data;
    var hadMap = !!(state.map && state.provider);
    // 已有地图实例时只重画钉子，不要闪「地图加载中…」。
    if (!hadMap) showLoading();
    return ensureMap().then(function () {
      if (!state.map || state.data !== data) return;
      return draw(data);
    }).then(function () {
      if (!state.map || state.data !== data) return;
      hideFail();
    });
  }

  /** 串行执行地图相关动作：前一次失败不拖累后一次（重试都要能继续）。 */
  function enqueue(task) {
    chain = chain.catch(function () {}).then(task);
    chain.catch(showFail);
    return chain;
  }

  function requestData(data) {
    if (!data) return;
    state.data = data;
    indexData(data);
    // 地图还没起（懒加载未触发）就只记下数据，等 boot 一起画：
    // footprints.js 在首屏也会派发这个事件，不能让它提前把底图拉起来。
    if (!state.map) return;
    enqueue(function () {
      return applyData();
    });
  }

  document.addEventListener("footprints:data-loaded", function (ev) {
    requestData(ev.detail && ev.detail.data);
  });

  function loadInitialData() {
    var cfgEl = document.getElementById("fp-config");
    var base = "data/footprints/";
    var embedded = null;
    if (cfgEl) {
      try {
        var cfg = JSON.parse(cfgEl.textContent || "{}");
        base = cfg.base || base;
        if (cfg.all) embedded = cfg.all;
      } catch (e) {
        /* 配置坏了就按默认路径试一次 */
      }
    }
    if (embedded) return Promise.resolve(embedded);
    return fetch(base + "all.json")
      .then(function (res) {
        return res.ok ? res.json() : null;
      })
      .catch(function () {
        return null;
      });
  }

  /** 当前缩放是否已到「地点级」舒适近景（约 ≥ placeZoom）。 */
  function zoomIsComfortable(zoom) {
    var placeZoom = 10;
    var z = Number(zoom);
    // 略宽于 placeZoom，避免 9.7↔10 来回抖；仍远严于旧的「≥8 且在 bounds 内」。
    return isFinite(z) && z >= placeZoom - 0.35;
  }

  function mapPixelSize() {
    var el = canvas || host;
    if (!el) return { w: 0, h: 0 };
    return { w: el.clientWidth || 0, h: el.clientHeight || 0 };
  }

  /**
   * 地点是否已在舒适视野：缩放够近，且屏幕像素落在扣除列表等边距后的框内。
   * 仅「点在当前 bounds 里」不算——overview 居中时点记录仍应缓动过去。
   */
  function pointInComfortableView(lng, lat) {
    if (!state.map || !planApi || !planApi.pointInComfortZone) return false;
    try {
      var zoom = state.map.getZoom ? state.map.getZoom() : 0;
      if (!zoomIsComfortable(zoom)) return false;
      var size = mapPixelSize();
      var pad = fitPadding();
      var px;
      var py;
      if (state.provider === "tencent") {
        var place = null;
        for (var i = 0; i < state.points.length; i++) {
          if (state.points[i].lng === lng && state.points[i].lat === lat) {
            place = state.points[i];
            break;
          }
        }
        // lng/lat 是 WGS84；腾讯投影用 GCJ-02。
        var local = place ? gcj.fromPublicLocation(place.row.public_location) : null;
        if (!local || typeof state.map.projectToContainer !== "function") return false;
        var pix = state.map.projectToContainer(new window.TMap.LatLng(local.lat, local.lng));
        if (!pix) return false;
        px = pix.x;
        py = pix.y;
      } else {
        if (typeof state.map.project !== "function") return false;
        var mbPix = state.map.project([lng, lat]);
        if (!mbPix) return false;
        px = mbPix.x;
        py = mbPix.y;
      }
      return planApi.pointInComfortZone(px, py, size.w, size.h, pad);
    } catch (e) {
      return false;
    }
  }

  /**
   * 腾讯：easeTo 的 mapStatus 不支持 Mapbox 式 offset。
   * 按**目标缩放**把 center 向东偏 leftBias 像素，使钉出现在容器中心偏左。
   * 不能用当前投影的 project/unproject：overview 时 1px≈很大地理距离，拉近后钉会飞出屏外。
   */
  function tencentCenterWithLeftBias(target, leftBias, atZoom) {
    if (!leftBias || !target || !window.TMap) return target;
    try {
      var lat = typeof target.getLat === "function" ? target.getLat() : target.lat;
      var lng = typeof target.getLng === "function" ? target.getLng() : target.lng;
      if (!isFinite(lat) || !isFinite(lng)) return target;
      var dLng =
        planApi && planApi.lngDeltaForLeftBiasPx
          ? planApi.lngDeltaForLeftBiasPx(lat, leftBias, atZoom)
          : 0;
      if (!dLng) return target;
      return new window.TMap.LatLng(lat, lng + dLng);
    } catch (e) {
      return target;
    }
  }

  function locatePlace(placeId) {
    if (!placeId || !state.map) return;
    var point = null;
    for (var i = 0; i < state.points.length; i++) {
      if (state.points[i].id === placeId) {
        point = state.points[i];
        break;
      }
    }
    if (!point) return; // 无公开坐标：不移动、不报错
    if (pointInComfortableView(point.lng, point.lat)) {
      syncLinkedPins();
      return;
    }
    var pad = fitPadding();
    // 点放在可视区中心偏左（给右侧列表留白）。
    var leftBias = Math.max(0, Math.round(((pad.right || 0) - (pad.left || 0)) / 2));
    var currentZoom = state.map.getZoom ? state.map.getZoom() : 10;
    var zoom =
      planApi && planApi.locateTargetZoom
        ? planApi.locateTargetZoom(currentZoom, { placeZoom: 10, maxZoom: 12 })
        : currentZoom < 10
          ? 10
          : Math.min(currentZoom, 12);
    var duration =
      planApi && planApi.locateAnimDuration
        ? planApi.locateAnimDuration(reducedMotion())
        : reducedMotion()
          ? 0
          : 600;
    try {
      if (state.provider === "tencent") {
        var local = gcj.fromPublicLocation(point.row.public_location);
        if (!local) return;
        var target = new window.TMap.LatLng(local.lat, local.lng);
        var center = tencentCenterWithLeftBias(target, leftBias, zoom);
        // 腾讯 easeTo(mapStatus, EaseOptions)；mapStatus 只有 center/zoom/…，没有 Mapbox 的 offset。
        if (duration <= 0) {
          state.map.setCenter(center);
          state.map.setZoom(zoom);
        } else if (typeof state.map.easeTo === "function") {
          state.map.easeTo({ center: center, zoom: zoom }, { duration: duration });
        } else if (typeof state.map.panTo === "function" && typeof state.map.zoomTo === "function") {
          state.map.panTo(center, { duration: duration });
          state.map.zoomTo(zoom, { duration: duration });
        } else {
          state.map.setCenter(center);
          state.map.setZoom(zoom);
        }
        return;
      }
      state.map.easeTo({
        center: [point.lng, point.lat],
        zoom: zoom,
        offset: [-leftBias, 0],
        duration: duration,
        essential: true,
      });
    } catch (e) {
      /* 定位失败不打断页面 */
    }
  }

  document.addEventListener("footprints:select-visit", function (ev) {
    var detail = (ev && ev.detail) || {};
    state.selectedVisitId = detail.visitId || "";
    state.selectedPlaceId = detail.placeId || "";
    if (!state.selectedPlaceId && state.selectedVisitId && state.visits[state.selectedVisitId]) {
      state.selectedPlaceId = state.visits[state.selectedVisitId].place_id || "";
    }
    syncLinkedPins();
    if (detail.locate) locatePlace(state.selectedPlaceId);
    if (detail.openLightbox && state.selectedVisitId) {
      openVisitLightbox(state.selectedVisitId, detail.lightboxStart || 0, detail.returnFocus);
    }
  });

  // 主题切换：只改 map style，不卸载重挂（避免闪白）。
  var rootObserver = new MutationObserver(syncStyle);
  rootObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  if (window.matchMedia) {
    var mq = window.matchMedia("(prefers-color-scheme: dark)");
    if (mq.addEventListener) mq.addEventListener("change", syncStyle);
    else if (mq.addListener) mq.addListener(syncStyle);
  }

  /* --------------------------------------------------------- 手势 pill */

  function setDragEnabled(on) {
    if (!state.map) return;
    if (state.provider === "tencent") {
      state.map.setDraggable(on);
      state.map.setTouchZoomable(on);
      state.map.setDoubleClickZoom(on);
    } else {
      var map = state.map;
      if (on) {
        map.dragPan.enable();
        map.touchZoomRotate.enable();
        map.doubleClickZoom.enable();
      } else {
        map.dragPan.disable();
        map.touchZoomRotate.disable();
        map.doubleClickZoom.disable();
      }
    }
    syncMapDragAttr(!!on);
  }

  if (zoomInBtn) {
    zoomInBtn.addEventListener("click", function () {
      zoomBy(1);
    });
  }
  if (zoomOutBtn) {
    zoomOutBtn.addEventListener("click", function () {
      zoomBy(-1);
    });
  }
  if (listToggle) {
    listToggle.addEventListener("click", function () {
      setListOpen(true);
    });
  }
  if (listClose) {
    listClose.addEventListener("click", function () {
      setListOpen(false);
    });
  }
  window.addEventListener("resize", resizeMap);

  if (grip) {
    grip.addEventListener("click", function () {
      if (!state.map) return;
      var on = grip.getAttribute("aria-pressed") !== "true";
      setDragEnabled(on);
      grip.setAttribute("aria-pressed", on ? "true" : "false");
      grip.textContent = on ? TEXT.dragOff : TEXT.dragOn;
    });
  }

  // 遗留气泡按钮（若仍渲染）：选中该地最近到访。腾讯气泡是字符串 HTML，只能走代理。
  host.addEventListener("click", function (ev) {
    var target = ev.target;
    if (!target || !target.closest) return;
    if (target.closest("[data-fp-bubble-close]")) {
      closeInfo();
      return;
    }
    var btn = target.closest("[data-fp-bubble-action]");
    if (!btn) return;
    var placeId = btn.getAttribute("data-fp-bubble-action");
    var place = state.rows[placeId];
    var visitId = place && (place.cover_visit_id || place.latest_visit_id);
    if (visitId) {
      requestFocusVisit({ visitId: visitId, placeId: placeId, locate: true });
    }
    closeInfo();
  });

  if (failBox) {
    var retry = failBox.querySelector("[data-fp-map-retry]");
    if (retry) {
      retry.addEventListener("click", function () {
        if (retry.disabled) return;
        boot();
      });
    }
  }

  /* ------------------------------------------------------------- 启动 */

  // 用户滚到地图附近或主动交互才加载，别阻塞首屏。
  function boot() {
    if (booting) return;
    booting = true;
    showLoading();
    var init = state.data ? Promise.resolve(state.data) : loadInitialData();
    enqueue(function () {
      return init.then(function (data) {
        if (data) state.data = data;
        return applyData();
      });
    }).then(
      function () {
        booting = false;
      },
      function () {
        booting = false;
      }
    );
  }

  if ("IntersectionObserver" in window) {
    var io = new IntersectionObserver(
      function (entries) {
        for (var i = 0; i < entries.length; i++) {
          if (entries[i].isIntersecting) {
            io.disconnect();
            boot();
            return;
          }
        }
      },
      { rootMargin: "200px 0px" }
    );
    io.observe(host);
  } else {
    boot();
  }
})();
