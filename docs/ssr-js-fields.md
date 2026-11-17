# SSR / JS 字段对照

默认年份/Tab 由 Hugo SSR 输出；其余切片来自 `static/data` + 前端模板。
**改字段或 markup 须同步**：emit（若新增）→ SSR 模板 → JS `render*`。

## 运动 · `workout-card.html` ↔ `workouts-lazy.html` `renderCard`

| 字段 | SSR | JS | 说明 |
|------|-----|----|------|
| `name` | `kind-{{ $c.name }}` | `kind-` + esc(c.name) | kind class |
| `label` | `.name` | esc(c.label) | 展示名 |
| `date` / `time` | `<time datetime>` | 同左 | time 可选 |
| `km` | metric km | toFixed(2) | 距离 |
| `clock` / `clock_unit` | duration metric | 同左 | 运动时长（duration），勿当会话状态 |
| `pace` | mm:ss /km | paceLabel | 秒 |
| `hr` / `elev` | tip only | tip only | 心率 / 海拔 |
| `has_trail` / `idx` / `icon` | svg.rmap 或 .ico | 同左 | 轨迹由 track-script IO |
| `run_id` / `hr_max` / `kcal` | `data-wk` JSON | renderCard 同左 | Session Clock 的 id / 指标 |
| `has_splits` | `data-wk`（仅 true 时写入） | renderCard 写入 `!!c.has_splits` | 仅跑步，且构建期确认 `splits/{run_id}.json` 存在；详情「分段分析」用 |
| `session`（精简） | `data-wk`：`has_session`、`moving`、`hr_avg`、`hr_max`、`kcal`、`elev`，**不含 bars/hr** | `slimSession()` | 仅列表摘要 |
| `session`（完整） | 不在 attribute 里；年份分片 → `__wkIndexItems` | 同左 | Clock 用的 `bars`（48）+ `hr`（48），以及 `source` / `estimated` / `empty_reason` |
| `moving` | 写入 `data-wk` | 同左 | 秒，用于 elapsed / core |

事件：`fillYear` 或 SSR `indexYearData` 后派发 `workouts:year-loaded`（`detail.year`）；`track-script` 重新 observe `.rmap`；Clock 会 hydrate mini 时钟。

### Session 结构同步

改 `session` 字段或 markup 须同步：**emit + SSR `workout-card` + `renderCard`/`slimSession` + 详情壳**（`session-clock-script.html` + `assets/js/session-clock.js`）。见 [session-clock.md](./session-clock.md)。

## 书影音 · `media.html` ↔ `media-lazy.html`

| 表面 | SSR | JS |
|------|-----|-----|
| NeoDB 卡片 | `media-card` | `mediaCard` |
| 想看/想读 | `media-want` | `mediaWant` |
| 评分 | `media-grade` | `mediaGrade` |
| 日期 | `media-date` | `mediaDate` |
| 音乐行 | board `<li>` | `musicRow` |
| 最近听 | timeline | `timelineCover` + shell |
| 封面 onerror | `cover-broken` + 1x1 gif | `coverImg` / `timelineCover` 同左 |

### `note_html` 安全

- 构建：`scripts/paths.py` `note_html()` 先全量转义，再回填白名单
  `<a href="https?://..." rel="nofollow noopener" target="_blank">...</a>`。
- SSR：`{{ . | safeHTML }}`（信任构建产出）。
- 前端：**禁止**直接插入 `item.note_html`；须用 `safeNoteHtml(...)`。

## 分片约定

见 [lazy-shards.md](./lazy-shards.md)。

## 足迹 · `footprints-place-row.html` ↔ `footprints.js` `renderRow`

索引 `index.json`：`years`（倒序）、`default_year`、`places[]`（`id`/`name`/`region?`/`admin?`/`years?`/`unknown?`）、
可选 `unknown.count`。`places[].years` 是该地点出现过的年份（倒序），`unknown: true` 表示有年份未定的到访；
深链只给地点不给年份时靠它列年份清单。

年份分片 `year-{YYYY}.json` 与 `year-unknown.json` 的 `places[]` 每行：

| 字段 | 说明 |
|------|------|
| `id` / `name` / `region?` / `admin?` | 与 `Place` 同形；`admin` 为 `{country, province?}` |
| `public_location` | `{lat, lng, crs: "WGS84", granularity}` 或 `null`；无坐标不打点、不提示 |
| `visits[]` | `{id, when, label, span?, note?}`；`label` 是构建期格式化好的日期（`2024年4月`），`when.precision` 保留原值，展示时不补 `-01` |
| `visited_at` | 该行当年最近一次到访的 `label`，行首次行直接用 |
| `photos[]` | `{id, asset, caption?, visit_id?, place_id?}` |
| `articles[]` | `{article_ref, fragment, title?}`；`title` 用于替代泛称「文章」 |
| `lit`（分片级） | 该年 `admin` 代码并集：`{countries: [{code, name}], provinces: [{code, name}], short: [...]}` |

SSR 与 JS 的对应关系：

| 表面 | SSR | JS |
|------|-----|----|
| 地点行 | `footprints-place-row.html` | `renderRow` |
| 名单行 | `.fp-lit`（SSR 出默认年份的 `lit.short`） | `renderLit` |
| 无效深链提示 | `.fp-status[role=status]` | `setStatus` |
| 年份 chips | `footprints.html` 的 `input[name=fpyear]` + `label` | `showChip` / `setChecked` |

改字段或 markup 须两边一起改；`node scripts/check_footprints_page.js public` 只断言 SSR 侧结构，
不覆盖前端渲染。契约、精度与隐私分层见 [footprints.md](./footprints.md)。
