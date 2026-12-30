import {
  EMPTY_POLYGON_CONFIG,
  PolygonConfig,
} from "./polygonCrop";
import {
  DEFAULT_STRAIGHTEN_CONFIG,
  StraightenConfig,
} from "./perspectiveWarp";

export type ImageUtilitySubMode =
  | "crop-resize"
  | "passport"
  | "sheet"
  | "batch";

export type CropResizeUnit = "px" | "mm" | "ratio";
export type CropAspectOption = "free" | SmartCropAspect;
export type CropHandle =
  | "n"
  | "s"
  | "e"
  | "w"
  | "nw"
  | "ne"
  | "sw"
  | "se"
  | "move";

export interface QuickSizePreset {
  id: string;
  label: string;
  width: number; // 0 = original
  height: number; // 0 = original
  mode: "original" | "exact" | "long-edge";
}

export type ImageUtilityOutputFormat = "png" | "jpg" | "webp";
export type ImageUtilityQuality = "high" | "balanced" | "small";
export type SmartCropAspect = "1:1" | "4:5" | "16:9" | "9:16" | "4:3" | "3:2";
export type ResizeFitMode = "contain" | "cover" | "stretch";
export type PassportPresetId =
  | "us-2x2"
  | "uk-35x45"
  | "in-35x35"
  | "ca-50x70"
  | "cn-33x48"
  | "custom";
export type PassportBgOption =
  | "original"
  | "#FFFFFF"
  | "#F8F7F4"
  | "#DCEBFF"
  | "#E5E7EB";
export type PrintPaperId = "4x6" | "5x7" | "a4" | "letter";
export type BatchImageAction =
  | "resize"
  | "smart-crop"
  | "passport"
  | "square-pad";

export interface NormalizedCropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PassportPreset {
  id: PassportPresetId;
  label: string;
  region: string;
  widthMm: number;
  heightMm: number;
}

export interface PrintPaperPreset {
  id: PrintPaperId;
  label: string;
  widthMm: number;
  heightMm: number;
}

export interface SmartCropAspectPreset {
  id: SmartCropAspect;
  label: string;
  ratio: number;
}

export interface ImageUtilityItem {
  id: string;
  file: File;
  name: string;
  stem: string;
  ext: string;
  sizeBytes: number;
  width: number;
  height: number;
  previewUrl: string;
  status: "ready" | "processing" | "done" | "error";
  outputName?: string;
  error?: string;
}

export interface SmartCropConfig {
  cropToolMode: "aspect" | "polygon" | "straighten";
  /** Remembers which tab activated perspective straightening so the top switcher stays on 2 tabs. */
  straightenHost?: "aspect" | "polygon";
  aspect: SmartCropAspect;
  paddingPct: number; // 0..25
  showHeatmap: boolean;
  showGuides: boolean;
  crop: NormalizedCropRect;
  autoDetected: boolean;
  polygon: PolygonConfig;
  straighten: StraightenConfig;
}

export interface ResizeConfig {
  unit: CropResizeUnit;
  dpi: 300 | 600;
  width: number;
  height: number;
  lockAspect: boolean;
  fitMode: ResizeFitMode;
  aspect: CropAspectOption;
  crop: NormalizedCropRect;
  outputOverride: boolean;
  paddingPct: number; // 0..25
  showGuides: boolean;
  showHeatmap: boolean;
  autoDetected: boolean;
  rotation: 0 | 90 | 180 | 270;
  flipH: boolean;
  flipV: boolean;
  activePresetId: string;
  presetEdge: number; // 0 = custom
}

export interface PassportConfig {
  presetId: PassportPresetId;
  customWidthMm: number;
  customHeightMm: number;
  dpi: 300 | 600;
  background: PassportBgOption;
  zoom: number; // 1..2.5
  offsetX: number; // -0.5..0.5
  offsetY: number; // -0.5..0.5
  showHeadGuide: boolean;
}

export interface PrintSheetConfig {
  paperId: PrintPaperId;
  dpi: 300 | 600;
  marginMm: number;
  gapMm: number;
  copies: number; // 0 = auto fill max
  cutLines: boolean;
}

export interface BatchUtilityConfig {
  action: BatchImageAction;
  pattern: string;
}

export interface ImageUtilityState {
  subMode: ImageUtilitySubMode;
  items: ImageUtilityItem[];
  focusedId: string | null;
  outputFormat: ImageUtilityOutputFormat;
  outputQuality: ImageUtilityQuality;
  outputStem: string;
  smartCrop: SmartCropConfig;
  resize: ResizeConfig;
  passport: PassportConfig;
  sheet: PrintSheetConfig;
  batch: BatchUtilityConfig;
}

export const SMART_CROP_ASPECTS: SmartCropAspectPreset[] = [
  { id: "1:1", label: "1:1", ratio: 1 },
  { id: "4:5", label: "4:5", ratio: 4 / 5 },
  { id: "16:9", label: "16:9", ratio: 16 / 9 },
  { id: "9:16", label: "9:16", ratio: 9 / 16 },
  { id: "4:3", label: "4:3", ratio: 4 / 3 },
  { id: "3:2", label: "3:2", ratio: 3 / 2 },
];

export const PASSPORT_PRESETS: PassportPreset[] = [
  { id: "us-2x2", label: "2 × 2 in", region: "US / Visa", widthMm: 50.8, heightMm: 50.8 },
  { id: "uk-35x45", label: "35 × 45 mm", region: "UK / EU / BD", widthMm: 35, heightMm: 45 },
  { id: "in-35x35", label: "35 × 35 mm", region: "India", widthMm: 35, heightMm: 35 },
  { id: "ca-50x70", label: "50 × 70 mm", region: "Canada", widthMm: 50, heightMm: 70 },
  { id: "cn-33x48", label: "33 × 48 mm", region: "China", widthMm: 33, heightMm: 48 },
  { id: "custom", label: "Custom mm", region: "Manual size", widthMm: 35, heightMm: 45 },
];

export const PRINT_PAPER_PRESETS: PrintPaperPreset[] = [
  { id: "4x6", label: "4 × 6 in (4R)", widthMm: 101.6, heightMm: 152.4 },
  { id: "5x7", label: "5 × 7 in (5R)", widthMm: 127, heightMm: 177.8 },
  { id: "a4", label: "A4 (210 × 297 mm)", widthMm: 210, heightMm: 297 },
  { id: "letter", label: "Letter (8.5 × 11 in)", widthMm: 215.9, heightMm: 279.4 },
];

export const QUICK_SIZE_PRESETS: QuickSizePreset[] = [
  { id: "orig", label: "Orig", width: 0, height: 0, mode: "original" },
  { id: "300x300", label: "300×300", width: 300, height: 300, mode: "exact" },
  { id: "1080x1080", label: "1080×1080", width: 1080, height: 1080, mode: "exact" },
  { id: "1080x1350", label: "1080×1350", width: 1080, height: 1350, mode: "exact" },
  { id: "1920x1080", label: "1920×1080", width: 1920, height: 1080, mode: "exact" },
  { id: "1080x1920", label: "1080×1920", width: 1080, height: 1920, mode: "exact" },
  { id: "4k", label: "4K", width: 3840, height: 3840, mode: "long-edge" },
];

export const EMPTY_IMAGE_UTILITY_STATE: ImageUtilityState = {
  subMode: "crop-resize",
  items: [],
  focusedId: null,
  outputFormat: "png",
  outputQuality: "high",
  outputStem: "",
  smartCrop: {
    cropToolMode: "aspect",
    straightenHost: "polygon",
    aspect: "1:1",
    paddingPct: 8,
    showHeatmap: false,
    showGuides: true,
    crop: { x: 0, y: 0, w: 1, h: 1 },
    autoDetected: false,
    polygon: EMPTY_POLYGON_CONFIG,
    straighten: DEFAULT_STRAIGHTEN_CONFIG,
  },
  resize: {
    unit: "px",
    dpi: 300,
    width: 1920,
    height: 1080,
    lockAspect: true,
    fitMode: "cover",
    aspect: "free",
    crop: { x: 0, y: 0, w: 1, h: 1 },
    outputOverride: false,
    paddingPct: 8,
    showGuides: true,
    showHeatmap: false,
    autoDetected: false,
    rotation: 0,
    flipH: false,
    flipV: false,
    activePresetId: "orig",
    presetEdge: 0,
  },
  passport: {
    presetId: "uk-35x45",
    customWidthMm: 35,
    customHeightMm: 45,
    dpi: 300,
    background: "#FFFFFF",
    zoom: 1,
    offsetX: 0,
    offsetY: 0,
    showHeadGuide: true,
  },
  sheet: {
    paperId: "4x6",
    dpi: 300,
    marginMm: 4,
    gapMm: 3,
    copies: 0,
    cutLines: true,
  },
  batch: {
    action: "resize",
    pattern: "{name}_{n}",
  },
};

export function mmToPixels(mm: number, dpi: number): number {
  return Math.max(1, Math.round((mm / 25.4) * dpi));
}

export function pxToMm(px: number, dpi: number): number {
  const safeDpi = Math.max(1, dpi);
  return Math.round(((px / safeDpi) * 25.4) * 10) / 10;
}

export function getEffectiveDimensions(
  srcW: number,
  srcH: number,
  rotation: 0 | 90 | 180 | 270 = 0,
): { width: number; height: number } {
  const rotated = rotation === 90 || rotation === 270;
  return {
    width: Math.max(1, rotated ? srcH : srcW),
    height: Math.max(1, rotated ? srcW : srcH),
  };
}

export function getOptionalCropRatio(aspect: CropAspectOption): number | null {
  if (aspect === "free") return null;
  return getSmartCropRatio(aspect);
}

/**
 * Returns the largest normalized crop rect matching `targetRatio` inside `(srcW, srcH)`,
 * centered near `(centerX, centerY)` and clamped inside `[0, 1]`.
 */
export function fitCropRectToRatio(
  srcW: number,
  srcH: number,
  targetRatio: number,
  centerX = 0.5,
  centerY = 0.5,
): NormalizedCropRect {
  const safeSrcW = Math.max(1, srcW);
  const safeSrcH = Math.max(1, srcH);
  const safeRatio = Math.max(0.05, Math.min(20, targetRatio));
  const srcRatio = safeSrcW / safeSrcH;

  let w = 1;
  let h = 1;
  if (srcRatio > safeRatio) {
    w = safeRatio / srcRatio;
  } else {
    h = srcRatio / safeRatio;
  }

  return clampNormalizedCrop({
    x: centerX - w / 2,
    y: centerY - h / 2,
    w,
    h,
  });
}

/**
 * Resizes or pans a normalized crop rect from any of the 8 handles (`nw/n/ne/e/se/s/sw/w`)
 * or `"move"`. Works in effective pixel coordinates so `lockedRatio` stays exact.
 */
export function resizeCropRectByHandle(
  origin: NormalizedCropRect,
  handle: CropHandle,
  dx: number,
  dy: number,
  effSrcW: number,
  effSrcH: number,
  lockedRatio: number | null = null,
): NormalizedCropRect {
  const W = Math.max(1, effSrcW);
  const H = Math.max(1, effSrcH);
  const minPx = Math.max(1, Math.min(16, Math.min(W, H)));

  let left = origin.x * W;
  let top = origin.y * H;
  let right = (origin.x + origin.w) * W;
  let bottom = (origin.y + origin.h) * H;
  const pxDx = dx * W;
  const pxDy = dy * H;

  if (handle === "move") {
    const bw = right - left;
    const bh = bottom - top;
    const nl = Math.max(0, Math.min(W - bw, left + pxDx));
    const nt = Math.max(0, Math.min(H - bh, top + pxDy));
    return clampNormalizedCrop({ x: nl / W, y: nt / H, w: bw / W, h: bh / H });
  }

  const ratio = lockedRatio && lockedRatio > 0 && Number.isFinite(lockedRatio) ? lockedRatio : null;

  if (!ratio) {
    if (handle.includes("w")) {
      left = Math.max(0, Math.min(right - minPx, left + pxDx));
    }
    if (handle.includes("e")) {
      right = Math.min(W, Math.max(left + minPx, right + pxDx));
    }
    if (handle.includes("n")) {
      top = Math.max(0, Math.min(bottom - minPx, top + pxDy));
    }
    if (handle.includes("s")) {
      bottom = Math.min(H, Math.max(top + minPx, bottom + pxDy));
    }
    return clampNormalizedCrop({
      x: left / W,
      y: top / H,
      w: (right - left) / W,
      h: (bottom - top) / H,
    });
  }

  // Locked aspect ratio resize in pixel coordinates
  const minW = ratio >= 1 ? Math.min(W, minPx * ratio) : Math.min(W, minPx);
  const minH = minW / ratio;

  const isCorner =
    handle === "nw" || handle === "ne" || handle === "sw" || handle === "se";

  if (isCorner) {
    const anchorX = handle.includes("w") ? right : left;
    const anchorY = handle.includes("n") ? bottom : top;
    const dirX = handle.includes("w") ? -1 : 1;
    const dirY = handle.includes("n") ? -1 : 1;

    const maxW = dirX === 1 ? W - anchorX : anchorX;
    const maxH = dirY === 1 ? H - anchorY : anchorY;
    const limitW = Math.min(maxW, maxH * ratio);

    const rawW = (right - left) + dirX * pxDx;
    const rawH = (bottom - top) + dirY * pxDy;
    const candidateW =
      Math.abs(pxDx) >= Math.abs(pxDy * ratio) ? rawW : rawH * ratio;

    const finalW = Math.max(Math.min(minW, limitW), Math.min(limitW, candidateW));
    const finalH = finalW / ratio;

    left = dirX === 1 ? anchorX : anchorX - finalW;
    right = dirX === 1 ? anchorX + finalW : anchorX;
    top = dirY === 1 ? anchorY : anchorY - finalH;
    bottom = dirY === 1 ? anchorY + finalH : anchorY;
  } else if (handle === "n" || handle === "s") {
    const anchorY = handle === "n" ? bottom : top;
    const dirY = handle === "n" ? -1 : 1;
    const cx = (left + right) / 2;
    const maxHFromAnchor = dirY === 1 ? H - anchorY : anchorY;
    const limitH = Math.min(maxHFromAnchor, W / ratio);
    const rawH = (bottom - top) + dirY * pxDy;
    const finalH = Math.max(Math.min(minH, limitH), Math.min(limitH, rawH));
    const finalW = finalH * ratio;

    let nl = cx - finalW / 2;
    let nr = cx + finalW / 2;
    if (nl < 0) {
      nl = 0;
      nr = Math.min(W, finalW);
    } else if (nr > W) {
      nr = W;
      nl = Math.max(0, W - finalW);
    }
    left = nl;
    right = nr;
    top = dirY === 1 ? anchorY : anchorY - finalH;
    bottom = dirY === 1 ? anchorY + finalH : anchorY;
  } else {
    // handle === "e" || handle === "w"
    const anchorX = handle === "w" ? right : left;
    const dirX = handle === "w" ? -1 : 1;
    const cy = (top + bottom) / 2;
    const maxWFromAnchor = dirX === 1 ? W - anchorX : anchorX;
    const limitW = Math.min(maxWFromAnchor, H * ratio);
    const rawW = (right - left) + dirX * pxDx;
    const finalW = Math.max(Math.min(minW, limitW), Math.min(limitW, rawW));
    const finalH = finalW / ratio;

    let nt = cy - finalH / 2;
    let nb = cy + finalH / 2;
    if (nt < 0) {
      nt = 0;
      nb = Math.min(H, finalH);
    } else if (nb > H) {
      nb = H;
      nt = Math.max(0, H - finalH);
    }
    left = dirX === 1 ? anchorX : anchorX - finalW;
    right = dirX === 1 ? anchorX + finalW : anchorX;
    top = nt;
    bottom = nb;
  }

  return clampNormalizedCrop({
    x: left / W,
    y: top / H,
    w: (right - left) / W,
    h: (bottom - top) / H,
  });
}

export function getPassportDimensionsMm(config: PassportConfig): {
  widthMm: number;
  heightMm: number;
} {
  if (config.presetId === "custom") {
    return {
      widthMm: Math.max(10, Math.min(200, config.customWidthMm || 35)),
      heightMm: Math.max(10, Math.min(200, config.customHeightMm || 45)),
    };
  }
  const preset =
    PASSPORT_PRESETS.find((p) => p.id === config.presetId) ?? PASSPORT_PRESETS[1];
  return { widthMm: preset.widthMm, heightMm: preset.heightMm };
}

export function getImageUtilityMimeType(format: ImageUtilityOutputFormat): string {
  if (format === "jpg") return "image/jpeg";
  if (format === "webp") return "image/webp";
  return "image/png";
}

export function getImageUtilityQualityValue(quality: ImageUtilityQuality): number {
  if (quality === "high") return 0.94;
  if (quality === "small") return 0.72;
  return 0.85;
}

export function getSmartCropRatio(aspect: SmartCropAspect): number {
  return SMART_CROP_ASPECTS.find((a) => a.id === aspect)?.ratio ?? 1;
}

export function clampNormalizedCrop(rect: NormalizedCropRect): NormalizedCropRect {
  const w = Math.max(0.05, Math.min(1, rect.w));
  const h = Math.max(0.05, Math.min(1, rect.h));
  const x = Math.max(0, Math.min(1 - w, rect.x));
  const y = Math.max(0, Math.min(1 - h, rect.y));
  return { x, y, w, h };
}

/**
 * Computes a downsampled edge-density saliency grid (values normalized 0..1)
 * from raw RGBA image pixels. Works purely in TypeScript for both Canvas and unit tests.
 */
export function computeEnergyGrid(
  rgba: Uint8ClampedArray | number[],
  width: number,
  height: number,
  gridW = 24,
  gridH = 24,
): Float32Array {
  const out = new Float32Array(gridW * gridH);
  if (width < 2 || height < 2 || gridW < 1 || gridH < 1) return out;

  const luma = (x: number, y: number): number => {
    const cx = Math.max(0, Math.min(width - 1, x));
    const cy = Math.max(0, Math.min(height - 1, y));
    const i = (cy * width + cx) * 4;
    return 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
  };

  let maxVal = 0;
  for (let gy = 0; gy < gridH; gy++) {
    const y0 = Math.floor((gy / gridH) * height);
    const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) / gridH) * height));
    for (let gx = 0; gx < gridW; gx++) {
      const x0 = Math.floor((gx / gridW) * width);
      const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) / gridW) * width));
      let energy = 0;
      let samples = 0;
      const stepY = Math.max(1, Math.floor((y1 - y0) / 4));
      const stepX = Math.max(1, Math.floor((x1 - x0) / 4));
      for (let y = y0; y < y1; y += stepY) {
        for (let x = x0; x < x1; x += stepX) {
          const dx = Math.abs(luma(x + 1, y) - luma(x - 1, y));
          const dy = Math.abs(luma(x, y + 1) - luma(x, y - 1));
          const i = (y * width + x) * 4;
          const r = rgba[i];
          const g = rgba[i + 1];
          const b = rgba[i + 2];
          // Slight boost for skin/warm tones & saturation common in portraits/subjects
          const sat = Math.max(r, g, b) - Math.min(r, g, b);
          energy += dx + dy + sat * 0.25;
          samples++;
        }
      }
      const avg = samples > 0 ? energy / samples : 0;
      out[gy * gridW + gx] = avg;
      if (avg > maxVal) maxVal = avg;
    }
  }

  if (maxVal > 0) {
    for (let i = 0; i < out.length; i++) {
      out[i] /= maxVal;
    }
  }
  return out;
}

/**
 * Finds the highest-energy subject crop matching `targetAspect` inside `(srcW, srcH)`.
 * Applies subtle center bias and configurable padding so subjects breathe naturally.
 */
export function computeSmartCropRect(
  energyGrid: Float32Array,
  gridW: number,
  gridH: number,
  srcW: number,
  srcH: number,
  targetAspect: SmartCropAspect,
  paddingPct = 8,
): NormalizedCropRect {
  const safeSrcW = Math.max(1, srcW);
  const safeSrcH = Math.max(1, srcH);
  const targetRatio = getSmartCropRatio(targetAspect);
  const srcRatio = safeSrcW / safeSrcH;

  // Base maximal normalized crop matching targetRatio
  let maxW = 1;
  let maxH = 1;
  if (srcRatio > targetRatio) {
    maxW = targetRatio / srcRatio;
  } else {
    maxH = srcRatio / targetRatio;
  }

  // Respect padding slider (slightly tighten focus window when energy is localized)
  const padFrac = Math.max(0, Math.min(0.25, paddingPct / 100));
  const scale = Math.max(0.68, Math.min(1, 1 - padFrac * 0.65));
  const cropW = maxW * scale;
  const cropH = maxH * scale;

  if (energyGrid.length !== gridW * gridH || gridW < 1 || gridH < 1) {
    return clampNormalizedCrop({
      x: (1 - cropW) / 2,
      y: (1 - cropH) / 2,
      w: cropW,
      h: cropH,
    });
  }

  // Compute weighted saliency centroid with light center bias
  let totalWeight = 0;
  let sumX = 0;
  let sumY = 0;
  for (let gy = 0; gy < gridH; gy++) {
    const ny = (gy + 0.5) / gridH;
    for (let gx = 0; gx < gridW; gx++) {
      const nx = (gx + 0.5) / gridW;
      const e = energyGrid[gy * gridW + gx];
      const distSq = (nx - 0.5) ** 2 + (ny - 0.5) ** 2;
      const centerBias = 1 - Math.min(0.55, distSq * 0.85);
      const w = e * e * centerBias;
      totalWeight += w;
      sumX += nx * w;
      sumY += ny * w;
    }
  }

  const cx = totalWeight > 1e-4 ? sumX / totalWeight : 0.5;
  const cy = totalWeight > 1e-4 ? sumY / totalWeight : 0.5;

  return clampNormalizedCrop({
    x: cx - cropW / 2,
    y: cy - cropH / 2,
    w: cropW,
    h: cropH,
  });
}

export interface ResizePlan {
  outputWidth: number;
  outputHeight: number;
  srcX: number;
  srcY: number;
  srcW: number;
  srcH: number;
  dstX: number;
  dstY: number;
  dstW: number;
  dstH: number;
}

export function computeResizePlan(
  srcW: number,
  srcH: number,
  targetW: number,
  targetH: number,
  fitMode: ResizeFitMode,
  rotation: 0 | 90 | 180 | 270 = 0,
): ResizePlan {
  const rotated = rotation === 90 || rotation === 270;
  const effSrcW = Math.max(1, rotated ? srcH : srcW);
  const effSrcH = Math.max(1, rotated ? srcW : srcH);
  const outW = Math.max(1, Math.round(targetW || effSrcW));
  const outH = Math.max(1, Math.round(targetH || effSrcH));

  if (fitMode === "stretch") {
    return {
      outputWidth: outW,
      outputHeight: outH,
      srcX: 0,
      srcY: 0,
      srcW: effSrcW,
      srcH: effSrcH,
      dstX: 0,
      dstY: 0,
      dstW: outW,
      dstH: outH,
    };
  }

  const srcRatio = effSrcW / effSrcH;
  const outRatio = outW / outH;

  if (fitMode === "contain") {
    let dstW = outW;
    let dstH = outH;
    if (srcRatio > outRatio) {
      dstH = Math.max(1, Math.round(outW / srcRatio));
    } else {
      dstW = Math.max(1, Math.round(outH * srcRatio));
    }
    return {
      outputWidth: outW,
      outputHeight: outH,
      srcX: 0,
      srcY: 0,
      srcW: effSrcW,
      srcH: effSrcH,
      dstX: Math.round((outW - dstW) / 2),
      dstY: Math.round((outH - dstH) / 2),
      dstW,
      dstH,
    };
  }

  // cover
  let cropW = effSrcW;
  let cropH = effSrcH;
  if (srcRatio > outRatio) {
    cropW = effSrcH * outRatio;
  } else {
    cropH = effSrcW / outRatio;
  }
  return {
    outputWidth: outW,
    outputHeight: outH,
    srcX: (effSrcW - cropW) / 2,
    srcY: (effSrcH - cropH) / 2,
    srcW: cropW,
    srcH: cropH,
    dstX: 0,
    dstY: 0,
    dstW: outW,
    dstH: outH,
  };
}

/**
 * Computes the exact source-crop and destination placement for the unified
 * Crop & Resize workspace. `effSrcW/H` must already account for rotation.
 */
export function computeCropResizePlan(
  effSrcW: number,
  effSrcH: number,
  resize: Pick<ResizeConfig, "crop" | "width" | "height" | "fitMode" | "outputOverride">,
): ResizePlan {
  const safeW = Math.max(1, effSrcW);
  const safeH = Math.max(1, effSrcH);
  const crop = clampNormalizedCrop(resize.crop);
  const cropX = crop.x * safeW;
  const cropY = crop.y * safeH;
  const cropW = Math.max(1, crop.w * safeW);
  const cropH = Math.max(1, crop.h * safeH);

  if (!resize.outputOverride) {
    const outW = Math.max(1, Math.round(cropW));
    const outH = Math.max(1, Math.round(cropH));
    return {
      outputWidth: outW,
      outputHeight: outH,
      srcX: cropX,
      srcY: cropY,
      srcW: cropW,
      srcH: cropH,
      dstX: 0,
      dstY: 0,
      dstW: outW,
      dstH: outH,
    };
  }

  const outW = Math.max(1, Math.round(resize.width || cropW));
  const outH = Math.max(1, Math.round(resize.height || cropH));

  if (resize.fitMode === "stretch") {
    return {
      outputWidth: outW,
      outputHeight: outH,
      srcX: cropX,
      srcY: cropY,
      srcW: cropW,
      srcH: cropH,
      dstX: 0,
      dstY: 0,
      dstW: outW,
      dstH: outH,
    };
  }

  const cropRatio = cropW / cropH;
  const outRatio = outW / outH;

  if (resize.fitMode === "contain") {
    let dstW = outW;
    let dstH = outH;
    if (cropRatio > outRatio) {
      dstH = Math.max(1, Math.round(outW / cropRatio));
    } else {
      dstW = Math.max(1, Math.round(outH * cropRatio));
    }
    return {
      outputWidth: outW,
      outputHeight: outH,
      srcX: cropX,
      srcY: cropY,
      srcW: cropW,
      srcH: cropH,
      dstX: Math.round((outW - dstW) / 2),
      dstY: Math.round((outH - dstH) / 2),
      dstW,
      dstH,
    };
  }

  // cover: never distort if crop ratio differs slightly from outRatio
  let subW = cropW;
  let subH = cropH;
  if (cropRatio > outRatio) {
    subW = cropH * outRatio;
  } else {
    subH = cropW / outRatio;
  }
  return {
    outputWidth: outW,
    outputHeight: outH,
    srcX: cropX + (cropW - subW) / 2,
    srcY: cropY + (cropH - subH) / 2,
    srcW: subW,
    srcH: subH,
    dstX: 0,
    dstY: 0,
    dstW: outW,
    dstH: outH,
  };
}

export interface SheetPlacement {
  xMm: number;
  yMm: number;
  widthMm: number;
  heightMm: number;
}

export interface PrintSheetLayout {
  paperWidthMm: number;
  paperHeightMm: number;
  paperWidthPx: number;
  paperHeightPx: number;
  landscape: boolean;
  cols: number;
  rows: number;
  maxCapacity: number;
  count: number;
  placements: SheetPlacement[];
}

export function computePrintSheetLayout(
  paperWmm: number,
  paperHmm: number,
  photoWmm: number,
  photoHmm: number,
  dpi: 300 | 600,
  marginMm: number,
  gapMm: number,
  requestedCopies = 0,
): PrintSheetLayout {
  const safeMargin = Math.max(0, marginMm);
  const safeGap = Math.max(0, gapMm);
  const pw = Math.max(5, photoWmm);
  const ph = Math.max(5, photoHmm);

  const calc = (w: number, h: number) => {
    const availW = Math.max(0, w - safeMargin * 2);
    const availH = Math.max(0, h - safeMargin * 2);
    const cols = availW >= pw ? Math.floor((availW + safeGap) / (pw + safeGap)) : 0;
    const rows = availH >= ph ? Math.floor((availH + safeGap) / (ph + safeGap)) : 0;
    return { w, h, cols, rows, max: cols * rows };
  };

  const portrait = calc(paperWmm, paperHmm);
  const landscape = calc(paperHmm, paperWmm);
  const chosen = landscape.max > portrait.max ? landscape : portrait;
  const isLandscape = landscape.max > portrait.max;

  const count =
    requestedCopies > 0
      ? Math.min(chosen.max, Math.round(requestedCopies))
      : chosen.max;

  const gridW = chosen.cols > 0 ? chosen.cols * pw + (chosen.cols - 1) * safeGap : 0;
  const gridH = chosen.rows > 0 ? chosen.rows * ph + (chosen.rows - 1) * safeGap : 0;
  const startX = (chosen.w - gridW) / 2;
  const startY = (chosen.h - gridH) / 2;

  const placements: SheetPlacement[] = [];
  for (let i = 0; i < count; i++) {
    const r = Math.floor(i / Math.max(1, chosen.cols));
    const c = i % Math.max(1, chosen.cols);
    placements.push({
      xMm: startX + c * (pw + safeGap),
      yMm: startY + r * (ph + safeGap),
      widthMm: pw,
      heightMm: ph,
    });
  }

  return {
    paperWidthMm: chosen.w,
    paperHeightMm: chosen.h,
    paperWidthPx: mmToPixels(chosen.w, dpi),
    paperHeightPx: mmToPixels(chosen.h, dpi),
    landscape: isLandscape,
    cols: chosen.cols,
    rows: chosen.rows,
    maxCapacity: chosen.max,
    count,
    placements,
  };
}
