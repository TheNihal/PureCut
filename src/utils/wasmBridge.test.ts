import { describe, expect, it } from "vitest";
import {
  BROWSER_HIGH_MEM_BYTES,
  BROWSER_WARN_BYTES,
  buildCompressArgs,
  buildImageResizeDimensions,
  buildMetadataCleanArgs,
  buildVideoScaleFilter,
  FFMPEG_CORE_ASSETS,
  getBrowserMemoryWarning,
  getImageQualityCrf,
  getImageQualityValue,
  getWasmCoreCandidateBases,
  isFfmpegWasmLoaded,
  mimeTypeForExt,
  resolveUniqueFilename,
  shouldFlattenAlphaToWhite,
  shouldRecycleWasmMemory,
  shouldUseCanvasForImageConvert,
  terminateFfmpegWasm,
  verifySha384Sri,
  WASM_CUMULATIVE_RECYCLE_BYTES,
  WASM_LARGE_JOB_BYTES,
} from "./wasmBridge";

describe("wasmBridge image conversion helpers", () => {
  it("prefers Canvas API for JPG/PNG/WebP and WASM for BMP/TIFF/AVIF", () => {
    expect(shouldUseCanvasForImageConvert("jpg")).toBe(true);
    expect(shouldUseCanvasForImageConvert("png")).toBe(true);
    expect(shouldUseCanvasForImageConvert("webp")).toBe(true);
    expect(shouldUseCanvasForImageConvert("bmp")).toBe(false);
    expect(shouldUseCanvasForImageConvert("tiff")).toBe(false);
    expect(shouldUseCanvasForImageConvert("avif")).toBe(false);
  });

  it("flattens alpha channel to white for opaque targets", () => {
    expect(shouldFlattenAlphaToWhite("jpg")).toBe(true);
    expect(shouldFlattenAlphaToWhite("bmp")).toBe(true);
    expect(shouldFlattenAlphaToWhite("png")).toBe(false);
    expect(shouldFlattenAlphaToWhite("webp")).toBe(false);
  });

  it("maps quality tiers consistently for Canvas and FFmpeg", () => {
    expect(getImageQualityValue("high")).toBeGreaterThan(getImageQualityValue("balanced"));
    expect(getImageQualityValue("balanced")).toBeGreaterThan(getImageQualityValue("small"));
    expect(Number(getImageQualityCrf("high"))).toBeLessThan(Number(getImageQualityCrf("balanced")));
    expect(Number(getImageQualityCrf("balanced"))).toBeLessThan(Number(getImageQualityCrf("small")));
  });

  it("resizes proportionally only when exceeding maxDimension", () => {
    expect(buildImageResizeDimensions(1200, 800, 0)).toEqual({
      width: 1200,
      height: 800,
      resized: false,
    });
    expect(buildImageResizeDimensions(1200, 800, 1920)).toEqual({
      width: 1200,
      height: 800,
      resized: false,
    });
    expect(buildImageResizeDimensions(4000, 2000, 1000)).toEqual({
      width: 1000,
      height: 500,
      resized: true,
    });
  });

  it("never overwrites duplicate filenames", () => {
    const taken = new Set<string>();
    expect(resolveUniqueFilename("photo", "jpg", taken)).toEqual({
      finalStem: "photo",
      fileName: "photo.jpg",
      collisionAdjusted: false,
    });
    expect(resolveUniqueFilename("photo", "JPG", taken)).toEqual({
      finalStem: "photo_2",
      fileName: "photo_2.jpg",
      collisionAdjusted: true,
    });
    expect(resolveUniqueFilename("photo", "jpg", taken)).toEqual({
      finalStem: "photo_3",
      fileName: "photo_3.jpg",
      collisionAdjusted: true,
    });
  });

  it("resolves MIME types safely", () => {
    expect(mimeTypeForExt(".jpg")).toBe("image/jpeg");
    expect(mimeTypeForExt("webp")).toBe("image/webp");
    expect(mimeTypeForExt("avif")).toBe("image/avif");
    expect(mimeTypeForExt("mkv")).toBe("video/x-matroska");
  });
});

describe("wasmBridge video scale & compress args", () => {
  it("handles downscale-only vs explicit upscale with even dimensions", () => {
    const keepOriginal = buildVideoScaleFilter(720, 1080, false);
    expect(keepOriginal.upscaled).toBe(false);
    expect(keepOriginal.downscaled).toBe(false);
    expect(keepOriginal.filter).toContain("trunc(iw/2)*2");

    const upscale = buildVideoScaleFilter(720, 1080, true);
    expect(upscale.upscaled).toBe(true);
    expect(upscale.filter).toBe("scale=trunc(oh*a/2)*2:1080");

    const downscale = buildVideoScaleFilter(2160, 1080, false);
    expect(downscale.downscaled).toBe(true);
    expect(downscale.filter).toContain("min(ih,1080)");

    const oddTarget = buildVideoScaleFilter(720, 1081, true);
    expect(oddTarget.filter).toBe("scale=trunc(oh*a/2)*2:1080");
  });

  it("builds CRF and target-size compression arguments", () => {
    const crfArgs = buildCompressArgs({
      inputName: "in.mp4",
      outputName: "out.mp4",
      preset: "balanced",
      targetSizeMb: 25,
      inputHeight: 1080,
      maxHeight: 720,
      allowUpscale: false,
    });
    expect(crfArgs).toContain("-crf");
    expect(crfArgs).toContain("yuv420p");
    expect(crfArgs).toContain("+faststart");

    const targetArgs = buildCompressArgs({
      inputName: "in.mp4",
      outputName: "out.mkv",
      preset: "target",
      targetSizeMb: 10,
      durationSec: 60,
      inputHeight: 720,
      maxHeight: 0,
      allowUpscale: false,
    });
    expect(targetArgs).toContain("-b:v");
    expect(targetArgs).not.toContain("+faststart");
  });
});

describe("wasmBridge metadata clean args & memory warning", () => {
  it("builds light and deep clean FFmpeg args", () => {
    const light = buildMetadataCleanArgs("in.mp4", "out.mp4", "light");
    expect(light).toContain("-map_metadata");
    expect(light).not.toContain("-map_chapters");

    const deep = buildMetadataCleanArgs("in.mp4", "out.mp4", "deep");
    expect(deep).toContain("-map_chapters");
    expect(deep).toContain("-dn");
    expect(deep).toContain("-sn");
  });

  it("warns honestly on large browser files", () => {
    expect(getBrowserMemoryWarning(1024)).toBeNull();
    expect(getBrowserMemoryWarning(BROWSER_WARN_BYTES)).toMatch(/250 MB/);
    expect(getBrowserMemoryWarning(BROWSER_HIGH_MEM_BYTES)).toMatch(/500 MB/);
  });

  it("verifies pinned SHA-384 SRI digests and rejects tampered bytes", async () => {
    const payload = new TextEncoder().encode("purecut-wasm-integrity-check");
    const digest = new Uint8Array(
      await globalThis.crypto.subtle.digest("SHA-384", payload),
    );
    let binary = "";
    for (let i = 0; i < digest.length; i += 1) binary += String.fromCharCode(digest[i]);
    const validSri = `sha384-${btoa(binary)}`;

    expect(await verifySha384Sri(payload.buffer, validSri)).toBe(true);
    const tampered = payload.slice();
    tampered[0] ^= 0xff;
    expect(await verifySha384Sri(tampered.buffer, validSri)).toBe(false);
  });

  it("orders self-hosted WASM base URL ahead of pinned CDN fallbacks", () => {
    const bases = getWasmCoreCandidateBases("mt", "https://assets.example.com/ffmpeg/");
    expect(bases[0]).toBe("https://assets.example.com/ffmpeg/mt");
    expect(bases[1]).toBe(FFMPEG_CORE_ASSETS.mt.cdnBases[0]);
    expect(bases[2]).toBe(FFMPEG_CORE_ASSETS.mt.cdnBases[1]);
  });

  it("triggers WASM memory recycling after large jobs or cumulative threshold", () => {
    expect(shouldRecycleWasmMemory(10 * 1024 * 1024, 20 * 1024 * 1024)).toBe(false);
    expect(shouldRecycleWasmMemory(WASM_LARGE_JOB_BYTES, WASM_LARGE_JOB_BYTES)).toBe(true);
    expect(shouldRecycleWasmMemory(1024, WASM_CUMULATIVE_RECYCLE_BYTES)).toBe(true);
    terminateFfmpegWasm();
    expect(isFfmpegWasmLoaded()).toBe(false);
  });
});
