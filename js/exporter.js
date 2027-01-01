// Browser-native MP4 (H.264) exporter using WebCodecs + vendored mp4-muxer,
// with automatic MediaRecorder fallback for older browsers.

import { Muxer, ArrayBufferTarget } from "../vendor/mp4-muxer.mjs";
import { FPS, TOTAL_FRAMES } from "./renderer.js";

const AVC_CANDIDATES = [
  "avc1.64002a", // High Level 4.2
  "avc1.640028", // High Level 4.0
  "avc1.4d002a", // Main Level 4.2
  "avc1.42002a", // Baseline Level 4.2
];

export async function findSupportedH264Config(width, height, fps = FPS) {
  if (typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined") {
    return null;
  }
  const bitrate = width >= 1000 ? 8_000_000 : 4_500_000;
  for (const codec of AVC_CANDIDATES) {
    const config = {
      codec,
      width,
      height,
      bitrate,
      framerate: fps,
      hardwareAcceleration: "no-preference",
      avc: { format: "avc" },
    };
    try {
      const res = await VideoEncoder.isConfigSupported(config);
      if (res && res.supported) return res.config || config;
    } catch {
      /* try next codec */
    }
  }
  return null;
}

export async function detectEncoderMode(width = 1080, height = 1920) {
  const cfg = await findSupportedH264Config(width, height, FPS);
  if (cfg) {
    return {
      mode: "webcodecs",
      label: `Fast H.264 MP4 export enabled in this browser (${cfg.codec}).`,
    };
  }
  if (typeof MediaRecorder !== "undefined") {
    return {
      mode: "mediarecorder",
      label: "This browser doesn't support WebCodecs H.264; will record via MediaRecorder instead.",
    };
  }
  return {
    mode: "unsupported",
    label: "Video export isn't supported in this browser. Please try Chrome, Edge, or Safari.",
  };
}

function pickRecorderMime() {
  const types = [
    "video/mp4;codecs=avc1",
    "video/mp4",
    "video/webm;codecs=vp9",
    "video/webm;codecs=vp8",
    "video/webm",
  ];
  for (const t of types) {
    if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(t)) {
      return t;
    }
  }
  return "";
}

async function waitForQueue(encoder, maxQueue = 8) {
  while (encoder.encodeQueueSize > maxQueue) {
    await new Promise((r) => setTimeout(r, 8));
  }
}

export async function exportVideo({
  canvas,
  renderer,
  tileStore,
  yearData,
  title,
  width,
  height,
  onProgress,
  signal,
}) {
  const h264Config = await findSupportedH264Config(width, height, FPS);
  if (h264Config) {
    return await exportWithWebCodecs({
      canvas,
      renderer,
      tileStore,
      yearData,
      title,
      width,
      height,
      config: h264Config,
      onProgress,
      signal,
    });
  }
  if (typeof MediaRecorder !== "undefined" && typeof canvas.captureStream === "function") {
    return await exportWithMediaRecorder({
      canvas,
      renderer,
      tileStore,
      yearData,
      title,
      width,
      height,
      onProgress,
      signal,
    });
  }
  throw new Error("Video export is not supported in this browser. Please open this page in Chrome or Edge.");
}

async function exportWithWebCodecs({
  canvas,
  renderer,
  tileStore,
  yearData,
  title,
  width,
  height,
  config,
  onProgress,
  signal,
}) {
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: "avc", width, height },
    fastStart: "in-memory",
    firstTimestampBehavior: "offset",
  });

  let encodeError = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (err) => { encodeError = err; },
  });
  encoder.configure(config);

  const cam = yearData.views[1].slice();
  const frameDurationUs = Math.round(1_000_000 / FPS);
  const startMs = performance.now();

  try {
    for (let f = 0; f < TOTAL_FRAMES; f++) {
      if (signal?.aborted) throw new DOMException("Render cancelled", "AbortError");
      if (encodeError) throw encodeError;

      const { g, m, sc } = renderer.stepCamera(cam, f, yearData);
      const grid = tileStore.computeGrid(cam, sc, width, height, yearData.C);
      const tileMap = await tileStore.prefetchGrid(grid, signal);

      renderer.drawFrame({
        frame: f,
        W: width,
        H: height,
        title,
        yearData,
        cam,
        g,
        m,
        sc,
        grid,
        tileMap,
      });

      const vf = new VideoFrame(canvas, {
        timestamp: f * frameDurationUs,
        duration: frameDurationUs,
      });
      try {
        encoder.encode(vf, { keyFrame: f % 60 === 0 });
      } finally {
        vf.close();
      }

      if (encoder.encodeQueueSize > 8) {
        await waitForQueue(encoder, 4);
      } else if (f % 4 === 0) {
        await new Promise((r) => setTimeout(r, 0));
      }

      if (onProgress && (f % 2 === 0 || f === TOTAL_FRAMES - 1)) {
        const elapsedSec = (performance.now() - startMs) / 1000;
        const doneCount = f + 1;
        const etaSec = doneCount > 5 ? (elapsedSec / doneCount) * (TOTAL_FRAMES - doneCount) : null;
        onProgress({ frame: doneCount, total: TOTAL_FRAMES, etaSec, phase: "Rendering MP4" });
      }
    }

    if (onProgress) {
      onProgress({ frame: TOTAL_FRAMES, total: TOTAL_FRAMES, etaSec: 0, phase: "Finalizing MP4" });
    }
    await encoder.flush();
    if (encodeError) throw encodeError;
    muxer.finalize();

    const blob = new Blob([target.buffer], { type: "video/mp4" });
    return { blob, ext: "mp4", mimeType: "video/mp4" };
  } finally {
    try {
      if (encoder.state !== "closed") encoder.close();
    } catch {
      /* ignore */
    }
  }
}

async function exportWithMediaRecorder({
  canvas,
  renderer,
  tileStore,
  yearData,
  title,
  width,
  height,
  onProgress,
  signal,
}) {
  const mimeType = pickRecorderMime();
  const ext = mimeType.includes("mp4") ? "mp4" : "webm";
  const stream = canvas.captureStream(0);
  const track = stream.getVideoTracks()[0];
  const chunks = [];
  const recorder = new MediaRecorder(
    stream,
    mimeType
      ? { mimeType, videoBitsPerSecond: width >= 1000 ? 8_000_000 : 4_500_000 }
      : { videoBitsPerSecond: width >= 1000 ? 8_000_000 : 4_500_000 }
  );

  const stopped = new Promise((resolve) => {
    recorder.onstop = resolve;
  });
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  recorder.start();
  const cam = yearData.views[1].slice();
  const startMs = performance.now();
  const frameIntervalMs = 1000 / FPS;

  try {
    for (let f = 0; f < TOTAL_FRAMES; f++) {
      if (signal?.aborted) throw new DOMException("Render cancelled", "AbortError");
      const { g, m, sc } = renderer.stepCamera(cam, f, yearData);
      const grid = tileStore.computeGrid(cam, sc, width, height, yearData.C);
      const tileMap = await tileStore.prefetchGrid(grid, signal);

      renderer.drawFrame({
        frame: f,
        W: width,
        H: height,
        title,
        yearData,
        cam,
        g,
        m,
        sc,
        grid,
        tileMap,
      });

      if (track && typeof track.requestFrame === "function") track.requestFrame();
      await new Promise((r) => setTimeout(r, frameIntervalMs));

      if (onProgress && (f % 3 === 0 || f === TOTAL_FRAMES - 1)) {
        const elapsedSec = (performance.now() - startMs) / 1000;
        const doneCount = f + 1;
        const etaSec = doneCount > 5 ? (elapsedSec / doneCount) * (TOTAL_FRAMES - doneCount) : null;
        onProgress({
          frame: doneCount,
          total: TOTAL_FRAMES,
          etaSec,
          phase: `Recording ${ext.toUpperCase()}`,
        });
      }
    }
  } finally {
    if (recorder.state !== "inactive") recorder.stop();
    await stopped;
    stream.getTracks().forEach((t) => t.stop());
  }

  const finalType = mimeType || (ext === "mp4" ? "video/mp4" : "video/webm");
  return { blob: new Blob(chunks, { type: finalType }), ext, mimeType: finalType };
}
