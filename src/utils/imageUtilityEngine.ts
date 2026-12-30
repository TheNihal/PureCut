import {
  BatchImageAction,
  computeCropResizePlan,
  computeEnergyGrid,
  computePrintSheetLayout,
  computeSmartCropRect,
  getImageUtilityMimeType,
  getImageUtilityQualityValue,
  getPassportDimensionsMm,
  ImageUtilityItem,
  ImageUtilityOutputFormat,
  ImageUtilityQuality,
  ImageUtilityState,
  mmToPixels,
  NormalizedCropRect,
  PassportConfig,
  PRINT_PAPER_PRESETS,
  PrintSheetConfig,
  ResizeConfig,
  SmartCropAspect,
} from "./imageUtility";
import {
  buildPolygonPath2D,
  computePolygonBoundsPx,
  PolygonConfig,
} from "./polygonCrop";
import { StraightenConfig } from "./perspectiveWarp";
import { renderStraightenedBlob } from "./perspectiveWarpClient";

function splitFileName(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return { stem: name, ext: "" };
  return {
    stem: name.slice(0, dot),
    ext: name.slice(dot + 1).toLowerCase(),
  };
}

export async function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not decode image file."));
    img.src = src;
  });
}

export async function probeImageUtilityFile(file: File): Promise<ImageUtilityItem> {
  const previewUrl = URL.createObjectURL(file);
  const { stem, ext } = splitFileName(file.name);
  try {
    const img = await loadImageElement(previewUrl);
    return {
      id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      file,
      name: file.name,
      stem,
      ext,
      sizeBytes: file.size,
      width: img.naturalWidth || 1,
      height: img.naturalHeight || 1,
      previewUrl,
      status: "ready",
    };
  } catch (err) {
    URL.revokeObjectURL(previewUrl);
    throw err;
  }
}

function releaseCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
}

export async function analyzeImageSmartCrop(
  previewUrl: string,
  srcW: number,
  srcH: number,
  aspect: SmartCropAspect,
  paddingPct: number,
  transform?: { rotation: 0 | 90 | 180 | 270; flipH: boolean; flipV: boolean },
): Promise<{ crop: NormalizedCropRect; energyGrid: Float32Array; gridW: number; gridH: number }> {
  const img = await loadImageElement(previewUrl);
  const rotation = transform?.rotation ?? 0;
  const flipH = transform?.flipH ?? false;
  const flipV = transform?.flipV ?? false;
  const rotated = rotation === 90 || rotation === 270;
  const effW = Math.max(1, rotated ? (img.naturalHeight || srcH) : (img.naturalWidth || srcW));
  const effH = Math.max(1, rotated ? (img.naturalWidth || srcW) : (img.naturalHeight || srcH));
  const sampleMax = 240;
  const scale = Math.min(1, sampleMax / Math.max(effW, effH));
  const sw = Math.max(16, Math.round(effW * scale));
  const sh = Math.max(16, Math.round(effH * scale));

  const canvas = document.createElement("canvas");
  canvas.width = sw;
  canvas.height = sh;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    return {
      crop: { x: 0, y: 0, w: 1, h: 1 },
      energyGrid: new Float32Array(24 * 24),
      gridW: 24,
      gridH: 24,
    };
  }
  try {
    ctx.save();
    ctx.translate(sw / 2, sh / 2);
    if (rotation !== 0) {
      ctx.rotate((rotation * Math.PI) / 180);
    }
    if (flipH || flipV) {
      ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
    }
    const drawW = rotated ? sh : sw;
    const drawH = rotated ? sw : sh;
    ctx.drawImage(img, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();

    const pixels = ctx.getImageData(0, 0, sw, sh).data;
    const gridW = 24;
    const gridH = 24;
    const energyGrid = computeEnergyGrid(pixels, sw, sh, gridW, gridH);
    const crop = computeSmartCropRect(
      energyGrid,
      gridW,
      gridH,
      effW,
      effH,
      aspect,
      paddingPct,
    );
    return { crop, energyGrid, gridW, gridH };
  } finally {
    releaseCanvas(canvas);
  }
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  format: ImageUtilityOutputFormat,
  quality: ImageUtilityQuality,
): Promise<Blob> {
  const mime = getImageUtilityMimeType(format);
  const q = format === "png" ? undefined : getImageUtilityQualityValue(quality);
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) reject(new Error("Canvas export returned empty image."));
        else resolve(blob);
      },
      mime,
      q,
    );
  });
}

function drawTransformedSource(
  img: HTMLImageElement,
  rotation: 0 | 90 | 180 | 270,
  flipH: boolean,
  flipV: boolean,
): HTMLCanvasElement {
  const w = img.naturalWidth || 1;
  const h = img.naturalHeight || 1;
  const rotated = rotation === 90 || rotation === 270;
  const canvas = document.createElement("canvas");
  canvas.width = rotated ? h : w;
  canvas.height = rotated ? w : h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
  ctx.drawImage(img, -w / 2, -h / 2, w, h);
  return canvas;
}

export async function renderCropBlob(
  item: ImageUtilityItem,
  crop: NormalizedCropRect,
  format: ImageUtilityOutputFormat,
  quality: ImageUtilityQuality,
): Promise<Blob> {
  const img = await loadImageElement(item.previewUrl);
  const sw = img.naturalWidth || item.width;
  const sh = img.naturalHeight || item.height;
  const sx = Math.round(crop.x * sw);
  const sy = Math.round(crop.y * sh);
  const cw = Math.max(1, Math.round(crop.w * sw));
  const ch = Math.max(1, Math.round(crop.h * sh));

  const canvas = document.createElement("canvas");
  canvas.width = cw;
  canvas.height = ch;
  try {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas context unavailable.");
    if (format === "jpg") {
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(0, 0, cw, ch);
    }
    ctx.drawImage(img, sx, sy, cw, ch, 0, 0, cw, ch);
    return await canvasToBlob(canvas, format, quality);
  } finally {
    releaseCanvas(canvas);
  }
}

export async function renderResizeBlob(
  item: ImageUtilityItem,
  resize: ResizeConfig,
  format: ImageUtilityOutputFormat,
  quality: ImageUtilityQuality,
): Promise<Blob> {
  const img = await loadImageElement(item.previewUrl);
  const transformed = drawTransformedSource(
    img,
    resize.rotation,
    resize.flipH,
    resize.flipV,
  );
  const canvas = document.createElement("canvas");
  try {
    const plan = computeCropResizePlan(
      transformed.width,
      transformed.height,
      resize,
    );
    canvas.width = plan.outputWidth;
    canvas.height = plan.outputHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas context unavailable.");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    if (format === "jpg") {
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.drawImage(
      transformed,
      plan.srcX,
      plan.srcY,
      plan.srcW,
      plan.srcH,
      plan.dstX,
      plan.dstY,
      plan.dstW,
      plan.dstH,
    );
    return await canvasToBlob(canvas, format, quality);
  } finally {
    releaseCanvas(transformed);
    releaseCanvas(canvas);
  }
}

export async function renderPassportCanvas(
  item: ImageUtilityItem,
  passport: PassportConfig,
): Promise<HTMLCanvasElement> {
  const img = await loadImageElement(item.previewUrl);
  const { widthMm, heightMm } = getPassportDimensionsMm(passport);
  const outW = mmToPixels(widthMm, passport.dpi);
  const outH = mmToPixels(heightMm, passport.dpi);

  const canvas = document.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas context unavailable.");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  if (passport.background !== "original") {
    ctx.fillStyle = passport.background;
    ctx.fillRect(0, 0, outW, outH);
  } else {
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, outW, outH);
  }

  const sw = img.naturalWidth || item.width;
  const sh = img.naturalHeight || item.height;
  const coverScale = Math.max(outW / sw, outH / sh) * Math.max(1, passport.zoom);
  const drawW = sw * coverScale;
  const drawH = sh * coverScale;
  const dx = (outW - drawW) / 2 + passport.offsetX * outW;
  const dy = (outH - drawH) / 2 + passport.offsetY * outH;
  ctx.drawImage(img, dx, dy, drawW, drawH);
  return canvas;
}

export async function renderPassportBlob(
  item: ImageUtilityItem,
  passport: PassportConfig,
  format: ImageUtilityOutputFormat,
  quality: ImageUtilityQuality,
): Promise<Blob> {
  const canvas = await renderPassportCanvas(item, passport);
  try {
    return await canvasToBlob(canvas, format, quality);
  } finally {
    releaseCanvas(canvas);
  }
}

export async function renderPrintSheetBlob(
  item: ImageUtilityItem,
  passport: PassportConfig,
  sheet: PrintSheetConfig,
  format: ImageUtilityOutputFormat,
  quality: ImageUtilityQuality,
): Promise<Blob> {
  const paper =
    PRINT_PAPER_PRESETS.find((p) => p.id === sheet.paperId) ?? PRINT_PAPER_PRESETS[0];
  const { widthMm, heightMm } = getPassportDimensionsMm(passport);
  const layout = computePrintSheetLayout(
    paper.widthMm,
    paper.heightMm,
    widthMm,
    heightMm,
    sheet.dpi,
    sheet.marginMm,
    sheet.gapMm,
    sheet.copies,
  );
  const photoCanvas = await renderPassportCanvas(item, {
    ...passport,
    dpi: sheet.dpi,
  });

  const canvas = document.createElement("canvas");
  try {
    canvas.width = layout.paperWidthPx;
    canvas.height = layout.paperHeightPx;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas context unavailable.");
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    for (const p of layout.placements) {
      const x = mmToPixels(p.xMm, sheet.dpi);
      const y = mmToPixels(p.yMm, sheet.dpi);
      const w = mmToPixels(p.widthMm, sheet.dpi);
      const h = mmToPixels(p.heightMm, sheet.dpi);
      ctx.drawImage(photoCanvas, x, y, w, h);

      if (sheet.cutLines) {
        ctx.save();
        ctx.strokeStyle = "#94A3B8";
        ctx.lineWidth = Math.max(1, Math.round(sheet.dpi / 150));
        ctx.setLineDash([Math.max(4, sheet.dpi / 40), Math.max(4, sheet.dpi / 40)]);
        ctx.strokeRect(x, y, w, h);
        ctx.restore();
      }
    }

    return await canvasToBlob(canvas, format, quality);
  } finally {
    releaseCanvas(photoCanvas);
    releaseCanvas(canvas);
  }
}

export async function renderBatchItemBlob(
  item: ImageUtilityItem,
  action: BatchImageAction,
  state: ImageUtilityState,
): Promise<Blob> {
  if (action === "smart-crop") {
    const batchAspect =
      state.resize.aspect === "free" ? state.smartCrop.aspect : state.resize.aspect;
    const { crop } = await analyzeImageSmartCrop(
      item.previewUrl,
      item.width,
      item.height,
      batchAspect,
      state.resize.paddingPct,
      {
        rotation: state.resize.rotation,
        flipH: state.resize.flipH,
        flipV: state.resize.flipV,
      },
    );
    return renderResizeBlob(
      item,
      {
        ...state.resize,
        crop,
        outputOverride: false,
      },
      state.outputFormat,
      state.outputQuality,
    );
  }
  if (action === "passport") {
    return renderPassportBlob(
      item,
      state.passport,
      state.outputFormat,
      state.outputQuality,
    );
  }
  if (action === "square-pad") {
    const img = await loadImageElement(item.previewUrl);
    const side = Math.max(img.naturalWidth || 1, img.naturalHeight || 1);
    const canvas = document.createElement("canvas");
    canvas.width = side;
    canvas.height = side;
    try {
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas context unavailable.");
      ctx.fillStyle = state.passport.background === "original" ? "#FFFFFF" : state.passport.background;
      ctx.fillRect(0, 0, side, side);
      ctx.drawImage(
        img,
        (side - img.naturalWidth) / 2,
        (side - img.naturalHeight) / 2,
      );
      return await canvasToBlob(canvas, state.outputFormat, state.outputQuality);
    } finally {
      releaseCanvas(canvas);
    }
  }
  return renderResizeBlob(
    item,
    {
      ...state.resize,
      crop: { x: 0, y: 0, w: 1, h: 1 },
    },
    state.outputFormat,
    state.outputQuality,
  );
}

/**
 * Exports a closed Polygon Crop selection with everything outside the polygon
 * masked to true transparency using native Canvas Path2D clipping.
 */
export async function renderPolygonMaskBlob(
  item: ImageUtilityItem,
  polygon: PolygonConfig,
  format: ImageUtilityOutputFormat,
  quality: ImageUtilityQuality,
): Promise<Blob> {
  if (!polygon.closed || polygon.points.length < 3) {
    throw new Error("Close the polygon selection by clicking the blue start point first.");
  }

  const img = await loadImageElement(item.previewUrl);
  const sw = img.naturalWidth || item.width;
  const sh = img.naturalHeight || item.height;
  const bounds =
    polygon.exportBounds === "selection"
      ? computePolygonBoundsPx(polygon.points, sw, sh)
      : { x: 0, y: 0, width: sw, height: sh };

  const canvas = document.createElement("canvas");
  canvas.width = bounds.width;
  canvas.height = bounds.height;
  try {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas context unavailable.");

    // Ensure outside area starts fully transparent
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Shift normalized coordinates into output canvas space and clip straight segments only
    const shiftedPts = polygon.points.map((p) => ({
      x: (p.x * sw - bounds.x) / bounds.width,
      y: (p.y * sh - bounds.y) / bounds.height,
    }));
    const clipPath = buildPolygonPath2D(shiftedPts, canvas.width, canvas.height, true);
    ctx.save();
    ctx.clip(clipPath);
    ctx.drawImage(img, -bounds.x, -bounds.y, sw, sh);
    ctx.restore();

    // Preserve transparency: PNG or WebP only
    const safeFormat: ImageUtilityOutputFormat = format === "webp" ? "webp" : "png";
    return await canvasToBlob(canvas, safeFormat, quality);
  } finally {
    releaseCanvas(canvas);
  }
}

/**
 * Exports a perspective-straightened rectangle directly from the full-resolution
 * source image using a single-pass Transferable Web Worker warp (bicubic / lanczos3,
 * optional 1x / 1.5x / 2x upscale, optional sharpen, lossless baked 90° rotation).
 */
export async function renderStraightenBlob(
  item: ImageUtilityItem,
  config: StraightenConfig,
  format: ImageUtilityOutputFormat,
  quality: ImageUtilityQuality,
): Promise<Blob> {
  const mime = getImageUtilityMimeType(format);
  const q = format === "png" ? undefined : getImageUtilityQualityValue(quality);
  const { blob } = await renderStraightenedBlob(
    item.previewUrl,
    item.width,
    item.height,
    config,
    mime,
    q,
  );
  return blob;
}
