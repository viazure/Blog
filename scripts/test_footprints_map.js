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

  if (!map || !partial || !scss) {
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

  // 4. 手势策略
  if (!/scrollable:\s*false/.test(map)) fail("腾讯 scrollable 必须为 false（不能劫持页面滚动）");
  if (!/scrollZoom:\s*false/.test(map)) fail("Mapbox scrollZoom 必须为 false");
  if (!/draggable:\s*!touch/.test(map)) fail("腾讯触摸端应默认不可拖，桌面可拖");
  if (!/dragPan:\s*!touch/.test(map)) fail("Mapbox 触摸端应默认锁拖动");
  if (!/matchMedia\("\(hover: none\) and \(pointer: coarse\)"\)/.test(map)) {
    fail("缺少触摸端判定（hover:none + pointer:coarse）");
  }
  if (!/data-text-drag/.test(partial) || !/data-text-lock/.test(partial)) {
    fail("拖动 pill 的两套文案没有接到模板");
  }
  if (!/setDraggable\(on\)/.test(map) || !/dragPan\.enable\(\)/.test(map)) {
    fail("pill 应能同时切换两家的拖动手势");
  }
  // 锁拖动时画布 pointer-events:none，否则腾讯仍吞掉纵向滑动，手机端页面像锁死。
  if (!/syncMapDragAttr/.test(map) || !/data-fp-map-drag/.test(map)) {
    fail("触摸端应同步 data-fp-map-drag，供 CSS 放行页面滚动");
  }
  if (!/data-fp-map-drag="off"[\s\S]*pointer-events:\s*none/.test(scss) &&
      !/\[data-fp-map-drag="off"\][\s\S]*pointer-events:\s*none/.test(scss)) {
    fail("_footprints.scss 应在 drag=off 时让画布 pointer-events:none");
  }
  pass("滚动不劫持页面；触摸端默认锁拖动，靠 pill 切换（两家都覆盖）");

  // 5. 深色路径
  if (!/"DARK"/.test(map)) fail("腾讯深色应使用内置主题 DARK");
  if (!/setMapStyleId\(/.test(map)) fail("切主题应调用 setMapStyleId，不重挂地图");
  if (!/mapStyleId:/.test(map)) fail("创建腾讯地图时应带上 mapStyleId");
  if (!/setStyle\(isDark\(\)/.test(map)) fail("Mapbox 切主题应 setStyle");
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
  if (!/setListOpen\(/.test(map) || !/data-fp-list-open/.test(map)) {
    fail("适配层应能开关右侧列表并触发 resize/重 fit");
  }
  pass("无 Key / 加载失败走中央可重试失败态；有加载态、懒加载、缩放与列表开合");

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
      { diameter: 62 }
    );
    if (far.length !== 2) fail("圆心间距大于直径时不应聚合，应得 2 枚");
    if (far.some((p) => p.type === "cluster")) fail("远距点不应出现 cluster");
    const types = far.map((p) => p.type).sort().join(",");
    if (types !== "photo,tear") fail("应区分 photo 与 tear，实际：" + types);
    if (plan.planPinAction(far.find((p) => p.type === "photo")).action !== "lightbox") {
      fail("照片钉点击应开灯箱");
    }
    if (plan.planPinAction(far.find((p) => p.type === "tear")).action !== "select") {
      fail("无照片水滴钉应选中最近到访，不再靠气泡做主路径");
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
    const clustered = plan.planMarkers(packed, { diameter: 62 });
    if (clustered.length !== 1 || clustered[0].type !== "cluster") {
      fail("半直径内超过 3 处应收成一枚 cluster");
    }
    if (plan.planPinAction(clustered[0]).action !== "cluster") {
      fail("聚合钉点击动作应为 cluster");
    }

    const trio = packed.slice(0, 3);
    const fanned = plan.planMarkers(trio, { diameter: 62, fanPx: 5 });
    if (fanned.length !== 3) fail("半直径内 2–3 点应扇形错位保留多枚，不得过早 cluster");
    if (!fanned.some((p) => p.offsetX || p.offsetY)) fail("扇形错位应带非零 offset");
    pass("照片钉 / 水滴钉 / 扇形 / 聚合规划与点击分流正确");
  }

  if (!/FootprintsMapPlan/.test(map)) fail("适配层应使用 FootprintsMapPlan");
  if (!/fp-pin--photo/.test(map)) fail("应渲染圆形照片钉 class");
  if (!/SiteLightbox/.test(map)) fail("照片钉应走 SiteLightbox 公开入口");
  if (!/openVisitLightbox/.test(map) && !/SiteLightbox\.open/.test(map)) {
    fail("照片钉应打开灯箱");
  }
  // 照片钉不得再弹「在列表中查看」气泡：lightbox 动作里应 closeInfo，且 planPinAction(photo)≠info
  if (!/action === "lightbox"[\s\S]{0,120}closeInfo\(/.test(map)) {
    fail("开灯箱前应关掉气泡，避免照片钉再挡一层 InfoWindow");
  }
  pass("适配层接上照片钉 DOM、灯箱入口与规划模块");

  // 14. 点记录定位：舒适视野、缩放目标、腾讯真实 easeTo 签名、减少动效
  if (planSrc) {
    const planLocate = require(planPath);
    if (planLocate.locateTargetZoom(5) !== 10) fail("过远时应拉到 placeZoom 10，不硬推 12");
    if (planLocate.locateTargetZoom(11) !== 11) fail("已在 ≥10 时应保持当前缩放");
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

  if (failed) {
    console.error("map adapter tests FAILED (" + failed + ")");
    process.exit(1);
  }
  console.log("ALL PASS — 地图适配层守住了坐标系、额度、手势、深色、选路与降级约定");
}

main();
