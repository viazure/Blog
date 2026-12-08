#!/usr/bin/env node
/**
 * 生成足迹页市界迷雾用的 cities.json（参考 hyoban/hyoban.cc，体积面向静态站压缩）。
 *
 * 源：阿里云 DataV GeoAtlas（供学习交流；川川 2026-12-06 确认同源）。
 * 构建机才访问 DataV；页面只读本仓库静态 GeoJSON。
 *
 * 相对 hyoban 的体积取舍（本站不做扫光动画）：
 *   - 市界 simplify 8% keep-shapes（hyoban 30%）
 *   - 世界掩膜语义「整幅 − 中国」合并成 1 个 fogged feature（不用 10° 瓦片）；
 *     写出前 normalize，拆成无洞外框 + 紧 bbox 带洞，避免腾讯斜黑带
 *   - 不写 cx/cy；precision=0.001；紧凑 JSON
 *
 * 用法：node scripts/generate_city_boundaries.mjs
 */
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const gcj = require("../assets/js/gcj02.js");
const fogApi = require("../assets/js/footprints-fog.js");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const output = join(root, "static/footprints/cities.json");
const source = "https://geo.datav.aliyun.com/areas_v3/bound";
const WHOLE = new Set(["11", "12", "31", "50", "71", "81", "82"]);
const TAIWAN = "71";
const MAPSHAPER = "mapshaper@0.6.102";
const SIMPLIFY = "8%";
const WORLD_LATITUDE = 85;

async function fetchJson(name) {
  const response = await fetch(`${source}/${name}.json`);
  if (!response.ok) {
    throw new Error(`${name}: ${response.status} ${response.statusText}`);
  }
  return response.json();
}

function toWgsGeometry(geometry) {
  const ring = (points) =>
    points.map(([longitude, latitude]) => {
      const out = gcj.gcj02ToWgs84(longitude, latitude);
      return [out.lng, out.lat];
    });
  const polygon = (rings) => rings.map(ring);
  return geometry.type === "Polygon"
    ? { ...geometry, coordinates: polygon(geometry.coordinates) }
    : { ...geometry, coordinates: geometry.coordinates.map(polygon) };
}

/**
 * 世界掩膜仍按「整幅 − 中国」语义，但外环不用单幅 ±180 矩形：
 * 单幅挖洞会在 Tessellation 时从 (180,85) 拉桥到台湾等洞顶点，腾讯上呈斜黑带。
 * 生成后由 normalizeFogMaskGeometry 拆成无洞外框 + 紧 bbox 带洞面。
 */
function getWorldFeature() {
  const ring = [
    [-180, -WORLD_LATITUDE],
    [180, -WORLD_LATITUDE],
    [180, WORLD_LATITUDE],
    [-180, WORLD_LATITUDE],
    [-180, -WORLD_LATITUDE],
  ];
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: {},
        geometry: { type: "Polygon", coordinates: [ring] },
      },
    ],
  };
}

const [cities, provinces] = await Promise.all([
  fetchJson("100000_full_city"),
  fetchJson("100000_full"),
]);

const regions = [
  ...cities.features.filter(({ properties }) => {
    const id = String(properties.adcode);
    return !id.endsWith("_JD") && !WHOLE.has(id.slice(0, 2));
  }),
  ...provinces.features.filter(({ properties }) =>
    WHOLE.has(String(properties.adcode).slice(0, 2)),
  ),
].map(({ geometry, properties }) => {
  const id = String(properties.adcode);
  return {
    geometry: id.startsWith(TAIWAN) ? geometry : toWgsGeometry(geometry),
    properties: { id, name: properties.name },
    type: "Feature",
  };
});

const work = await mkdtemp(join(tmpdir(), "city-boundaries-"));
try {
  const input = join(work, "regions.json");
  const simplified = join(work, "cities.json");
  const world = join(work, "world.json");
  const outline = join(work, "outside.json");
  const mapshaper = (...args) =>
    execFileSync("npx", ["-y", MAPSHAPER, ...args], { stdio: "inherit" });
  const precision = "precision=0.001";

  await writeFile(input, JSON.stringify({ features: regions, type: "FeatureCollection" }));
  mapshaper(
    input,
    "-simplify",
    SIMPLIFY,
    "keep-shapes",
    "-clean",
    "-o",
    "format=geojson",
    precision,
    simplified,
  );

  await writeFile(world, JSON.stringify(getWorldFeature()));
  // 中国外轮廓从简化后的市界 dissolve，再从整幅世界上挖洞；outside dissolve 成 1 个面。
  mapshaper(
    simplified,
    "name=china",
    "-dissolve",
    "-i",
    world,
    "name=world",
    "-erase",
    "china",
    "target=world",
    "-dissolve",
    "-o",
    "format=geojson",
    precision,
    outline,
  );

  const { features } = JSON.parse(await readFile(simplified, "utf8"));
  const erased = JSON.parse(await readFile(outline, "utf8"));
  const outsideGeoms = erased.geometries
    ? erased.geometries
    : (erased.features || []).map((feature) => feature.geometry);
  const outside = outsideGeoms.map((geometry) => ({
    geometry: fogApi.normalizeFogMaskGeometry(geometry),
    properties: { fogged: true, id: "outside", name: "" },
    type: "Feature",
  }));

  // 不写 cx/cy（本站无扫光）；属性只留 id/name/fogged。
  const cleaned = [...features, ...outside].map((feature) => {
    const props = feature.properties || {};
    const next = { id: String(props.id || ""), name: props.name || "" };
    if (props.fogged) next.fogged = true;
    return {
      type: "Feature",
      properties: next,
      geometry: feature.geometry,
    };
  });

  await mkdir(dirname(output), { recursive: true });
  const body = JSON.stringify({ type: "FeatureCollection", features: cleaned });
  await writeFile(output, `${body}\n`);
  console.log(
    `${features.length} cities + ${outside.length} outside → ${output} (${body.length} bytes)`,
  );
} finally {
  await rm(work, { force: true, recursive: true });
}
