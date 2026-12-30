import { unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
  createZipBlob,
  MAX_WAVEFORM_BYTES,
  MAX_WAVEFORM_DURATION_SEC,
  shouldSkipWebWaveform,
} from "./webMediaProbe";

describe("webMediaProbe memory guards and streaming ZIP", () => {
  it("skips waveform decoding for oversized or long media", () => {
    expect(shouldSkipWebWaveform(0, 10)).toBe(true);
    expect(shouldSkipWebWaveform(MAX_WAVEFORM_BYTES + 1, 10)).toBe(true);
    expect(shouldSkipWebWaveform(1024 * 1024, MAX_WAVEFORM_DURATION_SEC + 1)).toBe(true);
    expect(shouldSkipWebWaveform(1024 * 1024, 120)).toBe(false);
  });

  it("streams collision-safe entries into a valid ZIP archive", async () => {
    const zipBlob = await createZipBlob([
      { fileName: "photo.png", blob: new Blob(["hello-1"], { type: "image/png" }) },
      { fileName: "photo.png", blob: new Blob(["hello-2"], { type: "image/png" }) },
    ]);
    const bytes = new Uint8Array(await zipBlob.arrayBuffer());
    const extracted = unzipSync(bytes);
    expect(Object.keys(extracted).sort()).toEqual(["photo.png", "photo_2.png"]);
    expect(new TextDecoder().decode(extracted["photo.png"])).toBe("hello-1");
    expect(new TextDecoder().decode(extracted["photo_2.png"])).toBe("hello-2");
  });
});
