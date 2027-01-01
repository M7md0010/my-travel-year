// Esri World Imagery satellite tile fetcher with CORS, LRU cache,
// bounded concurrency, retries, and graceful dark-tile fallback.

const TILE_URL =
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
const MAX_CACHE = 600;
const CONCURRENCY = 8;

function createFallbackTile() {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#0e151d";
  ctx.fillRect(0, 0, 256, 256);
  return c;
}

export class TileStore {
  constructor() {
    this.cache = new Map(); // key -> ImageBitmap | HTMLImageElement | HTMLCanvasElement
    this.inflight = new Map(); // key -> Promise
    this.fallback = createFallbackTile();
  }

  clear() {
    for (const val of this.cache.values()) {
      if (val && typeof val.close === "function" && val !== this.fallback) {
        try { val.close(); } catch { /* ignore */ }
      }
    }
    this.cache.clear();
  }

  getCached(key) {
    if (!this.cache.has(key)) return null;
    const val = this.cache.get(key);
    this.cache.delete(key);
    this.cache.set(key, val);
    return val;
  }

  setCached(key, val) {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    } else if (this.cache.size >= MAX_CACHE) {
      const oldestKey = this.cache.keys().next().value;
      const oldest = this.cache.get(oldestKey);
      this.cache.delete(oldestKey);
      if (oldest && typeof oldest.close === "function" && oldest !== this.fallback) {
        try { oldest.close(); } catch { /* ignore */ }
      }
    }
    this.cache.set(key, val);
  }

  async _decodeBlob(blob) {
    if (typeof createImageBitmap === "function") {
      return await createImageBitmap(blob);
    }
    return await new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = (err) => {
        URL.revokeObjectURL(url);
        reject(err);
      };
      img.src = url;
    });
  }

  async _downloadTile(z, x, y, key, signal) {
    const url = TILE_URL.replace("{z}", z).replace("{y}", y).replace("{x}", x);
    for (let attempt = 0; attempt < 3; attempt++) {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
      try {
        const res = await fetch(url, { mode: "cors", signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        const bmp = await this._decodeBlob(blob);
        this.setCached(key, bmp);
        return bmp;
      } catch (err) {
        if (err?.name === "AbortError") throw err;
        if (attempt === 2) {
          this.setCached(key, this.fallback);
          return this.fallback;
        }
        await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
      }
    }
    return this.fallback;
  }

  getTile(z, x, y, signal) {
    const key = `${z}_${x}_${y}`;
    const hit = this.getCached(key);
    if (hit) return Promise.resolve(hit);
    if (this.inflight.has(key)) return this.inflight.get(key);
    const p = this._downloadTile(z, x, y, key, signal).finally(() => {
      this.inflight.delete(key);
    });
    this.inflight.set(key, p);
    return p;
  }

  computeGrid(cam, sc, W, H, C) {
    // Match the 1080px reference zoom level so 720p shows the exact same geography
    const refScale = W / 1080;
    const effSc = sc * refScale;
    const z = Math.min(17, Math.max(2, Math.round(Math.log2((effSc * C) / 256))));
    const n = 2 ** z;
    const size = C / n;
    const left = cam[0] - W / 2 / effSc;
    const top = cam[1] - (H * 0.47) / effSc;
    const x0 = Math.floor(left / size);
    const y0 = Math.floor(top / size);
    const nx = Math.floor((left + W / effSc) / size) - x0 + 1;
    const ny = Math.floor((top + H / effSc) / size) - y0 + 1;

    const cells = [];
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        // Proper positive modulo in JavaScript
        const wx = (((x0 + i) % n) + n) % n;
        const wy = Math.min(Math.max(y0 + j, 0), n - 1);
        cells.push({
          z,
          x: wx,
          y: wy,
          key: `${z}_${wx}_${wy}`,
          dx: (x0 * size - left) * effSc + i * size * effSc,
          dy: (y0 * size - top) * effSc + j * size * effSc,
          dw: size * effSc,
          dh: size * effSc,
        });
      }
    }
    return { z, effSc, cells };
  }

  async prefetchGrid(grid, signal) {
    const missing = [];
    const seen = new Set();
    for (const c of grid.cells) {
      if (seen.has(c.key)) continue;
      seen.add(c.key);
      if (!this.cache.has(c.key)) missing.push(c);
    }

    if (missing.length) {
      let idx = 0;
      const workers = new Array(Math.min(CONCURRENCY, missing.length)).fill(0).map(async () => {
        while (idx < missing.length) {
          if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
          const c = missing[idx++];
          await this.getTile(c.z, c.x, c.y, signal);
        }
      });
      await Promise.all(workers);
    }

    const tileMap = new Map();
    for (const c of grid.cells) {
      tileMap.set(c.key, this.getCached(c.key) || this.fallback);
    }
    return tileMap;
  }
}
