import { describe, expect, it } from "vitest";
import {
  clampNormalizedCrop,
  computeCropResizePlan,
  computeEnergyGrid,
  computePrintSheetLayout,
  computeResizePlan,
  computeSmartCropRect,
  fitCropRectToRatio,
  getEffectiveDimensions,
  mmToPixels,
  pxToMm,
  resizeCropRectByHandle,
} from "./imageUtility";

describe("imageUtility planners", () => {
  it("converts millimetres to pixels accurately at 300 and 600 DPI", () => {
    expect(mmToPixels(25.4, 300)).toBe(300);
    expect(mmToPixels(35, 300)).toBe(413);
    expect(mmToPixels(45, 300)).toBe(531);
    expect(mmToPixels(50.8, 600)).toBe(1200);
  });

  it("detects localized subject energy in computeEnergyGrid and centers smart crop on it", () => {
    const w = 40;
    const h = 40;
    const rgba = new Uint8ClampedArray(w * h * 4);
    // Flat dark background except a bright high-contrast subject block on the right side
    for (let y = 10; y < 30; y++) {
      for (let x = 26; x < 38; x++) {
        const idx = (y * w + x) * 4;
        const checker = (x + y) % 2 === 0 ? 250 : 20;
        rgba[idx] = checker;
        rgba[idx + 1] = checker;
        rgba[idx + 2] = 200;
        rgba[idx + 3] = 255;
      }
    }
    const grid = computeEnergyGrid(rgba, w, h, 16, 16);
    const crop = computeSmartCropRect(grid, 16, 16, 1600, 900, "1:1", 8);
    const centerX = crop.x + crop.w / 2;
    expect(centerX).toBeGreaterThan(0.55);
    expect(crop.x).toBeGreaterThanOrEqual(0);
    expect(crop.x + crop.w).toBeLessThanOrEqual(1.0001);
  });

  it("clamps normalized crop rects cleanly inside unit bounds", () => {
    const clamped = clampNormalizedCrop({ x: 0.9, y: -0.2, w: 0.5, h: 0.4 });
    expect(clamped.x).toBeCloseTo(0.5);
    expect(clamped.y).toBe(0);
    expect(clamped.w).toBe(0.5);
    expect(clamped.h).toBe(0.4);
  });

  it("computes resize contain, cover, and rotated dimensions accurately", () => {
    const contain = computeResizePlan(1920, 1080, 1000, 1000, "contain");
    expect(contain.outputWidth).toBe(1000);
    expect(contain.outputHeight).toBe(1000);
    expect(contain.dstW).toBe(1000);
    expect(contain.dstH).toBe(563);

    const cover = computeResizePlan(1920, 1080, 500, 500, "cover", 90);
    expect(cover.outputWidth).toBe(500);
    expect(cover.outputHeight).toBe(500);
    expect(cover.srcW).toBe(1080);
    expect(cover.srcH).toBe(1080);
  });

  it("packs maximum passport photos onto a 4x6 print sheet and honors requested copies", () => {
    const auto = computePrintSheetLayout(101.6, 152.4, 35, 45, 300, 4, 3, 0);
    expect(auto.maxCapacity).toBeGreaterThanOrEqual(6);
    expect(auto.count).toBe(auto.maxCapacity);
    expect(auto.placements).toHaveLength(auto.count);

    const capped = computePrintSheetLayout(101.6, 152.4, 35, 45, 300, 4, 3, 4);
    expect(capped.count).toBe(4);
    expect(capped.placements).toHaveLength(4);
  });

  it("converts pixels to mm accurately and swaps dimensions on 90/270 rotation", () => {
    expect(pxToMm(300, 300)).toBeCloseTo(25.4, 1);
    expect(pxToMm(1080, 300)).toBeCloseTo(91.4, 1);
    expect(pxToMm(1200, 600)).toBeCloseTo(50.8, 1);

    expect(getEffectiveDimensions(1920, 1080, 0)).toEqual({ width: 1920, height: 1080 });
    expect(getEffectiveDimensions(1920, 1080, 90)).toEqual({ width: 1080, height: 1920 });
    expect(getEffectiveDimensions(1920, 1080, 180)).toEqual({ width: 1920, height: 1080 });
    expect(getEffectiveDimensions(1920, 1080, 270)).toEqual({ width: 1080, height: 1920 });
  });

  it("fits crop rectangles to target ratios and clamps off-center focus cleanly", () => {
    const squareOnWide = fitCropRectToRatio(1920, 1080, 1);
    expect(squareOnWide.w * 1920).toBeCloseTo(1080, 0);
    expect(squareOnWide.h * 1080).toBeCloseTo(1080, 0);
    expect(squareOnWide.x).toBeGreaterThan(0);

    const rightClamped = fitCropRectToRatio(1920, 1080, 1, 0.99, 0.5);
    expect(rightClamped.x + rightClamped.w).toBeCloseTo(1, 4);
    expect(rightClamped.w * 1920).toBeCloseTo(1080, 0);

    const wideOnTall = fitCropRectToRatio(1080, 1920, 16 / 9);
    expect(wideOnTall.w * 1080).toBeCloseTo(1080, 0);
    expect(wideOnTall.h * 1920).toBeCloseTo(607.5, 0);
  });

  it("resizes crop rectangles from all 8 handles and move in free and locked-aspect modes", () => {
    const base = { x: 0.2, y: 0.2, w: 0.5, h: 0.5 };
    // Free resize on each edge
    const fromE = resizeCropRectByHandle(base, "e", 0.1, 0, 1000, 1000, null);
    expect(fromE.w).toBeCloseTo(0.6, 4);
    const fromW = resizeCropRectByHandle(base, "w", -0.1, 0, 1000, 1000, null);
    expect(fromW.x).toBeCloseTo(0.1, 4);
    expect(fromW.w).toBeCloseTo(0.6, 4);
    const fromN = resizeCropRectByHandle(base, "n", 0, -0.1, 1000, 1000, null);
    expect(fromN.y).toBeCloseTo(0.1, 4);
    const fromS = resizeCropRectByHandle(base, "s", 0, 0.1, 1000, 1000, null);
    expect(fromS.h).toBeCloseTo(0.6, 4);
    const fromSE = resizeCropRectByHandle(base, "se", 0.2, 0.1, 1000, 1000, null);
    expect(fromSE.w).toBeCloseTo(0.7, 4);
    expect(fromSE.h).toBeCloseTo(0.6, 4);
    const fromNW = resizeCropRectByHandle(base, "nw", -0.5, -0.5, 1000, 1000, null);
    expect(fromNW.x).toBeCloseTo(0, 4);
    expect(fromNW.y).toBeCloseTo(0, 4);

    // Move clamps inside unit bounds
    const moved = resizeCropRectByHandle(base, "move", 0.9, -0.8, 1000, 1000, null);
    expect(moved.x).toBeCloseTo(0.5, 4);
    expect(moved.y).toBeCloseTo(0, 4);

    // Locked 1:1 corner drag on 1920x1080 preserves exact pixel ratio
    const sqOrigin = fitCropRectToRatio(1920, 1080, 1);
    const sqResized = resizeCropRectByHandle(sqOrigin, "se", -0.15, 0, 1920, 1080, 1);
    expect(sqResized.w * 1920).toBeCloseTo(sqResized.h * 1080, 0);

    // Locked 1:1 edge drag adjusts perpendicular axis and stays inside bounds
    const sqEdge = resizeCropRectByHandle(sqOrigin, "n", 0, 0.2, 1920, 1080, 1);
    expect(sqEdge.w * 1920).toBeCloseTo(sqEdge.h * 1080, 0);
    expect(sqEdge.x).toBeGreaterThanOrEqual(0);
    expect(sqEdge.x + sqEdge.w).toBeLessThanOrEqual(1.0001);

    const sqEast = resizeCropRectByHandle(sqOrigin, "e", -0.1, 0, 1920, 1080, 1);
    expect(sqEast.w * 1920).toBeCloseTo(sqEast.h * 1080, 0);
    expect(sqEast.y).toBeGreaterThanOrEqual(0);
    expect(sqEast.y + sqEast.h).toBeLessThanOrEqual(1.0001);
  });

  it("computes unified crop-resize plans with and without outputOverride", () => {
    const crop = { x: 0.25, y: 0.25, w: 0.5, h: 0.5 };
    const autoPlan = computeCropResizePlan(2000, 1000, {
      crop,
      width: 1080,
      height: 1080,
      fitMode: "cover",
      outputOverride: false,
    });
    expect(autoPlan.outputWidth).toBe(1000);
    expect(autoPlan.outputHeight).toBe(500);
    expect(autoPlan.srcX).toBe(500);
    expect(autoPlan.srcY).toBe(250);

    const cover1080 = computeCropResizePlan(1920, 1080, {
      crop: fitCropRectToRatio(1920, 1080, 1),
      width: 1080,
      height: 1080,
      fitMode: "cover",
      outputOverride: true,
    });
    expect(cover1080.outputWidth).toBe(1080);
    expect(cover1080.outputHeight).toBe(1080);
    expect(cover1080.srcW).toBeCloseTo(1080, 0);
    expect(cover1080.srcH).toBeCloseTo(1080, 0);

    // Even if crop ratio differs from output ratio in cover mode, center-subcrop avoids distortion
    const safeCover = computeCropResizePlan(1920, 1080, {
      crop: { x: 0, y: 0, w: 1, h: 1 },
      width: 1080,
      height: 1080,
      fitMode: "cover",
      outputOverride: true,
    });
    expect(safeCover.srcW).toBeCloseTo(1080, 0);
    expect(safeCover.srcH).toBeCloseTo(1080, 0);

    const contain1080 = computeCropResizePlan(1920, 1080, {
      crop: { x: 0, y: 0, w: 1, h: 1 },
      width: 1080,
      height: 1080,
      fitMode: "contain",
      outputOverride: true,
    });
    expect(contain1080.outputWidth).toBe(1080);
    expect(contain1080.outputHeight).toBe(1080);
    expect(contain1080.dstW).toBe(1080);
    expect(contain1080.dstH).toBe(608);
    expect(contain1080.dstY).toBe(236);

    const stretch1080 = computeCropResizePlan(1920, 1080, {
      crop: { x: 0, y: 0, w: 1, h: 1 },
      width: 1080,
      height: 1080,
      fitMode: "stretch",
      outputOverride: true,
    });
    expect(stretch1080.dstW).toBe(1080);
    expect(stretch1080.dstH).toBe(1080);
    expect(stretch1080.srcW).toBe(1920);
    expect(stretch1080.srcH).toBe(1080);
  });
});
