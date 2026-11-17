# 足迹（`/footprints/`）数据契约

「足迹」是「运动」「书影音」的归档姊妹页。数据是**手维护的公开清单**，真源在
`data/footprints/*.json`，不走 `viazure/life-data` 采集链；构建期由
`python scripts/build_footprints.py` 校验后切出 `static/data/footprints/*.json` 分片。

当前已落地阶段 A（数据与校验）与阶段 B（页面与列表）。高德地图、区划浅底填色在阶段 C；
B 阶段构建通过时 `/footprints/` 已可访问，但还没有地图。

## 1. 文件与实体

| 文件 | 实体 | Hugo 读取路径 | 作用 |
|------|------|---------------|------|
| `meta.json` | Meta | — | `schema`、`crs`、`updated` |
| `places.json` | Place | `hugo.Data.footprints.places` | 地点 |
| `visits.json` | Visit | `hugo.Data.footprints.visits` | 到访 |
| `photos.json` | Photo | `hugo.Data.footprints.photos` | 公开照片 |
| `article-links.json` | ArticleLink | `hugo.Data.footprints["article-links"]` | 地点 ↔ 游记小节 |
| `admin-codes.json` | 代码表 | — | 国家 ISO 3166-1 + 中国省级代码 |

四个实体都用「数组 + `id`」而不是 map，便于手写 diff 和稳定顺序。

示例数据（`sample: true`）里的地点、行程、坐标、照片地址全是占位，录入真实足迹时整体替换。
坐标只用明显虚构的 `lat: 1.0, lng: 1.0` 这类点，不写真实行程。

### ID

ID 全局唯一（跨实体也不能撞），形状写死：

- `^place_[a-z0-9_]+$`
- `^visit_[a-z0-9_]+$`
- `^photo_[a-z0-9_]+$`

ID 一旦公开就是冻结的：改地点名可以，改 ID 会让旧深链与文章引用失效。

### Place

| 字段 | 必填 | 说明 |
|------|------|------|
| `id` | 是 | `place_*` |
| `name` | 是 | 展示名 |
| `region` | 否 | 自由文本，比地点名更细的区位（如「示例市示例区」） |
| `admin` | 否 | `{country, province?}`，见下 |
| `public_location` | 否 | `{lat, lng, crs, granularity}` 或 `null` |

`admin` 是**嵌套对象**：`country` 为 ISO 3166-1 alpha-2，`province` **可选**，只在要做省级
点亮时填写。纯国家地点（只有 `country`）不得因为缺 `province` 而失败。`province` 形如
`CN-42`，前缀必须与 `country` 一致，且要落在 `admin-codes.json` 里。

`public_location` 是**公开**坐标，属于白名单字段。`crs` 必须显式写 `WGS84`（缺 `crs` 直接拒绝，
未知制式不上图），纬度 `-90..90`、经度 `-180..180`。没有坐标的地点仍进列表、仍可点亮区划；
`null` 与省略都表示无坐标。

### Visit

| 字段 | 必填 | 说明 |
|------|------|------|
| `id` | 是 | `visit_*` |
| `place_id` | 是 | 必须存在 |
| `when` | 是 | `{precision, start, end?, tz?}` |
| `note` | 否 | 一句话备注 |

### Photo

| 字段 | 必填 | 说明 |
|------|------|------|
| `id` | 是 | `photo_*` |
| `asset` | 是 | 公开地址，见 §3 |
| `caption` | 否 | 说明文字 |
| `visit_id` / `place_id` | 至少一个 | 两者都给时，所属地点必须一致 |

### ArticleLink

| 字段 | 必填 | 说明 |
|------|------|------|
| `article_ref` | 是 | 内容路径，见 §4 |
| `fragment` | 是 | 手写的小节片段（不含 `#`） |
| `place_ids` | 是 | 非空数组，一篇文章里同一个地点只登记一条 |
| `visit_ids` / `photo_ids` | 否 | 必须属于 `place_ids` 里的地点 |

## 2. 时间精度

`when.precision ∈ {year, month, day, minute, unknown}`。

| precision | `start` 形状 | 例 |
|-----------|--------------|----|
| `year` | `YYYY` | `2023` |
| `month` | `YYYY-MM` | `2025-09` |
| `day` | `YYYY-MM-DD` | `2024-04-06` |
| `minute` | `YYYY-MM-DDTHH:MM` | `2025-07-01T09:30` |
| `unknown` | 不填 | — |

- **不补 `-01`**：只到月就写 `2025-09`，不要写成 `2025-09-01`；写成长形状会被格式校验拒绝。
- 精确到时刻只有 `minute` 这一个名字，**不用 `datetime` 别名**。
- 日期必须是真实日历日（`2024-02-31` 会被拒）。
- `end` 可选，填写时不得早于 `start`；`end` 跨年合法，该到访会出现在相交的每个年份分片。
- `tz` 可选，IANA 名称（`Asia/Shanghai`）或偏移（`+08:00`）。
- `precision: "unknown"` 是**合法状态**：不报错、不猜年份，`start`/`end` 必须留空，进入
  `year-unknown.json` 与 index 的 `unknown` 桶，不塞进任何 `year-YYYY.json`。

## 3. 公开图片

- 必须 `https://`，域名必须在白名单内（当前只有 `webpimg.viazure.cc`）。
- 扩展名 ∈ `.jpg` `.jpeg` `.png` `.webp` `.avif`；**`heic` / `heif` 一律拒绝**，仓库里也不得出现
  `*.HEIC` / `*.HEIF`。
- 构建**不下载、不解析**远端图，也不读 EXIF/XMP/IPTC。门禁只保证 URL 形态、域名、扩展名、
  仓库无 HEIC；**不能**据此宣称 CI 已证明 WebP 已去定位。剥 EXIF 的证据在私有管线。

## 4. `article_ref` 规范

用内容路径，例如 `posts/life/2024-journey`：

- 无前导斜杠；
- 不含 `content/zh/`；
- 不含 `.md`；
- 必须能解析到 `content/zh/<article_ref>.md`。

搬文章时必须同步改清单——Hugo 的 alias 不会自动修清单里的内部引用。

`fragment` **手写**，不由标题自动生成：Hugo 会把标点与 emoji 去掉（`### 乾元山（金光洞、银光洞）`
→ `乾元山金光洞银光洞`，`### 龙泉山🚶` → `龙泉山`），所以只认清单里写的片段。片段不得含空白
或 `# ? % < > " ' \`。

## 5. 隐私分层

| 层 | 在哪里 | 规矩 |
|----|--------|------|
| 公开坐标 | `place.public_location` | 唯一允许出现 `lat`/`lng` 的地方；显式 `WGS84` |
| 公开图片 | `photo.asset` | 白名单域名 + 非 HEIC；图已由私有管线去过定位 |
| 私有 | 仓库外 | 原片、EXIF/GPS、暂存目录、清单片段生成器都不进本仓库 |

泄露扫描只拦三件事，**不误伤** `public_location` 里的公开 `lat`/`lng`：

1. EXIF/GPS 原结构键名（`exif`、`gps`、`gpslatitude` …）与 `exif_checked`；
2. `lat`/`lng`/`latitude`/`longitude` 出现在 `public_location` 以外；
3. 本地路径（`D:\...`、`/Users/...`、`~/...`）与 front matter 里的坐标键。

`exif_checked` 不写进公开契约，也不出现在静态产物：那是流程勾选，会过期，还会造成
「字段为 true 即已去定位」的假安心。

## 6. 分片

`scripts/build_footprints.py` 是独立脚本（不塞进 `emit_page_shards.py`），校验通过后写出：

| 文件 | 内容 |
|------|------|
| `static/data/footprints/index.json` | `{schema, crs, updated, years（倒序）, default_year, places[], unknown?}` |
| `static/data/footprints/year-YYYY.json` | 该年地点行（同年同地一行、按最近到访倒序）、`lit` |
| `static/data/footprints/year-unknown.json` | 只有 `unknown` 到访的地点行与 `lit`；**总会生成** |

- 行结构：`{id, name, region?, admin?, public_location, visits[], photos[], articles[], visited_at}`。
  `visits[]` 是 `{id, when, label, span?, note?}`，`photos[]` 是 `{id, asset, caption?, visit_id?, place_id?}`，
  `articles[]` 是 `{article_ref, fragment, title?}`。
- `label` 是**构建期格式化好**的到访日期（`2024年4月`、`2025年7月1日 09:30`），保留真实精度、不补
  `-01`；`span` 只在跨日/跨月时出现。SSR 与前端共用这一份文字，不要在前端重写日期格式。
- `visited_at` 是该行在这一年最近一次到访的 `label`，行首「次行」直接用它。
- `articles[].title` 取文章 front matter 的 `title`，列表里用来替代泛称「文章」。
- index 里每个地点带 `years`（倒序，出现过该地点的年份）与 `unknown: true`（有年份未定的到访）；
  深链只给地点不给年份时，用它列出年份清单，不猜最近一年。
- 跨年到访在相交的每个年份分片里都出现，但带同一个 `visit_id`，前端不做重复计数。
- 无坐标地点 `public_location` 为 `null`，仍在该年列表里、仍计入 `lit`。
- `lit` 是该年 `admin` 代码并集：`{countries: [{code, name}], provinces: [{code, name}], short: [...]}`。
  `short` 是名单行用的短名（去掉「省」「自治区」等后缀、有省就不混国名），阶段 B 的
  「本年去过：湖北、四川」直接取它。
- `default_year` 是最近有记录的年份；没有任何有年份到访时为 `null`。
- 每次写入前会清掉旧的 `year-*.json`，删年后不留残片。

`static/data/` 整体被 gitignore，分片是构建产物：CI 在 `hugo` 之前生成，本地预览也要先跑一次脚本。

## 7. 校验与失败行为

`python scripts/build_footprints.py` 任一处不合契约即**非零退出，不写半成品**，并逐条打印问题：

- `schema` 版本、必填字段、ID 形状与全局唯一；
- 外键：`visit.place_id`、`photo.visit_id`、`photo.place_id`↔`photo.visit_id` 一致、
  `article-links` 的 `place_ids`/`visit_ids`/`photo_ids`；
- `when` 精度与格式匹配、日历合法、`end >= start`、跨年合法；
- `admin` 代码落在 `admin-codes.json`，`province` 可选且须属于 `country`；
- `public_location` 的 `crs` 显式且为 `WGS84`、范围合法；
- `article_ref` 路径规范 + 文章存在 + `fragment` 非空且无非法字符；
- 图片 URL 形态、域名白名单、扩展名、仓库内无 HEIC；
- 泄露扫描（§5）。

回归测试：`python scripts/test_footprints.py`（直接跑，不用 pytest），覆盖重复 ID、断外键、
未知精度、可选 province、`article_ref` 规范、公开坐标不被泄露扫描误伤、拒绝 HEIC、年份未定分片。

## 8. 页面与文末轻链（阶段 B）

- 页面：`content/zh/pages/footprints.md` + `layouts/page/footprints.html`。
  SSR 只渲染默认年份（最近有记录年；一个年份都没有时退到「年份未定」），其余年份由
  `layouts/_partials/footprints-lazy.html` + `assets/js/footprints.js` 切到才 fetch。
- 年份控件是 chips（隐藏 radio + `label[for]`，选中态 `input:checked + label`），倒序；
  超过 6 个年份时，多出的收进运动页同款 `year-dd` 下拉；「年份未定」单独一档。
- 列表：同年同地一行，主为地名，次为该年最近到访日期（`visited_at`），辅为照片数与文题。
  展开后是 `details`，缩略网格手机 2 列 / 桌面最多 3 列，格子下限 72px（**必须 >48px**，
  否则现有灯箱的 `isContentImage` 会跳过）。缩略图是 `<img>` 且**不能**被 `<a>` 包住。
- 空态：没有照片就不渲染 `.fp-shots`，没有文章就不渲染 `.fp-articles`，不写「暂无…」；
  没有坐标的地点照常出现在列表里，也不提示「无坐标」。
- 名单行：`.fp-lit` 一行文字（`lit.short`），不做徽章墙。
- 深链：`/footprints/?year=2024&place=place_xxx`（只有到访时 `&visit=visit_xxx`）。
  无效 `year`/`place` 在列表顶 `.fp-status[role=status]` 给提示，不静默跳走；
  只给地点不给年份时，列出该地点出现过的年份，不猜最近一年。状态用 `history.replaceState`
  回写（不污染后退栈），`popstate` 恢复。
- 文末轻链：`layouts/_partials/footprints-link.html`，由 `layouts/single.html` 在正文后、
  目录前调用。对当前文做一次线性匹配，命中才输出；未命中不输出任何节点（**不要空分隔线**）。
- 样式：`assets/sass/_footprints.scss`（`fp-` 前缀，走 `page-footprints.scss`）与
  `assets/sass/_footprints-link.scss`（正文页，只能用 `_variables.scss` 的主题变量，走 `main.scss`）。

## 9. 日常改动

```
python scripts/build_footprints.py       # 校验 + 写分片
python scripts/test_footprints.py        # 回归测试
hugo                                     # 构建
node scripts/check_footprints_page.js public              # SSR 结构与灯箱钩子
python scripts/build_footprints.py --check-fragments public   # 手写锚点
hugo server                              # 预览
```

新增地点/照片/文章链接时先改 `data/footprints/*.json`，再跑上面几条。要新增国家或省级代码，
先补 `admin-codes.json` 一行，否则构建失败。分片 URL、字段对照另见
[lazy-shards.md](./lazy-shards.md) 与 [ssr-js-fields.md](./ssr-js-fields.md)。

`--check-fragments` 必须在 `hugo` 之后跑：它直接读 `public/` 里的 `id="..."` 核对手写片段，
不在未构建的 lint 里重实现 Hugo 的 slug（`### 龙泉山🚶` → `龙泉山` 这类规则）。
