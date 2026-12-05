#!/usr/bin/env node
/**
 * 旧深链 ?year=&place= 的选取回归：按该年最近到访，不依赖 visits 数组顺序。
 *
 * 用法：node scripts/test_footprints_deeplink.js
 */
"use strict";

const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const SRC = path.join(ROOT, "assets", "js", "footprints.js");

let failed = 0;

function fail(msg) {
  console.error("FAIL:", msg);
  failed += 1;
}

function pass(msg) {
  console.log("PASS:", msg);
}

function load() {
  delete require.cache[require.resolve(SRC)];
  return require(SRC);
}

function visit(id, place, when) {
  return { id: id, place_id: place, when: when };
}

function main() {
  const api = load();
  if (!api || typeof api.pickVisitForPlaceYear !== "function") {
    fail("footprints.js 应导出 pickVisitForPlaceYear");
    console.error("deeplink tests FAILED (" + failed + ")");
    process.exit(1);
  }

  const place = "place_demo_park";
  const other = "place_other";

  // 1. 同年两条：数组把较旧的放在前面，仍应取结束更晚的那条。
  const olderFirst = [
    visit("visit_apr", place, { precision: "month", start: "2024-04" }),
    visit("visit_sep", place, { precision: "month", start: "2024-09" }),
    visit("visit_other", other, { precision: "month", start: "2024-12" }),
    visit("visit_2025", place, { precision: "year", start: "2025" }),
  ];
  const picked = api.pickVisitForPlaceYear(olderFirst, place, "2024");
  if (picked !== "visit_sep") {
    fail("应按结束时间取该年最近到访，实际：" + picked);
  } else {
    pass("数组顺序是旧→新时仍取 2024-09");
  }

  // 2. 有 end 时用 end，而不是 start。
  const byEnd = [
    visit("visit_early_span", place, {
      precision: "month",
      start: "2024-08",
      end: "2024-09",
    }),
    visit("visit_late_start", place, {
      precision: "month",
      start: "2024-10",
    }),
  ];
  if (api.pickVisitForPlaceYear(byEnd, place, 2024) !== "visit_late_start") {
    fail("无 end 时应以 start 作为新近键，10 月应压过 8–9 月");
  } else {
    pass("新近键为 end（无 end 则用 start）");
  }

  const spanNewer = [
    visit("visit_oct", place, { precision: "month", start: "2024-10" }),
    visit("visit_long", place, {
      precision: "month",
      start: "2024-02",
      end: "2024-11",
    }),
  ];
  if (api.pickVisitForPlaceYear(spanNewer, place, "2024") !== "visit_long") {
    fail("跨月到访应按 end 比较，11 月应晚于 10 月");
  } else {
    pass("跨月到访用 end 比较新近");
  }

  // 3. 同月并列时按 id 倒序，与列表排序一致。
  const tied = [
    visit("visit_aaa", place, { precision: "month", start: "2024-04" }),
    visit("visit_zzz", place, { precision: "month", start: "2024-04" }),
  ];
  if (api.pickVisitForPlaceYear(tied, place, "2024") !== "visit_zzz") {
    fail("同月并列应按 id 倒序，实际：" + api.pickVisitForPlaceYear(tied, place, "2024"));
  } else {
    pass("同月并列时较大的 id 胜出");
  }

  // 4. 跨年覆盖：start 在上年、end 在该年，应算该年记录。
  const cross = [
    visit("visit_cross", place, {
      precision: "month",
      start: "2023-12",
      end: "2024-01",
    }),
    visit("visit_2023_only", place, { precision: "month", start: "2023-06" }),
  ];
  if (api.pickVisitForPlaceYear(cross, place, "2024") !== "visit_cross") {
    fail("跨年到访应计入结束年");
  } else if (api.pickVisitForPlaceYear(cross, place, "2023") !== "visit_cross") {
    fail("跨年到访在起始年应取更晚结束的那条");
  } else {
    pass("跨年到访按覆盖年份计入");
  }

  // 5. 没有该年记录、年份未定、空输入。
  if (api.pickVisitForPlaceYear(olderFirst, place, "2022") !== "") {
    fail("没有该年记录时应返回空字符串");
  } else {
    pass("没有该年记录时返回空");
  }
  const unknownOnly = [
    visit("visit_unknown", place, { precision: "unknown" }),
    visit("visit_2025", place, { precision: "year", start: "2025" }),
  ];
  if (api.pickVisitForPlaceYear(unknownOnly, place, "2025") !== "visit_2025") {
    fail("应忽略 unknown 精度，仍能命中有年份的到访");
  } else if (api.pickVisitForPlaceYear(unknownOnly, place, "2024") !== "") {
    fail("unknown 精度不得算作某一年");
  } else {
    pass("unknown 精度不参与年份匹配");
  }
  if (api.pickVisitForPlaceYear(null, place, "2024") !== "") {
    fail("visits 为空时应返回空字符串");
  } else {
    pass("空 visits 返回空");
  }

  // 6. 路径解析 / 生成往返
  if (typeof api.parseFootprintsPath !== "function" || typeof api.buildFootprintsPath !== "function") {
    fail("应导出 parseFootprintsPath / buildFootprintsPath");
  } else {
    const cases = [
      ["/footprints/", { year: 0, place: "" }],
      ["/footprints/2024/", { year: 2024, place: "" }],
      ["/footprints/place/place_x/", { year: 0, place: "place_x" }],
      ["/footprints/2024/place/place_x/", { year: 2024, place: "place_x" }],
      ["/zh/footprints/2025/place/place_y", { year: 2025, place: "place_y" }],
    ];
    let pathOk = true;
    cases.forEach(function (c) {
      const parsed = api.parseFootprintsPath(c[0]);
      if (parsed.year !== c[1].year || parsed.place !== c[1].place) {
        fail("parseFootprintsPath(" + c[0] + ") => " + JSON.stringify(parsed));
        pathOk = false;
      }
      const built = api.buildFootprintsPath(c[1]);
      const round = api.parseFootprintsPath(built);
      if (round.year !== c[1].year || round.place !== c[1].place) {
        fail("build/parse 往返失败：" + built);
        pathOk = false;
      }
    });
    if (pathOk) pass("路径解析与生成往返正确");
  }

  if (typeof api.filterVisitsByYear !== "function") {
    fail("应导出 filterVisitsByYear");
  } else {
    const filtered = api.filterVisitsByYear(olderFirst, 2024);
    // olderFirst 里 2024 覆盖三条（含 other 地点）
    if (filtered.length !== 3) fail("filterVisitsByYear(2024) 应留下 3 条，实际 " + filtered.length);
    else if (api.filterVisitsByYear(olderFirst, 2025).length !== 1) {
      fail("filterVisitsByYear(2025) 应留下 1 条");
    } else pass("filterVisitsByYear 按年过滤");
  }

  if (typeof api.firstVisitYear !== "function") {
    fail("应导出 firstVisitYear");
  } else if (api.firstVisitYear({ years: [2025, 2024] }) !== 2024) {
    fail("firstVisitYear 应取最早年份");
  } else {
    pass("firstVisitYear 取最早年");
  }

  if (failed) {
    console.error("deeplink tests FAILED (" + failed + ")");
    process.exit(1);
  }
  console.log("ALL PASS — 深链选取与路径三态");
}

main();
