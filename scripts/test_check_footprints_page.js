#!/usr/bin/env node
/**
 * check_footprints_page.js 的 HTML 匹配回归：
 * 伪造 quoted / minified 两份固件，覆盖骨架、缩略图钩子、文末轻链。
 * 不读真实 Key；固件里只用明显假值或省略。
 *
 * 用法：node scripts/test_check_footprints_page.js
 */
"use strict";

const {
  readAttr,
  hasAttrNonEmpty,
  hasAttrValue,
  hasClass,
  indexOfClassTag,
  indexOfId,
  extractByClass,
  hasOpenTag,
  collectVisitIds,
} = require("./check_footprints_page.js");

let failed = 0;

function fail(msg) {
  console.error("FAIL:", msg);
  failed += 1;
}

function pass(msg) {
  console.log("PASS:", msg);
}

function assert(cond, msg) {
  if (cond) pass(msg);
  else fail(msg);
}

/** 带引号的 hugo server 风格片段（假 Key，勿当真）。 */
const QUOTED = `
<div class="wrapper post data-page fp-page">
  <main class="page-content" aria-label="Content">
    <div class="fp-stage" data-fp-list-open>
      <section class="fp-map" data-fp-map aria-label="地图，可用下方列表替代"
        data-tencent-key="fake-tencent-key" data-mapbox-token="fake-mapbox-token">
        <div class="fp-map-canvas" data-fp-map-canvas></div>
        <p class="fp-map-loading" data-fp-map-loading hidden>地图加载中…</p>
        <p class="fp-map-fail" data-fp-map-fail hidden>地图加载失败</p>
        <div class="fp-map-zoom" data-fp-map-zoom hidden>
          <button type="button" data-fp-zoom-in aria-label="放大地图">+</button>
        </div>
      </section>
      <section class="fp-list" data-fp-list>
        <p class="fp-status" role="status" data-fp-status hidden></p>
        <h2 class="fp-list-title">记录</h2>
        <ul class="fp-rows" data-fp-rows>
          <li class="fp-row" data-fp-row data-fp-visit="visit_example_lake"
              data-fp-place="place_example_lake" tabindex="0">
            <img class="fp-shot" src="/images/fake.jpg" alt="假图" width="96" height="96"
                 loading="lazy" tabindex="0" role="button">
          </li>
        </ul>
      </section>
    </div>
    <script type="application/json" id="fp-config">{"all":{}}</script>
  </main>
</div>
`;

/** minify 无引号风格（与 hugo --minify / --destination 产物一致）。 */
const MINIFIED = `
<div class="wrapper post data-page fp-page"><main class=page-content aria-label=Content>
<div class=fp-stage data-fp-list-open>
<section class=fp-map data-fp-map aria-label=地图，可用下方列表替代 data-tencent-key=fake-tencent-key data-mapbox-token=fake-mapbox-token>
<div class=fp-map-canvas data-fp-map-canvas></div>
<p class=fp-map-loading data-fp-map-loading hidden>地图加载中…</p>
<p class=fp-map-fail data-fp-map-fail hidden>地图加载失败</p>
<div class=fp-map-zoom data-fp-map-zoom hidden>
<button type=button data-fp-zoom-in aria-label=放大地图>+</button>
</div></section>
<section class=fp-list data-fp-list>
<p class=fp-status role=status data-fp-status hidden></p>
<h2 class=fp-list-title>记录</h2>
<ul class=fp-rows data-fp-rows>
<li class=fp-row data-fp-row data-fp-visit=visit_example_lake data-fp-place=place_example_lake tabindex=0>
<img class=fp-shot src=/images/fake.jpg alt=假图 width=96 height=96 loading=lazy tabindex=0 role=button>
</li></ul></section></div>
<script type=application/json id=fp-config>{"all":{}}</script>
</main></div>
`;

const RELATED_QUOTED = `
<main class="page-content" aria-label="Content">
  <article>
    <div class="page-content"><p>正文</p></div>
    <nav class="fp-related" aria-label="相关足迹">
      <h2 class="fp-related-title">相关足迹</h2>
      <ul><li><a href="/footprints/?place=place_example_park">示例</a></li></ul>
    </nav>
  </article>
  <aside class="post-toc" id="post-toc"></aside>
</main>
`;

const RELATED_MINIFIED = `
<main class=page-content aria-label=Content><article>
<div class=page-content><p>正文</p></div>
<nav class=fp-related aria-label=相关足迹>
<h2 class=fp-related-title>相关足迹</h2>
<ul><li><a href="/footprints/?place=place_example_park">示例</a></li></ul>
</nav></article>
<aside class=post-toc id=post-toc></aside></main>
`;

function checkSkeleton(label, html) {
  assert(hasClass(html, "page-content"), label + "：识别 .page-content");
  assert(hasClass(html, "fp-stage"), label + "：识别 .fp-stage");
  assert(hasClass(html, "fp-page"), label + "：识别 .fp-page");
  assert(hasOpenTag(html, "ul", "fp-rows", ["data-fp-rows"]), label + "：识别 ul.fp-rows[data-fp-rows]");
  assert(hasAttrValue(html, "id", "fp-config"), label + "：识别 id=fp-config");
  assert(hasAttrValue(html, "role", "status"), label + "：识别 role=status");
  assert(/\bdata-fp-status\b/.test(html), label + "：识别 data-fp-status");

  const map = extractByClass(html, "section", "fp-map");
  assert(!!map, label + "：抽出 section.fp-map");
  if (map) {
    assert(
      hasAttrValue(map, "aria-label", "地图，可用下方列表替代"),
      label + "：地图 aria-label"
    );
    assert(
      hasAttrNonEmpty(map, "data-tencent-key") && hasAttrNonEmpty(map, "data-mapbox-token"),
      label + "：探测到底图 Key 存在（不打印值）"
    );
  }

  const ids = collectVisitIds(html);
  assert(
    ids.length === 1 && ids[0] === "visit_example_lake",
    label + "：提取 data-fp-visit=" + JSON.stringify(ids)
  );

  // 反向：固件里没有年份胶囊
  assert(
    !hasClass(html, "fp-chips") &&
      !hasClass(html, "fp-yearbar") &&
      !hasAttrValue(html, "name", "fpyear"),
    label + "：反向断言抓得到无引号形态（本固件应无胶囊）"
  );
}

function checkShot(label, html) {
  const imgs = [...html.matchAll(/<img\b[^>]*>/gi)]
    .map((m) => m[0])
    .filter((tag) => hasClass(tag, "fp-shot"));
  assert(imgs.length === 1, label + "：找到 fp-shot");
  if (!imgs.length) return;
  const tag = imgs[0];
  assert(hasAttrValue(tag, "tabindex", "0"), label + "：tabindex=0");
  assert(hasAttrValue(tag, "role", "button"), label + "：role=button");
  assert(hasAttrValue(tag, "loading", "lazy"), label + "：loading=lazy");
  assert(readAttr(tag, "width") === "96", label + "：width=96");
  assert(readAttr(tag, "height") === "96", label + "：height=96");
}

function checkRelated(label, html) {
  const block = extractByClass(html, "nav", "fp-related");
  assert(!!block && /相关足迹/.test(block || ""), label + "：抽出 nav.fp-related");
  const contentAt = indexOfClassTag(html, "page-content");
  const relatedAt = indexOfClassTag(html, "fp-related", "nav");
  const tocAt = indexOfId(html, "post-toc");
  assert(contentAt >= 0 && relatedAt > contentAt, label + "：轻链在正文之后");
  assert(tocAt >= 0 && relatedAt < tocAt, label + "：轻链在目录之前");
}

function checkReverseYearCapsules() {
  const miniCaps =
    '<div class=fp-yearbar><label><input type=radio name=fpyear value=2024><span class=fp-chips>2024</span></label></div>';
  assert(hasClass(miniCaps, "fp-yearbar"), "反向：无引号 class=fp-yearbar");
  assert(hasClass(miniCaps, "fp-chips"), "反向：无引号 class=fp-chips");
  assert(hasAttrValue(miniCaps, "name", "fpyear"), "反向：无引号 name=fpyear");
  // JS 选择器字符串不应被当成 class 属性
  const jsOnly = 'el.matches(".fp-chips label, .year-dd-list label")';
  assert(!hasClass(jsOnly, "fp-chips"), "反向：JS 字符串 .fp-chips 不算 class 属性");
}

function main() {
  console.log("check_footprints_page HTML match — quoted / minified fixtures");
  checkSkeleton("quoted", QUOTED);
  checkSkeleton("minified", MINIFIED);
  checkShot("quoted", QUOTED);
  checkShot("minified", MINIFIED);
  checkRelated("quoted", RELATED_QUOTED);
  checkRelated("minified", RELATED_MINIFIED);
  checkReverseYearCapsules();

  if (failed) {
    console.error("test_check_footprints_page FAILED (" + failed + " 项)");
    process.exit(1);
  }
  console.log("ALL PASS — quoted / minified 匹配与反向断言都在");
}

main();
