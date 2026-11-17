/**
 * 足迹地图适配层：腾讯位置服务 JavaScript API GL 为主，Mapbox GL JS 备用。
 *
 * 边界：
 *   - 清单里的坐标一律 WGS84。腾讯底图是 GCJ-02，所以**只在腾讯路径**里用
 *     assets/js/gcj02.js 转一次（点位与边界都是）；Mapbox 路径直接用 WGS84，不转。
 *   - 同一视图不混用两套坐标系：视图里只要有一个境外点就走 Mapbox，否则走腾讯。
 *   - 不调用 PlaceSearch / Geocoder，也不加载腾讯的 service 库（额度与隐私都不需要）。
 *   - 页面里不写死 Key；两个 Key 都没有时保持失败态，不请求外部脚本、不发坐标。
 *   - 区划浅底只用自己托管的 GeoJSON，不用厂商边界接口。
 *
 * 交互：
 *   - 滚轮永不劫持页面：腾讯 scrollable=false；Mapbox scrollZoom 关闭。
 *   - 触摸端默认锁住拖动，地图内右下角一颗 ≥44px 的 pill 切换「启用地图拖动 / 锁定地图」；
 *     桌面不出现这颗按钮（鼠标直接拖），另有放大/缩小按钮（滚轮仍不劫持页面）。
 *   - 气泡主按钮「在列表中查看」，点了滚到对应行。
 *   - 深色：腾讯用内置主题 DARK（setMapStyleId），Mapbox 换官方 dark 样式（setStyle）；
 *     html.dark 与系统暗色都切，切主题只改样式不重挂地图。
 *   - 两家的官方 LOGO / 版权标识都保留，不隐藏。
 *   - 加载失败或超时 → 一行「地图加载失败，重试」，不留 260/420 空白框。
 */
(function () {
  "use strict";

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
  var PIN_STYLE_ID = "fp-pin";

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

  var state = {
    map: null,
    provider: "", // "" | "tencent" | "mapbox"
    shard: null,
    rows: Object.create(null),
    markers: [],
    markerLayer: null,
    boundaryLayer: null,
    infoWindow: null,
    popup: null,
    // 腾讯脚本失败过一次就别再试它，免得每次重试都先等 12s 超时。
    tencentBroken: false,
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

  /** 视图里只要有一个境外点就走 Mapbox：同一块底图上不混用 GCJ-02 与 WGS84。 */
  function hasGlobalPoint(shard) {
    var places = (shard && shard.places) || [];
    for (var i = 0; i < places.length; i++) {
      var loc = places[i] && places[i].public_location;
      if (!loc || loc.crs !== "WGS84") continue;
      var lng = Number(loc.lng);
      var lat = Number(loc.lat);
      if (!isFinite(lng) || !isFinite(lat)) continue;
      // 境外坐标在 gcj02.js 里会原样返回（不加偏），混进腾讯底图就会与国内点错位。
      if (gcj.outOfChina(lng, lat)) return true;
    }
    return false;
  }

  /** 有境外点 → Mapbox；其余 → 腾讯；腾讯不可用 → Mapbox。 */
  function planProvider(shard) {
    if (MAPBOX_TOKEN && hasGlobalPoint(shard)) return "mapbox";
    if (TENCENT_KEY && !state.tencentBroken) return "tencent";
    if (MAPBOX_TOKEN) return "mapbox";
    return "";
  }

  /* ------------------------------------------------------------- 地图 */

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
    // 只用自定义 +/-；去掉默认 Zoom，保留 LOGO / 版权 / 比例尺（勿一刀关整组默认控件）。
    try {
      state.map.removeControl(TMap.constants.DEFAULT_CONTROL_ID.ZOOM);
    } catch (e) {
      /* 旧 SDK 无此控件时忽略 */
    }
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

  /** fitBounds 的边距：避开右侧列表浮栏与底部年份浮层，别把点压到控件底下。 */
  function fitPadding() {
    var pad = { top: 56, right: 56, bottom: 110, left: 56 };
    if (
      stage &&
      stage.hasAttribute("data-fp-list-open") &&
      window.matchMedia("(min-width: 769px)").matches
    ) {
      var list = stage.querySelector(".fp-list");
      var w = list ? list.getBoundingClientRect().width : 0;
      pad.right = Math.max(56, Math.round(w + 28));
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
    // 列表开合会改可用视野：先 resize，再按新 padding 重 fit（有分片才重画）。
    window.requestAnimationFrame(function () {
      resizeMap();
      if (state.map && state.shard) draw(state.shard);
    });
  }

  function afterMapReady() {
    if (grip && isTouch()) {
      grip.hidden = false;
      grip.textContent = TEXT.dragOn;
      grip.setAttribute("aria-pressed", "false");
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
    try {
      if (state.markerLayer) state.markerLayer.setMap(null);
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
    state.markerLayer = null;
    state.boundaryLayer = null;
    state.infoWindow = null;
    state.popup = null;
    if (canvas) {
      canvas.innerHTML = "";
      canvas.removeAttribute("id");
    }
  }

  function ensureMap(shard) {
    var provider = planProvider(shard);
    if (!provider) return Promise.reject(new Error("no map key"));
    if (state.provider === provider && state.map) return Promise.resolve();

    destroyMap();
    if (provider === "mapbox") return bootMapbox().then(afterMapReady);

    return bootTencent()
      .then(afterMapReady)
      .catch(function (err) {
        state.tencentBroken = true;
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

  function pinStyles() {
    var TMap = window.TMap;
    var style = {};
    style[PIN_STYLE_ID] = new TMap.MarkerStyle({
      width: 22,
      height: 28,
      // 锚点放在针尖，标注位置才不会偏。
      anchor: { x: 11, y: 27 },
      src: pinImage(),
    });
    return style;
  }

  function syncStyle() {
    if (!state.map) return;
    if (state.provider === "tencent") {
      state.map.setMapStyleId(isDark() ? TENCENT_DARK_STYLE : TENCENT_LIGHT_STYLE);
      // 针尖颜色跟着主题走；只换样式，不重挂地图。
      if (state.markerLayer) state.markerLayer.setStyles(pinStyles());
      return;
    }
    state.map.setStyle(isDark() ? MAPBOX_DARK_STYLE : MAPBOX_LIGHT_STYLE);
    // Mapbox 的标注是自绘 DOM，换样式不会重画它们的底图，这里补一次。
    var pin = pinImage();
    state.markers.forEach(function (marker) {
      var el = marker.getElement();
      if (el && el.classList.contains("fp-pin")) el.style.backgroundImage = 'url("' + pin + '")';
    });
  }

  /* ------------------------------------------------------------- 点位 */

  function clearOverlays() {
    if (!state.map) return;
    if (state.provider === "tencent") {
      if (state.markerLayer) state.markerLayer.setGeometries([]);
      if (state.infoWindow) state.infoWindow.close();
      return;
    }
    state.markers.forEach(function (marker) {
      marker.remove();
    });
    state.markers = [];
    if (state.popup) state.popup.remove();
  }

  function collectPoints(shard) {
    var places = (shard && shard.places) || [];
    var points = [];
    state.rows = Object.create(null);
    places.forEach(function (row) {
      if (!row || !row.id) return;
      var loc = row.public_location;
      if (!loc || loc.crs !== "WGS84") return; // 无坐标：不上图，列表里也不提示
      var lng = Number(loc.lng);
      var lat = Number(loc.lat);
      if (!isFinite(lng) || !isFinite(lat)) return;
      state.rows[row.id] = row;
      points.push({ row: row, lng: lng, lat: lat });
    });
    return points;
  }

  function drawTencent(points) {
    var TMap = window.TMap;
    if (!state.markerLayer) {
      state.markerLayer = new TMap.MultiMarker({
        id: "fp-marker",
        map: state.map,
        styles: pinStyles(),
        geometries: [],
      });
      state.markerLayer.on("click", function (evt) {
        var geometry = evt && evt.geometry;
        var props = (geometry && geometry.properties) || {};
        var row = state.rows[props.placeId];
        if (row) openInfo(row, geometry.position);
      });
    }
    var geometries = [];
    var latlngs = [];
    points.forEach(function (point) {
      // 腾讯底图是 GCJ-02：LatLng(纬度, 经度)，且必须是转换后的值。
      var local = gcj.fromPublicLocation(point.row.public_location);
      if (!local) return;
      var position = new TMap.LatLng(local.lat, local.lng);
      latlngs.push(position);
      geometries.push({
        id: String(point.row.id),
        styleId: PIN_STYLE_ID,
        position: position,
        properties: { placeId: point.row.id, title: point.row.name },
      });
    });
    state.markerLayer.setGeometries(geometries);
    if (!latlngs.length) return Promise.resolve();
    var bounds = new TMap.LatLngBounds();
    latlngs.forEach(function (position) {
      bounds.extend(position);
    });
    return whenMapIdle().then(function () {
      if (!state.map || state.provider !== "tencent") return;
      state.map.fitBounds(bounds, { padding: fitPadding(), maxZoom: 12 });
    });
  }

  function drawMapbox(points) {
    var mapboxgl = window.mapboxgl;
    var lngLats = [];
    var pin = pinImage();
    points.forEach(function (point) {
      // 图钉与腾讯路径共用同一张 SVG，避免两家长得不一样。
      var el = document.createElement("button");
      el.type = "button";
      el.className = "fp-pin";
      el.setAttribute("aria-label", point.row.name);
      el.style.backgroundImage = 'url("' + pin + '")';
      el.addEventListener("click", function (ev) {
        ev.stopPropagation();
        openInfo(point.row, [point.lng, point.lat]);
      });
      // Mapbox 底图是 WGS84：清单原值直接用，不做加偏。
      var marker = new mapboxgl.Marker({ element: el, anchor: "bottom" })
        .setLngLat([point.lng, point.lat])
        .addTo(state.map);
      state.markers.push(marker);
      lngLats.push([point.lng, point.lat]);
    });
    if (!lngLats.length) return Promise.resolve();
    var bounds = new mapboxgl.LngLatBounds();
    lngLats.forEach(function (lngLat) {
      bounds.extend(lngLat);
    });
    return whenMapIdle().then(function () {
      if (!state.map || state.provider !== "mapbox") return;
      state.map.fitBounds(bounds, { padding: fitPadding(), maxZoom: 12 });
    });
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

  function draw(shard) {
    if (!state.map) return Promise.resolve();
    clearOverlays();
    var points = collectPoints(shard);
    var painted =
      state.provider === "tencent" ? drawTencent(points) : drawMapbox(points);
    drawBoundary(shard);
    return Promise.resolve(painted);
  }

  /** 把一份分片铺到地图上；底图要不要换（国内外、腾讯可用性）都在这里判定。 */
  function applyShard() {
    var shard = state.shard;
    showLoading();
    return ensureMap(shard).then(function () {
      // 期间又切了年份或重试：让队列里的下一次处理最新的分片。
      if (!state.map || state.shard !== shard) return;
      return draw(shard);
    }).then(function () {
      if (!state.map || state.shard !== shard) return;
      hideFail();
    });
  }

  /** 串行执行地图相关动作：前一次失败不拖累后一次（重试、切年都要能继续）。 */
  function enqueue(task) {
    chain = chain.catch(function () {}).then(task);
    chain.catch(showFail);
    return chain;
  }

  function requestShard(shard) {
    if (!shard) return;
    state.shard = shard;
    // 地图还没起（懒加载未触发）就只记下分片，等 boot 一起画：
    // footprints.js 在首屏也会派发这个事件，不能让它提前把底图拉起来。
    if (!state.map) return;
    enqueue(applyShard);
  }

  // 足迹页切年后广播；地图不在页面里时什么也不做。
  document.addEventListener("footprints:year-loaded", function (ev) {
    requestShard(ev.detail && ev.detail.shard);
  });

  /** 首屏：SSR 只把默认年份写进 DOM，不会派发事件，所以这里自己取一次分片。
      小样页没有年份 chips，则回退到 index.json 的 default_year。 */
  function fetchShard(base, value) {
    if (!value) return Promise.resolve(null);
    return fetch(base + "year-" + value + ".json")
      .then(function (res) {
        return res.ok ? res.json() : null;
      })
      .catch(function () {
        return null;
      });
  }

  function loadInitialShard() {
    var cfgEl = document.getElementById("fp-config");
    var base = "data/footprints/";
    if (cfgEl) {
      try {
        var cfg = JSON.parse(cfgEl.textContent || "{}");
        base = cfg.base || base;
      } catch (e) {
        /* 配置坏了就按默认路径试一次 */
      }
    }
    var checked = document.querySelector('input[name="fpyear"]:checked');
    if (checked) return fetchShard(base, checked.value);
    return fetch(base + "index.json")
      .then(function (res) {
        return res.ok ? res.json() : null;
      })
      .then(function (index) {
        if (!index) return null;
        if (index.default_year) return fetchShard(base, String(index.default_year));
        return index.unknown ? fetchShard(base, "unknown") : null;
      })
      .catch(function () {
        return null;
      });
  }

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
      return;
    }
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

  // 气泡按钮：展开列表行并滚过去。腾讯气泡是字符串 HTML，只能走代理。
  host.addEventListener("click", function (ev) {
    var target = ev.target;
    if (!target || !target.closest) return;
    if (target.closest("[data-fp-bubble-close]")) {
      closeInfo();
      return;
    }
    var btn = target.closest("[data-fp-bubble-action]");
    if (!btn) return;
    var row = document.getElementById("fp-place-" + btn.getAttribute("data-fp-bubble-action"));
    if (!row) return;
    var detail = row.querySelector("details[data-fp-detail]");
    if (detail) detail.open = true;
    row.scrollIntoView({
      block: "center",
      behavior: reducedMotion() ? "auto" : "smooth",
    });
    var summary = row.querySelector("summary[data-fp-sum]");
    if (summary) summary.focus({ preventScroll: true });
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
    var init = state.shard ? Promise.resolve(state.shard) : loadInitialShard();
    enqueue(function () {
      return init.then(function (shard) {
        if (shard) state.shard = shard;
        return applyShard();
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
