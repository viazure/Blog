#!/usr/bin/env node
/**
 * check_footprints_page.js 的 HTML 匹配回归：
 * 伪造 quoted / minified 两份固件，覆盖舞台骨架、缩略图钩子。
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
<div class="wrapper post data-page fp-page" data-fp-state="overview">
  <main class="page-content" aria-label="Content">
    <a class="fp-skip" href="#fp-list">跳到列表</a>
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
      <nav class="fp-years" data-fp-years aria-label="足迹年份">
        <a class="fp-year-chip is-active" href="/footprints/" data-fp-year-link="">全部</a>
        <a class="fp-year-chip" href="/footprints/2024/" data-fp-year-link="2024">2024</a>
      </nav>
      <button class="fp-list-toggle" type="button" data-fp-list-toggle hidden>记录</button>
      <aside class="fp-panel" id="fp-list" data-fp-panel>
        <header class="fp-panel-head">
          <h2 class="fp-panel-title" data-fp-panel-title>全部记录</h2>
          <button class="fp-panel-close" type="button" data-fp-panel-close aria-label="关闭面板">×</button>
        </header>
        <p class="fp-status" role="status" data-fp-status hidden></p>
        <ul class="fp-rows" data-fp-rows>
          <li class="fp-row" data-fp-row data-fp-visit="visit_example_lake"
              data-fp-place="place_example_lake" tabindex="0">
            <img class="fp-shot" src="/images/fake.jpg" alt="假图" width="96" height="96"
                 loading="lazy" tabindex="0" role="button">
          </li>
        </ul>
      </aside>
    </div>
    <script type="application/json" id="fp-config">{"all":{}}</script>
  </main>
</div>
`;

/** minify 无引号风格（与 hugo --minify / --destination 产物一致）。 */
const MINIFIED = `
<div class="wrapper post data-page fp-page" data-fp-state=overview><main class=page-content aria-label=Content>
<a class=fp-skip href=#fp-list>跳到列表</a>
<div class=fp-stage data-fp-list-open>
<section class=fp-map data-fp-map aria-label=地图，可用下方列表替代 data-tencent-key=fake-tencent-key data-mapbox-token=fake-mapbox-token>
<div class=fp-map-canvas data-fp-map-canvas></div>
<p class=fp-map-loading data-fp-map-loading hidden>地图加载中…</p>
<p class=fp-map-fail data-fp-map-fail hidden>地图加载失败</p>
<div class=fp-map-zoom data-fp-map-zoom hidden>
<button type=button data-fp-zoom-in aria-label=放大地图>+</button>
</div></section>
<nav class=fp-years data-fp-years aria-label=足迹年份>
<a class="fp-year-chip is-active" href=/footprints/ data-fp-year-link>全部</a>
<a class=fp-year-chip href=/footprints/2024/ data-fp-year-link=2024>2024</a>
</nav>
<button class=fp-list-toggle type=button data-fp-list-toggle hidden>记录</button>
<aside class=fp-panel id=fp-list data-fp-panel>
<header class=fp-panel-head>
<h2 class=fp-panel-title data-fp-panel-title>全部记录</h2>
<button class=fp-panel-close type=button data-fp-panel-close aria-label=关闭面板>×</button>
</header>
<p class=fp-status role=status data-fp-status hidden></p>
<ul class=fp-rows data-fp-rows>
<li class=fp-row data-fp-row data-fp-visit=visit_example_lake data-fp-place=place_example_lake tabindex=0>
<img class=fp-shot src=/images/fake.jpg alt=假图 width=96 height=96 loading=lazy tabindex=0 role=button>
</li></ul></aside></div>
<script type=application/json id=fp-config>{"all":{}}</script>
</main></div>
`;

function checkSkeleton(html, label) {
  assert(hasClass(html, "fp-stage"), label + " 有 fp-stage");
  assert(hasClass(html, "fp-years"), label + " 有 fp-years");
  assert(hasClass(html, "fp-panel"), label + " 有 fp-panel");
  assert(hasClass(html, "fp-skip"), label + " 有 fp-skip");
  assert(/\bdata-fp-panel-close\b/.test(html), label + " 有 panel-close");
  assert(/\bdata-fp-year-link\b/.test(html), label + " 有 year-link");
  assert(hasOpenTag(html, "ul", "fp-rows", ["data-fp-rows"]), label + " 有 rows");
  assert(collectVisitIds(html).includes("visit_example_lake"), label + " 收集到访 id");
  assert(hasAttrValue(html, "id", "fp-config"), label + " 有 fp-config");
  assert(hasClass(html, "fp-shot"), label + " 有 fp-shot");
  const shot = html.match(/<img\b[^>]*\bfp-shot\b[^>]*>/i) || html.match(/<img\b[^>]*>/i);
  if (shot) {
    assert(hasAttrValue(shot[0], "tabindex", "0") || /tabindex=0/.test(shot[0]), label + " shot tabindex");
  }
}

function main() {
  checkSkeleton(QUOTED, "quoted");
  checkSkeleton(MINIFIED, "minified");

  assert(hasAttrNonEmpty(QUOTED, "data-tencent-key"), "quoted 探测到假 Key");
  assert(hasAttrValue(QUOTED, "aria-label", "地图，可用下方列表替代"), "quoted aria-label");
  assert(extractByClass(QUOTED, "section", "fp-map").includes("fp-map-canvas"), "extract map");
  assert(indexOfClassTag(QUOTED, "fp-related", "nav") < 0, "固件无轻链");
  assert(indexOfId(QUOTED, "fp-list") >= 0, "id=fp-list");
  assert(readAttr('<img width="96">', "width") === "96", "readAttr quoted");
  assert(readAttr("<img width=96>", "width") === "96", "readAttr bare");

  if (failed) {
    console.error("test_check_footprints_page FAILED (" + failed + ")");
    process.exit(1);
  }
  console.log("ALL PASS — check_footprints_page 匹配器与舞台固件");
}

main();
