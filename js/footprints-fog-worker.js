/**
 * 市界迷雾 Worker：解析 / 点在面 / 标透明度 / 腾讯路径 GCJ 转换。
 * 主线程通过 postMessage({type:"init", gcjUrl, fogUrl}) 注入脚本地址，再 prepare。
 */
"use strict";

var ready = false;

function boot(gcjUrl, fogUrl) {
  if (ready) return;
  if (!gcjUrl || !fogUrl) throw new Error("missing fog worker script urls");
  importScripts(gcjUrl, fogUrl);
  if (typeof FootprintsFog === "undefined" || !FootprintsFog.buildFogOfWar) {
    throw new Error("FootprintsFog missing after importScripts");
  }
  ready = true;
}

self.onmessage = function (ev) {
  var msg = ev.data || {};
  var id = msg.id;
  try {
    if (msg.type === "init") {
      boot(msg.gcjUrl, msg.fogUrl);
      self.postMessage({ id: id, type: "ready", ok: true });
      return;
    }
    if (msg.type === "prepare") {
      if (!ready) boot(msg.gcjUrl, msg.fogUrl);
      var regions =
        typeof msg.regionsText === "string" ? JSON.parse(msg.regionsText) : msg.regions;
      if (FootprintsFog.normalizeFogRegions) {
        regions = FootprintsFog.normalizeFogRegions(regions);
      }
      var places = msg.places || [];
      var provider = msg.provider || "mapbox";
      var fog = FootprintsFog.buildFogOfWar(regions, places);
      var features = FootprintsFog.featuresWithOpacity(regions, fog);
      var collection = { type: "FeatureCollection", features: features };
      if (provider === "tencent") {
        if (typeof FootprintsGcj === "undefined" || !FootprintsGcj.convertGeoJson) {
          throw new Error("FootprintsGcj missing in worker");
        }
        collection = FootprintsGcj.convertGeoJson(collection);
      }
      self.postMessage({ id: id, type: "prepared", fog: fog, features: collection.features });
      return;
    }
    self.postMessage({ id: id, type: "error", error: "unknown message" });
  } catch (err) {
    self.postMessage({ id: id, type: "error", error: (err && err.message) || String(err) });
  }
};
