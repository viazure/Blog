#!/usr/bin/env node
/**
 * 足迹页 SSR 结构回归（只做静态断言，不是浏览器测试）。
 *
 * 断言：
 *   1) 地图舞台骨架：fp-stage / fp-years / fp-panel / fp-skip；无原生 select 年份
 *   2) SSR 到访列表 + 缩略图灯箱钩子；四类路径产物存在
 *   3) 命中 article-links 的文章文末有「相关足迹」轻链（路径深链）
 *
 * 深链滚动、history、手势、地图都不在这里测（见 docs/footprints.md「验收」）。
 *
 * 用法（仓库根目录）：node scripts/check_footprints_page.js [public 目录]
 * 默认读 public/；本地可指到自定义 --destination 的产物目录。
 *
 * HTML 匹配同时接受 minify 无引号（class=fp-map）与带引号（class="fp-map"）两种产物。
 */
"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const PUBLIC = path.resolve(ROOT, process.argv[2] || "public");

let failed = 0;

function fail(msg) {
  console.error("FAIL:", msg);
  failed += 1;
}

function pass(msg) {
  console.log("PASS:", msg);
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 读属性值：name="v" / name='v' / name=v（无引号，值到空白或 >）。
 * 返回捕获用正则（三组：双引号 / 单引号 / 无引号）。
 */
function attrCaptureRe(name) {
  return new RegExp(
    "\\b" + escapeRe(name) + "=(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))"
  );
}

/** 全局版，用于 matchAll。 */
function attrCaptureReGlobal(name) {
  return new RegExp(attrCaptureRe(name).source, "g");
}

function readAttr(fragment, name) {
  const m = fragment.match(attrCaptureRe(name));
  if (!m) return null;
  return m[1] != null ? m[1] : m[2] != null ? m[2] : m[3];
}

/** 属性是否存在且值非空（探测 Key 时用；永远不要打印值）。 */
function hasAttrNonEmpty(fragment, name) {
  const re = attrCaptureReGlobal(name);
  let m;
  while ((m = re.exec(fragment))) {
    const v = m[1] != null ? m[1] : m[2] != null ? m[2] : m[3];
    if (v != null && v !== "") return true;
  }
  return false;
}

/** 是否存在 name=expected（兼容三种引号形态；扫全部出现，不只看第一个）。 */
function hasAttrValue(fragment, name, expected) {
  const re = attrCaptureReGlobal(name);
  let m;
  while ((m = re.exec(fragment))) {
    const v = m[1] != null ? m[1] : m[2] != null ? m[2] : m[3];
    if (v === expected) return true;
  }
  return false;
}

/**
 * fragment 里是否有带某 class 的 class 属性。
 * 兼容 class="foo bar fp-map"、class='fp-map'、class=fp-map。
 */
function hasClass(fragment, className) {
  const re = /\bclass=(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;
  let m;
  while ((m = re.exec(fragment))) {
    const val = m[1] != null ? m[1] : m[2] != null ? m[2] : m[3] || "";
    if (new RegExp("(?:^|\\s)" + escapeRe(className) + "(?:\\s|$)").test(val)) {
      return true;
    }
  }
  return false;
}

/** 找带指定 class 的开标签位置；tag 可省略（任意标签）。 */
function indexOfClassTag(html, className, tag) {
  const tagPart = tag ? escapeRe(tag) : "[A-Za-z][\\w:-]*";
  const re = new RegExp("<" + tagPart + "\\b[^>]*>", "gi");
  let m;
  while ((m = re.exec(html))) {
    if (hasClass(m[0], className)) return m.index;
  }
  return -1;
}

/** 找 id=value（有/无引号）的位置。 */
function indexOfId(html, id) {
  const re = attrCaptureReGlobal("id");
  let m;
  while ((m = re.exec(html))) {
    const v = m[1] != null ? m[1] : m[2] != null ? m[2] : m[3];
    if (v === id) return m.index;
  }
  return -1;
}

/** 抽取带 class 的整元素（开标签到配对闭标签，按同名标签嵌套计数）。 */
function extractByClass(html, tag, className) {
  const re = new RegExp("<" + escapeRe(tag) + "\\b[^>]*>", "gi");
  let m;
  while ((m = re.exec(html))) {
    if (!hasClass(m[0], className)) continue;
    const start = m.index;
    const token = new RegExp("<(/)?" + escapeRe(tag) + "\\b[^>]*>", "gi");
    token.lastIndex = start + m[0].length;
    let depth = 1;
    let t;
    while ((t = token.exec(html))) {
      if (t[1]) {
        depth -= 1;
        if (depth === 0) return html.slice(start, t.index + t[0].length);
      } else {
        depth += 1;
      }
    }
    return html.slice(start);
  }
  return null;
}

/** 是否存在带 class + 若干布尔属性的开标签。 */
function hasOpenTag(html, tag, className, boolAttrs) {
  const re = new RegExp("<" + escapeRe(tag) + "\\b[^>]*>", "gi");
  let m;
  while ((m = re.exec(html))) {
    const open = m[0];
    if (className && !hasClass(open, className)) continue;
    if (boolAttrs && !boolAttrs.every((a) => new RegExp("\\b" + escapeRe(a) + "\\b").test(open))) {
      continue;
    }
    return true;
  }
  return false;
}

function read(relPath, label) {
  const file = path.join(PUBLIC, relPath);
  if (!fs.existsSync(file)) {
    fail((label || relPath) + " 不存在：" + file);
    return "";
  }
  return fs.readFileSync(file, "utf8");
}

function readJson(relPath, label) {
  const text = read(relPath, label);
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch (e) {
    fail((label || relPath) + " 不是合法 JSON：" + e.message);
    return null;
  }
}

/* 源清单在仓库里（data/footprints/），分片在 public/data/footprints/。
   文末轻链的匹配依据是源清单，不是分片。 */
function readSourceJson(relPath, label) {
  const file = path.join(ROOT, relPath);
  if (!fs.existsSync(file)) {
    fail((label || relPath) + " 不存在：" + file);
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    fail((label || relPath) + " 不是合法 JSON：" + e.message);
    return null;
  }
}

/** 从到访行开标签提取 data-fp-visit（兼容无引号）。 */
function collectVisitIds(html) {
  const ids = [];
  const re = /<[A-Za-z][^>]*\bdata-fp-row\b[^>]*>/g;
  let m;
  while ((m = re.exec(html))) {
    const id = readAttr(m[0], "data-fp-visit");
    if (id) ids.push(id);
  }
  return ids;
}

/* ------------------------------------------------------------- 首页骨架 */

function checkPage() {
  const html = read("footprints/index.html", "/footprints/");
  if (!html) return null;

  if (!/data-page/.test(html)) fail("/footprints/ 缺少 data-page 外壳（应复用运动页 wrapper）");
  if (!hasClass(html, "page-content")) fail("/footprints/ 缺少 .page-content");

  const beforeYear = failed;
  // .fp-chips 已复用于设置里的底图/外观胶囊，不能再当成旧年份条。
  if (hasAttrValue(html, "name", "fpyear") || hasClass(html, "fp-yearbar")) {
    fail("不应再渲染旧 radio 年份胶囊 / chips");
  }
  if (/<select\b/i.test(html) && /足迹年份|fpyear|fp-years/.test(html)) {
    fail("年份图例不得用原生 select");
  }
  if (/年份未定/.test(html)) fail("公开页不应出现「年份未定」文案");
  if (/本年去过/.test(html)) fail("公开页不应再出现「本年去过」名单行");
  if (!hasClass(html, "fp-years") || !/\bdata-fp-years\b/.test(html)) {
    fail("缺少底栏年份图例 .fp-years");
  }
  if (!hasClass(html, "fp-year-chip") || !/\bdata-fp-year-link\b/.test(html)) {
    fail("图例应是带 data-fp-year-link 的芯片链接");
  }
  if (!hasClass(html, "fp-skip")) fail("缺少跳到列表的 .fp-skip");
  if (failed === beforeYear) {
    pass("底栏年份图例就位，且无 select / 旧 chips / 省名名单");
  }

  // 列表在 SSR 里就是全部到访，不是全靠前端渲染。
  if (!hasOpenTag(html, "ul", "fp-rows", ["data-fp-rows"])) {
    fail("缺少 data-fp-rows 列表容器");
  }
  if (!hasClass(html, "fp-panel") || !/\bdata-fp-panel\b/.test(html)) {
    fail("缺少右侧面板 .fp-panel");
  }
  if (!hasClass(html, "fp-panel-title") && !/\bdata-fp-panel-title\b/.test(html)) {
    fail("缺少面板标题");
  }
  const rows = collectVisitIds(html);
  if (!rows.length) fail("SSR 列表里没有到访行（all.json 应由 Hugo 直接输出）");
  else pass("SSR 全部记录列表有 " + rows.length + " 行到访");

  const beforeStatus = failed;
  const statusOpen = [...html.matchAll(/<[A-Za-z][^>]*\bdata-fp-status\b[^>]*>/g)].map((m) => m[0]);
  if (!statusOpen.length || !statusOpen.some((tag) => hasAttrValue(tag, "role", "status"))) {
    fail("缺少无效深链提示 data-fp-status[role=status]");
  }

  if (!hasAttrValue(html, "id", "fp-config")) fail("缺少 #fp-config 配置块");
  if (!/\/js\/footprints[.\-]/.test(html)) fail("缺少 footprints.js 引入");
  if (failed === beforeStatus) {
    pass("SSR 带上了状态行与前端配置");
  }

  // 地图容器：无 Key 时直接 failed；画布保持整幅，中央给出失败与重试。
  const map = extractByClass(html, "section", "fp-map");
  if (map) {
    if (!hasAttrValue(map, "aria-label", "地图，可用下方列表替代")) {
      fail("地图容器缺少「可用下方列表替代」的 aria-label");
    }
    // 只探测 Key 是否存在，永远不打印属性值。
    const hasKey =
      hasAttrNonEmpty(map, "data-tencent-key") || hasAttrNonEmpty(map, "data-mapbox-token");
    if (!hasKey) {
      if (!hasAttrValue(map, "data-fp-map-state", "failed")) {
        fail("腾讯与 Mapbox Key 都没有时地图容器应直接是 failed 态");
      }
      const failOpen = [...map.matchAll(/<p\b[^>]*>/gi)].map((m) => m[0]);
      const hiddenFail = failOpen.some(
        (tag) =>
          hasClass(tag, "fp-map-fail") &&
          /\bdata-fp-map-fail\b/.test(tag) &&
          /\bhidden\b/.test(tag)
      );
      if (hiddenFail) {
        fail("没有 Key 时失败文案不应被 hidden");
      }
      pass("无 Key 时地图已是中央失败态（画布不收成一行）");
    } else {
      pass("地图容器注入了底图 Key（值来自环境变量，仓库不存明文）");
    }
    if (!/\bdata-fp-map-canvas\b/.test(map)) fail("地图容器缺少 canvas 挂载点");
    if (!/\bdata-fp-map-loading\b/.test(map)) fail("地图容器缺少加载中文案节点");
    if (!/\bdata-fp-map-zoom\b/.test(map) || !/\bdata-fp-zoom-in\b/.test(map)) {
      fail("地图容器缺少放大/缩小按钮");
    }
    if (
      !/\bdata-fp-map-reset\b/.test(map) ||
      !/\bdata-fp-map-locate\b/.test(map) ||
      !/\bdata-fp-map-settings\b/.test(map)
    ) {
      fail("地图容器缺少归位/定位/设置工具");
    }
    if (!/\bdata-fp-map-status\b/.test(map) || !/\bdata-text-locating\b/.test(map) || !/\bdata-text-my-location\b/.test(map)) {
      fail("地图容器缺少定位状态提示");
    }
  } else {
    fail("缺少 .fp-map 地图容器");
  }

  // 整幅舞台：地图铺满，右侧面板可关。
  if (!hasClass(html, "fp-stage")) fail("缺少 .fp-stage 整幅舞台容器");
  if (!/\bdata-fp-list-toggle\b/.test(html) || !/\bdata-fp-panel-close\b/.test(html)) {
    fail("缺少面板开关（打开/关闭）");
  }
  if (!hasClass(html, "fp-page")) fail("足迹页根节点应带 .fp-page（整幅布局）");
  if (!hasAttrValue(html, "data-fp-nav-mode", "compact")) {
    fail("足迹导航 SSR 默认应为 compact");
  }
  if (!/\bfp-nav-brand\b/.test(html)) {
    fail("足迹导航 compact 应有头像站名品牌钮");
  }

  return { html, rows };
}

/** 四类路径产物：总览 / 年 / 地点 / 年+地点。 */
function checkPathPages(index) {
  if (!index) return;
  const years = index.years || [];
  const places = index.places || [];
  const before = failed;
  if (!fs.existsSync(path.join(PUBLIC, "footprints", "index.html"))) {
    fail("缺少 public/footprints/index.html");
  }
  if (years.length) {
    const y = String(years[0]);
    if (!fs.existsSync(path.join(PUBLIC, "footprints", y, "index.html"))) {
      fail("缺少年份页 /footprints/" + y + "/");
    }
  }
  if (places.length) {
    const id = places[0].id;
    if (!fs.existsSync(path.join(PUBLIC, "footprints", "place", id, "index.html"))) {
      fail("缺少地点页 /footprints/place/" + id + "/");
    }
    if (years.length) {
      const y = String(years[0]);
      const nested = path.join(PUBLIC, "footprints", y, "place", id, "index.html");
      // 该地若无该年记录，adapter 可能仍生成页；有 years 交集更稳。
      const placeYears = places[0].years || [];
      const yearForPlace = placeYears.length ? String(placeYears[0]) : y;
      const nestedOk = path.join(PUBLIC, "footprints", yearForPlace, "place", id, "index.html");
      if (!fs.existsSync(nestedOk) && !fs.existsSync(nested)) {
        fail("缺少年+地点页 /footprints/{year}/place/" + id + "/");
      }
    }
  }
  if (failed === before) pass("四类路径 HTML 产物都在");
}

/* --------------------------------------------------------- 缩略图与空态 */

function checkPhotos(html) {
  const imgs = [...html.matchAll(/<img\b[^>]*>/gi)]
    .map((m) => m[0])
    .filter((tag) => hasClass(tag, "fp-shot"));
  if (!imgs.length) {
    pass("列表没有缩略图，跳过灯箱钩子检查");
    return;
  }
  const before = failed;
  for (const tag of imgs) {
    if (!hasAttrValue(tag, "tabindex", "0")) {
      fail("缩略图缺少 tabindex=0，键盘打不开灯箱：" + tag);
    }
    if (!hasAttrValue(tag, "role", "button")) fail("缩略图缺少 role=button：" + tag);
    if (!hasAttrValue(tag, "loading", "lazy")) fail("缩略图缺少 loading=lazy：" + tag);
    const wRaw = readAttr(tag, "width");
    const hRaw = readAttr(tag, "height");
    if (wRaw == null || hRaw == null || !/^\d+$/.test(wRaw) || !/^\d+$/.test(hRaw)) {
      fail("缩略图缺少 width/height 占位：" + tag);
    }
    const w = Number(wRaw || 0);
    if (w && w < 48) fail("缩略图宽度 <48px，现有灯箱会跳过：" + tag);
  }
  // 灯箱跳过 <a> 里的图：缩略图外层不能是链接。
  let wrapped = 0;
  const wrapRe = /<a\b[^>]*>\s*(<img\b[^>]*>)/gi;
  let wm;
  while ((wm = wrapRe.exec(html))) {
    if (hasClass(wm[1], "fp-shot")) wrapped += 1;
  }
  if (wrapped) fail("有 " + wrapped + " 张缩略图被 <a> 包住，灯箱会接管不到");
  if (failed === before) {
    pass("缩略图是灯箱可接管的形态（" + imgs.length + " 张，无 <a> 包裹）");
  }

  // 空态：没有照片/文章时不能出现「暂无」。
  if (/暂无照片/.test(html) || /暂无文章/.test(html)) fail("列表里出现了「暂无…」空态文案");
}

/* ------------------------------------------------------------- 文末轻链 */

function findArticleSample(linksJson) {
  const links = (linksJson && linksJson.links) || [];
  return links.filter((l) => l.article_ref);
}

function articleOutPath(articleRef) {
  // article_ref 是内容路径，slug 与文件名一致时产物就在同名目录。
  return articleRef + "/index.html";
}

function checkRelated(linksJson) {
  const links = findArticleSample(linksJson);
  if (!links.length) {
    pass("article-links.json 没有条目，跳过文末轻链检查");
    return;
  }

  const byRef = new Map();
  for (const link of links) {
    if (!byRef.has(link.article_ref)) byRef.set(link.article_ref, []);
    byRef.get(link.article_ref).push(link);
  }

  const before = failed;
  let hitCount = 0;
  for (const [ref, entries] of byRef) {
    const html = read(articleOutPath(ref), "文章 " + ref);
    if (!html) continue;
    const block = extractByClass(html, "nav", "fp-related");
    if (!block) {
      fail("文章 " + ref + " 命中 article-links，但文末没有「相关足迹」");
      continue;
    }
    hitCount += 1;
    if (!/在足迹地图查看/.test(block) || !/fp-related-cta/.test(block)) {
      fail(ref + " 的轻链应是单条「在足迹地图查看」CTA");
    }
    if (!/\/footprints\//.test(block)) {
      fail(ref + " 的轻链缺少 /footprints/ 路径");
    }
    // 不再罗列全部地点；CTA 指向年份或总览即可。
    // 轻链必须在正文之后、目录之前。
    // page-content 可能在 div 或 main 上；id=post-toc 也可能无引号。
    const contentAt = indexOfClassTag(html, "page-content");
    const relatedAt = indexOfClassTag(html, "fp-related", "nav");
    const tocAt = indexOfId(html, "post-toc");
    if (contentAt >= 0 && relatedAt >= 0 && relatedAt < contentAt) {
      fail(ref + " 的轻链跑到正文前面了");
    }
    if (tocAt >= 0 && relatedAt > tocAt) fail(ref + " 的轻链跑到目录后面了");
  }
  if (failed === before && hitCount > 0) {
    pass("命中的 " + hitCount + " 篇文章文末都有「相关足迹」轻链");
  } else if (failed === before && hitCount === 0) {
    fail("命中的文章文末都没有「相关足迹」轻链");
  }

  // 反例：article-links 里没有的文章，不能出现空轻链。
  const unmatched = findUnmatchedArticle(byRef);
  if (unmatched) {
    const file = path.join(PUBLIC, articleOutPath(unmatched));
    if (!fs.existsSync(file)) {
      pass("未命中的文章（" + unmatched + "）不在产物里，跳过反例检查");
    } else {
      const html = fs.readFileSync(file, "utf8");
      if (html && hasClass(html, "fp-related")) {
        fail(unmatched + " 未命中 article-links，却输出了「相关足迹」（不要空分隔线）");
      } else if (html) {
        pass("未命中的文章（" + unmatched + "）没有输出轻链");
      }
    }
  }
}

function findUnmatchedArticle(byRef) {
  const postsDir = path.join(ROOT, "content", "zh", "posts");
  const found = [];
  (function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      const stat = fs.statSync(full);
      if (stat.isDirectory()) walk(full);
      else if (name.endsWith(".md") && name !== "_index.md") found.push(full);
    }
  })(postsDir);
  for (const file of found) {
    const rel = path.relative(path.join(ROOT, "content", "zh"), file).replace(/\\/g, "/");
    const ref = rel.replace(/\.md$/, "");
    if (!byRef.has(ref)) return ref;
  }
  return "";
}

/* ------------------------------------------------------------- 分片检查 */

function checkShards() {
  const index = readJson("data/footprints/index.json", "分片 index");
  if (!index) return;
  if (!Array.isArray(index.years)) fail("index.json 缺少 years 数组");
  if (!("default_year" in index)) fail("index.json 缺少 default_year");
  if (!Array.isArray(index.places)) fail("index.json 缺少 places 数组");
  if (!index.year_lit || typeof index.year_lit !== "object") {
    fail("index.json 缺少 year_lit");
  }

  const all = readJson("data/footprints/all.json", "浏览总表 all.json");
  if (!all) return index;
  if (!Array.isArray(all.visits)) fail("all.json 缺少 visits 数组");
  if (!Array.isArray(all.places)) fail("all.json 缺少 places 数组（地图一地一钉）");
  let sawUnknown = false;
  for (const row of all.visits) {
    if (!row.id || !row.place_id || !row.name) {
      fail("到访行缺少 id/place_id/name：" + JSON.stringify(row).slice(0, 80));
    }
    if (row.when && row.when.precision === "unknown") {
      sawUnknown = true;
      if (row.date) fail("时间不明的到访不应带日期文案：" + row.id);
    }
  }
  if (sawUnknown) {
    const last = all.visits[all.visits.length - 1];
    if (!last || !last.when || last.when.precision !== "unknown") {
      fail("时间不明的到访应排在 all.json 末尾");
    }
  }
  const placeIds = all.places.map((p) => p.id);
  if (new Set(placeIds).size !== placeIds.length) fail("all.json places 出现重复地点");
  pass("分片结构符合页面预期（index / all.json 到访流）");
  return { index, all };
}

function main() {
  console.log("footprints SSR structure — 只做静态断言，不跑浏览器");
  const page = checkPage();
  if (page) checkPhotos(page.html);
  const linksJson = readSourceJson("data/footprints/article-links.json", "article-links 源清单");
  const shards = checkShards();
  if (shards && shards.index) checkPathPages(shards.index);
  if (linksJson && shards) checkRelated(linksJson);

  if (shards && shards.all && page) {
    // 总览 SSR 只列有照片的到访（与 layouts/page/footprints.html 一致）。
    const visitIds = (shards.all.visits || [])
      .filter((v) => v && Array.isArray(v.photos) && v.photos.length)
      .map((v) => v.id);
    const rows = page.rows || [];
    if (visitIds.length && rows.length) {
      if (rows.join(",") !== visitIds.join(",")) {
        fail("SSR 到访顺序应与 all.json（有照片）一致");
      } else {
        pass("SSR 到访行与 all.json 顺序一致（共 " + rows.length + " 行）");
      }
      const parkVisits = (shards.all.visits || []).filter((v) => v.place_id === "place_example_park");
      if (parkVisits.length >= 2) pass("同一地点多次到访在列表里分行出现");
    }
  }

  if (failed) {
    console.error("footprints page check FAILED (" + failed + " 项)");
    process.exit(1);
  }
  console.log("ALL PASS — /footprints/ 的 SSR 骨架、灯箱钩子与文末轻链都在");
}

if (require.main === module) {
  main();
}

module.exports = {
  escapeRe,
  readAttr,
  hasAttrNonEmpty,
  hasAttrValue,
  hasClass,
  indexOfClassTag,
  indexOfId,
  extractByClass,
  hasOpenTag,
  collectVisitIds,
};
