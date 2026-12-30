import {
  AudioExtractFormat,
  AudioToolAction,
  CompressPreset,
  ImageFormat,
  ImageQualityPreset,
  MetadataCleanMode,
  OutputFormat,
  VideoFormat,
} from "../types/video";

import {
  buildTransformFilterChain,
  getSnapshotFfmpegQualityArgs,
  getSnapshotMimeType,
} from "./transformPlanner";
import {
  BROWSER_HIGH_MEM_BYTES,
  BROWSER_WARN_BYTES,
  getBrowserMemoryWarning,
  resolveUniqueFilename,
  triggerBrowserDownload,
} from "./webFileHelpers";

export {
  BROWSER_HIGH_MEM_BYTES,
  BROWSER_WARN_BYTES,
  getBrowserMemoryWarning,
  resolveUniqueFilename,
  triggerBrowserDownload,
};

export interface WasmLogCallback {
  (level: "info" | "cmd" | "warn" | "error" | "success", text: string): void;
}

export interface WasmProgressCallback {
  (progress: number, label?: string): void;
}

export interface WasmFileResult {
  blob: Blob;
  fileName: string;
  usedEngine: "canvas" | "wasm" | "binary";
}

export interface ImageConvertOptions {
  targetExt: ImageFormat;
  quality: ImageQualityPreset;
  maxDimension?: number;
  keepMetadata?: boolean;
  outputStem: string;
}

const CANVAS_NATIVE_ENCODERS = new Set<ImageFormat>(["jpg", "png", "webp"]);

export function isCrossOriginIsolatedSafe(): boolean {
  return typeof globalThis !== "undefined" && Boolean((globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated);
}

export function getImageQualityValue(quality: ImageQualityPreset): number {
  switch (quality) {
    case "high":
      return 0.92;
    case "balanced":
      return 0.8;
    case "small":
      return 0.62;
  }
}

export function getImageQualityCrf(quality: ImageQualityPreset): string {
  switch (quality) {
    case "high":
      return "20";
    case "balanced":
      return "28";
    case "small":
      return "36";
  }
}

/**
 * Prefer fast Canvas API for formats the browser natively encodes (JPG, PNG, WebP).
 * Fall back to ffmpeg.wasm for BMP, TIFF, AVIF.
 */
export function shouldUseCanvasForImageConvert(targetExt: ImageFormat): boolean {
  return CANVAS_NATIVE_ENCODERS.has(targetExt);
}

/**
 * Flatten alpha channel onto solid white (#FFFFFF) when exporting to opaque formats.
 */
export function shouldFlattenAlphaToWhite(targetExt: ImageFormat): boolean {
  return targetExt === "jpg" || targetExt === "bmp";
}

export function mimeTypeForExt(ext: string): string {
  const e = ext.trim().toLowerCase().replace(/^\./, "");
  switch (e) {
    case "jpg":
    case "jpeg":
      return "image/jpeg";
    case "png":
      return "image/png";
    case "webp":
      return "image/webp";
    case "bmp":
      return "image/bmp";
    case "tif":
    case "tiff":
      return "image/tiff";
    case "avif":
      return "image/avif";
    case "gif":
      return "image/gif";
    case "mp4":
    case "m4v":
      return "video/mp4";
    case "mkv":
      return "video/x-matroska";
    case "mov":
      return "video/quicktime";
    case "webm":
      return "video/webm";
    case "mp3":
      return "audio/mpeg";
    case "m4a":
      return "audio/mp4";
    case "flac":
      return "audio/flac";
    case "wav":
      return "audio/wav";
    default:
      return "application/octet-stream";
  }
}

export function buildImageResizeDimensions(
  srcWidth: number,
  srcHeight: number,
  maxDimension?: number,
): { width: number; height: number; resized: boolean } {
  const w = Math.max(1, Math.round(srcWidth));
  const h = Math.max(1, Math.round(srcHeight));
  const cap = maxDimension && maxDimension > 0 ? Math.round(maxDimension) : 0;
  if (cap <= 0 || (w <= cap && h <= cap)) {
    return { width: w, height: h, resized: false };
  }
  const scale = cap / Math.max(w, h);
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
    resized: true,
  };
}

export interface VideoScaleFilterResult {
  filter: string | null;
  description: string;
  upscaled: boolean;
  downscaled: boolean;
}

/**
 * Builds an H.264/yuv420p-safe FFmpeg scale filter that ALWAYS produces even dimensions.
 * - When `allowUpscale` is false, acts as a downscale-only cap (`min(ih, target)`).
 * - When `allowUpscale` is true, explicitly scales smaller inputs up to `target`.
 */
export function buildVideoScaleFilter(
  inputHeight: number | undefined,
  maxHeight: number,
  allowUpscale: boolean,
): VideoScaleFilterResult {
  const safeInputH = inputHeight && inputHeight > 0 ? Math.round(inputHeight) : 0;
  if (!maxHeight || maxHeight <= 0) {
    return {
      filter: "scale=trunc(iw/2)*2:trunc(ih/2)*2",
      description: safeInputH
        ? `Original (${safeInputH}p, even dimensions)`
        : "Original height (even dimensions)",
      upscaled: false,
      downscaled: false,
    };
  }

  const targetH = Math.max(2, Math.floor(maxHeight / 2) * 2);
  if (allowUpscale) {
    const isUpscale = safeInputH > 0 && safeInputH < targetH;
    const isDownscale = safeInputH > targetH;
    return {
      filter: `scale=trunc(oh*a/2)*2:${targetH}`,
      description: isUpscale
        ? `${safeInputH}p → ${targetH}p (upscaled, even dims)`
        : isDownscale
          ? `${safeInputH}p → ${targetH}p (downscaled, even dims)`
          : `Target ${targetH}p (even dims)`,
      upscaled: isUpscale,
      downscaled: isDownscale,
    };
  }

  // Downscale-only cap
  if (safeInputH > 0 && safeInputH <= targetH) {
    return {
      filter: "scale=trunc(iw/2)*2:trunc(ih/2)*2",
      description: `Downscale-only cap: keeps ${safeInputH}p`,
      upscaled: false,
      downscaled: false,
    };
  }

  return {
    filter: `scale=trunc(oh*a/2)*2:'min(ih,${targetH})'`,
    description: safeInputH > targetH
      ? `${safeInputH}p → ${targetH}p (downscale cap, even dims)`
      : `Max ${targetH}p (downscale-only, even dims)`,
    upscaled: false,
    downscaled: safeInputH > targetH,
  };
}

export function buildCompressArgs(params: {
  inputName: string;
  outputName: string;
  preset: CompressPreset;
  targetSizeMb: number;
  durationSec?: number | null;
  inputHeight?: number;
  maxHeight: number;
  allowUpscale: boolean;
}): string[] {
  const scale = buildVideoScaleFilter(
    params.inputHeight,
    params.maxHeight,
    params.allowUpscale,
  );
  const args: string[] = ["-i", params.inputName];

  if (scale.filter) {
    args.push("-vf", scale.filter);
  }

  args.push("-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "veryfast");

  if (params.preset === "target" && params.durationSec && params.durationSec > 0) {
    const audioKbps = 128;
    const totalKbps = (params.targetSizeMb * 8192) / params.durationSec;
    const videoKbps = Math.max(120, Math.floor(totalKbps - audioKbps));
    args.push(
      "-b:v",
      `${videoKbps}k`,
      "-maxrate",
      `${Math.round(videoKbps * 1.25)}k`,
      "-bufsize",
      `${Math.round(videoKbps * 2)}k`,
      "-c:a",
      "aac",
      "-b:a",
      `${audioKbps}k`,
    );
  } else {
    const crf =
      params.preset === "high" ? "20" : params.preset === "small" ? "29" : "24";
    args.push("-crf", crf, "-c:a", "aac", "-b:a", "128k");
  }

  if (params.outputName.toLowerCase().endsWith(".mp4")) {
    args.push("-movflags", "+faststart");
  }
  args.push("-y", params.outputName);
  return args;
}

export function buildMetadataCleanArgs(
  inputName: string,
  outputName: string,
  mode: MetadataCleanMode,
): string[] {
  if (mode === "deep") {
    return [
      "-i",
      inputName,
      "-map",
      "0:v?",
      "-map",
      "0:a?",
      "-c",
      "copy",
      "-map_metadata",
      "-1",
      "-map_chapters",
      "-1",
      "-map_metadata:s",
      "-1",
      "-dn",
      "-sn",
      "-y",
      outputName,
    ];
  }
  return [
    "-i",
    inputName,
    "-map",
    "0",
    "-c",
    "copy",
    "-map_metadata",
    "-1",
    "-y",
    outputName,
  ];
}

// ---------------------------------------------------------------------------
// Browser runtime: lazy @ffmpeg/ffmpeg singleton + SRI verification + cleanup
// ---------------------------------------------------------------------------

export const WASM_LARGE_JOB_BYTES = 100 * 1024 * 1024; // 100 MB single job -> immediate teardown
export const WASM_CUMULATIVE_RECYCLE_BYTES = 250 * 1024 * 1024; // 250 MB cumulative -> recycle
export const WASM_IDLE_TERMINATE_MS = 60_000; // 60s idle -> reclaim WASM linear memory

export const FFMPEG_CORE_ASSETS = {
  st: {
    subdir: "st",
    cdnBases: [
      "https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.6/dist/esm",
      "https://unpkg.com/@ffmpeg/core@0.12.6/dist/esm",
    ],
    files: {
      coreJs: {
        name: "ffmpeg-core.js",
        mime: "text/javascript",
        sri: "sha384-H+a0XSA2fcJYIUwy5Jos26+RdN3Flo5q2jQgu1A8XtvG3RxpnEb71F1GOk89G2Qm",
      },
      coreWasm: {
        name: "ffmpeg-core.wasm",
        mime: "application/wasm",
        sri: "sha384-SnAthyn82idS4YdVo46XOl86g1sUylqtN6BEYmPDFqzVO3Z3O/Xj1tVlyFqgyW4K",
      },
    },
  },
  mt: {
    subdir: "mt",
    cdnBases: [
      "https://cdn.jsdelivr.net/npm/@ffmpeg/core-mt@0.12.6/dist/esm",
      "https://unpkg.com/@ffmpeg/core-mt@0.12.6/dist/esm",
    ],
    files: {
      coreJs: {
        name: "ffmpeg-core.js",
        mime: "text/javascript",
        sri: "sha384-W///EnBaTc/koJ2li+z9tlVIZpfvrFSyePilMXKRK5PVInCGTUgCCX/CLz0XOJMK",
      },
      coreWasm: {
        name: "ffmpeg-core.wasm",
        mime: "application/wasm",
        sri: "sha384-FycsKH8SDTkBt19cTwetE082xjCaWrSu1JpBG7O1+kZRu1xnfgD4rAiCnpRPQQSX",
      },
      workerJs: {
        name: "ffmpeg-core.worker.js",
        mime: "text/javascript",
        sri: "sha384-32plzPULGD7+hN54cJPtCAjBlATPw/00oahYoyI5MlZ6CP5/IZJ/rkeUJ6PW/Ozy",
      },
    },
  },
} as const;

export function getWasmCoreCandidateBases(
  mode: "st" | "mt",
  configuredBaseUrl?: string,
): string[] {
  const bases: string[] = [];
  const trimmed = (configuredBaseUrl ?? "").trim().replace(/\/+$/, "");
  if (trimmed) {
    bases.push(`${trimmed}/${FFMPEG_CORE_ASSETS[mode].subdir}`);
  }
  bases.push(...FFMPEG_CORE_ASSETS[mode].cdnBases);
  return bases;
}

export async function verifySha384Sri(
  data: ArrayBuffer,
  expectedSri: string,
): Promise<boolean> {
  if (typeof globalThis.crypto?.subtle?.digest !== "function") {
    throw new Error("Web Crypto API is unavailable; refusing unverified FFmpeg WASM load.");
  }
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-384", data));
  let binary = "";
  for (let i = 0; i < digest.length; i += 1) {
    binary += String.fromCharCode(digest[i]);
  }
  const actualSri = `sha384-${btoa(binary)}`;
  return actualSri === expectedSri;
}

async function fetchVerifiedCoreBlobUrl(
  bases: readonly string[],
  file: { name: string; mime: string; sri: string },
  createdUrls: string[],
): Promise<string> {
  let lastErr: unknown = null;
  for (const base of bases) {
    const url = `${base}/${file.name}`;
    try {
      const resp = await fetch(url, { credentials: "omit" });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} fetching ${file.name}`);
      }
      const buf = await resp.arrayBuffer();
      const ok = await verifySha384Sri(buf, file.sri);
      if (!ok) {
        throw new Error(`SHA-384 integrity check failed for ${url}`);
      }
      const blobUrl = URL.createObjectURL(new Blob([buf], { type: file.mime }));
      createdUrls.push(blobUrl);
      return blobUrl;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error
    ? lastErr
    : new Error(`Failed to fetch verified ${file.name}`);
}

export function shouldRecycleWasmMemory(
  jobBytes: number,
  cumulativeBytes: number,
): boolean {
  return (
    jobBytes >= WASM_LARGE_JOB_BYTES ||
    cumulativeBytes >= WASM_CUMULATIVE_RECYCLE_BYTES
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let ffmpegInstance: any = null;
let ffmpegLoading: Promise<unknown> | null = null;
let activeCoreBlobUrls: string[] = [];
let loadGeneration = 0;
let activeWasmJobs = 0;
let cumulativeWasmBytes = 0;
let idleTerminateTimer: ReturnType<typeof setTimeout> | null = null;
let activeLogFn: WasmLogCallback | null = null;
let activeProgressFn: WasmProgressCallback | null = null;

function clearIdleTimer(): void {
  if (idleTerminateTimer !== null) {
    clearTimeout(idleTerminateTimer);
    idleTerminateTimer = null;
  }
}

function revokeCoreBlobUrls(): void {
  const urls = activeCoreBlobUrls;
  activeCoreBlobUrls = [];
  for (const u of urls) {
    URL.revokeObjectURL(u);
  }
}

function sanitizeExt(ext: string, fallback = "bin"): string {
  const clean = ext.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
  return clean || fallback;
}

export function isFfmpegWasmLoaded(): boolean {
  return Boolean(ffmpegInstance);
}

export function terminateFfmpegWasm(): void {
  loadGeneration += 1;
  clearIdleTimer();
  cumulativeWasmBytes = 0;
  if (ffmpegInstance) {
    try {
      ffmpegInstance.terminate();
    } catch {
      // Ignore termination errors
    }
    ffmpegInstance = null;
  }
  ffmpegLoading = null;
  revokeCoreBlobUrls();
}

export function cancelWasmJob(): void {
  terminateFfmpegWasm();
}

function scheduleIdleTerminate(): void {
  clearIdleTimer();
  idleTerminateTimer = setTimeout(() => {
    idleTerminateTimer = null;
    if (activeWasmJobs === 0) {
      terminateFfmpegWasm();
    }
  }, WASM_IDLE_TERMINATE_MS);
}

export async function ensureFfmpegLoaded(
  onLog?: WasmLogCallback,
  onProgress?: WasmProgressCallback,
): Promise<{
  exec: (args: string[]) => Promise<number>;
  writeFile: (path: string, data: Uint8Array) => Promise<boolean>;
  readFile: (path: string) => Promise<Uint8Array | string>;
  deleteFile: (path: string) => Promise<boolean>;
}> {
  if (onLog) activeLogFn = onLog;
  if (onProgress) activeProgressFn = onProgress;
  clearIdleTimer();

  if (ffmpegInstance) {
    return ffmpegInstance;
  }

  if (ffmpegLoading) {
    await ffmpegLoading;
    if (!ffmpegInstance) {
      throw new Error("Cancelled by user");
    }
    return ffmpegInstance;
  }

  const myGen = loadGeneration;
  const createdUrls: string[] = [];

  ffmpegLoading = (async () => {
    activeLogFn?.("info", "Loading FFmpeg WebAssembly engine (client-side, SHA-384 verified)…");
    const { FFmpeg } = await import("@ffmpeg/ffmpeg");

    const ffmpeg = new FFmpeg();
    ffmpeg.on("log", ({ message }: { message: string }) => {
      if (message?.trim()) {
        activeLogFn?.("info", message);
      }
    });
    ffmpeg.on("progress", ({ progress }: { progress: number }) => {
      if (Number.isFinite(progress)) {
        const pct = Math.max(0, Math.min(100, Math.round(progress * 100)));
        activeProgressFn?.(pct);
      }
    });

    const useMultiThread = isCrossOriginIsolatedSafe();
    const mode: "st" | "mt" = useMultiThread ? "mt" : "st";
    const configuredBase = import.meta.env.VITE_FFMPEG_WASM_BASE_URL as string | undefined;
    const bases = getWasmCoreCandidateBases(mode, configuredBase);
    const assetSpec = FFMPEG_CORE_ASSETS[mode];

    const loadConfig: Record<string, string> = {
      coreURL: await fetchVerifiedCoreBlobUrl(bases, assetSpec.files.coreJs, createdUrls),
      wasmURL: await fetchVerifiedCoreBlobUrl(bases, assetSpec.files.coreWasm, createdUrls),
    };
    if (useMultiThread) {
      loadConfig.workerURL = await fetchVerifiedCoreBlobUrl(
        bases,
        FFMPEG_CORE_ASSETS.mt.files.workerJs,
        createdUrls,
      );
    }

    if (myGen !== loadGeneration) {
      try {
        ffmpeg.terminate();
      } catch {
        // Ignore termination errors
      }
      for (const u of createdUrls) URL.revokeObjectURL(u);
      throw new Error("Cancelled by user");
    }

    await ffmpeg.load(loadConfig);
    if (myGen !== loadGeneration) {
      try {
        ffmpeg.terminate();
      } catch {
        // Ignore termination errors
      }
      for (const u of createdUrls) URL.revokeObjectURL(u);
      throw new Error("Cancelled by user");
    }
    ffmpegInstance = ffmpeg;
    activeCoreBlobUrls = createdUrls;
    activeLogFn?.(
      "success",
      useMultiThread
        ? "FFmpeg WASM ready (multi-threaded, SHA-384 verified)."
        : "FFmpeg WASM ready (single-threaded, SHA-384 verified).",
    );
    return ffmpeg;
  })();

  try {
    await ffmpegLoading;
  } catch (err) {
    for (const u of createdUrls) URL.revokeObjectURL(u);
    if (myGen === loadGeneration) {
      ffmpegLoading = null;
      ffmpegInstance = null;
    }
    throw new Error(
      `Could not load FFmpeg WebAssembly core in this browser: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  return ffmpegInstance;
}

async function fileToUint8Array(file: File): Promise<Uint8Array> {
  const buf = await file.arrayBuffer();
  return new Uint8Array(buf);
}

async function cleanupFiles(
  ff: Awaited<ReturnType<typeof ensureFfmpegLoaded>>,
  names: string[],
  processedBytes = 0,
): Promise<void> {
  for (const name of names) {
    try {
      await ff.deleteFile(name);
    } catch {
      // Ignore missing temp files
    }
  }
  activeWasmJobs = Math.max(0, activeWasmJobs - 1);
  if (processedBytes > 0) {
    cumulativeWasmBytes += processedBytes;
  }
  if (activeWasmJobs === 0 && ffmpegInstance === ff) {
    if (shouldRecycleWasmMemory(processedBytes, cumulativeWasmBytes)) {
      activeLogFn?.("info", "Reclaimed FFmpeg WebAssembly memory after large job.");
      terminateFfmpegWasm();
    } else {
      scheduleIdleTerminate();
    }
  }
}

async function toBlobOutput(
  ff: Awaited<ReturnType<typeof ensureFfmpegLoaded>>,
  outputName: string,
  mime: string,
): Promise<Blob> {
  const data = await ff.readFile(outputName);
  if (typeof data === "string") {
    return new Blob([data], { type: mime });
  }
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  return new Blob([copy], { type: mime });
}

/**
 * Converts an image using the fast Canvas API for JPG/PNG/WebP (flattening alpha to white on JPG),
 * falling back to ffmpeg.wasm for BMP/TIFF/AVIF or unsupported browser decodes.
 */
export async function convertImageClientSide(
  file: File,
  options: ImageConvertOptions,
  onLog?: WasmLogCallback,
  onProgress?: WasmProgressCallback,
): Promise<WasmFileResult> {
  const { targetExt, quality, maxDimension, outputStem } = options;
  const outputFileName = `${outputStem}.${targetExt}`;
  const targetMime = mimeTypeForExt(targetExt);

  if (shouldUseCanvasForImageConvert(targetExt)) {
    try {
      onProgress?.(20, `Converting ${file.name} via Canvas…`);
      const bitmap = await createImageBitmap(file);
      const dims = buildImageResizeDimensions(
        bitmap.width,
        bitmap.height,
        maxDimension,
      );
      const canvas = document.createElement("canvas");
      try {
        canvas.width = dims.width;
        canvas.height = dims.height;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          throw new Error("2D Canvas context unavailable");
        }

        if (shouldFlattenAlphaToWhite(targetExt)) {
          ctx.fillStyle = "#FFFFFF";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }

        ctx.drawImage(bitmap, 0, 0, dims.width, dims.height);

        const q =
          targetExt === "png" ? undefined : getImageQualityValue(quality);
        const blob = await new Promise<Blob | null>((resolve) => {
          canvas.toBlob((b) => resolve(b), targetMime, q);
        });
        if (!blob) {
          throw new Error(`Canvas could not encode ${targetExt.toUpperCase()}`);
        }
        onProgress?.(100);
        onLog?.(
          "success",
          `Canvas converted ${file.name} → ${outputFileName} (${dims.width}×${dims.height}${shouldFlattenAlphaToWhite(targetExt) ? ", alpha flattened white" : ""})`,
        );
        return { blob, fileName: outputFileName, usedEngine: "canvas" };
      } finally {
        bitmap.close();
        canvas.width = 0;
        canvas.height = 0;
      }
    } catch (canvasErr) {
      onLog?.(
        "warn",
        `Canvas fast path unavailable for ${file.name} (${canvasErr instanceof Error ? canvasErr.message : String(canvasErr)}) — falling back to FFmpeg WASM.`,
      );
    }
  }

  // FFmpeg WASM fallback for BMP / TIFF / AVIF (or unsupported browser decode)
  const ff = await ensureFfmpegLoaded(onLog, onProgress);
  activeWasmJobs += 1;
  const inExt = sanitizeExt(file.name.split(".").pop() || "png", "png");
  const inName = `img_in_${Date.now()}.${inExt}`;
  const outName = `img_out_${Date.now()}.${targetExt}`;
  const safeMaxDim =
    maxDimension && Number.isFinite(maxDimension)
      ? Math.max(0, Math.floor(maxDimension))
      : 0;
  try {
    await ff.writeFile(inName, await fileToUint8Array(file));
    const args: string[] = ["-i", inName];

    if (shouldFlattenAlphaToWhite(targetExt)) {
      args.push(
        "-filter_complex",
        `color=c=white:s=1x1[bg];[bg][0:v]scale2ref[bg2][fg];[bg2][fg]overlay=shortest=1${safeMaxDim > 0 ? `,scale='min(iw,${safeMaxDim})':'min(ih,${safeMaxDim})':force_original_aspect_ratio=decrease` : ""}`,
      );
    } else if (safeMaxDim > 0) {
      args.push(
        "-vf",
        `scale='if(gt(iw,ih),min(iw,${safeMaxDim}),-2)':'if(gt(iw,ih),-2,min(ih,${safeMaxDim}))'`,
      );
    }

    if (!options.keepMetadata) {
      args.push("-map_metadata", "-1");
    }

    if (targetExt === "jpg") {
      const qv = quality === "high" ? "2" : quality === "small" ? "10" : "5";
      args.push("-q:v", qv);
    } else if (targetExt === "webp") {
      const qv = quality === "high" ? "90" : quality === "small" ? "60" : "78";
      args.push("-q:v", qv);
    } else if (targetExt === "avif") {
      args.push("-c:v", "libaom-av1", "-still-picture", "1", "-crf", getImageQualityCrf(quality));
    }

    args.push("-frames:v", "1", "-y", outName);
    onLog?.("cmd", `ffmpeg ${args.join(" ")}`);
    const code = await ff.exec(args);
    if (code !== 0) {
      throw new Error(`FFmpeg exited with code ${code} while converting to ${targetExt.toUpperCase()}`);
    }
    const blob = await toBlobOutput(ff, outName, targetMime);
    return { blob, fileName: outputFileName, usedEngine: "wasm" };
  } finally {
    await cleanupFiles(ff, [inName, outName], file.size);
  }
}

export async function compressVideoWasm(
  file: File,
  params: {
    preset: CompressPreset;
    targetSizeMb: number;
    durationSec?: number | null;
    inputHeight?: number;
    maxHeight: number;
    allowUpscale: boolean;
    ext: "mp4" | "mkv";
    outputStem: string;
  },
  onLog?: WasmLogCallback,
  onProgress?: WasmProgressCallback,
): Promise<WasmFileResult> {
  const ff = await ensureFfmpegLoaded(onLog, onProgress);
  activeWasmJobs += 1;
  const inExt = sanitizeExt(file.name.split(".").pop() || "mp4", "mp4");
  const inName = `cmp_in_${Date.now()}.${inExt}`;
  const outName = `cmp_out_${Date.now()}.${params.ext}`;
  try {
    await ff.writeFile(inName, await fileToUint8Array(file));
    const args = buildCompressArgs({
      inputName: inName,
      outputName: outName,
      preset: params.preset,
      targetSizeMb: params.targetSizeMb,
      durationSec: params.durationSec,
      inputHeight: params.inputHeight,
      maxHeight: params.maxHeight,
      allowUpscale: params.allowUpscale,
    });
    onLog?.("cmd", `ffmpeg ${args.join(" ")}`);
    const code = await ff.exec(args);
    if (code !== 0) {
      throw new Error(`Compression failed (exit code ${code})`);
    }
    const blob = await toBlobOutput(ff, outName, mimeTypeForExt(params.ext));
    return { blob, fileName: `${params.outputStem}.${params.ext}`, usedEngine: "wasm" };
  } finally {
    await cleanupFiles(ff, [inName, outName], file.size);
  }
}

export async function convertMediaWasm(
  file: File,
  params: {
    ext: OutputFormat;
    reencode: boolean;
    outputStem: string;
  },
  onLog?: WasmLogCallback,
  onProgress?: WasmProgressCallback,
): Promise<WasmFileResult> {
  const ff = await ensureFfmpegLoaded(onLog, onProgress);
  activeWasmJobs += 1;
  const inExt = sanitizeExt(file.name.split(".").pop() || "mp4", "mp4");
  const inName = `cvt_in_${Date.now()}.${inExt}`;
  const outName = `cvt_out_${Date.now()}.${params.ext}`;
  try {
    await ff.writeFile(inName, await fileToUint8Array(file));
    const args: string[] = ["-i", inName];
    if (params.ext === "mp3") {
      if (params.reencode) {
        args.push("-vn", "-c:a", "libmp3lame", "-q:a", "2");
      } else {
        args.push("-vn", "-c:a", "copy");
      }
    } else if (params.reencode) {
      if (params.ext === "webm") {
        args.push(
          "-vf",
          "scale=trunc(iw/2)*2:trunc(ih/2)*2",
          "-c:v",
          "libvpx-vp9",
          "-crf",
          "30",
          "-b:v",
          "0",
          "-c:a",
          "libopus",
        );
      } else {
        args.push(
          "-vf",
          "scale=trunc(iw/2)*2:trunc(ih/2)*2",
          "-c:v",
          "libx264",
          "-pix_fmt",
          "yuv420p",
          "-preset",
          "veryfast",
          "-crf",
          "22",
          "-c:a",
          "aac",
        );
      }
    } else {
      args.push("-c", "copy");
    }
    if (params.ext === "mp4") {
      args.push("-movflags", "+faststart");
    }
    args.push("-y", outName);
    onLog?.("cmd", `ffmpeg ${args.join(" ")}`);
    const code = await ff.exec(args);
    if (code !== 0) {
      throw new Error(`Convert failed (exit code ${code})`);
    }
    const blob = await toBlobOutput(ff, outName, mimeTypeForExt(params.ext));
    return { blob, fileName: `${params.outputStem}.${params.ext}`, usedEngine: "wasm" };
  } finally {
    await cleanupFiles(ff, [inName, outName], file.size);
  }
}

export async function trimSegmentsWasm(
  file: File,
  params: {
    segments: Array<{ start: number; end: number }>;
    merge: boolean;
    ext: VideoFormat;
    exact: boolean;
    outputStem: string;
  },
  onLog?: WasmLogCallback,
  onProgress?: WasmProgressCallback,
): Promise<WasmFileResult[]> {
  const ff = await ensureFfmpegLoaded(onLog, onProgress);
  activeWasmJobs += 1;
  const inExt = sanitizeExt(file.name.split(".").pop() || "mp4", "mp4");
  const stamp = Date.now();
  const inName = `trim_in_${stamp}.${inExt}`;
  const tempFiles: string[] = [inName];
  try {
    await ff.writeFile(inName, await fileToUint8Array(file));
    const segOutputs: string[] = [];

    for (let i = 0; i < params.segments.length; i += 1) {
      const seg = params.segments[i];
      const segName = `trim_seg_${stamp}_${i}.${params.ext}`;
      tempFiles.push(segName);
      segOutputs.push(segName);
      const args = [
        "-ss",
        seg.start.toFixed(3),
        "-to",
        seg.end.toFixed(3),
        "-i",
        inName,
      ];
      if (params.exact) {
        if (params.ext === "webm") {
          args.push(
            "-vf",
            "scale=trunc(iw/2)*2:trunc(ih/2)*2",
            "-c:v",
            "libvpx-vp9",
            "-crf",
            "30",
            "-b:v",
            "0",
            "-c:a",
            "libopus",
          );
        } else {
          args.push(
            "-vf",
            "scale=trunc(iw/2)*2:trunc(ih/2)*2",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-preset",
            "veryfast",
            "-crf",
            "22",
            "-c:a",
            "aac",
          );
        }
      } else {
        args.push("-c", "copy", "-avoid_negative_ts", "make_zero");
      }
      args.push("-y", segName);
      onLog?.("cmd", `ffmpeg ${args.join(" ")}`);
      const code = await ff.exec(args);
      if (code !== 0) {
        throw new Error(`Trim segment ${i + 1} failed (exit code ${code})`);
      }
    }

    if (params.segments.length === 1 || !params.merge) {
      const results: WasmFileResult[] = [];
      for (let i = 0; i < segOutputs.length; i += 1) {
        const blob = await toBlobOutput(ff, segOutputs[i], mimeTypeForExt(params.ext));
        const suffix = segOutputs.length === 1 ? "" : `_part${i + 1}`;
        results.push({
          blob,
          fileName: `${params.outputStem}${suffix}.${params.ext}`,
          usedEngine: "wasm",
        });
      }
      return results;
    }

    // Merge segments via concat demuxer
    const listName = `trim_list_${stamp}.txt`;
    const mergedName = `trim_merged_${stamp}.${params.ext}`;
    tempFiles.push(listName, mergedName);
    const listContent = segOutputs.map((n) => `file '${n}'`).join("\n");
    await ff.writeFile(listName, new TextEncoder().encode(listContent));
    const mergeArgs = [
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      listName,
      "-c",
      "copy",
      "-y",
      mergedName,
    ];
    onLog?.("cmd", `ffmpeg ${mergeArgs.join(" ")}`);
    const code = await ff.exec(mergeArgs);
    if (code !== 0) {
      throw new Error(`Merging trim segments failed (exit code ${code})`);
    }
    const blob = await toBlobOutput(ff, mergedName, mimeTypeForExt(params.ext));
    return [{ blob, fileName: `${params.outputStem}.${params.ext}`, usedEngine: "wasm" }];
  } finally {
    await cleanupFiles(ff, tempFiles, file.size);
  }
}

export async function joinClipsWasm(
  files: File[],
  params: {
    ext: VideoFormat;
    allowReencode: boolean;
    outputStem: string;
  },
  onLog?: WasmLogCallback,
  onProgress?: WasmProgressCallback,
): Promise<WasmFileResult> {
  const ff = await ensureFfmpegLoaded(onLog, onProgress);
  activeWasmJobs += 1;
  const stamp = Date.now();
  const tempFiles: string[] = [];
  const totalJoinBytes = files.reduce((sum, f) => sum + f.size, 0);
  try {
    const inNames: string[] = [];
    for (let i = 0; i < files.length; i += 1) {
      const f = files[i];
      const ext = sanitizeExt(f.name.split(".").pop() || "mp4", "mp4");
      const name = `join_${stamp}_${i}.${ext}`;
      inNames.push(name);
      tempFiles.push(name);
      await ff.writeFile(name, await fileToUint8Array(f));
    }

    const outName = `join_out_${stamp}.${params.ext}`;
    tempFiles.push(outName);

    if (!params.allowReencode) {
      const listName = `join_list_${stamp}.txt`;
      tempFiles.push(listName);
      await ff.writeFile(
        listName,
        new TextEncoder().encode(inNames.map((n) => `file '${n}'`).join("\n")),
      );
      const args = ["-f", "concat", "-safe", "0", "-i", listName, "-c", "copy", "-y", outName];
      onLog?.("cmd", `ffmpeg ${args.join(" ")}`);
      const code = await ff.exec(args);
      if (code !== 0) {
        throw new Error(`Join failed (exit code ${code}). Try enabling re-encode.`);
      }
    } else {
      const args: string[] = [];
      for (const n of inNames) args.push("-i", n);
      const filterParts = inNames
        .map(
          (_, i) =>
            `[${i}:v]scale=trunc(iw/2)*2:trunc(ih/2)*2,setsar=1[v${i}]`,
        )
        .join(";");
      const concatInputs = inNames.map((_, i) => `[v${i}][${i}:a]`).join("");
      args.push(
        "-filter_complex",
        `${filterParts};${concatInputs}concat=n=${inNames.length}:v=1:a=1[outv][outa]`,
        "-map",
        "[outv]",
        "-map",
        "[outa]",
        "-c:v",
        params.ext === "webm" ? "libvpx-vp9" : "libx264",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        params.ext === "webm" ? "libopus" : "aac",
        "-y",
        outName,
      );
      onLog?.("cmd", `ffmpeg ${args.join(" ")}`);
      const code = await ff.exec(args);
      if (code !== 0) {
        throw new Error(`Re-encoded join failed (exit code ${code})`);
      }
    }

    const blob = await toBlobOutput(ff, outName, mimeTypeForExt(params.ext));
    return { blob, fileName: `${params.outputStem}.${params.ext}`, usedEngine: "wasm" };
  } finally {
    await cleanupFiles(ff, tempFiles, totalJoinBytes);
  }
}

export async function exportGifWasm(
  file: File,
  params: {
    start: number;
    end: number;
    fps: number;
    width: number;
    outputStem: string;
  },
  onLog?: WasmLogCallback,
  onProgress?: WasmProgressCallback,
): Promise<WasmFileResult> {
  const ff = await ensureFfmpegLoaded(onLog, onProgress);
  activeWasmJobs += 1;
  const inExt = sanitizeExt(file.name.split(".").pop() || "mp4", "mp4");
  const stamp = Date.now();
  const inName = `gif_in_${stamp}.${inExt}`;
  const outName = `gif_out_${stamp}.gif`;
  try {
    await ff.writeFile(inName, await fileToUint8Array(file));
    const args = [
      "-ss",
      Math.max(0, params.start).toFixed(3),
      "-to",
      Math.max(params.start + 0.1, params.end).toFixed(3),
      "-i",
      inName,
      "-vf",
      `fps=${params.fps},scale=${params.width}:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse`,
      "-y",
      outName,
    ];
    onLog?.("cmd", `ffmpeg ${args.join(" ")}`);
    const code = await ff.exec(args);
    if (code !== 0) {
      throw new Error(`GIF export failed (exit code ${code})`);
    }
    const blob = await toBlobOutput(ff, outName, "image/gif");
    return { blob, fileName: `${params.outputStem}.gif`, usedEngine: "wasm" };
  } finally {
    await cleanupFiles(ff, [inName, outName], file.size);
  }
}

export async function audioToolWasm(
  file: File,
  params: {
    action: AudioToolAction;
    extractFormat: AudioExtractFormat;
    outputStem: string;
  },
  onLog?: WasmLogCallback,
  onProgress?: WasmProgressCallback,
): Promise<WasmFileResult> {
  const ff = await ensureFfmpegLoaded(onLog, onProgress);
  activeWasmJobs += 1;
  const inExt = sanitizeExt(file.name.split(".").pop() || "mp4", "mp4");
  const outExt = params.action === "remove" ? inExt : params.extractFormat;
  const stamp = Date.now();
  const inName = `aud_in_${stamp}.${inExt}`;
  const outName = `aud_out_${stamp}.${outExt}`;
  try {
    await ff.writeFile(inName, await fileToUint8Array(file));
    const args =
      params.action === "remove"
        ? ["-i", inName, "-c", "copy", "-an", "-y", outName]
        : ["-i", inName, "-vn", "-y", outName];
    onLog?.("cmd", `ffmpeg ${args.join(" ")}`);
    const code = await ff.exec(args);
    if (code !== 0) {
      throw new Error(`Audio tool failed (exit code ${code})`);
    }
    const blob = await toBlobOutput(ff, outName, mimeTypeForExt(outExt));
    return { blob, fileName: `${params.outputStem}.${outExt}`, usedEngine: "wasm" };
  } finally {
    await cleanupFiles(ff, [inName, outName], file.size);
  }
}

export async function cleanMediaMetadataWasm(
  file: File,
  mode: MetadataCleanMode,
  onLog?: WasmLogCallback,
  onProgress?: WasmProgressCallback,
): Promise<WasmFileResult> {
  const ff = await ensureFfmpegLoaded(onLog, onProgress);
  activeWasmJobs += 1;
  const inExt = sanitizeExt(file.name.split(".").pop() || "mp4", "mp4");
  const dot = file.name.lastIndexOf(".");
  const stem = dot > 0 ? file.name.slice(0, dot) : file.name;
  const stamp = Date.now();
  const inName = `meta_in_${stamp}.${inExt}`;
  const outName = `meta_out_${stamp}.${inExt}`;
  try {
    await ff.writeFile(inName, await fileToUint8Array(file));
    const args = buildMetadataCleanArgs(inName, outName, mode);
    onLog?.("cmd", `ffmpeg ${args.join(" ")}`);
    const code = await ff.exec(args);
    if (code !== 0) {
      throw new Error(`Metadata clean failed (exit code ${code})`);
    }
    const blob = await toBlobOutput(ff, outName, mimeTypeForExt(inExt));
    return {
      blob,
      fileName: `${stem}_clean.${inExt}`,
      usedEngine: "wasm",
    };
  } finally {
    await cleanupFiles(ff, [inName, outName], file.size);
  }
}

export async function extractFrameWasm(
  file: File,
  timestamp: number,
  format: "png" | "jpg" | "webp",
  quality: "high" | "balanced" | "small",
  onLog?: WasmLogCallback,
  onProgress?: WasmProgressCallback,
): Promise<WasmFileResult> {
  const ff = await ensureFfmpegLoaded(onLog, onProgress);
  activeWasmJobs += 1;
  const inExt = sanitizeExt(file.name.split(".").pop() || "mp4", "mp4");
  const dot = file.name.lastIndexOf(".");
  const stem = dot > 0 ? file.name.slice(0, dot) : file.name;
  const stamp = Date.now();
  const inName = `snap_in_${stamp}.${inExt}`;
  const outName = `snap_out_${stamp}.${format}`;
  const ts = Math.max(0, timestamp).toFixed(3);
  try {
    await ff.writeFile(inName, await fileToUint8Array(file));
    const args = [
      "-y",
      "-ss",
      ts,
      "-i",
      inName,
      "-frames:v",
      "1",
      ...getSnapshotFfmpegQualityArgs(format, quality),
      outName,
    ];
    onLog?.("cmd", `ffmpeg ${args.join(" ")}`);
    const code = await ff.exec(args);
    if (code !== 0) {
      throw new Error(`Frame extraction failed (exit code ${code})`);
    }
    const blob = await toBlobOutput(ff, outName, getSnapshotMimeType(format));
    return {
      blob,
      fileName: `${stem}_frame_${Math.max(0, Math.round(timestamp * 1000))}.${format}`,
      usedEngine: "wasm",
    };
  } finally {
    await cleanupFiles(ff, [inName, outName], file.size);
  }
}

export async function transformVideoWasm(params: {
  file: File;
  srcWidth: number;
  srcHeight: number;
  rotation: 0 | 90 | 180 | 270;
  flipH: boolean;
  flipV: boolean;
  cropX: number;
  cropY: number;
  cropW: number;
  cropH: number;
  ext: "mp4" | "mkv";
  outputStem: string;
  onLog?: WasmLogCallback;
  onProgress?: WasmProgressCallback;
}): Promise<WasmFileResult> {
  const ff = await ensureFfmpegLoaded(params.onLog, params.onProgress);
  activeWasmJobs += 1;
  const inExt = sanitizeExt(params.file.name.split(".").pop() || "mp4", "mp4");
  const outExt = params.ext === "mkv" ? "mkv" : "mp4";
  const stamp = Date.now();
  const inName = `tr_in_${stamp}.${inExt}`;
  const outName = `tr_out_${stamp}.${outExt}`;
  const vf =
    buildTransformFilterChain(params.srcWidth, params.srcHeight, {
      rotation: params.rotation,
      flipH: params.flipH,
      flipV: params.flipV,
      aspectPreset: "free",
      crop: {
        x: params.cropX,
        y: params.cropY,
        w: params.cropW,
        h: params.cropH,
      },
      format: outExt,
    }) ?? "scale=trunc(iw/2)*2:trunc(ih/2)*2";

  try {
    await ff.writeFile(inName, await fileToUint8Array(params.file));
    const args = [
      "-y",
      "-i",
      inName,
      "-map",
      "0:V:0",
      "-map",
      "0:a:0?",
      "-vf",
      vf,
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "21",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-b:a",
      "160k",
      ...(outExt === "mp4" ? ["-movflags", "+faststart"] : []),
      outName,
    ];
    params.onLog?.("cmd", `ffmpeg ${args.join(" ")}`);
    const code = await ff.exec(args);
    if (code !== 0) {
      throw new Error(`Transform export failed (exit code ${code})`);
    }
    const blob = await toBlobOutput(ff, outName, mimeTypeForExt(outExt));
    return {
      blob,
      fileName: `${params.outputStem}.${outExt}`,
      usedEngine: "wasm",
    };
  } finally {
    await cleanupFiles(ff, [inName, outName], params.file.size);
  }
}
