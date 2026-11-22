# 足迹（`/footprints/`）数据契约

「足迹」是「运动」「书影音」的归档姊妹页。数据是**手维护的公开清单**，真源在
`data/footprints/*.json`，不走 `viazure/life-data` 采集链；构建期由
`python scripts/build_footprints.py` 校验后切出 `static/data/footprints/*.json` 分片。

当前已落地阶段 A（数据与校验）、阶段 B（页面与列表）与阶段 C2/C3（腾讯主图 + Mapbox 备用）。
区划浅底填色仍缺合规资产（见 §9.5）。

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
坐标用明显取整的虚构点（国内如 `30.0, 114.0`），不写真实行程。境外占位若仍需测试，放在
`scripts/fixtures/`（例如 `footprints-overseas-example.json`），不要混进 `data/footprints/`
默认清单，也不要写进默认年份分片。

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

- **远程**：必须 `https://`，域名必须在白名单内（当前只有 `webpimg.viazure.cc`）。
  扩展名 ∈ `.jpg` `.jpeg` `.png` `.webp` `.avif`。
- **站点内示例/本地图**：允许根相对路径，必须以 `/images/footprints/` 开头，不得是 `//`，
  不得含 `..`；扩展名仅 `.jpg` `.jpeg` `.png` `.webp`（不含 `.avif`）。随机外域仍拒绝。
- **`heic` / `heif` 一律拒绝**，仓库里也不得出现 `*.HEIC` / `*.HEIF`；`.gif` 也不接受。
- 构建**不下载、不解析**远端图，也不读 EXIF/XMP/IPTC。门禁只保证 URL 形态、域名/路径、扩展名、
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
| 公开图片 | `photo.asset` | https 白名单域名，或 `/images/footprints/` 相对路径；非 HEIC；图已由私有管线去过定位 |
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
| `static/data/footprints/all.json` | 浏览主数据：`visits[]`（跨年时间流）+ `places[]`（地图一地一钉）+ `lit` |
| `static/data/footprints/year-YYYY.json` | 仍生成（兼容/筛选预留）；该年地点行、`lit` |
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
  SSR 直接渲染 `all.json` 的全部到访时间流；地图钉子用同文件的 `places[]`。
  **没有**底部年份胶囊、「年份未定」芯片或「全部」年份芯片；年份筛选本轮不做。
- 列表标题与桌面开关文案为「记录」。一行 = 一次到访（同地多次 = 多行），按结束时间倒序；
  `precision: unknown` 排在末尾且不写日期、不标「年份未定」。行内：地名 + 中文日期、可选
  `region` / `note`（约 3 行截断）、照片缩略（直接露出，最多 3 张 +`N`）、文章链。
  缩略图是 `<img class="fp-shot">`（72–96px，**必须 >48px**）且**不能**被 `<a>` 包住。
- 大图：复用全站 `lightbox-init.js`（`window.SiteLightbox`），不另做足迹查看器。
  点击收集器认 `article .page-content img`（文章页）与 `.fp-shot`（足迹页）；**不要**放宽成
  `.page-content img`。`.fp-shot` 的左右切换范围是同一 `.fp-row`（**一条到访**），不串同地其它到访。
  地图照片钉走同一公开入口，用该钉封面到访的 `photos`。离开足迹页时关掉灯箱。
- 空态：没有照片/说明/文章就不渲染对应块，不写「暂无…」；无记录时列表一句「还没有记录。」；
  没有坐标的到访照常出现在列表里，点行不移动地图、不报错。
- 深链：`/footprints/?visit=visit_xxx` 或 `?place=place_xxx`（定位到该地封面/最近到访）。
  旧的 `?year=2024&place=` 仍可作回退：按结束时间（无 end 则用 start）选该地在该年的最近到访，不依赖数组顺序；跨年记录按覆盖年份计入。对不上则提示「没有这一年的记录。」
  无效参数在列表顶 `.fp-status[role=status]` 给提示。状态用 `history.replaceState` 回写。
- 列表在标题下有一行安静名单（`去过：湖北、四川…`），来自 `all.json` 的 `lit.short`，不依赖区划浅底资产。无公开坐标时地图保持中国范围默认视野，并提示「还没有可上图的地点。」
- 文末轻链：`layouts/_partials/footprints-link.html`，由 `layouts/single.html` 在正文后、
  目录前调用。对当前文做一次线性匹配，命中才输出；未命中不输出任何节点（**不要空分隔线**）。
- 样式：`assets/sass/_footprints.scss`（`fp-` 前缀，走 `page-footprints.scss`）与
  `assets/sass/_footprints-link.scss`（正文页，只能用 `_variables.scss` 的主题变量，走 `main.scss`）。

## 9. 地图（阶段 C2 / C3）

### 9.1 坐标系

清单存 **WGS84**，只有**腾讯底图**路径在进入地图前用 `assets/js/gcj02.js` 转一次 GCJ-02
（点位与边界都是）。Mapbox 备用底图直接用 WGS84 原值，**不转**。同一视图不混用两套制式。

转换集中在这一个文件，别的模块不得自行换算；`node scripts/test_gcj02.js` 断言加偏是百米级、
境外原样返回、`fromPublicLocation` 只接受显式 `crs: "WGS84"`。
不要假设相机 EXIF 里的 GPS 已经是 GCJ-02——清单契约只允许 WGS84。
腾讯的坐标类型是 `TMap.LatLng(lat, lng)`（纬度在前，与 GeoJSON 相反）。

### 9.2 Key 与降级

- 两个 Key 都只从环境变量注入，仓库不存明文、也不放 config 下的 secrets 文件：

  ```
  HUGO_PARAMS_FOOTPRINTS_MAP_TENCENTKEY=...   # 腾讯位置服务 JS API GL 的 Web 端 key（主图）
  HUGO_PARAMS_FOOTPRINTS_MAP_MAPBOXTOKEN=...  # Mapbox public token（pk. 开头，备用）
  ```

  环境变量名分别是 `FOOTPRINTS_TENCENT_KEY` / `FOOTPRINTS_MAPBOX_TOKEN`（见 `.env.example`）。
  两者都是受域名白名单约束的可公开凭据；页面**不得**调用 PlaceSearch / Geocoder，
  也不得加载腾讯的 `libraries=service`，更不得出现腾讯 `servicesk` 或 Mapbox `sk.`。
- 两个 Key 都没有时：`footprint-map.html` 直接渲染 `data-fp-map-state="failed"`，
  `footprints-map.js` 立刻保持一行「地图加载失败 重试」（按钮 `disabled`），
  不请求任何外部脚本、不发坐标，画布保持原尺寸，中央给出可重试的失败态，不把地图收成一行。
- 有 Key 但脚本加载失败/超时（45s）：画布保持原尺寸，中央给出可重试的失败态；列表、名单行、文章链完全可用。
  加载过程中显示不抢眼的「地图加载中…」，避免长时间空白后突然失败。
- 选路（页面/会话级，不是年份级）：有腾讯 Key 且本会话腾讯未失败 → `tencent`（原因
  `default`）；否则有 Mapbox token → `mapbox`（若因腾讯失败降级则原因 `fallback-error`）。
  **不因境外点改走 Mapbox**；切年不得重选 provider，也不得换底图皮肤——已有可用地图时
  只重画点位/边界。腾讯脚本或创建失败 → **单向**降级 Mapbox，同一会话不再回退腾讯；
  Mapbox 也失败才算失败态。源数据继续存 WGS84；渲染时按当前 provider 转显示坐标
  （腾讯→GCJ-02，Mapbox→WGS84）。
- 瓦片首屏：Mapbox `style.load` / 腾讯就绪后先 `resize`，再等到 `idle`（或腾讯 `tilesloaded`）后才 `fitBounds`，
  避免「有图钉、底图空白」。
- 官方 LOGO / 版权标识一律保留（腾讯默认控件、Mapbox `attributionControl`）。
- 地图脚本懒加载：`IntersectionObserver` 滚到地图附近才加载，不阻塞首屏。

### 9.3 尺寸与布局

足迹页是**铺满视口的整幅地图**（`100dvh`，含 safe-area），不再为顶栏预留实心白边，也不把地图缩进 720px 正文栏。标题栏改成浮在地图上的半透明毛玻璃胶囊（浅/深约 0.58 / 0.52 + `blur(20px)`，需透出底图纹理；桌面默认大胶囊，空间不够或收起/窄屏为左上小胶囊）；页脚与回到顶部按钮隐藏。

| 场景 | 地图 | 控件与列表 |
|------|------|------------|
| 桌面 >768px | 铺满视口 | 标题栏左上；记录列表右侧约 1/4 宽浮层，可关；自定义 +/- 贴地图下沿 |
| 768px 及以下 | 约占视口上半（约 78vh，下限 22rem），顶到屏幕上沿 | 标题栏为左上小胶囊；列表在地图下方；地图右上不放「记录」开关 |
| 视口高 ≤500px（含手机横屏） | 再降一档，但不缩成小卡片 | 同上 |

失败或没有可用 Key 时，画布保持原尺寸，中央给出「地图加载失败，重试」，列表仍可浏览。

### 9.4 交互

- 滚轮永不劫持页面：腾讯 `scrollable: false`，Mapbox `scrollZoom: false`。
  桌面可以直接拖动，并用地图上的放大/缩小按钮变焦。
- 触摸端（`hover: none` + `pointer: coarse`）默认锁住拖动（腾讯 `draggable: false`、
  Mapbox `dragPan: false`），地图内右下角一颗 44px 的 pill 切换「启用地图拖动 / 锁定地图」；
  桌面不出现这颗按钮（样式必须尊重 `hidden`，不能用 `display: inline-flex` 盖掉）。
  pill 与缩放按钮在列表打开时让到浮层左侧，避开署名区。
- 标记（两家同一套 DOM + CSS）：
  - **有照片**：圆形照片钉（桌面 56px + 3px 白边 = 62px，窄屏 48+3×2=54；锚点在圆心；
    封面为「有照片的最近到访」的第一张）。点击开该到访灯箱并选中/滚到对应行，**不再**弹气泡。
  - **无照片**：22×28 水滴钉；点击选中该地最近到访并定位，不开灯箱（气泡不再做主路径）。
  - 允许轻叠；半直径内 2–3 点扇形错位；超过 3 点收成聚合钉（封面 + 右下角计数）。
    点聚合钉：缩放到刚好分开（`maxZoom: 12`）；已到上限仍重叠则滚到组内最近到访，有图则开灯箱。
  - 规划纯函数在 `footprints-map-plan.js`；`fitBounds` 留白按照片钉与列表/「记录」开关计。
  - 钉子定位 transform 与悬停 scale 分开（`.fp-pin-wrap` / `.fp-pin`），避免缩放时飞入。
  - **点记录定位**（只改列表点选，不改收起/展开菜单）：过远时缓动到约 zoom 10 看周边（不硬推 12）；
    已在舒适框（缩放够近 + 扣除列表边距后的像素区）内则只高亮不移动。同地换行、无公开坐标、
    再点已选中：地图不动。腾讯走 `easeTo(mapStatus, {duration})`（约 600ms；`prefers-reduced-motion`
    时 duration 0 / `setCenter`+`setZoom`）；左偏列表用**目标 zoom** 的经度增量，不用当前投影。
    Mapbox 仍用自家 `easeTo`（含 offset）。
- 深色：腾讯用**官方内置主题** `mapStyleId: "DARK"`，切主题 `setMapStyleId("DARK"/"LIGHT")`；
  Mapbox 用 `streets-v12` ↔ `dark-v11`，切主题 `setStyle`。`html.dark` 与系统暗色都切；
  切主题只改样式，不重挂地图（避免闪白）。淡入走 `prefers-reduced-motion`，降级时无淡入。
  照片钉白边浅/深都近白，不随底图换成深色相框。
- 索引图保持 2D：俯仰 0、不可旋转（腾讯 `viewMode: "2D"`，Mapbox `dragRotate: false`）。
- 容器 `aria-label` 声明「地图，可用下方列表替代」。

### 9.5 区划浅底（**未落地，仍缺资产**）

计划要求自己托管、来源清晰、允许静态站再分发的粗粒度边界（国家 + 中国省界），
放在 `static/geo/v1/` 并配 `LICENSES.md`。本轮**仍然没有**落地，原因：

- 国内底图（腾讯与高德一样）使用官方审图边界；Natural Earth（公有领域）把台湾列为独立的
  「中华民国 / Sovereign country」要素，藏南等处的画法与官方不一致。叠加到国内底图上
  既会明显错位，也会踩边界政策红线，属于「用可疑数据凑合」。
- DataV / 阿里云地理边界等国内常见来源的再分发许可不明确，按计划不得使用。

因此浅底本轮仍未落地；`footprint-map.html` 的 `data-geo-asset` 为空时地图只上点位、不铺浅底
（代码路径已就绪，填上合规资产即可启用）。「本年去过」名单行随年份条一并撤下。
补资产时还要：单色 tint（不按省换色）、浅底色由 `_footprints.scss` 的
`--fp-map-fill` / `--fp-map-stroke` 下发（脚本不另写色值）、亮色 `fillOpacity 0.10–0.12` /
`strokeOpacity 0.28–0.35`、暗色 `0.18–0.20` / `0.40–0.45`、`/geo/v1/*` 单独长期缓存、
`LICENSES.md` 记来源/版本/争议边界政策。腾讯路径铺 GCJ-02 后的边界，Mapbox 路径铺 WGS84 原值。

## 10. C1 小样页

`content/zh/pages/footprints-sample.md` + `layouts/page/footprints-sample.html`：
**`draft: true`**，且 `sitemap.disable`，生产 `hugo` 构建不产出、不进导航、不被搜索抓；
本机核对用 `hugo server --buildDrafts` 打开 `/footprints-sample/`。
它复用正式地图容器与适配层，用同一批公开示例数据验证转换、亮暗、手势与失败重试。
首版发布前不需要撤掉（draft 天然不发布），但不要给它加菜单项。

## 11. 日常改动

```
python scripts/build_footprints.py       # 校验 + 写分片
python scripts/test_footprints.py        # 回归测试
hugo                                     # 构建
node scripts/check_footprints_page.js public              # SSR 结构与灯箱钩子
node scripts/test_gcj02.js                               # WGS84→GCJ-02 纯函数
node scripts/test_footprints_map.js                      # 地图适配层（腾讯主图 / Mapbox 备用）
node scripts/test_footprints_deeplink.js                 # 旧深链 year+place 取该年最近到访
python scripts/build_footprints.py --check-fragments public   # 手写锚点
hugo server                              # 预览
hugo server --buildDrafts                # C1 小样 /footprints-sample/
```

地图相关的本地预览要带 Key 的环境变量（不写进仓库、不打印到日志）：

```
$env:HUGO_PARAMS_FOOTPRINTS_MAP_TENCENTKEY="..."   # PowerShell
$env:HUGO_PARAMS_FOOTPRINTS_MAP_MAPBOXTOKEN="..."
hugo server
```

腾讯官方 JS GL 允许 localhost 预览，不必改 hosts；国内底图用 localhost 即可，
真机与线上还需要在腾讯控制台把正式域名加进白名单（见 §9.2）。

新增地点/照片/文章链接时先改 `data/footprints/*.json`，再跑上面几条。要新增国家或省级代码，
先补 `admin-codes.json` 一行，否则构建失败。分片 URL、字段对照另见
[lazy-shards.md](./lazy-shards.md) 与 [ssr-js-fields.md](./ssr-js-fields.md)。

`--check-fragments` 必须在 `hugo` 之后跑：它直接读 `public/` 里的 `id="..."` 核对手写片段，
不在未构建的 lint 里重实现 Hugo 的 slug（`### 龙泉山🚶` → `龙泉山` 这类规则）。
