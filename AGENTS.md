# AGENTS.md

本仓库是 viazure.cc 个人博客（Hugo + hugo-blog-awesome 主题）。

## 界面风格规范（改样式必读）

所有涉及样式的工作——新增页面、新增组件、新增功能、修改外观、风格统一——开始前先完整阅读并遵守：

[.agents/skills/blog-ui-style/SKILL.md](.agents/skills/blog-ui-style/SKILL.md)

其中规定了本站的配色变量、字体层次、圆角/动效取值、深色模式双路径写法、响应式断点、类名前缀约定与自检清单。禁止在样式里硬编码新颜色。

## 懒加载约定

改卡片字段或分片 id 前先读：

- [docs/lazy-shards.md](docs/lazy-shards.md) — 分片 URL、默认年份/Tab、`workouts:year-loaded`、缓存、双端渲染
- [docs/ssr-js-fields.md](docs/ssr-js-fields.md) — SSR/JS 字段对照与 `note_html` 安全

其中 `clock` / `clock_unit` 表示运动时长（duration），勿当会话状态。Session Clock 见 [docs/session-clock.md](docs/session-clock.md)。

## 其他约定

- 主题文件在 `themes/hugo-blog-awesome/`（git submodule），不要直接修改；站点自有样式写在 `assets/sass/`，模板覆盖写在 `layouts/`。
- 站内沟通与代码注释使用中文。

## 页面数据（life-data）

运动 / 书影音页用的 JSON 是构建产物，不进 Git。本地预览前需要 `viazure/life-data`（默认在同级目录 `../life-data`，也可设环境变量 `LIFE_DATA_DIR`），然后在仓库根目录运行：

```
python scripts/build_music.py
python scripts/build_shelf.py
python scripts/build_workouts.py
```

会写出 `data/*.json`、`static/trails.json` 和 `static/data/` 分片，再执行 `hugo server`。源数据缺失或解析不到活动时，脚本以非零状态退出。

足迹页相反：`data/footprints/*.json` 是手维护的公开清单，不走 life-data，改完跑 `python scripts/build_footprints.py`（细则见 [docs/footprints.md](docs/footprints.md)）。

## 实况图（Live / Motion）约定

全站图片（文章正文、足迹列表、足迹地图）共用自写灯箱（`assets/js/lightbox-init.js`），采用「静图封面 + 可选配对 H.264 MP4」拆分方案，不在浏览器解析 HEIC/Motion Photo 原件：

- **文章正文**：在 `<img>` 上附加 `data-lightbox-video="https://...mp4"`（`hugo.toml` 已开 `unsafe = true`）；不带该属性则灯箱不显示实况按钮。
- **足迹清单**：`data/footprints/photos.json` 条目支持可选 `video`（`https://*.viazure.cc/...mp4` 或本地样例 `/images/footprints/...mp4`），由 `scripts/build_footprints.py` 校验并透传至分片、SSR/JS `.fp-shot` 与地图 `SiteLightbox.open`。
- **灯箱 API**：`window.SiteLightbox.open(items, index, opts)` 的每项支持可选 `video` 字段；播放时强制 `muted` 叠在静图上，播完/切图/关闭/足迹筛选变化即暂停并卸载 `<video>`。
- **管线期望**：私有照片管线在仓库外负责从 Apple Live Photo / 安卓 Motion Photo 拆出「去定位后的封面静图（WebP/JPG）+ H.264 MP4（建议静音轨）」，不把 `.heic`/`.heif`/`.mov`/`.pvt` 或带 GPS 原片提交进公开仓库。
