import { describe, expect, it } from "vitest";
import {
  aspectRatioForPreset,
  buildTransformFilterChain,
  computePixelCropRect,
  DEFAULT_TRANSFORM_CONFIG,
  fitCropToAspect,
  getSnapshotFfmpegQualityArgs,
  hasActiveTransform,
  initialPreviewTimestamp,
  planBurstTimestamps,
  rotatedDimensions,
  rotateStep,
} from "./transformPlanner";

describe("transformPlanner", () => {
  it("rotates steps and swaps dimensions cleanly at 90 and 270 degrees", () => {
    expect(rotateStep(0, 90)).toBe(90);
    expect(rotateStep(0, -90)).toBe(270);
    expect(rotateStep(270, 90)).toBe(0);
    expect(rotateStep(90, 180)).toBe(270);

    expect(rotatedDimensions(1920, 1080, 0)).toEqual({ width: 1920, height: 1080 });
    expect(rotatedDimensions(1920, 1080, 90)).toEqual({ width: 1080, height: 1920 });
    expect(rotatedDimensions(1920, 1080, 180)).toEqual({ width: 1920, height: 1080 });
    expect(rotatedDimensions(1920, 1080, 270)).toEqual({ width: 1080, height: 1920 });
  });

  it("fits centered crop boxes to target aspect ratios", () => {
    const vertical = fitCropToAspect(aspectRatioForPreset("9:16"), 1920, 1080);
    expect(vertical.h).toBe(1);
    expect(vertical.w).toBeCloseTo((9 / 16) / (16 / 9), 3);
    expect(vertical.x).toBeCloseTo((1 - vertical.w) / 2, 3);

    const square = fitCropToAspect(aspectRatioForPreset("1:1"), 1080, 1920);
    expect(square.w).toBe(1);
    expect(square.h).toBeCloseTo(1080 / 1920, 3);
  });

  it("rounds crop dimensions and offsets to even pixels for H.264 safety", () => {
    const rect = computePixelCropRect(1919, 1079, {
      rotation: 0,
      crop: { x: 0.101, y: 0.053, w: 0.503, h: 0.777 },
    });
    expect(rect.x % 2).toBe(0);
    expect(rect.y % 2).toBe(0);
    expect(rect.width % 2).toBe(0);
    expect(rect.height % 2).toBe(0);
    expect(rect.x + rect.width).toBeLessThanOrEqual(rect.rotatedWidth);
    expect(rect.y + rect.height).toBeLessThanOrEqual(rect.rotatedHeight);
  });

  it("builds FFmpeg filter chains and returns null for identity", () => {
    expect(hasActiveTransform(DEFAULT_TRANSFORM_CONFIG)).toBe(false);
    expect(buildTransformFilterChain(1920, 1080, DEFAULT_TRANSFORM_CONFIG)).toBeNull();

    const vf = buildTransformFilterChain(1920, 1080, {
      rotation: 90,
      flipH: true,
      flipV: false,
      aspectPreset: "1:1",
      crop: fitCropToAspect(1, 1080, 1920),
      format: "mp4",
    });
    expect(vf).toBe("transpose=1,hflip,crop=1080:1080:0:420");
  });

  it("plans snapshot burst timestamps safely and supports format quality args", () => {
    expect(
      planBurstTimestamps({
        start: 0,
        end: 10,
        mode: "count",
        count: 5,
        intervalSec: 2,
      }),
    ).toEqual([0, 2.5, 5, 7.5, 10]);

    expect(
      planBurstTimestamps({
        start: 2,
        end: 8,
        mode: "interval",
        count: 5,
        intervalSec: 2,
      }),
    ).toEqual([2, 4, 6, 8]);

    // Caps huge burst requests safely
    expect(
      planBurstTimestamps({
        start: 0,
        end: 1000,
        mode: "count",
        count: 999,
        intervalSec: 1,
        maxFrames: 12,
      }),
    ).toHaveLength(12);

    expect(getSnapshotFfmpegQualityArgs("png", "high")).toEqual([]);
    expect(getSnapshotFfmpegQualityArgs("jpg", "high")).toEqual(["-q:v", "2"]);
    expect(getSnapshotFfmpegQualityArgs("webp", "small")).toEqual(["-q:v", "70"]);
  });

  it("picks initial preview timestamp at 10% clamped 0.5-2s (0s for very short clips)", () => {
    expect(initialPreviewTimestamp(null)).toBe(0);
    expect(initialPreviewTimestamp(0.8)).toBe(0);
    expect(initialPreviewTimestamp(1.0)).toBe(0);
    expect(initialPreviewTimestamp(3.0)).toBe(0.5);
    expect(initialPreviewTimestamp(12)).toBe(1.2);
    expect(initialPreviewTimestamp(120)).toBe(2);
  });
});
