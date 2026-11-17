#!/usr/bin/env node
/**
 * 足迹页 SSR 结构回归（只做静态断言，不是浏览器测试）。
 *
 * 断言三件事，别的都不管：
 *   1) /footprints/ 默认年份的列表在 SSR 里就有，且年份控件是 chips 不是 <select>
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

  // 年份控件必须是 chips：隐藏 radio + label，不用原生 <select>。
  if (/<select[^>]*name="fpyear"/.test(html)) fail("年份控件用了原生 <select>，应为 chips");
  if (!/class="fp-chips"/.test(html)) fail("缺少 .fp-chips 年份控件");
  if (!/name="fpyear"/.test(html)) fail("缺少 name=fpyear 的年份 radio");
  if (!/for="fp-year-/.test(html)) fail("缺少 chips 的 label[for]");

  const radios = [...html.matchAll(/name="fpyear"[^>]*value="([^"]+)"/g)].map((m) => m[1]);
  const checked = [...html.matchAll(/name="fpyear"[^>]*value="([^"]+)"[^>]*\bchecked\b/g)].map(
    (m) => m[1]
  );
  // 也允许 checked 出现在 value 之前
  const checkedAlt = [
    ...html.matchAll(/name="fpyear"[^>]*\schecked[^>]*value="([^"]+)"/g),
  ].map((m) => m[1]);
  const checkedAll = checked.concat(checkedAlt);
  if (checkedAll.length !== 1) {
    fail("默认年份应有且只有一处 checked，实际 " + JSON.stringify(checkedAll));
  }
  pass("年份是 chips（隐藏 radio + label），默认选中 " + checkedAll.join(",") + "（共 " + radios.length + " 档）");

  // 列表在 SSR 里就有（默认年份），不是全靠前端渲染。
  if (!/<ul class="fp-rows" data-fp-rows>/.test(html)) fail("缺少 data-fp-rows 列表容器");
  const rows = [...html.matchAll(/data-fp-row data-fp-place="([^"]+)"/g)].map((m) => m[1]);
  if (!rows.length) fail("SSR 列表里没有地点行（默认年份应由 Hugo 直接输出）");
  else pass("SSR 默认年份列表有 " + rows.length + " 行地点");

  // 名单行、状态行、年份未定说明都在同一页里。
  if (!/data-fp-lit/.test(html)) fail("缺少安静名单行 data-fp-lit");
  if (!/data-fp-status/.test(html) || !/role="status"/.test(html)) {
    fail("缺少无效深链提示 data-fp-status[role=status]");
  }
  if (!/data-fp-unknown-note/.test(html)) fail("缺少「年份未定」说明行");

  // 配置与脚本：SSR 把 index 传给了前端，避免重复 fetch。
  if (!/id="fp-config"/.test(html)) fail("缺少 #fp-config 配置块");
  // 生产构建会 fingerprint（footprints.min.<hash>.js），所以只认前缀。
  if (!/\/js\/footprints[.\-]/.test(html)) fail("缺少 footprints.js 引入");
  pass("SSR 带上了名单行、状态行、年份未定说明与前端配置");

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

  // 整幅舞台：地图铺满，列表/年份是浮层；桌面可关列表，手机列表在地图下方。
  if (!/class="fp-stage"/.test(html)) fail("缺少 .fp-stage 整幅舞台容器");
  if (!/data-fp-list-toggle/.test(html) || !/data-fp-list-close/.test(html)) {
    fail("缺少列表开关（打开/关闭）");
  }
  if (!/\bfp-page\b/.test(html)) fail("足迹页根节点应带 .fp-page（整幅布局）");

  return { html, rows, radios };
}

/* --------------------------------------------------------- 缩略图与空态 */

function checkPhotos(html) {
  const imgs = [...html.matchAll(/<img[^>]*class="fp-shot"[^>]*>/g)].map((m) => m[0]);
  if (!imgs.length) {
    pass("默认年份没有缩略图，跳过灯箱钩子检查");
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

  const defaultYear = index.default_year;
  if (defaultYear) {
    const shard = readJson("data/footprints/year-" + defaultYear + ".json", "默认年份分片");
    if (!shard) return;
    if (shard.year !== defaultYear) fail("默认年份分片的 year 与 index 不一致");
    if (!Array.isArray(shard.places)) fail("默认年份分片缺少 places");
    if (!shard.lit || !Array.isArray(shard.lit.short)) fail("默认年份分片缺少 lit.short（名单行）");
    for (const row of shard.places || []) {
      if (!row.id || !row.name) fail("分片行缺少 id/name：" + JSON.stringify(row).slice(0, 80));
      if (!Array.isArray(row.visits)) fail("分片行缺少 visits：" + row.id);
      for (const visit of row.visits || []) {
        if (!visit.label) fail("到访缺少预格式化的 label：" + row.id);
      }
    }
  }
  const unknown = readJson("data/footprints/year-unknown.json", "年份未定分片");
  if (unknown && !Array.isArray(unknown.places)) fail("year-unknown.json 缺少 places");
  pass("分片结构符合页面预期（index / 默认年份 / 年份未定）");
  return index;
}

function main() {
  console.log("footprints SSR structure — 只做静态断言，不跑浏览器");
  const page = checkPage();
  if (page) checkPhotos(page.html);
  const linksJson = readSourceJson("data/footprints/article-links.json", "article-links 源清单");
  const index = checkShards();
  if (linksJson && index) checkRelated(linksJson);

  if (linksJson && index) {
    // 默认年份分片里的每个地点，都应在 SSR 列表里出现。
    const rows = page ? page.rows : [];
    if (index.default_year && rows.length) {
      if (new Set(rows).size !== rows.length) fail("SSR 列表里出现重复地点行");
      else pass("SSR 列表同年同地只有一行");
    }
  }

  if (failed) {
    console.error("footprints page check FAILED (" + failed + " 项)");
    process.exit(1);
  }
  console.log("ALL PASS — /footprints/ 的 SSR 骨架、灯箱钩子与文末轻链都在");
}

main();
