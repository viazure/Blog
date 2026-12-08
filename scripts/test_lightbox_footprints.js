#!/usr/bin/env node
/**
 * 灯箱足迹扩展的静态断言：认 .fp-shot、不放宽成 .page-content img、公开入口、同行切换。
 */
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const LB = path.join(ROOT, "assets", "js", "lightbox-init.js");
const MAP = path.join(ROOT, "assets", "js", "footprints-map.js");
const FP = path.join(ROOT, "assets", "js", "footprints.js");
const VISIT_ROW = path.join(ROOT, "layouts", "_partials", "footprints-visit-row.html");

let failed = 0;
function fail(msg) {
  console.error("FAIL:", msg);
  failed += 1;
}
function pass(msg) {
  console.log("PASS:", msg);
}

function main() {
  const src = fs.readFileSync(LB, "utf8");
  try {
    new vm.Script(src, { filename: "lightbox-init.js" });
    pass("lightbox-init.js 语法可解析");
  } catch (e) {
    fail("lightbox-init.js 语法错误：" + e.message);
  }

  if (!/FP_SHOT_SELECTOR\s*=\s*"\.fp-shot"/.test(src)) {
    fail("应明确认 .fp-shot，不要只靠宽选择器");
  }
  if (/querySelectorAll\(\s*["']\.page-content img["']/.test(src)) {
    fail("不得放宽成泛用 .page-content img（会收进地图控件/装饰图）");
  }
  if (!/CONTENT_SELECTOR\s*=\s*"article \.page-content"/.test(src)) {
    fail("文章页选择器应保持 article .page-content");
  }
  if (!/closest\("\.fp-row"\)/.test(src)) {
    fail(".fp-shot 图集应限制在同一 .fp-row（一条到访）");
  }
  if (!/window\.SiteLightbox\s*=/.test(src)) {
    fail("应导出 window.SiteLightbox 公开入口供地图打开");
  }
  if (/footprints:year-loaded/.test(src)) {
    fail("不应再监听 footprints:year-loaded（年份条已撤）");
  }
  // 子路径也算足迹页：/^\/footprints(\/|$)/
  if (!/footprints\(\\\/\|\$\)/.test(src)) {
    fail("popstate 正则应覆盖 /footprints/ 子路径");
  }
  if (!/returnFocus/.test(src)) {
    fail("关闭后应能把焦点交回缩略图/行");
  }
  pass("灯箱认 .fp-shot、按到访行切换、公开入口都在");

  // 实况播放与清理断言
  if (!/data-lightbox-video/.test(src)) {
    fail("灯箱应支持从 DOM 读取 data-lightbox-video");
  }
  if (!/item\.video/.test(src)) {
    fail("灯箱 normalizeItems 应支持对象的 video 字段");
  }
  if (!/lb-live/.test(src) || !/播放实况/.test(src)) {
    fail("灯箱工具条应包含播放实况按钮 .lb-live");
  }
  if (!/video\.muted\s*=\s*true/.test(src) || !/video\.volume\s*=\s*0/.test(src)) {
    fail("实况视频必须强制静音播放");
  }
  if (!/video\.playsInline\s*=\s*true/.test(src)) {
    fail("实况视频必须设置 playsInline");
  }
  if (!/removeAttribute\(\s*["']src["']\s*\)/.test(src) || !/stopLive\(\)/.test(src)) {
    fail("停止实况时必须暂停并卸载 video src");
  }
  if (!/footprints:state-change/.test(src) || !/lastFpFilterKey/.test(src)) {
    fail("足迹年/地点筛选变化时应关掉灯箱，且需去重避免 openLightbox 竞态");
  }
  pass("灯箱支持实况静音播放并在切图/关闭/筛选变化时清理");

  const mapSrc = fs.readFileSync(MAP, "utf8");
  if (!/function lightboxItemsForVisit[\s\S]*?p\.video/.test(mapSrc)) {
    fail("footprints-map.js 的 lightboxItemsForVisit 应透传 p.video");
  }
  const fpSrc = fs.readFileSync(FP, "utf8");
  if (!/data-lightbox-video/.test(fpSrc)) {
    fail("footprints.js 的 renderVisit 应输出 data-lightbox-video");
  }
  const rowTpl = fs.readFileSync(VISIT_ROW, "utf8");
  if (!/data-lightbox-video/.test(rowTpl)) {
    fail("footprints-visit-row.html 应输出 data-lightbox-video");
  }
  pass("足迹 SSR 模板、JS 列表与地图入口均已接通 video");

  if (failed) {
    console.error("lightbox footprints tests FAILED (" + failed + ")");
    process.exit(1);
  }
  console.log("ALL PASS — 灯箱足迹扩展守住了选择器与公开入口");
}

main();
