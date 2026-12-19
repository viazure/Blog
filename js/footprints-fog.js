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

  var WORLD_LAT = 85;
  var FOG_MASK_PAD = 0.5;

  function ringArea(ring) {
    var area = 0;
    for (var i = 0; i < ring.length - 1; i++) {
      area += Number(ring[i][0]) * Number(ring[i + 1][1]);
      area -= Number(ring[i + 1][0]) * Number(ring[i][1]);
    }
    return area / 2;
  }

  function closedRing(ring) {
    if (!ring || ring.length < 3) return null;
    var out = ring.map(function (pair) {
      return [Number(pair[0]), Number(pair[1])];
    });
    var first = out[0];
    var last = out[out.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) {
      out.push([first[0], first[1]]);
    }
    return out;
  }

  function rectRing(west, south, east, north) {
    return closedRing([
      [west, south],
      [east, south],
      [east, north],
      [west, north],
    ]);
  }

  function maxAbsLngSpan(ring) {
    var max = 0;
    for (var i = 1; i < ring.length; i++) {
      var span = Math.abs(Number(ring[i][0]) - Number(ring[i - 1][0]));
      if (span > max) max = span;
    }
    return max;
  }

  /** 无洞矩形按经度切片，保证每条边 |Δlng| ≤ 180，避免渲染器「绕远路」。 */
  function pushFrameStrips(west, south, east, north, out) {
    if (!(east > west) || !(north > south)) return;
    var x = west;
    while (x < east) {
      var next = Math.min(east, x + 180);
      if (next - x > 180) next = x + 180;
      if (next > x) out.push([rectRing(x, south, next, north)]);
      x = next;
    }
  }

  /**
   * 世界外环（±180）挖中国洞时，Tessellation 会从外环角点拉一条到洞顶点的
   * Steiner bridge；腾讯 WebGL 上这条桥会显示成斜向深色带。
   * 拆成「无洞外框矩形 + 紧贴中国 bbox 的带洞面」，避免跨太平洋长桥。
   */
  function normalizeFogMaskGeometry(geometry) {
    if (!geometry || (geometry.type !== "Polygon" && geometry.type !== "MultiPolygon")) {
      return geometry;
    }
    var parts =
      geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates || [];
    var frames = [];
    var kept = [];
    var changed = false;

    parts.forEach(function (rings) {
      if (!rings || !rings.length) return;
      var outer = closedRing(rings[0]);
      if (!outer) return;
      var holes = [];
      for (var i = 1; i < rings.length; i++) {
        var hole = closedRing(rings[i]);
        if (hole) holes.push(hole);
      }
      // 无洞但外环自身跨 >180° 的残片也切开；有洞且外环过宽则整段重铺。
      if (!holes.length) {
        if (maxAbsLngSpan(outer) <= 180) {
          kept.push([outer]);
        } else {
          changed = true;
          var wb = Infinity;
          var sb = Infinity;
          var eb = -Infinity;
          var nb = -Infinity;
          outer.forEach(function (pair) {
            var x = Number(pair[0]);
            var y = Number(pair[1]);
            if (x < wb) wb = x;
            if (y < sb) sb = y;
            if (x > eb) eb = x;
            if (y > nb) nb = y;
          });
          pushFrameStrips(wb, sb, eb, nb, frames);
        }
        return;
      }
      if (maxAbsLngSpan(outer) <= 180) {
        kept.push([outer].concat(holes));
        return;
      }

      changed = true;
      var minX = Infinity;
      var minY = Infinity;
      var maxX = -Infinity;
      var maxY = -Infinity;
      holes.forEach(function (hole) {
        hole.forEach(function (pair) {
          var x = Number(pair[0]);
          var y = Number(pair[1]);
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        });
      });
      if (!isFinite(minX) || !isFinite(maxX) || !isFinite(minY) || !isFinite(maxY)) {
        kept.push([outer].concat(holes));
        return;
      }

      var west = Math.max(-180, minX - FOG_MASK_PAD);
      var east = Math.min(180, maxX + FOG_MASK_PAD);
      var south = Math.max(-WORLD_LAT, minY - FOG_MASK_PAD);
      var north = Math.min(WORLD_LAT, maxY + FOG_MASK_PAD);
      if (east <= west || north <= south) {
        kept.push([outer].concat(holes));
        return;
      }

      pushFrameStrips(-180, -WORLD_LAT, west, WORLD_LAT, frames);
      pushFrameStrips(east, -WORLD_LAT, 180, WORLD_LAT, frames);
      pushFrameStrips(west, -WORLD_LAT, east, south, frames);
      pushFrameStrips(west, north, east, WORLD_LAT, frames);

      var centerOuter = rectRing(west, south, east, north);
      var centerHoles = holes.map(function (hole) {
        return ringArea(hole) > 0 ? hole.slice().reverse() : hole;
      });
      if (ringArea(centerOuter) < 0) centerOuter = centerOuter.slice().reverse();
      kept.push([centerOuter].concat(centerHoles));
    });

    if (!changed) return geometry;
    var coordinates = frames.concat(kept).filter(function (poly) {
      return poly && poly[0] && poly[0].length >= 4;
    });
    if (!coordinates.length) return geometry;
    return coordinates.length === 1
      ? { type: "Polygon", coordinates: coordinates[0] }
      : { type: "MultiPolygon", coordinates: coordinates };
  }

  /** 规范化 FeatureCollection 里所有 fogged 面（加载 / 生成共用）。 */
  function normalizeFogRegions(regions) {
    if (!regions || !Array.isArray(regions.features)) return regions;
    return {
      type: "FeatureCollection",
      features: regions.features.map(function (feature) {
        if (!(feature && feature.properties && feature.properties.fogged)) return feature;
        return {
          type: "Feature",
          properties: feature.properties,
          geometry: normalizeFogMaskGeometry(feature.geometry),
        };
      }),
    };
  }

  /** 任一 ring 是否存在 |Δlng| > 180 的边（跨日界线长边）。 */
  function hasAntimeridianSpan(geometry) {
    var parts =
      !geometry
        ? []
        : geometry.type === "Polygon"
          ? [geometry.coordinates]
          : geometry.type === "MultiPolygon"
            ? geometry.coordinates || []
            : [];
    return parts.some(function (rings) {
      return (rings || []).some(function (ring) {
        return maxAbsLngSpan(ring || []) > 180;
      });
    });
  }

  return {
    FOG: FOG,
    REACH: REACH,
    fogOpacity: fogOpacity,
    buildFogOfWar: buildFogOfWar,
    featuresWithOpacity: featuresWithOpacity,
    normalizeFogMaskGeometry: normalizeFogMaskGeometry,
    normalizeFogRegions: normalizeFogRegions,
    hasAntimeridianSpan: hasAntimeridianSpan,
  };
});
