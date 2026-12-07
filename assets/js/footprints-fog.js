/**
 * 足迹市界迷雾：点在面判定 + 按到访权重算罩层透明度。
 * 观感对齐 hyoban（FOG / REACH）；几何来自构建期生成的 cities.json（WGS84）。
 */
(function (root, factory) {
  "use strict";
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.FootprintsFog = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  /** 未去过约 0.22；去过一次约 first*opacity；约 20 次接近完全揭开。 */
  var FOG = { clear: Math.log(21), first: 0.6, opacity: 0.22 };
  /** 海边被简化掉的点可就近吸附约 10km（度）。 */
  var REACH = 0.1;

  function fogOpacity(count) {
    var n = Number(count);
    if (!isFinite(n) || n <= 0) return FOG.opacity;
    var x = Math.log(1 + n);
    if (x <= 0) return FOG.opacity;
    if (x <= Math.log(2)) {
      var t = x / Math.log(2);
      return FOG.opacity + t * (FOG.opacity * FOG.first - FOG.opacity);
    }
    if (x >= FOG.clear) return 0;
    var u = (x - Math.log(2)) / (FOG.clear - Math.log(2));
    return FOG.opacity * FOG.first * (1 - u);
  }

  function getPolygons(region) {
    var geometry = region && region.geometry;
    if (!geometry) return [];
    return geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates || [];
  }

  function getBounds(region) {
    var bounds = [Infinity, Infinity, -Infinity, -Infinity];
    getPolygons(region).forEach(function (poly) {
      var outer = poly && poly[0];
      if (!outer) return;
      outer.forEach(function (pair) {
        var longitude = Number(pair[0]) || 0;
        var latitude = Number(pair[1]) || 0;
        bounds[0] = Math.min(bounds[0], longitude);
        bounds[1] = Math.min(bounds[1], latitude);
        bounds[2] = Math.max(bounds[2], longitude);
        bounds[3] = Math.max(bounds[3], latitude);
      });
    });
    return bounds;
  }

  function ringContains(ring, x, y) {
    var inside = false;
    for (var index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
      var x1 = Number(ring[index][0]) || 0;
      var y1 = Number(ring[index][1]) || 0;
      var x2 = Number(ring[previous][0]) || 0;
      var y2 = Number(ring[previous][1]) || 0;
      if (y1 > y !== y2 > y && x < ((x2 - x1) * (y - y1)) / (y2 - y1) + x1) {
        inside = !inside;
      }
    }
    return inside;
  }

  function containsPoint(region, point) {
    var x = point[0];
    var y = point[1];
    return getPolygons(region).some(function (poly) {
      var outer = poly[0];
      if (!outer) return false;
      if (!ringContains(outer, x, y)) return false;
      for (var i = 1; i < poly.length; i++) {
        if (ringContains(poly[i], x, y)) return false;
      }
      return true;
    });
  }

  function getSegmentDistance(x, y, a, b) {
    var x1 = Number(a[0]) || 0;
    var y1 = Number(a[1]) || 0;
    var x2 = Number(b[0]) || 0;
    var y2 = Number(b[1]) || 0;
    var length = (x2 - x1) * (x2 - x1) + (y2 - y1) * (y2 - y1);
    var t =
      length === 0
        ? 0
        : Math.max(0, Math.min(1, ((x - x1) * (x2 - x1) + (y - y1) * (y2 - y1)) / length));
    return Math.hypot(x - (x1 + t * (x2 - x1)), y - (y1 + t * (y2 - y1)));
  }

  function findNearest(indexed, point) {
    var x = point[0];
    var y = point[1];
    var nearest;
    var best = REACH;
    indexed.forEach(function (entry) {
      var west = entry.bounds[0];
      var south = entry.bounds[1];
      var east = entry.bounds[2];
      var north = entry.bounds[3];
      if (x < west - best || x > east + best || y < south - best || y > north + best) return;
      getPolygons(entry.region).forEach(function (poly) {
        poly.forEach(function (ring) {
          for (var index = 1; index < ring.length; index++) {
            var distance = getSegmentDistance(x, y, ring[index - 1], ring[index]);
            if (distance < best) {
              best = distance;
              nearest = entry;
            }
          }
        });
      });
    });
    return nearest;
  }

  function toPoint(place) {
    if (!place) return null;
    if (Array.isArray(place) && place.length >= 2) {
      return [Number(place[0]), Number(place[1])];
    }
    var lng = place.lng != null ? place.lng : place.longitude;
    var lat = place.lat != null ? place.lat : place.latitude;
    if (!isFinite(Number(lng)) || !isFinite(Number(lat))) return null;
    return [Number(lng), Number(lat)];
  }

  /**
   * @param {{features: Array}} regions GeoJSON FeatureCollection（含 fogged 外层）
   * @param {Iterable} places [{lng,lat,weight?}] 或 [lng,lat]
   */
  function buildFogOfWar(regions, places) {
    var lit = Object.create(null);
    var indexed = ((regions && regions.features) || [])
      .filter(function (region) {
        return !(region.properties && region.properties.fogged);
      })
      .map(function (region) {
        return { bounds: getBounds(region), region: region };
      });

    (places || []).forEach(function (place) {
      var point = toPoint(place);
      if (!point) return;
      var found =
        indexed.find(function (entry) {
          var bounds = entry.bounds;
          return (
            point[0] >= bounds[0] &&
            point[0] <= bounds[2] &&
            point[1] >= bounds[1] &&
            point[1] <= bounds[3] &&
            containsPoint(entry.region, point)
          );
        }) || findNearest(indexed, point);
      if (!found) return;
      var id = String(found.region.properties.id);
      var weight = place && place.weight != null ? Number(place.weight) : 1;
      if (!isFinite(weight) || weight <= 0) weight = 1;
      lit[id] = (lit[id] || 0) + weight;
    });

    var ids = Object.keys(lit).sort();
    var provinces = Object.create(null);
    ids.forEach(function (id) {
      provinces[id.slice(0, 2)] = true;
    });
    return {
      cities: ids.length,
      lit: ids,
      provinces: Object.keys(provinces).length,
      weights: lit,
    };
  }

  /** 给每个 feature 写 fogOpacity（0..FOG.opacity），供 Mapbox / 腾讯铺罩。 */
  function featuresWithOpacity(regions, fog) {
    var weights = (fog && fog.weights) || {};
    return ((regions && regions.features) || []).map(function (feature) {
      var props = Object.assign({}, feature.properties || {});
      var id = String(props.id || "");
      var opacity;
      if (props.fogged) {
        opacity = FOG.opacity;
      } else if (weights[id] != null) {
        opacity = fogOpacity(weights[id]);
      } else {
        opacity = FOG.opacity;
      }
      props.fogOpacity = opacity;
      return {
        type: "Feature",
        geometry: feature.geometry,
        properties: props,
      };
    });
  }

  return {
    FOG: FOG,
    REACH: REACH,
    fogOpacity: fogOpacity,
    buildFogOfWar: buildFogOfWar,
    featuresWithOpacity: featuresWithOpacity,
  };
});
