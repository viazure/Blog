---
title: 实况图灯箱小样
url: /live-photo-sample/
draft: true
sitemap:
  disable: true
---

本页仅用于本地 `hugo server --buildDrafts` 目视验收全站实况灯箱（生产 `hugo` 构建不会发布本页）。

## 1. 正文图（有实况 vs 无实况）

下面第一张挂了 `data-lightbox-video="/images/footprints/sample-live.mp4"`（内含 440 Hz 测试音轨，灯箱中必须静音播放并在 2.5 秒后自动停回静图）；第二张为普通静图，不带该属性，打开灯箱不应出现实况按钮。

<p>
  <img src="/images/footprints/sample-lake-1.jpg" alt="湖畔实况样例（有 video）" title="湖畔实况样例（点击右上角「播放实况」）" data-lightbox-video="/images/footprints/sample-live.mp4" width="640" loading="lazy">
</p>

<p>
  <img src="/images/footprints/sample-park-1.jpg" alt="公园普通静图样例（无 video）" title="公园普通静图样例（无实况按钮）" width="640" loading="lazy">
</p>

## 2. 模拟足迹地图 `SiteLightbox.open` 入口

点击下方按钮，按足迹地图 `lightboxItemsForVisit` 相同数据结构调用 `window.SiteLightbox.open`（第 1 张含 `video`，第 2 张无 `video`）：

<p>
  <button type="button" id="live-sample-open-map" style="padding: 8px 14px; border-radius: 999px; border: 1px solid currentColor; background: transparent; color: inherit; cursor: pointer;">用 SiteLightbox.open 打开足迹实况样例（2 张）</button>
</p>

<script>
document.getElementById("live-sample-open-map").addEventListener("click", function () {
  if (!window.SiteLightbox || typeof window.SiteLightbox.open !== "function") return;
  window.SiteLightbox.open([
    {
      src: "/images/footprints/sample-lake-1.jpg",
      title: "地图入口样例 · 湖畔（带 video）",
      video: "/images/footprints/sample-live.mp4"
    },
    {
      src: "/images/footprints/sample-park-1.jpg",
      title: "地图入口样例 · 公园（无 video）"
    }
  ], 0, { returnFocus: this });
});
</script>
