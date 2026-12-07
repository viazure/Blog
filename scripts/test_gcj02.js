#!/usr/bin/env node
/**
 * WGS84 ↔ GCJ-02 转换回归测试（纯函数，不需要浏览器）。
 *
 * 断言的是「量级与方向正确」而不是某个魔数：加偏在国内应是百米级、
 * 境外原样返回、边界数据整体按同一套公式平移。
 *
 * 用法：node scripts/test_gcj02.js
 */
"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const SRC = path.join(ROOT, "assets", "js", "gcj02.js");

let failed = 0;

function fail(msg) {
  console.error("FAIL:", msg);
  failed += 1;
}

function pass(msg) {
  console.log("PASS:", msg);
}

function load() {
  if (!fs.existsSync(SRC)) {
    fail("缺少 " + SRC);
    return null;
  }
  delete require.cache[require.resolve(SRC)];
  return require(SRC);
}

/** 两点间近似距离（米），用于断言偏移量级。 */
function meters(lng1, lat1, lng2, lat2) {
  const R = 6371000;
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLng = (lng2 - lng1) * rad;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

function main() {
  const gcj = load();
  if (!gcj) {
    console.error("gcj02 module missing");
    process.exit(1);
  }

  // 1. 北京天安门附近：WGS84 → GCJ-02 的加偏在百米级。
  const tiananmen = { lng: 116.3912757, lat: 39.906217 };
  const beijing = gcj.wgs84ToGcj02(tiananmen.lng, tiananmen.lat);
  const offset = meters(tiananmen.lng, tiananmen.lat, beijing.lng, beijing.lat);
  if (!(offset > 100 && offset < 800)) {
    fail("天安门加偏量级异常：" + offset.toFixed(1) + "m（应在 100–800m）");
  } else {
    pass("天安门加偏 " + offset.toFixed(1) + "m（百米级）");
  }

  // 2. 加偏方向：国内经度普遍西移或东移，但绝不应该「零偏移」。
  if (Math.abs(beijing.lng - tiananmen.lng) < 1e-6 && Math.abs(beijing.lat - tiananmen.lat) < 1e-6) {
    fail("国内坐标没有被加偏");
  } else {
    pass("国内坐标确实发生了偏移");
  }

  // 3. 境外原样返回（东京）。
  const tokyo = gcj.wgs84ToGcj02(139.767, 35.681);
  if (tokyo.lng !== 139.767 || tokyo.lat !== 35.681) {
    fail("境外坐标不应加偏，实际 " + JSON.stringify(tokyo));
  } else {
    pass("境外坐标原样返回");
  }

  // 4. 国境判定。
  if (!gcj.outOfChina(139.767, 35.681)) fail("东京应判为境外");
  if (gcj.outOfChina(116.39, 39.9)) fail("北京应判为境内");
  pass("国境判定正确");

  // 5. fromPublicLocation：缺 crs 或非 WGS84 一律拒绝（不上图）。
  if (gcj.fromPublicLocation({ lat: 39.9, lng: 116.39 }) !== null) {
    fail("缺 crs 的坐标不应被转换");
  }
  if (gcj.fromPublicLocation({ lat: 39.9, lng: 116.39, crs: "GCJ02" }) !== null) {
    fail("非 WGS84 的坐标不应被转换");
  }
  const ok = gcj.fromPublicLocation({ lat: 39.906217, lng: 116.3912757, crs: "WGS84" });
  if (!ok || Math.abs(ok.lng - beijing.lng) > 1e-12 || Math.abs(ok.lat - beijing.lat) > 1e-12) {
    fail("fromPublicLocation 结果应与 wgs84ToGcj02 一致");
  }
  pass("fromPublicLocation 只接受显式 WGS84，结果与主函数一致");

  // 6. 幂等性检查的反面：把 GCJ-02 再当 WGS84 转一次会继续偏移（说明不能重复转）。
  const twice = gcj.wgs84ToGcj02(beijing.lng, beijing.lat);
  if (meters(beijing.lng, beijing.lat, twice.lng, twice.lat) < 10) {
    fail("二次转换没有产生偏移，说明测试没有区分度");
  } else {
    pass("二次转换会继续偏移（提醒不要在多层重复加偏）");
  }

  // 7. GeoJSON：整体平移，点数与结构不变。
  const geojson = {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: { code: "CN-42" },
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [116.39, 39.9],
              [116.4, 39.9],
              [116.4, 39.91],
              [116.39, 39.9],
            ],
          ],
        },
      },
    ],
  };
  const converted = gcj.convertGeoJson(geojson);
  const ring = converted.features[0].geometry.coordinates[0];
  if (ring.length !== 4) fail("GeoJSON 点数变了：" + ring.length);
  const shifted = meters(116.39, 39.9, ring[0][0], ring[0][1]);
  if (!(shifted > 100 && shifted < 800)) fail("GeoJSON 首点未按同一公式平移：" + shifted.toFixed(1));
  if (!converted.features[0].properties || converted.features[0].properties.code !== "CN-42") {
    fail("GeoJSON properties 丢了");
  }
  pass("GeoJSON 整体转换保留结构与属性");

  // 8. 非法输入不抛异常。
  const bad = gcj.wgs84ToGcj02("x", "y");
  if (!Number.isNaN(bad.lng)) fail("非法输入应原样返回 NaN 而不是抛错");
  pass("非法输入不抛异常");


  // 反变换：GCJ → WGS 再加偏应回到附近（米级）。
  if (typeof gcj.gcj02ToWgs84 !== "function") {
    fail("缺少 gcj02ToWgs84");
  } else {
    const back = gcj.gcj02ToWgs84(beijing.lng, beijing.lat);
    const err = meters(tiananmen.lng, tiananmen.lat, back.lng, back.lat);
    if (!(err < 2)) fail("反变换误差过大：" + err.toFixed(3) + "m");
    else pass("GCJ→WGS 反变换误差 " + err.toFixed(3) + "m");
    const tokyoBack = gcj.gcj02ToWgs84(139.767, 35.681);
    if (tokyoBack.lng !== 139.767 || tokyoBack.lat !== 35.681) fail("境外反变换应原样返回");
    else pass("境外反变换原样返回");
  }

  if (failed) {
    console.error("gcj02 tests FAILED (" + failed + ")");
    process.exit(1);
  }
  console.log("ALL PASS — WGS84→GCJ-02 只在 gcj02.js 里做一次");
}

main();
