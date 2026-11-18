#!/usr/bin/env node
/**
 * 灯箱足迹扩展的静态断言：认 .fp-shot、不放宽成 .page-content img、公开入口、同地切换。
 */
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "..");
const LB = path.join(ROOT, "assets", "js", "lightbox-init.js");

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
    fail(".fp-shot 图集应限制在同一 .fp-row");
  }
  if (!/window\.SiteLightbox\s*=/.test(src)) {
    fail("应导出 window.SiteLightbox 公开入口供地图打开");
  }
  if (!/footprints:year-loaded/.test(src)) {
    fail("切年应关掉灯箱");
  }
  if (!/returnFocus/.test(src)) {
    fail("关闭后应能把焦点交回缩略图/summary");
  }
  pass("灯箱认 .fp-shot、同地切换、公开入口与切年关闭都在");

  if (failed) {
    console.error("lightbox footprints tests FAILED (" + failed + ")");
    process.exit(1);
  }
  console.log("ALL PASS — 灯箱足迹扩展守住了选择器与公开入口");
}

main();
