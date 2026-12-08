#!/usr/bin/env node
/**
 * 足迹地图适配层的静态断言（不是浏览器测试）。
 *
 * 它守的是几条容易在后续改动里被破坏的约定：
 *   1) 坐标只在 gcj02.js 里转，且只有腾讯路径转（Mapbox 用 WGS84 原值）
 *   2) 不调用 PlaceSearch / Geocoder，也不加载腾讯 service 库
 *   3) 滚动不劫持页面；触摸端默认锁拖动，靠 pill 开
 *   4) 深色：腾讯 DARK / Mapbox dark，html.dark 与系统暗色都切，切主题只改样式
 *   5) 失败/无 Key 走一行「地图加载失败，重试」，不留空高
 *   6) 不把 Key 写死在代码里，页面不出现高德脚本与 amap:// 样式
 *   7) 腾讯加载失败时回退 Mapbox；只有国外点的视图直接走 Mapbox
 *
 * 用法：node scripts/test_footprints_map.js
 */
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const MAP_JS = path.join(ROOT, "assets", "js", "footprints-map.js");
const PARTIAL = path.join(ROOT, "layouts", "_partials", "footprint-map.html");
const SCSS = path.join(ROOT, "assets", "sass", "_footprints.scss");
const FP_JS = path.join(ROOT, "assets", "js", "footprints.js");

let failed = 0;

function fail(msg) {
  console.error("FAIL:", msg);
  failed += 1;
}

function pass(msg) {
  console.log("PASS:", msg);
}

function read(file, label) {
  if (!fs.existsSync(file)) {
    fail("缺少 " + (label || file));
    return "";
  }
  return fs.readFileSync(file, "utf8");
}

/** 去掉注释后的代码，避免注释里提到厂商名就误判。 */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function main() {
  const map = read(MAP_JS, "footprints-map.js");
  const partial = read(PARTIAL, "footprint-map.html");
  const scss = read(SCSS, "_footprints.scss");
  const fp = read(FP_JS, "footprints.js");

  if (!map || !partial || !scss || !fp) {
    console.error("map adapter tests FAILED");
    process.exit(1);
  }

  const code = stripComments(map);

  // 0. 高德必须彻底下线
  for (const needle of ["webapi.amap.com", "_AMapSecurityConfig", "amap://styles", "AMap."]) {
    if (code.includes(needle)) fail("适配层里还留着高德接线：" + needle);
    if (partial.includes(needle)) fail("模板里还留着高德接线：" + needle);
  }
  if (/data-security|data-dark-style/.test(partial)) fail("模板里还留着高德安全密钥/样式属性");
  pass("高德脚本、安全密钥与 amap:// 样式都已从生产路径移除");

  // 1. 底图来源
  if (!/https:\/\/map\.qq\.com\/api\/gljs\?v=1\.exp&key=/.test(map)) {
    fail("腾讯脚本地址不是 map.qq.com/api/gljs?v=1.exp&key=");
  }
  if (/libraries=service/.test(map)) fail("腾讯脚本不应加载 service 库（会把搜索/地理编码带上）");
  if (!/api\.mapbox\.com\/mapbox-gl-js\//.test(map)) fail("Mapbox 应走官方 CDN");
  if (!/\/mapbox-gl(-js)?\//.test(map) || !/\/mapbox-gl\.js/.test(map)) {
    fail("Mapbox 脚本/CSS 路径不完整");
  }
  if (!/MAPBOX_VERSION = "v\d+\.\d+\.\d+"/.test(map)) {
    fail("Mapbox 版本应固定成 vX.Y.Z，不跟随 CDN 的 latest");
  }
  if (!/mapbox:\/\/styles\/mapbox\/streets-v12/.test(map)) fail("Mapbox 浅色样式不是 streets-v12");
  if (!/mapbox:\/\/styles\/mapbox\/dark-v11/.test(map)) fail("Mapbox 深色样式不是 dark-v11");
  pass("腾讯 JS GL 为主图，Mapbox GL JS 官方 CDN 为备用");

  // 2. 坐标路径：只有腾讯转 GCJ-02，Mapbox 用原值
  if (!/window\.FootprintsGcj/.test(map)) fail("适配层没有使用 window.FootprintsGcj");
  if (!/gcj\.fromPublicLocation\(/.test(map)) fail("点位没有经过 fromPublicLocation");
  if (!/gcj\.convertGeoJson\(/.test(map)) fail("边界没有经过 convertGeoJson");
  if (/6378245|0\.0066934/.test(map)) fail("适配层里出现了椭球常数，加偏应在 gcj02.js 内");
  if (!/provider === "tencent" \? gcj\.convertGeoJson\(geojson\) : geojson/.test(map)) {
    fail("边界转换必须只走腾讯路径（Mapbox 用 WGS84 原值）");
  }
  if (!/new TMap\.LatLng\(local\.lat, local\.lng\)/.test(map)) {
    fail("腾讯坐标必须用 LatLng(lat, lng)（纬度在前）且已转 GCJ-02");
  }
  if (!/setLngLat\(\[(?:point\.lng|lng),\s*(?:point\.lat|lat)\]\)/.test(map)) {
    fail("Mapbox 点位应直接用 WGS84 的 [lng, lat]");
  }
  if (!/map\.project\(\[point\.lng, point\.lat\]\)/.test(map) && !/\.project\(\[point\.lng, point\.lat\]\)/.test(map)) {
    fail("Mapbox 投影也应直接用 WGS84 的 [lng, lat]，不要先加偏");
  }
  pass("坐标只在 gcj02.js 里转，且只有腾讯路径加偏");

  // 3. 不调搜索/地理编码
  for (const name of ["PlaceSearch", "Geocoder", "Autocomplete", "DistrictLayer"]) {
    if (code.includes(name)) fail("代码里出现了不允许的接口：" + name);
  }
  pass("代码里不调用搜索 / 地理编码 / 厂商边界接口");

  // 4. 手势策略：跟 mapSettings.mapDrag（默认开）；grip 可临时锁
  if (!/var dragOn = mapSettings\.mapDrag !== false/.test(map)) fail("创建地图时应读 mapSettings.mapDrag");
  if (!/scrollable:\s*dragOn/.test(map)) fail("腾讯 scrollable 应跟 dragOn");
  if (!/scrollZoom:\s*dragOn/.test(map)) fail("Mapbox scrollZoom 应跟 dragOn");
  if (!/draggable:\s*dragOn/.test(map)) fail("腾讯 draggable 应跟 dragOn");
  if (!/dragPan:\s*dragOn/.test(map)) fail("Mapbox dragPan 应跟 dragOn");
  if (!/map\.on\("zoomend"/.test(map)) fail("缩放后应重算钉子聚合（zoomend）");
  if (!/只在缩放后重算聚合/.test(map)) fail("应注明平移不整表拆钉");
  if (!/matchMedia\("\(hover: none\) and \(pointer: coarse\)"\)/.test(map)) {
    fail("缺少触摸端判定（hover:none + pointer:coarse）");
  }
  if (!/data-text-drag/.test(partial) || !/data-text-lock/.test(partial)) {
    fail("拖动 pill 的两套文案没有接到模板");
  }
  if (!/setDraggable\(on\)/.test(map) || !/dragPan\.enable\(\)/.test(map)) {
    fail("pill 应能同时切换两家的拖动手势");
  }
  if (!/syncMapDragAttr/.test(map) || !/data-fp-map-drag/.test(map)) {
    fail("触摸端应同步 data-fp-map-drag，供 CSS 放行页面滚动");
  }
  if (!/data-fp-map-drag="off"[\s\S]*pointer-events:\s*none/.test(scss) &&
      !/\[data-fp-map-drag="off"\][\s\S]*pointer-events:\s*none/.test(scss)) {
    fail("_footprints.scss 应在 drag=off 时让画布 pointer-events:none");
  }
  if (!/setScrollable\(dragOn\)/.test(map)) fail("腾讯应在创建后显式 setScrollable(dragOn)");
  if (!/SETTINGS_REV\s*=\s*5/.test(map)) fail("设置迁移应有 SETTINGS_REV=5");
  if (!/showLabels:\s*false/.test(map)) fail("道路地名默认应为 false");
  if (!/showPois:\s*true/.test(map)) fail("兴趣点默认应为 true");
  if (!/showFog:\s*false/.test(map)) fail("迷雾默认应为 false");
  if (!/parsed\.showFog === true/.test(map)) fail("旧存盘无 showFog 时应视为关");
  if (!/data-fog-cities=/.test(partial)) fail("模板应注入 data-fog-cities");
  if (!/data-fp-setting-fog/.test(partial)) fail("设置面板应有迷雾开关");
  if (!/data-fp-fog-legend/.test(partial)) fail("设置面板应有迷雾图例");
  if (!/function syncFog\s*\(/.test(map)) fail("应有 syncFog");
  if (!/FootprintsFog/.test(map)) fail("适配层应使用 FootprintsFog");
  if (/geo\.datav\.aliyun\.com/.test(map) || /geo\.datav\.aliyun\.com/.test(partial)) {
    fail("页面运行时不得请求 DataV");
  }
  if (!fs.existsSync(path.join(ROOT, "static", "footprints", "cities.json"))) {
    fail("缺少 static/footprints/cities.json");
  }
  if (!fs.existsSync(path.join(ROOT, "assets", "js", "footprints-fog.js"))) {
    fail("缺少 footprints-fog.js");
  }
  if (!/scheduleFogPrefetch/.test(map)) fail("地图就绪后应 scheduleFogPrefetch");
  if (!/opts\.priority = "low"/.test(map)) fail("预取 fetch 应带 priority low");
  if (!/requestIdleCallback/.test(map)) fail("应使用 requestIdleCallback 做空闲预取/解析");
  if (!/data-fog-worker=/.test(partial)) fail("模板应注入 data-fog-worker");
  if (!/buildTencentFogGeometries/.test(map)) fail("腾讯铺面应分帧构建 geometries");
  if (!/FOG_LOADING_TEXT/.test(map)) fail("开迷雾未就绪时应有加载文案");
  if (!/function fogInkRgb\s*\(/.test(map)) fail("应有 fogInkRgb");
  if (!/fogInkRgb[\s\S]{0,220}isMapDark\s*\(/.test(map)) fail("fogInkRgb 应跟 isMapDark，不跟站点主题 CSS");
  if (/fogInkRgb[\s\S]{0,160}cssVar\("--fp-fog-ink"\)/.test(map)) fail("fogInkRgb 不应再以 --fp-fog-ink 为唯一来源");
  if (!/232,\s*234,\s*237/.test(map) || !/32,\s*33,\s*36/.test(map)) fail("迷雾罩层应有深色浅灰 / 浅色深灰两套 RGB");
  // 腾讯 applyBasemapFromSettings 提前 return 前须 syncFog，否则切 lighting 罩层色不更新。
  if (!/provider === "tencent"[\s\S]{0,900}syncFog\(\);[\s\S]{0,80}return;/.test(map)) {
    fail("腾讯 applyBasemapFromSettings 应在 return 前 syncFog");
  }
  pass("迷雾默认关、idle 低优先预取、Worker/分帧铺面已接线");
  pass("迷雾罩层跟 isMapDark；腾讯切底图会 syncFog");


  if (!/mapDrag:\s*true/.test(map)) fail("拖动默认应为 true");
  pass("手势跟 mapSettings.mapDrag（默认开）；grip 可切换；设置 rev2 迁移");

  // 5. 深色路径
  if (!/"DARK"/.test(map)) fail("腾讯深色应使用内置主题 DARK");
  if (!/setMapStyleId\(/.test(map)) fail("切主题应调用 setMapStyleId，不重挂地图");
  if (!/mapStyleId:/.test(map)) fail("创建腾讯地图时应带上 mapStyleId");
  if (!/applyBasemapFromSettings\(/.test(map) || !/setStyle\(/.test(map)) fail("Mapbox 切主题应走 applyBasemapFromSettings→setStyle");
  if (!/classList\.contains\("dark"\)/.test(map)) fail("没有读 html.dark");
  if (!/prefers-color-scheme: dark/.test(map)) fail("没有覆盖系统暗色");
  if (/new\s+TMap\.Map\([^)]*\)[\s\S]{0,120}destroy\(\)/.test(code.replace(/function[\s\S]*?destroyMap/, ""))) {
    fail("切主题看起来会卸载地图（会闪白）");
  }
  pass("腾讯 DARK / Mapbox dark，两种切换路径都覆盖且只改样式");

  // 6. 失败降级与加载态
  if (!/data-fp-map-state", "failed"/.test(map)) fail("没有把容器标成 failed 态");
  if (!/data-fp-map-state="failed"/.test(partial)) {
    fail("无 Key 时模板没有直接输出 failed 态（会留空框）");
  }
  if (!/data-fp-map-fail/.test(partial)) fail("模板缺少失败文案节点");
  if (!/data-fp-map-retry/.test(partial)) fail("模板缺少重试按钮");
  if (!/data-fp-map-loading/.test(partial)) fail("模板缺少加载中文案节点");
  if (!/showLoading\(/.test(map) || !/data-fp-map-state", "loading"/.test(map)) {
    fail("脚本加载慢时应有 loading 态，别长时间空白");
  }
  const timeoutMatch = map.match(/SCRIPT_TIMEOUT\s*=\s*(\d+)/);
  if (!timeoutMatch || Number(timeoutMatch[1]) < 45000) {
    fail("脚本超时应 ≥45s，避免本机慢速 CDN 被误判失败");
  }
  if (!/function whenMapIdle\(/.test(map)) fail("缺少 style/idle 就绪等待（瓦片空白首屏）");
  if (!/whenMapIdle\(\)\.then\(/.test(map)) fail("fitBounds 应等 idle/tilesloaded 后再跑");
  if (!/IntersectionObserver/.test(map)) fail("地图脚本应懒加载，别阻塞首屏");
  if (!/if \(\(!TENCENT_KEY && !MAPBOX_TOKEN\)/.test(map)) {
    fail("两个 Key 都缺失时应直接失败，不请求外部脚本");
  }
  if (!/fitPadding\(/.test(map)) fail("fitBounds 应按列表开合计算边距，别把点压到浮栏下");
  if (!/data-fp-zoom-in/.test(partial) || !/data-fp-zoom-out/.test(partial)) {
    fail("模板缺少放大/缩小按钮");
  }
  if (!/data-fp-list-open/.test(map)) {
    fail("适配层应识别右侧面板开合（data-fp-list-open）");
  }
  if (!/面板开合由 footprints\.js 管|切年才 fit/.test(map)) {
    fail("面板开合应由 footprints.js 管，适配层切年才 fit");
  }
  if (/function setListOpen\(/.test(map)) {
    fail("footprints-map.js 不应再保留死的 setListOpen");
  }
  if (!/function setListOpen\(/.test(fp) || !/isNarrowSheet\(\)/.test(fp) || !/SHEET_CLOSE_MS/.test(fp)) {
    fail("footprints.js 窄屏面板开合应跳过 resize，并用 SHEET_CLOSE_MS");
  }
  const setListOpenBody = fp.match(/function setListOpen\([^)]*\)\s*\{[\s\S]*?\n  \}/);
  if (!setListOpenBody) {
    fail("找不到 footprints.js 的 setListOpen 函数体");
  } else if (/refitCurrent\s*\(/.test(setListOpenBody[0])) {
    fail("setListOpen 内不得再调用 refitCurrent");
  }
  if (!/restoreCameraTimer/.test(map) || !/SHEET_CLOSE_MS/.test(map)) {
    fail("关地点归位相机应可延后到 sheet 缩回之后");
  }
  pass("无 Key / 加载失败走中央可重试失败态；有加载态、懒加载、缩放与面板开合");

  // 7. 腾讯失败单向降级 Mapbox；不因境外点改走 Mapbox；切年不重选 provider
  if (!/bootTencent\(\)[\s\S]{0,400}catch\(function[\s\S]{0,200}bootMapbox\(\)/.test(map)) {
    fail("腾讯脚本/创建失败时应单向降级 Mapbox");
  }
  if (/function hasGlobalPoint\(/.test(map)) fail("hasGlobalPoint 不应再用于选路，请删除");
  if (/hasGlobalPoint\s*\(/.test(map)) fail("选路不得再调用 hasGlobalPoint / 境外点分支");
  if (!/function planProvider\(\s*\)/.test(map)) fail("planProvider 不应再吃 shard 参数");
  if (!/TENCENT_KEY && !state\.tencentBroken/.test(map)) fail("有腾讯 Key 且未失败时应优先腾讯");
  if (!/tencentBroken\s*=\s*true/.test(map)) fail("腾讯失败后应标记 tencentBroken，同一会话不再回退");
  if (!/fallback-error/.test(map)) fail("降级原因应记为 fallback-error");
  if (!/if \(state\.map && state\.provider\) return Promise\.resolve\(\)/.test(map)) {
    fail("已有可用地图时 ensureMap 应直接返回，切年不得重建底图");
  }
  pass("腾讯失败单向降级 Mapbox；不因境外点改走 Mapbox；切年不重选 provider");

  // 8. Key 不写死、不出现私钥与 secret
  const literalKey = map.match(/key\s*=\s*"([A-Za-z0-9]{16,})"/);
  if (literalKey) fail("适配层疑似写死了 Key：" + literalKey[1].slice(0, 6) + "…");
  if (/sk\.[A-Za-z0-9]{10,}/.test(map) || /sk\.[A-Za-z0-9]{10,}/.test(partial)) {
    fail("页面里出现了 Mapbox secret token（sk.）");
  }
  if (/servicesk/.test(map) || /servicesk/.test(partial)) fail("页面里出现了腾讯 servicesk");
  if (!/data-tencent-key=/.test(partial)) fail("腾讯 Key 应由模板从环境变量注入");
  if (!/data-mapbox-token=/.test(partial)) fail("Mapbox token 应由模板从环境变量注入");
  pass("Key 只从模板注入的环境变量来，页面不带 secret");

  // 9. 官方标识保留：可单独去掉腾讯默认 Zoom，但不可一刀关整组默认控件
  if (/attributionControl:\s*false/.test(map)) fail("Mapbox 官方 attribution 不应关闭");
  if (/showControl:\s*false/.test(map)) {
    fail("不要用 showControl:false 关整组默认控件（会连 LOGO/版权/比例尺一起关掉）");
  }
  if (/removeControl\s*\(\s*TMap\.constants\.DEFAULT_CONTROL_ID\.SCALE\s*\)/.test(map)) {
    fail("不应移除腾讯比例尺控件");
  }
  if (!/syncEmptyHint/.test(map)) {
    fail("无上图点时应给出 map_empty 提示（syncEmptyHint）");
  }
  const zoomRule = /\.page-content\s+\.fp-map\s+\.fp-map-zoom\s*\{/;
  if (!zoomRule.test(scss)) {
    fail("自定义 +/- 的基规则应带 .page-content .fp-map 父选择器，以免被主题盖住");
  }
  let mapMod = null;
  try {
    delete require.cache[require.resolve(MAP_JS)];
    mapMod = require(MAP_JS);
  } catch (e) {
    fail("footprints-map.js 作为模块加载失败：" + e.message);
  }
  if (mapMod) {
    const names = mapMod.tencentDefaultControlIdsToRemove();
    if (!Array.isArray(names) || names.join(",") !== "ZOOM,ROTATION") {
      fail("应只声明移除官方 ZOOM 与 ROTATION，实际：" + (names && names.join(",")));
    }
    if (names.includes("SCALE") || names.includes("ROTATE") || names.includes("COMPASS") || names.includes("ATTITUDE")) {
      fail("控件移除名单含有无效或应保留的名称：" + names.join(","));
    }
    const removed = [];
    const TMapMock = {
      constants: {
        DEFAULT_CONTROL_ID: {
          SCALE: "scale",
          ZOOM: "zoom",
          ROTATION: "rotation",
          ROTATE: "rotate",
          COMPASS: "compass",
          ATTITUDE: "attitude",
        },
      },
    };
    mapMod.removeTencentDefaultControls(
      { removeControl: function (id) { removed.push(id); } },
      TMapMock
    );
    const got = removed.slice().sort().join(",");
    if (got !== "rotation,zoom") {
      fail("removeTencentDefaultControls 应只去掉 zoom 与 rotation，实际：" + got);
    }
    pass("腾讯 LOGO/版权/比例尺与 Mapbox attribution 都保留；只移除官方 ZOOM 与 ROTATION");
  }

  // 10. 2D 索引图
  if (!/viewMode:\s*"2D"/.test(map)) fail("腾讯应使用 2D 视图");
  if (!/pitch:\s*0/.test(map)) fail("索引图俯仰必须为 0");
  if (!/dragRotate:\s*false/.test(map)) fail("Mapbox 不应允许旋转");
  pass("索引图保持 2D（俯仰 0、不可旋转）");

  // 11. 语法检查
  try {
    new vm.Script(map, { filename: "footprints-map.js" });
    pass("footprints-map.js 语法可解析");
  } catch (e) {
    fail("footprints-map.js 语法错误：" + e.message);
  }

  // 12. 全部记录数据与首屏分片
  if (!/footprints:data-loaded/.test(map)) fail("没有监听 footprints:data-loaded，地图不会画全部地点");
  if (!/loadInitialData/.test(map)) fail("首屏没有自取 all.json（SSR 不派发事件时）");
  if (/footprints:year-loaded/.test(map)) fail("不应再依赖 footprints:year-loaded（年份条已撤）");
  if (!/fp-pin-wrap/.test(map)) fail("钉子应使用外壳定位，避免 transform 飞入");
  pass("全部记录联动、首屏 all.json 与钉子外壳都接上了");

  // 13. 照片钉 / 水滴钉 / 聚合：规划与点击分流
  const planPath = path.join(ROOT, "assets", "js", "footprints-map-plan.js");
  const planSrc = read(planPath, "footprints-map-plan.js");
  if (!planSrc) {
    /* read 已记 fail */
  } else {
    try {
      new vm.Script(planSrc, { filename: "footprints-map-plan.js" });
      pass("footprints-map-plan.js 语法可解析");
    } catch (e) {
      fail("footprints-map-plan.js 语法错误：" + e.message);
    }
    const plan = require(planPath);
    const photoRow = {
      id: "a",
      name: "有图",
      photos: [{ asset: "/a.jpg", caption: "c" }],
      visits: [{ when: { start: "2025-07-01", precision: "day" } }],
    };
    const tearRow = {
      id: "b",
      name: "无图",
      photos: [],
      visits: [{ when: { start: "2025-06-01", precision: "day" } }],
    };
    const far = plan.planMarkers(
      [
        { id: "a", x: 0, y: 0, row: photoRow, lng: 1, lat: 1 },
        { id: "b", x: 200, y: 0, row: tearRow, lng: 2, lat: 1 },
      ],
      { diameter: 42 }
    );
    if (far.length !== 2) fail("圆心间距大于直径时不应聚合，应得 2 枚");
    if (far.some((p) => p.type === "cluster")) fail("远距点不应出现 cluster");
    const types = far.map((p) => p.type).sort().join(",");
    if (types !== "photo,tear") fail("应区分 photo 与 tear，实际：" + types);
    if (plan.planPinAction(far.find((p) => p.type === "photo")).action !== "navigate") {
      fail("照片钉点击应直接导航到地点");
    }
    if (plan.planPinAction(far.find((p) => p.type === "tear")).action !== "navigate") {
      fail("无照片钉点击应直接导航到地点");
    }

    const packed = [];
    for (let i = 0; i < 4; i++) {
      packed.push({
        id: "p" + i,
        x: i * 2,
        y: 0,
        lng: i,
        lat: 0,
        row: {
          id: "p" + i,
          name: "n" + i,
          photos: [{ asset: "/p" + i + ".jpg" }],
          visits: [{ when: { start: "2025-0" + (i + 1) + "-01", precision: "day" } }],
        },
      });
    }
    const clustered = plan.planMarkers(packed, { diameter: 42 });
    if (clustered.length !== 1 || clustered[0].type !== "cluster") {
      fail("半直径内超过 3 处应收成一枚 cluster");
    }
    if (plan.planPinAction(clustered[0]).action !== "cluster") {
      fail("聚合钉点击动作应为 cluster");
    }
    if (!Array.isArray(clustered[0].covers) || clustered[0].covers.length !== 3) {
      fail("聚合应带最多 3 张去重封面供叠放");
    }
    if (clustered[0].covers[0] !== "/p3.jpg") fail("叠放最前封面应为最新地点");
    if (clustered[0].photoCount !== 4) fail("聚合 photoCount 应计全部照片");
    if (clustered[0].placeCount !== 4) fail("聚合 placeCount 应为唯一地点数");
    if (clustered[0].clusterTitle !== "n3") fail("聚合应取最新地点名做标题");
    if (clustered[0].caption) fail("聚合标题不应再用单张照片 caption");
    if (typeof plan.clusterPlacesLabel !== "function") fail("应导出 clusterPlacesLabel");
    if (plan.clusterPlacesLabel(["n3", "n2", "n1", "n0"], 4) !== "n3 等 3 条") {
      fail("3+ 地点文案应为「最新名 等 N 条」，实际：" + plan.clusterPlacesLabel(["n3", "n2", "n1", "n0"], 4));
    }
    if (plan.clusterPlacesLabel(clustered[0].clusterPlaces, clustered[0].placeCount) !== "n3 等 3 条") {
      fail("4 个不同地点的聚合标签应为 n3 等 3 条");
    }

    // 同地多钉只算 1 个地点：4 枚钉同一 placeId。
    const samePlacePins = [];
    for (let i = 0; i < 4; i++) {
      samePlacePins.push({
        id: "guangyuan@" + i,
        placeId: "guangyuan",
        x: i * 2,
        y: 0,
        lng: 105.8 + i * 0.0001,
        lat: 32.4,
        row: {
          id: "guangyuan",
          name: "广元半程马拉松",
          photos: Array.from({ length: i === 0 ? 4 : 1 }, (_, k) => ({
            asset: "/gy-" + i + "-" + k + ".jpg",
          })),
          visits: [{ when: { start: "2025-03-0" + (i + 1), precision: "day" } }],
        },
      });
    }
    const onePlace = plan.planMarkers(samePlacePins, { diameter: 42 });
    if (onePlace.length !== 1 || onePlace[0].type !== "cluster") {
      fail("同地 4 钉应聚成一簇");
    }
    if (onePlace[0].placeCount !== 1) {
      fail("同地多钉 placeCount 应为 1，实际：" + onePlace[0].placeCount);
    }
    if (onePlace[0].photoCount !== 7) {
      fail("同地多钉 photoCount 应累加照片，实际：" + onePlace[0].photoCount);
    }
    const oneLabel = plan.clusterPlacesLabel(onePlace[0].clusterPlaces, onePlace[0].placeCount);
    if (oneLabel !== "广元半程马拉松") {
      fail("1 个地点只写名字，实际：" + oneLabel);
    }
    if (/等/.test(oneLabel)) fail("1 个地点不应出现「等 N 条」");

    // 2 个地点：3 钉属广元 + 1 钉属剑门关；最新优先顿号并列。
    const twoPlacePins = [
      {
        id: "guangyuan@a",
        placeId: "guangyuan",
        x: 0,
        y: 0,
        lng: 105.8,
        lat: 32.4,
        row: {
          id: "guangyuan",
          name: "广元半程马拉松",
          photos: [
            { asset: "/gy1.jpg" },
            { asset: "/gy2.jpg" },
            { asset: "/gy3.jpg" },
            { asset: "/gy4.jpg" },
            { asset: "/gy5.jpg" },
            { asset: "/gy6.jpg" },
            { asset: "/gy7.jpg" },
          ],
          visits: [{ when: { start: "2025-03-01", precision: "day" } }],
        },
      },
      {
        id: "guangyuan@b",
        placeId: "guangyuan",
        x: 2,
        y: 0,
        lng: 105.8001,
        lat: 32.4,
        row: {
          id: "guangyuan",
          name: "广元半程马拉松",
          photos: [{ asset: "/gy8.jpg" }, { asset: "/gy9.jpg" }, { asset: "/gy10.jpg" }],
          visits: [{ when: { start: "2025-03-02", precision: "day" } }],
        },
      },
      {
        id: "guangyuan@c",
        placeId: "guangyuan",
        x: 4,
        y: 0,
        lng: 105.8002,
        lat: 32.4,
        row: {
          id: "guangyuan",
          name: "广元半程马拉松",
          photos: [{ asset: "/gy11.jpg" }],
          visits: [{ when: { start: "2025-03-03", precision: "day" } }],
        },
      },
      {
        id: "jianmen@a",
        placeId: "jianmen",
        x: 6,
        y: 0,
        lng: 105.8003,
        lat: 32.4,
        row: {
          id: "jianmen",
          name: "剑门关",
          photos: [{ asset: "/jm1.jpg" }, { asset: "/jm2.jpg" }],
          visits: [{ when: { start: "2025-02-01", precision: "day" } }],
        },
      },
    ];
    const twoPlace = plan.planMarkers(twoPlacePins, { diameter: 42 });
    if (twoPlace.length !== 1 || twoPlace[0].type !== "cluster") {
      fail("两地近距多钉应聚成一簇");
    }
    if (twoPlace[0].placeCount !== 2) {
      fail("两地 placeCount 应为 2，实际：" + twoPlace[0].placeCount);
    }
    if (twoPlace[0].photoCount !== 13) {
      fail("截图例 photoCount 应为 13，实际：" + twoPlace[0].photoCount);
    }
    const twoLabel = plan.clusterPlacesLabel(twoPlace[0].clusterPlaces, twoPlace[0].placeCount);
    if (twoLabel !== "广元半程马拉松、剑门关") {
      fail("2 地点文案应为「广元半程马拉松、剑门关」，实际：" + twoLabel);
    }
    if (plan.clusterPlacesLabel(["广元半程马拉松", "剑门关"], 2) !== "广元半程马拉松、剑门关") {
      fail("clusterPlacesLabel 对 2 名应按顿号连接");
    }

    const trio = packed.slice(0, 3);
    const fanned = plan.planMarkers(trio, { diameter: 42, fanPx: 5 });
    if (fanned.length !== 3) fail("半直径内 2–3 点应扇形错位保留多枚，不得过早 cluster");
    if (!fanned.some((p) => p.offsetX || p.offsetY)) fail("扇形错位应带非零 offset");
    pass("照片钉 / 水滴钉 / 扇形 / 聚合规划与点击分流正确");
    pass("聚合文案按唯一地点：1 写名 / 2 顿号并列 / 3+「… 等 N 条」；同地多钉只算 1");
    if (typeof plan.pinDiameter !== "function") fail("应导出 pinDiameter");
    if (plan.pinDiameter(false) !== 42) fail("桌面默认钉外径应为 42");
    if (plan.pinDiameter(true) !== 38) fail("窄屏默认钉外径应为 38");
    const navAct = plan.planPinAction(far.find((p) => p.type === "photo"));
    if (!navAct.pointId) fail("navigate 动作应带 pointId 供单钉选中");
    if (!("caption" in (far.find((p) => p.type === "photo") || {}))) {
      fail("pinPlan 应带 caption 字段");
    }
  }

  if (!/FootprintsMapPlan/.test(map)) fail("适配层应使用 FootprintsMapPlan");
  if (!/fp-pin--photo/.test(map)) fail("应渲染圆角方块照片钉 class");
  if (!/fp-pin--dot/.test(map)) fail("无照片应渲染年份色圆点 class");
  if (!/fp-pin-label/.test(map)) fail("钉应有悬停地名标签");
  // 尺寸三档靠 scale；选中不要靠 is-linked 加描边环；列表选中不加粗。
  if (!/width:\s*42px/.test(scss)) fail("照片钉默认宽度应为 42px");
  if (!/scale\(1\.12\)/.test(scss)) fail("悬浮应变稍大 scale(1.12)");
  if (!/scale\(1\.52\)/.test(scss)) fail("无照圆点选中仍应 scale(1.52)");
  if (!/translateY\(calc\(-50%\s*-\s*1\.125rem\)\)\s*scale\(1\.5\)/.test(scss)) {
    fail("照片选中应 hyoban 式 translateY(-50% - 1.125rem) scale(1.5)");
  }
  if (!/transform-origin:\s*50%\s*100%/.test(scss)) {
    fail("照片选中 origin 应在底边 50% 100%");
  }
  if (!/top:\s*calc\(-50%\s*-\s*1\.125rem\s*-\s*21px\)/.test(scss)) {
    fail("选中后再悬停，标题应在抬升后照片上方");
  }
  if (!/\.fp-pin-wrap:has\(\.fp-pin:hover\) \.fp-pin-label/.test(scss)) {
    fail("标题应在鼠标悬停照片本身时显示");
  }
  if (/\.fp-map \.fp-pin-wrap,\s*\n\.fp-map \.fp-pin-wrap \.fp-pin/.test(scss) &&
      /fp-pin-wrap,\s*[\s\S]{0,80}pointer-events:\s*auto/.test(scss)) {
    fail("钉外壳不应再截获原位空白的指针事件");
  }
  if (!/fp-pin-wrap \{\s*pointer-events:\s*none/.test(scss)) {
    fail("钉外壳应变为 pointer-events:none，热区只跟 .fp-pin");
  }
  if (/fp-pin-wrap\.is-open \.fp-pin-label[\s\S]{0,120}visibility:\s*visible/.test(scss)) {
    fail("选中后不应固定展示标题");
  }
  if (!/fp-pin-wrap:has\(\.fp-pin:hover\)[\s\S]{0,160}z-index:\s*7000/.test(scss)) {
    fail("悬停标题应抬高层级，避免被旁边照片挡住");
  }
  if (/fp-pin-wrap:focus-within \.fp-pin-label/.test(scss)) {
    fail("标题不应靠 focus-within 在点击后粘住");
  }
  if (!/cubic-bezier\(0\.34,\s*1\.55,\s*0\.64,\s*1\)/.test(scss)) {
    fail("钉变换弹簧应比 hyoban 略多一点回弹（1.55）");
  }
  if (!/is-leaving/.test(scss) || !/80ms/.test(scss)) {
    fail("锚点释放应有 80ms 先消");
  }
  if (/fp-pin[\s\S]{0,500}&\.is-linked\s*\{[\s\S]{0,180}0\s+0\s+0\s+[24]px/.test(scss)) {
    fail("选中态不应再用 box-shadow 描边环区分");
  }
  if (/is-selected[\s\S]{0,160}font-weight:\s*600/.test(scss)) {
    fail("列表选中不应再 font-weight:600");
  }
  if (!/prefers-reduced-motion: reduce[\s\S]*?\.fp-map \.fp-pin[\s\S]*?scale\(1\.52\)/.test(scss)) {
    fail("reduced-motion 下选中仍应落到目标尺寸");
  }
  if (!/prefers-reduced-motion: reduce[\s\S]*?translateY\(calc\(-50%\s*-\s*1\.125rem\)\)\s*scale\(1\.5\)/.test(scss)) {
    fail("reduced-motion 下照片选中仍应落到抬升目标");
  }

  if (/border:\s*3px\s+solid\s+var\(--fp-year-color/.test(scss)) {
    fail("照片钉不应再用年份色整圈边框");
  }
  if (!/fp-pin-year/.test(scss) || !/fp-pin-year/.test(map)) {
    fail("照片钉应有年份色角点 fp-pin-year");
  }
  if (!/border:\s*2px\s+solid\s+#fff/.test(scss)) {
    fail("照片钉应为白框");
  }
  if (/fp-pin--photo::after[\s\S]{0,280}clip-path:\s*polygon/.test(scss)) {
    fail("选中照片钉指示角不应再用尖角 clip-path polygon");
  }
  if (!/fp-pin--photo::after[\s\S]{0,320}rotate\(45deg\)/.test(scss) ||
      !/border-bottom-right-radius:\s*2px/.test(scss)) {
    fail("选中照片钉指示角应对齐 hyoban：旋转方块 + 一角圆角");
  }
  if (/\.fp-row\s*\{[\s\S]{0,120}border-bottom:\s*1px\s+solid\s*\$rule/.test(scss) ||
      /\.fp-rows\s*\{[\s\S]{0,120}border-top:\s*1px\s+solid\s*\$rule/.test(scss)) {
    fail("多条记录行之间不应再画通栏分割线");
  }
  if (!/data-icon="camera"/.test(map) && !/lucideCameraSvg/.test(map)) {
    fail("无照钉应内联 Lucide camera");
  }
  if (!/selectedPointId/.test(map)) fail("应维护 selectedPointId，避免同地多钉全放大");
  if (!/markerMatchesPoint/.test(map)) fail("选中放大应按 pointId 匹配单钉");
  if (!/photoCaptionOf/.test(map)) fail("钉标题应取照片 caption");
  if (!/fp-pin-stack/.test(map) || !/fp-pin-label--multi/.test(map)) {
    fail("未摊开聚合应叠放多图并使用两行标题");
  }
  if (!/fp-pin-stack/.test(scss) || !/rotate\(10deg\)/.test(scss) || !/rotate\(-9deg\)/.test(scss)) {
    fail("聚合叠放应向外旋转侧脸");
  }
  if (!/fp-pin-cluster-inner/.test(map) || !/84px/.test(scss)) {
    fail("聚合外壳应大于正面，避免侧脸被裁切");
  }
  if (!/条记录/.test(map) || !/appendClusterLabel/.test(map)) {
    fail("聚合文案应是多图/多记录，而不是单张照片说明");
  }
  if (!/clusterPlaceNames/.test(map)) {
    fail("聚合第二行应按唯一地点取名列表 clusterPlaceNames");
  }
  const planLabelSrc = read(planPath, "footprints-map-plan.js");
  if (!/、/.test(planLabelSrc) || !/等 /.test(planLabelSrc)) {
    fail("plan 层 clusterPlacesLabel 应支持顿号并列与「… 等 N 条」");
  }
  if (!/basemap/.test(map) || !/showLabels/.test(map) || !/showPois/.test(map)) {
    fail("地图设置应含底图样式 / 道路地名 / POI");
  }
  if (!/MAPBOX_SOFT_STYLE|light-v11/.test(map)) fail("应支持淡雅底图");
  if (!/satellite-streets|MAPBOX_SAT_STYLE/.test(map)) fail("应支持卫星底图选项");

  if (!/year_lit/.test(map)) fail("切年浅底应读 year_lit");
  if (!/footprints:state-change/.test(map)) fail("应监听 footprints:state-change");
  if (!/footprints:navigate-place/.test(map)) fail("钉点击应派发 footprints:navigate-place");
  if (!/action === "navigate"/.test(map)) fail("钉点击应走 navigate 动作");
  if (/fp-bubble-action/.test(map)) fail("不应再保留「在列表中查看」气泡入口");
  // 列表缩略图仍可开灯箱；地图钉不再直开。
  if (/action === "lightbox"/.test(map)) fail("地图钉不应再走 lightbox 动作");
  if (!/function handleClusterClick/.test(map) || !/expandClusterView\(members\)/.test(map)) {
    fail("聚合点击应只摊开视野");
  }
  const clusterFn = map.match(/function handleClusterClick[\s\S]*?\n  function /);
  if (clusterFn && /openVisitLightbox|lightbox/.test(clusterFn[0])) {
    fail("聚合点击不应打开灯箱");
  }
  pass("适配层接上年色钉、悬停地名、点击进详情、year_lit 与状态广播");

  // 14. 点记录定位：舒适视野、缩放目标、腾讯真实 easeTo 签名、减少动效
  if (planSrc) {
    const planLocate = require(planPath);
    if (planLocate.locateTargetZoom(5) !== 12) fail("过远时应拉到默认 placeZoom 12");
    if (planLocate.locateTargetZoom(13) !== 13) fail("已在 ≥12 时应保持当前缩放");
    if (planLocate.locateTargetZoom(14, { maxZoom: 12 }) !== 12) fail("不得越过 maxZoom 12");
    if (planLocate.locateAnimDuration(true) !== 0) fail("reduced-motion 时长应为 0");
    if (planLocate.locateAnimDuration(false) < 500 || planLocate.locateAnimDuration(false) > 700) {
      fail("定位动画时长应在 500–700ms");
    }
    // 仅在整幅里不算舒适：贴右边（列表占位）应 false；落在扣除 pad 后的框内为 true
    if (planLocate.pointInComfortZone(900, 400, 1000, 800, { left: 80, right: 280, top: 80, bottom: 80 })) {
      fail("落在右侧列表占位内不应算舒适视野");
    }
    if (!planLocate.pointInComfortZone(400, 400, 1000, 800, { left: 80, right: 280, top: 80, bottom: 80 })) {
      fail("落在扣除边距后的内容区应算舒适视野");
    }
    const dNear = planLocate.lngDeltaForLeftBiasPx(30, 200, 10);
    const dFar = planLocate.lngDeltaForLeftBiasPx(30, 200, 4);
    if (!(dNear > 0) || !(dFar > dNear * 10)) {
      fail("左偏经度增量应随目标 zoom 变小（overview 像素不可直接当地理偏移）");
    }
    pass("定位纯函数：缩放目标、时长、舒适框、左偏经度");
  }
  if (!/pointInComfortZone\(/.test(map)) fail("适配层应按像素舒适框判断，不能只看 bounds.contains");
  if (!/locateTargetZoom\(/.test(map)) fail("适配层应使用 locateTargetZoom，避免硬推 zoom 12");
  // 腾讯：easeTo(mapStatus, {duration})；禁止把 Mapbox 式 offset 塞进第一参
  if (!/easeTo\(\s*\{\s*center:\s*center,\s*zoom:\s*zoom\s*\}\s*,\s*\{\s*duration:\s*duration\s*\}\s*\)/.test(map)) {
    fail("腾讯定位应调用 easeTo({center,zoom},{duration})");
  }
  if (/provider === "tencent"[\s\S]{0,500}easeTo\(\{[^}]*offset/.test(map)) {
    fail("腾讯 easeTo 第一参不应带 Mapbox 式 offset");
  }
  if (!/prefers-reduced-motion: reduce/.test(map) || !/locateAnimDuration\(reducedMotion\(\)\)/.test(map)) {
    fail("定位应尊重 prefers-reduced-motion（duration 0）");
  }
  pass("点记录定位走腾讯真实 easeTo，舒适框与 reduced-motion 已接上");

  if (!/function requestUserLocation\(/.test(map)) fail("定位我的位置应走 requestUserLocation");
  if (!/TEXT\.locating/.test(map) || !/hideMapStatus\(/.test(map)) {
    fail("定位过程应显示独立状态，不得占用空地图提示");
  }
  if (/timeout:\s*8000/.test(map)) fail("定位不得在权限框还开着时用 8 秒短超时");
  if (!/status\.state === "denied"/.test(map) || !/queryState === "granted"/.test(map)) {
    fail("已授权才对取点设 timeout；询问中不要短超时");
  }
  if (!/function flyToUserLocation\(/.test(map) || !/easeCameraTo\(local\.lat, local\.lng, zoom, pad\.leftBias/.test(map)) {
    fail("定位成功应走 easeCameraTo，并把点抬出底栏");
  }
  if (!/enableHighAccuracy:\s*true/.test(map) || /enableHighAccuracy:\s*false/.test(map)) {
    fail("定位我的位置应走精确定位 enableHighAccuracy: true");
  }
  if (!/function showUserLocation\(/.test(map) || !/fp-map-user-dot/.test(map) || !/fp-map-user-dot/.test(scss)) {
    fail("定位成功应留下「我的位置」蓝点");
  }
  if (!/showUserLocation\(lat, lng\)/.test(map) || !/state\.userLocation/.test(map)) {
    fail("应把用户位置存成 WGS84，切底图后重钉");
  }
  if (!/fp-user-pulse/.test(scss) || !/prefers-reduced-motion: reduce[\s\S]{0,80}\.fp-map-user-dot::after/.test(scss)) {
    fail("我的位置圆点应有脉冲，并在减弱动效时关掉");
  }
  pass("定位我的位置：精确定位、独立状态、权限等待不短超时、成功走舒适框并留下圆点");


// 15. 窄屏 sheet / 年份灰点 / Esc·下扫 / 归位 / 工具条不拉高
  if (!/fp-pin--dim/.test(scss) || !/@dim/.test(map)) {
    fail("筛年应保留其它年份灰点 fp-pin--dim");
  }
  if (!/max-width:\s*768px/.test(map) || !/--fp-sheet-max/.test(scss)) {
    fail("窄屏应对 sheet 做底部让位（fitPadding / --fp-sheet-max）");
  }
  if (!/footprints:reset-view/.test(map) || !/footprints:reset-view/.test(fp)) {
    fail("归位应派发 footprints:reset-view");
  }
  if (!/Escape/.test(fp) || !/touchend/.test(fp)) {
    fail("应支持 Esc 关闭与窄屏下扫关 sheet");
  }
  if (!/data-fp-sheet-dragging/.test(fp) || !/translate3d\(0, " \+ dy/.test(fp)) {
    fail("窄屏下拉关记录时应让 sheet 跟随手指下移，不能只在松手后瞬间关掉");
  }
  if (!/data-fp-sheet-dragging/.test(scss) || !/transition:\s*none\s*!important/.test(scss)) {
    fail("跟手拖拽时应关掉 sheet 原有 transform 过渡");
  }
  if (!/\.fp-pin--dim/.test(scss) || !/--fp-sheet-max/.test(scss)) {
    fail("样式应含灰点钉与 sheet 高度变量");
  }
  if (!/bottom:\s*auto\s*!important/.test(scss)) {
    fail("窄屏 .fp-map-tools 应强制 bottom:auto，避免被 sheet 拉高");
  }
  if (!/fp-map-zoom[\s\S]{0,120}display:\s*none\s*!important/.test(scss)) {
    fail("窄屏应隐藏底部缩放控件");
  }
  if (!/@media \(hover:\s*hover\) and \(pointer:\s*fine\)[\s\S]{0,180}\.fp-map-tool[\s\S]{0,80}&:hover/.test(scss)
      && !/fp-map-tool[\s\S]{0,400}@media \(hover:\s*hover\) and \(pointer:\s*fine\)[\s\S]{0,80}&:hover/.test(scss)) {
    fail("工具钮悬停应限制在精确指针，避免触摸点击态粘住");
  }
  if (!/pointerup/.test(map) || !/pointerType === "mouse"/.test(map)) {
    fail("触摸松手后应移走工具钮焦点，避免点击态粘住");
  }
  
  if (!/data-fp-settings-open/.test(map) || !/data-fp-settings-open/.test(scss)) {
    fail("设置打开应打 data-fp-settings-open 并上移图例");
  }
  if (!/border-radius:\s*18px\s+18px\s+0\s+0/.test(scss)) {
    fail("窄屏 sheet 应仅顶部圆角贴底，避免底缝透出地图 logo");
  }
  if (/data-fp-list-open\] > \.fp-panel[\s\S]{0,120}height:\s*var\(--fp-sheet-max\)/.test(scss)) {
    fail("窄屏打开态 sheet 不应强制 height:var(--fp-sheet-max) 留白");
  }

  pass("窄屏 sheet、年份灰点、Esc/下扫与归位约定已落地");


  // 切年：已加载过的照片要复用，加载不得卡住地图动画。
  if (!/FootprintsImgPool/.test(fp) || !/function adoptCachedShots\(/.test(fp)) {
    fail("列表切年应收回并复用已解码的缩略图，不要 innerHTML 后直接丢弃再下");
  }
  if (!/function pinImageEl\(/.test(map) || !/pool.harvest && entry.el/.test(map)) {
    fail("卸钉时应把钉图收回图片池，创建钉时走 pinImageEl 复用");
  }
  if (!/decoding = "async"/.test(map) || !/decoding = "async"/.test(fp)) {
    fail("钉图与缩略图应 decoding=async，避免解码抢主线程");
  }
  if (!/state.cameraFitting/.test(map) || !/function beginCameraFit\(/.test(map)) {
    fail("fitBounds 动画期间应忽略 zoomend 重钉");
  }
  if (!/function resetCameraFitLock\(/.test(map)) {
    fail("相机忙锁应可在连点切年时重置");
  }
  if (!/beginCameraFit\(duration(?:,| \|\|)/.test(map)) {
    fail("相机忙锁应按动画 duration 计时，不要写死 800ms");
  }
  if (!/once\("moveend"/.test(map)) {
    fail("忙锁结束应绑 Mapbox moveend，不能只信 setTimeout");
  }
  {
    const lockBody = (map.match(/function beginCameraFit\(duration(?:,\s*opts)?\) \{[\s\S]*?\n  \}\n/) || [""])[0];
    const tmPart = lockBody.slice(lockBody.indexOf('provider === "tencent"'));
    if (!/tm\.on\("moveend", onTmEnd\)/.test(tmPart)) {
      fail("腾讯忙锁结束应听 moveend（与动画结束同时），不要用中途/停稳后都会触发的 idle");
    }
    if (/idle/.test(tmPart.replace(/\/\/[^\n]*/g, ""))) {
      fail("腾讯忙锁不应再绑 idle");
    }
    if (!/ms \+ 120/.test(lockBody)) fail("忙锁应保留 duration+120ms 超时兜底");
  }
  {
    const drawBody = (map.match(/function draw\(data, opts\) \{[\s\S]*?\n  \}\n/) || [""])[0];
    if (!drawBody) fail("找不到 draw");
    if (/clearOverlays\(\)|clearMarkers\(\)/.test(drawBody)) {
      fail("draw 不应整批清钉，应交给增量 paintMarkers");
    }
  }
  {
    const resetBody = (map.match(/if \(resetBtn\) \{[\s\S]*?refitCurrent\(\);[\s\S]*?\}\);[\s\S]*?\}/) || [""])[0];
    if (!/resetViewWillRefit\(\)/.test(resetBody) || !/if \(viewWillChange\) return;/.test(resetBody)) {
      fail("归位按钮应在年份/地点会变（切年 fit 或 restoreSavedCamera）时跳过 40ms refitCurrent");
    }
    if (resetBody.indexOf("resetViewWillRefit") > resetBody.indexOf('dispatchEvent(new CustomEvent("footprints:reset-view")')) {
      fail("应在派发 reset-view 之前判断年份/地点是否会变");
    }
  }
  if (!/essential:\s*true/.test(map) || !/fitBounds\([\s\S]{0,180}duration:\s*duration/.test(map)) {
    fail("年/总览 fitBounds 应传入 duration，Mapbox 加 essential: true");
  }
  if (!/function whenSheetSettled\(/.test(map) || !/applyData\(\{ fit: false \}\)/.test(map)) {
    fail("切年应先 applyData({fit:false})，等 sheet 落稳再 fitToPoints");
  }
  if (!/whenSheetSettled\(\)\.then\(/.test(map) || !/function scheduleLocate\(/.test(map)) {
    fail("定位飞入窄屏应等 sheet 落稳再 easeCameraTo");
  }
  if (!/sheetSettling/.test(map) || !/!sheetSettling/.test(map) || !/syncSheetOpenState/.test(map)) {
    fail("whenSheetSettled 应识别 sheet 已开（无打开动画）并立刻 resolve，不要固定空等");
  }
  if (/function markCameraAnimating\(/.test(map) || /cameraAnimTimer/.test(map)) {
    fail("markCameraAnimating / cameraAnimTimer 已无调用点，应删除");
  }
  if (!/function cancelPendingUserLocate\(/.test(map) || !/createGenerationGate/.test(map)) {
    fail("应有 cancelPendingUserLocate + createGenerationGate，作废进行中的定位");
  }
  if (!/cancelPendingUserLocate\(\)/.test(map) || !/resetCameraFitLock\(\)/.test(map)) {
    fail("归位点击应作废定位并 resetCameraFitLock");
  }
  // 归位按钮路径：先 cancel/reset 再 fit
  {
    const resetChunk = map.match(/if \(resetBtn\) \{[\s\S]*?refitCurrent\(\);[\s\S]*?\}\);[\s\S]*?\}/);
    if (!resetChunk) fail("找不到 resetBtn 点击处理");
    else {
      const body = resetChunk[0];
      if (!/cancelPendingUserLocate\(\)/.test(body)) fail("归位应调用 cancelPendingUserLocate");
      if (!/resetCameraFitLock\(\)/.test(body)) fail("归位应 resetCameraFitLock 再 fit 总览");
      if (body.indexOf("cancelPendingUserLocate") > body.indexOf("refitCurrent")) {
        fail("cancelPendingUserLocate 应在 refitCurrent 之前");
      }
    }
  }
  if (!/if \(yearChanged\) \{[\s\S]*?cancelPendingUserLocate\(\)/.test(map)) {
    fail("切年应作废进行中的定位");
  }
  if (!/function destroyMap\(\) \{[\s\S]*?cancelPendingUserLocate\(\)/.test(map)) {
    fail("销毁地图应作废进行中的定位");
  }
  if (!/function locatePlace\([\s\S]*?cancelPendingUserLocate\(\)/.test(map)) {
    fail("选地点飞入前应作废进行中的定位");
  }
  if (!/userLocateGate\.isCurrent\(token\)/.test(map) || !/flyToUserLocation/.test(map)) {
    fail("定位成功回调应校验 token，再决定是否 flyToUserLocation");
  }
  // 无 GUI：模拟「定位 pending → 归位 → 迟到成功」不得再 fly
  {
    const api = require(MAP_JS);
    if (!api || typeof api.createGenerationGate !== "function") {
      fail("模块应导出 createGenerationGate 供定位作废断言");
    } else {
      const gate = api.createGenerationGate();
      const token = gate.begin();
      let flew = false;
      function lateSuccess() {
        if (!gate.isCurrent(token)) return;
        flew = true;
      }
      gate.cancel(); // 归位作废
      lateSuccess();
      if (flew) fail("定位 pending 时归位后，迟到成功不得再 fly");
      if (gate.isCurrent(token)) fail("归位后旧定位 token 应失效");
      const token2 = gate.begin();
      lateSuccess(); // 仍用旧 token
      if (flew) fail("新定位开始后旧回调仍不得 fly");
      if (!gate.isCurrent(token2)) fail("新定位 token 应有效");
      // 用新 token 成功应允许
      (function (t) {
        if (!gate.isCurrent(t)) return;
        flew = true;
      })(token2);
      if (!flew) fail("当前有效 token 的成功回调应能 fly");
      pass("定位 pending → 归位 → 迟到成功不会 fly");
    }
  }

  if (!/if \(state.cameraFitting\) return/.test(map) || !/function paintMarkers\(/.test(map)) {
    fail("fit 期间 paintMarkers/replanPins 应直接返回");
  }
  if (!/function planItemKey\(/.test(map) || !/function updateMarkerEntry\(/.test(map)) {
    fail("paintMarkers 应按 plan signature 做增量，不要签名一变就 clearMarkers 全拆");
  }
  if (/map\.on\("render",\s*pinAnchorZ\)/.test(map)) {
    fail("Mapbox 选中锚点 z-index 不应每帧 render 写");
  }
  if (/fitBounds\([\s\S]{0,80}replanPins\(\)/.test(map)) {
    fail("fitBounds 刚启动时不应同步 replanPins，以免动画中拆钉重下图片");
  }
  if (!/state.mapIdleOnce/.test(map)) {
    fail("地图已就绪后切年不应再等 tilesloaded 才飞镜头");
  }
  pass("切年复用已加载图片，并把加载从地图动画里拆开");

  if (!/fp-map-settings-body/.test(partial)) {
    fail("设置面板应把选项放进可滚动的 body，与标题栏分开");
  }
  if (!/\.fp-map-settings-body[\s\S]{0,240}overflow:\s*auto/.test(scss)) {
    fail("设置选项区域应内部滚动，标题栏不要跟着滑走");
  }
  if (!/flex:\s*0 0 auto/.test(scss) || !/fp-map-settings-head[\s\S]{0,120}flex:\s*0 0 auto/.test(scss)) {
    fail("设置标题栏应 flex: 0 0 auto，避免被内容挤走");
  }
  if (/fp-map-settings:not\(\[hidden\]\)[\s\S]{0,80}display:\s*block/.test(scss)) {
    fail("窄屏设置面板打开时不能改回 display:block，否则选项无法滚动");
  }
  if (!/fp-map-settings:not\(\[hidden\]\)[\s\S]{0,120}display:\s*flex/.test(scss)) {
    fail("窄屏设置面板打开时应保持 display:flex，才能滚选项、钉标题");
  }
  if (!/data-fp-settings-open\] > \.fp-years[\s\S]{0,80}opacity:\s*0/.test(scss)) {
    fail("设置打开时应藏年份条，避免盖住设置标题");
  }
  if (!/z-index:\s*12/.test(scss)) {
    fail("窄屏设置面板 z-index 应高于年份条");
  }
  if (!/fp-sheet-dragging\]\) > \.fp-years[\s\S]{0,80}transition:\s*none/.test(scss)) {
    fail("下拉跟手时应关掉年份条 bottom 过渡");
  }
  pass("移动端设置标题栏固定，记录 sheet 下拉跟手关闭");

  // 城市数：总览/按年副标题
  if (!/panel_visits_cities/.test(fp) || !/function countCities\(/.test(fp)) {
    fail("面板副标题应支持城市数（countCities + panel_visits_cities）");
  }
  if (!/panelVisitsSub\(/.test(fp)) {
    fail("总览/按年副标题应走 panelVisitsSub");
  }
  const allJson = path.join(ROOT, "static", "data", "footprints", "all.json");
  if (fs.existsSync(allJson)) {
    const data = JSON.parse(fs.readFileSync(allJson, "utf8"));
    const visits = data.visits || [];
    function yearOf(v) {
      const start = v && v.when && v.when.start ? String(v.when.start) : "";
      return start ? parseInt(start.slice(0, 4), 10) : 0;
    }
    function citiesOf(list) {
      const seen = new Set();
      list.forEach((v) => {
        const r = v && v.region ? String(v.region).trim() : "";
        if (r) seen.add(r);
      });
      return seen.size;
    }
    function photoCount(list) {
      return list.filter((v) => v && v.photos && v.photos.length).length;
    }
    const allCities = citiesOf(visits);
    const allPhotos = photoCount(visits);
    if (allPhotos !== 21 || allCities !== 11) {
      fail("现行数据应为 21 次有图到访 · 11 座城市，实际 " + allPhotos + " · " + allCities);
    }
    const y2024 = visits.filter((v) => yearOf(v) === 2024);
    const y2025 = visits.filter((v) => yearOf(v) === 2025);
    if (photoCount(y2024) !== 18 || citiesOf(y2024) !== 9) {
      fail("2024 年应为 18 次有图 · 9 座城市");
    }
    if (photoCount(y2025) !== 3 || citiesOf(y2025) !== 3) {
      fail("2025 年应为 3 次有图 · 3 座城市（含铜仁）");
    }
    const tongren = visits.filter((v) => (v.region || "") === "铜仁市");
    if (!tongren.length || (tongren[0].photos || []).length) {
      fail("铜仁应为无图到访且计入城市数");
    }
  }
  const lazy = fs.readFileSync(path.join(ROOT, "layouts", "_partials", "footprints-lazy.html"), "utf8");
  const pageTpl = fs.readFileSync(path.join(ROOT, "layouts", "page", "footprints.html"), "utf8");
  const i18n = fs.readFileSync(path.join(ROOT, "i18n", "zh-cn.yaml"), "utf8");
  if (!/panel_visits_cities/.test(lazy) || !/panel_visits_cities/.test(i18n)) {
    fail("i18n 与 footprints-lazy 应注入 panel_visits_cities");
  }
  if (!/panel_visits_cities/.test(pageTpl) || !/cityCount/.test(pageTpl)) {
    fail("SSR footprints.html 应同步城市数副标题");
  }
  pass("总览/按年副标题含城市数，SSR 与 JS 计数约定一致");


  // A/B/C：钉面缩略、忙锁藏钉、overlay 尺寸缓存
  {
    const api = require(MAP_JS);
    if (!api || typeof api.pinCoverThumbUrl !== "function") {
      fail("应导出 pinCoverThumbUrl 供钉面缩略断言");
    } else {
      const src = "https://webpimg.viazure.cc/IMG_20240325_194842.jpg";
      const got = api.pinCoverThumbUrl(src);
      if (got !== src + "?width=128") fail("webpimg 钉面应加 ?width=128，实际 " + got);
      const webp = "https://webpimg.viazure.cc/a.webp";
      if (api.pinCoverThumbUrl(webp) !== webp + "?width=128") fail("webp 钉面也应加 ?width=128");
      if (api.pinCoverThumbUrl(src + "?width=64") !== src + "?width=64") {
        fail("已有 width 的地址不应再叠一层");
      }
      if (api.pinCoverThumbUrl("/images/footprints/sample-green.jpg") !== "/images/footprints/sample-green.jpg") {
        fail("站内相对图不应改写");
      }
      if (api.pinCoverThumbUrl("https://example.com/a.jpg") !== "https://example.com/a.jpg") {
        fail("非 webpimg 域名不应改写");
      }
      if (api.pinCoverThumbUrl("http://webpimg.viazure.cc/a.jpg") !== "http://webpimg.viazure.cc/a.jpg") {
        fail("非 https 不应改写");
      }
      pass("钉面封面只给 https://webpimg.viazure.cc 加 ?width=128");
    }
  }
  if (!/function pinImageEl\(url\) \{[\s\S]*?pinCoverThumbUrl\(url\)/.test(map)) {
    fail("钉面 pinImageEl 应走 pinCoverThumbUrl");
  }
  if (!/data-fp-full-src/.test(map) || !/addEventListener\("error", img\._fpThumbFallback\)/.test(map)) {
    fail("缩略失败应回退原图");
  }
  if (/fp-shot[\s\S]{0,80}pinCoverThumbUrl/.test(fp)) {
    fail("列表缩略图不应改走钉面缩略，灯箱读的是列表 img src");
  }
  if (!/fp-map--camera-fit/.test(map) || !/function setCameraFitPinHidden\(/.test(map)) {
    fail("相机忙锁应切换钉层隐藏类 fp-map--camera-fit");
  }
  {
    const beginBody = (map.match(/function beginCameraFit\(duration(?:,\s*opts)?\) \{[\s\S]*?\n  \}\n/) || [""])[0];
    const endBody = (map.match(/function endCameraFit\(\) \{[\s\S]*?\n  \}\n/) || [""])[0];
    if (!beginBody) fail("找不到 beginCameraFit");
    if (!/opts\.hidePins|hidePins/.test(beginBody)) fail("beginCameraFit 应按 opts.hidePins 决定是否藏钉");
    if (!/if \(hidePins\) \{[\s\S]*setCameraFitPinHidden\(true\)/.test(beginBody)) {
      fail("beginCameraFit 仅 hidePins 时才藏钉，不要无条件藏");
    }
    if (!/clearCameraFitTimers\(\)/.test(beginBody)) {
      fail("beginCameraFit 应 clearCameraFitTimers，不要 resetCameraFitLock（避免预约显钉被立刻取消）");
    }
    if (!/carryHidden/.test(beginBody) || !/cameraFitHidePins = carryHidden/.test(beginBody)) {
      fail("hidePins 段后立刻 easeCameraTo 应承接 carryHidden，结束时才能显钉");
    }
    if (!/wasHidden/.test(endBody) || !/if \(wasHidden\) setCameraFitPinHidden\(false\)/.test(endBody)) {
      fail("endCameraFit 仅本段藏过钉才恢复钉层，避免 restore 淡入");
    }
    if (!/replanPins\(\);[\s\S]*wasHidden/.test(endBody)) {
      fail("endCameraFit 应在 replanPins 之后再恢复钉层，避免闪两下");
    }
    if (!/function clearCameraFitTimers\(/.test(map) || !/function resetCameraFitLock\(/.test(map)) {
      fail("应同时有 clearCameraFitTimers 与 resetCameraFitLock");
    }
  }
  {
    const easeBody = (map.match(/function easeCameraTo\([\s\S]*?\n  \}\n/) || [""])[0];
    if (!easeBody) fail("找不到 easeCameraTo");
    if (/hidePins\s*:\s*true/.test(easeBody)) fail("easeCameraTo（含 restoreSavedCamera）不应藏钉");
    if (!/beginCameraFit\(duration \|\| 0\)/.test(easeBody)) {
      fail("easeCameraTo 仍应走 beginCameraFit 忙锁，只是默认不藏钉");
    }
    const fitBody = (map.match(/function fitToPoints\([\s\S]*?\n  \}\n/) || [""])[0];
    if (!fitBody) fail("找不到 fitToPoints");
    if (!/beginCameraFit\(duration, \{ hidePins: true \}\)/.test(fitBody)) {
      fail("fitToPoints 仍应 hidePins: true");
    }
    const expandBody = (map.match(/function expandClusterView\([\s\S]*?\n  \}\n/) || [""])[0];
    if (!expandBody) fail("找不到 expandClusterView");
    if (!/beginCameraFit\(duration, \{ hidePins: true \}\)/.test(expandBody)) {
      fail("摊开聚合 fit 仍应 hidePins: true");
    }
    if ((expandBody.match(/easeCameraTo\(/g) || []).length < 2) {
      fail("摊开聚合腾讯/Mapbox 补缩放都应走 easeCameraTo，以便承接 hidePins");
    }
    if (/once\("moveend", ensureZoom\)/.test(expandBody)) {
      fail("Mapbox 补缩放不要单独绑 moveend ensureZoom，应与腾讯一样 timeout + easeCameraTo");
    }
  }
  if (!/\.fp-map\.fp-map--camera-fit \.fp-pin-wrap[\s\S]{0,120}opacity:\s*0/.test(scss)) {
    fail("忙锁期间钉层应为 opacity 0");
  }
  if (!/transition:\s*opacity 100ms/.test(scss)) {
    fail("钉层淡入应为约 100ms 的 opacity 过渡");
  }
  if (!/prefers-reduced-motion:\s*reduce[\s\S]{0,180}\.fp-map \.fp-pin-wrap[\s\S]{0,80}transition:\s*none/.test(scss)) {
    fail("prefers-reduced-motion 时钉层不要淡入动画");
  }
  {
    const upd = stripComments((map.match(/FpPinOverlay\.prototype\.updateDOM = function \(\) \{[\s\S]*?\n    \};/) || [""])[0]);
    if (!upd) fail("找不到 FpPinOverlay.updateDOM");
    const reads = upd.match(/offsetWidth|offsetHeight/g) || [];
    if (!/_fpSizeDirty/.test(upd) || !/_fpSizeW/.test(upd)) {
      fail("updateDOM 应缓存宽高，尺寸变化时再量");
    }
    if (reads.length < 2) fail("updateDOM 仍应在脏时读取 offsetWidth/offsetHeight");
    // 缓存命中路径不应无条件每帧量：测量应包在 dirty 判断里
    const dirtyAt = upd.indexOf("_fpSizeDirty");
    const measureAt = upd.indexOf("offsetWidth");
    if (dirtyAt < 0 || measureAt < 0 || dirtyAt > measureAt) {
      fail("offsetWidth 应位于尺寸脏检查之后");
    }
  }
  if (!/ResizeObserver/.test(map) || !/function markOverlaySizesDirty\(/.test(map)) {
    fail("overlay 尺寸缓存应在元素尺寸变化或窗口 resize 时失效");
  }
  pass("忙锁藏钉、停稳淡入，腾讯 overlay 宽高已缓存");

  if (failed) {
    console.error("map adapter tests FAILED (" + failed + ")");
    process.exit(1);
  }
  console.log("ALL PASS — 地图适配层守住了坐标系、额度、手势、深色、选路与降级约定");
}

main();
