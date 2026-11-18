#!/usr/bin/env node
/**
 * 足迹页 SSR 结构回归（只做静态断言，不是浏览器测试）。
 *
 * 断言三件事，别的都不管：
 *   1) /footprints/ 全部到访列表在 SSR 里就有；没有年份胶囊 /「年份未定」芯片
 *   2) 缩略图是灯箱能接管的形态（<img> 不在 <a> 里、有 tabindex/role、尺寸 >48px）
 *   3) 命中 article-links 的文章，文末出现「相关足迹」轻链；未命中的文章不输出空分隔线
 *
 * 深链滚动、history、手势、地图都不在这里测（见 docs/footprints.md「验收」）。
 *
 * 用法（仓库根目录）：node scripts/check_footprints_page.js [public 目录]
 * 默认读 public/；本地可指到自定义 --destination 的产物目录。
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

/* ------------------------------------------------------------- 首页骨架 */

function checkPage() {
  const html = read("footprints/index.html", "/footprints/");
  if (!html) return null;

  if (!/data-page/.test(html)) fail("/footprints/ 缺少 data-page 外壳（应复用运动页 wrapper）");
  if (!/class="page-content"/.test(html)) fail("/footprints/ 缺少 .page-content");

  // 本轮去掉年份主入口：页面上不应再有年份胶囊 /「年份未定」芯片 /「全部」年份芯片。
  if (/name="fpyear"/.test(html) || /class="fp-chips"/.test(html) || /class="fp-yearbar"/.test(html)) {
    fail("不应再渲染年份胶囊 / chips");
  }
  if (/年份未定/.test(html)) fail("公开页不应出现「年份未定」文案");
  if (/本年去过/.test(html)) fail("公开页不应再出现「本年去过」名单行");
  pass("没有年份胶囊、「年份未定」芯片或「本年去过」名单行");

  // 列表在 SSR 里就是全部到访，不是全靠前端渲染。
  if (!/<ul class="fp-rows" data-fp-rows>/.test(html)) fail("缺少 data-fp-rows 列表容器");
  if (!/fp-list-title[\s\S]{0,40}记录/.test(html)) fail("列表标题应为「记录」");
  const rows = [...html.matchAll(/data-fp-row[^>]*data-fp-visit="([^"]+)"/g)].map((m) => m[1]);
  if (!rows.length) fail("SSR 列表里没有到访行（all.json 应由 Hugo 直接输出）");
  else pass("SSR 全部记录列表有 " + rows.length + " 行到访");

  if (!/data-fp-status/.test(html) || !/role="status"/.test(html)) {
    fail("缺少无效深链提示 data-fp-status[role=status]");
  }

  // 配置与脚本：SSR 把 all/index 传给了前端，避免重复 fetch。
  if (!/id="fp-config"/.test(html)) fail("缺少 #fp-config 配置块");
  if (!/\/js\/footprints[.\-]/.test(html)) fail("缺少 footprints.js 引入");
  pass("SSR 带上了状态行与前端配置");

  // 地图容器：无 Key 时直接 failed；画布保持整幅，中央给出失败与重试。
  const map = html.match(/<section class="fp-map"[\s\S]*?<\/section>/);
  if (map) {
    const block = map[0];
    if (!/aria-label="地图，可用下方列表替代"/.test(block)) {
      fail("地图容器缺少「可用下方列表替代」的 aria-label");
    }
    const hasKey = /data-tencent-key="[^"]+"|data-mapbox-token="[^"]+"/.test(block);
    if (!hasKey) {
      if (!/data-fp-map-state="failed"/.test(block)) {
        fail("腾讯与 Mapbox Key 都没有时地图容器应直接是 failed 态");
      }
      if (/<p class="fp-map-fail" data-fp-map-fail hidden/.test(block)) {
        fail("没有 Key 时失败文案不应被 hidden");
      }
      pass("无 Key 时地图已是中央失败态（画布不收成一行）");
    } else {
      pass("地图容器注入了底图 Key（值来自环境变量，仓库不存明文）");
    }
    if (!/data-fp-map-canvas/.test(block)) fail("地图容器缺少 canvas 挂载点");
    if (!/data-fp-map-loading/.test(block)) fail("地图容器缺少加载中文案节点");
    if (!/data-fp-map-zoom/.test(block) || !/data-fp-zoom-in/.test(block)) {
      fail("地图容器缺少放大/缩小按钮");
    }
  } else {
    fail("缺少 .fp-map 地图容器");
  }

  // 整幅舞台：地图铺满，记录列表是浮层；桌面可关列表，手机列表在地图下方。
  if (!/class="fp-stage"/.test(html)) fail("缺少 .fp-stage 整幅舞台容器");
  if (!/data-fp-list-toggle/.test(html) || !/data-fp-list-close/.test(html)) {
    fail("缺少列表开关（打开/关闭）");
  }
  if (!/\bfp-page\b/.test(html)) fail("足迹页根节点应带 .fp-page（整幅布局）");

  return { html, rows };
}

/* --------------------------------------------------------- 缩略图与空态 */

function checkPhotos(html) {
  const imgs = [...html.matchAll(/<img[^>]*class="fp-shot"[^>]*>/g)].map((m) => m[0]);
  if (!imgs.length) {
    pass("列表没有缩略图，跳过灯箱钩子检查");
    return;
  }
  for (const tag of imgs) {
    if (!/\btabindex="0"/.test(tag)) fail("缩略图缺少 tabindex=0，键盘打不开灯箱：" + tag);
    if (!/role="button"/.test(tag)) fail("缩略图缺少 role=button：" + tag);
    if (!/loading="lazy"/.test(tag)) fail("缩略图缺少 loading=lazy：" + tag);
    if (!/width="\d+"/.test(tag) || !/height="\d+"/.test(tag)) {
      fail("缩略图缺少 width/height 占位：" + tag);
    }
    const w = Number((tag.match(/width="(\d+)"/) || [])[1] || 0);
    if (w && w < 48) fail("缩略图宽度 <48px，现有灯箱会跳过：" + tag);
  }
  // 灯箱跳过 <a> 里的图：缩略图外层不能是链接。
  const wrapped = [...html.matchAll(/<a[^>]*>\s*<img[^>]*class="fp-shot"/g)];
  if (wrapped.length) fail("有 " + wrapped.length + " 张缩略图被 <a> 包住，灯箱会接管不到");
  pass("缩略图是灯箱可接管的形态（" + imgs.length + " 张，无 <a> 包裹）");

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

  let hitCount = 0;
  for (const [ref, entries] of byRef) {
    const html = read(articleOutPath(ref), "文章 " + ref);
    if (!html) continue;
    const block = html.match(/<nav class="fp-related"[\s\S]*?<\/nav>/);
    if (!block) {
      fail("文章 " + ref + " 命中 article-links，但文末没有「相关足迹」");
      continue;
    }
    hitCount += 1;
    if (!/相关足迹/.test(block[0])) fail(ref + " 的轻链缺少「相关足迹」标题");
    for (const entry of entries) {
      for (const placeId of entry.place_ids || []) {
        if (!block[0].includes("place=" + placeId)) {
          fail(ref + " 的轻链漏了地点 " + placeId);
        }
      }
    }
    // 轻链必须在正文之后、目录之前。
    const contentAt = html.indexOf('<div class="page-content">');
    const relatedAt = html.indexOf('<nav class="fp-related"');
    const tocAt = html.indexOf('id="post-toc"');
    if (contentAt >= 0 && relatedAt >= 0 && relatedAt < contentAt) {
      fail(ref + " 的轻链跑到正文前面了");
    }
    if (tocAt >= 0 && relatedAt > tocAt) fail(ref + " 的轻链跑到目录后面了");
  }
  pass("命中的 " + hitCount + " 篇文章文末都有「相关足迹」轻链");

  // 反例：article-links 里没有的文章，不能出现空轻链。
  const unmatched = findUnmatchedArticle(byRef);
  if (unmatched) {
    const html = read(articleOutPath(unmatched), "文章 " + unmatched);
    if (html && /class="fp-related"/.test(html)) {
      fail(unmatched + " 未命中 article-links，却输出了「相关足迹」（不要空分隔线）");
    } else if (html) {
      pass("未命中的文章（" + unmatched + "）没有输出轻链");
    }
  }
}

function findUnmatchedArticle(byRef) {
  const postsDir = path.join(ROOT, "content", "zh", "posts");
  const found = [];
  (function walk(dir) {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      const stat = fs.statSync(full);
      if (stat.isDirectory()) walk(full);
      else if (name.endsWith(".md")) found.push(full);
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
  if (linksJson && shards) checkRelated(linksJson);

  if (shards && shards.all && page) {
    const visitIds = (shards.all.visits || []).map((v) => v.id);
    const rows = page.rows || [];
    if (visitIds.length && rows.length) {
      if (rows.join(",") !== visitIds.join(",")) {
        fail("SSR 到访顺序应与 all.json 一致");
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

main();
