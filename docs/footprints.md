# 足迹（`/footprints/`）数据契约

「足迹」是「运动」「书影音」的归档姊妹页。数据是**手维护的公开清单**，真源在
`data/footprints/*.json`，不走 `viazure/life-data` 采集链；构建期由
`python scripts/build_footprints.py` 校验后切出 `static/data/footprints/*.json` 分片。

当前已落地阶段 A（数据与校验）、阶段 B（页面与列表）与阶段 C2/C3（腾讯主图 + Mapbox 备用）。
市界迷雾已落地（见 §9.6）；省级区划浅底仍另论（见 §9.5）。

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
| `video` | 否 | 可选实况配对短视频（H.264 MP4），见 §3；无则按普通静图处理 |
| `caption` | 否 | 说明文字 |
| `visit_id` / `place_id` | 至少一个 | 两者都给时，所属地点必须一致 |
| `public_location` | 否 | 与地点同形；有则地图优先按照片 GPS 出钉（近距合并），无则回退地点钉 |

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
- **可选实况短视频（`video`）**：采用「静图封面 + 配对短视频」拆分方案，不在浏览器端解析
  Apple Live Photo 或安卓 Motion Photo 原件。远程必须 `https://`（白名单 `viazure.cc` 及子域，
  如 `webpimg.viazure.cc`），本地样例允许 `/images/footprints/` 根相对路径（禁 `//` 与 `..`）；
  扩展名仅接受 `.mp4`（建议 H.264、静音轨；灯箱播放时亦会强制 `muted`），拒绝 `.heic`/`.heif`/`.mov`/`.pvt`。
  实况拆分（输出封面静图 + MP4）由私有照片管线在仓库外完成。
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
| 公开坐标 | `place` / `photo` 的 `public_location` | 唯一允许出现 `lat`/`lng` 的地方；显式 `WGS84` |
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
| `static/data/footprints/index.json` | `{schema, crs, updated, years（倒序）, default_year, places[], year_lit?, unknown?}` |
| `static/data/footprints/all.json` | 浏览主数据：`visits[]`（跨年时间流）+ `places[]`（地图一地一钉）+ `lit` |
| `static/data/footprints/year-YYYY.json` | 仍生成（兼容/筛选预留）；该年地点行、`lit` |
| `static/data/footprints/year-unknown.json` | 只有 `unknown` 到访的地点行与 `lit`；**总会生成** |

- 行结构：`{id, name, region?, admin?, public_location, visits[], photos[], articles[], visited_at}`。
  `visits[]` 是 `{id, when, label, span?, note?}`，`photos[]` 是 `{id, asset, video?, caption?, visit_id?, place_id?}`，
  `articles[]` 是 `{article_ref, fragment, title?}`。
- `label` 是**构建期格式化好**的到访日期（`2024 年 4 月`、`2025 年 7 月 1 日 09:30`），数字与中文之间留空格，保留真实精度、不补
  `-01`；`span` 只在跨日/跨月时出现。SSR 与前端共用这一份文字，不要在前端重写日期格式。
- `visited_at` 是该行在这一年最近一次到访的 `label`，行首「次行」直接用它。
- `articles[].title` 取文章 front matter 的 `title`，列表里用来替代泛称「文章」。
- index 里每个地点带 `years`（倒序，出现过该地点的年份）与 `unknown: true`（有年份未定的到访）。
- `year_lit`：`{"2024": {"provinces": [{code,name}], "visits": n, "places": n}, ...}`，与 `years` 键对齐。
  切年时把该年 `provinces` 交给地图浅底；面板头用 `visits` / `places` 计数。**不**再渲染省名文字名单。
- 跨年到访在相交的每个年份分片里都出现，但带同一个 `visit_id`，前端不做重复计数。
- 无坐标地点 `public_location` 为 `null`，仍在列表里、仍计入 `lit` / `year_lit`，但不上图。
- `all.json` / 年份分片的 `lit` 仍是 `{countries, provinces, short}`；页面省域浅亮优先读 `year_lit`（总览用 `all.lit`）。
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

## 8. 页面与文末轻链（地图舞台）

- 页面：`content/zh/footprints/`（`_index.md` + `_content.gotmpl` content adapter）+
  `layouts/page/footprints.html`。构建期生成四类路径，刷新/分享不 404：
  - `/footprints/` 总览
  - `/footprints/{year}/` 按年
  - `/footprints/place/{id}/` 地点
  - `/footprints/{year}/place/{id}/` 年 + 地点
- 布局：全屏地图舞台 + **底栏年份图例**（全部 + 有记录年份倒序，真实 `<a>`）+
  **右侧圆角浮层面板**（可关）。无公开坐标时总览也张开面板；地图中央弱提示
  「还没有可上图的地点。」，**不**写省名文字名单（省域浅亮有 GeoJSON 资产才出现）。
- 面板：一行 = 一次到访（`footprints-visit-row.html` ↔ `renderVisit`），结束时间倒序。
  地点态可附文章链与「其它年份也有到访」。缩略图 `<img class="fp-shot">`（72–96px，**>48px**）
  且**不能**被 `<a>` 包住。
- 大图：全站 `lightbox-init.js`；切换范围同一 `.fp-row`。**灯箱只从列表缩略图进**；
  地图钉点开气泡「在列表中查看」→ 导航到地点态。离开足迹路径（含子路径）时关灯箱。
- 前端状态机（`assets/js/footprints.js`）：`parseFootprintsPath` / `buildFootprintsPath`；
  图例与关面板 `pushState`；`popstate` 重放；旧 `?year=&place=` `replaceState` 到新路径；
  非法年/地点只写 `.fp-status`，不跳转；`?visit=` 仅地点态滚动。`sessionStorage` 记选中与滚动。
  广播 `footprints:state-change`；面板开合**不**重 fit。窄屏 sheet 是叠层、地图尺寸不变，开合跳过 `resize`；桌面等面板落稳再 `resize`。关地点时窄屏先等 sheet 缩回再 `restore` 相机，避免与 CSS 动画抢绘。多条记录行之间不加通栏分割线，靠行内间距区分。选中照片钉底部指示角对齐 hyoban：旋转方块 + 一角圆角，不用尖角 clip-path。
- 文末轻链：`layouts/_partials/footprints-link.html`（正文页命中才输出；单条「在足迹地图查看」CTA，不罗列地点）。
- 样式：`assets/sass/_footprints.scss`（含 `$fp-year-colors`）与 `_footprints-link.scss`。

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
| 桌面 >768px | 铺满视口 | 标题栏左上；底栏年份图例；右侧面板可关；自定义 +/- 贴地图下沿 |
| 768px 及以下 | 约占视口上半（约 78vh，下限 22rem），顶到屏幕上沿 | 标题栏小胶囊；图例可横滑；面板在地图下方文档流 |
| 视口高 ≤500px（含手机横屏） | 再降一档，但不缩成小卡片 | 同上 |

失败或没有可用 Key 时，画布保持原尺寸，中央给出「地图加载失败，重试」，列表仍可浏览。

### 9.4 交互

- 桌面滚轮缩放与拖动默认开启；触摸端平移和捏合缩放同样默认开启（整页已锁滚动，
  地图即视口，不再默认锁拖）。创建时的 `scrollable` / `draggable` / `touchZoomable` /
  `dragPan` 等跟随设置项 `mapDrag`（默认 `true`），不要写死 `!touch`。桌面与触摸都可用
  +/- 变焦。钉子只在 `zoomend` 重算聚合；平移由 overlay 跟相机，避免记录层闪烁。
- 触摸端仍保留地图内右下角一颗 44px 的 pill，用于临时「锁定地图 / 启用地图拖动」，
  默认是已开启拖动（文案为「锁定地图」）。桌面不出现这颗按钮（样式必须尊重 `hidden`，
  不能用 `display: inline-flex` 盖掉）。设置里也可开关「地图拖动」。
  pill 与缩放按钮在列表打开时让到浮层左侧，避开署名区。
- 地图设置默认：地点照片开、地图拖动开、底图「跟随站点」、道路地名开、兴趣点开
  （腾讯 `features` 的 `point` 含城市名，默认关会把城市名一起隐掉）。旧存盘会迁到
  这一组默认一次（`rev: 2`）；之后用户再手动关掉，刷新时保持关闭。
- 标记（两家同一套 DOM + CSS）：
  - **有照片**：圆形照片钉（桌面 62px / 窄屏 54px；年份色描边；锚点在圆心）。
  - **无照片**：年份色圆点（`.fp-pin--dot`，热区 ≥44px）。
  - 按 `firstVisitYear` 落到 `--fp-year-color-*`；悬停/焦点/选中显示 `.fp-pin-label`。
  - 钉点击：直接 `footprints:navigate-place` 进地点详情；**不开**气泡、**不开**灯箱。
  - 地点详情行：不重复面板头的地名/区划；同一次到访照片全部展示。
  - 按年筛选只画该年有到访的地点；`drawBoundary` 用 `year_lit[year].provinces`（总览 `all.lit`）；
    无 `data-geo-asset` 时静默不亮。
  - 允许轻叠；半直径内 2–3 点扇形错位；超过 3 点收成聚合钉。
  - 规划纯函数在 `footprints-map-plan.js`；`fitBounds` 留白按面板开合计。
  - **相机**：选地点飞入；关面板/取消选中**不**复位；**只有切年**才 `fitToPoints`。
    切年时列表缩略图与地图钉收回已解码的 `<img>` 再挂回去，不要拆掉重下；所有相机动画
    （`fitBounds` / `easeCameraTo` / 拆聚合）共用忙锁，期间忽略 `zoomend` 重钉，结束事件
    （Mapbox / 腾讯均为 `moveend`）或与动画同长的超时后再 `replanPins` 一次。图片用
    `decoding="async"`，加载不得卡住镜头。地图已就绪后切年不必再等 `tilesloaded`；切年先
    重画点、等 sheet 落稳再 `fitBounds`，fit 期间不整表拆钉。
    窄屏记录 sheet 从标题栏（短横杠）下拉时，面板跟随手指下移并逐渐收起；超过阈值或
    快速下滑则滑出关闭，否则回弹；跟手时年份条 bottom 过渡一并关掉。设置面板标题和关闭
    按钮留在顶部，只滚下面的选项；窄屏打开时保持 flex、z-index 高于年份条，并暂时藏年份
    条，避免回退高度把标题盖住。
    总览/按年面板副标题为「{n} 次到访 · {cities} 座城市」：`n` 为有图到访（与列表一致），
    `cities` 为当前范围内全部到访的 `region` 去重（含无图）；地点态仍只显示区划。
    定位：过远缓动到约 zoom 10；已在舒适框内则只高亮。`prefers-reduced-motion` 时瞬间跳。
    工具条「定位我的位置」走精确定位（`enableHighAccuracy: true`，与参考站一致）。权限询问中不设 timeout，避免浏览器把站点记成拒绝；已授权后再取点，超时约 15 秒。过程在工具条下方显示「正在定位…」，成功在点上留下「我的位置」蓝点（腾讯转 GCJ-02，Mapbox 用 WGS84），并走同一套 `easeCameraTo` 舒适框（镜头会为底栏让位，不以屏幕中心当定位点）；失败提示不再占用空地图文案。切底图重建时保留坐标并重钉。
- 深色：腾讯用**官方内置主题** `mapStyleId: "DARK"`，切主题 `setMapStyleId("DARK"/"LIGHT")`；
  Mapbox 用 `streets-v12` ↔ `dark-v11`，切主题 `setStyle`。`html.dark` 与系统暗色都切；
  切主题只改样式，不重挂地图（避免闪白）。淡入走 `prefers-reduced-motion`，降级时无淡入。
  照片钉白边浅/深都近白，不随底图换成深色相框。
- 索引图保持 2D：俯仰 0、不可旋转（腾讯 `viewMode: "2D"`，Mapbox `dragRotate: false`）。
- 容器 `aria-label` 声明「地图，可用下方列表替代」。

### 9.5 区划浅底（省级 tint，**未单独落地**）

省级「去过省」浅底与 §9.6 的市界迷雾不是同一层。浅底仍计划用自己托管、来源清晰的粗粒度
省界（`static/geo/v1/` + `LICENSES.md`）。Natural Earth 与国内审图边界冲突，仍不可用。
市界迷雾已改用 DataV GeoAtlas（见下节）；省级浅底若要用同一来源可再生成省面，但本轮
`data-geo-asset` 仍为空，只上点位与可选迷雾。补省级浅底时：单色 tint、色值走
`--fp-map-fill` / `--fp-map-stroke`，腾讯铺 GCJ-02、Mapbox 铺 WGS84。

### 9.6 市界迷雾（对齐 hyoban，默认关）

观感对齐 [hyoban.cc/map](https://hyoban.cc/map/)：浅灰半透明罩层，底图道路/地名仍可见；
去过的地级市整块揭开，相邻连成一片，去得多更清晰。不搬日历、旅程回放、日记账本。

- **数据**：构建机运行 `node scripts/generate_city_boundaries.mjs`，从阿里云 DataV GeoAtlas
 （`geo.datav.aliyun.com/areas_v3/bound`，文档写数据来源于高德、「供学习交流使用」；
  川川 2026-12-06 确认与 hyoban 用同一来源）拉取地级市与省级（直辖市/港澳台整块），
  mapshaper 简化 **8%** keep-shapes（本站不做扫光，可比 hyoban 的 30% 更粗），
  GCJ-02→WGS84（台湾保持 WGS84）。世界掩膜语义仍是「整幅世界 − 中国外轮廓」、**合并为 1 个**
  `fogged` feature（不用 hyoban 的 10° 瓦片）；几何上会拆成无洞外框矩形 + 紧贴中国
  bbox 的带洞面，避免「±180 外环挖洞」在腾讯 Tessellation 上拉出跨太平洋 Steiner bridge
  （斜黑带）。不写 `cx`/`cy`，`precision=0.001`。运行时 `normalizeFogRegions` 再兜一层。
  产出 `static/footprints/cities.json`（约 **0.7MB** 原始；CDN/宿主 gzip 后约 **0.19MB**），
  `/footprints/cities.json` 短缓存 + SWR。**页面运行时不调 DataV / 高德 / PlaceSearch /
  Geocoder，也不加载腾讯 `libraries=service`。**
- **坐标**：清单与 `cities.json` 均为 WGS84；腾讯底图渲染前转 GCJ-02；Mapbox 原值。
- **罩层颜色**：跟底图深浅（`isMapDark()` / 设置里的「外观」），不跟站点主题。浅色底用深灰罩 `32,33,36`，深色底用浅灰罩 `232,234,237`；切换 lighting 或底图时会 `syncFog` 重绘。
- **判定**：`assets/js/footprints-fog.js` 点在面 + 海边约 10km 吸附（`REACH=0.1°`）；
  权重按地点到访次数；筛年时只计该年。透明度常量 `FOG = { clear: Math.log(21), first: 0.6, opacity: 0.22 }`。
- **加载**：迷雾默认关。地图 `afterMapReady` 后用 `requestIdleCallback` + `fetch(..., { priority: "low" })`
  后台预取；JSON 解析也放空闲时段。打开开关时若数据未到齐，图例显示「迷雾数据加载中…」，
  **不冻结**拖拽/设置/钉子。点在面与 GCJ 转换优先走 `footprints-fog-worker.js`；腾讯铺面按帧分批
  建 `LatLng`。海面再盖一层清水（hyoban water overlay）腾讯侧未做。
- **生成反变换**：`gcj02.js` 提供 `gcj02ToWgs84`（迭代反解），仅供生成脚本与单测。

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
