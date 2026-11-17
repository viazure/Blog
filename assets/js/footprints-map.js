/**
 * 足迹地图适配层（高德 JS API 2.0）。
 *
 * 边界：
 *   - 清单里的坐标一律 WGS84，进入地图前只用 assets/js/gcj02.js 转一次（点位与边界都是）。
 *   - 不调用 PlaceSearch / Geocoder（额度只有 5000 次/月，且不需要）。
 *   - 不在页面里写死 Key；没有 Key 时保持失败态，不发任何坐标到外部。
 *   - 区划浅底只用自己托管的 GeoJSON，不用 DistrictLayer / 厂商边界接口。
 *
 * 交互：
 *   - scrollWheel 始终 false，页面滚动不被地图抢走。
 *   - 触摸端默认 dragEnable=false，地图内右下角一颗 ≥44px 的 pill 切换
 *     「启用地图拖动 / 锁定地图」；桌面不出现这颗按钮（鼠标直接拖）。
 *   - 气泡主按钮「在列表中查看」，点了滚到对应行。
 *   - 深色用 amap://styles/dark；html.dark 与系统暗色都切，切主题只改 style 不重挂地图。
 *   - 加载失败或超时 → 一行「地图加载失败，重试」，不留 260/420 空白框。
 */
(function () {
  "use strict";

  var host = document.querySelector("[data-fp-map]");
  if (!host) return;

  var KEY = host.getAttribute("data-key") || "";
  var SECURITY = host.getAttribute("data-security") || "";
  var DARK_STYLE = host.getAttribute("data-dark-style") || "amap://styles/dark";
  var GEO_BASE = host.getAttribute("data-geo-base") || "";
  var GEO_ASSET = host.getAttribute("data-geo-asset") || "";
  var FAILED_TEXT = host.getAttribute("data-text-failed") || "地图加载失败";
  var TEXT = {
    retry: host.getAttribute("data-text-retry") || "重试",
    inList: host.getAttribute("data-text-inlist") || "在列表中查看",
    dragOn: host.getAttribute("data-text-drag") || "启用地图拖动",
    dragOff: host.getAttribute("data-text-lock") || "锁定地图",
  };

  var canvas = host.querySelector("[data-fp-map-canvas]");
  var failBox = host.querySelector("[data-fp-map-fail]");
  var grip = host.querySelector("[data-fp-map-grip]");
  var gcj = window.FootprintsGcj;

  // 没有 Key、没有容器或没拿到转换模块：保持一行失败态，不请求外部、不发坐标。
  if (!KEY || !canvas || !gcj) {
    if (failBox) failBox.hidden = false;
    if (canvas) canvas.hidden = true;
    if (grip) grip.hidden = true;
    host.setAttribute("data-fp-map-state", "failed");
    var deadRetry = failBox && failBox.querySelector("[data-fp-map-retry]");
    if (deadRetry) deadRetry.disabled = true;
    return;
  }

  var map = null;
  var scriptState = "idle"; // idle | loading | ready | failed
  var markers = [];
  var boundaryLayer = null;
  var currentShard = null;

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

  function showFail() {
    scriptState = "failed";
    if (canvas) canvas.hidden = true;
    if (grip) grip.hidden = true;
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
    if (failBox) failBox.hidden = true;
    if (canvas) canvas.hidden = false;
    host.setAttribute("data-fp-map-state", "ready");
  }

  /* --------------------------------------------------------- 脚本加载 */

  function loadScript() {
    if (scriptState === "ready" && window.AMap) return Promise.resolve(window.AMap);
    if (scriptState === "loading") {
      return new Promise(function (resolve, reject) {
        var waited = 0;
        var timer = setInterval(function () {
          waited += 100;
          if (window.AMap) {
            clearInterval(timer);
            resolve(window.AMap);
          } else if (scriptState === "failed" || waited > 12000) {
            clearInterval(timer);
            reject(new Error("amap timeout"));
          }
        }, 100);
      });
    }
    scriptState = "loading";
    if (SECURITY) {
      window._AMapSecurityConfig = { securityJsCode: SECURITY };
    }
    return new Promise(function (resolve, reject) {
      var done = false;
      function finish(fn, arg) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        fn(arg);
      }
      var timer = setTimeout(function () {
        scriptState = "failed";
        finish(reject, new Error("amap timeout"));
      }, 12000);
      var el = document.createElement("script");
      el.src = "https://webapi.amap.com/maps?v=2.0&key=" + encodeURIComponent(KEY);
      el.async = true;
      el.onload = function () {
        if (!window.AMap) {
          scriptState = "failed";
          finish(reject, new Error("amap missing"));
          return;
        }
        scriptState = "ready";
        finish(resolve, window.AMap);
      };
      el.onerror = function () {
        scriptState = "failed";
        finish(reject, new Error("amap error"));
      };
      document.head.appendChild(el);
    });
  }

  /* ------------------------------------------------------------- 地图 */

  function createMap(AMap) {
    var touch = isTouch();
    map = new AMap.Map(canvas, {
      zoom: 4,
      center: [104.2, 35.5],
      // 滚轮永不劫持页面；触摸端默认锁住拖动，靠 pill 显式开。
      scrollWheel: false,
      dragEnable: !touch,
      touchZoom: touch ? false : true,
      doubleClickZoom: !touch,
      keyboardEnable: false,
      showLabel: true,
      mapStyle: isDark() ? DARK_STYLE : "amap://styles/normal",
      viewMode: "2D",
    });
    if (grip && touch) {
      grip.hidden = false;
      grip.textContent = TEXT.dragOn;
      grip.setAttribute("aria-pressed", "false");
    }
    hideFail();
    if (!reducedMotion()) {
      canvas.classList.add("fp-map-fade");
    }
  }

  function syncStyle() {
    if (!map) return;
    map.setMapStyle(isDark() ? DARK_STYLE : "amap://styles/normal");
  }

  /* ------------------------------------------------------------- 点位 */

  function clearMarkers() {
    if (!map) return;
    if (markers.length) map.remove(markers);
    markers = [];
  }

  function renderMarkers(AMap, shard) {
    clearMarkers();
    var places = (shard && shard.places) || [];
    places.forEach(function (row) {
      var point = gcj.fromPublicLocation(row.public_location);
      if (!point) return; // 无坐标：不上图，列表里也不提示
      var marker = new AMap.Marker({
        position: [point.lng, point.lat],
        title: row.name,
        anchor: "bottom-center",
      });
      marker.on("click", function () {
        openInfo(AMap, marker, row);
      });
      markers.push(marker);
    });
    if (markers.length) {
      map.add(markers);
      map.setFitView(markers, false, [40, 40, 40, 40], 12);
    }
  }

  function openInfo(AMap, marker, row) {
    var content = document.createElement("div");
    content.className = "fp-bubble";
    var title = document.createElement("p");
    title.className = "fp-bubble-title";
    title.textContent = row.name;
    var action = document.createElement("button");
    action.type = "button";
    action.className = "fp-bubble-action";
    action.textContent = TEXT.inList;
    action.addEventListener("click", function () {
      var target = document.getElementById("fp-place-" + row.id);
      if (!target) return;
      var detail = target.querySelector("details[data-fp-detail]");
      if (detail) detail.open = true;
      target.scrollIntoView({
        block: "center",
        behavior: reducedMotion() ? "auto" : "smooth",
      });
      var summary = target.querySelector("summary[data-fp-sum]");
      if (summary) summary.focus({ preventScroll: true });
      if (map) map.clearInfoWindow();
    });
    content.appendChild(title);
    content.appendChild(action);
    var info = new AMap.InfoWindow({
      content: content,
      offset: new AMap.Pixel(0, -28),
      isCustom: false,
    });
    info.open(map, marker.getPosition());
  }

  /* --------------------------------------------------------- 区划浅底 */

  function loadBoundary(AMap, shard) {
    if (!GEO_ASSET) return; // 没配边界资产就只上点位，不编造底图
    var lit = (shard && shard.lit) || {};
    var provinces = (lit.provinces || []).map(function (p) {
      return p.code;
    });
    if (!provinces.length) {
      if (boundaryLayer) {
        map.remove(boundaryLayer);
        boundaryLayer = null;
      }
      return;
    }
    var url = GEO_BASE + GEO_ASSET;
    fetch(url)
      .then(function (res) {
        if (!res.ok) throw new Error("boundary " + res.status);
        return res.json();
      })
      .then(function (geojson) {
        // 自己托管的边界是 WGS84，先整片转 GCJ-02 再铺，避免与底图错位。
        var local = gcj.convertGeoJson(geojson);
        var dark = isDark();
        var features = (local.features || []).filter(function (feature) {
          var code =
            (feature.properties && (feature.properties.code || feature.properties.adcode)) || "";
          return provinces.indexOf(code) >= 0;
        });
        if (boundaryLayer) {
          map.remove(boundaryLayer);
          boundaryLayer = null;
        }
        if (!features.length) return;
        boundaryLayer = new AMap.GeoJSON({
          geoJSON: { type: "FeatureCollection", features: features },
          getPolygon: function (geojson, lnglats) {
            return new AMap.Polygon({
              path: lnglats,
              // 单色浅 tint，不按省换色（深色填色略提亮）。
              fillColor: dark ? "#8fb4ff" : "#003fff",
              fillOpacity: dark ? 0.19 : 0.11,
              strokeColor: dark ? "#8fb4ff" : "#003fff",
              strokeOpacity: dark ? 0.42 : 0.31,
              strokeWeight: 1,
              bubble: false,
            });
          },
        });
        map.add(boundaryLayer);
      })
      .catch(function () {
        // 边界失败不阻塞列表与点位：静默放弃浅底即可。
      });
  }

  /* ------------------------------------------------------------- 联动 */

  function applyShard(shard) {
    currentShard = shard;
    if (!map || !window.AMap) return;
    renderMarkers(window.AMap, shard);
    loadBoundary(window.AMap, shard);
  }

  // 足迹页切年后广播；地图不在页面里时什么也不做。
  document.addEventListener("footprints:year-loaded", function (ev) {
    applyShard(ev.detail && ev.detail.shard);
  });

  /** 首屏：SSR 只把默认年份写进 DOM，不会派发事件，所以这里自己取一次分片。
      小样页没有年份 chips，则回退到 index.json 的 default_year。 */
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
    var chip = checked ? checked.value : "";
    function fetchShard(value) {
      if (!value) return Promise.resolve(null);
      return fetch(base + "year-" + value + ".json")
        .then(function (res) {
          return res.ok ? res.json() : null;
        })
        .then(function (shard) {
          if (shard) applyShard(shard);
        })
        .catch(function () {
          /* 首屏分片失败：保留失败态，列表与名单行仍然可读 */
        });
    }
    if (chip) {
      fetchShard(chip);
      return;
    }
    fetch(base + "index.json")
      .then(function (res) {
        return res.ok ? res.json() : null;
      })
      .then(function (index) {
        if (!index) return null;
        if (index.default_year) return String(index.default_year);
        return index.unknown ? "unknown" : null;
      })
      .then(fetchShard)
      .catch(function () {});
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

  if (grip) {
    grip.addEventListener("click", function () {
      if (!map) return;
      var on = grip.getAttribute("aria-pressed") !== "true";
      map.setStatus({ dragEnable: on, touchZoom: on, doubleClickZoom: on });
      grip.setAttribute("aria-pressed", on ? "true" : "false");
      grip.textContent = on ? TEXT.dragOff : TEXT.dragOn;
    });
  }

  if (failBox) {
    var retry = failBox.querySelector("[data-fp-map-retry]");
    if (retry) {
      retry.addEventListener("click", function () {
        scriptState = "idle";
        boot();
      });
    }
  }

  /* ------------------------------------------------------------- 启动 */

  // 用户滚到地图附近或主动交互才加载，别阻塞首屏。
  function boot() {
    loadScript()
      .then(function (AMap) {
        if (!map) createMap(AMap);
        syncStyle();
        if (currentShard) applyShard(currentShard);
        else loadInitialShard();
      })
      .catch(showFail);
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
