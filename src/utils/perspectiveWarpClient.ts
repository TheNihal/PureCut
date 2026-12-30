import {
  applyUnsharpMaskInPlace,
  computeStraightenSize,
  DetectedQuadResult,
  detectDocumentQuad,
  isConvexQuad,
  StraightenConfig,
  StraightenSizeResult,
  warpPerspectiveRgba,
} from "./perspectiveWarp";
import type {
  PerspectiveWorkerRequest,
  PerspectiveWorkerResponse,
} from "./perspectiveWarp.worker";

let sharedWorker: Worker | null = null;
let workerFailed = false;
let nextReqId = 1;
const pending = new Map<
  number,
  {
    resolve: (res: PerspectiveWorkerResponse) => void;
    reject: (err: Error) => void;
  }
>();

function getWorker(): Worker | null {
  if (workerFailed || typeof Worker === "undefined") return null;
  if (sharedWorker) return sharedWorker;
  try {
    const w = new Worker(new URL("./perspectiveWarp.worker.ts", import.meta.url), {
      type: "module",
    });
    w.onmessage = (ev: MessageEvent<PerspectiveWorkerResponse>) => {
      const res = ev.data;
      const entry = pending.get(res.reqId);
      if (!entry) return;
      pending.delete(res.reqId);
      if (res.kind === "error") entry.reject(new Error(res.message));
      else entry.resolve(res);
    };
    w.onerror = () => {
      workerFailed = true;
      sharedWorker = null;
      for (const [, entry] of pending) {
        entry.reject(new Error("Perspective worker failed."));
      }
      pending.clear();
    };
    sharedWorker = w;
    return w;
  } catch {
    workerFailed = true;
    return null;
  }
}

function sendToWorker(
  req: PerspectiveWorkerRequest,
  transfer: Transferable[],
): Promise<PerspectiveWorkerResponse> {
  const worker = getWorker();
  if (!worker) {
    return Promise.reject(new Error("Worker unavailable"));
  }
  return new Promise((resolve, reject) => {
    pending.set(req.reqId, { resolve, reject });
    worker.postMessage(req, transfer);
  });
}

function releaseCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
}

function extractImageData(
  img: HTMLImageElement,
  targetW: number,
  targetH: number,
): ImageData {
  const canvas = document.createElement("canvas");
  canvas.width = targetW;
  canvas.height = targetH;
  try {
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("Canvas context unavailable.");
    ctx.drawImage(img, 0, 0, targetW, targetH);
    return ctx.getImageData(0, 0, targetW, targetH);
  } finally {
    releaseCanvas(canvas);
  }
}

function loadImg(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not decode image file."));
    img.src = src;
  });
}

/**
 * Runs lightweight Sobel/quad auto-detection on a downsampled copy (max 480px)
 * in the Web Worker (zero UI blocking).
 */
export async function detectQuadFromPreviewUrl(
  previewUrl: string,
  srcW: number,
  srcH: number,
): Promise<DetectedQuadResult | null> {
  const img = await loadImg(previewUrl);
  const nw = img.naturalWidth || srcW || 1;
  const nh = img.naturalHeight || srcH || 1;
  const maxSide = 480;
  const scale = Math.min(1, maxSide / Math.max(nw, nh));
  const dw = Math.max(24, Math.round(nw * scale));
  const dh = Math.max(24, Math.round(nh * scale));

  const imgData = extractImageData(img, dw, dh);
  const buffer = imgData.data.buffer;

  if (getWorker()) {
    try {
      const reqId = nextReqId++;
      const res = await sendToWorker(
        { kind: "detect", reqId, width: dw, height: dh, buffer },
        [buffer],
      );
      if (res.kind === "detect") return res.result;
    } catch {
      // Fallback below if worker errored
    }
  }
  // If worker failed before transferring, rebuild safely on main thread
  const fallbackData = buffer.byteLength > 0 ? imgData : extractImageData(img, dw, dh);
  return detectDocumentQuad(fallbackData.data, dw, dh);
}

export interface StraightenRenderResult {
  blob: Blob;
  size: StraightenSizeResult;
}

/**
 * Renders a perspective-straightened image using a single-pass Transferable
 * Web Worker pipeline:
 * - Full-res export when `previewMaxSide` is omitted.
 * - Fast preview when `previewMaxSide` is set (e.g. 1200px).
 * - Immediately releases source/output canvases in `finally`.
 */
export async function renderStraightenedBlob(
  previewUrl: string,
  srcW: number,
  srcH: number,
  config: StraightenConfig,
  mimeType: string,
  quality?: number,
  previewMaxSide?: number,
): Promise<StraightenRenderResult> {
  if (!isConvexQuad(config.corners)) {
    throw new Error("Adjust the 4 corners so they form a valid rectangle without crossing.");
  }

  const img = await loadImg(previewUrl);
  const naturalW = img.naturalWidth || srcW || 1;
  const naturalH = img.naturalHeight || srcH || 1;

  // Source sampling dimensions (full resolution for export; capped for interactive preview)
  const srcScale = previewMaxSide
    ? Math.min(1, previewMaxSide / Math.max(naturalW, naturalH))
    : 1;
  const readW = Math.max(16, Math.round(naturalW * srcScale));
  const readH = Math.max(16, Math.round(naturalH * srcScale));

  const size = computeStraightenSize(readW, readH, config.corners, {
    aspectPreset: config.aspectPreset,
    upscale: previewMaxSide ? 1 : config.upscale,
    outputRotation: config.outputRotation,
    hasSharpen: config.sharpenPct > 0,
    ...(previewMaxSide
      ? { maxSide: previewMaxSide, maxPixels: previewMaxSide * previewMaxSide }
      : {}),
  });

  // Extract source pixels and immediately free the temporary source canvas
  const srcImageData = extractImageData(img, readW, readH);
  const srcBuffer = srcImageData.data.buffer;

  let dstWidth = size.width;
  let dstHeight = size.height;
  let dstRgba: Uint8ClampedArray | null = null;

  if (getWorker()) {
    try {
      const reqId = nextReqId++;
      const res = await sendToWorker(
        {
          kind: "warp",
          reqId,
          srcWidth: readW,
          srcHeight: readH,
          srcBuffer,
          corners: config.corners,
          dstWidth,
          dstHeight,
          sampler: config.sampler,
          outputRotation: config.outputRotation,
          sharpenPct: config.sharpenPct,
        },
        [srcBuffer],
      );
      if (res.kind === "warp") {
        dstWidth = res.dstWidth;
        dstHeight = res.dstHeight;
        dstRgba = new Uint8ClampedArray(res.dstBuffer);
      }
    } catch {
      // Fallback below
    }
  }

  if (!dstRgba) {
    const safeSrc = srcBuffer.byteLength > 0 ? srcImageData.data : extractImageData(img, readW, readH).data;
    dstRgba = warpPerspectiveRgba(
      safeSrc,
      readW,
      readH,
      config.corners,
      dstWidth,
      dstHeight,
      config.sampler,
      config.outputRotation,
    );
    if (config.sharpenPct > 0) {
      applyUnsharpMaskInPlace(dstRgba, dstWidth, dstHeight, config.sharpenPct);
    }
  }

  const outCanvas = document.createElement("canvas");
  outCanvas.width = dstWidth;
  outCanvas.height = dstHeight;
  try {
    const ctx = outCanvas.getContext("2d");
    if (!ctx) throw new Error("Canvas context unavailable.");
    const outData = new ImageData(new Uint8ClampedArray(dstRgba.buffer as ArrayBuffer), dstWidth, dstHeight);
    ctx.putImageData(outData, 0, 0);
    // Drop reference before encoding blob to keep peak RAM low on 48 MP exports
    dstRgba = null;
    const blob = await new Promise<Blob>((resolve, reject) => {
      outCanvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error("Could not encode straightened image."))),
        mimeType,
        quality,
      );
    });
    return { blob, size };
  } finally {
    releaseCanvas(outCanvas);
  }
}
