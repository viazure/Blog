/**
 * 足迹地图钉位规划（纯函数）：照片钉 / 水滴钉 / 扇形错位 / 聚合。
 * 不碰 DOM、不碰底图 SDK；按屏幕像素距离决定是否错位或收成簇。
 */
(function (root) {
  "use strict";

  function pinDiameter(narrow) {
    // 与 _footprints.scss 默认外径一致：桌面 36+3×2=42；窄屏 32+3×2=38。
    return narrow ? 38 : 42;
  }

  function visitSortKey(row) {
    var visits = (row && row.visits) || [];
    if (!visits.length) return 0;
    var when = visits[0].when || {};
    if (!when.start || when.precision === "unknown") return 0;
    var start = String(when.start);
    // ISO 片段可直接比较；缺省越短越早。
    return start;
  }


  function memberPlaceId(m) {
    if (!m) return "";
    if (m.placeId) return String(m.placeId);
    if (m.row && m.row.id) return String(m.row.id);
    var id = String(m.id || "");
    var at = id.indexOf("@");
    return at >= 0 ? id.slice(0, at) : id;
  }

  /** 聚合内唯一地点，最新优先（members 已按到访从旧到新排）。 */
  function uniqueClusterPlaces(members) {
    var out = [];
    var seen = Object.create(null);
    var i;
    for (i = (members || []).length - 1; i >= 0; i--) {
      var id = memberPlaceId(members[i]);
      if (!id || seen[id]) continue;
      seen[id] = true;
      var name = (members[i].row && members[i].row.name) || "";
      out.push({ id: id, name: String(name).trim() });
    }
    return out;
  }

  /**
   * 聚合泡泡第二行：按唯一地点计。
   * 1 → 只写名；2 → 「A、B」（最新在前）；3+ → 「A 等 N 条」。
   * @param {Array<string|{name:string}>|string} placesOrNames 最新优先
   * @param {number=} placeCount 唯一地点数；缺省时用 names 长度
   */
  function clusterPlacesLabel(placesOrNames, placeCount) {
    var names = [];
    var i;
    if (Array.isArray(placesOrNames)) {
      for (i = 0; i < placesOrNames.length; i++) {
        var item = placesOrNames[i];
        if (item && typeof item === "object") names.push(String(item.name || "").trim());
        else names.push(String(item || "").trim());
      }
    } else {
      names.push(String(placesOrNames || "").trim());
    }
    var n = placeCount != null ? Number(placeCount) || 0 : 0;
    if (!(placeCount != null)) {
      n = 0;
      for (i = 0; i < names.length; i++) if (names[i]) n += 1;
    }
    if (n <= 0) return names[0] ? names[0] : "0 条记录";
    if (n === 1) return names[0] || "1 条记录";
    if (n === 2) {
      var a = names[0] || "";
      var b = names[1] || "";
      if (a && b) return a + "、" + b;
      if (a || b) return a || b;
      return "2 条记录";
    }
    var base = names[0] || "";
    var others = Math.max(n - 1, 0);
    if (!base) return String(n) + " 条记录";
    return base + " 等 " + others + " 条";
  }

  /**
   * @param {Array<{id:string,x:number,y:number,row:object}>} points 已投影到屏幕像素
   * @param {{diameter?:number, fanPx?:number}} opts
   * @returns {Array<object>} 规划结果：photo | tear | fan | cluster
   */
  function planMarkers(points, opts) {
    opts = opts || {};
    var diameter = opts.diameter || 42;
    var half = diameter / 2;
    var fanPx = opts.fanPx == null ? 5 : opts.fanPx;
    var items = (points || []).slice();
    items.sort(function (a, b) {
      var ka = visitSortKey(a.row);
      var kb = visitSortKey(b.row);
      if (ka < kb) return -1;
      if (ka > kb) return 1;
      return String(a.id).localeCompare(String(b.id));
    });

    var n = items.length;
    var used = new Array(n);
    var groups = [];

    function dist2(a, b) {
      var dx = a.x - b.x;
      var dy = a.y - b.y;
      return dx * dx + dy * dy;
    }

    for (var i = 0; i < n; i++) {
      if (used[i]) continue;
      var seed = items[i];
      // 灰点单独成钉，不跟当年照片钉挤成簇。
      if (seed.dim) {
        used[i] = true;
        groups.push([seed]);
        continue;
      }
      var members = [seed];
      used[i] = true;
      for (var j = i + 1; j < n; j++) {
        if (used[j]) continue;
        if (items[j].dim) continue;
        if (dist2(seed, items[j]) <= half * half) {
          members.push(items[j]);
          used[j] = true;
        }
      }
      // 把半直径内互达的点再并一遍（链式靠近）。
      var grew = true;
      while (grew) {
        grew = false;
        for (var k = 0; k < n; k++) {
          if (used[k]) continue;
          if (items[k].dim) continue;
          for (var m = 0; m < members.length; m++) {
            if (dist2(members[m], items[k]) <= half * half) {
              members.push(items[k]);
              used[k] = true;
              grew = true;
              break;
            }
          }
        }
      }
      groups.push(members);
    }

    var planned = [];
    groups.forEach(function (members) {
      members.sort(function (a, b) {
        var ka = visitSortKey(a.row);
        var kb = visitSortKey(b.row);
        if (ka < kb) return -1;
        if (ka > kb) return 1;
        return String(a.id).localeCompare(String(b.id));
      });

      if (members.length > 3) {
        var latest = members[members.length - 1];
        var covers = [];
        var seenCover = Object.create(null);
        var photoCount = 0;
        var iMem;
        var pIdx;
        for (iMem = 0; iMem < members.length; iMem++) {
          var memPhotos = (members[iMem].row && members[iMem].row.photos) || [];
          for (pIdx = 0; pIdx < memPhotos.length; pIdx++) {
            if (memPhotos[pIdx] && memPhotos[pIdx].asset) photoCount += 1;
          }
        }
        // 最新封面优先，最多 3 张去重，供未摊开时叠放。
        for (iMem = members.length - 1; iMem >= 0 && covers.length < 3; iMem--) {
          var topPhotos = (members[iMem].row && members[iMem].row.photos) || [];
          var asset = topPhotos[0] && topPhotos[0].asset;
          if (asset && !seenCover[asset]) {
            seenCover[asset] = true;
            covers.push(asset);
          }
        }
        var places = uniqueClusterPlaces(members);
        planned.push({
          type: "cluster",
          id: "cluster:" + members.map(function (p) { return p.id; }).join(","),
          members: members,
          x: latest.x,
          y: latest.y,
          offsetX: 0,
          offsetY: 0,
          z: members.length,
          cover: covers[0] || "",
          covers: covers,
          count: members.length,
          photoCount: photoCount,
          placeCount: places.length,
          clusterPlaces: places,
          caption: "",
          clusterTitle: (places[0] && places[0].name) || (latest.row && latest.row.name) || "",
          row: latest.row,
        });
        return;
      }

      if (members.length >= 2) {
        // 半直径内 2–3 点：扇形错位 4–6px，最多看见 3 枚封面。
        var angles = members.length === 2 ? [-0.55, 0.55] : [-0.9, 0, 0.9];
        members.forEach(function (p, idx) {
          var ang = angles[idx] || 0;
          planned.push(pinPlan(p, idx + 1, Math.cos(ang) * fanPx, Math.sin(ang) * fanPx));
        });
        return;
      }

      planned.push(pinPlan(members[0], 1, 0, 0));
    });

    // 后到访的在上：按 sortKey 抬 z。
    planned.sort(function (a, b) {
      var ka = visitSortKey(a.row);
      var kb = visitSortKey(b.row);
      if (ka < kb) return -1;
      if (ka > kb) return 1;
      return 0;
    });
    planned.forEach(function (p, idx) {
      p.z = idx + 1;
    });
    return planned;
  }

  function pinPlan(point, z, ox, oy) {
    var photos = (point.row && point.row.photos) || [];
    var hasPhotos = photos.length > 0 && !!photos[0].asset;
    var caption = "";
    if (hasPhotos && photos[0].caption) {
      caption = String(photos[0].caption).trim();
    }
    return {
      type: point.dim ? "tear" : hasPhotos ? "photo" : "tear",
      dim: !!point.dim,
      id: point.id,
      members: [point],
      x: point.x,
      y: point.y,
      offsetX: ox || 0,
      offsetY: oy || 0,
      z: z,
      cover: hasPhotos ? photos[0].asset : "",
      count: photos.length,
      caption: caption,
      row: point.row,
      lng: point.lng,
      lat: point.lat,
      position: point.position,
    };
  }

  /**
   * 点记录定位的目标缩放：过远时拉到约 placeZoom 看街区级周边，
   * 已在该级别以上则保持，不硬推到 maxZoom。
   * 默认 12（相对旧 10 再近一档；hyoban 下限 10，真机反馈 10 仍偏远）。
   */
  function locateTargetZoom(currentZoom, opts) {
    opts = opts || {};
    var placeZoom = opts.placeZoom != null ? opts.placeZoom : 12;
    var maxZoom = opts.maxZoom != null ? opts.maxZoom : 14;
    var z = Number(currentZoom);
    if (!isFinite(z) || z < placeZoom) return placeZoom;
    return Math.min(z, maxZoom);
  }

  /**
   * 屏幕像素是否落在扣除边距后的「舒适框」内（给右侧列表等让位后偏左的内容区）。
   * 仅「在整幅 bounds 里」不算舒适——首屏 overview 点已居中时仍应允许再定位。
   */
  function pointInComfortZone(px, py, width, height, pad) {
    pad = pad || {};
    var left = Number(pad.left) || 0;
    var right = Number(pad.right) || 0;
    var top = Number(pad.top) || 0;
    var bottom = Number(pad.bottom) || 0;
    var inset = 24;
    var x0 = left + inset;
    var x1 = width - right - inset;
    var y0 = top + inset;
    var y1 = height - bottom - inset;
    if (!(width > 0 && height > 0) || x1 <= x0 || y1 <= y0) return false;
    return px >= x0 && px <= x1 && py >= y0 && py <= y1;
  }

  /** 定位动画时长（ms）；减少动效时为 0。 */
  function locateAnimDuration(reduced) {
    return reduced ? 0 : 600;
  }

  /**
   * 目标缩放下，把点偏左 leftBias 像素所需的经度增量（东偏为正）。
   * 供腾讯定位算 center；必须用目标 zoom，不能用当前 overview 投影。
   */
  function lngDeltaForLeftBiasPx(lat, leftBiasPx, atZoom) {
    var bias = Number(leftBiasPx);
    var z = Number(atZoom);
    var la = Number(lat);
    if (!bias || !isFinite(bias) || !isFinite(z) || !isFinite(la)) return 0;
    var cos = Math.cos((la * Math.PI) / 180);
    if (Math.abs(cos) < 1e-6) return 0;
    var metersPerPx = (156543.03392 * cos) / Math.pow(2, z);
    var degLngPerMeter = 1 / (111320.0 * cos);
    return bias * metersPerPx * degLngPerMeter;
  }

  /**
   * 目标缩放下，把点偏上 upBias 像素所需的纬度增量（北偏为正）。
   * 窄屏 sheet 挡底部时：center 南移（返回负值）使钉出现在 sheet 上方可视区。
   */
  function latDeltaForUpBiasPx(lat, upBiasPx, atZoom) {
    var bias = Number(upBiasPx);
    var z = Number(atZoom);
    var la = Number(lat);
    if (!bias || !isFinite(bias) || !isFinite(z) || !isFinite(la)) return 0;
    var cos = Math.cos((la * Math.PI) / 180);
    if (Math.abs(cos) < 1e-6) cos = 1e-6;
    var metersPerPx = (156543.03392 * Math.abs(cos)) / Math.pow(2, z);
    var degLatPerMeter = 1 / 111320.0;
    // 正 upBias → 点要在屏上更靠上 → center 向南 → 纬度减小
    return -(bias * metersPerPx * degLatPerMeter);
  }

  /** 点击规划：单点钉直接进地点详情；聚合钉先尝试拆开。 */
  function planPinAction(marker) {
    if (!marker) return { action: "none" };
    if (marker.type === "photo" || marker.type === "tear") {
      return {
        action: "navigate",
        pointId: marker.id || "",
        placeId: marker.row && marker.row.id,
        visitId:
          (marker.row && (marker.row.cover_visit_id || marker.row.latest_visit_id)) || "",
        row: marker.row,
        position: marker.position,
      };
    }
    if (marker.type === "cluster") {
      return {
        action: "cluster",
        members: marker.members || [],
        placeIds: (marker.members || []).map(function (m) {
          return m.id;
        }),
      };
    }
    return { action: "none" };
  }

  var api = {
    pinDiameter: pinDiameter,
    visitSortKey: visitSortKey,
    memberPlaceId: memberPlaceId,
    uniqueClusterPlaces: uniqueClusterPlaces,
    clusterPlacesLabel: clusterPlacesLabel,
    planMarkers: planMarkers,
    planPinAction: planPinAction,
    locateTargetZoom: locateTargetZoom,
    pointInComfortZone: pointInComfortZone,
    locateAnimDuration: locateAnimDuration,
    lngDeltaForLeftBiasPx: lngDeltaForLeftBiasPx,
    latDeltaForUpBiasPx: latDeltaForUpBiasPx,
  };

  if (root) root.FootprintsMapPlan = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : this);
