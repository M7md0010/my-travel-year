# My Travel Year — Private Satellite Video Maker

A **100% client-side** website that lets your non-technical friends drop their Google Maps `Timeline.json` and download a 28-second vertical (9:16) H.264 `.mp4` satellite recap video — **no backend server, no uploads, no hosting bills**.

## Features
- **Complete privacy:** `Timeline.json` is parsed, repaired, and rendered right inside the user's browser.
- **Works worldwide:** Auto-detects median latitude (accurate Mercator scaling anywhere on Earth) and available years.
- **Supports both Google Timeline formats:**
  - Modern on-device exports (`semanticSegments` + optional clean `rawSignals`).
  - Legacy Google Takeout exports (`timelineObjects` / `activitySegment`).
- **Smart route repair:** Port of the despiking, stale-anchor stripping, and 2-tier personal route repair algorithm (single similar historical path + road-trace graph Dijkstra), plus smooth arc-length animation.
- **Real `.mp4` output:** Uses WebCodecs `VideoEncoder` + vendored `mp4-muxer` (`vendor/mp4-muxer.mjs`) for crisp H.264 `.mp4` downloads ready for Reels, TikTok, and WhatsApp (with automatic `MediaRecorder` fallback).

## Run locally
Because ES modules require HTTP (not `file://`), start any static server in this folder:

```bash
python -m http.server 8765
```

Then open <http://localhost:8765/>.

## Share with friends for free (30 seconds)
Since this is pure static HTML/JS/CSS with zero backend:
- **Netlify Drop:** Drag the whole `travel-video-web` folder onto <https://app.netlify.com/drop> and share the generated URL.
- **GitHub Pages:** Push this folder to a GitHub repo and enable **Settings &rarr; Pages &rarr; Deploy from branch**.
- **Cloudflare Pages / Vercel:** Connect the repo (or drag-and-drop deploy) with no build command and output directory `.`.

## Files
- `index.html` / `styles.css` — Friendly drag-and-drop UI with Android/iPhone export instructions.
- `js/timeline.js` — Parser, despiking, 2-tier route repair, view framing, and scheduling (zero DOM dependencies).
- `js/tiles.js` — Esri World Imagery CORS tile store with LRU cache, concurrency limit, retries, and fallback tile.
- `js/renderer.js` — 28s Canvas 2D satellite animation renderer (1080×1920 & 720×1280).
- `js/exporter.js` — WebCodecs H.264 MP4 encoder + `MediaRecorder` fallback.
- `js/app.js` — UI wiring, live preview, progress/ETA, cancellation, and download handling.
- `vendor/mp4-muxer.mjs` — Vendored `mp4-muxer@5.1.4` (no external JS CDN required).
