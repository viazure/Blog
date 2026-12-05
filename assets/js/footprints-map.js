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
 *   - 桌面滚轮缩放开（腾讯 scrollable / Mapbox scrollZoom）；触摸端默认关，靠 pill 开拖动。
 *   - 触摸端默认锁住拖动，地图内右下角一颗 ≥44px 的 pill 切换「启用地图拖动 / 锁定地图」；
 *     桌面不出现这颗按钮（鼠标直接拖），另有放大/缩小按钮。
 *   - 钉悬停显示地名，点击直接进地点态；灯箱只从列表缩略图进。
 *   - 按首访年着色；按年筛选；关面板只 resize 不复位相机；切年才 fit + 重铺 year_lit。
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
    dragOn: host.getAttribute("data-text-drag") || "启用地图拖动",
    dragOff: host.getAttribute("data-text-lock") || "锁定地图",
    locateDenied: host.getAttribute("data-text-locate-denied") || "定位失败：没有权限或不可用",
  };
  var SETTINGS_KEY = "fp-map-settings-v1";
  function defaultMapSettings() {
    // 触摸端默认关拖动（靠 grip）；桌面默认开拖动/滚轮缩放。
    var touch =
      !!(window.matchMedia && window.matchMedia("(hover: none) and (pointer: coarse)").matches);
    return {
      showPhotoPins: true,
      mapDrag: !touch,
      basemap: "auto",
      showLabels: true,
      showPois: false,
    };
  }
  function readSettings() {
    try {
      var raw = window.localStorage && window.localStorage.getItem(SETTINGS_KEY);
      if (!raw) return defaultMapSettings();
      var parsed = JSON.parse(raw) || {};
      var base = defaultMapSettings();
      var basemap = parsed.basemap;
      if (basemap !== "auto" && basemap !== "standard" && basemap !== "soft" && basemap !== "satellite") {
        basemap = base.basemap;
      }
      return {
        showPhotoPins: parsed.showPhotoPins !== false,
        mapDrag: parsed.mapDrag !== false,
        basemap: basemap,
        showLabels: parsed.showLabels !== false,
        showPois: !!parsed.showPois,
      };
    } catch (e) {
      return defaultMapSettings();
    }
  }
  function writeSettings(next) {
    try {
      if (window.localStorage) {
        window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
      }
    } catch (e) {
      /* ignore quota */
    }
  }
  var mapSettings = readSettings();

  // 腾讯内置主题与 key 无关，不必在控制台绑定自定义样式；浅色取更安静的 LIGHT。
  var TENCENT_DARK_STYLE = "DARK";
  var TENCENT_LIGHT_STYLE = "LIGHT";
  var TENCENT_SRC = "https://map.qq.com/api/gljs?v=1.exp&key=";
  var MAPBOX_VERSION = "v3.35.0";
  var MAPBOX_JS = "https://api.mapbox.com/mapbox-gl-js/" + MAPBOX_VERSION + "/mapbox-gl.js";
  var MAPBOX_CSS = "https://api.mapbox.com/mapbox-gl-js/" + MAPBOX_VERSION + "/mapbox-gl.css";
  var MAPBOX_LIGHT_STYLE = "mapbox://styles/mapbox/streets-v12";
  var MAPBOX_SOFT_STYLE = "mapbox://styles/mapbox/light-v11";
  var MAPBOX_SAT_STYLE = "mapbox://styles/mapbox/satellite-streets-v12";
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
  var resetBtn = host.querySelector("[data-fp-map-reset]");
  var locateBtn = host.querySelector("[data-fp-map-locate]");
  var settingsBtn = host.querySelector("[data-fp-map-settings]");
  var settingsPanel = host.querySelector("[data-fp-map-settings-panel]");
  var settingPhotos = host.querySelector("[data-fp-setting-photos]");
  var settingDrag = host.querySelector("[data-fp-setting-drag]");
  var settingBasemap = host.querySelector("[data-fp-setting-basemap]");
  var settingLabels = host.querySelector("[data-fp-setting-labels]");
  var settingPois = host.querySelector("[data-fp-setting-pois]");
  var settingsResetBtn = host.querySelector("[data-fp-settings-reset]");
  var emptyHint = host.querySelector("[data-fp-map-empty]");
  var stage = host.closest(".fp-stage");
  var listToggle = document.querySelector("[data-fp-list-toggle]");
  var listClose = document.querySelector("[data-fp-panel-close]");
  var gcj = window.FootprintsGcj;
  // footprints.js 与本文件都 defer：按需读，避免初始化时还没有 FootprintsDeepLink。
  function pathApi() {
    return window.FootprintsDeepLink || null;
  }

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
    selectedPointId: "",
    filterYear: 0,
    index: null,
    // 腾讯脚本失败过一次就别再试它，免得每次重试都先等超时；同一会话不再回退腾讯。
    tencentBroken: false,
    pinSyncBound: false,
    lastPlanSig: "",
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
      // 桌面允许滚轮缩放（指针在地图上时）；触摸端默认锁拖动，靠 pill 显式开。
      scrollable: !touch,
      draggable: !touch,
      touchZoomable: !touch,
      doubleClickZoom: !touch,
      mapStyleId: isDark() ? TENCENT_DARK_STYLE : TENCENT_LIGHT_STYLE,
    });
    // 构造参数偶发不生效时再显式设一次。
    try {
      state.map.setScrollable(!touch);
    } catch (e) {
      /* 旧 SDK */
    }
    // 只用自定义 +/-，并去掉默认旋转控件；保留 LOGO / 版权 / 比例尺。
    removeTencentDefaultControls(state.map, TMap);
    state.provider = "tencent";
    try {
      applyBasemapFromSettings();
    } catch (eBasemap) {}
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
      // 2D 索引图：不要倾斜、不要旋转；桌面开滚轮缩放。
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      scrollZoom: !touch,
      dragPan: !touch,
      touchZoomRotate: !touch,
      doubleClickZoom: !touch,
      // 官方 attribution 必须保留（Mapbox 的授权要求）。
      attributionControl: true,
    });
    state.provider = "mapbox";
    try {
      applyBasemapFromSettings();
    } catch (eBasemap) {}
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
    var pinR = Math.ceil((planApi ? planApi.pinDiameter(isNarrow()) : 42) / 2);
    var base = 56 + pinR;
    var pad = { top: base, right: base, bottom: 72 + pinR, left: base };
    var listOpen = !!(stage && stage.hasAttribute("data-fp-list-open"));
    var panelEl = stage
      ? stage.querySelector("[data-fp-panel], .fp-panel, .fp-list")
      : null;
    if (window.matchMedia("(max-width: 768px)").matches) {
      if (listOpen) {
        var sh = panelEl
          ? panelEl.getBoundingClientRect().height
          : Math.round(window.innerHeight * 0.60);
        pad.bottom = Math.max(base, Math.round(sh + 36 + pinR));
      } else {
        pad.bottom = Math.max(base, 88 + pinR);
      }
      pad.top = Math.max(base, 72 + pinR);
      return pad;
    }
    if (window.matchMedia("(min-width: 769px)").matches) {
      if (listOpen) {
        var w = panelEl ? panelEl.getBoundingClientRect().width : 0;
        pad.right = Math.max(base, Math.round(w + 28 + pinR));
      } else {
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
    var wasOpen = stage.hasAttribute("data-fp-list-open");
    if (!!on === wasOpen) return;
    if (on) stage.setAttribute("data-fp-list-open", "");
    else stage.removeAttribute("data-fp-list-open");
    if (listToggle) {
      listToggle.hidden = !!on;
      listToggle.setAttribute("aria-expanded", on ? "true" : "false");
    }
    // 面板开合只 resize，不复位相机（切年才 fit）。
    window.requestAnimationFrame(function () {
      resizeMap();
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

  function applyDragFromSettings() {
    if (!state.map) return;
    var want = mapSettings.mapDrag !== false;
    if (isTouch()) {
      if (grip) {
        grip.hidden = false;
        grip.setAttribute("aria-pressed", want ? "true" : "false");
        grip.textContent = want ? TEXT.dragOff : TEXT.dragOn;
      }
      setDragEnabled(want);
      return;
    }
    setDragEnabled(want);
    if (state.provider === "tencent" && state.map.setScrollable) {
      try {
        state.map.setScrollable(want);
      } catch (e) {
        /* ignore */
      }
    } else if (state.provider === "mapbox" && state.map.scrollZoom) {
      if (want) state.map.scrollZoom.enable();
      else state.map.scrollZoom.disable();
    }
  }

  function afterMapReady() {
    if (grip && isTouch()) {
      grip.hidden = false;
      grip.textContent = TEXT.dragOn;
      grip.setAttribute("aria-pressed", "false");
      syncMapDragAttr(false);
    }
    applyDragFromSettings();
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
      applyBasemapFromSettings();
      // 水滴钉颜色跟着主题走；照片钉白边不变。只换样式，不重挂地图。
      refreshMarkerChrome();
      return;
    }
    applyBasemapFromSettings();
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
    state.lastPlanSig = "";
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

  function placeCoversYear(row, year) {
    if (!year) return true;
    var years = (row && row.years) || [];
    for (var i = 0; i < years.length; i++) {
      if (parseInt(String(years[i]), 10) === year) return true;
    }
    var api = pathApi();
    var visits = (row && row.visits) || [];
    for (var j = 0; j < visits.length; j++) {
      var v = visits[j];
      if (api && api.visitCoversYear(v, year)) return true;
      if (!api && v && v.when && v.when.start) {
        var ys = parseInt(String(v.when.start).slice(0, 4), 10);
        var ye = v.when.end ? parseInt(String(v.when.end).slice(0, 4), 10) : ys;
        if (year >= ys && year <= (ye || ys)) return true;
      }
    }
    return false;
  }

  function firstYearOf(row) {
    var api = pathApi();
    if (row && Array.isArray(row.years) && row.years.length && api && api.firstVisitYear) {
      var fromYears = api.firstVisitYear(row);
      if (fromYears) return fromYears;
    }
    // all.json 地点行通常只有 visits[].when，没有 years[]。
    var visits = (row && row.visits) || [];
    var min = Infinity;
    for (var i = 0; i < visits.length; i++) {
      var when = visits[i] && visits[i].when;
      if (!when || !when.start || when.precision === "unknown") continue;
      var y = parseInt(String(when.start).slice(0, 4), 10);
      if (y && y < min) min = y;
    }
    return min === Infinity ? 0 : min;
  }

  function yearColorVar(year) {
    var years = ((state.index && state.index.years) || []).map(function (y) {
      return parseInt(String(y), 10);
    });
    var idx = 0;
    if (year && years.length) {
      var found = years.indexOf(year);
      if (found < 0) {
        // years 倒序时仍按调色板循环
        found = 0;
        for (var i = 0; i < years.length; i++) {
          if (years[i] === year) {
            found = i;
            break;
          }
        }
      }
      idx = found >= 0 ? found % 5 : 0;
    }
    return "var(--fp-year-color-" + (idx + 1) + ")";
  }

  function visitMatchesFilter(visit, year) {
    if (!year) return true;
    var api = pathApi();
    if (api && api.visitCoversYear) return !!api.visitCoversYear(visit, year);
    if (!visit || !visit.when || !visit.when.start) return false;
    var ys = parseInt(String(visit.when.start).slice(0, 4), 10);
    var ye = visit.when.end ? parseInt(String(visit.when.end).slice(0, 4), 10) : ys;
    return year >= ys && year <= (ye || ys);
  }

  /** 约 4 位小数（~11m）内的照片合并成一钉。 */
  function photoGpsKey(lat, lng) {
    return Number(lat).toFixed(4) + "," + Number(lng).toFixed(4);
  }

  function collectPoints(data) {
    var places = (data && data.places) || [];
    var visits = (data && data.visits) || [];
    var points = [];
    places.forEach(function (row) {
      if (!row || !row.id) return;
      var covers = placeCoversYear(row, state.filterYear);
      // 筛年时其它年份仍留灰点（dim），不要整批摘掉。
      if (state.filterYear && !covers) {
        var dimLoc = row.public_location;
        if (!dimLoc || dimLoc.crs !== "WGS84") {
          var dimPhotos = row.photos || [];
          for (var di = 0; di < dimPhotos.length; di++) {
            if (
              dimPhotos[di] &&
              dimPhotos[di].public_location &&
              dimPhotos[di].public_location.crs === "WGS84"
            ) {
              dimLoc = dimPhotos[di].public_location;
              break;
            }
          }
        }
        if (!dimLoc || dimLoc.crs !== "WGS84") return;
        var dLng = Number(dimLoc.lng);
        var dLat = Number(dimLoc.lat);
        if (!isFinite(dLng) || !isFinite(dLat)) return;
        points.push({
          id: row.id + "@dim",
          placeId: row.id,
          row: row,
          lng: dLng,
          lat: dLat,
          dim: true,
          yearColor: yearColorVar(firstYearOf(row)),
        });
        return;
      }
      if (!covers) return;

      var buckets = Object.create(null);
      var seenPhoto = Object.create(null);

      function absorbPhoto(photo) {
        if (!photo || !photo.id || seenPhoto[photo.id]) return;
        var loc = photo.public_location;
        if (!loc || loc.crs !== "WGS84") return;
        var lng = Number(loc.lng);
        var lat = Number(loc.lat);
        if (!isFinite(lng) || !isFinite(lat)) return;
        seenPhoto[photo.id] = true;
        var key = photoGpsKey(lat, lng);
        if (!buckets[key]) {
          buckets[key] = { lat: lat, lng: lng, photos: [] };
        }
        buckets[key].photos.push(photo);
      }

      visits.forEach(function (visit) {
        if (!visit || visit.place_id !== row.id) return;
        if (!visitMatchesFilter(visit, state.filterYear)) return;
        (visit.photos || []).forEach(absorbPhoto);
      });
      (row.photos || []).forEach(absorbPhoto);

      var keys = Object.keys(buckets);
      if (keys.length) {
        keys.forEach(function (key) {
          var bucket = buckets[key];
          var pinRow = {
            id: row.id,
            name: row.name,
            region: row.region,
            admin: row.admin,
            visits: row.visits,
            years: row.years,
            cover_visit_id: row.cover_visit_id,
            latest_visit_id: row.latest_visit_id,
            photos: bucket.photos,
            public_location: {
              lat: bucket.lat,
              lng: bucket.lng,
              crs: "WGS84",
              granularity: "approx",
            },
          };
          points.push({
            id: row.id + "@" + key,
            placeId: row.id,
            row: pinRow,
            lng: bucket.lng,
            lat: bucket.lat,
            yearColor: yearColorVar(firstYearOf(row)),
          });
        });
        return;
      }

      // 无照片 GPS：回退地点质心钉。
      var loc = row.public_location;
      if (!loc || loc.crs !== "WGS84") return;
      var lng = Number(loc.lng);
      var lat = Number(loc.lat);
      if (!isFinite(lng) || !isFinite(lat)) return;
      points.push({
        id: row.id,
        placeId: row.id,
        row: row,
        lng: lng,
        lat: lat,
        yearColor: yearColorVar(firstYearOf(row)),
      });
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

  /** Lucide camera（ISC，https://lucide.dev）内联 SVG，不引入 npm。 */
  function lucideCameraSvg() {
    return (
      '<svg class="fp-pin-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
      'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" data-icon="camera">' +
      '<path d="M13.997 4a2 2 0 0 1 1.76 1.05l.486.9A2 2 0 0 0 18.003 7H20a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h1.997a2 2 0 0 0 1.759-1.048l.489-.904A2 2 0 0 1 10.004 4z"/>' +
      '<circle cx="12" cy="13" r="3"/>' +
      "</svg>"
    );
  }

  function photoCaptionOf(plan) {
    if (!plan) return "";
    if (plan.caption) return String(plan.caption).trim();
    var photos = (plan.row && plan.row.photos) || [];
    if (photos[0] && photos[0].caption) return String(photos[0].caption).trim();
    return "";
  }

  function createPinElement(plan) {
    var wrap = document.createElement("div");
    wrap.className = "fp-pin-wrap";
    wrap.style.zIndex = String(10 + (plan.z || 1));
    var member = plan.members && plan.members[0];
    var yearColor =
      (member && member.yearColor) || yearColorVar(firstYearOf(plan.row));
    wrap.style.setProperty("--fp-year-color", yearColor);

    var el = document.createElement("button");
    el.type = "button";
    el.className = "fp-pin";
    el.style.setProperty("--fp-year-color", yearColor);
    el.dataset.fpPointId = plan.id || "";
    var showPhotos = mapSettings.showPhotoPins !== false;
    var isDim =
      !!plan.dim ||
      !!(plan.members && plan.members[0] && plan.members[0].dim);
    if (isDim) {
      el.classList.add("fp-pin--dim");
      el.setAttribute("aria-label", (plan.row && plan.row.name) || "");
    } else if (!showPhotos || plan.type === "tear") {
      el.classList.add("fp-pin--dot");
      el.setAttribute(
        "aria-label",
        plan.type === "cluster"
          ? photosLabel(plan.count || 0)
          : (plan.row && plan.row.name) || ""
      );
      el.innerHTML = lucideCameraSvg();
      if (plan.type === "cluster") {
        var dotBadge = document.createElement("span");
        dotBadge.className = "fp-pin-count";
        dotBadge.textContent = String(plan.count || 0);
        el.appendChild(dotBadge);
      }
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
      var yearDot = document.createElement("span");
      yearDot.className = "fp-pin-year";
      yearDot.setAttribute("aria-hidden", "true");
      el.appendChild(yearDot);
      if ((plan.count || 0) > 1) {
        var multi = document.createElement("span");
        multi.className = "fp-pin-count";
        multi.textContent = String(plan.count || 0);
        el.appendChild(multi);
      }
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
      var yearDot2 = document.createElement("span");
      yearDot2.className = "fp-pin-year";
      yearDot2.setAttribute("aria-hidden", "true");
      el.appendChild(yearDot2);
      var badge = document.createElement("span");
      badge.className = "fp-pin-count";
      badge.textContent = String(plan.count || 0);
      el.appendChild(badge);
    }
    var caption = photoCaptionOf(plan);
    if (caption) {
      var label = document.createElement("span");
      label.className = "fp-pin-label";
      label.textContent = caption;
      wrap.appendChild(label);
      wrap._label = label;
    }
    wrap.addEventListener("dragstart", function (ev) {
      ev.preventDefault();
    });
    el.addEventListener("click", function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      onPinClick(plan, el);
    });
    el.addEventListener("focus", function () {
      el.classList.add("is-raised");
    });
    el.addEventListener("blur", function () {
      el.classList.remove("is-raised");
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
        var local = gcj.fromPublicLocation(point.row && point.row.public_location);
        if (!local && isFinite(point.lng) && isFinite(point.lat)) {
          local = gcj.fromPublicLocation({
            crs: "WGS84",
            lng: point.lng,
            lat: point.lat,
          });
        }
        if (!local) return;
        var position = new TMap.LatLng(local.lat, local.lng);
        var pixel = state.map.projectToContainer(position);
        out.push({
          id: point.id,
          placeId: point.placeId || (point.row && point.row.id) || "",
          row: point.row,
          lng: point.lng,
          lat: point.lat,
          dim: !!point.dim,
          yearColor: point.yearColor,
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
        placeId: point.placeId || (point.row && point.row.id) || "",
        row: point.row,
        lng: point.lng,
        lat: point.lat,
        dim: !!point.dim,
        yearColor: point.yearColor,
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
          anchorMode: "center",
          offsetX: plan.offsetX || 0,
          offsetY: plan.offsetY || 0,
        });
        state.markers.push({
          el: el,
          pin: el._pin,
          plan: plan,
          overlay: overlay,
          placeId: (plan.row && plan.row.id) || (plan.members && plan.members[0] && plan.members[0].placeId) || "",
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
        anchor: "center",
        offset: [plan.offsetX || 0, plan.offsetY || 0],
      })
        .setLngLat([lng, lat])
        .addTo(state.map);
      state.markers.push({
        el: el,
        pin: el._pin,
        plan: plan,
        mb: marker,
        placeId: (plan.row && plan.row.id) || (plan.members && plan.members[0] && plan.members[0].placeId) || "",
      });
    });
  }

  function planSignature(planned) {
    if (!planned || !planned.length) return "";
    return planned
      .map(function (p) {
        var ids = (p.members || [])
          .map(function (m) {
            return m.id;
          })
          .join(",");
        return (p.type || "") + ":" + ids;
      })
      .join("|");
  }

  function replanPins() {
    if (!state.map || !state.points.length || !planApi) return;
    var projected = projectPoints(state.points);
    var planned = planApi.planMarkers(projected, {
      diameter: planApi.pinDiameter(isNarrow()),
      fanPx: 5,
    });
    var sig = planSignature(planned);
    // 平移不改聚合；缩放后若签名相同也不拆钉，避免图层闪一下。
    if (sig && sig === state.lastPlanSig && state.markers.length) {
      syncLinkedPins();
      return;
    }
    state.lastPlanSig = sig;
    paintMarkers(planned);
    syncLinkedPins();
  }

  function bindPinSync() {
    if (!state.map || state.pinSyncBound) return;
    state.pinSyncBound = true;
    var timer = 0;
    // 只在缩放后重算聚合；平移由 overlay/marker 自己跟相机，不必整表拆钉。
    var repl = function () {
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(function () {
        timer = 0;
        replanPins();
      }, 80);
    };
    try {
      state.map.on("zoomend", repl);
    } catch (e) {
      try {
        state.map.on("idle", repl);
      } catch (e2) {
        /* 旧 SDK */
      }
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

  function drawPoints(points, opts) {
    opts = opts || {};
    syncEmptyHint(points);
    state.points = points;
    bindPinSync();
    bindMapBlankClick();
    replanPins();
    if (opts.fit === false) return Promise.resolve();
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

  function navigateToPlace(placeId, visitId) {
    if (!placeId) return;
    closeInfo();
    document.dispatchEvent(
      new CustomEvent("footprints:navigate-place", {
        detail: {
          placeId: placeId,
          visitId: visitId || "",
          year: state.filterYear || 0,
          locate: true,
        },
      })
    );
  }

  function onPinClick(plan) {
    var action = planApi ? planApi.planPinAction(plan) : { action: "none" };
    if (action.action === "navigate") {
      state.selectedPointId = action.pointId || (plan && plan.id) || "";
      state.selectedPlaceId = action.placeId || state.selectedPlaceId || "";
      syncLinkedPins();
      navigateToPlace(action.placeId, action.visitId);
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

  function memberMatchesPlace(member, placeId) {
    if (!member || !placeId) return false;
    if (member.placeId && member.placeId === placeId) return true;
    if (member.row && member.row.id === placeId) return true;
    // 旧一地一钉：point.id 就是 placeId。
    return member.id === placeId;
  }

  function markerMatchesPoint(entry, pointId) {
    if (!entry || !pointId) return false;
    if (entry.plan && entry.plan.id === pointId) return true;
    if (entry.plan && entry.plan.members && entry.plan.members.length === 1) {
      return entry.plan.members[0].id === pointId;
    }
    return false;
  }

  function syncLinkedPins() {
    // 只放大被选中的那一颗钉（按 pointId）。按 placeId 会把同地散点全部放大。
    var pointId = state.selectedPointId || "";
    state.markers.forEach(function (entry) {
      var pin = pinButton(entry);
      if (!pin) return;
      var linked = !!pointId && markerMatchesPoint(entry, pointId);
      pin.classList.toggle("is-linked", linked);
      var wrap = entry.el;
      if (wrap) wrap.classList.toggle("is-open", linked);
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

  function closeInfo() {
    // 旧气泡路径已撤；保留清理入口，避免残留窗体挡点击。
    if (state.provider === "tencent" && state.infoWindow) state.infoWindow.close();
    if (state.popup) state.popup.remove();
  }

  /* --------------------------------------------------------- 区划浅底 */

  function litProvinces(shard) {
    // 按年筛选时用 index.year_lit；总览用 all.lit。
    if (state.filterYear && state.index && state.index.year_lit) {
      var yearLit = state.index.year_lit[String(state.filterYear)];
      if (yearLit && yearLit.provinces) {
        return yearLit.provinces.map(function (p) {
          return p.code;
        });
      }
      return [];
    }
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

  function draw(data, opts) {
    opts = opts || {};
    if (!state.map) return Promise.resolve();
    clearOverlays();
    indexData(data);
    var points = collectPoints(data);
    var painted = drawPoints(points, { fit: opts.fit !== false });
    drawBoundary(data);
    syncLinkedPins();
    return Promise.resolve(painted);
  }

  function refitCurrent() {
    if (!state.map || !state.points.length) return;
    fitToPoints(state.points);
  }

  /** 把地点铺到地图上；底图只在尚无可用实例时按会话选路，重画不换皮肤。 */
  function applyData(opts) {
    opts = opts || {};
    var data = state.data;
    var hadMap = !!(state.map && state.provider);
    // 已有地图实例时只重画钉子，不要闪「地图加载中…」。
    if (!hadMap) showLoading();
    return ensureMap().then(function () {
      if (!state.map || state.data !== data) return;
      return draw(data, { fit: opts.fit !== false });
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
        if (cfg.index) state.index = cfg.index;
        if (cfg.all) embedded = cfg.all;
        if (cfg.year) state.filterYear = parseInt(String(cfg.year), 10) || 0;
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
    var matches = [];
    for (var i = 0; i < state.points.length; i++) {
      var candidate = state.points[i];
      if (memberMatchesPlace(candidate, placeId)) matches.push(candidate);
    }
    if (!matches.length) return; // 无公开坐标：不移动、不报错
    // 多照片钉：若已有点在舒适区则只高亮；否则飞向首个点（或质心近似用首点）。
    var point = matches[0];
    if (point && point.id) state.selectedPointId = point.id;
    for (var j = 0; j < matches.length; j++) {
      if (pointInComfortableView(matches[j].lng, matches[j].lat)) {
        syncLinkedPins();
        return;
      }
    }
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
    if (detail.pointId) state.selectedPointId = detail.pointId;
    else if (!detail.placeId) state.selectedPointId = "";
    if (detail.locate && state.selectedPlaceId) {
      locatePlace(state.selectedPlaceId);
    } else {
      syncLinkedPins();
    }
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
  // 面板开合由 footprints.js 管（含路径导航）；这里只听 resize / state-change。
  window.addEventListener("resize", resizeMap);

  if (grip) {
    grip.addEventListener("click", function () {
      if (!state.map) return;
      var on = grip.getAttribute("aria-pressed") !== "true";
      setDragEnabled(on);
      grip.setAttribute("aria-pressed", on ? "true" : "false");
      grip.textContent = on ? TEXT.dragOff : TEXT.dragOn;
      if (on && !mapSettings.mapDrag) {
        mapSettings.mapDrag = true;
        writeSettings(mapSettings);
        if (settingDrag) settingDrag.checked = true;
      }
    });
  }

  function flashMapStatus(msg) {
    var el = emptyHint || host.querySelector("[data-fp-map-empty]");
    if (!el || !msg) return;
    var prev = el.textContent;
    var wasHidden = el.hasAttribute("hidden");
    el.textContent = msg;
    el.removeAttribute("hidden");
    window.setTimeout(function () {
      el.textContent = prev;
      if (wasHidden) el.setAttribute("hidden", "");
    }, 2400);
  }

  function resolveMapboxStyle() {
    var basemap = mapSettings.basemap || "auto";
    if (basemap === "satellite") return MAPBOX_SAT_STYLE;
    if (basemap === "soft") return MAPBOX_SOFT_STYLE;
    if (basemap === "standard") return MAPBOX_LIGHT_STYLE;
    return isDark() ? MAPBOX_DARK_STYLE : MAPBOX_LIGHT_STYLE;
  }

  function resolveTencentStyleId() {
    var basemap = mapSettings.basemap || "auto";
    if (basemap === "soft" || basemap === "standard") return TENCENT_LIGHT_STYLE;
    return isDark() ? TENCENT_DARK_STYLE : TENCENT_LIGHT_STYLE;
  }

  function applyMapboxLabelPois() {
    if (!state.map || state.provider !== "mapbox" || !state.map.getStyle) return;
    var style;
    try {
      style = state.map.getStyle();
    } catch (e) {
      return;
    }
    if (!style || !style.layers) return;
    var showLabels = mapSettings.showLabels !== false;
    var showPois = !!mapSettings.showPois;
    style.layers.forEach(function (layer) {
      if (!layer || layer.type !== "symbol") return;
      var id = layer.id || "";
      try {
        if (/poi|transit/i.test(id)) {
          state.map.setLayoutProperty(id, "visibility", showPois ? "visible" : "none");
        } else if (/label|place-|settlement|road-|water-|admin|housenum/i.test(id)) {
          state.map.setLayoutProperty(id, "visibility", showLabels ? "visible" : "none");
        }
      } catch (err) {
        /* 个别层不可改 */
      }
    });
  }

  function applyBasemapFromSettings() {
    if (!state.map) return;
    var basemap = mapSettings.basemap || "auto";
    if (state.provider === "tencent") {
      try {
        if (basemap === "satellite" && typeof state.map.setBaseMap === "function") {
          state.map.setBaseMap({ type: "satellite" });
        } else {
          if (typeof state.map.setBaseMap === "function") {
            var feats = ["base", "building"];
            if (mapSettings.showLabels !== false) feats.push("label");
            if (mapSettings.showPois) feats.push("point");
            try {
              state.map.setBaseMap({ type: "vector", features: feats });
            } catch (eFeat) {
              state.map.setBaseMap({ type: "vector" });
            }
          }
          if (typeof state.map.setMapStyleId === "function") {
            state.map.setMapStyleId(resolveTencentStyleId());
          }
        }
      } catch (e) {
        try {
          if (typeof state.map.setMapStyleId === "function") {
            state.map.setMapStyleId(resolveTencentStyleId());
          }
        } catch (e2) {
          /* ignore */
        }
      }
      return;
    }
    if (state.provider === "mapbox") {
      var next = resolveMapboxStyle();
      try {
        state.map.setStyle(next);
        state.map.once("style.load", function () {
          applyMapboxLabelPois();
          if (state.shard) drawBoundary(state.shard);
          resizeMap();
        });
      } catch (e) {
        /* ignore */
      }
    }
  }

  function syncSettingsForm() {
    if (settingPhotos) settingPhotos.checked = mapSettings.showPhotoPins !== false;
    if (settingDrag) settingDrag.checked = mapSettings.mapDrag !== false;
    if (settingBasemap) settingBasemap.value = mapSettings.basemap || "auto";
    if (settingLabels) settingLabels.checked = mapSettings.showLabels !== false;
    if (settingPois) settingPois.checked = !!mapSettings.showPois;
  }


  function setSettingsOpen(open) {
    if (!settingsPanel || !settingsBtn) return;
    if (open) {
      settingsPanel.hidden = false;
      settingsBtn.setAttribute("aria-expanded", "true");
      syncSettingsForm();
      if (stage) {
        stage.setAttribute("data-fp-settings-open", "");
        window.requestAnimationFrame(function () {
          var h = settingsPanel.getBoundingClientRect().height;
          if (h > 0) {
            stage.style.setProperty("--fp-overlay-sheet-h", Math.round(h) + "px");
          }
        });
      }
    } else {
      settingsPanel.hidden = true;
      settingsBtn.setAttribute("aria-expanded", "false");
      if (stage) {
        stage.removeAttribute("data-fp-settings-open");
        if (!stage.hasAttribute("data-fp-list-open")) {
          stage.style.removeProperty("--fp-overlay-sheet-h");
        }
      }
    }
  }

  function applySettings(next, opts) {
    opts = opts || {};
    var basemap = next.basemap;
    if (basemap !== "auto" && basemap !== "standard" && basemap !== "soft" && basemap !== "satellite") {
      basemap = mapSettings.basemap || "auto";
    }
    mapSettings = {
      showPhotoPins: next.showPhotoPins !== false,
      mapDrag: next.mapDrag !== false,
      basemap: basemap,
      showLabels: next.showLabels !== false,
      showPois: !!next.showPois,
    };
    writeSettings(mapSettings);
    syncSettingsForm();
    applyDragFromSettings();
    if (opts.basemap !== false) applyBasemapFromSettings();
    if (opts.repaint !== false) {
      state.lastPlanSig = "";
      replanPins();
    }
  }

  if (resetBtn) {
    resetBtn.addEventListener("click", function () {
      document.dispatchEvent(new CustomEvent("footprints:reset-view"));
      state.selectedPointId = "";
      state.selectedPlaceId = "";
      state.selectedVisitId = "";
      syncLinkedPins();
      // 若已在总览，仍复位相机；筛年清掉后由 state-change 重画。
      window.setTimeout(function () {
        refitCurrent();
      }, 40);
    });
  }

  if (locateBtn) {
    locateBtn.addEventListener("click", function () {
      if (!state.map || !navigator.geolocation) {
        flashMapStatus(TEXT.locateDenied);
        return;
      }
      locateBtn.disabled = true;
      navigator.geolocation.getCurrentPosition(
        function (pos) {
          locateBtn.disabled = false;
          var lat = pos.coords.latitude;
          var lng = pos.coords.longitude;
          var duration = reducedMotion() ? 0 : 600;
          try {
            if (state.provider === "tencent") {
              var local =
                gcj.fromPublicLocation({ lat: lat, lng: lng, crs: "WGS84" }) || {
                  lat: lat,
                  lng: lng,
                };
              var target = new window.TMap.LatLng(local.lat, local.lng);
              if (duration <= 0) {
                state.map.setCenter(target);
                state.map.setZoom(Math.max(state.map.getZoom() || 12, 12));
              } else if (typeof state.map.easeTo === "function") {
                state.map.easeTo(
                  { center: target, zoom: Math.max(state.map.getZoom() || 12, 12) },
                  { duration: duration }
                );
              } else {
                state.map.setCenter(target);
                state.map.setZoom(Math.max(state.map.getZoom() || 12, 12));
              }
              return;
            }
            state.map.easeTo({
              center: [lng, lat],
              zoom: Math.max(state.map.getZoom() || 12, 12),
              duration: duration,
              essential: true,
            });
          } catch (e) {
            flashMapStatus(TEXT.locateDenied);
          }
        },
        function () {
          locateBtn.disabled = false;
          flashMapStatus(TEXT.locateDenied);
        },
        { enableHighAccuracy: false, timeout: 8000, maximumAge: 60000 }
      );
    });
  }

  if (settingsBtn && settingsPanel) {
    var settingsClose = host.querySelector("[data-fp-settings-close]");
    if (settingsClose) {
      settingsClose.addEventListener("click", function (ev) {
        ev.stopPropagation();
        setSettingsOpen(false);
      });
    }
    settingsBtn.addEventListener("click", function (ev) {
      ev.stopPropagation();
      setSettingsOpen(settingsPanel.hidden);
    });
    document.addEventListener("click", function (ev) {
      if (settingsPanel.hidden) return;
      if (settingsPanel.contains(ev.target) || settingsBtn.contains(ev.target)) return;
      setSettingsOpen(false);
    });
    document.addEventListener("keydown", function (ev) {
      if (ev.key === "Escape") setSettingsOpen(false);
    });
  }
  function settingsFromForm() {
    return {
      showPhotoPins: settingPhotos ? !!settingPhotos.checked : mapSettings.showPhotoPins,
      mapDrag: settingDrag ? !!settingDrag.checked : mapSettings.mapDrag,
      basemap: settingBasemap ? settingBasemap.value : mapSettings.basemap,
      showLabels: settingLabels ? !!settingLabels.checked : mapSettings.showLabels,
      showPois: settingPois ? !!settingPois.checked : mapSettings.showPois,
    };
  }
  if (settingPhotos) {
    settingPhotos.addEventListener("change", function () {
      applySettings(settingsFromForm());
    });
  }
  if (settingDrag) {
    settingDrag.addEventListener("change", function () {
      applySettings(settingsFromForm(), { repaint: false });
    });
  }
  if (settingBasemap) {
    settingBasemap.addEventListener("change", function () {
      applySettings(settingsFromForm(), { repaint: false });
    });
  }
  if (settingLabels) {
    settingLabels.addEventListener("change", function () {
      applySettings(settingsFromForm(), { repaint: false });
    });
  }
  if (settingPois) {
    settingPois.addEventListener("change", function () {
      applySettings(settingsFromForm(), { repaint: false });
    });
  }
  if (settingsResetBtn) {
    settingsResetBtn.addEventListener("click", function () {
      applySettings(defaultMapSettings());
    });
  }
  syncSettingsForm();

  document.addEventListener("footprints:state-change", function (ev) {
    var detail = (ev && ev.detail) || {};
    var nextYear = detail.year ? parseInt(String(detail.year), 10) : 0;
    var yearChanged = nextYear !== state.filterYear;
    state.filterYear = nextYear || 0;
    if (detail.placeId) state.selectedPlaceId = detail.placeId;
    else if (!detail.visitId) state.selectedPlaceId = "";
    if (detail.pointId) state.selectedPointId = detail.pointId;
    else if (!detail.placeId && !detail.visitId) state.selectedPointId = "";
    else if (detail.placeId && !detail.pointId && !detail.locate) {
      state.selectedPointId = "";
    }
    if (!state.data) return;
    if (yearChanged) {
      enqueue(function () {
        return applyData({ fit: true });
      });
      return;
    }
    if (detail.locate && state.selectedPlaceId) {
      locatePlace(state.selectedPlaceId);
      return;
    }
    syncLinkedPins();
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
