#!/usr/bin/env node
/**
 * 足迹地图适配层的静态断言（不是浏览器测试）。
 *
 * 它守的是几条容易在后续改动里被破坏的约定：
 *   1) 坐标只在 gcj02.js 里转，适配层不自己算偏移
 *   2) 不调用 PlaceSearch / Geocoder（搜索额度只有 5000 次/月）
 *   3) scrollWheel 恒为 false；触摸端默认 dragEnable=false，靠 pill 开
 *   4) 深色用 amap://styles/dark，html.dark 与系统暗色都切，切主题只改 style
 *   5) 失败/无 Key 走一行「地图加载失败，重试」，不留空高
 *   6) 不把 Key 写死在代码里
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

function main() {
  const map = read(MAP_JS, "footprints-map.js");
  const partial = read(PARTIAL, "footprint-map.html");

  if (!map || !partial) {
    console.error("map adapter tests FAILED");
    process.exit(1);
  }

  // 1. 坐标转换只走 gcj02.js
  if (!/window\.FootprintsGcj/.test(map)) fail("适配层没有使用 window.FootprintsGcj");
  if (!/gcj\.fromPublicLocation\(/.test(map)) fail("点位没有经过 fromPublicLocation");
  if (!/gcj\.convertGeoJson\(/.test(map)) fail("边界没有经过 convertGeoJson");
  // 适配层里不应出现自己写的加偏常数
  if (/6378245|0\.0066934/.test(map)) fail("适配层里出现了椭球常数，加偏应在 gcj02.js 内");
  pass("坐标转换只在 gcj02.js，适配层只调用纯函数");

  // 2. 不调搜索/地理编码（注释里提到这些名字是允许的，只看代码）
  const codeOnly = map
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
  const forbidden = ["PlaceSearch", "Geocoder", "AMap.AutoComplete", "DistrictLayer"];
  for (const name of forbidden) {
    if (codeOnly.includes(name)) fail("代码里出现了不允许的接口：" + name);
  }
  pass("代码里不调用 PlaceSearch / Geocoder / DistrictLayer");

  // 3. 手势策略
  if (!/scrollWheel:\s*false/.test(map)) fail("scrollWheel 必须为 false（不能劫持页面滚动）");
  if (!/dragEnable:\s*!touch/.test(map)) fail("触摸端应默认 dragEnable=false，桌面可拖");
  if (!/matchMedia\("\(hover: none\) and \(pointer: coarse\)"\)/.test(map)) {
    fail("缺少触摸端判定（hover:none + pointer:coarse）");
  }
  if (!/data-text-drag/.test(partial) || !/data-text-lock/.test(partial)) {
    fail("拖动 pill 的两套文案没有接到模板");
  }
  pass("scrollWheel=false；触摸端默认锁拖动，靠 pill 切换");

  // 4. 深色路径
  if (!/amap:\/\/styles\/dark/.test(partial)) fail("模板没有默认深色样式 amap://styles/dark");
  if (!/classList\.contains\("dark"\)/.test(map)) fail("没有读 html.dark");
  if (!/prefers-color-scheme: dark/.test(map)) fail("没有覆盖系统暗色");
  if (!/setMapStyle/.test(map)) fail("切主题应只 setMapStyle，不重挂地图");
  if (/new\s+AMap\.Map\([^)]*\)[\s\S]{0,80}remove\(\)/.test(map)) {
    fail("切主题看起来会卸载地图（会闪白）");
  }
  pass("深色走 amap://styles/dark，两种切换路径都覆盖且只改 style");

  // 5. 失败降级
  if (!/data-fp-map-state", "failed"/.test(map)) fail("没有把容器标成 failed 态");
  if (!/data-fp-map-state="failed"/.test(partial)) {
    fail("无 Key 时模板没有直接输出 failed 态（会留空框）");
  }
  if (!/data-fp-map-fail/.test(partial)) fail("模板缺少失败文案节点");
  if (!/data-fp-map-retry/.test(partial)) fail("模板缺少重试按钮");
  if (!/IntersectionObserver/.test(map)) fail("地图脚本应懒加载，别阻塞首屏");
  pass("无 Key / 加载失败都是一行可重试的失败态，且有懒加载");

  // 6. Key 不写死
  const literalKey = map.match(/key\s*=\s*"([A-Za-z0-9]{16,})"/);
  if (literalKey) fail("适配层疑似写死了 Key：" + literalKey[1].slice(0, 6) + "…");
  if (!/data-key=/.test(partial)) fail("Key 应由模板从环境变量注入");
  pass("Key 只从模板注入的环境变量来");

  // 7. 语法检查
  try {
    new vm.Script(map, { filename: "footprints-map.js" });
    pass("footprints-map.js 语法可解析");
  } catch (e) {
    fail("footprints-map.js 语法错误：" + e.message);
  }

  // 8. 切年事件与首屏分片
  if (!/footprints:year-loaded/.test(map)) fail("没有监听 footprints:year-loaded，切年地图不会联动");
  if (!/loadInitialShard/.test(map)) fail("首屏没有自取默认年份分片（SSR 不派发事件）");
  pass("切年联动与首屏分片都接上了");

  if (failed) {
    console.error("map adapter tests FAILED (" + failed + ")");
    process.exit(1);
  }
  console.log("ALL PASS — 地图适配层守住了坐标、额度、手势、深色与降级约定");
}

main();
