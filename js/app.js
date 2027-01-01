// Wires the drag-and-drop UI, Timeline.json parser, live preview, and MP4 exporter.

import { parseTimelineJSON } from "./timeline.js";
import { TileStore } from "./tiles.js";
import { TravelRenderer, TOTAL_FRAMES, FPS } from "./renderer.js";
import { exportVideo, detectEncoderMode } from "./exporter.js";

const els = {
  dropzone: document.getElementById("dropzone"),
  dropzoneTitle: document.getElementById("dropzoneTitle"),
  dropzoneSub: document.getElementById("dropzoneSub"),
  fileInput: document.getElementById("fileInput"),
  errorBanner: document.getElementById("errorBanner"),
  settingsCard: document.getElementById("settingsCard"),
  fileBadge: document.getElementById("fileBadge"),
  yearSelect: document.getElementById("yearSelect"),
  qualitySelect: document.getElementById("qualitySelect"),
  titleInput: document.getElementById("titleInput"),
  repairToggle: document.getElementById("repairToggle"),
  statTrips: document.getElementById("statTrips"),
  statDistance: document.getElementById("statDistance"),
  statRepaired: document.getElementById("statRepaired"),
  statSpikes: document.getElementById("statSpikes"),
  generateBtn: document.getElementById("generateBtn"),
  previewBtn: document.getElementById("previewBtn"),
  cancelBtn: document.getElementById("cancelBtn"),
  progressWrap: document.getElementById("progressWrap"),
  progressFill: document.getElementById("progressFill"),
  progressLabel: document.getElementById("progressLabel"),
  progressEta: document.getElementById("progressEta"),
  encoderNote: document.getElementById("encoderNote"),
  canvas: document.getElementById("renderCanvas"),
  outputVideo: document.getElementById("outputVideo"),
  stagePlaceholder: document.getElementById("stagePlaceholder"),
  downloadBar: document.getElementById("downloadBar"),
  downloadTitle: document.getElementById("downloadTitle"),
  downloadMeta: document.getElementById("downloadMeta"),
  downloadLink: document.getElementById("downloadLink"),
};

const tileStore = new TileStore();
const renderer = new TravelRenderer(els.canvas);

let parsedTimeline = null;
let currentYearData = null;
let currentBlobUrl = null;
let activeAbort = null;
let isPreviewing = false;
let isRendering = false;
let loadedFileName = "";

function getDims() {
  return els.qualitySelect.value === "720" ? { width: 720, height: 1280 } : { width: 1080, height: 1920 };
}

function showError(msg) {
  if (!msg) {
    els.errorBanner.hidden = true;
    els.errorBanner.textContent = "";
    return;
  }
  els.errorBanner.textContent = msg;
  els.errorBanner.hidden = false;
}

function fmtEta(sec) {
  if (sec == null || !Number.isFinite(sec) || sec <= 0) return "";
  const s = Math.ceil(sec);
  if (s < 60) return `~${s}s left`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `~${m}m ${rem}s left`;
}

function setBusy(busy) {
  isRendering = busy;
  els.generateBtn.disabled = busy;
  els.previewBtn.disabled = busy;
  els.yearSelect.disabled = busy;
  els.qualitySelect.disabled = busy;
  els.titleInput.disabled = busy;
  els.repairToggle.disabled = busy;
  els.cancelBtn.hidden = !busy;
}

function stopActiveTask() {
  if (activeAbort) {
    activeAbort.abort();
    activeAbort = null;
  }
  isPreviewing = false;
}

function revokeOutputUrl() {
  if (currentBlobUrl) {
    URL.revokeObjectURL(currentBlobUrl);
    currentBlobUrl = null;
  }
  els.outputVideo.removeAttribute("src");
  els.outputVideo.hidden = true;
  els.downloadBar.hidden = true;
  els.canvas.hidden = false;
}

function updateStats(yd) {
  const st = yd.stats;
  els.statTrips.textContent = st.tripCount.toLocaleString("en-US");
  els.statDistance.textContent = `${Math.round(st.totalKm).toLocaleString("en-US")} km`;
  els.statRepaired.textContent = st.repaired.toLocaleString("en-US");
  els.statSpikes.textContent = st.spikes.toLocaleString("en-US");
}

async function refreshStillFrame() {
  if (!currentYearData || isRendering || isPreviewing) return;
  const { width, height } = getDims();
  const cam = currentYearData.allv.slice();
  const grid = tileStore.computeGrid(cam, Math.exp(cam[2]), width, height, currentYearData.C);
  try {
    const tileMap = await tileStore.prefetchGrid(grid);
    if (isRendering || isPreviewing) return;
    els.stagePlaceholder.hidden = true;
    els.outputVideo.hidden = true;
    els.canvas.hidden = false;
    renderer.drawFrame({
      frame: TOTAL_FRAMES - 60, // showcase full-year overview frame
      W: width,
      H: height,
      title: els.titleInput.value.trim() || "My Travels",
      yearData: currentYearData,
      cam,
      g: 1,
      m: 12,
      sc: Math.exp(cam[2]),
      grid,
      tileMap,
    });
  } catch (err) {
    console.warn("Still preview warning:", err);
  }
}

function rebuildYear() {
  if (!parsedTimeline) return;
  stopActiveTask();
  revokeOutputUrl();
  showError("");
  const year = Number(els.yearSelect.value);
  const repairRoutes = els.repairToggle.checked;
  try {
    currentYearData = parsedTimeline.buildYearData(year, { repairRoutes });
    updateStats(currentYearData);
    refreshStillFrame();
  } catch (err) {
    currentYearData = null;
    showError(err?.message || "Could not prepare trips for that year.");
  }
}

async function handleFile(file) {
  if (!file) return;
  stopActiveTask();
  revokeOutputUrl();
  showError("");

  els.dropzoneTitle.textContent = `Reading ${file.name}\u2026`;
  els.dropzoneSub.textContent = "Parsing locally in your browser — nothing is uploaded.";

  try {
    const text = await file.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error("Could not parse this file as JSON. Please select a valid Google Maps Timeline.json export.");
    }

    parsedTimeline = parseTimelineJSON(json);
    loadedFileName = file.name;

    els.yearSelect.innerHTML = "";
    for (const y of parsedTimeline.years) {
      const opt = document.createElement("option");
      opt.value = String(y);
      const count = parsedTimeline.yearCounts[y] || 0;
      opt.textContent = `${y} (${count.toLocaleString("en-US")} trips)`;
      els.yearSelect.appendChild(opt);
    }

    els.fileBadge.textContent = `${file.name} \u2022 ${(file.size / (1024 * 1024)).toFixed(1)} MB`;
    els.dropzone.classList.add("is-loaded");
    els.dropzoneTitle.textContent = `Loaded ${file.name}`;
    els.dropzoneSub.textContent = `${parsedTimeline.totalActivities.toLocaleString("en-US")} total trips found across ${parsedTimeline.years.length} year${parsedTimeline.years.length === 1 ? "" : "s"}. Click or drop to switch files.`;
    els.settingsCard.hidden = false;

    const { width, height } = getDims();
    const enc = await detectEncoderMode(width, height);
    els.encoderNote.textContent = enc.label;

    rebuildYear();
  } catch (err) {
    parsedTimeline = null;
    currentYearData = null;
    els.dropzone.classList.remove("is-loaded");
    els.dropzoneTitle.innerHTML = "Drop your <code>Timeline.json</code> here";
    els.dropzoneSub.textContent = "or click to choose a file from your device (Android, iPhone, or Google Takeout)";
    els.settingsCard.hidden = true;
    showError(err?.message || "Something went wrong while reading that file.");
  }
}

async function runLivePreview() {
  if (!currentYearData || isRendering) return;
  if (isPreviewing) {
    stopActiveTask();
    els.previewBtn.textContent = "Live Preview";
    return;
  }

  revokeOutputUrl();
  showError("");
  els.stagePlaceholder.hidden = true;
  els.canvas.hidden = false;

  const abort = new AbortController();
  activeAbort = abort;
  isPreviewing = true;
  els.previewBtn.textContent = "Stop Preview";

  const { width, height } = getDims();
  const title = els.titleInput.value.trim() || "My Travels";
  const cam = currentYearData.views[1].slice();

  try {
    // Smooth fast preview at 2x frame step so it plays quickly without encoding overhead
    for (let f = 0; f < TOTAL_FRAMES; f += 2) {
      if (abort.signal.aborted) break;
      const t0 = performance.now();
      const { g, m, sc } = renderer.stepCamera(cam, f, currentYearData);
      if (f + 1 < TOTAL_FRAMES) renderer.stepCamera(cam, f + 1, currentYearData);
      const grid = tileStore.computeGrid(cam, sc, width, height, currentYearData.C);
      const tileMap = await tileStore.prefetchGrid(grid, abort.signal);
      if (abort.signal.aborted) break;
      renderer.drawFrame({
        frame: f,
        W: width,
        H: height,
        title,
        yearData: currentYearData,
        cam,
        g,
        m,
        sc,
        grid,
        tileMap,
      });
      const wait = Math.max(0, 1000 / FPS - (performance.now() - t0));
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    }
  } catch (err) {
    if (err?.name !== "AbortError") {
      showError(err?.message || "Preview failed.");
    }
  } finally {
    isPreviewing = false;
    els.previewBtn.textContent = "Live Preview";
    if (activeAbort === abort) activeAbort = null;
  }
}

async function runExport() {
  if (!currentYearData || isRendering) return;
  stopActiveTask();
  revokeOutputUrl();
  showError("");
  els.stagePlaceholder.hidden = true;
  els.canvas.hidden = false;

  const { width, height } = getDims();
  const title = els.titleInput.value.trim() || "My Travels";
  const abort = new AbortController();
  activeAbort = abort;
  setBusy(true);
  els.progressWrap.hidden = false;
  els.progressFill.style.width = "0%";
  els.progressLabel.textContent = "Loading satellite tiles\u2026";
  els.progressEta.textContent = "";

  try {
    const result = await exportVideo({
      canvas: els.canvas,
      renderer,
      tileStore,
      yearData: currentYearData,
      title,
      width,
      height,
      signal: abort.signal,
      onProgress: ({ frame, total, etaSec, phase }) => {
        const pct = Math.round((frame / total) * 100);
        els.progressFill.style.width = `${pct}%`;
        els.progressLabel.textContent = `${phase}: ${pct}% (${frame}/${total} frames)`;
        els.progressEta.textContent = fmtEta(etaSec);
      },
    });

    currentBlobUrl = URL.createObjectURL(result.blob);
    const filename = `my_${currentYearData.year}_satellite.${result.ext}`;
    const sizeMb = (result.blob.size / (1024 * 1024)).toFixed(1);

    els.canvas.hidden = true;
    els.outputVideo.src = currentBlobUrl;
    els.outputVideo.hidden = false;
    els.downloadLink.href = currentBlobUrl;
    els.downloadLink.download = filename;
    els.downloadLink.textContent = `Download ${result.ext.toUpperCase()} (${sizeMb} MB)`;
    els.downloadTitle.textContent = `Your ${currentYearData.year} video is ready!`;
    els.downloadMeta.textContent = `${width}\u00d7${height} \u2022 28s \u2022 ${result.ext.toUpperCase()}`;
    els.downloadBar.hidden = false;
    els.progressLabel.textContent = `Done! Saved ${filename} (${sizeMb} MB).`;
    els.progressEta.textContent = "";
    els.outputVideo.play().catch(() => { /* autoplay may be blocked */ });
  } catch (err) {
    if (err?.name === "AbortError") {
      els.progressLabel.textContent = "Cancelled.";
      els.progressEta.textContent = "";
      refreshStillFrame();
    } else {
      showError(err?.message || "Failed to generate the video.");
      els.progressWrap.hidden = true;
    }
  } finally {
    setBusy(false);
    if (activeAbort === abort) activeAbort = null;
  }
}

// Event wiring
els.dropzone.addEventListener("click", () => els.fileInput.click());
els.dropzone.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    els.fileInput.click();
  }
});

els.fileInput.addEventListener("change", (e) => {
  const file = e.target.files?.[0];
  if (file) handleFile(file);
  e.target.value = "";
});

["dragenter", "dragover"].forEach((evt) => {
  els.dropzone.addEventListener(evt, (e) => {
    e.preventDefault();
    e.stopPropagation();
    els.dropzone.classList.add("is-dragover");
  });
});

["dragleave", "drop"].forEach((evt) => {
  els.dropzone.addEventListener(evt, (e) => {
    e.preventDefault();
    e.stopPropagation();
    els.dropzone.classList.remove("is-dragover");
  });
});

els.dropzone.addEventListener("drop", (e) => {
  const file = e.dataTransfer?.files?.[0];
  if (file) handleFile(file);
});

els.yearSelect.addEventListener("change", rebuildYear);
els.repairToggle.addEventListener("change", rebuildYear);
els.titleInput.addEventListener("input", () => {
  if (!isRendering && !isPreviewing) refreshStillFrame();
});
els.qualitySelect.addEventListener("change", async () => {
  const { width, height } = getDims();
  const enc = await detectEncoderMode(width, height);
  els.encoderNote.textContent = enc.label;
  refreshStillFrame();
});

els.generateBtn.addEventListener("click", runExport);
els.previewBtn.addEventListener("click", runLivePreview);
els.cancelBtn.addEventListener("click", () => {
  stopActiveTask();
  if (isPreviewing) els.previewBtn.textContent = "Live Preview";
});

// Show WebCodecs readiness immediately on page load
detectEncoderMode(1080, 1920).then((enc) => {
  els.encoderNote.textContent = enc.label;
});
