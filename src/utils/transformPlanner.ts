export type RotationDeg = 0 | 90 | 180 | 270;

export type CropAspectPreset =
  | "free"
  | "16:9"
  | "9:16"
  | "1:1"
  | "4:3"
  | "4:5"
  | "21:9";

export interface NormalizedCrop {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TransformConfig {
  rotation: RotationDeg;
  flipH: boolean;
  flipV: boolean;
  aspectPreset: CropAspectPreset;
  crop: NormalizedCrop;
  format: "mp4" | "mkv";
}

export interface PixelCropRect {
  x: number;
  y: number;
  width: number;
  height: number;
  rotatedWidth: number;
  rotatedHeight: number;
}

export const FULL_CROP: NormalizedCrop = { x: 0, y: 0, w: 1, h: 1 };

export const DEFAULT_TRANSFORM_CONFIG: TransformConfig = {
  rotation: 0,
  flipH: false,
  flipV: false,
  aspectPreset: "free",
  crop: { ...FULL_CROP },
  format: "mp4",
};

export const ASPECT_PRESETS: ReadonlyArray<{
  id: CropAspectPreset;
  label: string;
  ratio: number | null;
}> = [
  { id: "free", label: "Free", ratio: null },
  { id: "16:9", label: "16:9", ratio: 16 / 9 },
  { id: "9:16", label: "9:16", ratio: 9 / 16 },
  { id: "1:1", label: "1:1", ratio: 1 },
  { id: "4:3", label: "4:3", ratio: 4 / 3 },
  { id: "4:5", label: "4:5", ratio: 4 / 5 },
  { id: "21:9", label: "21:9", ratio: 21 / 9 },
];

export function aspectRatioForPreset(preset: CropAspectPreset): number | null {
  return ASPECT_PRESETS.find((p) => p.id === preset)?.ratio ?? null;
}

export function rotateStep(current: RotationDeg, delta: 90 | -90 | 180): RotationDeg {
  const next = (((current + delta) % 360) + 360) % 360;
  return next as RotationDeg;
}

export function rotatedDimensions(
  srcWidth: number,
  srcHeight: number,
  rotation: RotationDeg,
): { width: number; height: number } {
  const w = Math.max(2, Math.round(srcWidth));
  const h = Math.max(2, Math.round(srcHeight));
  if (rotation === 90 || rotation === 270) {
    return { width: h, height: w };
  }
  return { width: w, height: h };
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

export function isFullCrop(crop: NormalizedCrop, epsilon = 0.004): boolean {
  return (
    crop.x <= epsilon &&
    crop.y <= epsilon &&
    crop.w >= 1 - epsilon &&
    crop.h >= 1 - epsilon
  );
}

export function hasActiveTransform(config: TransformConfig): boolean {
  return (
    config.rotation !== 0 ||
    config.flipH ||
    config.flipV ||
    !isFullCrop(config.crop)
  );
}

/**
 * Fits a centered crop rectangle inside the rotated frame matching `targetAspect`
 * (width / height in pixels), or clamps an existing crop inside `[0, 1]`.
 */
export function fitCropToAspect(
  targetAspect: number | null,
  frameWidth: number,
  frameHeight: number,
  current?: NormalizedCrop,
): NormalizedCrop {
  const fw = Math.max(1, frameWidth);
  const fh = Math.max(1, frameHeight);

  if (targetAspect === null || !Number.isFinite(targetAspect) || targetAspect <= 0) {
    if (!current) return { ...FULL_CROP };
    const w = Math.max(0.05, Math.min(1, current.w));
    const h = Math.max(0.05, Math.min(1, current.h));
    return {
      x: Math.max(0, Math.min(1 - w, current.x)),
      y: Math.max(0, Math.min(1 - h, current.y)),
      w,
      h,
    };
  }

  const frameAspect = fw / fh;
  let w: number;
  let h: number;

  if (frameAspect > targetAspect) {
    // Frame is wider than target → full height, narrower width
    h = 1;
    w = targetAspect / frameAspect;
  } else {
    // Frame is taller than target → full width, shorter height
    w = 1;
    h = frameAspect / targetAspect;
  }

  const cx = current ? current.x + current.w / 2 : 0.5;
  const cy = current ? current.y + current.h / 2 : 0.5;
  const x = Math.max(0, Math.min(1 - w, cx - w / 2));
  const y = Math.max(0, Math.min(1 - h, cy - h / 2));

  return {
    x: Number(x.toFixed(4)),
    y: Number(y.toFixed(4)),
    w: Number(w.toFixed(4)),
    h: Number(h.toFixed(4)),
  };
}

/**
 * Computes exact even-pixel crop coordinates on the rotated frame so H.264
 * `yuv420p` encoders never fail on odd dimensions.
 */
export function computePixelCropRect(
  srcWidth: number,
  srcHeight: number,
  config: Pick<TransformConfig, "rotation" | "crop">,
): PixelCropRect {
  const { width: rw, height: rh } = rotatedDimensions(srcWidth, srcHeight, config.rotation);
  const evenFrameW = Math.max(2, rw - (rw % 2));
  const evenFrameH = Math.max(2, rh - (rh % 2));

  const finiteOr = (v: number, fallback: number) => (Number.isFinite(v) ? v : fallback);
  const x0 = clamp01(Math.min(0.98, finiteOr(config.crop.x, 0)));
  const y0 = clamp01(Math.min(0.98, finiteOr(config.crop.y, 0)));
  const w0 = Math.max(0.02, Math.min(Math.max(0.02, 1 - x0), finiteOr(config.crop.w, 1)));
  const h0 = Math.max(0.02, Math.min(Math.max(0.02, 1 - y0), finiteOr(config.crop.h, 1)));

  let px = Math.round((x0 * rw) / 2) * 2;
  let py = Math.round((y0 * rh) / 2) * 2;
  let pw = Math.round((w0 * rw) / 2) * 2;
  let ph = Math.round((h0 * rh) / 2) * 2;

  pw = Math.max(2, Math.min(evenFrameW, pw));
  ph = Math.max(2, Math.min(evenFrameH, ph));
  px = Math.max(0, Math.min(rw - pw, px));
  py = Math.max(0, Math.min(rh - ph, py));
  // Keep offsets even too for chroma alignment.
  px = px - (px % 2);
  py = py - (py % 2);

  return {
    x: px,
    y: py,
    width: pw,
    height: ph,
    rotatedWidth: rw,
    rotatedHeight: rh,
  };
}

/**
 * Builds the ordered FFmpeg `-vf` filter chain for rotation, flip, and crop.
 * Returns `null` when the transform is a no-op identity.
 */
export function buildTransformFilterChain(
  srcWidth: number,
  srcHeight: number,
  config: TransformConfig,
): string | null {
  const filters: string[] = [];

  if (config.rotation === 90) {
    filters.push("transpose=1");
  } else if (config.rotation === 180) {
    filters.push("transpose=2,transpose=2");
  } else if (config.rotation === 270) {
    filters.push("transpose=2");
  }

  if (config.flipH) {
    filters.push("hflip");
  }
  if (config.flipV) {
    filters.push("vflip");
  }

  const rect = computePixelCropRect(srcWidth, srcHeight, config);
  const needsCrop =
    !isFullCrop(config.crop) ||
    rect.width !== rect.rotatedWidth ||
    rect.height !== rect.rotatedHeight;

  if (needsCrop) {
    filters.push(`crop=${rect.width}:${rect.height}:${rect.x}:${rect.y}`);
  } else if (filters.length > 0 && (rect.rotatedWidth % 2 !== 0 || rect.rotatedHeight % 2 !== 0)) {
    filters.push("scale=trunc(iw/2)*2:trunc(ih/2)*2");
  }

  return filters.length > 0 ? filters.join(",") : null;
}

// ---------------------------------------------------------------------------
// Snapshot & multi-frame burst planners
// ---------------------------------------------------------------------------

export type SnapshotFormat = "png" | "jpg" | "webp";
export type SnapshotQuality = "high" | "balanced" | "small";
export type SnapshotBurstMode = "count" | "interval";

export interface BurstPlanInput {
  start: number;
  end: number;
  mode: SnapshotBurstMode;
  count: number;
  intervalSec: number;
  maxFrames?: number;
}

export const MAX_BURST_FRAMES_WEB = 40;
export const MAX_BURST_FRAMES_DESKTOP = 200;

export function getSnapshotMimeType(format: SnapshotFormat): string {
  switch (format) {
    case "jpg":
      return "image/jpeg";
    case "webp":
      return "image/webp";
    case "png":
    default:
      return "image/png";
  }
}

export function getSnapshotQualityValue(quality: SnapshotQuality): number {
  switch (quality) {
    case "high":
      return 0.95;
    case "small":
      return 0.72;
    case "balanced":
    default:
      return 0.86;
  }
}

export function getSnapshotFfmpegQualityArgs(
  format: SnapshotFormat,
  quality: SnapshotQuality,
): string[] {
  if (format === "jpg") {
    const q = quality === "high" ? "2" : quality === "small" ? "8" : "4";
    return ["-q:v", q];
  }
  if (format === "webp") {
    const q = quality === "high" ? "92" : quality === "small" ? "70" : "84";
    return ["-q:v", q];
  }
  return [];
}

/**
 * Generates evenly spaced or interval-based timestamps inside `[start, end]`,
 * strictly bounded by `maxFrames` and rounded to milliseconds.
 */
export function planBurstTimestamps(input: BurstPlanInput): number[] {
  const maxFrames = Math.max(1, Math.min(500, Math.floor(input.maxFrames ?? MAX_BURST_FRAMES_WEB)));
  const start = Math.max(0, Number.isFinite(input.start) ? input.start : 0);
  const end = Math.max(start, Number.isFinite(input.end) ? input.end : start);
  const span = end - start;

  if (span <= 0.001) {
    return [Number(start.toFixed(3))];
  }

  const out: number[] = [];

  if (input.mode === "count") {
    const n = Math.max(1, Math.min(maxFrames, Math.floor(input.count)));
    if (n === 1) {
      return [Number(((start + end) / 2).toFixed(3))];
    }
    for (let i = 0; i < n; i += 1) {
      const t = start + (span * i) / (n - 1);
      out.push(Number(t.toFixed(3)));
    }
  } else {
    const step = Math.max(0.25, Number.isFinite(input.intervalSec) ? input.intervalSec : 1);
    for (let t = start; t <= end + 0.0001 && out.length < maxFrames; t += step) {
      out.push(Number(Math.min(end, t).toFixed(3)));
    }
  }

  // Deduplicate identical millisecond timestamps
  return Array.from(new Set(out));
}

/**
 * Picks a sensible initial preview timestamp (10% into the clip, clamped to 0.5–2s)
 * so fade-ins from black rarely produce an empty preview frame. Very short clips start at 0s.
 */
export function initialPreviewTimestamp(durationSec: number | null | undefined): number {
  if (!durationSec || !Number.isFinite(durationSec) || durationSec <= 1.0) {
    return 0;
  }
  const tenPct = durationSec * 0.1;
  return Number(Math.max(0.5, Math.min(2, tenPct, durationSec * 0.9)).toFixed(2));
}
