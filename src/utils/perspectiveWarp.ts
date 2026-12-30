export interface QuadPoint {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
}

/** Ordered canonical corners: [top-left, top-right, bottom-right, bottom-left]. */
export type QuadCorners = [QuadPoint, QuadPoint, QuadPoint, QuadPoint];

export type WarpSampler = "bicubic" | "lanczos3";

export type StraightenUpscale = 1 | 1.5 | 2;

export type StraightenAspectPreset =
  | "auto"
  | "a4"
  | "letter"
  | "id"
  | "1:1"
  | "4:3"
  | "16:9"
  | "9:16";

export type StraightenOutputRotation = 0 | 90 | 180 | 270;

export interface StraightenConfig {
  corners: QuadCorners;
  initialized: boolean;
  sampler: WarpSampler;
  upscale: StraightenUpscale;
  aspectPreset: StraightenAspectPreset;
  outputRotation: StraightenOutputRotation;
  sharpenPct: number; // 0..100, default 0 (optional)
  autoDetected: boolean;
  previewMode: "corners" | "flattened";
}

export const DEFAULT_INSET_QUAD: QuadCorners = [
  { x: 0.08, y: 0.08 },
  { x: 0.92, y: 0.08 },
  { x: 0.92, y: 0.92 },
  { x: 0.08, y: 0.92 },
];

export const DEFAULT_STRAIGHTEN_CONFIG: StraightenConfig = {
  corners: DEFAULT_INSET_QUAD,
  initialized: false,
  sampler: "bicubic",
  upscale: 1,
  aspectPreset: "auto",
  outputRotation: 0,
  sharpenPct: 0,
  autoDetected: false,
  previewMode: "corners",
};

export const STRAIGHTEN_ASPECT_PRESETS: Array<{
  id: StraightenAspectPreset;
  label: string;
  ratio: number | null; // width / height when landscape or fixed
  autoOrient: boolean;
}> = [
  { id: "auto", label: "Auto", ratio: null, autoOrient: true },
  { id: "a4", label: "A4", ratio: 297 / 210, autoOrient: true },
  { id: "letter", label: "Letter", ratio: 11 / 8.5, autoOrient: true },
  { id: "id", label: "ID Card", ratio: 85.6 / 53.98, autoOrient: true },
  { id: "1:1", label: "1:1", ratio: 1, autoOrient: false },
  { id: "4:3", label: "4:3", ratio: 4 / 3, autoOrient: false },
  { id: "16:9", label: "16:9", ratio: 16 / 9, autoOrient: false },
  { id: "9:16", label: "9:16", ratio: 9 / 16, autoOrient: false },
];

/** Desktop WebView2 safe caps with explicit byte-budget enforcement. */
export const MAX_STRAIGHTEN_SIDE = 8192;
export const MAX_STRAIGHTEN_PIXELS = 48_000_000;
export const MAX_STRAIGHTEN_PEAK_BYTES = 640 * 1024 * 1024;

export interface StraightenSizeResult {
  /** Final output width (after outputRotation swap if 90/270). */
  width: number;
  /** Final output height (after outputRotation swap if 90/270). */
  height: number;
  /** Unrotated rectified width before 90/270 swap. */
  rectifiedWidth: number;
  /** Unrotated rectified height before 90/270 swap. */
  rectifiedHeight: number;
  effectiveUpscale: number;
  capped: boolean;
  estimatedPeakMb: number;
}

export interface DetectedQuadResult {
  corners: QuadCorners;
  confidence: number; // 0..1
}

export function clampQuadPoint(pt: QuadPoint): QuadPoint {
  return {
    x: Number.isFinite(pt.x) ? Math.max(0, Math.min(1, pt.x)) : 0.5,
    y: Number.isFinite(pt.y) ? Math.max(0, Math.min(1, pt.y)) : 0.5,
  };
}

/**
 * Sorts 4 arbitrary points into canonical [TL, TR, BR, BL] order.
 * Call ONLY on auto-detect / initial setup — never during manual corner drags,
 * so handle labels stay locked under the user's cursor.
 */
export function orderQuadCorners(points: readonly QuadPoint[]): QuadCorners {
  if (points.length !== 4) {
    return DEFAULT_INSET_QUAD.map((p) => ({ ...p })) as QuadCorners;
  }
  const clamped = points.map(clampQuadPoint);
  // Sort by angle around centroid (clockwise in screen coords where Y grows downward)
  const cx = clamped.reduce((s, p) => s + p.x, 0) / 4;
  const cy = clamped.reduce((s, p) => s + p.y, 0) / 4;
  const cw = [...clamped].sort(
    (a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx),
  );
  // Rotate cyclic order so top-left (smallest x + y) is index 0
  let tlIdx = 0;
  let bestSum = Infinity;
  for (let i = 0; i < 4; i++) {
    const s = cw[i].x + cw[i].y;
    if (s < bestSum) {
      bestSum = s;
      tlIdx = i;
    }
  }
  return [
    cw[tlIdx],
    cw[(tlIdx + 1) % 4],
    cw[(tlIdx + 2) % 4],
    cw[(tlIdx + 3) % 4],
  ];
}

function cross2D(a: QuadPoint, b: QuadPoint, c: QuadPoint): number {
  return (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
}

/**
 * Signed polygon area in normalized coordinates (positive for clockwise in screen space).
 */
export function quadArea(quad: readonly QuadPoint[]): number {
  if (quad.length !== 4) return 0;
  let sum = 0;
  for (let i = 0; i < 4; i++) {
    const p1 = quad[i];
    const p2 = quad[(i + 1) % 4];
    sum += p1.x * p2.y - p2.x * p1.y;
  }
  return sum * 0.5;
}

/**
 * Returns true when the 4 corners form a strictly convex, non-self-intersecting
 * quadrilateral with meaningful area.
 */
export function isConvexQuad(quad: readonly QuadPoint[], minArea = 0.002): boolean {
  if (quad.length !== 4) return false;
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const c = cross2D(quad[i], quad[(i + 1) % 4], quad[(i + 2) % 4]);
    if (Math.abs(c) < 1e-7) return false;
    const s = c > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return Math.abs(quadArea(quad)) >= minArea;
}

export function estimatePeakMemoryBytes(
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
  hasSharpen: boolean,
): number {
  const srcBytes = srcW * srcH * 4;
  const dstBytes = dstW * dstH * 4;
  // Luminance-only 1-byte/px scratch buffer (+ tiny working margin)
  const scratchBytes = hasSharpen ? dstW * dstH * 2 : 0;
  return srcBytes + dstBytes + scratchBytes;
}

export function computeStraightenSize(
  srcW: number,
  srcH: number,
  corners: QuadCorners,
  options: {
    aspectPreset: StraightenAspectPreset;
    upscale: StraightenUpscale;
    outputRotation: StraightenOutputRotation;
    hasSharpen?: boolean;
    maxSide?: number;
    maxPixels?: number;
    maxPeakBytes?: number;
  },
): StraightenSizeResult {
  const safeSrcW = Math.max(1, srcW);
  const safeSrcH = Math.max(1, srcH);
  const maxSide = options.maxSide ?? MAX_STRAIGHTEN_SIDE;
  const maxPixels = options.maxPixels ?? MAX_STRAIGHTEN_PIXELS;
  const maxPeakBytes = options.maxPeakBytes ?? MAX_STRAIGHTEN_PEAK_BYTES;
  const hasSharpen = Boolean(options.hasSharpen);

  const px = (p: QuadPoint) => ({ x: p.x * safeSrcW, y: p.y * safeSrcH });
  const [tl, tr, br, bl] = corners.map(px);
  const dist = (a: QuadPoint, b: QuadPoint) => Math.hypot(b.x - a.x, b.y - a.y);

  // Use Math.max of opposite edges so the nearer edge never loses real detail
  const estW = Math.max(16, Math.max(dist(tl, tr), dist(bl, br)));
  const estH = Math.max(16, Math.max(dist(tl, bl), dist(tr, br)));

  let rectW = estW;
  let rectH = estH;

  const preset = STRAIGHTEN_ASPECT_PRESETS.find((p) => p.id === options.aspectPreset);
  if (preset && preset.ratio !== null) {
    let targetRatio = preset.ratio;
    if (preset.autoOrient && estH > estW && targetRatio > 1) {
      targetRatio = 1 / targetRatio;
    }
    // Non-downsampling enclosing dimensions so neither axis loses source detail
    if (estW / estH > targetRatio) {
      rectW = estW;
      rectH = estW / targetRatio;
    } else {
      rectH = estH;
      rectW = estH * targetRatio;
    }
  }

  const requestedUpscale = options.upscale;
  let targetW = rectW * requestedUpscale;
  let targetH = rectH * requestedUpscale;
  let capped = false;
  let scaleCap = 1;

  const sideLimit = Math.min(maxSide / Math.max(1, targetW), maxSide / Math.max(1, targetH));
  if (sideLimit < scaleCap) {
    scaleCap = sideLimit;
    capped = true;
  }

  const pxLimit = Math.sqrt(maxPixels / Math.max(1, targetW * targetH));
  if (pxLimit < scaleCap) {
    scaleCap = pxLimit;
    capped = true;
  }

  const srcBytes = safeSrcW * safeSrcH * 4;
  const bytesPerDstPx = hasSharpen ? 6 : 4;
  const budgetForDst = Math.max(16 * 16 * bytesPerDstPx, maxPeakBytes - srcBytes);
  const maxDstPixelsByMem = budgetForDst / bytesPerDstPx;
  const memLimit = Math.sqrt(maxDstPixelsByMem / Math.max(1, targetW * targetH));
  if (memLimit < scaleCap) {
    scaleCap = memLimit;
    capped = true;
  }

  const finalRectW = Math.max(16, Math.round(targetW * scaleCap));
  const finalRectH = Math.max(16, Math.round(targetH * scaleCap));
  const swap = options.outputRotation === 90 || options.outputRotation === 270;
  const width = swap ? finalRectH : finalRectW;
  const height = swap ? finalRectW : finalRectH;
  const effectiveUpscale = Math.round(requestedUpscale * scaleCap * 100) / 100;
  const estimatedPeakBytes = estimatePeakMemoryBytes(
    safeSrcW,
    safeSrcH,
    width,
    height,
    hasSharpen,
  );

  return {
    width,
    height,
    rectifiedWidth: finalRectW,
    rectifiedHeight: finalRectH,
    effectiveUpscale,
    capped,
    estimatedPeakMb: Math.round((estimatedPeakBytes / (1024 * 1024)) * 10) / 10,
  };
}

/**
 * Solves the 3x3 projective homography mapping destination coords (dst)
 * to source coords (src) using Gaussian elimination with partial pivoting.
 * Returns [h00, h01, h02, h10, h11, h12, h20, h21, 1].
 */
export function solveHomography(
  src: readonly [QuadPoint, QuadPoint, QuadPoint, QuadPoint],
  dst: readonly [QuadPoint, QuadPoint, QuadPoint, QuadPoint],
): Float64Array | null {
  // 8x9 augmented matrix for unknowns h0..h7 (h8 = 1)
  const a: number[][] = [];
  for (let i = 0; i < 4; i++) {
    const x = dst[i].x;
    const y = dst[i].y;
    const u = src[i].x;
    const v = src[i].y;
    a.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    a.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }

  for (let col = 0; col < 8; col++) {
    let pivotRow = col;
    let pivotAbs = Math.abs(a[col][col]);
    for (let r = col + 1; r < 8; r++) {
      const val = Math.abs(a[r][col]);
      if (val > pivotAbs) {
        pivotAbs = val;
        pivotRow = r;
      }
    }
    if (pivotAbs < 1e-12) return null;
    if (pivotRow !== col) {
      const tmp = a[col];
      a[col] = a[pivotRow];
      a[pivotRow] = tmp;
    }
    const pivot = a[col][col];
    for (let c = col; c <= 8; c++) a[col][c] /= pivot;
    for (let r = 0; r < 8; r++) {
      if (r === col) continue;
      const factor = a[r][col];
      if (factor === 0) continue;
      for (let c = col; c <= 8; c++) a[r][c] -= factor * a[col][c];
    }
  }

  return Float64Array.from([
    a[0][8], a[1][8], a[2][8],
    a[3][8], a[4][8], a[5][8],
    a[6][8], a[7][8], 1,
  ]);
}

function catmullRomWeight(t: number): number {
  const x = Math.abs(t);
  if (x <= 1) return (1.5 * x - 2.5) * x * x + 1;
  if (x < 2) return ((-0.5 * x + 2.5) * x - 4) * x + 2;
  return 0;
}

function sinc(x: number): number {
  if (Math.abs(x) < 1e-8) return 1;
  const px = Math.PI * x;
  return Math.sin(px) / px;
}

function lanczos3Weight(t: number): number {
  const x = Math.abs(t);
  if (x >= 3) return 0;
  return sinc(x) * sinc(x / 3);
}

function clampInt(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function clampByte(v: number): number {
  return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
}

/**
 * Single-pass perspective warp with lossless baked outputRotation (0/90/180/270),
 * Catmull-Rom bicubic (4x4) or Lanczos-3 (6x6) high-order resampling.
 */
export function warpPerspectiveRgba(
  srcRgba: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  corners: QuadCorners,
  dstW: number,
  dstH: number,
  sampler: WarpSampler = "bicubic",
  outputRotation: StraightenOutputRotation = 0,
): Uint8ClampedArray {
  const safeDstW = Math.max(1, Math.round(dstW));
  const safeDstH = Math.max(1, Math.round(dstH));
  const out = new Uint8ClampedArray(safeDstW * safeDstH * 4);

  // Source corners in pixel space (aligned with pixel edges)
  const srcBase: [QuadPoint, QuadPoint, QuadPoint, QuadPoint] = [
    { x: corners[0].x * (srcW - 1), y: corners[0].y * (srcH - 1) },
    { x: corners[1].x * (srcW - 1), y: corners[1].y * (srcH - 1) },
    { x: corners[2].x * (srcW - 1), y: corners[2].y * (srcH - 1) },
    { x: corners[3].x * (srcW - 1), y: corners[3].y * (srcH - 1) },
  ];

  // Bake lossless 90/180/270 CW rotation directly into dst->src mapping (zero extra copy!)
  const shift =
    outputRotation === 90 ? 3 : outputRotation === 180 ? 2 : outputRotation === 270 ? 1 : 0;
  const srcPts: [QuadPoint, QuadPoint, QuadPoint, QuadPoint] = [
    srcBase[shift % 4],
    srcBase[(shift + 1) % 4],
    srcBase[(shift + 2) % 4],
    srcBase[(shift + 3) % 4],
  ];

  const dstPts: [QuadPoint, QuadPoint, QuadPoint, QuadPoint] = [
    { x: 0, y: 0 },
    { x: safeDstW - 1, y: 0 },
    { x: safeDstW - 1, y: safeDstH - 1 },
    { x: 0, y: safeDstH - 1 },
  ];

  const h = solveHomography(srcPts, dstPts);
  if (!h) return out;

  const h0 = h[0], h1 = h[1], h2 = h[2];
  const h3 = h[3], h4 = h[4], h5 = h[5];
  const h6 = h[6], h7 = h[7];

  const maxX = srcW - 1;
  const maxY = srcH - 1;
  const radius = sampler === "lanczos3" ? 3 : 2;
  const kSize = radius * 2;
  const wx = new Float64Array(kSize);
  const wy = new Float64Array(kSize);
  const weightFn = sampler === "lanczos3" ? lanczos3Weight : catmullRomWeight;

  let outIdx = 0;
  for (let y = 0; y < safeDstH; y++) {
    const numX0 = h1 * y + h2;
    const numY0 = h4 * y + h5;
    const den0 = h7 * y + 1;
    for (let x = 0; x < safeDstW; x++) {
      const den = h6 * x + den0;
      const sx = (h0 * x + numX0) / den;
      const sy = (h3 * x + numY0) / den;

      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const fx = sx - x0;
      const fy = sy - y0;

      // Exact normalized separable kernel weights so flat areas never shift brightness
      let sumWx = 0;
      let sumWy = 0;
      for (let i = 0; i < kSize; i++) {
        const k = i - (radius - 1);
        const wxi = weightFn(fx - k);
        const wyi = weightFn(fy - k);
        wx[i] = wxi;
        wy[i] = wyi;
        sumWx += wxi;
        sumWy += wyi;
      }
      const invWx = sumWx !== 0 ? 1 / sumWx : 1;
      const invWy = sumWy !== 0 ? 1 / sumWy : 1;

      let r = 0, g = 0, b = 0, a = 0;
      for (let j = 0; j < kSize; j++) {
        const py = clampInt(y0 + j - (radius - 1), 0, maxY);
        const rowOff = py * srcW;
        const wyj = wy[j] * invWy;
        let rr = 0, gg = 0, bb = 0, aa = 0;
        for (let i = 0; i < kSize; i++) {
          const px = clampInt(x0 + i - (radius - 1), 0, maxX);
          const idx = (rowOff + px) << 2;
          const wxi = wx[i] * invWx;
          rr += srcRgba[idx] * wxi;
          gg += srcRgba[idx + 1] * wxi;
          bb += srcRgba[idx + 2] * wxi;
          aa += srcRgba[idx + 3] * wxi;
        }
        r += rr * wyj;
        g += gg * wyj;
        b += bb * wyj;
        a += aa * wyj;
      }

      out[outIdx] = clampByte(r);
      out[outIdx + 1] = clampByte(g);
      out[outIdx + 2] = clampByte(b);
      out[outIdx + 3] = clampByte(a);
      outIdx += 4;
    }
  }

  return out;
}

/**
 * In-place luminance-only Unsharp Mask using 1-byte/px scratch buffers
 * (4x lower RAM than cloning RGBA, zero color-fringe noise).
 */
export function applyUnsharpMaskInPlace(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  amountPct: number,
): void {
  const amount = Math.max(0, Math.min(100, amountPct)) / 50; // 0..2.0 gain
  if (amount <= 0.001 || w < 3 || h < 3) return;

  const total = w * h;
  const lum = new Uint8Array(total);
  const tmp = new Uint8Array(total);

  for (let i = 0; i < total; i++) {
    const p = i << 2;
    lum[i] = Math.round(rgba[p] * 0.299 + rgba[p + 1] * 0.587 + rgba[p + 2] * 0.114);
  }

  // Separable [1, 4, 6, 4, 1] / 16 Gaussian blur (~1.2px sigma)
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const xm2 = x >= 2 ? x - 2 : 0;
      const xm1 = x >= 1 ? x - 1 : 0;
      const xp1 = x + 1 < w ? x + 1 : w - 1;
      const xp2 = x + 2 < w ? x + 2 : w - 1;
      tmp[row + x] =
        (lum[row + xm2] +
          (lum[row + xm1] << 2) +
          lum[row + x] * 6 +
          (lum[row + xp1] << 2) +
          lum[row + xp2] +
          8) >>
        4;
    }
  }

  for (let y = 0; y < h; y++) {
    const ym2 = (y >= 2 ? y - 2 : 0) * w;
    const ym1 = (y >= 1 ? y - 1 : 0) * w;
    const y0 = y * w;
    const yp1 = (y + 1 < h ? y + 1 : h - 1) * w;
    const yp2 = (y + 2 < h ? y + 2 : h - 1) * w;
    for (let x = 0; x < w; x++) {
      const idx = y0 + x;
      const blur =
        (tmp[ym2 + x] +
          (tmp[ym1 + x] << 2) +
          tmp[idx] * 6 +
          (tmp[yp1 + x] << 2) +
          tmp[yp2 + x] +
          8) >>
        4;
      const diff = (lum[idx] - blur) * amount;
      if (Math.abs(diff) < 0.4) continue;
      const p = idx << 2;
      rgba[p] = clampByte(rgba[p] + diff);
      rgba[p + 1] = clampByte(rgba[p + 1] + diff);
      rgba[p + 2] = clampByte(rgba[p + 2] + diff);
    }
  }
}

/**
 * Lightweight zero-dependency quadrilateral detector (Sobel edge + convex hull
 * + Douglas-Peucker + scoring). Returns null if no reliable quad is found.
 */
export function detectDocumentQuad(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): DetectedQuadResult | null {
  const w = Math.floor(width);
  const h = Math.floor(height);
  if (w < 24 || h < 24) return null;

  const total = w * h;
  const gray = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const p = i << 2;
    gray[i] = rgba[p] * 0.299 + rgba[p + 1] * 0.587 + rgba[p + 2] * 0.114;
  }

  // 3x3 Gaussian smooth to suppress fabric/desk texture noise
  const smooth = new Float32Array(total);
  for (let y = 1; y < h - 1; y++) {
    const r = y * w;
    for (let x = 1; x < w - 1; x++) {
      smooth[r + x] =
        (gray[r - w + x - 1] +
          2 * gray[r - w + x] +
          gray[r - w + x + 1] +
          2 * gray[r + x - 1] +
          4 * gray[r + x] +
          2 * gray[r + x + 1] +
          gray[r + w + x - 1] +
          2 * gray[r + w + x] +
          gray[r + w + x + 1]) /
        16;
    }
  }

  // Sobel gradient magnitude
  const mag = new Float32Array(total);
  const hist = new Uint32Array(256);
  let maxMag = 1;
  for (let y = 1; y < h - 1; y++) {
    const r = y * w;
    for (let x = 1; x < w - 1; x++) {
      const gx =
        -smooth[r - w + x - 1] + smooth[r - w + x + 1] -
        2 * smooth[r + x - 1] + 2 * smooth[r + x + 1] -
        smooth[r + w + x - 1] + smooth[r + w + x + 1];
      const gy =
        -smooth[r - w + x - 1] - 2 * smooth[r - w + x] - smooth[r - w + x + 1] +
        smooth[r + w + x - 1] + 2 * smooth[r + w + x] + smooth[r + w + x + 1];
      const m = Math.hypot(gx, gy);
      mag[r + x] = m;
      if (m > maxMag) maxMag = m;
    }
  }
  for (let i = 0; i < total; i++) {
    const bin = Math.min(255, Math.floor((mag[i] / maxMag) * 255));
    hist[bin]++;
  }

  // Keep top ~8% strongest gradient pixels as edge mask (robust across lighting)
  const targetEdges = Math.floor(total * 0.08);
  let acc = 0;
  let thrBin = 40;
  for (let b = 255; b >= 12; b--) {
    acc += hist[b];
    if (acc >= targetEdges) {
      thrBin = b;
      break;
    }
  }
  const threshold = Math.max(maxMag * 0.14, (thrBin / 255) * maxMag);

  // Collect strong edge points excluding outer 2px border
  const edges = new Uint8Array(total);
  for (let y = 2; y < h - 2; y++) {
    const r = y * w;
    for (let x = 2; x < w - 2; x++) {
      if (mag[r + x] >= threshold) {
        edges[r + x] = 1;
      }
    }
  }

  // Find connected components (4/8-neighborhood) and score the best outer convex quad
  const visited = new Uint8Array(total);
  const stack = new Int32Array(total);
  let bestQuad: DetectedQuadResult | null = null;

  for (let sy = 2; sy < h - 2; sy++) {
    for (let sx = 2; sx < w - 2; sx++) {
      const startIdx = sy * w + sx;
      if (!edges[startIdx] || visited[startIdx]) continue;

      let sp = 0;
      stack[sp++] = startIdx;
      visited[startIdx] = 1;
      const pts: Array<{ x: number; y: number }> = [];
      let minX = sx, maxX = sx, minY = sy, maxY = sy;

      while (sp > 0) {
        const idx = stack[--sp];
        const cx = idx % w;
        const cy = (idx - cx) / w;
        if (pts.length < 4096) pts.push({ x: cx, y: cy });
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        for (let dy = -2; dy <= 2; dy++) {
          const ny = cy + dy;
          if (ny < 2 || ny >= h - 2) continue;
          const nr = ny * w;
          for (let dx = -2; dx <= 2; dx++) {
            const nx = cx + dx;
            if (nx < 2 || nx >= w - 2) continue;
            const nIdx = nr + nx;
            if (edges[nIdx] && !visited[nIdx]) {
              visited[nIdx] = 1;
              stack[sp++] = nIdx;
            }
          }
        }
      }

      const bboxAreaFrac = ((maxX - minX) * (maxY - minY)) / total;
      if (pts.length < 35 || bboxAreaFrac < 0.08 || bboxAreaFrac > 0.98) continue;

      const hull = convexHull(pts);
      if (hull.length < 4) continue;
      const quadPx = simplifyHullToQuad(hull);
      if (!quadPx) continue;

      const quadNorm = orderQuadCorners(
        quadPx.map((p) => ({ x: p.x / (w - 1), y: p.y / (h - 1) })),
      );
      if (!isConvexQuad(quadNorm, 0.08)) continue;
      const areaFrac = Math.abs(quadArea(quadNorm));
      if (areaFrac > 0.95) continue;

      // Angle sanity: corners should be roughly 35°..145°
      let anglesOk = true;
      for (let i = 0; i < 4; i++) {
        const prev = quadPx[(i + 3) % 4];
        const curr = quadPx[i];
        const next = quadPx[(i + 1) % 4];
        const v1x = prev.x - curr.x, v1y = prev.y - curr.y;
        const v2x = next.x - curr.x, v2y = next.y - curr.y;
        const d1 = Math.hypot(v1x, v1y);
        const d2 = Math.hypot(v2x, v2y);
        if (d1 < 8 || d2 < 8) {
          anglesOk = false;
          break;
        }
        const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (d1 * d2)));
        const deg = (Math.acos(cos) * 180) / Math.PI;
        if (deg < 35 || deg > 145) {
          anglesOk = false;
          break;
        }
      }
      if (!anglesOk) continue;

      // Measure fraction of perimeter supported by strong edges
      let hit = 0;
      let samples = 0;
      for (let i = 0; i < 4; i++) {
        const p1 = quadPx[i];
        const p2 = quadPx[(i + 1) % 4];
        const steps = 28;
        for (let s = 0; s <= steps; s++) {
          const t = s / steps;
          const x = Math.round(p1.x + (p2.x - p1.x) * t);
          const y = Math.round(p1.y + (p2.y - p1.y) * t);
          samples++;
          let found = false;
          for (let dy = -3; dy <= 3 && !found; dy++) {
            const ny = y + dy;
            if (ny < 0 || ny >= h) continue;
            for (let dx = -3; dx <= 3; dx++) {
              const nx = x + dx;
              if (nx < 0 || nx >= w) continue;
              if (edges[ny * w + nx]) {
                found = true;
                break;
              }
            }
          }
          if (found) hit++;
        }
      }
      const edgeSupport = samples > 0 ? hit / samples : 0;
      if (edgeSupport < 0.35) continue;

      const score = edgeSupport * 0.55 + areaFrac * 0.45;
      if (!bestQuad || score > bestQuad.confidence) {
        bestQuad = { corners: quadNorm, confidence: Math.min(1, score) };
      }
    }
  }

  return bestQuad;
}

function convexHull(pts: Array<{ x: number; y: number }>): Array<{ x: number; y: number }> {
  const sorted = [...pts].sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
  if (sorted.length <= 2) return sorted;
  const cross = (o: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  const lower: Array<{ x: number; y: number }> = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Array<{ x: number; y: number }> = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/**
 * Simplifies a convex hull polygon down to its 4 most significant corner vertices
 * (greedy removal of the vertex with the smallest triangle area contribution).
 */
function simplifyHullToQuad(
  hull: Array<{ x: number; y: number }>,
): [QuadPoint, QuadPoint, QuadPoint, QuadPoint] | null {
  if (hull.length < 4) return null;
  const work = [...hull];
  while (work.length > 4) {
    let removeIdx = 0;
    let minTri = Infinity;
    const n = work.length;
    for (let i = 0; i < n; i++) {
      const a = work[(i + n - 1) % n];
      const b = work[i];
      const c = work[(i + 1) % n];
      const triArea = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
      if (triArea < minTri) {
        minTri = triArea;
        removeIdx = i;
      }
    }
    work.splice(removeIdx, 1);
  }
  return [work[0], work[1], work[2], work[3]];
}
