// Pure ES module (no DOM globals) — parses Google Maps Timeline.json
// (modern semanticSegments + optional rawSignals, and legacy timelineObjects),
// despikes GPS glitches, repairs missing-data gaps from the user's own history,
// and computes camera views / animation schedules.

const COORD_RE = /-?\d+(?:\.\d+)?/g;

export function parseLatLng(val) {
  if (!val) return null;
  if (typeof val === "string") {
    const m = val.match(COORD_RE);
    if (!m || m.length < 2) return null;
    const lat = parseFloat(m[0]);
    const lon = parseFloat(m[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
    return [lat, lon];
  }
  if (typeof val === "object") {
    if (typeof val.latitudeE7 === "number" && typeof val.longitudeE7 === "number") {
      return [val.latitudeE7 / 1e7, val.longitudeE7 / 1e7];
    }
    if (typeof val.latE7 === "number" && typeof val.lngE7 === "number") {
      return [val.latE7 / 1e7, val.lngE7 / 1e7];
    }
    if (typeof val.latitude === "number" && typeof val.longitude === "number") {
      return [val.latitude, val.longitude];
    }
  }
  return null;
}

function parseTimestamp(val) {
  if (val == null) return NaN;
  if (typeof val === "number") {
    return val > 1e12 ? val / 1000 : val;
  }
  if (typeof val === "string") {
    if (/^\d+$/.test(val)) {
      const n = Number(val);
      return n > 1e12 ? n / 1000 : n;
    }
    const ms = Date.parse(val);
    return Number.isFinite(ms) ? ms / 1000 : NaN;
  }
  return NaN;
}

function project(lat, lon, C) {
  const clamped = Math.max(-85.0511, Math.min(85.0511, lat));
  const rad = (clamped * Math.PI) / 180;
  return [
    ((lon + 180) / 360) * C,
    ((1 - Math.asinh(Math.tan(rad)) / Math.PI) / 2) * C,
  ];
}

function dist(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function hsvToRgb(h, s, v) {
  const hh = ((h % 1) + 1) % 1;
  const i = Math.floor(hh * 6);
  const f = hh * 6 - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  let r = 0, g = 0, b = 0;
  switch (i % 6) {
    case 0: r = v; g = t; b = p; break;
    case 1: r = q; g = v; b = p; break;
    case 2: r = p; g = v; b = t; break;
    case 3: r = p; g = q; b = v; break;
    case 4: r = t; g = p; b = v; break;
    case 5: r = v; g = p; b = q; break;
  }
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}

function bisectRight(arr, x) {
  let lo = 0, hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function bisectLeft(arr, x) {
  let lo = 0, hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function median(values) {
  if (!values.length) return 0;
  const copy = values.slice().sort((a, b) => a - b);
  const mid = copy.length >> 1;
  return copy.length % 2 ? copy[mid] : (copy[mid - 1] + copy[mid]) / 2;
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (idx - lo) * (sorted[hi] - sorted[lo]);
}

class MinHeap {
  constructor() {
    this.a = [];
  }
  get size() {
    return this.a.length;
  }
  push(priority, value) {
    const node = [priority, value];
    this.a.push(node);
    let i = this.a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.a[p][0] <= this.a[i][0]) break;
      const tmp = this.a[p];
      this.a[p] = this.a[i];
      this.a[i] = tmp;
      i = p;
    }
  }
  pop() {
    const top = this.a[0];
    const last = this.a.pop();
    if (this.a.length > 0) {
      this.a[0] = last;
      let i = 0;
      const n = this.a.length;
      while (true) {
        let s = i;
        const l = i * 2 + 1;
        const r = i * 2 + 2;
        if (l < n && this.a[l][0] < this.a[s][0]) s = l;
        if (r < n && this.a[r][0] < this.a[s][0]) s = r;
        if (s === i) break;
        const tmp = this.a[i];
        this.a[i] = this.a[s];
        this.a[s] = tmp;
        i = s;
      }
    }
    return top;
  }
}

function despike(raw) {
  let ptsC = raw.slice();
  let removed = 0;
  let changed = true;
  while (changed && ptsC.length >= 3) {
    changed = false;
    const keep = [ptsC[0]];
    for (let i = 1; i < ptsC.length - 1; i++) {
      const p0 = keep[keep.length - 1][1];
      const p1 = ptsC[i][1];
      const p2 = ptsC[i + 1][1];
      const d1 = dist(p0, p1);
      const d2 = dist(p1, p2);
      const d13 = dist(p0, p2);
      if (Math.min(d1, d2) > 1.0 && d13 < 0.35 * (d1 + d2)) {
        changed = true;
        removed++;
        continue;
      }
      keep.push(ptsC[i]);
    }
    keep.push(ptsC[ptsC.length - 1]);
    ptsC = keep;
  }
  return [ptsC, removed];
}

function stripBadEdges(ptsC) {
  let start = 0;
  let end = ptsC.length;
  while (end - start >= 3 && ptsC[start][2]) {
    const d = dist(ptsC[start][1], ptsC[start + 1][1]);
    const dt = Math.max((ptsC[start + 1][0] - ptsC[start][0]) / 3600, 1 / 60);
    if (d > 2.0 && d / dt > 200.0) start++;
    else break;
  }
  while (end - start >= 3 && ptsC[end - 1][2]) {
    const d = dist(ptsC[end - 2][1], ptsC[end - 1][1]);
    const dt = Math.max((ptsC[end - 1][0] - ptsC[end - 2][0]) / 3600, 1 / 60);
    if (d > 2.0 && d / dt > 200.0) end--;
    else break;
  }
  return start === 0 && end === ptsC.length ? ptsC : ptsC.slice(start, end);
}

const EMPTY_TIMELINE_ERROR =
  "This Timeline.json file is empty — it has no saved location history. Google Maps Timeline was likely never turned on for this account (or its history was cleared/auto-deleted).";
const UNSUPPORTED_FORMAT_ERROR =
  "Unsupported JSON format. Please upload a Google Maps Timeline.json file (containing \"semanticSegments\" or \"timelineObjects\").";

function extractRawRecords(full) {
  if (!full || typeof full !== "object") {
    throw new Error("This file isn't a valid JSON object. Please select your Google Maps Timeline.json export.");
  }

  const isArray = Array.isArray(full);
  if (isArray && full.length === 0) {
    throw new Error(EMPTY_TIMELINE_ERROR);
  }

  const isIosSegmentArray =
    isArray &&
    full.some(
      (s) =>
        s &&
        typeof s === "object" &&
        !Array.isArray(s) &&
        ("startTime" in s || "activity" in s || "visit" in s || "timelinePath" in s)
    );

  const activities = [];
  const gpsRaw = []; // [tSec, lat, lon]
  let format = "unknown";

  const segments = isIosSegmentArray
    ? full
    : !isArray && Array.isArray(full.semanticSegments)
      ? full.semanticSegments
      : null;
  const hasTimelineObjects = !isArray && Array.isArray(full.timelineObjects);
  const hasRawSignals = !isArray && Array.isArray(full.rawSignals);
  const hasLocationProfile =
    !isArray &&
    Boolean(full.userLocationProfile) &&
    typeof full.userLocationProfile === "object" &&
    !Array.isArray(full.userLocationProfile);

  if (segments) {
    format = "semanticSegments";
    for (const s of segments) {
      if (!s || typeof s !== "object") continue;
      if (Array.isArray(s.timelinePath)) {
        const segStart = parseTimestamp(s.startTime);
        for (const p of s.timelinePath) {
          const ll = parseLatLng(p && p.point);
          const offsetMin = p && p.durationMinutesOffsetFromStartTime;
          const t =
            p && p.time != null
              ? parseTimestamp(p.time)
              : Number.isFinite(segStart) && offsetMin != null
                ? segStart + Number(offsetMin) * 60
                : NaN;
          if (ll && Number.isFinite(t)) gpsRaw.push([t, ll[0], ll[1]]);
        }
      }
      if (s.activity && s.startTime && s.endTime) {
        const a = s.activity;
        const startLL = parseLatLng(typeof a.start === "string" ? a.start : a.start && a.start.latLng);
        const endLL = parseLatLng(typeof a.end === "string" ? a.end : a.end && a.end.latLng);
        const t0 = parseTimestamp(s.startTime);
        const t1 = parseTimestamp(s.endTime);
        if (startLL && endLL && Number.isFinite(t0) && Number.isFinite(t1)) {
          const year = Number(String(s.startTime).slice(0, 4));
          const month = Number(String(s.startTime).slice(5, 7));
          if (year >= 2000 && year <= 2100 && month >= 1 && month <= 12) {
            activities.push({
              year,
              month,
              t0,
              t1,
              startLL,
              endLL,
              distKm: (Number(a.distanceMeters) || 0) / 1000,
            });
          }
        }
      }
    }

    if (hasRawSignals) {
      for (const r of full.rawSignals) {
        const pos = r && r.position;
        if (!pos) continue;
        if (pos.source === "CELL" || (pos.accuracyMeters ?? 9999) > 200) continue;
        const ll = parseLatLng(pos.LatLng || pos.latLng);
        const t = parseTimestamp(pos.timestamp);
        if (ll && Number.isFinite(t)) gpsRaw.push([t, ll[0], ll[1]]);
      }
    }
  } else if (hasTimelineObjects) {
    format = "timelineObjects";
    for (const obj of full.timelineObjects) {
      const a = obj && obj.activitySegment;
      if (!a) continue;
      const startLL = parseLatLng(a.startLocation);
      const endLL = parseLatLng(a.endLocation);
      const dur = a.duration || {};
      const t0 = parseTimestamp(dur.startTimestamp ?? dur.startTimestampMs);
      const t1 = parseTimestamp(dur.endTimestamp ?? dur.endTimestampMs);
      if (startLL && endLL && Number.isFinite(t0) && Number.isFinite(t1)) {
        const iso = new Date(t0 * 1000).toISOString();
        const year = Number(iso.slice(0, 4));
        const month = Number(iso.slice(5, 7));
        let distKm = (Number(a.distance) || 0) / 1000;
        const rawWaypoints = [];
        if (a.simplifiedRawPath && Array.isArray(a.simplifiedRawPath.points)) {
          for (const p of a.simplifiedRawPath.points) {
            const ll = parseLatLng(p);
            const t = parseTimestamp(p.timestamp ?? p.timestampMs);
            if (ll && Number.isFinite(t)) {
              gpsRaw.push([t, ll[0], ll[1]]);
              rawWaypoints.push([t, ll[0], ll[1]]);
            }
          }
        }
        if (!rawWaypoints.length && a.waypointPath && Array.isArray(a.waypointPath.waypoints)) {
          const wps = a.waypointPath.waypoints;
          const n = wps.length;
          for (let i = 0; i < n; i++) {
            const ll = parseLatLng(wps[i]);
            if (ll) {
              const t = t0 + ((i + 1) / (n + 1)) * (t1 - t0);
              gpsRaw.push([t, ll[0], ll[1]]);
            }
          }
        }
        activities.push({ year, month, t0, t1, startLL, endLL, distKm });
      }
    }
  } else if (hasRawSignals || hasLocationProfile) {
    format = "semanticSegments";
  } else {
    throw new Error(UNSUPPORTED_FORMAT_ERROR);
  }

  if (!activities.length) {
    const hasAnyRecords =
      (segments && segments.length > 0) ||
      (hasTimelineObjects && full.timelineObjects.length > 0) ||
      (hasRawSignals && full.rawSignals.length > 0);

    if (!hasAnyRecords) {
      throw new Error(EMPTY_TIMELINE_ERROR);
    }

    throw new Error(
      "No trips were found in this Timeline.json file. Your export contains location data, but no recorded trips to animate."
    );
  }

  return { format, activities, gpsRaw };
}

function buildRouteIndex(allGps) {
  const libChunks = []; // { pts: Array<[x,y]>, minX, maxX, minY, maxY }
  const CELL = 0.6;
  const nodeSum = new Map();
  const adj = new Map();

  const cellKey = (cx, cy) => `${cx},${cy}`;
  const cellOf = (p) => [Math.round(p[0] / CELL), Math.round(p[1] / CELL)];

  function addEdge(u, v, cost) {
    let m = adj.get(u);
    if (!m) {
      m = new Map();
      adj.set(u, m);
    }
    const prev = m.get(v);
    if (prev === undefined || cost < prev) m.set(v, cost);
  }

  function addCleanTrace(run) {
    if (run.length < 2) return;
    const [cleanRun] = despike(run.map((r) => [r[0], r[1], false]));
    if (cleanRun.length < 2) return;
    const arr = cleanRun.map((x) => x[1]);

    if (arr.length >= 3) {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const p of arr) {
        if (p[0] < minX) minX = p[0];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[1] > maxY) maxY = p[1];
      }
      libChunks.push({ pts: arr, minX, maxX, minY, maxY });
    }

    for (let k = 0; k < arr.length - 1; k++) {
      const a = arr[k];
      const b = arr[k + 1];
      const w = dist(a, b);
      if (w > 18.0) continue;
      const [ux, uy] = cellOf(a);
      const [vx, vy] = cellOf(b);
      const u = cellKey(ux, uy);
      const v = cellKey(vx, vy);

      let nu = nodeSum.get(u);
      if (!nu) { nu = [0, 0, 0, ux, uy]; nodeSum.set(u, nu); }
      nu[0] += a[0]; nu[1] += a[1]; nu[2] += 1;

      let nv = nodeSum.get(v);
      if (!nv) { nv = [0, 0, 0, vx, vy]; nodeSum.set(v, nv); }
      nv[0] += b[0]; nv[1] += b[1]; nv[2] += 1;

      if (u !== v) {
        const cost = w * (1.0 + 0.2 * w);
        addEdge(u, v, cost);
        addEdge(v, u, cost);
      }
    }
  }

  if (allGps.length) {
    let curRun = [allGps[0]];
    for (let i = 1; i < allGps.length; i++) {
      const item = allGps[i];
      const prev = curRun[curRun.length - 1];
      const d = dist(item[1], prev[1]);
      const dtMin = (item[0] - prev[0]) / 60.0;
      const spd = d / Math.max(dtMin / 60.0, 1 / 60);
      if (d > 18.0 || spd > 220.0 || (dtMin > 15.0 && d > 3.0)) {
        addCleanTrace(curRun);
        curRun = [item];
      } else {
        curRun.push(item);
      }
    }
    addCleanTrace(curRun);
  }

  const nodePos = new Map();
  const nodes = [];
  for (const [cid, v] of nodeSum.entries()) {
    const p = [v[0] / v[2], v[1] / v[2]];
    nodePos.set(cid, p);
    nodes.push([cid, p[0], p[1]]);
  }

  for (const [cid, v] of nodeSum.entries()) {
    const cx = v[3], cy = v[4];
    const p1 = nodePos.get(cid);
    for (let dx = -2; dx <= 2; dx++) {
      for (let dy = -2; dy <= 2; dy++) {
        if (dx === 0 && dy === 0) continue;
        const nb = cellKey(cx + dx, cy + dy);
        const p2 = nodePos.get(nb);
        if (!p2) continue;
        const w = dist(p1, p2);
        if (w <= 1.2) {
          const cost = w * 1.15;
          addEdge(cid, nb, cost);
          addEdge(nb, cid, cost);
        }
      }
    }
  }

  function findSimilarSubpath(pA, pB) {
    const direct = dist(pA, pB);
    const tol = Math.min(3.8, Math.max(0.7, 0.16 * direct));
    let best = null;
    let bestScore = Infinity;

    for (let k = 0; k < libChunks.length; k++) {
      const ch = libChunks[k];
      // Fast bounding-box rejection
      if (
        pA[0] < ch.minX - tol || pA[0] > ch.maxX + tol ||
        pA[1] < ch.minY - tol || pA[1] > ch.maxY + tol ||
        pB[0] < ch.minX - tol || pB[0] > ch.maxX + tol ||
        pB[1] < ch.minY - tol || pB[1] > ch.maxY + tol
      ) {
        continue;
      }

      const c = ch.pts;
      let ia = -1, daMin = Infinity;
      let ib = -1, dbMin = Infinity;
      for (let i = 0; i < c.length; i++) {
        const da = dist(c[i], pA);
        if (da < daMin) { daMin = da; ia = i; }
        const db = dist(c[i], pB);
        if (db < dbMin) { dbMin = db; ib = i; }
      }
      if (daMin > tol || dbMin > tol || ia === ib || daMin + dbMin >= 0.35 * direct) {
        continue;
      }

      const count = Math.abs(ib - ia) + 1;
      if (count < 3) continue;

      let plen = 0;
      let maxStep = 0;
      const step = ia < ib ? 1 : -1;
      for (let i = ia; i !== ib; i += step) {
        const sl = dist(c[i], c[i + step]);
        plen += sl;
        if (sl > maxStep) maxStep = sl;
      }
      if (maxStep >= 0.85 * direct || plen > 2.1 * direct + 4.0) continue;

      const score = daMin + dbMin + 0.6 * maxStep + 0.1 * Math.abs(plen - direct);
      if (score < bestScore) {
        bestScore = score;
        const sub = new Array(count);
        for (let j = 0; j < count; j++) {
          sub[j] = c[ia + j * step];
        }
        best = sub;
      }
    }
    return best;
  }

  function findGraphPath(pA, pB) {
    if (!nodes.length) return null;
    const direct = dist(pA, pB);
    const tol = Math.min(3.8, Math.max(0.7, 0.16 * direct));
    let ia = -1, daMin = Infinity;
    let ib = -1, dbMin = Infinity;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      const da = Math.hypot(n[1] - pA[0], n[2] - pA[1]);
      if (da < daMin) { daMin = da; ia = i; }
      const db = Math.hypot(n[1] - pB[0], n[2] - pB[1]);
      if (db < dbMin) { dbMin = db; ib = i; }
    }
    if (daMin > tol || dbMin > tol || ia === ib || daMin + dbMin >= 0.35 * direct) {
      return null;
    }

    const src = nodes[ia][0];
    const dst = nodes[ib][0];
    const maxCost = 2.6 * direct + 10.0;
    const pq = new MinHeap();
    pq.push(0, src);
    const dmap = new Map([[src, 0]]);
    const prev = new Map();

    while (pq.size > 0) {
      const [d, u] = pq.pop();
      if (d > (dmap.get(u) ?? Infinity) || d > maxCost) continue;
      if (u === dst) break;
      const edges = adj.get(u);
      if (!edges) continue;
      for (const [v, w] of edges.entries()) {
        const nd = d + w;
        if (nd < (dmap.get(v) ?? Infinity) && nd <= maxCost) {
          dmap.set(v, nd);
          prev.set(v, u);
          pq.push(nd, v);
        }
      }
    }

    if (!prev.has(dst)) return null;
    const path = [dst];
    while (path[path.length - 1] !== src) {
      path.push(prev.get(path[path.length - 1]));
    }
    path.reverse();
    if (path.length < 3) return null;

    const arr = path.map((cid) => nodePos.get(cid));
    let plen = 0;
    let maxStep = 0;
    for (let i = 0; i < arr.length - 1; i++) {
      const sl = dist(arr[i], arr[i + 1]);
      plen += sl;
      if (sl > maxStep) maxStep = sl;
    }
    if (maxStep >= 0.85 * direct || plen > 2.2 * direct + 5.0) return null;
    return arr;
  }

  return { findSimilarSubpath, findGraphPath, libCount: libChunks.length, nodeCount: nodes.length };
}

function trimSplice(pA, sub, pB) {
  let lo = 0;
  let hi = sub.length;
  while (hi - lo >= 1) {
    const p = sub[lo];
    if (dist(p, pA) < 0.05) { lo++; continue; }
    if (hi - lo >= 2) {
      const q = sub[lo + 1];
      if ((q[0] - p[0]) * (pA[0] - p[0]) + (q[1] - p[1]) * (pA[1] - p[1]) > 0) {
        lo++;
        continue;
      }
    }
    break;
  }
  while (hi - lo >= 1) {
    const p = sub[hi - 1];
    if (dist(p, pB) < 0.05) { hi--; continue; }
    if (hi - lo >= 2) {
      const q = sub[hi - 2];
      if ((q[0] - p[0]) * (pB[0] - p[0]) + (q[1] - p[1]) * (pB[1] - p[1]) > 0) {
        hi--;
        continue;
      }
    }
    break;
  }
  return sub.slice(lo, hi);
}

export function computeView(points) {
  const xs = points.map((p) => p[0]).sort((a, b) => a - b);
  const ys = points.map((p) => p[1]).sort((a, b) => a - b);
  const loX = percentile(xs, 2), hiX = percentile(xs, 98);
  const loY = percentile(ys, 2), hiY = percentile(ys, 98);
  const cx = (loX + hiX) / 2;
  const cy = (loY + hiY) / 2;
  const sc = Math.min(850 / Math.max(hiX - loX, 3), 950 / Math.max(hiY - loY, 3));
  return [cx, cy, Math.log(sc)];
}

export function partialChunks(chunks, q) {
  const segLens = chunks.map((c) => {
    const sl = new Array(Math.max(0, c.length - 1));
    for (let i = 0; i < c.length - 1; i++) sl[i] = dist(c[i], c[i + 1]);
    return sl;
  });
  let total = 0;
  for (const sl of segLens) {
    for (let i = 0; i < sl.length; i++) total += sl[i];
  }
  if (total <= 0) return chunks.slice(0, 1);

  const target = Math.max(0, Math.min(q, 1)) * total;
  let acc = 0;
  const out = [];
  for (let ci = 0; ci < chunks.length; ci++) {
    const c = chunks[ci];
    const sl = segLens[ci];
    let clen = 0;
    for (let i = 0; i < sl.length; i++) clen += sl[i];
    if (acc + clen <= target) {
      out.push(c);
      acc += clen;
      continue;
    }
    let rem = target - acc;
    for (let i = 0; i < sl.length; i++) {
      const L = sl[i];
      if (L <= 0) continue;
      if (rem <= L) {
        const t = rem / L;
        const tip = [c[i][0] + t * (c[i + 1][0] - c[i][0]), c[i][1] + t * (c[i + 1][1] - c[i][1])];
        const part = c.slice(0, i + 1);
        part.push(tip);
        if (part.length >= 2) out.push(part);
        return out;
      }
      rem -= L;
    }
    out.push(c);
    return out;
  }
  return out;
}

export function buildSchedule(months) {
  const sched = [];
  for (let m = 1; m <= 12; m++) {
    const v = months[m];
    if (!v || !v.length) continue;
    const cum = new Array(v.length);
    let sum = 0;
    for (let i = 0; i < v.length; i++) {
      sum += v[i].distKm + 4;
      cum[i] = sum;
    }
    for (let i = 0; i < v.length; i++) {
      const wPrev = i > 0 ? cum[i - 1] / sum : 0;
      const wCur = cum[i] / sum;
      sched.push([(m - 1 + wPrev) / 12, (m - 1 + wCur) / 12, v[i]]);
    }
  }
  return sched;
}

export function parseTimelineJSON(rawData) {
  const { format, activities, gpsRaw } = extractRawRecords(rawData);

  // Auto-detect median latitude so Mercator km scaling works anywhere on Earth
  const lats = [];
  for (const a of activities) lats.push(a.startLL[0], a.endLL[0]);
  const medianLat = median(lats);
  const cosLat = Math.max(0.15, Math.cos((medianLat * Math.PI) / 180));
  const C = 40075 * cosLat;

  // Project and sort all GPS points
  const allGps = gpsRaw.map(([t, lat, lon]) => [t, project(lat, lon, C)]);
  allGps.sort((a, b) => a[0] - b[0]);
  const T = allGps.map((p) => p[0]);

  const yearCounts = new Map();
  for (const a of activities) {
    yearCounts.set(a.year, (yearCounts.get(a.year) || 0) + 1);
  }
  const years = Array.from(yearCounts.keys()).sort((a, b) => b - a);

  // Build route index lazily on first buildYearData({ repairRoutes: true }) call
  let routeIndex = null;

  function buildYearData(year, { repairRoutes = true } = {}) {
    if (repairRoutes && !routeIndex) {
      routeIndex = buildRouteIndex(allGps);
    }

    const filtered = activities
      .filter((a) => a.year === Number(year))
      .sort((a, b) => a.t0 - b.t0);

    if (!filtered.length) {
      throw new Error(`No trips were found for ${year}. Try picking a different year.`);
    }

    const trips = [];
    let t1Repaired = 0;
    let t2Repaired = 0;
    let keptUnmatchedLong = 0;
    let teleports = 0;
    let spikes = 0;
    let totalKm = 0;

    for (const a of filtered) {
      const i0 = bisectRight(T, a.t0);
      const i1 = bisectLeft(T, a.t1);
      const raw = [[a.t0, project(a.startLL[0], a.startLL[1], C), true]];
      for (let i = i0; i < i1; i++) {
        raw.push([allGps[i][0], allGps[i][1], false]);
      }
      raw.push([a.t1, project(a.endLL[0], a.endLL[1], C), true]);

      let [ptsC, rmSp] = despike(raw);
      spikes += rmSp;
      ptsC = stripBadEdges(ptsC);
      if (ptsC.length < 2) continue;

      const chunks = [];
      let cur = [ptsC[0][1]];

      for (let i = 1; i < ptsC.length; i++) {
        const [tPrev, pPrev, ep] = ptsC[i - 1];
        const [t, p, ec] = ptsC[i];
        const d = dist(p, pPrev);
        const dtMin = (t - tPrev) / 60.0;
        const spd = d / Math.max(dtMin / 60.0, 1 / 60);

        if (spd > 250.0 && d > 10.0) {
          teleports++;
          if (cur.length >= 2) chunks.push(cur);
          cur = [p];
          continue;
        }

        if (repairRoutes && (d > 5.0 || (dtMin > 12.0 && d > 1.5) || ((ep || ec) && d > 2.0))) {
          const sub = routeIndex.findSimilarSubpath(pPrev, p);
          if (sub) {
            t1Repaired++;
            const trimmed = trimSplice(pPrev, sub, p);
            for (const q of trimmed) cur.push(q);
            cur.push(p);
          } else {
            const gpath = routeIndex.findGraphPath(pPrev, p);
            if (gpath) {
              t2Repaired++;
              const trimmed = trimSplice(pPrev, gpath, p);
              for (const q of trimmed) cur.push(q);
              cur.push(p);
            } else {
              if (d > 12.0) keptUnmatchedLong++;
              cur.push(p);
            }
          }
        } else {
          cur.push(p);
        }
      }
      if (cur.length >= 2) chunks.push(cur);

      const finalChunks = chunks.filter((c) => c.length >= 2);
      if (!finalChunks.length) continue;

      const rgb = hsvToRgb((trips.length * 0.618034) % 1, 0.75, 1);
      const color = `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
      trips.push({
        month: a.month,
        distKm: a.distKm,
        chunks: finalChunks,
        color,
      });
      totalKm += a.distKm;
    }

    if (!trips.length) {
      throw new Error(`No drawable trips were found for ${year}.`);
    }

    const months = {};
    const monthKm = {};
    const allPts = [];
    for (let m = 1; m <= 12; m++) {
      months[m] = [];
      monthKm[m] = 0;
    }
    for (const t of trips) {
      months[t.month].push(t);
      monthKm[t.month] += t.distKm;
      for (const c of t.chunks) {
        for (const p of c) allPts.push(p);
      }
    }

    const allv = computeView(allPts);
    const views = {};
    for (let m = 1; m <= 12; m++) {
      if (!months[m].length) {
        views[m] = allv.slice();
      } else {
        const mPts = [];
        for (const t of months[m]) {
          for (const c of t.chunks) {
            for (const p of c) mPts.push(p);
          }
        }
        views[m] = computeView(mPts);
      }
    }

    const sched = buildSchedule(months);
    const totalChunks = trips.reduce((acc, t) => acc + t.chunks.length, 0);

    return {
      year: Number(year),
      C,
      medianLat,
      trips,
      months,
      monthKm,
      allv,
      views,
      sched,
      stats: {
        tripCount: trips.length,
        chunkCount: totalChunks,
        totalKm,
        t1Repaired,
        t2Repaired,
        repaired: t1Repaired + t2Repaired,
        keptUnmatchedLong,
        teleports,
        spikes,
      },
    };
  }

  return {
    format,
    years,
    yearCounts: Object.fromEntries(yearCounts),
    totalActivities: activities.length,
    totalGpsPoints: allGps.length,
    medianLat,
    C,
    buildYearData,
  };
}
