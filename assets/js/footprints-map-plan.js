/**
 * 足迹地图钉位规划（纯函数）：照片钉 / 水滴钉 / 扇形错位 / 聚合。
 * 不碰 DOM、不碰底图 SDK；按屏幕像素距离决定是否错位或收成簇。
 */
(function (root) {
  "use strict";

  function pinDiameter(narrow) {
    // 桌面 56+3×2=62；窄屏 48+3×2=54。
    return narrow ? 54 : 62;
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

  /**
   * @param {Array<{id:string,x:number,y:number,row:object}>} points 已投影到屏幕像素
   * @param {{diameter?:number, fanPx?:number}} opts
   * @returns {Array<object>} 规划结果：photo | tear | fan | cluster
   */
  function planMarkers(points, opts) {
    opts = opts || {};
    var diameter = opts.diameter || 62;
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
      var members = [seed];
      used[i] = true;
      for (var j = i + 1; j < n; j++) {
        if (used[j]) continue;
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
        var photos = (latest.row && latest.row.photos) || [];
        planned.push({
          type: "cluster",
          id: "cluster:" + members.map(function (p) { return p.id; }).join(","),
          members: members,
          x: latest.x,
          y: latest.y,
          offsetX: 0,
          offsetY: 0,
          z: members.length,
          cover: photos[0] ? photos[0].asset : "",
          count: members.length,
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
    return {
      type: hasPhotos ? "photo" : "tear",
      id: point.id,
      members: [point],
      x: point.x,
      y: point.y,
      offsetX: ox || 0,
      offsetY: oy || 0,
      z: z,
      cover: hasPhotos ? photos[0].asset : "",
      count: photos.length,
      row: point.row,
      lng: point.lng,
      lat: point.lat,
      position: point.position,
    };
  }

  /** 点击规划：照片钉开灯箱；水滴钉选中最近到访；聚合钉先尝试拆开。 */
  function planPinAction(marker) {
    if (!marker) return { action: "none" };
    if (marker.type === "photo") {
      return {
        action: "lightbox",
        placeId: marker.row && marker.row.id,
        visitId:
          (marker.row && (marker.row.cover_visit_id || marker.row.latest_visit_id)) || "",
        start: 0,
      };
    }
    if (marker.type === "tear") {
      return {
        action: "select",
        placeId: marker.row && marker.row.id,
        visitId: (marker.row && marker.row.latest_visit_id) || "",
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
    planMarkers: planMarkers,
    planPinAction: planPinAction,
  };

  if (root) root.FootprintsMapPlan = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : typeof globalThis !== "undefined" ? globalThis : this);
