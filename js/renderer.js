// Canvas 2D renderer reproducing the 28-second vertical satellite travel animation
// (1080x1920 reference coordinates scaled cleanly for 720p / 1080p).

import { partialChunks } from "./timeline.js";

export const FPS = 30;
export const TOTAL_FRAMES = 28 * FPS; // 840 frames
export const INTRO_FRAMES = 2 * FPS;  // 60 frames
export const OUTRO_START = 25 * FPS;  // 750 frames
export const CREDIT = "Imagery: Esri, Vantor, Earthstar Geographics, and the GIS User Community";

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const MONTH_SHORT = MONTHS.map((m) => m.slice(0, 3));
const FONT_FAMILY = `"Inter", "Segoe UI", Arial, Helvetica, sans-serif`;

function roundRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

export class TravelRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d", { alpha: false });
    this.glowCanvas = document.createElement("canvas");
    this.glowCtx = this.glowCanvas.getContext("2d");
    this.blurCanvas = document.createElement("canvas");
    this.blurCtx = this.blurCanvas.getContext("2d");
    this.shadeGrad = null;
    this.lastW = 0;
    this.lastH = 0;
    this.supportsFilter = typeof this.blurCtx.filter === "string";
  }

  _ensureSize(W, H) {
    if (this.lastW === W && this.lastH === H) return;
    this.lastW = W;
    this.lastH = H;
    if (this.canvas.width !== W || this.canvas.height !== H) {
      this.canvas.width = W;
      this.canvas.height = H;
    }
    const gw = Math.max(1, Math.floor(W / 2));
    const gh = Math.max(1, Math.floor(H / 2));
    this.glowCanvas.width = gw;
    this.glowCanvas.height = gh;
    this.blurCanvas.width = gw;
    this.blurCanvas.height = gh;

    // Matches Python shade curve: [0, .22, .68, .82, 1] -> [.35, .65, .65, .3, .2]
    const grad = this.ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0.0, "rgba(0,0,0,0.65)");
    grad.addColorStop(0.22, "rgba(0,0,0,0.35)");
    grad.addColorStop(0.68, "rgba(0,0,0,0.35)");
    grad.addColorStop(0.82, "rgba(0,0,0,0.70)");
    grad.addColorStop(1.0, "rgba(0,0,0,0.80)");
    this.shadeGrad = grad;
  }

  stepCamera(cam, frame, yearData) {
    const g = Math.min(Math.max((frame - INTRO_FRAMES) / (OUTRO_START - INTRO_FRAMES), 0), 1);
    const m = Math.min(Math.floor(g * 12) + 1, 12);
    const target = frame >= OUTRO_START ? yearData.allv : yearData.views[m];
    cam[0] += (target[0] - cam[0]) * 0.09;
    cam[1] += (target[1] - cam[1]) * 0.09;
    cam[2] += (target[2] - cam[2]) * 0.09;
    return { g, m, sc: Math.exp(cam[2]) };
  }

  drawFrame({ frame, W, H, title, yearData, cam, g, m, sc, grid, tileMap }) {
    this._ensureSize(W, H);
    const ctx = this.ctx;
    const s = W / 1080;
    const effSc = sc * s;

    // 1. Satellite tile mosaic
    ctx.fillStyle = "#0e151d";
    ctx.fillRect(0, 0, W, H);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    for (const c of grid.cells) {
      const img = tileMap.get(c.key);
      if (!img) continue;
      // +0.75 px overlap avoids hairline seams between adjacent tiles
      ctx.drawImage(img, Math.floor(c.dx), Math.floor(c.dy), Math.ceil(c.dw) + 1, Math.ceil(c.dh) + 1);
    }

    // 2. Vertical dark scrim for contrast behind routes & text
    ctx.fillStyle = this.shadeGrad;
    ctx.fillRect(0, 0, W, H);

    // 3. Collect completed and active trip
    let done = 0;
    let live = null;
    const old = [];
    for (let i = 0; i < yearData.sched.length; i++) {
      const [a, b, t] = yearData.sched[i];
      if (g >= b) {
        done += t.distKm;
        old.push(t);
      } else if (g > a) {
        const q = (g - a) / (b - a);
        done += t.distKm * q;
        live = [t, q];
        break;
      } else {
        break;
      }
    }

    const ox = W / 2;
    const oy = H * 0.47;

    const strokeChunks = (targetCtx, chunks, scaleFactor) => {
      targetCtx.beginPath();
      for (let ci = 0; ci < chunks.length; ci++) {
        const c = chunks[ci];
        if (c.length < 2) continue;
        targetCtx.moveTo(((c[0][0] - cam[0]) * effSc + ox) * scaleFactor, ((c[0][1] - cam[1]) * effSc + oy) * scaleFactor);
        for (let i = 1; i < c.length; i++) {
          targetCtx.lineTo(((c[i][0] - cam[0]) * effSc + ox) * scaleFactor, ((c[i][1] - cam[1]) * effSc + oy) * scaleFactor);
        }
      }
      targetCtx.stroke();
    };

    // 4. Historical completed routes
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = Math.max(1.2, 2.1 * s);
    for (let i = 0; i < old.length; i++) {
      const t = old[i];
      ctx.strokeStyle = t.color;
      strokeChunks(ctx, t.chunks, 1);
    }

    // 5. Glowing hot trail + active trip tip
    const hot = old.slice(-6);
    if (live) hot.push(live[0]);
    if (hot.length && frame < OUTRO_START) {
      const hotDraw = [];
      for (const t of hot) {
        const chs = live && t === live[0] ? partialChunks(t.chunks, live[1]) : t.chunks;
        const valid = chs.filter((c) => c.length >= 2);
        if (valid.length) hotDraw.push([valid, t.color]);
      }

      if (hotDraw.length) {
        const gctx = this.glowCtx;
        const gw = this.glowCanvas.width;
        const gh = this.glowCanvas.height;
        gctx.clearRect(0, 0, gw, gh);
        gctx.lineCap = "round";
        gctx.lineJoin = "round";
        gctx.lineWidth = Math.max(4, 16 * s * 0.5);
        for (const [chs, color] of hotDraw) {
          gctx.strokeStyle = color;
          strokeChunks(gctx, chs, 0.5);
        }

        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        if (this.supportsFilter) {
          const bctx = this.blurCtx;
          bctx.clearRect(0, 0, gw, gh);
          bctx.filter = `blur(${Math.max(2, 9 * s * 0.5).toFixed(1)}px)`;
          bctx.drawImage(this.glowCanvas, 0, 0);
          bctx.filter = "none";
          ctx.drawImage(this.blurCanvas, 0, 0, W, H);
        } else {
          ctx.globalAlpha = 0.65;
          ctx.drawImage(this.glowCanvas, 0, 0, W, H);
        }
        ctx.restore();

        // Crisp bright core strokes
        ctx.lineWidth = Math.max(2.5, 5 * s);
        for (const [chs, color] of hotDraw) {
          ctx.strokeStyle = color;
          strokeChunks(ctx, chs, 1);
        }

        // Endpoint beacon dot
        const lastEntry = hotDraw[hotDraw.length - 1];
        const lastChunk = lastEntry[0][lastEntry[0].length - 1];
        const lastPt = lastChunk[lastChunk.length - 1];
        const ex = (lastPt[0] - cam[0]) * effSc + ox;
        const ey = (lastPt[1] - cam[1]) * effSc + oy;
        ctx.beginPath();
        ctx.arc(ex, ey, 13 * s, 0, Math.PI * 2);
        ctx.fillStyle = "#ffffff";
        ctx.fill();
        ctx.beginPath();
        ctx.arc(ex, ey, 7 * s, 0, Math.PI * 2);
        ctx.fillStyle = lastEntry[1];
        ctx.fill();
      }
    }

    // 6. Typography & HUD
    ctx.textBaseline = "top";
    ctx.textAlign = "left";

    const displayTitle =
      frame < INTRO_FRAMES
        ? (title || "My Travels")
        : frame >= OUTRO_START
          ? `My ${yearData.year}`
          : MONTHS[m - 1];
    ctx.font = `800 ${Math.round(84 * s)}px ${FONT_FAMILY}`;
    ctx.fillStyle = "#ffffff";
    ctx.fillText(displayTitle, 70 * s, 110 * s);

    const sub =
      frame < INTRO_FRAMES
        ? `January \u2013 December ${yearData.year}`
        : frame >= OUTRO_START
          ? `${yearData.stats.tripCount.toLocaleString("en-US")} trips recorded`
          : `${Math.round(yearData.monthKm[m] || 0).toLocaleString("en-US")} km this month`;
    ctx.font = `700 ${Math.round(36 * s)}px ${FONT_FAMILY}`;
    ctx.fillStyle = "rgb(210, 218, 230)";
    ctx.fillText(sub, 72 * s, 220 * s);

    const numStr = Math.round(done).toLocaleString("en-US");
    ctx.font = `800 ${Math.round(170 * s)}px ${FONT_FAMILY}`;
    ctx.fillStyle = "#ffffff";
    ctx.fillText(numStr, 65 * s, 1520 * s);
    const numWidth = ctx.measureText(numStr).width;

    ctx.font = `800 ${Math.round(60 * s)}px ${FONT_FAMILY}`;
    ctx.fillText("km", 85 * s + numWidth, 1625 * s);

    // 12-month progress bars
    for (let i = 0; i < 12; i++) {
      const x = (70 + i * 79) * s;
      ctx.fillStyle = g * 12 > i ? "rgb(80, 220, 240)" : "rgb(80, 90, 105)";
      roundRectPath(ctx, x, 1740 * s, 70 * s, 8 * s, 4 * s);
      ctx.fill();

      ctx.font = `700 ${Math.round(26 * s)}px ${FONT_FAMILY}`;
      ctx.fillStyle = i === m - 1 ? "#ffffff" : "rgb(150, 158, 175)";
      ctx.fillText(MONTH_SHORT[i], x + 8 * s, 1762 * s);
    }

    // Imagery credit
    ctx.font = `600 ${Math.round(22 * s)}px ${FONT_FAMILY}`;
    ctx.fillStyle = "rgb(200, 200, 200)";
    ctx.fillText(CREDIT, 70 * s, 1850 * s);

    // 7. Smooth fade-to-black on the final 15 frames
    if (frame > TOTAL_FRAMES - 15) {
      const alpha = 1 - Math.max(0, (TOTAL_FRAMES - frame) / 15);
      ctx.fillStyle = `rgba(0,0,0,${alpha.toFixed(3)})`;
      ctx.fillRect(0, 0, W, H);
    }
  }
}
