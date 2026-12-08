/**
 * 足迹地图适配层：腾讯位置服务 JavaScript API GL 为主，Mapbox GL JS 单向降级备用。
 *
 * 边界：
 *   - 清单里的坐标一律 WGS84。腾讯路径用 assets/js/gcj02.js 转 GCJ-02；Mapbox 用 WGS84 [lng,lat]。
 *   - 底图是页面/会话级：有腾讯 Key 则默认腾讯；脚本/初始化失败才单向降级 Mapbox，
 *     同一会话不再回退腾讯。切年只重画点位/边界，不重选 provider。
 *   - 不调用 PlaceSearch / Geocoder；不写死 Key/sk。
 *   - 市界迷雾（可选，默认关）：idle 低优先预取 cities.json；Worker/分帧铺面，不挡底图。
 *
 * 样式：
 *   - 腾讯主图：浅色默认与淡雅用 LIGHT；标准用 DEFAULT（或 data-tencent-style-light）；
 *     深色优先 data-tencent-style-dark，否则内置 DARK。
 *   - Mapbox 备用：浅色默认/淡雅 light-v11；标准 streets-v12；深色 dark-v11；卫星 satellite-streets-v12。
 *   - 镜头 zoom≈12、sheet upBias、选中气泡钉+置顶。不做 3D/倾斜。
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

/** 递增令牌：归位/切年可作废进行中的定位回调。 */
function createGenerationGate() {
  var gen = 0;
  return {
    begin: function () {
      gen += 1;
      return gen;
    },
    cancel: function () {
      gen += 1;
      return gen;
    },
    isCurrent: function (token) {
      return Number(token) === gen;
    },
  };
}

/**
 * 钉面封面缩略。webpimg.viazure.cc（WebP Cloud）认 ?width=，不认 ?w= / ?height=。
 * 照片钉 / 聚合脸约 38–42 CSS px，窄屏选中约 1.5 倍；128 覆盖 3x 未选中，体积仍是几 KB。
 * 非该 https 域名、解析失败、已带 width 的地址原样返回。灯箱与列表不要走这里。
 */
var PIN_COVER_THUMB_WIDTH = 128;

function pinCoverThumbUrl(url) {
  if (!url || typeof url !== "string") return url || "";
  try {
    var parsed = new URL(url, "https://viazure.cc/");
    if (parsed.protocol !== "https:") return url;
    if (parsed.hostname !== "webpimg.viazure.cc") return url;
    if (parsed.searchParams.has("width")) return url;
    parsed.searchParams.set("width", String(PIN_COVER_THUMB_WIDTH));
    return parsed.toString();
  } catch (e) {
    return url;
  }
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    tencentDefaultControlIdsToRemove: tencentDefaultControlIdsToRemove,
    removeTencentDefaultControls: removeTencentDefaultControls,
    createGenerationGate: createGenerationGate,
    pinCoverThumbUrl: pinCoverThumbUrl,
  };
}

(function () {
  "use strict";

  if (typeof document === "undefined") return;

  var host = document.querySelector("[data-fp-map]");
  if (!host) return;

  var TENCENT_KEY = host.getAttribute("data-tencent-key") || "";
  var MAPBOX_TOKEN = host.getAttribute("data-mapbox-token") || "";
  // 控制台绑定后的个性化槽位（如 style1）；空则用内置 DEFAULT/DARK/LIGHT。
  var TENCENT_STYLE_LIGHT_CUSTOM = (host.getAttribute("data-tencent-style-light") || "").trim();
  var TENCENT_STYLE_DARK_CUSTOM = (host.getAttribute("data-tencent-style-dark") || "").trim();
  var GEO_BASE = host.getAttribute("data-geo-base") || "";
  var GEO_ASSET = host.getAttribute("data-geo-asset") || "";
  var FOG_CITIES_URL = host.getAttribute("data-fog-cities") || "";
  var FOG_WORKER_URL = host.getAttribute("data-fog-worker") || "";
  var FOG_SCRIPT_FOG = host.getAttribute("data-fog-script-fog") || "";
  var FOG_SCRIPT_GCJ = host.getAttribute("data-fog-script-gcj") || "";
  var FOG_LIT_TEXT = host.getAttribute("data-text-fog-lit") || "点亮 {cities} 座城市 {provinces} 个省份";
  var FOG_LOADING_TEXT = host.getAttribute("data-text-fog-loading") || "迷雾数据加载中…";
  var FAILED_TEXT = host.getAttribute("data-text-failed") || "地图加载失败";
  var TEXT = {
    retry: host.getAttribute("data-text-retry") || "重试",
    dragOn: host.getAttribute("data-text-drag") || "启用地图拖动",
    dragOff: host.getAttribute("data-text-lock") || "锁定地图",
    locateDenied: host.getAttribute("data-text-locate-denied") || "定位失败：没有权限或不可用",
    locating: host.getAttribute("data-text-locating") || "正在定位…",
    myLocation: host.getAttribute("data-text-my-location") || "我的位置",
  };
  var SETTINGS_KEY = "fp-map-settings-v1";
  var SETTINGS_REV = 5;
  function defaultMapSettings() {
    // rev2：兴趣点/拖动默认开（城市名在腾讯 point 层；整页已锁滚后触摸也默认可拖）。
    // showFog 默认关（对齐 hyoban）；旧存盘无此键时按 false，不必升 SETTINGS_REV。
    // rev3：底图样式与外观拆开。lighting=auto 跟随站点。
    // rev4：腾讯样式只留默认与卫星；旧的 standard/soft 并入默认（浅色淡雅、深色定制）。
    // rev5：道路地名默认关闭。
    return {
      rev: SETTINGS_REV,
      showPhotoPins: true,
      mapDrag: true,
      basemap: "auto",
      lighting: "auto",
      showLabels: false,
      showPois: true,
      showFog: false,
    };
  }
  function normalizeBasemap(value, fallback) {
    if (value === "satellite") return "satellite";
    if (value === "auto" || value === "standard" || value === "soft") return "auto";
    return fallback || "auto";
  }
  function normalizeLighting(value, fallback) {
    if (value === "auto" || value === "light" || value === "dark") {
      return value;
    }
    return fallback || "auto";
  }
  function radioValue(root, fallback) {
    if (!root) return fallback;
    var on = root.querySelector("input:checked");
    return on && on.value ? on.value : fallback;
  }
  function setRadioValue(root, value) {
    if (!root) return;
    var input = root.querySelector('input[value="' + value + '"]');
    if (input) input.checked = true;
  }
  function readSettings() {
    try {
      var raw = window.localStorage && window.localStorage.getItem(SETTINGS_KEY);
      if (!raw) return defaultMapSettings();
      var parsed = JSON.parse(raw) || {};
      var base = defaultMapSettings();
      var rev = parseInt(parsed.rev, 10);
      if (!isFinite(rev)) rev = 0;
      var next = {
        rev: SETTINGS_REV,
        showPhotoPins: parsed.showPhotoPins !== false,
        mapDrag: parsed.mapDrag !== false,
        basemap: normalizeBasemap(parsed.basemap, base.basemap),
        lighting: normalizeLighting(parsed.lighting, base.lighting),
        showLabels: parsed.showLabels === true,
        showPois: parsed.showPois !== false,
        showFog: parsed.showFog === true,
      };
      // 旧存盘（无 rev 或 rev<2）：一次性打开兴趣点与拖动，其它项保留。
      // rev<3：补上 lighting=auto。rev<4：standard/soft 由 normalizeBasemap 并入 auto。
      // rev<5：道路地名改为默认关闭。
      if (rev < 2) {
        next.showPois = true;
        next.mapDrag = true;
      }
      if (rev < 5) {
        next.showLabels = false;
      }
      if (rev < SETTINGS_REV) {
        writeSettings(next);
      }
      return next;
    } catch (e) {
      return defaultMapSettings();
    }
  }
  function writeSettings(next) {
    try {
      if (window.localStorage) {
        if (next && next.rev == null) next.rev = SETTINGS_REV;
        window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
      }
    } catch (e) {
      /* ignore quota */
    }
  }
  var mapSettings = readSettings();

  // 腾讯内置主题与 key 无关，无需控制台：DEFAULT / LIGHT / DARK / GAME。
  // 浅色默认（跟随站点 auto）与淡雅 soft 用 LIGHT；标准才用 DEFAULT 或浅色自定义 styleId。
  // 深色优先控制台绑定的深色 styleId，否则内置 DARK。GAME 不作默认。
  var TENCENT_STYLE_DEFAULT = "DEFAULT";
  var TENCENT_STYLE_SOFT = "LIGHT";
  var TENCENT_STYLE_DARK = "DARK";
  var TENCENT_SRC = "https://map.qq.com/api/gljs?v=1.exp&key=";
  var MAPBOX_VERSION = "v3.35.0";
  var MAPBOX_JS = "https://api.mapbox.com/mapbox-gl-js/" + MAPBOX_VERSION + "/mapbox-gl.js";
  var MAPBOX_CSS = "https://api.mapbox.com/mapbox-gl-js/" + MAPBOX_VERSION + "/mapbox-gl.css";
  // Mapbox 备用：浅色默认/淡雅 light-v11；标准 streets-v12；深色 dark-v11。
  var MAPBOX_STREETS_STYLE = "mapbox://styles/mapbox/streets-v12";
  var MAPBOX_SOFT_STYLE = "mapbox://styles/mapbox/light-v11";
  var MAPBOX_SAT_STYLE = "mapbox://styles/mapbox/satellite-streets-v12";
  var MAPBOX_DARK_CLASSIC = "mapbox://styles/mapbox/dark-v11";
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
  var userLocateGate = createGenerationGate();
  var settingsBtn = host.querySelector("[data-fp-map-settings]");
  var settingsPanel = host.querySelector("[data-fp-map-settings-panel]");
  var settingPhotos = host.querySelector("[data-fp-setting-photos]");
  var settingDrag = host.querySelector("[data-fp-setting-drag]");
  var settingBasemap = host.querySelector("[data-fp-setting-basemap]");
  var settingLighting = host.querySelector("[data-fp-setting-lighting]");
  var settingLabels = host.querySelector("[data-fp-setting-labels]");
  var settingPois = host.querySelector("[data-fp-setting-pois]");
  var settingFog = host.querySelector("[data-fp-setting-fog]");
  var fogLegend = host.querySelector("[data-fp-fog-legend]");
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
    fogLayer: null,
    fogRegions: null,
    fogRegionsText: "",
    fogOfWar: null,
    fogLoadPromise: null,
    fogPrefetchScheduled: false,
    fogWorker: null,
    fogWorkerReady: null,
    fogWorkerSeq: 0,
    fogPaintToken: 0,
    infoWindow: null,
    popup: null,
    DomOverlay: null,
    selectedVisitId: "",
    selectedPlaceId: "",
    selectedPointId: "",
    filterYear: 0,
    index: null,
    // 主图腾讯失败过一次就别再试，同一会话单向降级 Mapbox 后不再回退腾讯。
    mapboxBroken: false,
    tencentBroken: false,
    pinSyncBound: false,
    lastPlanSig: "",
    // 首屏瓦片就绪后，切年 fitBounds 不必再等 tilesloaded（最长 2.5s）。
    mapIdleOnce: false,
    // fitBounds 动画期间忽略 zoomend 重钉，避免拆掉正在加载的照片。
    cameraFitting: false,
    // hyoban 式镜头：点地点前保存视野，关记录后 restore；连点第二个钉保留首份快照。
    savedCamera: null,
    cameraDirty: false,
    // 选中锚点色点：独立钉在地图层，z 低于照片钉，避免盖住邻近未选中照片。
    anchorDotMb: null,
    anchorDotOverlay: null,
    anchorDotEl: null,
    // 定位我的位置：公开坐标始终 WGS84，腾讯渲染时再转 GCJ-02。
    userLocation: null,
    userDotMb: null,
    userDotOverlay: null,
    userDotEl: null,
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
    if (MAPBOX_TOKEN && !state.mapboxBroken) return "mapbox";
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
    var dragOn = mapSettings.mapDrag !== false;
    if (!canvas.id) canvas.id = "fp-map-canvas";
    state.map = new TMap.Map(canvas.id, {
      center: new TMap.LatLng(35.5, 104.2),
      zoom: 4,
      // 索引图保持 2D：俯仰 0、不旋转。
      viewMode: "2D",
      pitch: 0,
      rotation: 0,
      // 手势跟 mapSettings.mapDrag（默认开）；grip 仍可临时锁/开。
      scrollable: dragOn,
      draggable: dragOn,
      touchZoomable: dragOn,
      doubleClickZoom: dragOn,
      mapStyleId: resolveTencentStyleId(),
    });
    // 构造参数偶发不生效时再显式设一次。
    try {
      state.map.setScrollable(dragOn);
    } catch (e) {
      /* 旧 SDK */
    }
    // 只用自定义 +/-，并去掉默认旋转控件；保留 LOGO / 版权 / 比例尺。
    removeTencentDefaultControls(state.map, TMap);
    state.provider = "tencent";
    cameraDirtyBound = false;
    try {
      applyBasemapFromSettings();
    } catch (eBasemap) {}
    bindCameraDirtyTracking();
    return whenMapIdle();
  }

  function createMapboxMap() {
    var mapboxgl = window.mapboxgl;
    mapboxgl.accessToken = MAPBOX_TOKEN;
    var dragOn = mapSettings.mapDrag !== false;
    state.map = new mapboxgl.Map({
      container: canvas,
      style: resolveMapboxStyle(),
      center: [104.2, 35.5],
      zoom: 3.2,
      pitch: 0,
      bearing: 0,
      // 2D 索引图：不要倾斜、不要旋转；手势跟 mapSettings.mapDrag。
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      scrollZoom: dragOn,
      dragPan: dragOn,
      touchZoomRotate: dragOn,
      doubleClickZoom: dragOn,
      // 官方 attribution 必须保留（Mapbox 的授权要求）。
      attributionControl: true,
    });
    state.provider = "mapbox";
    cameraDirtyBound = false;
    try {
      applyBasemapFromSettings();
    } catch (eBasemap) {}
    bindCameraDirtyTracking();
    // 换样式会丢掉图层：浅底在 style.load 里按当前分片重建；DOM 标注不受影响。
    // 容器尺寸若在 style 就绪前是 0，这里补一次 resize，避免首屏只有图钉没有瓦片。
    state.map.on("style.load", function () {
      applyMapboxStandardConfig();
      applyMapboxLabelPois();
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
      // 地图已经亮过一次：切年只是改点位，不要再等 tilesloaded / 2.5s 才飞镜头。
      if (state.mapIdleOnce) {
        resizeMap();
        resolve();
        return;
      }
      resizeMap();
      var settled = false;
      function finish() {
        if (settled) return;
        settled = true;
        state.mapIdleOnce = true;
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
    markOverlaySizesDirty();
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
        var sh = panelEl ? panelEl.getBoundingClientRect().height : 0;
        // sheet 刚打开时高度可能仍是 0：先读 CSS 变量，再按窄屏实测比例估（地点约 0.70 vh）。
        if (sh < 80 && stage) {
          var cssH = parseFloat(stage.style.getPropertyValue("--fp-overlay-sheet-h") || "0");
          if (cssH > 80) sh = cssH;
        }
        if (sh < 80) {
          var placeOpen = !!(document.querySelector(".fp-page[data-fp-place]"));
          sh = Math.round(window.innerHeight * (placeOpen ? 0.7 : 0.58));
        }
        // 钉+标题在点上方，底部再多留一点，避免标题贴着 sheet 顶边。
        pad.bottom = Math.max(base, Math.round(sh + 48 + pinR));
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

  var restoreCameraTimer = 0;
  var SHEET_CLOSE_MS = 260; // 对齐窄屏 sheet 0.24s transform
  // 面板开合由 footprints.js 管（含路径导航）；切年才 fit，窄屏开合不 resize。
  // 仅「刚打开」才等 CSS 落稳；已开着时 whenSheetSettled 立刻 resolve。
  var sheetWasOpen = !!(stage && stage.hasAttribute("data-fp-list-open"));
  var sheetSettling = false;
  var sheetSettleTimer = 0;
  var sheetSettleWaiters = [];

  function finishSheetSettle() {
    sheetSettling = false;
    if (sheetSettleTimer) {
      window.clearTimeout(sheetSettleTimer);
      sheetSettleTimer = 0;
    }
    var waiters = sheetSettleWaiters.splice(0, sheetSettleWaiters.length);
    for (var i = 0; i < waiters.length; i++) {
      try {
        waiters[i]();
      } catch (e) {
        /* ignore */
      }
    }
  }

  function beginSheetSettle() {
    if (reducedMotion() || !isNarrow()) {
      finishSheetSettle();
      return;
    }
    sheetSettling = true;
    if (sheetSettleTimer) window.clearTimeout(sheetSettleTimer);
    sheetSettleTimer = window.setTimeout(finishSheetSettle, SHEET_CLOSE_MS);
  }

  function syncSheetOpenState() {
    var open = !!(stage && stage.hasAttribute("data-fp-list-open"));
    if (open && !sheetWasOpen) {
      sheetWasOpen = true;
      beginSheetSettle();
    } else if (!open && sheetWasOpen) {
      sheetWasOpen = false;
      finishSheetSettle();
    } else {
      sheetWasOpen = open;
    }
  }

  if (stage && typeof MutationObserver !== "undefined") {
    try {
      var sheetOpenMo = new MutationObserver(function () {
        syncSheetOpenState();
      });
      sheetOpenMo.observe(stage, { attributes: true, attributeFilter: ["data-fp-list-open"] });
    } catch (eMo) {
      /* ignore */
    }
  }

  function whenSheetSettled() {
    return new Promise(function (resolve) {
      syncSheetOpenState();
      if (reducedMotion() || !isNarrow()) {
        resolve();
        return;
      }
      if (!stage || !stage.hasAttribute("data-fp-list-open") || !sheetSettling) {
        resolve();
        return;
      }
      var panelEl = stage.querySelector("[data-fp-panel], .fp-panel, .fp-list");
      var cleaned = false;
      function cleanup() {
        if (cleaned) return;
        cleaned = true;
        if (panelEl) {
          try {
            panelEl.removeEventListener("transitionend", onEnd);
          } catch (e) {
            /* ignore */
          }
        }
      }
      function onEnd(ev) {
        if (ev && ev.propertyName && ev.propertyName.indexOf("transform") === -1) return;
        // transition 提前结束：统一走 finishSheetSettle，由 waiter resolve。
        finishSheetSettle();
      }
      sheetSettleWaiters.push(function () {
        cleanup();
        resolve();
      });
      if (panelEl) {
        try {
          panelEl.addEventListener("transitionend", onEnd);
        } catch (e2) {
          /* ignore */
        }
      }
    });
  }

  /**
   * 触摸端可用 grip 临时锁拖动。整页已 overflow:hidden 后默认开拖动更顺手。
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
    // 不再强制关拖动；触摸默认开，grip 状态由 applyDragFromSettings 同步。
    applyDragFromSettings();
    if (zoomBox) zoomBox.hidden = false;
    hideFail();
    if (!reducedMotion()) {
      canvas.classList.add("fp-map-fade");
    }
    resizeMap();
    // 地图已可互动后再低优先预取市界；不挡首屏瓦片与钉子。
    scheduleFogPrefetch();
    if (state.userLocation) showUserLocation(state.userLocation.lat, state.userLocation.lng);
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
    cancelPendingUserLocate();
    if (!state.map) return;
    clearMapAnchorDot({ fade: false });
    removeUserLocationDot();
    clearMarkers();
    try {
      if (state.boundaryLayer) state.boundaryLayer.setMap(null);
      if (state.fogLayer) state.fogLayer.setMap(null);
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
    state.fogLayer = null;
    if (state.fogWorker) {
      try {
        state.fogWorker.terminate();
      } catch (e) {
        /* ignore */
      }
      state.fogWorker = null;
      state.fogWorkerReady = null;
    }
    state.infoWindow = null;
    state.popup = null;
    state.DomOverlay = null;
    state.pinSyncBound = false;
    state.mapIdleOnce = false;
    if (typeof resetCameraFitLock === "function") resetCameraFitLock();
    else {
      state.cameraFitting = false;
      if (cameraFitTimer) {
        window.clearTimeout(cameraFitTimer);
        cameraFitTimer = 0;
      }
    }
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
    if (provider === "tencent") {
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

    // 无腾讯 Key，或本会话腾讯已失败：走 Mapbox 备用。
    state.providerReason = state.tencentBroken ? "fallback-error" : "default";
    return bootMapbox().then(afterMapReady);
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
      syncFog();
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

  function imgPool() {
    return typeof window !== "undefined" ? window.FootprintsImgPool : null;
  }

  function bindPinThumbFallback(img, original, thumb) {
    if (!img || !original || !thumb || original === thumb) return;
    img.setAttribute("data-fp-full-src", original);
    if (img._fpThumbFallback) return;
    img._fpThumbFallback = function () {
      var full = img.getAttribute("data-fp-full-src") || "";
      if (!full) return;
      if ((img.getAttribute("src") || "") === full) return;
      img.src = full;
    };
    img.addEventListener("error", img._fpThumbFallback);
  }

  /** 优先取出已解码的钉图，避免切年 / 重算聚合时再下一次、抢主线程。钉面用 CDN 缩略，失败回原图。 */
  function pinImageEl(url) {
    var pool = imgPool();
    var thumb = pinCoverThumbUrl(url);
    var img = pool && pool.acquire ? pool.acquire(thumb, "fp-pin-img") : null;
    if (!img) {
      img = document.createElement("img");
      img.className = "fp-pin-img";
      if (thumb) img.src = thumb;
    }
    bindPinThumbFallback(img, url, thumb);
    img.alt = "";
    img.draggable = false;
    img.decoding = "async";
    img.setAttribute("aria-hidden", "true");
    return img;
  }

  function clearMarkers() {
    var pool = imgPool();
    state.markers.forEach(function (entry) {
      try {
        if (!entry) return;
        if (pool && pool.harvest && entry.el) pool.harvest(entry.el);
        if (entry.mb && entry.mb.remove) entry.mb.remove();
        releaseOverlaySizeObserver(entry.overlay);
        if (entry.overlay && entry.overlay.setMap) entry.overlay.setMap(null);
      } catch (e) {
        /* 卸钉失败不阻塞 */
      }
    });
    state.markers = [];
    state.lastPlanSig = "";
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

  function releaseOverlaySizeObserver(overlay) {
    if (!overlay || !overlay._fpSizeObserver) return;
    try {
      overlay._fpSizeObserver.disconnect();
    } catch (e) {
      /* ignore */
    }
    overlay._fpSizeObserver = null;
  }

  function watchOverlaySize(overlay, el) {
    if (!overlay || !el || typeof ResizeObserver === "undefined") return;
    releaseOverlaySizeObserver(overlay);
    try {
      overlay._fpSizeObserver = new ResizeObserver(function () {
        overlay._fpSizeDirty = true;
      });
      overlay._fpSizeObserver.observe(el);
    } catch (e) {
      overlay._fpSizeObserver = null;
    }
  }

  function markOverlaySizesDirty() {
    function mark(overlay) {
      if (overlay) overlay._fpSizeDirty = true;
    }
    (state.markers || []).forEach(function (entry) {
      if (entry) mark(entry.overlay);
    });
    mark(state.anchorDotOverlay);
    mark(state.userDotOverlay);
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
      this._fpSizeW = 0;
      this._fpSizeH = 0;
      this._fpSizeDirty = true;
      this._fpSizeObserver = null;
    };
    FpPinOverlay.prototype.createDOM = function () {
      if (this.el) {
        this.el.style.pointerEvents = "none";
        if (!this.el.style.zIndex) this.el.style.zIndex = "1101";
      }
      this._fpSizeDirty = true;
      watchOverlaySize(this, this.el);
      return this.el;
    };
    var parentOnDestroy = FpPinOverlay.prototype.onDestroy;
    FpPinOverlay.prototype.onDestroy = function () {
      releaseOverlaySizeObserver(this);
      if (typeof parentOnDestroy === "function" && parentOnDestroy !== FpPinOverlay.prototype.onDestroy) {
        parentOnDestroy.call(this);
      }
    };
    FpPinOverlay.prototype.updateDOM = function () {
      if (!this.map || !this.dom) return;
      this.dom.style.pointerEvents = "none";
      if (this.dom.parentElement) {
        this.dom.parentElement.style.pointerEvents = "none";
        this.dom.parentElement.style.overflow = "visible";
      }
      this.dom.style.overflow = "visible";
      var pixel = this.map.projectToContainer(this.position);
      // offsetWidth/Height 会强制布局。镜头每帧都会进 updateDOM，尺寸只在首次、内容/断点变化时再量。
      if (this._fpSizeDirty || !this._fpSizeW || !this._fpSizeH) {
        var measuredW = this.dom.offsetWidth;
        var measuredH = this.dom.offsetHeight;
        if (measuredW && measuredH) {
          this._fpSizeW = measuredW;
          this._fpSizeH = measuredH;
          this._fpSizeDirty = false;
        }
      }
      var w = this._fpSizeW || 62;
      var h = this._fpSizeH || 62;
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

  function countClusterPhotos(members) {
    var n = 0;
    var i;
    var j;
    var photos;
    for (i = 0; i < (members || []).length; i++) {
      photos = (members[i].row && members[i].row.photos) || [];
      for (j = 0; j < photos.length; j++) {
        if (photos[j] && photos[j].asset) n += 1;
      }
    }
    return n;
  }

  function clusterPlaceNames(plan) {
    if (plan && plan.clusterPlaces && plan.clusterPlaces.length) {
      return plan.clusterPlaces.map(function (p) {
        return (p && p.name) || "";
      });
    }
    if (planApi && typeof planApi.uniqueClusterPlaces === "function") {
      return planApi.uniqueClusterPlaces((plan && plan.members) || []).map(function (p) {
        return (p && p.name) || "";
      });
    }
    // 回退：按 members 最新优先去重 placeId。
    var members = (plan && plan.members) || [];
    var names = [];
    var seen = Object.create(null);
    var i;
    for (i = members.length - 1; i >= 0; i--) {
      var m = members[i];
      var id =
        (m && m.placeId) ||
        (m && m.row && m.row.id) ||
        "";
      if (!id && m && m.id) {
        var raw = String(m.id);
        var at = raw.indexOf("@");
        id = at >= 0 ? raw.slice(0, at) : raw;
      }
      id = String(id || "");
      if (!id || seen[id]) continue;
      seen[id] = true;
      names.push((m.row && m.row.name) || "");
    }
    if (!names.length && plan && plan.clusterTitle) names.push(String(plan.clusterTitle).trim());
    if (!names.length && plan && plan.row && plan.row.name) names.push(plan.row.name);
    return names;
  }

  function clusterPlaceName(plan) {
    var names = clusterPlaceNames(plan);
    if (names.length) return String(names[0] || "").trim();
    return "";
  }

  function clusterPlacesLabel(namesOrName, placeCount) {
    if (planApi && typeof planApi.clusterPlacesLabel === "function") {
      return planApi.clusterPlacesLabel(namesOrName, placeCount);
    }
    var names = Array.isArray(namesOrName) ? namesOrName.slice() : [namesOrName];
    var cleaned = [];
    var i;
    for (i = 0; i < names.length; i++) {
      var item = names[i];
      if (item && typeof item === "object") cleaned.push(String(item.name || "").trim());
      else cleaned.push(String(item || "").trim());
    }
    var n = placeCount != null ? Number(placeCount) || 0 : 0;
    if (!(placeCount != null)) {
      n = 0;
      for (i = 0; i < cleaned.length; i++) if (cleaned[i]) n += 1;
    }
    if (n <= 0) return cleaned[0] ? cleaned[0] : "0 条记录";
    if (n === 1) return cleaned[0] || "1 条记录";
    if (n === 2) {
      var a = cleaned[0] || "";
      var b = cleaned[1] || "";
      if (a && b) return a + "、" + b;
      if (a || b) return a || b;
      return "2 条记录";
    }
    var base = cleaned[0] || "";
    var others = Math.max(n - 1, 0);
    if (!base) return String(n) + " 条记录";
    return base + " 等 " + others + " 条";
  }

  function clusterPhotoCount(plan) {
    if (plan && plan.photoCount != null) return plan.photoCount;
    return countClusterPhotos((plan && plan.members) || []);
  }

  function clusterPlaceCount(plan) {
    if (plan && plan.placeCount != null) return plan.placeCount;
    if (plan && plan.clusterPlaces && plan.clusterPlaces.length) return plan.clusterPlaces.length;
    if (planApi && typeof planApi.uniqueClusterPlaces === "function") {
      return planApi.uniqueClusterPlaces((plan && plan.members) || []).length;
    }
    var members = (plan && plan.members) || [];
    var seen = Object.create(null);
    var n = 0;
    var i;
    for (i = 0; i < members.length; i++) {
      var m = members[i];
      var id =
        (m && m.placeId) ||
        (m && m.row && m.row.id) ||
        "";
      if (!id && m && m.id) {
        var raw = String(m.id);
        var at = raw.indexOf("@");
        id = at >= 0 ? raw.slice(0, at) : raw;
      }
      id = String(id || "");
      if (!id || seen[id]) continue;
      seen[id] = true;
      n += 1;
    }
    if (n) return n;
    return (plan && plan.count) || 0;
  }

  function clusterCovers(plan) {
    if (plan && plan.covers && plan.covers.length) return plan.covers.slice(0, 3);
    if (plan && plan.cover) return [plan.cover];
    return [];
  }

  /** 最新在上，背后两张向外转开；不足 3 张用年份色空脸补齐，看起来仍是一叠。 */
  function buildClusterStack(covers) {
    var stack = document.createElement("span");
    stack.className = "fp-pin-stack";
    stack.setAttribute("aria-hidden", "true");
    var faces = (covers || []).slice(0, 3);
    while (faces.length < 3) faces.push("");
    var ordered = faces.slice().reverse();
    var i;
    for (i = 0; i < ordered.length; i++) {
      var face = document.createElement("span");
      face.className = "fp-pin-face";
      if (ordered[i]) {
        face.appendChild(pinImageEl(ordered[i]));
      } else {
        var empty = document.createElement("span");
        empty.className = "fp-pin-face-empty";
        face.appendChild(empty);
      }
      stack.appendChild(face);
    }
    return stack;
  }

  function appendClusterLabel(wrap, plan) {
    var photoN = clusterPhotoCount(plan);
    var placeN = clusterPlaceCount(plan);
    var label = document.createElement("span");
    label.className = "fp-pin-label fp-pin-label--multi";
    var meta = document.createElement("span");
    meta.className = "fp-pin-label-meta";
    meta.textContent = photoN > 0 ? photosLabel(photoN) : String(placeN) + " 条记录";
    var title = document.createElement("span");
    title.className = "fp-pin-label-title";
    title.textContent = clusterPlacesLabel(clusterPlaceNames(plan), placeN);
    label.appendChild(meta);
    label.appendChild(title);
    wrap.appendChild(label);
    wrap._label = label;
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
    wrap.style.zIndex = String(1100 + (plan.z || 1));
    // 聚合封面来自最新成员：主色跟最新年份，避免蓝框/橙徽章跨年打架。
    var members = plan.members || [];
    var member =
      plan.type === "cluster" && members.length
        ? members[members.length - 1]
        : members[0];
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
          ? clusterPlacesLabel(clusterPlaceNames(plan), clusterPlaceCount(plan)) +
            "，" +
            (clusterPhotoCount(plan) > 0
              ? photosLabel(clusterPhotoCount(plan))
              : String(clusterPlaceCount(plan)) + " 条记录")
          : (plan.row && plan.row.name) || ""
      );
      el.innerHTML = lucideCameraSvg();
      if (plan.type === "cluster") {
        var dotBadge = document.createElement("span");
        dotBadge.className = "fp-pin-count";
        var dotN = clusterPhotoCount(plan) || clusterPlaceCount(plan);
        dotBadge.textContent = String(dotN);
        dotBadge.dataset.digits = String(dotN).length;
        el.appendChild(dotBadge);
      }
    } else if (plan.type === "photo") {
      el.classList.add("fp-pin--photo");
      el.setAttribute(
        "aria-label",
        ((plan.row && plan.row.name) || "") + "，" + photosLabel(plan.count || 0)
      );
      el.appendChild(pinImageEl(plan.cover));
      var yearDot = document.createElement("span");
      yearDot.className = "fp-pin-year";
      yearDot.setAttribute("aria-hidden", "true");
      el.appendChild(yearDot);
      if ((plan.count || 0) > 1) {
        var multi = document.createElement("span");
        multi.className = "fp-pin-count";
        multi.textContent = String(plan.count || 0);
        multi.dataset.digits = String(plan.count || 0).length;
        el.appendChild(multi);
      }
    } else if (plan.type === "cluster") {
      el.classList.add("fp-pin--cluster");
      var placeN = clusterPlaceCount(plan);
      var photoN = clusterPhotoCount(plan);
      var titleText = clusterPlacesLabel(clusterPlaceNames(plan), placeN);
      var metaText = photoN > 0 ? photosLabel(photoN) : String(placeN) + " 条记录";
      el.setAttribute("aria-label", titleText + "，" + metaText);
      var inner = document.createElement("span");
      inner.className = "fp-pin-cluster-inner";
      inner.appendChild(buildClusterStack(clusterCovers(plan)));
      var yearDot2 = document.createElement("span");
      yearDot2.className = "fp-pin-year";
      yearDot2.setAttribute("aria-hidden", "true");
      inner.appendChild(yearDot2);
      var badge = document.createElement("span");
      badge.className = "fp-pin-count";
      var badgeN = photoN > 0 ? photoN : placeN;
      badge.textContent = String(badgeN);
      badge.dataset.digits = String(badgeN).length;
      inner.appendChild(badge);
      el.appendChild(inner);
    }
    if (plan.type === "cluster") {
      appendClusterLabel(wrap, plan);
    } else {
      var caption = photoCaptionOf(plan);
      if (caption) {
        var label = document.createElement("span");
        label.className = "fp-pin-label";
        label.textContent = caption;
        wrap.appendChild(label);
        wrap._label = label;
      }
    }
    wrap.addEventListener("dragstart", function (ev) {
      ev.preventDefault();
    });
    // 触控兜底：父级 pe:none 的 WebView 上轻触可能丢 click。
    // pointerup 打开后浏览器常再派发 click；短窗口只吃掉那次合成 click，不挡稍后真二次点击。
    // 真机坑：触摸微抖 / 地图抢势会导致 pointerup 放弃且浏览器也不发 click，只剩 focus → 只冒标题不摊开。
    var pinArmed = null;
    var suppressPinClickUntil = 0;
    var PIN_CLICK_DEDUP_MS = 450;
    try {
      wrap.style.touchAction = "manipulation";
      el.style.touchAction = "manipulation";
    } catch (eTouch) {
      /* ignore */
    }
    function firePin(ev) {
      if (ev) {
        try {
          ev.preventDefault();
        } catch (ePrev) {
          /* ignore */
        }
        try {
          ev.stopPropagation();
        } catch (eStop) {
          /* ignore */
        }
      }
      onPinClick(plan, el);
    }
    el.addEventListener("click", function (ev) {
      if (Date.now() < suppressPinClickUntil) {
        ev.preventDefault();
        ev.stopPropagation();
        return;
      }
      firePin(ev);
    });
    el.addEventListener(
      "pointerdown",
      function (ev) {
        if (ev.pointerType === "mouse" && ev.button !== 0) return;
        pinArmed = { x: ev.clientX, y: ev.clientY, t: Date.now() };
        // 非鼠标：拦住默认与冒泡，避免地图拖势把点击吃成「只 focus 出标题」。
        if (ev.pointerType && ev.pointerType !== "mouse") {
          try {
            ev.preventDefault();
          } catch (e1) {
            /* ignore */
          }
          try {
            ev.stopPropagation();
          } catch (e2) {
            /* ignore */
          }
        }
      },
      { passive: false }
    );
    el.addEventListener("pointerup", function (ev) {
      if (!pinArmed) return;
      var dx = Math.abs(ev.clientX - pinArmed.x);
      var dy = Math.abs(ev.clientY - pinArmed.y);
      var dt = Date.now() - pinArmed.t;
      pinArmed = null;
      var slop = ev.pointerType === "mouse" ? 14 : 40;
      if (dx > slop || dy > slop || dt > 1000) return;
      if (ev.pointerType === "mouse") return;
      firePin(ev);
      suppressPinClickUntil = Date.now() + PIN_CLICK_DEDUP_MS;
    });
    el.addEventListener("pointercancel", function () {
      pinArmed = null;
    });
    wrap.style.pointerEvents = "none";
    el.style.pointerEvents = "auto";
    if (!wrap.style.zIndex || Number(wrap.style.zIndex) < 1100) {
      wrap.style.zIndex = String(1100 + (plan.z || 1));
    }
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

  function planItemKey(plan) {
    if (!plan) return "";
    var ids = (plan.members || [])
      .map(function (m) {
        return m.id;
      })
      .join(",");
    return (plan.type || "") + ":" + ids;
  }

  function removeMarkerEntry(entry) {
    if (!entry) return;
    var pool = imgPool();
    try {
      if (pool && pool.harvest && entry.el) pool.harvest(entry.el);
      if (entry.mb && entry.mb.remove) entry.mb.remove();
      releaseOverlaySizeObserver(entry.overlay);
      if (entry.overlay && entry.overlay.setMap) entry.overlay.setMap(null);
    } catch (e) {
      /* 卸钉失败不阻塞 */
    }
  }

  function addMarkerEntry(plan) {
    if (!state.map || !plan) return null;
    if (state.provider === "tencent") {
      var Overlay = ensureTencentOverlayClass();
      if (!Overlay) return null;
      var el = createPinElement(plan);
      var member = plan.members && plan.members[0];
      var position = plan.type === "cluster"
        ? (member && member.position) || plan.position
        : (plan.members[0] && plan.members[0].position);
      if (!position && member) {
        var local = gcj.fromPublicLocation(member.row.public_location);
        if (local) position = new window.TMap.LatLng(local.lat, local.lng);
      }
      if (!position) return null;
      var overlay = new Overlay({
        map: state.map,
        position: position,
        el: el,
        anchorMode: "center",
        offsetX: plan.offsetX || 0,
        offsetY: plan.offsetY || 0,
      });
      return {
        el: el,
        pin: el._pin,
        plan: plan,
        overlay: overlay,
        placeId: (plan.row && plan.row.id) || (plan.members && plan.members[0] && plan.members[0].placeId) || "",
      };
    }
    var mapboxgl = window.mapboxgl;
    var elMb = createPinElement(plan);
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
      element: elMb,
      anchor: "center",
      offset: [plan.offsetX || 0, plan.offsetY || 0],
    })
      .setLngLat([lng, lat])
      .addTo(state.map);
    return {
      el: elMb,
      pin: elMb._pin,
      plan: plan,
      mb: marker,
      placeId: (plan.row && plan.row.id) || (plan.members && plan.members[0] && plan.members[0].placeId) || "",
    };
  }

  function updateMarkerEntry(entry, plan) {
    if (!entry || !plan) return;
    entry.plan = plan;
    entry.placeId =
      (plan.row && plan.row.id) ||
      (plan.members && plan.members[0] && plan.members[0].placeId) ||
      entry.placeId ||
      "";
    try {
      if (entry.overlay) {
        entry.overlay.offsetX = plan.offsetX || 0;
        entry.overlay.offsetY = plan.offsetY || 0;
        if (typeof entry.overlay.updateDOM === "function") entry.overlay.updateDOM();
      }
      if (entry.mb && typeof entry.mb.setOffset === "function") {
        entry.mb.setOffset([plan.offsetX || 0, plan.offsetY || 0]);
      }
      if (entry.el) {
        var z = 1100 + (plan.z || 1);
        entry.el.style.zIndex = String(z);
        entry.el.dataset.fpBaseZ = String(z);
      }
    } catch (e) {
      /* 更新失败下次整表重建 */
    }
  }

  function paintMarkers(planned) {
    // 相机动画中禁止整表拆钉；结束后 endCameraFit 会再 replan 一次。
    if (state.cameraFitting) return;
    if (!state.map) return;
    planned = planned || [];
    if (!planned.length) {
      clearMarkers();
      return;
    }

    var prevByKey = Object.create(null);
    state.markers.forEach(function (entry) {
      if (!entry || !entry.plan) return;
      var key = planItemKey(entry.plan);
      if (key && !prevByKey[key]) prevByKey[key] = entry;
    });

    var next = [];
    var kept = Object.create(null);
    planned.forEach(function (plan) {
      var key = planItemKey(plan);
      var existing = key ? prevByKey[key] : null;
      if (existing && !kept[key]) {
        kept[key] = true;
        updateMarkerEntry(existing, plan);
        next.push(existing);
        return;
      }
      var created = addMarkerEntry(plan);
      if (created) {
        if (key) kept[key] = true;
        next.push(created);
      }
    });

    state.markers.forEach(function (entry) {
      if (!entry || !entry.plan) {
        removeMarkerEntry(entry);
        return;
      }
      var key = planItemKey(entry.plan);
      if (key && kept[key]) return;
      removeMarkerEntry(entry);
    });
    state.markers = next;
  }

  function planSignature(planned) {
    if (!planned || !planned.length) return "";
    return planned
      .map(function (p) {
        return planItemKey(p);
      })
      .join("|");
  }

  function replanPins() {
    if (!state.map || !state.points.length || !planApi) return;
    if (state.cameraFitting) return;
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
      if (state.cameraFitting) return;
      if (timer) window.clearTimeout(timer);
      timer = window.setTimeout(function () {
        timer = 0;
        if (state.cameraFitting) return;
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

  var cameraFitTimer = 0;
  var cameraFitGen = 0;
  var cameraFitUnbind = null;
  var pinRevealTimer = 0;
  /** 本段相机动画是否藏过钉；easeCameraTo / restore 路径不藏。 */
  var cameraFitHidePins = false;

  /** 相机忙锁期间可选藏钉层（不是整张底图）。停稳并完成重钉后再淡入。 */
  function setCameraFitPinHidden(hidden) {
    if (!host || !host.classList) return;
    host.classList.toggle("fp-map--camera-fit", !!hidden);
  }

  function schedulePinRevealIfUnlocked() {
    if (pinRevealTimer) {
      window.clearTimeout(pinRevealTimer);
      pinRevealTimer = 0;
    }
    pinRevealTimer = window.setTimeout(function () {
      pinRevealTimer = 0;
      if (!state.cameraFitting) setCameraFitPinHidden(false);
    }, 0);
  }

  /** 只清忙锁计时/解绑，不动钉层显隐。beginCameraFit 链式接段时用这个，避免「预约显钉又立刻取消」丢状态。 */
  function clearCameraFitTimers() {
    cameraFitGen += 1;
    if (cameraFitTimer) {
      window.clearTimeout(cameraFitTimer);
      cameraFitTimer = 0;
    }
    if (cameraFitUnbind) {
      try {
        cameraFitUnbind();
      } catch (e0) {
        /* ignore */
      }
      cameraFitUnbind = null;
    }
    state.cameraFitting = false;
    cameraAnimating = false;
  }

  function resetCameraFitLock() {
    clearCameraFitTimers();
    // 仅本段藏过钉才恢复；未藏钉不要无故 toggle 淡入。
    // 归位/切年常先清锁。若同栈随后 beginCameraFit，会取消这次恢复，避免闪一下。
    if (cameraFitHidePins) {
      cameraFitHidePins = false;
      schedulePinRevealIfUnlocked();
    }
  }

  /** 所有相机动画共用忙锁：期间 zoomend 不 replan；结束再钉一次。
   *  opts.hidePins：总览 fit / 摊开聚合等大幅换形态时藏钉；easeCameraTo（关记录 restore、进地点、定位）不藏。
   *  若上一段 hidePins 尚未显钉就立刻接下一段：要藏则保持藏；不要藏则本段结束后再显（避免钉层一直透明）。 */
  function beginCameraFit(duration, opts) {
    opts = opts || {};
    var hidePins = !!opts.hidePins;
    var ms = duration == null ? cameraAnimDuration() : duration;
    if (reducedMotion()) ms = 0;
    // 链式：上一段仍在忙锁且藏过钉，或 reset 已预约显钉（同栈随后 begin 会清掉 timer）——都要带走「待显」语义。
    var carryHidden = (state.cameraFitting && cameraFitHidePins) || !!pinRevealTimer;
    clearCameraFitTimers();
    if (pinRevealTimer) {
      window.clearTimeout(pinRevealTimer);
      pinRevealTimer = 0;
    }
    state.cameraFitting = true;
    cameraAnimating = true;
    if (hidePins) {
      cameraFitHidePins = true;
      setCameraFitPinHidden(true);
    } else {
      // 本段不主动藏；若仍带着上一段隐藏态，保持 flag，等 endCameraFit 再显。
      cameraFitHidePins = carryHidden;
    }
    var gen = cameraFitGen;
    function unlock() {
      if (gen !== cameraFitGen) return;
      endCameraFit();
    }
    if (state.map) {
      if (state.provider === "mapbox") {
        var mb = state.map;
        function onMbEnd() {
          try {
            mb.off("moveend", onMbEnd);
          } catch (e1) {
            /* ignore */
          }
          unlock();
        }
        try {
          mb.once("moveend", onMbEnd);
        } catch (e2) {
          try {
            mb.on("moveend", onMbEnd);
          } catch (e3) {
            /* ignore */
          }
        }
        cameraFitUnbind = function () {
          try {
            mb.off("moveend", onMbEnd);
          } catch (e4) {
            /* ignore */
          }
        };
      } else if (state.provider === "tencent") {
        // 腾讯 idle 在缩放动画中途、停稳之后都会触发：中途 idle 会提前解锁并重钉，
        // 停稳后的 idle 又让聚合重算拖到镜头停住之后。改听 moveend（与动画结束、zoomend 同时），
        // 与 Mapbox 一致；仍保留下面的 duration+120ms 超时兜底。
        var tm = state.map;
        function onTmEnd() {
          try {
            if (tm && typeof tm.off === "function") tm.off("moveend", onTmEnd);
          } catch (e5) {
            /* ignore */
          }
          unlock();
        }
        try {
          if (tm && typeof tm.on === "function") tm.on("moveend", onTmEnd);
        } catch (e6) {
          /* ignore */
        }
        cameraFitUnbind = function () {
          try {
            if (tm && typeof tm.off === "function") tm.off("moveend", onTmEnd);
          } catch (e7) {
            /* ignore */
          }
        };
      }
    }
    var fallback = ms <= 0 ? 0 : ms + 120;
    cameraFitTimer = window.setTimeout(unlock, fallback);
  }

  function endCameraFit() {
    if (cameraFitTimer) {
      window.clearTimeout(cameraFitTimer);
      cameraFitTimer = 0;
    }
    if (cameraFitUnbind) {
      try {
        cameraFitUnbind();
      } catch (e8) {
        /* ignore */
      }
      cameraFitUnbind = null;
    }
    if (!state.cameraFitting) return;
    state.cameraFitting = false;
    cameraAnimating = false;
    var wasHidden = cameraFitHidePins;
    cameraFitHidePins = false;
    replanPins();
    // 仅本段藏过钉：隐藏态下完成增量重钉，再淡入，避免停稳后连闪两下。
    if (pinRevealTimer) {
      window.clearTimeout(pinRevealTimer);
      pinRevealTimer = 0;
    }
    if (wasHidden) setCameraFitPinHidden(false);
  }

  function fitToPoints(points) {
    if (!points.length) return Promise.resolve();
    var duration = cameraAnimDuration();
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
        // 先飞镜头，动画期间藏钉；图片加载也不堵在这条链上。
        beginCameraFit(duration, { hidePins: true });
        state.map.fitBounds(bounds, { padding: fitPadding(), maxZoom: 12, duration: duration });
      });
    }
    var mapboxgl = window.mapboxgl;
    var mbBounds = new mapboxgl.LngLatBounds();
    points.forEach(function (point) {
      mbBounds.extend([point.lng, point.lat]);
    });
    return whenMapIdle().then(function () {
      if (!state.map || state.provider !== "mapbox") return;
      beginCameraFit(duration, { hidePins: true });
      state.map.fitBounds(mbBounds, {
        padding: fitPadding(),
        maxZoom: 12,
        duration: duration,
        essential: true,
      });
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
        var item = { src: p.asset, title: p.caption || placeName };
        if (p.video) item.video = p.video;
        return item;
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

  function clusterMemberCoords(members) {
    var coords = [];
    (members || []).forEach(function (m) {
      if (!m) return;
      var lng = m.lng;
      var lat = m.lat;
      if (!isFinite(lng) || !isFinite(lat)) {
        var loc = m.row && m.row.public_location;
        if (loc && isFinite(loc.lng) && isFinite(loc.lat)) {
          lng = Number(loc.lng);
          lat = Number(loc.lat);
        }
      }
      if (isFinite(lng) && isFinite(lat)) coords.push({ lng: Number(lng), lat: Number(lat) });
    });
    return coords;
  }

  /** 总览屏幕像素聚合可跨很大地理范围，裸 fitBounds 几乎不推进 → 体感「点了没反应」。 */
  function expandClusterView(members) {
    if (!state.map) return;
    var coords = clusterMemberCoords(members);
    if (!coords.length) return;
    var beforeZoom = 0;
    try {
      beforeZoom = state.map.getZoom ? state.map.getZoom() : 0;
    } catch (e0) {
      beforeZoom = 0;
    }
    var pad = fitPadding();
    var duration = cameraAnimDuration();
    // 至少再推进约两级，否则低缩放大簇 fitBounds 视野几乎不变。
    var minZoom = Math.min(12, beforeZoom + 2.25);
    beginCameraFit(duration, { hidePins: true });

    if (state.provider === "tencent") {
      var TMap = window.TMap;
      var bounds = new TMap.LatLngBounds();
      coords.forEach(function (c) {
        var local = gcj.fromPublicLocation({ lat: c.lat, lng: c.lng, crs: "WGS84" }) || c;
        bounds.extend(new TMap.LatLng(local.lat, local.lng));
      });
      try {
        state.map.fitBounds(bounds, { padding: pad, maxZoom: 12, duration: duration });
      } catch (e1) {
        /* ignore */
      }
      window.setTimeout(function () {
        if (!state.map || state.provider !== "tencent") return;
        var after = 0;
        try {
          after = state.map.getZoom ? state.map.getZoom() : 0;
        } catch (e2) {
          after = 0;
        }
        if (after >= minZoom - 0.05) return;
        var c0 = coords[0];
        var sumLat = 0;
        var sumLng = 0;
        coords.forEach(function (c) {
          sumLat += c.lat;
          sumLng += c.lng;
        });
        var lat = sumLat / coords.length;
        var lng = sumLng / coords.length;
        var local = gcj.fromPublicLocation({ lat: lat, lng: lng, crs: "WGS84" }) || { lat: lat, lng: lng };
        easeCameraTo(local.lat, local.lng, minZoom, 0, duration, 0);
      }, Math.max(duration, 50) + 40);
      return;
    }

    var mapboxgl = window.mapboxgl;
    var b = new mapboxgl.LngLatBounds();
    coords.forEach(function (c) {
      b.extend([c.lng, c.lat]);
    });
    try {
      state.map.fitBounds(b, {
        padding: pad,
        maxZoom: 12,
        duration: duration,
        essential: true,
      });
    } catch (e3) {
      /* ignore */
    }
    // 与腾讯相同：在首段忙锁超时前用 easeCameraTo 补缩放，走同一套 hidePins 承接，避免钉层一直透明。
    window.setTimeout(function () {
      if (!state.map || state.provider !== "mapbox") return;
      var after = 0;
      try {
        after = state.map.getZoom();
      } catch (e4) {
        after = 0;
      }
      if (after >= minZoom - 0.05) return;
      var center = b.getCenter();
      easeCameraTo(center.lat, center.lng, minZoom, 0, duration, 0);
    }, Math.max(duration, 50) + 40);
  }

  function handleClusterClick(plan) {
    // 产品：只摊开视野，不选中、不打开地点面板/灯箱。
    // 高缩放若仍聚合：继续尝试 fitBounds/抬 zoom 拆开；实在拆不开也不进地点。
    var members = plan.members || [];
    if (!members.length || !state.map) return;
    expandClusterView(members);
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

  function applyPinTipOffset(entry, linked) {
    // 照片选中抬升改由 CSS translateY+scale（hyoban）完成；钉中心始终对准地理坐标。
    // linked 参数保留给调用方，偏移不再随选中改写。
    void linked;
    var ox = (entry.plan && entry.plan.offsetX) || 0;
    var oy = (entry.plan && entry.plan.offsetY) || 0;
    if (entry.mb && typeof entry.mb.setOffset === "function") {
      try {
        entry.mb.setOffset([ox, oy]);
      } catch (e) {
        /* ignore */
      }
    }
    if (entry.overlay) {
      entry.overlay.offsetX = ox;
      entry.overlay.offsetY = oy;
      try {
        if (typeof entry.overlay.updateDOM === "function") entry.overlay.updateDOM();
      } catch (e2) {
        /* ignore */
      }
    }
  }

  function removeMapAnchorDotNow() {
    if (state._anchorLeaveTimer) {
      clearTimeout(state._anchorLeaveTimer);
      state._anchorLeaveTimer = 0;
    }
    if (state.anchorDotMb && typeof state.anchorDotMb.remove === "function") {
      try {
        state.anchorDotMb.remove();
      } catch (e) {
        /* ignore */
      }
    }
    state.anchorDotMb = null;
    releaseOverlaySizeObserver(state.anchorDotOverlay);
    if (state.anchorDotOverlay && typeof state.anchorDotOverlay.setMap === "function") {
      try {
        state.anchorDotOverlay.setMap(null);
      } catch (e2) {
        /* ignore */
      }
    }
    state.anchorDotOverlay = null;
    state.anchorDotEl = null;
  }

  function clearMapAnchorDot(opts) {
    var fade = !(opts && opts.fade === false);
    var el = state.anchorDotEl;
    if (!el) {
      removeMapAnchorDotNow();
      return;
    }
    if (!fade || reducedMotion()) {
      removeMapAnchorDotNow();
      return;
    }
    // 释放时 80ms 先消，对齐 hyoban pin-anchor。
    try {
      el.classList.add("is-leaving");
    } catch (eLeave) {
      /* ignore */
    }
    if (state._anchorLeaveTimer) clearTimeout(state._anchorLeaveTimer);
    state._anchorLeaveTimer = setTimeout(function () {
      state._anchorLeaveTimer = 0;
      removeMapAnchorDotNow();
    }, 80);
  }

  function syncMapAnchorDot() {
    if (!state.map || !state.selectedPointId) {
      clearMapAnchorDot({ fade: true });
      return;
    }
    // 换钉：旧锚点立刻清掉再挂新的，避免淡出叠在新点上。
    removeMapAnchorDotNow();
    var point = null;
    for (var i = 0; i < (state.points || []).length; i++) {
      if (state.points[i] && state.points[i].id === state.selectedPointId) {
        point = state.points[i];
        break;
      }
    }
    if (!point || !isFinite(point.lat) || !isFinite(point.lng)) return;
    var el = document.createElement("span");
    el.className = "fp-map-anchor-dot";
    el.setAttribute("aria-hidden", "true");
    if (point.yearColor) el.style.setProperty("--fp-year-color", point.yearColor);
    el.style.zIndex = "1080";
    state.anchorDotEl = el;

    if (state.provider === "mapbox") {
      var mapboxgl = window.mapboxgl;
      state.anchorDotMb = new mapboxgl.Marker({
        element: el,
        anchor: "center",
        offset: [0, 0],
      })
        .setLngLat([point.lng, point.lat])
        .addTo(state.map);
      // Mapbox 会按投影 y 重写 marker z-index；锚点必须压在照片钉之下。
      // 打开时写一次，moveend 节流回写；不要挂 render 每帧写。
      function pinAnchorZ() {
        try {
          var root = state.anchorDotMb && state.anchorDotMb.getElement
            ? state.anchorDotMb.getElement()
            : el;
          if (root) root.style.setProperty("z-index", "1080", "important");
        } catch (e3) {
          /* ignore */
        }
      }
      pinAnchorZ();
      if (!state._anchorZBound && state.map && state.map.on) {
        state._anchorZBound = true;
        var anchorZTimer = 0;
        state.map.on("moveend", function () {
          if (anchorZTimer) return;
          anchorZTimer = window.setTimeout(function () {
            anchorZTimer = 0;
            if (state.anchorDotMb) pinAnchorZ();
          }, 80);
        });
      }
      return;
    }

    if (state.provider === "tencent") {
      var Overlay = ensureTencentOverlayClass();
      if (!Overlay) return;
      var local = gcj.fromPublicLocation(point.row && point.row.public_location);
      if (!local) {
        local = gcj.fromPublicLocation({ lat: point.lat, lng: point.lng, crs: "WGS84" });
      }
      if (!local) return;
      var wrap = document.createElement("div");
      wrap.className = "fp-map-anchor-dot-wrap";
      wrap.style.zIndex = "1080";
      wrap.appendChild(el);
      state.anchorDotOverlay = new Overlay({
        map: state.map,
        position: new window.TMap.LatLng(local.lat, local.lng),
        el: wrap,
        anchorMode: "center",
        offsetX: 0,
        offsetY: 0,
      });
    }
  }

  function syncLinkedPins() {
    // 只放大被选中的那一颗钉（按 pointId）。按 placeId 会把同地散点全部放大。
    var pointId = state.selectedPointId || "";
    var linkedWrap = null;
    state.markers.forEach(function (entry) {
      var pin = pinButton(entry);
      if (!pin) return;
      var linked = !!pointId && markerMatchesPoint(entry, pointId);
      pin.classList.toggle("is-linked", linked);
      var wrap = entry.el;
      if (!wrap) return;
      wrap.classList.toggle("is-open", linked);
      var baseZ = 1100 + ((entry.plan && entry.plan.z) || 1);
      if (!wrap.dataset.fpBaseZ) wrap.dataset.fpBaseZ = String(baseZ);
      if (linked) {
        wrap.style.zIndex = "6000";
        linkedWrap = wrap;
      } else {
        wrap.style.zIndex = wrap.dataset.fpBaseZ || String(baseZ);
      }
      applyPinTipOffset(entry, linked);
    });
    // 选中钉置顶：提高 z-index 后还要把 DOM 挪到同层最后，避免后绘兄弟盖住。
    if (linkedWrap && linkedWrap.parentNode) {
      linkedWrap.parentNode.appendChild(linkedWrap);
    }
    syncMapAnchorDot();
    // 抬升已改走 CSS；仍轻量回写 offset，保证腾讯 overlay / Mapbox 中心锚点不被旧 lift 残留。
    if (state._tipOffsetTimer) clearTimeout(state._tipOffsetTimer);
    state._tipOffsetTimer = setTimeout(function () {
      state.markers.forEach(function (entry) {
        var pin = pinButton(entry);
        if (!pin) return;
        var linked = !!state.selectedPointId && markerMatchesPoint(entry, state.selectedPointId);
        applyPinTipOffset(entry, linked);
      });
    }, 240);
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


  /* --------------------------------------------------------- 市界迷雾 */

  function fogApi() {
    return window.FootprintsFog || null;
  }

  function fogInkRgb() {
    // 罩层跟底图深浅（isMapDark），不跟站点主题 CSS --fp-fog-ink。
    // 浅色底用深灰罩，深色底用浅灰罩，避免浅站配深色底时几乎看不见。
    return isMapDark() ? "232,234,237" : "32,33,36";
  }

  function visitInYear(visit, year) {
    if (!year) return true;
    if (!visit || !visit.when || !visit.when.start) return false;
    return String(visit.when.start).slice(0, 4) === String(year);
  }

  /** 有公开坐标的地点 → 迷雾权重（按到访次数；筛年时只计该年）。 */
  function collectFogPlaces(data) {
    var year = state.filterYear || 0;
    var out = [];
    ((data && data.places) || []).forEach(function (row) {
      if (!row) return;
      var loc = row.public_location;
      if (!loc || loc.crs !== "WGS84") return;
      if (!isFinite(Number(loc.lng)) || !isFinite(Number(loc.lat))) return;
      var visits = row.visits || [];
      var weight = 0;
      if (!visits.length) {
        if (year && !placeCoversYear(row, year)) return;
        weight = 1;
      } else {
        for (var i = 0; i < visits.length; i++) {
          if (visitInYear(visits[i], year)) weight += 1;
        }
        if (!weight) return;
      }
      out.push({ lng: Number(loc.lng), lat: Number(loc.lat), weight: weight });
    });
    return out;
  }

  function whenIdle(fn, timeout) {
    if (typeof window.requestIdleCallback === "function") {
      return window.requestIdleCallback(function () {
        fn();
      }, { timeout: timeout || 2000 });
    }
    return window.setTimeout(fn, 0);
  }

  function fetchFogCities(priority) {
    var opts = {};
    if (priority === "low") {
      try {
        opts.priority = "low";
      } catch (e) {
        /* 旧浏览器无 fetch priority */
      }
    }
    return fetch(FOG_CITIES_URL, opts).then(function (res) {
      if (!res.ok) throw new Error("fog cities " + res.status);
      return res.text();
    });
  }

  function parseFogRegionsText(text) {
    return new Promise(function (resolve, reject) {
      whenIdle(function () {
        try {
          var api = fogApi();
          var geojson = JSON.parse(text);
          // 拆掉「世界外环 + 中国洞」的跨太平洋 Steiner bridge（腾讯上呈斜黑带）
          if (api && api.normalizeFogRegions) {
            geojson = api.normalizeFogRegions(geojson);
          }
          state.fogRegions = geojson;
          state.fogRegionsText = JSON.stringify(geojson);
          resolve(geojson);
        } catch (err) {
          reject(err);
        }
      }, 1500);
    });
  }

  function loadFogRegions(opts) {
    opts = opts || {};
    if (state.fogRegions) return Promise.resolve(state.fogRegions);
    if (state.fogLoadPromise) return state.fogLoadPromise;
    if (!FOG_CITIES_URL) return Promise.reject(new Error("no fog cities url"));
    var priority = opts.priority || "auto";
    state.fogLoadPromise = fetchFogCities(priority)
      .then(function (text) {
        return parseFogRegionsText(text);
      })
      .catch(function (err) {
        state.fogLoadPromise = null;
        throw err;
      });
    return state.fogLoadPromise;
  }

  /** 首屏地图可互动后预取；失败静默，打开开关时再试。 */
  function scheduleFogPrefetch() {
    if (state.fogPrefetchScheduled || state.fogRegions || !FOG_CITIES_URL) return;
    state.fogPrefetchScheduled = true;
    whenIdle(function () {
      loadFogRegions({ priority: "low" }).catch(function () {
        /* 预取失败不打扰；开迷雾时再拉 */
        state.fogPrefetchScheduled = false;
      });
    }, 4000);
  }

  function ensureFogWorker() {
    if (!FOG_WORKER_URL || !FOG_SCRIPT_FOG || !FOG_SCRIPT_GCJ) return null;
    if (state.fogWorker) return state.fogWorkerReady;
    try {
      state.fogWorker = new Worker(FOG_WORKER_URL);
    } catch (e) {
      return null;
    }
    state.fogWorkerReady = new Promise(function (resolve) {
      var settled = false;
      var timer = window.setTimeout(function () {
        if (settled) return;
        settled = true;
        resolve(false);
      }, 8000);
      state.fogWorker.onmessage = function (ev) {
        var msg = (ev && ev.data) || {};
        if (msg.type === "ready" && !settled) {
          settled = true;
          window.clearTimeout(timer);
          resolve(!!msg.ok);
        }
        if (state._fogWorkerWaiters && msg.id != null && state._fogWorkerWaiters[msg.id]) {
          var w = state._fogWorkerWaiters[msg.id];
          delete state._fogWorkerWaiters[msg.id];
          if (msg.type === "error") w.reject(new Error(msg.error || "fog worker error"));
          else w.resolve(msg);
        }
      };
      state.fogWorker.onerror = function () {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        resolve(false);
      };
      state._fogWorkerWaiters = Object.create(null);
      state.fogWorker.postMessage({
        type: "init",
        id: "init",
        gcjUrl: FOG_SCRIPT_GCJ,
        fogUrl: FOG_SCRIPT_FOG,
      });
    });
    return state.fogWorkerReady;
  }

  function workerPrepareFog(provider, places) {
    return ensureFogWorker().then(function (ok) {
      if (!ok || !state.fogWorker) return null;
      var id = "p" + String(++state.fogWorkerSeq);
      return new Promise(function (resolve, reject) {
        state._fogWorkerWaiters[id] = { resolve: resolve, reject: reject };
        state.fogWorker.postMessage({
          type: "prepare",
          id: id,
          regionsText: state.fogRegionsText || JSON.stringify(state.fogRegions),
          places: places,
          provider: provider,
          gcjUrl: FOG_SCRIPT_GCJ,
          fogUrl: FOG_SCRIPT_FOG,
        });
      }).then(function (msg) {
        if (!msg || msg.type !== "prepared") return null;
        return { fog: msg.fog, features: msg.features };
      });
    });
  }

  function mainThreadPrepareFog(provider, places) {
    return new Promise(function (resolve, reject) {
      whenIdle(function () {
        try {
          var api = fogApi();
          if (!api || !state.fogRegions) {
            resolve(null);
            return;
          }
          var fog = api.buildFogOfWar(state.fogRegions, places);
          var features = api.featuresWithOpacity(state.fogRegions, fog);
          if (provider === "tencent") {
            var local = gcj.convertGeoJson({ type: "FeatureCollection", features: features });
            resolve({ fog: fog, features: local.features });
          } else {
            resolve({ fog: fog, features: features });
          }
        } catch (err) {
          reject(err);
        }
      }, 800);
    });
  }

  function prepareFogPayload(provider) {
    var places = collectFogPlaces(state.data);
    return workerPrepareFog(provider, places).then(function (fromWorker) {
      if (fromWorker) return fromWorker;
      return mainThreadPrepareFog(provider, places);
    });
  }

  function clearFog() {
    state.fogPaintToken += 1;
    if (!state.map) {
      if (fogLegend && !mapSettings.showFog) fogLegend.hidden = true;
      return;
    }
    if (state.provider === "tencent") {
      if (state.fogLayer) {
        try {
          state.fogLayer.setMap(null);
        } catch (e) {
          /* ignore */
        }
        state.fogLayer = null;
      }
    } else if (state.provider === "mapbox") {
      ["fp-fog-fill"].forEach(function (id) {
        try {
          if (state.map.getLayer(id)) state.map.removeLayer(id);
        } catch (e) {
          /* ignore */
        }
      });
      try {
        if (state.map.getSource("fp-fog")) state.map.removeSource("fp-fog");
      } catch (e) {
        /* ignore */
      }
    }
    if (fogLegend && !mapSettings.showFog) {
      fogLegend.hidden = true;
    }
  }

  function updateFogLegend(fog, loading) {
    if (!fogLegend) return;
    if (!mapSettings.showFog) {
      fogLegend.hidden = true;
      fogLegend.textContent = "";
      return;
    }
    fogLegend.hidden = false;
    if (loading) {
      fogLegend.textContent = FOG_LOADING_TEXT;
      return;
    }
    if (!fog) {
      fogLegend.textContent = FOG_LOADING_TEXT;
      return;
    }
    fogLegend.textContent = FOG_LIT_TEXT.replace("{cities}", String(fog.cities)).replace(
      "{provinces}",
      String(fog.provinces)
    );
  }

  function buildTencentFogGeometries(features, rgb, token) {
    return new Promise(function (resolve) {
      var TMap = window.TMap;
      var styles = {};
      var geometries = [];
      var index = 0;
      var BATCH = 28;

      function step() {
        if (token !== state.fogPaintToken || !state.map || state.provider !== "tencent") {
          resolve(null);
          return;
        }
        var end = Math.min(index + BATCH, features.length);
        for (; index < end; index++) {
          var feature = features[index];
          var geometry = feature && feature.geometry;
          if (!geometry) continue;
          var opacity = Number(feature.properties && feature.properties.fogOpacity);
          if (!isFinite(opacity) || opacity <= 0.001) continue;
          var bucket = Math.round(opacity * 100) / 100;
          var styleId = "fp-fog-" + String(bucket).replace(".", "_");
          if (!styles[styleId]) {
            styles[styleId] = new TMap.PolygonStyle({
              color: "rgba(" + rgb + "," + bucket + ")",
              showBorder: false,
              borderWidth: 0,
            });
          }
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
              id: "fp-fog-" + index + "-" + geometries.length,
              styleId: styleId,
              paths: paths,
            });
          });
        }
        if (index < features.length) {
          window.requestAnimationFrame(step);
        } else {
          resolve({ styles: styles, geometries: geometries });
        }
      }
      window.requestAnimationFrame(step);
    });
  }

  function drawTencentFog(features, token) {
    var rgb = fogInkRgb();
    return buildTencentFogGeometries(features, rgb, token).then(function (built) {
      if (!built || token !== state.fogPaintToken || !state.map || state.provider !== "tencent") {
        return;
      }
      if (state.fogLayer) {
        try {
          state.fogLayer.setMap(null);
        } catch (e) {
          /* ignore */
        }
        state.fogLayer = null;
      }
      if (!built.geometries.length) return;
      state.fogLayer = new window.TMap.MultiPolygon({
        id: "fp-fog",
        map: state.map,
        zIndex: 10,
        styles: built.styles,
        geometries: built.geometries,
      });
    });
  }

  function drawMapboxFog(features, token) {
    if (token !== state.fogPaintToken || !state.map || state.provider !== "mapbox") return;
    if (state.map.getSource("fp-fog")) {
      try {
        if (state.map.getLayer("fp-fog-fill")) state.map.removeLayer("fp-fog-fill");
        state.map.removeSource("fp-fog");
      } catch (e) {
        /* ignore */
      }
    }
    var rgb = fogInkRgb();
    state.map.addSource("fp-fog", {
      type: "geojson",
      data: { type: "FeatureCollection", features: features },
    });
    var beforeId;
    try {
      var layers = (state.map.getStyle() && state.map.getStyle().layers) || [];
      for (var i = 0; i < layers.length; i++) {
        var id = layers[i].id || "";
        if (/label|place-|settlement|poi|transit/.test(id)) {
          beforeId = id;
          break;
        }
      }
    } catch (e) {
      beforeId = undefined;
    }
    var layer = {
      id: "fp-fog-fill",
      type: "fill",
      source: "fp-fog",
      paint: {
        "fill-color": "rgba(" + rgb + ",1)",
        "fill-opacity": ["coalesce", ["get", "fogOpacity"], 0.22],
        "fill-opacity-transition": { duration: reducedMotion() ? 0 : 280 },
      },
    };
    if (beforeId) state.map.addLayer(layer, beforeId);
    else state.map.addLayer(layer);
  }

  function paintFog() {
    if (!state.fogRegions || !state.map || !mapSettings.showFog) return Promise.resolve();
    var provider = state.provider;
    var token = ++state.fogPaintToken;
    updateFogLegend(state.fogOfWar, true);
    return prepareFogPayload(provider)
      .then(function (payload) {
        if (!payload || token !== state.fogPaintToken) return;
        if (!state.map || state.provider !== provider || !mapSettings.showFog) return;
        state.fogOfWar = payload.fog;
        if (provider === "tencent") return drawTencentFog(payload.features, token);
        drawMapboxFog(payload.features, token);
      })
      .then(function () {
        if (token !== state.fogPaintToken) return;
        updateFogLegend(state.fogOfWar, false);
      })
      .catch(function () {
        if (token === state.fogPaintToken) updateFogLegend(null, true);
      });
  }

  function syncFog() {
    if (!mapSettings.showFog) {
      clearFog();
      state.fogOfWar = null;
      updateFogLegend(null, false);
      return Promise.resolve();
    }
    if (!state.map || !FOG_CITIES_URL || !fogApi()) return Promise.resolve();
    updateFogLegend(state.fogOfWar, !state.fogRegions);
    var provider = state.provider;
    // 开迷雾时用自动优先拉取（预取可能仍在飞）；地图拖拽与设置不因此阻塞。
    return loadFogRegions({ priority: "auto" })
      .then(function () {
        if (!state.map || state.provider !== provider || !mapSettings.showFog) return;
        return paintFog();
      })
      .catch(function () {
        updateFogLegend(null, true);
      });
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
    // 不整批清钉：交给 drawPoints → replanPins → paintMarkers 按 key 增量复用，
    // 避免切年/归位时「先全清再整批新建」闪一下。
    closeInfo();
    indexData(data);
    var points = collectPoints(data);
    var painted = drawPoints(points, { fit: opts.fit !== false });
    drawBoundary(data);
    syncFog();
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

  /** 当前缩放是否已到「地点级」舒适近景（约 ≥ placeZoom=12）。 */
  function zoomIsComfortable(zoom) {
    var placeZoom = 12;
    var z = Number(zoom);
    // 略宽于 placeZoom，避免边界抖。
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
  function tencentCenterWithBias(target, leftBias, upBias, atZoom) {
    if ((!leftBias && !upBias) || !target || !window.TMap) return target;
    try {
      var lat = typeof target.getLat === "function" ? target.getLat() : target.lat;
      var lng = typeof target.getLng === "function" ? target.getLng() : target.lng;
      if (!isFinite(lat) || !isFinite(lng)) return target;
      var dLng =
        leftBias && planApi && planApi.lngDeltaForLeftBiasPx
          ? planApi.lngDeltaForLeftBiasPx(lat, leftBias, atZoom)
          : 0;
      var dLat =
        upBias && planApi && planApi.latDeltaForUpBiasPx
          ? planApi.latDeltaForUpBiasPx(lat, upBias, atZoom)
          : 0;
      if (!dLng && !dLat) return target;
      return new window.TMap.LatLng(lat + (dLat || 0), lng + (dLng || 0));
    } catch (e) {
      return target;
    }
  }

  var cameraAnimating = false;
  var cameraDirtyBound = false;

  function markCameraDirty() {
    if (cameraAnimating || !state.savedCamera) return;
    state.cameraDirty = true;
  }

  function bindCameraDirtyTracking() {
    if (!state.map || cameraDirtyBound) return;
    cameraDirtyBound = true;
    if (state.provider === "mapbox") {
      state.map.on("movestart", function (ev) {
        if (ev && ev.originalEvent) markCameraDirty();
      });
      state.map.on("wheel", function () {
        markCameraDirty();
      });
      return;
    }
    try {
      state.map.on("dragstart", function () {
        markCameraDirty();
      });
    } catch (e) {
      /* ignore */
    }
  }

  function readCamera() {
    if (!state.map) return null;
    try {
      if (state.provider === "tencent") {
        var c = state.map.getCenter();
        if (!c) return null;
        return {
          provider: "tencent",
          lat: typeof c.getLat === "function" ? c.getLat() : c.lat,
          lng: typeof c.getLng === "function" ? c.getLng() : c.lng,
          zoom: state.map.getZoom ? state.map.getZoom() : 0,
        };
      }
      var mb = state.map.getCenter();
      if (!mb) return null;
      return {
        provider: "mapbox",
        lat: mb.lat,
        lng: mb.lng,
        zoom: state.map.getZoom ? state.map.getZoom() : 0,
      };
    } catch (e) {
      return null;
    }
  }

  function saveCameraIfNeeded() {
    // 连点第二个钉：保留进入地点前的那份缩小视野，不覆盖。
    if (state.savedCamera) return;
    var cam = readCamera();
    if (!cam) return;
    state.savedCamera = cam;
    state.cameraDirty = false;
  }

  function clearSavedCamera() {
    state.savedCamera = null;
    state.cameraDirty = false;
  }

  function cameraAnimDuration() {
    return planApi && planApi.locateAnimDuration
      ? planApi.locateAnimDuration(reducedMotion())
      : reducedMotion()
        ? 0
        : 600;
  }

  function easeCameraTo(lat, lng, zoom, leftBias, duration, upBias) {
    if (!state.map) return;
    beginCameraFit(duration || 0);
    leftBias = leftBias || 0;
    upBias = upBias || 0;
    try {
      if (state.provider === "tencent") {
        var target = new window.TMap.LatLng(lat, lng);
        var center = tencentCenterWithBias(target, leftBias, upBias, zoom);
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
      // Mapbox：负 offsetY 把目标点画在容器中心上方 → 落在 sheet 之上的可视区。
      state.map.easeTo({
        center: [lng, lat],
        zoom: zoom,
        offset: [-leftBias, -upBias],
        duration: duration,
        essential: true,
      });
    } catch (e) {
      /* 定位失败不打断页面 */
    }
  }

  function restoreSavedCamera() {
    // 已 restore 过（或从未保存）则直接返回，避免 closePanel 与 state-change 双触发时误 fitAll。
    if (!state.savedCamera) return;
    var cam = state.savedCamera;
    var dirty = !!state.cameraDirty;
    clearSavedCamera();
    if (restoreCameraTimer) {
      window.clearTimeout(restoreCameraTimer);
      restoreCameraTimer = 0;
    }
    // 窄屏关地点时 sheet 还在 translate 缩回：立刻 easeCamera 会和 CSS 动画抢绘，体感卡。
    // 等 sheet 落稳再归位；reduced-motion 或非窄屏仍立即执行。
    var delay = !reducedMotion() && isNarrow() ? SHEET_CLOSE_MS : 0;
    function runRestore() {
      restoreCameraTimer = 0;
      if (!state.map) return;
      var duration = cameraAnimDuration();
      // hyoban：手势翻过图则 fit 当前点集；否则精确 restore 点开前视野。
      if (dirty || cam.provider !== state.provider) {
        if (state.points && state.points.length) fitToPoints(state.points);
        return;
      }
      easeCameraTo(cam.lat, cam.lng, cam.zoom, 0, duration);
    }
    if (delay <= 0) {
      runRestore();
      return;
    }
    restoreCameraTimer = window.setTimeout(runRestore, delay);
  }

  function locatePlace(placeId) {
    if (!placeId || !state.map) return;
    cancelPendingUserLocate();
    bindCameraDirtyTracking();
    var matches = [];
    for (var i = 0; i < state.points.length; i++) {
      var candidate = state.points[i];
      if (memberMatchesPlace(candidate, placeId)) matches.push(candidate);
    }
    if (!matches.length) return; // 无公开坐标：不移动、不报错
    // 优先飞向当前选中的照片钉；否则首个点。
    var point = matches[0];
    if (state.selectedPointId) {
      for (var k = 0; k < matches.length; k++) {
        if (matches[k].id === state.selectedPointId) {
          point = matches[k];
          break;
        }
      }
    }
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
    saveCameraIfNeeded();
    syncLinkedPins();

    function runLocate() {
      if (!state.map || !point) return;
      var pad = fitPadding();
      // 水平：宽屏给右侧列表留白；垂直：窄屏 sheet 挡底，把点抬到 (bottom-top)/2 的可视中心。
      var leftBias = Math.max(0, Math.round(((pad.right || 0) - (pad.left || 0)) / 2));
      // 垂直：把点抬到 sheet 上方可视区。腾讯原先 verticalSpan+40 过猛（点贴顶），
      // 与 Mapbox 同用 *0.72，选中点约在可视区居中偏下。
      var verticalSpan = Math.max(0, ((pad.bottom || 0) - (pad.top || 0)) / 2);
      var upBias = Math.max(0, Math.round(verticalSpan * 0.72));
      var currentZoom = state.map.getZoom ? state.map.getZoom() : 12;
      var zoom =
        planApi && planApi.locateTargetZoom
          ? planApi.locateTargetZoom(currentZoom, { placeZoom: 12, maxZoom: 14 })
          : currentZoom < 12
            ? 12
            : Math.min(currentZoom, 14);
      var duration = cameraAnimDuration();
      if (state.provider === "tencent") {
        var local = gcj.fromPublicLocation(point.row.public_location);
        if (!local) return;
        easeCameraTo(local.lat, local.lng, zoom, leftBias, duration, upBias);
        return;
      }
      easeCameraTo(point.lat, point.lng, zoom, leftBias, duration, upBias);
    }

    function scheduleLocate() {
      // 窄屏等 sheet 落稳再量 padding 并 easeTo，避免过渡中途量高导致留白不准、与 CSS 抢绘。
      whenSheetSettled().then(function () {
        window.requestAnimationFrame(function () {
          runLocate();
        });
      });
    }
    scheduleLocate();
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

  var mapStatusEl = host.querySelector("[data-fp-map-status]");
  var mapStatusTimer = 0;
  function hideMapStatus() {
    if (mapStatusTimer) {
      window.clearTimeout(mapStatusTimer);
      mapStatusTimer = 0;
    }
    if (!mapStatusEl) return;
    mapStatusEl.textContent = "";
    mapStatusEl.setAttribute("hidden", "");
  }
  function flashMapStatus(msg, hold) {
    var el = mapStatusEl;
    if (!el || !msg) return;
    if (mapStatusTimer) {
      window.clearTimeout(mapStatusTimer);
      mapStatusTimer = 0;
    }
    el.textContent = msg;
    el.removeAttribute("hidden");
    if (hold) return;
    mapStatusTimer = window.setTimeout(function () {
      mapStatusTimer = 0;
      el.textContent = "";
      el.setAttribute("hidden", "");
    }, 2400);
  }

  function isMapDark() {
    var basemap = mapSettings.basemap || "auto";
    if (basemap === "satellite") return false;
    var lighting = mapSettings.lighting || "auto";
    if (lighting === "light") return false;
    if (lighting === "dark") return true;
    return isDark();
  }

  function resolveMapboxStyle() {
    var basemap = mapSettings.basemap || "auto";
    if (basemap === "satellite") return MAPBOX_SAT_STYLE;
    if (isMapDark()) return MAPBOX_DARK_CLASSIC;
    // 默认浅色与腾讯淡雅对齐，走更淡的 light-v11。
    return MAPBOX_SOFT_STYLE;
  }

  function resolveTencentStyleId() {
    if (isMapDark()) {
      // 默认深色：绑定的深色自定义槽，否则内置 DARK。
      return TENCENT_STYLE_DARK_CUSTOM || TENCENT_STYLE_DARK;
    }
    // 默认浅色：淡雅（内置 LIGHT，不占自定义槽）。
    return TENCENT_STYLE_SOFT;
  }

  function isMapboxStandardStyle(url) {
    return !!(url && String(url).indexOf("mapbox://styles/mapbox/standard") === 0);
  }

  function applyMapboxStandardConfig() {
    if (!state.map || state.provider !== "mapbox") return;
    if (typeof state.map.setConfigProperty !== "function") return;
    if (!isMapboxStandardStyle(resolveMapboxStyle())) return;
    var dark = isMapDark();
    var showLabels = mapSettings.showLabels === true;
    var showPois = mapSettings.showPois !== false;
    try {
      // 若仍使用 Standard URL：日/夜 lightPreset；不做 3D/地标产品化。
      state.map.setConfigProperty("basemap", "lightPreset", dark ? "night" : "day");
      state.map.setConfigProperty("basemap", "theme", "default");
      state.map.setConfigProperty("basemap", "show3dObjects", false);
      state.map.setConfigProperty("basemap", "showPointOfInterestLabels", showPois);
      state.map.setConfigProperty("basemap", "showRoadLabels", showLabels);
      state.map.setConfigProperty("basemap", "showTransitLabels", false);
      state.map.setConfigProperty("basemap", "showPedestrianRoads", false);
    } catch (e) {
      /* 旧 GL / 非 Standard 会抛 */
    }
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
    var showLabels = mapSettings.showLabels === true;
    var showPois = mapSettings.showPois !== false;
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
          // 先换样式再设 features：setMapStyleId 会冲掉 basemap features，
          // 「兴趣点」对应官方 vector features 的 point（POI 文字）。
          if (typeof state.map.setMapStyleId === "function") {
            state.map.setMapStyleId(resolveTencentStyleId());
          }
          if (typeof state.map.setBaseMap === "function") {
            var feats = ["base", "building"];
            if (mapSettings.showLabels === true) feats.push("label");
            if (mapSettings.showPois !== false) feats.push("point");
            try {
              state.map.setBaseMap({ type: "vector", features: feats });
            } catch (eFeat) {
              state.map.setBaseMap({ type: "vector" });
            }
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
      // lighting/底图深浅变化时罩层颜色跟着 isMapDark()，这里补一次重绘。
      syncFog();
      return;
    }
    if (state.provider === "mapbox") {
      var next = resolveMapboxStyle();
      try {
        state.map.setStyle(next);
        state.map.once("style.load", function () {
          applyMapboxStandardConfig();
          applyMapboxLabelPois();
          if (state.data) drawBoundary(state.data);
          syncFog();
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
    setRadioValue(settingBasemap, mapSettings.basemap || "auto");
    setRadioValue(settingLighting, mapSettings.lighting || "auto");
    if (settingLabels) settingLabels.checked = mapSettings.showLabels === true;
    if (settingPois) settingPois.checked = mapSettings.showPois !== false;
    if (settingFog) settingFog.checked = mapSettings.showFog === true;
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
    var basemap = normalizeBasemap(next.basemap, mapSettings.basemap || "auto");
    var lighting = normalizeLighting(next.lighting, mapSettings.lighting || "auto");
    mapSettings = {
      rev: SETTINGS_REV,
      showPhotoPins: next.showPhotoPins !== false,
      mapDrag: next.mapDrag !== false,
      basemap: basemap,
      lighting: lighting,
      showLabels: next.showLabels === true,
      showPois: next.showPois !== false,
      showFog: next.showFog === true,
    };
    writeSettings(mapSettings);
    syncSettingsForm();
    applyDragFromSettings();
    if (opts.basemap !== false) applyBasemapFromSettings();
    if (opts.fog !== false) syncFog();
    if (opts.repaint !== false) {
      state.lastPlanSig = "";
      replanPins();
    }
  }

  /**
   * 归位点下去后，reset-view 会把年份/地点清回总览。
   * 年份变了 → state-change 切年分支自己 fit；
   * 地点清掉且存过点开前视野 → state-change 走 restoreSavedCamera。
   * 这两种情况归位按钮不再额外 refitCurrent。
   */
  function resetViewWillRefit() {
    var pageEl = document.querySelector(".fp-page");
    var pageYear = pageEl ? parseInt(pageEl.getAttribute("data-fp-year") || "0", 10) || 0 : 0;
    var pagePlace = pageEl ? pageEl.getAttribute("data-fp-place") || "" : "";
    if ((state.filterYear || 0) !== 0 || pageYear !== 0) return true;
    var hadPlace = !!(state.selectedPlaceId || pagePlace);
    return hadPlace && !!state.savedCamera;
  }

  if (resetBtn) {
    resetBtn.addEventListener("click", function () {
      // 作废进行中的定位，避免迟到的 finishOk 再飞走。
      cancelPendingUserLocate();
      resetCameraFitLock();
      var viewWillChange = resetViewWillRefit();
      document.dispatchEvent(new CustomEvent("footprints:reset-view"));
      state.selectedPointId = "";
      state.selectedPlaceId = "";
      state.selectedVisitId = "";
      syncLinkedPins();
      // 年份/地点变了：state-change 会自己 fit（切年）或 restoreSavedCamera（清地点），
      // 这里不再补一次，避免连飞两次、与 restore 抢镜头。
      // 只有年份和地点都没变（已在总览但被定位/手势挪走）才补一次归位。
      if (viewWillChange) return;
      window.setTimeout(function () {
        refitCurrent();
      }, 40);
    });
  }

  function removeUserLocationDot() {
    if (state.userDotMb && typeof state.userDotMb.remove === "function") {
      try {
        state.userDotMb.remove();
      } catch (e) {
        /* ignore */
      }
    }
    state.userDotMb = null;
    releaseOverlaySizeObserver(state.userDotOverlay);
    if (state.userDotOverlay && typeof state.userDotOverlay.setMap === "function") {
      try {
        state.userDotOverlay.setMap(null);
      } catch (e2) {
        /* ignore */
      }
    }
    state.userDotOverlay = null;
    state.userDotEl = null;
  }

  /** 在定位点留下「我的位置」圆点。传入 WGS84；腾讯底图转 GCJ-02 再钉。 */
  function showUserLocation(lat, lng) {
    if (!state.map || !isFinite(lat) || !isFinite(lng)) return;
    state.userLocation = { lat: lat, lng: lng };
    removeUserLocationDot();
    var el = document.createElement("div");
    el.className = "fp-map-user-dot";
    el.setAttribute("role", "img");
    el.setAttribute("aria-label", TEXT.myLocation || "我的位置");
    state.userDotEl = el;

    if (state.provider === "mapbox") {
      var mapboxgl = window.mapboxgl;
      state.userDotMb = new mapboxgl.Marker({
        element: el,
        anchor: "center",
      })
        .setLngLat([lng, lat])
        .addTo(state.map);
      return;
    }

    if (state.provider === "tencent") {
      var Overlay = ensureTencentOverlayClass();
      if (!Overlay) return;
      var local = gcj.fromPublicLocation({ lat: lat, lng: lng, crs: "WGS84" });
      if (!local) return;
      var wrap = document.createElement("div");
      wrap.className = "fp-map-user-dot-wrap";
      wrap.appendChild(el);
      state.userDotOverlay = new Overlay({
        map: state.map,
        position: new window.TMap.LatLng(local.lat, local.lng),
        el: wrap,
        anchorMode: "center",
        offsetX: 0,
        offsetY: 0,
      });
    }
  }

  function locateUserPadding() {
    var pad = typeof fitPadding === "function" ? fitPadding() : {};
    var leftBias = Math.max(0, Math.round(((pad.right || 0) - (pad.left || 0)) / 2));
    var verticalSpan = Math.max(0, ((pad.bottom || 0) - (pad.top || 0)) / 2);
    return {
      leftBias: leftBias,
      upBias: Math.max(0, Math.round(verticalSpan * 0.72)),
    };
  }

  function flyToUserLocation(lat, lng) {
    if (!state.map) return;
    var local = { lat: lat, lng: lng };
    if (state.provider === "tencent") {
      local =
        gcj.fromPublicLocation({ lat: lat, lng: lng, crs: "WGS84" }) || local;
    }
    var currentZoom = state.map.getZoom ? state.map.getZoom() : 12;
    var zoom = Math.max(currentZoom || 12, 12);
    var pad = locateUserPadding();
    showUserLocation(lat, lng);
    easeCameraTo(local.lat, local.lng, zoom, pad.leftBias, cameraAnimDuration(), pad.upBias);
  }

  /** 作废未完成的「定位我的位置」：迟到的成功/失败回调都不再改相机或弹提示。 */
  function cancelPendingUserLocate() {
    if (userLocateGate) userLocateGate.cancel();
    if (locateBtn) locateBtn.disabled = false;
    hideMapStatus();
  }

  function requestUserLocation() {
    if (!state.map || !navigator.geolocation) {
      flashMapStatus(TEXT.locateDenied);
      return;
    }
    var token = userLocateGate.begin();
    if (locateBtn) locateBtn.disabled = true;
    flashMapStatus(TEXT.locating, true);

    function finishOk(pos) {
      if (!userLocateGate.isCurrent(token)) return;
      if (locateBtn) locateBtn.disabled = false;
      hideMapStatus();
      try {
        flyToUserLocation(pos.coords.latitude, pos.coords.longitude);
      } catch (e) {
        if (!userLocateGate.isCurrent(token)) return;
        flashMapStatus(TEXT.locateDenied);
      }
    }
    function finishErr() {
      if (!userLocateGate.isCurrent(token)) return;
      if (locateBtn) locateBtn.disabled = false;
      flashMapStatus(TEXT.locateDenied);
    }

    // 与参考站一致走精确定位（GPS）。权限框还开着时不要设 timeout：
    // 短超时失败后，浏览器有时会把站点记成「不允许」，之后再点就没反应。
    var opts = { enableHighAccuracy: true, maximumAge: 60000 };
    function run(queryState) {
      if (!userLocateGate.isCurrent(token)) return;
      var reqOpts = { enableHighAccuracy: opts.enableHighAccuracy, maximumAge: opts.maximumAge };
      if (queryState === "granted") reqOpts.timeout = 15000;
      else if (queryState !== "prompt") reqOpts.timeout = 15000;
      navigator.geolocation.getCurrentPosition(finishOk, finishErr, reqOpts);
    }
    if (navigator.permissions && typeof navigator.permissions.query === "function") {
      try {
        var pending = navigator.permissions.query({ name: "geolocation" });
        if (pending && typeof pending.then === "function") {
          pending.then(function (status) {
            if (!userLocateGate.isCurrent(token)) return;
            if (status && status.state === "denied") {
              finishErr();
              return;
            }
            run(status && status.state);
          }).catch(function () {
            if (!userLocateGate.isCurrent(token)) return;
            run("");
          });
          return;
        }
      } catch (e) {
        /* 部分浏览器不支持 geolocation 权限查询 */
      }
    }
    run("");
  }

  if (locateBtn) {
    locateBtn.addEventListener("click", requestUserLocation);
  }

  // 触摸点击后按钮会保持 :hover / 焦点，看起来一直按着。松手后移走焦点。
  var mapTools = host.querySelector("[data-fp-map-tools]");
  if (mapTools) {
    mapTools.addEventListener("pointerup", function (ev) {
      if (ev.pointerType === "mouse") return;
      var btn = ev.target && ev.target.closest ? ev.target.closest("[data-fp-map-reset], [data-fp-map-locate], [data-fp-map-settings]") : null;
      if (btn && typeof btn.blur === "function") btn.blur();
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
      basemap: radioValue(settingBasemap, mapSettings.basemap),
      lighting: radioValue(settingLighting, mapSettings.lighting),
      showLabels: settingLabels ? !!settingLabels.checked : mapSettings.showLabels,
      showPois: settingPois ? !!settingPois.checked : mapSettings.showPois,
      showFog: settingFog ? !!settingFog.checked : mapSettings.showFog,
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
  if (settingLighting) {
    settingLighting.addEventListener("change", function () {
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
  if (settingFog) {
    settingFog.addEventListener("change", function () {
      applySettings(settingsFromForm(), { repaint: false, basemap: false });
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
    var prevPlace = state.selectedPlaceId || "";
    var nextPlace = detail.placeId || "";
    state.filterYear = nextYear || 0;
    if (detail.placeId) state.selectedPlaceId = detail.placeId;
    else if (!detail.visitId) state.selectedPlaceId = "";
    // 关地点 sheet：place 清空但 visit 可能仍保留选中钉；仍应恢复缩小视野。
    else if (!nextPlace && prevPlace) state.selectedPlaceId = "";
    if (detail.pointId) state.selectedPointId = detail.pointId;
    else if (!detail.placeId && !detail.visitId) state.selectedPointId = "";
    else if (detail.placeId && !detail.pointId && !detail.locate) {
      state.selectedPointId = "";
    }
    if (!state.data) return;
    if (yearChanged) {
      clearSavedCamera();
      cancelPendingUserLocate();
      resetCameraFitLock();
      enqueue(function () {
        // 切年串行：先重画点（不 fit），等 sheet 落稳再 fitBounds，避免与打开动画叠绘。
        return applyData({ fit: false }).then(function () {
          if (!state.map) return;
          return whenSheetSettled().then(function () {
            if (!state.map || !state.points.length) return;
            return fitToPoints(state.points);
          });
        });
      });
      return;
    }
    if (detail.locate && nextPlace) {
      locatePlace(nextPlace);
      return;
    }
    if (prevPlace && !nextPlace && !detail.locate) {
      restoreSavedCamera();
      syncLinkedPins();
      return;
    }
    syncLinkedPins();
  });

  document.addEventListener("footprints:restore-camera", function () {
    restoreSavedCamera();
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
