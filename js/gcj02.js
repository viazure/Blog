/**
 * WGS84 → GCJ-02 坐标转换（纯函数，浏览器与 node 共用）。
 *
 * 为什么需要：公开清单里的 `public_location` 一律存 WGS84（GPS 原始制式），
 * 而腾讯等国内底图用 GCJ-02。两者混用会整体偏移数百米，所以只在**进入国内底图前**转换一次，
 * 且转换集中在这一个文件里，别的模块不得自行换算。Mapbox 备用底图用 WGS84，不转换。
 *
 * 相机 EXIF 里的 GPS 即使已经是 GCJ-02 也按 WGS84 处理（清单契约只允许 WGS84），
 * 不要在数据侧偷偷减偏移。
 *
 * 算法是公开的 GCJ-02 加偏公式；只在国境范围内生效，境外原样返回
 * （境外没有偏移，硬加偏反而错位）。
 *
 * node 测试：scripts/test_gcj02.js
 */
(function (root, factory) {
  "use strict";
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FootprintsGcj = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // 克拉索夫斯基椭球（GCJ-02 公式指定的椭球参数）
  var A = 6378245.0;
  var EE = 0.00669342162296594323;
  var PI = Math.PI;
  var RAD = PI / 180;

  /** 粗略国境判定：粗框之外不加偏（境外无偏移）。 */
  function outOfChina(lng, lat) {
    if (lng < 72.004 || lng > 137.8347) return true;
    if (lat < 0.8293 || lat > 55.8271) return true;
    return false;
  }

  function transformLat(x, y) {
    var ret =
      -100.0 +
      2.0 * x +
      3.0 * y +
      0.2 * y * y +
      0.1 * x * y +
      0.2 * Math.sqrt(Math.abs(x));
    ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0;
    ret += ((20.0 * Math.sin(y * PI) + 40.0 * Math.sin((y / 3.0) * PI)) * 2.0) / 3.0;
    ret += ((160.0 * Math.sin((y / 12.0) * PI) + 320 * Math.sin((y * PI) / 30.0)) * 2.0) / 3.0;
    return ret;
  }

  function transformLng(x, y) {
    var ret =
      300.0 +
      x +
      2.0 * y +
      0.1 * x * x +
      0.1 * x * y +
      0.1 * Math.sqrt(Math.abs(x));
    ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0;
    ret += ((20.0 * Math.sin(x * PI) + 40.0 * Math.sin((x / 3.0) * PI)) * 2.0) / 3.0;
    ret += ((150.0 * Math.sin((x / 12.0) * PI) + 300.0 * Math.sin((x / 30.0) * PI)) * 2.0) / 3.0;
    return ret;
  }

  /**
   * WGS84 → GCJ-02。
   * @param {number} lng 经度
   * @param {number} lat 纬度
   * @returns {{lng: number, lat: number}} 转换后的经纬度（境外原样返回）
   */
  function wgs84ToGcj02(lng, lat) {
    var x = Number(lng);
    var y = Number(lat);
    if (!isFinite(x) || !isFinite(y)) return { lng: x, lat: y };
    if (outOfChina(x, y)) return { lng: x, lat: y };

    var dLat = transformLat(x - 105.0, y - 35.0);
    var dLng = transformLng(x - 105.0, y - 35.0);
    var radLat = y * RAD;
    var magic = Math.sin(radLat);
    magic = 1 - EE * magic * magic;
    var sqrtMagic = Math.sqrt(magic);
    dLat = (dLat * 180.0) / (((A * (1 - EE)) / (magic * sqrtMagic)) * PI);
    dLng = (dLng * 180.0) / ((A / sqrtMagic) * Math.cos(radLat) * PI);
    return { lng: x + dLng, lat: y + dLat };
  }

  /**
   * GCJ-02 → WGS84（迭代反解，国内边界约米级）。
   * 生成市界迷雾资产时用：DataV 是 GCJ-02，站点公开坐标与 Mapbox 要 WGS84。
   * 境外原样返回（与 wgs84ToGcj02 对称）。
   */
  function gcj02ToWgs84(lng, lat) {
    var x = Number(lng);
    var y = Number(lat);
    if (!isFinite(x) || !isFinite(y)) return { lng: x, lat: y };
    if (outOfChina(x, y)) return { lng: x, lat: y };
    var guessLng = x;
    var guessLat = y;
    for (var step = 0; step < 10; step++) {
      var shifted = wgs84ToGcj02(guessLng, guessLat);
      var dLng = shifted.lng - x;
      var dLat = shifted.lat - y;
      guessLng -= dLng;
      guessLat -= dLat;
      if (Math.abs(dLng) < 1e-9 && Math.abs(dLat) < 1e-9) break;
    }
    return { lng: guessLng, lat: guessLat };
  }

    /**
   * 按对象形状转换 `{lat, lng, crs}`；缺坐标或 crs 不是 WGS84 时返回 null。
   * 地图适配层只调用这一个入口，避免出现「某处直接用了原始 lat/lng」。
   */
  function fromPublicLocation(loc) {
    if (!loc || !isFinite(Number(loc.lat)) || !isFinite(Number(loc.lng))) return null;
    if (loc.crs !== "WGS84") return null;
    var out = wgs84ToGcj02(Number(loc.lng), Number(loc.lat));
    return { lng: out.lng, lat: out.lat };
  }

  /** GeoJSON 坐标数组（[lng, lat] 或更深层的数组）就地转成 GCJ-02。 */
  function convertGeoJsonCoordinates(coords) {
    if (!Array.isArray(coords) || !coords.length) return coords;
    if (typeof coords[0] === "number") {
      var out = wgs84ToGcj02(coords[0], coords[1]);
      return [out.lng, out.lat].concat(coords.slice(2));
    }
    return coords.map(convertGeoJsonCoordinates);
  }

  /** 整个 GeoJSON 要素集合转 GCJ-02（只处理 Polygon / MultiPolygon 的 coordinates）。 */
  function convertGeoJson(geojson) {
    if (!geojson || !Array.isArray(geojson.features)) return geojson;
    return {
      type: geojson.type || "FeatureCollection",
      features: geojson.features.map(function (feature) {
        if (!feature || !feature.geometry) return feature;
        var geometry = feature.geometry;
        if (geometry.type !== "Polygon" && geometry.type !== "MultiPolygon") return feature;
        return Object.assign({}, feature, {
          geometry: {
            type: geometry.type,
            coordinates: convertGeoJsonCoordinates(geometry.coordinates),
          },
        });
      }),
    };
  }

  return {
    outOfChina: outOfChina,
    wgs84ToGcj02: wgs84ToGcj02,
    gcj02ToWgs84: gcj02ToWgs84,
    fromPublicLocation: fromPublicLocation,
    convertGeoJson: convertGeoJson,
  };
});
