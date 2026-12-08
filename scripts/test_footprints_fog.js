#!/usr/bin/env node
/**
 * 市界迷雾纯函数测试（不需要浏览器）。
 * 用法：node scripts/test_footprints_fog.js
 */
"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const FOG_JS = path.join(ROOT, "assets", "js", "footprints-fog.js");
const CITIES = path.join(ROOT, "static", "footprints", "cities.json");

let failed = 0;
function fail(msg) {
  console.error("FAIL:", msg);
  failed += 1;
}
function pass(msg) {
  console.log("PASS:", msg);
}

function square(west, south, east, north) {
  return [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
    [west, south],
  ];
}

function main() {
  if (!fs.existsSync(FOG_JS)) {
    fail("缺少 footprints-fog.js");
    process.exit(1);
  }
  const fog = require(FOG_JS);

  if (!fog.FOG || fog.FOG.opacity !== 0.22 || fog.FOG.first !== 0.6) {
    fail("FOG 常量应对齐 hyoban（opacity 0.22 / first 0.6）");
  } else {
    pass("FOG 常量对齐 hyoban");
  }

  const o0 = fog.fogOpacity(0);
  const o1 = fog.fogOpacity(1);
  const o20 = fog.fogOpacity(20);
  if (Math.abs(o0 - 0.22) > 1e-9) fail("未去过应为 0.22，实际 " + o0);
  if (Math.abs(o1 - 0.22 * 0.6) > 1e-9) fail("去过 1 次应为 0.132，实际 " + o1);
  if (Math.abs(o20) > 1e-9) fail("约 20 次应接近 0，实际 " + o20);
  else pass("透明度：未去 0.22 / 一次 0.132 / 二十次 0");

  const regions = {
    features: [
      {
        geometry: { coordinates: [square(0, 0, 10, 10), square(4, 4, 6, 6)], type: "Polygon" },
        properties: { id: "320100", name: "南京市" },
      },
      {
        geometry: {
          coordinates: [[square(10, 0, 20, 10)], [square(30, 0, 31, 1)]],
          type: "MultiPolygon",
        },
        properties: { id: "320200", name: "无锡市" },
      },
      {
        geometry: { coordinates: [square(0, 10, 10, 20)], type: "Polygon" },
        properties: { id: "340100", name: "合肥市" },
      },
      {
        geometry: {
          coordinates: [[square(-180, -85, 180, 85), square(0, 0, 31, 20).slice().reverse()]],
          type: "MultiPolygon",
        },
        properties: { fogged: true, id: "outside", name: "" },
      },
    ],
  };

  const empty = fog.buildFogOfWar(regions, []);
  if (empty.cities !== 0 || empty.lit.length !== 0) fail("空地点不应点亮");
  else pass("空地点不点亮");

  const lit = fog.buildFogOfWar(regions, [
    { latitude: 2, longitude: 2 },
    [3, 3],
    [30.5, 0.5],
  ]);
  if (lit.cities !== 2 || lit.lit.join(",") !== "320100,320200" || lit.provinces !== 1) {
    fail("点在面判定异常：" + JSON.stringify(lit));
  } else {
    pass("点在面点亮城市并按省计数");
  }

  const weighted = fog.buildFogOfWar(regions, [
    { lat: 2, lng: 2, weight: 3 },
    { lat: 8, lng: 8, weight: 4 },
    [12, 2],
  ]);
  if (weighted.weights["320100"] !== 7 || weighted.weights["320200"] !== 1) {
    fail("权重累加异常：" + JSON.stringify(weighted.weights));
  } else {
    pass("权重按 place.weight 累加");
  }

  const coast = fog.buildFogOfWar(regions, [[-0.05, 3]]);
  if (coast.lit.join(",") !== "320100") fail("海边吸附失败：" + JSON.stringify(coast));
  else pass("海边约 10km 吸附");

  const hole = fog.buildFogOfWar(regions, [
    [5, 5],
    [50, 50],
  ]);
  if (hole.lit.length !== 0) fail("洞内/远处不应点亮");
  else pass("洞内与远处不点亮");

  const annotated = fog.featuresWithOpacity(regions, lit);
  const nanjing = annotated.find((f) => f.properties.id === "320100");
  const hefei = annotated.find((f) => f.properties.id === "340100");
  const outside = annotated.find((f) => f.properties.fogged);
  if (!nanjing || Math.abs(nanjing.properties.fogOpacity - fog.fogOpacity(2)) > 1e-9) {
    fail("已点亮城市透明度不对");
  } else if (!hefei || hefei.properties.fogOpacity !== fog.FOG.opacity) {
    fail("未点亮城市应为满雾");
  } else if (!outside || outside.properties.fogOpacity !== fog.FOG.opacity) {
    fail("outside 应为满雾");
  } else {
    pass("featuresWithOpacity 标注正确");
  }

  // 斜黑带回归：世界外环 ±180 挖洞会在 (180,85)→台湾洞 拉 Steiner bridge
  const badWorld = {
    type: "Polygon",
    coordinates: [
      [
        [-180, -85],
        [180, -85],
        [180, 85],
        [-180, 85],
        [-180, -85],
      ],
      [
        [120, 20],
        [120, 30],
        [130, 30],
        [130, 20],
        [120, 20],
      ].reverse(),
    ],
  };
  if (!fog.hasAntimeridianSpan(badWorld)) fail("应检出跨日界线长边");
  else pass("hasAntimeridianSpan 检出 ±180 外环");
  const fixed = fog.normalizeFogMaskGeometry(badWorld);
  if (fog.hasAntimeridianSpan(fixed)) fail("normalize 后仍有跨日界线长边");
  else if (!fixed || (fixed.type !== "MultiPolygon" && fixed.type !== "Polygon")) {
    fail("normalize 应返回 Polygon/MultiPolygon");
  } else {
    const parts = fixed.type === "Polygon" ? [fixed.coordinates] : fixed.coordinates;
    const withHoles = parts.filter((p) => p.length > 1);
    const frames = parts.filter((p) => p.length === 1);
    if (withHoles.length !== 1 || frames.length < 1) {
      fail("normalize 应为无洞外框 + 一个带洞中心，实际 holes=" + withHoles.length + " frames=" + frames.length);
    } else pass("normalizeFogMaskGeometry 拆成外框+紧 bbox 带洞");
  }

  if (fs.existsSync(CITIES)) {
    const zlib = require("zlib");
    const buf = fs.readFileSync(CITIES);
    const cities = JSON.parse(buf.toString("utf8"));
    const n = (cities.features || []).filter((f) => !f.properties.fogged).length;
    const outside = (cities.features || []).filter((f) => f.properties.fogged).length;
    if (n < 300) fail("cities.json 城市过少：" + n);
    else pass("cities.json 含 " + n + " 座城市区划");
    if (outside !== 1) fail("outside 应合并为 1 个面，实际 " + outside);
    else pass("outside 已合并为 1 个面");
    const fogged = (cities.features || []).find((f) => f.properties && f.properties.fogged);
    if (!fogged || fog.hasAntimeridianSpan(fogged.geometry)) {
      fail("cities.json fogged 不得含跨日界线长边（斜黑带）");
    } else pass("cities.json fogged 无跨日界线长边");
    if (buf.length > 1200 * 1024) fail("cities.json 原始体积过大：" + buf.length);
    const gz = zlib.gzipSync(buf, { level: 9 });
    if (gz.length > 400 * 1024) fail("cities.json gzip 过大：" + gz.length);
    else pass("cities.json 体积 raw=" + buf.length + " gzip9=" + gz.length);
    const real = fog.buildFogOfWar(cities, [
      { lng: 104.184982, lat: 30.643808, weight: 1 },
      { lng: 112.97091, lat: 28.193856, weight: 1 },
    ]);
    if (real.cities < 2) fail("真实 cities.json 未点亮成都/长沙：" + JSON.stringify(real));
    else pass("真实 cities.json 可点亮成都与长沙（" + real.lit.join(",") + "）");
  } else {
    fail("缺少 static/footprints/cities.json（先跑 generate_city_boundaries.mjs）");
  }

  if (failed) {
    console.error("fog tests FAILED:", failed);
    process.exit(1);
  }
  console.log("fog tests OK");
}

main();
