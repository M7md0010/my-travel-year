# My Travel Year

Turn your Google Maps `Timeline.json` export into a 28-second vertical (9:16) satellite recap video — right in your browser.

**Try it live:** https://m7md0010.github.io/my-travel-year/

## How to use

1. **Export your Timeline data:**
   - **Android:** Settings → Location → Location services → Timeline → **Export Timeline data**.
   - **iPhone:** Google Maps → profile picture → Your Timeline → `...` → Location & privacy settings → **Export Timeline data**.
2. **Open the site** and drop `Timeline.json` onto the upload box.
3. **Pick your year, title, and resolution**, then click **Generate Video (.mp4)** to render and download.

## Privacy

Everything runs locally in your browser with no backend server. Your `Timeline.json` is never uploaded anywhere; the only outbound requests are for Esri satellite map tiles.

## What it does under the hood

- Supports both modern on-device exports (`semanticSegments` + optional `rawSignals`) and legacy Google Takeout exports (`timelineObjects`).
- Auto-detects median latitude so distance and speed calculations scale properly anywhere in the world.
- Removes single-point GPS spikes and stale start/end jumps, then repairs missing-data gaps by matching against your own past routes and a grid-snapped graph of your recorded tracks.
- Renders a 28-second animation at 30 fps (`1080×1920` or `720×1280`) on Canvas 2D with smooth arc-length playback and automatic monthly camera framing.
- Encodes H.264 `.mp4` directly in the browser via WebCodecs and `mp4-muxer`, with an automatic `MediaRecorder` fallback for older browsers.

## Run locally

Since the app uses ES modules, serve it over HTTP instead of opening `index.html` directly:

```bash
git clone https://github.com/M7md0010/my-travel-year.git
cd my-travel-year
python -m http.server 8000
```

Open http://localhost:8000 in Chrome, Edge, or Safari.

## Credits

- Satellite imagery: Esri, Vantor, Earthstar Geographics, and the GIS User Community.
- In-browser MP4 muxing: [mp4-muxer](https://github.com/Vanilagy/mp4-muxer) (`vendor/mp4-muxer.mjs`).
