import { describe, expect, it } from "vitest";
import {
  applyUnsharpMaskInPlace,
  computeStraightenSize,
  detectDocumentQuad,
  isConvexQuad,
  orderQuadCorners,
  QuadCorners,
  solveHomography,
  warpPerspectiveRgba,
} from "./perspectiveWarp";

describe("perspectiveWarp math & quality helpers", () => {
  it("orders scrambled quad corners into canonical TL, TR, BR, BL", () => {
    const ordered = orderQuadCorners([
      { x: 0.85, y: 0.9 }, // BR
      { x: 0.1, y: 0.8 }, // BL
      { x: 0.9, y: 0.15 }, // TR
      { x: 0.15, y: 0.1 }, // TL
    ]);
    expect(ordered[0]).toEqual({ x: 0.15, y: 0.1 });
    expect(ordered[1]).toEqual({ x: 0.9, y: 0.15 });
    expect(ordered[2]).toEqual({ x: 0.85, y: 0.9 });
    expect(ordered[3]).toEqual({ x: 0.1, y: 0.8 });
  });

  it("validates convex quads and rejects bowtie/concave/degenerate quads", () => {
    expect(
      isConvexQuad([
        { x: 0.1, y: 0.1 },
        { x: 0.9, y: 0.15 },
        { x: 0.85, y: 0.9 },
        { x: 0.15, y: 0.85 },
      ]),
    ).toBe(true);

    // Bowtie (swapped bottom corners)
    expect(
      isConvexQuad([
        { x: 0.1, y: 0.1 },
        { x: 0.9, y: 0.1 },
        { x: 0.1, y: 0.9 },
        { x: 0.9, y: 0.9 },
      ]),
    ).toBe(false);

    // Concave dart
    expect(
      isConvexQuad([
        { x: 0.1, y: 0.1 },
        { x: 0.9, y: 0.1 },
        { x: 0.4, y: 0.3 },
        { x: 0.1, y: 0.9 },
      ]),
    ).toBe(false);
  });

  it("solves inverse homography mapping all 4 dst corners back to src corners", () => {
    const src: QuadCorners = [
      { x: 120, y: 80 },
      { x: 880, y: 40 },
      { x: 960, y: 610 },
      { x: 60, y: 640 },
    ];
    const dst: QuadCorners = [
      { x: 0, y: 0 },
      { x: 799, y: 0 },
      { x: 799, y: 599 },
      { x: 0, y: 599 },
    ];
    const h = solveHomography(src, dst);
    expect(h).not.toBeNull();
    for (let i = 0; i < 4; i++) {
      const den = h![6] * dst[i].x + h![7] * dst[i].y + h![8];
      const u = (h![0] * dst[i].x + h![1] * dst[i].y + h![2]) / den;
      const v = (h![3] * dst[i].x + h![4] * dst[i].y + h![5]) / den;
      expect(u).toBeCloseTo(src[i].x, 4);
      expect(v).toBeCloseTo(src[i].y, 4);
    }
  });

  it("computes non-downsampling sizes, auto-orients A4, swaps on 90° rotation, and caps peak RAM", () => {
    const fullQuad: QuadCorners = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ];
    const base = computeStraightenSize(2000, 1000, fullQuad, {
      aspectPreset: "auto",
      upscale: 1,
      outputRotation: 0,
    });
    expect(base.width).toBe(2000);
    expect(base.height).toBe(1000);
    expect(base.capped).toBe(false);

    // 90° rotation swaps width & height without extra copy
    const rot90 = computeStraightenSize(2000, 1000, fullQuad, {
      aspectPreset: "auto",
      upscale: 1,
      outputRotation: 90,
    });
    expect(rot90.width).toBe(1000);
    expect(rot90.height).toBe(2000);

    // Forced 16:9 on a 1000x1000 square keeps height >= 1000 (non-downsampling!)
    const sq169 = computeStraightenSize(1000, 1000, fullQuad, {
      aspectPreset: "16:9",
      upscale: 1,
      outputRotation: 0,
    });
    expect(sq169.height).toBe(1000);
    expect(sq169.width).toBe(1778);

    // Auto-oriented A4 on portrait quad yields portrait ratio
    const a4Portrait = computeStraightenSize(1000, 1600, fullQuad, {
      aspectPreset: "a4",
      upscale: 1,
      outputRotation: 0,
    });
    expect(a4Portrait.height).toBeGreaterThan(a4Portrait.width);
    expect(a4Portrait.height / a4Portrait.width).toBeCloseTo(297 / 210, 2);

    // 2× upscale on huge 6000x4000 triggers safe cap cleanly
    const capped = computeStraightenSize(6000, 4000, fullQuad, {
      aspectPreset: "auto",
      upscale: 2,
      outputRotation: 0,
      hasSharpen: true,
    });
    expect(capped.capped).toBe(true);
    expect(capped.width).toBeLessThanOrEqual(8192);
    expect(capped.width * capped.height).toBeLessThanOrEqual(48_000_000);
    expect(capped.effectiveUpscale).toBeLessThan(2);
    expect(capped.estimatedPeakMb).toBeLessThanOrEqual(640);
  });

  it("warps a solid flat color with zero brightness drift for both bicubic and lanczos3", () => {
    const w = 40;
    const h = 40;
    const src = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      src[i * 4] = 123;
      src[i * 4 + 1] = 201;
      src[i * 4 + 2] = 77;
      src[i * 4 + 3] = 255;
    }
    const quad: QuadCorners = [
      { x: 0.1, y: 0.15 },
      { x: 0.9, y: 0.05 },
      { x: 0.85, y: 0.9 },
      { x: 0.15, y: 0.85 },
    ];
    for (const sampler of ["bicubic", "lanczos3"] as const) {
      const out = warpPerspectiveRgba(src, w, h, quad, 32, 24, sampler, 0);
      expect(out[0]).toBe(123);
      expect(out[1]).toBe(201);
      expect(out[2]).toBe(77);
      expect(out[3]).toBe(255);
    }
  });

  it("applies single-pass outputRotation=90 matching expected rotated corner colors", () => {
    const w = 40;
    const h = 40;
    const src = new Uint8ClampedArray(w * h * 4);
    // Left half red, right half blue
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        src[i] = x < w / 2 ? 255 : 0;
        src[i + 1] = 0;
        src[i + 2] = x < w / 2 ? 0 : 255;
        src[i + 3] = 255;
      }
    }
    const fullQuad: QuadCorners = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ];
    // Rotating 90° CW moves left-red edge to top-red edge
    const out = warpPerspectiveRgba(src, w, h, fullQuad, 24, 24, "bicubic", 90);
    const topMid = (2 * 24 + 12) * 4;
    const botMid = (21 * 24 + 12) * 4;
    expect(out[topMid]).toBeGreaterThan(200);
    expect(out[topMid + 2]).toBeLessThan(50);
    expect(out[botMid + 2]).toBeGreaterThan(200);
    expect(out[botMid]).toBeLessThan(50);
  });

  it("sharpens edge contrast via Unsharp Mask without shifting flat pixels", () => {
    const w = 16;
    const h = 16;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const v = x < 8 ? 80 : 180;
        const i = (y * w + x) * 4;
        rgba[i] = v;
        rgba[i + 1] = v;
        rgba[i + 2] = v;
        rgba[i + 3] = 255;
      }
    }
    const beforeLeftEdge = rgba[(8 * w + 7) * 4];
    const beforeRightEdge = rgba[(8 * w + 8) * 4];
    applyUnsharpMaskInPlace(rgba, w, h, 50);
    // Flat far-left pixel unchanged; edge pixels gain contrast
    expect(rgba[(8 * w + 0) * 4]).toBe(80);
    expect(rgba[(8 * w + 7) * 4]).toBeLessThan(beforeLeftEdge);
    expect(rgba[(8 * w + 8) * 4]).toBeGreaterThan(beforeRightEdge);
  });

  it("detects a high-contrast tilted white rectangle and returns null on uniform image", () => {
    const w = 200;
    const h = 150;
    const blank = new Uint8ClampedArray(w * h * 4).fill(120);
    expect(detectDocumentQuad(blank, w, h)).toBeNull();

    const scene = new Uint8ClampedArray(w * h * 4);
    const tl = { x: 40, y: 25 };
    const tr = { x: 162, y: 20 };
    const br = { x: 170, y: 122 };
    const bl = { x: 30, y: 128 };
    const inside = (x: number, y: number) => {
      const q = [tl, tr, br, bl];
      for (let i = 0; i < 4; i++) {
        const a = q[i];
        const b = q[(i + 1) % 4];
        if ((b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x) < 0) return false;
      }
      return true;
    };
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const v = inside(x, y) ? 235 : 35;
        const i = (y * w + x) * 4;
        scene[i] = v;
        scene[i + 1] = v;
        scene[i + 2] = v;
        scene[i + 3] = 255;
      }
    }
    const det = detectDocumentQuad(scene, w, h);
    expect(det).not.toBeNull();
    expect(det!.confidence).toBeGreaterThan(0.5);
    expect(det!.corners[0].x).toBeCloseTo(tl.x / (w - 1), 1);
    expect(det!.corners[0].y).toBeCloseTo(tl.y / (h - 1), 1);
    expect(det!.corners[2].x).toBeCloseTo(br.x / (w - 1), 1);
    expect(det!.corners[2].y).toBeCloseTo(br.y / (h - 1), 1);
  });
});
