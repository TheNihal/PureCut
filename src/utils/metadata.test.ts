import { describe, expect, it } from "vitest";
import {
  dedupePaths,
  extFromPath,
  inspectImageMetadataBytes,
  isSensitiveKey,
  kindFromPath,
  limitNoteFor,
  makeBatchItem,
  stripImageMetadataBytes,
  suggestMode,
  summarizeReport,
} from "./metadata";

describe("metadata kind detection", () => {
  it("classifies by extension, unicode-safe", () => {
    expect(kindFromPath("F:\\ছবি\\ঢাকা.JPG")).toBe("image");
    expect(kindFromPath("/a/clip.MKV")).toBe("video");
    expect(kindFromPath("song.flac")).toBe("audio");
    expect(kindFromPath("doc.PDF")).toBe("pdf");
    expect(kindFromPath("sheet.xlsx")).toBe("office");
    expect(kindFromPath("archive.zip")).toBe("other");
    expect(extFromPath("noext")).toBe("");
    expect(extFromPath(".hidden")).toBe("");
  });
});

describe("smart mode suggestion", () => {
  it("suggests deep for pdf/office, light for plain image", () => {
    expect(suggestMode("pdf")).toBe("deep");
    expect(suggestMode("office")).toBe("deep");
    expect(suggestMode("image")).toBe("light");
    expect(suggestMode("audio")).toBe("light");
  });
  it("suggests deep when leftovers are present", () => {
    expect(
      suggestMode("image", [
        { key: "ThumbnailImage", label: "Thumb", value: "1", sensitive: true },
      ]),
    ).toBe("deep");
    expect(
      suggestMode("video", [
        { key: "CreateDate", label: "Created", value: "x", sensitive: true },
      ]),
    ).toBe("deep");
  });
});

describe("sensitive keys", () => {
  it("flags gps/author/serial, not orientation", () => {
    expect(isSensitiveKey("GPSLatitude")).toBe(true);
    expect(isSensitiveKey("Author")).toBe(true);
    expect(isSensitiveKey("SerialNumber")).toBe(true);
    expect(isSensitiveKey("Orientation")).toBe(false);
    expect(isSensitiveKey("ImageWidth")).toBe(false);
  });
});

describe("report summary + dedupe", () => {
  it("summarizes statuses and removed counts", () => {
    const a = { ...makeBatchItem("a.jpg"), status: "done" as const, removedCount: 5 };
    const b = { ...makeBatchItem("b.pdf"), status: "failed" as const };
    const s = summarizeReport([a, b]);
    expect(s).toMatchObject({ total: 2, done: 1, failed: 1, removedTotal: 5 });
  });
  it("dedupes case/slash variants, keeps unicode names", () => {
    expect(dedupePaths(["F:\\A\\ঢাকা.jpg", "f:/a/ঢাকা.jpg", "F:\\A\\b.jpg"])).toHaveLength(2);
  });
  it("gives honest limit notes", () => {
    expect(limitNoteFor("image", "tiff")).toMatch(/partial/i);
    expect(limitNoteFor("image", "raf")).toMatch(/RAW/);
    expect(limitNoteFor("video", "mp4")).toMatch(/chapters/i);
  });
});

function buildSyntheticJpeg(): Uint8Array {
  const app1Payload = new TextEncoder().encode("Exif\0\0test-exif");
  const comPayload = new TextEncoder().encode("hello comment");
  const app1Len = app1Payload.length + 2;
  const comLen = comPayload.length + 2;
  const out = new Uint8Array([
    0xff, 0xd8, // SOI
    0xff, 0xe1, (app1Len >> 8) & 0xff, app1Len & 0xff, ...app1Payload,
    0xff, 0xfe, (comLen >> 8) & 0xff, comLen & 0xff, ...comPayload,
    0xff, 0xda, 0x00, 0x02, // minimal SOS
    0x11, 0x22,
    0xff, 0xd9, // EOI
  ]);
  return out;
}

function buildPngChunk(type: string, data: Uint8Array): Uint8Array {
  const len = data.length;
  const out = new Uint8Array(12 + len);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, len, false);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  // Dummy CRC bytes (stripper copies raw chunks)
  return out;
}

function buildSyntheticPng(): Uint8Array {
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = buildPngChunk("IHDR", new Uint8Array(13));
  const text = buildPngChunk("tEXt", new TextEncoder().encode("Author\0Alice"));
  const iccp = buildPngChunk("iCCP", new TextEncoder().encode("sRGB\0\0abc"));
  const iend = buildPngChunk("IEND", new Uint8Array(0));
  const total = sig.length + ihdr.length + text.length + iccp.length + iend.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const part of [sig, ihdr, text, iccp, iend]) {
    out.set(part, off);
    off += part.length;
  }
  return out;
}

function buildWebpChunk(fourcc: string, data: Uint8Array): Uint8Array {
  const pad = data.length % 2;
  const out = new Uint8Array(8 + data.length + pad);
  const dv = new DataView(out.buffer);
  for (let i = 0; i < 4; i += 1) out[i] = fourcc.charCodeAt(i);
  dv.setUint32(4, data.length, true);
  out.set(data, 8);
  return out;
}

function buildSyntheticWebp(): Uint8Array {
  const vp8xData = new Uint8Array(10);
  vp8xData[0] = 0x0c; // EXIF (0x08) | XMP (0x04)
  const vp8x = buildWebpChunk("VP8X", vp8xData);
  const exif = buildWebpChunk("EXIF", new TextEncoder().encode("ExifData"));
  const xmp = buildWebpChunk("XMP ", new TextEncoder().encode("<xmp/>"));
  const payloadLen = 4 + vp8x.length + exif.length + xmp.length;
  const out = new Uint8Array(8 + payloadLen);
  const dv = new DataView(out.buffer);
  out.set(new TextEncoder().encode("RIFF"), 0);
  dv.setUint32(4, payloadLen, true);
  out.set(new TextEncoder().encode("WEBP"), 8);
  let off = 12;
  for (const c of [vp8x, exif, xmp]) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

describe("client-side binary image metadata inspect & strip", () => {
  it("inspects and strips JPEG APP1/COM segments", () => {
    const raw = buildSyntheticJpeg();
    const before = inspectImageMetadataBytes(raw, "jpg");
    expect(before.length).toBeGreaterThanOrEqual(2);

    const stripped = stripImageMetadataBytes(raw, "jpg", {
      preserveIcc: true,
    });
    expect(stripped.removedCount).toBeGreaterThanOrEqual(2);
    expect(stripped.cleaned.byteLength).toBeLessThan(raw.byteLength);

    const after = inspectImageMetadataBytes(stripped.cleaned, "jpg");
    expect(after.length).toBe(0);
  });

  it("inspects and strips PNG tEXt while respecting preserveIcc", () => {
    const raw = buildSyntheticPng();
    const before = inspectImageMetadataBytes(raw, "png");
    expect(before.length).toBeGreaterThanOrEqual(1);

    const keepIcc = stripImageMetadataBytes(raw, "png", {
      preserveIcc: true,
    });
    expect(keepIcc.removedCount).toBeGreaterThanOrEqual(1);
    expect(keepIcc.cleaned.byteLength).toBeLessThan(raw.byteLength);
    // iCCP chunk marker should still exist when preserveIcc=true
    const keepIccStr = new TextDecoder("latin1").decode(keepIcc.cleaned);
    expect(keepIccStr).toContain("iCCP");
    expect(keepIccStr).not.toContain("tEXt");

    const dropIcc = stripImageMetadataBytes(raw, "png", {
      preserveIcc: false,
    });
    const dropIccStr = new TextDecoder("latin1").decode(dropIcc.cleaned);
    expect(dropIccStr).not.toContain("iCCP");
  });

  it("inspects and strips WebP EXIF/XMP chunks and clears VP8X flags", () => {
    const raw = buildSyntheticWebp();
    const before = inspectImageMetadataBytes(raw, "webp");
    expect(before.length).toBeGreaterThanOrEqual(2);

    const stripped = stripImageMetadataBytes(raw, "webp", {
      preserveIcc: true,
    });
    expect(stripped.removedCount).toBeGreaterThanOrEqual(2);
    expect(stripped.cleaned.byteLength).toBeLessThan(raw.byteLength);

    const dv = new DataView(
      stripped.cleaned.buffer,
      stripped.cleaned.byteOffset,
      stripped.cleaned.byteLength,
    );
    expect(dv.getUint32(4, true)).toBe(stripped.cleaned.byteLength - 8);
    // VP8X flags byte at offset 12 + 8 = 20 should have EXIF & XMP bits cleared
    expect(stripped.cleaned[20] & 0x0c).toBe(0);
    expect(inspectImageMetadataBytes(stripped.cleaned, "webp").length).toBe(0);
  });
});

function buildSyntheticTiffExif(options: { includeExifHeader: boolean }): Uint8Array {
  // Build a little-endian TIFF block containing:
  // IFD0: Make ("Canon"), ExifOffset (0x8769), GPSInfo (0x8825)
  // Exif Sub-IFD: DateTimeOriginal, ExposureTime (1/250), FNumber (28/10), ISO (400), FocalLength (35/1)
  // GPS IFD: LatRef ("S"), Lat (33° 52' 0"), LonRef ("E"), Lon (151° 12' 36"), AltRef (0), Alt (15/1)
  const buf = new Uint8Array(512);
  const dv = new DataView(buf.buffer);
  const enc = new TextEncoder();

  // Header
  buf[0] = 0x49; // 'I'
  buf[1] = 0x49; // 'I'
  dv.setUint16(2, 42, true);
  dv.setUint32(4, 8, true); // IFD0 at offset 8

  const writeEntry = (
    offset: number,
    tag: number,
    type: number,
    count: number,
    valueOrOff: number,
  ) => {
    dv.setUint16(offset, tag, true);
    dv.setUint16(offset + 2, type, true);
    dv.setUint32(offset + 4, count, true);
    dv.setUint32(offset + 8, valueOrOff, true);
  };

  // Layout offsets
  const ifd0Off = 8;
  const ifd0Entries = 3;
  const ifd0Next = ifd0Off + 2 + ifd0Entries * 12 + 4; // 8 + 42 = 50

  const makeOff = 60;
  const makeBytes = enc.encode("Canon\0");
  buf.set(makeBytes, makeOff);

  const subIfdOff = 80;
  const subEntries = 5;
  const dateOff = subIfdOff + 2 + subEntries * 12 + 4; // 146
  const dateBytes = enc.encode("2026:07:14 10:20:30\0");
  buf.set(dateBytes, dateOff);

  const expOff = 176;
  dv.setUint32(expOff, 1, true);
  dv.setUint32(expOff + 4, 250, true);

  const fnumOff = 184;
  dv.setUint32(fnumOff, 28, true);
  dv.setUint32(fnumOff + 4, 10, true);

  const focalOff = 192;
  dv.setUint32(focalOff, 35, true);
  dv.setUint32(focalOff + 4, 1, true);

  // IFD0
  dv.setUint16(ifd0Off, ifd0Entries, true);
  writeEntry(ifd0Off + 2, 0x010f, 2, makeBytes.length, makeOff);
  writeEntry(ifd0Off + 14, 0x8769, 4, 1, subIfdOff);
  const gpsIfdOff = 220;
  writeEntry(ifd0Off + 26, 0x8825, 4, 1, gpsIfdOff);
  dv.setUint32(ifd0Next - 4, 0, true);

  // Exif Sub-IFD
  dv.setUint16(subIfdOff, subEntries, true);
  writeEntry(subIfdOff + 2, 0x9003, 2, dateBytes.length, dateOff);
  writeEntry(subIfdOff + 14, 0x829a, 5, 1, expOff);
  writeEntry(subIfdOff + 26, 0x829d, 5, 1, fnumOff);
  // ISO short stored inline in first 2 bytes of value field
  dv.setUint16(subIfdOff + 38, 0x8827, true);
  dv.setUint16(subIfdOff + 40, 3, true);
  dv.setUint32(subIfdOff + 42, 1, true);
  dv.setUint16(subIfdOff + 46, 400, true);
  writeEntry(subIfdOff + 50, 0x920a, 5, 1, focalOff);
  dv.setUint32(subIfdOff + 2 + subEntries * 12, 0, true);

  // GPS IFD
  const gpsEntries = 6;
  const latOff = 310;
  const lonOff = 340;
  const altOff = 370;
  const writeDms = (off: number, d: number, m: number, s: number) => {
    dv.setUint32(off, d, true);
    dv.setUint32(off + 4, 1, true);
    dv.setUint32(off + 8, m, true);
    dv.setUint32(off + 12, 1, true);
    dv.setUint32(off + 16, s, true);
    dv.setUint32(off + 20, 1, true);
  };
  writeDms(latOff, 33, 52, 0); // -33.86667
  writeDms(lonOff, 151, 12, 36); // 151.21000
  dv.setUint32(altOff, 15, true);
  dv.setUint32(altOff + 4, 1, true);

  dv.setUint16(gpsIfdOff, gpsEntries, true);
  // LatRef 'S\0' inline
  dv.setUint16(gpsIfdOff + 2, 0x0001, true);
  dv.setUint16(gpsIfdOff + 4, 2, true);
  dv.setUint32(gpsIfdOff + 6, 2, true);
  buf[gpsIfdOff + 10] = "S".charCodeAt(0);
  buf[gpsIfdOff + 11] = 0;

  writeEntry(gpsIfdOff + 14, 0x0002, 5, 3, latOff);

  // LonRef 'E\0' inline
  dv.setUint16(gpsIfdOff + 26, 0x0003, true);
  dv.setUint16(gpsIfdOff + 28, 2, true);
  dv.setUint32(gpsIfdOff + 30, 2, true);
  buf[gpsIfdOff + 34] = "E".charCodeAt(0);
  buf[gpsIfdOff + 35] = 0;

  writeEntry(gpsIfdOff + 38, 0x0004, 5, 3, lonOff);
  // AltRef = 0 (above sea level)
  dv.setUint16(gpsIfdOff + 50, 0x0005, true);
  dv.setUint16(gpsIfdOff + 52, 1, true);
  dv.setUint32(gpsIfdOff + 54, 1, true);
  buf[gpsIfdOff + 58] = 0;

  writeEntry(gpsIfdOff + 62, 0x0006, 5, 1, altOff);
  dv.setUint32(gpsIfdOff + 2 + gpsEntries * 12, 0, true);

  const tiff = buf.subarray(0, 384);
  if (!options.includeExifHeader) return tiff;
  const wrapped = new Uint8Array(6 + tiff.length);
  wrapped.set(enc.encode("Exif\0\0"), 0);
  wrapped.set(tiff, 6);
  return wrapped;
}

describe("EXIF Sub-IFD and GPS IFD parsing", () => {
  it("extracts DateTimeOriginal, ExposureTime, FNumber, ISO, FocalLength and GPS coordinates from JPEG", () => {
    const exif = buildSyntheticTiffExif({ includeExifHeader: true });
    const app1Len = exif.length + 2;
    const jpeg = new Uint8Array(2 + 4 + exif.length + 4);
    jpeg.set([0xff, 0xd8, 0xff, 0xe1, (app1Len >> 8) & 0xff, app1Len & 0xff], 0);
    jpeg.set(exif, 6);
    jpeg.set([0xff, 0xda, 0x00, 0x02], 6 + exif.length);

    const findings = inspectImageMetadataBytes(jpeg, "jpg");
    const byKey = new Map(findings.map((f) => [f.key, f]));

    expect(byKey.get("Make")?.value).toBe("Canon");
    expect(byKey.get("DateTimeOriginal")?.value).toBe("2026:07:14 10:20:30");
    expect(byKey.get("ExposureTime")?.value).toBe("1/250s");
    expect(byKey.get("FNumber")?.value).toBe("f/2.8");
    expect(byKey.get("ISO")?.value).toBe("ISO 400");
    expect(byKey.get("FocalLength")?.value).toBe("35 mm");
    expect(byKey.get("GPSPosition")?.value).toContain("-33.86667, 151.21000");
    expect(byKey.get("GPSPosition")?.value).toContain("33.8667° S, 151.2100° E");
    expect(byKey.get("GPSAltitude")?.value).toBe("15.0 m");
  });

  it("parses raw TIFF EXIF inside PNG eXIf chunks and falls back when unparseable", () => {
    const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const ihdr = buildPngChunk("IHDR", new Uint8Array(13));
    const exifChunk = buildPngChunk("eXIf", buildSyntheticTiffExif({ includeExifHeader: false }));
    const iend = buildPngChunk("IEND", new Uint8Array(0));
    const png = new Uint8Array(sig.length + ihdr.length + exifChunk.length + iend.length);
    let off = 0;
    for (const part of [sig, ihdr, exifChunk, iend]) {
      png.set(part, off);
      off += part.length;
    }

    const findings = inspectImageMetadataBytes(png, "png");
    const byKey = new Map(findings.map((f) => [f.key, f]));
    expect(byKey.get("DateTimeOriginal")?.value).toBe("2026:07:14 10:20:30");
    expect(byKey.get("FNumber")?.value).toBe("f/2.8");
    expect(byKey.get("GPSPosition")?.value).toContain("-33.86667, 151.21000");

    // Unparseable eXIf falls back to byte-size finding
    const badChunk = buildPngChunk("eXIf", new TextEncoder().encode("not-tiff"));
    const badPng = new Uint8Array(sig.length + ihdr.length + badChunk.length + iend.length);
    off = 0;
    for (const part of [sig, ihdr, badChunk, iend]) {
      badPng.set(part, off);
      off += part.length;
    }
    const fallbackFindings = inspectImageMetadataBytes(badPng, "png");
    expect(fallbackFindings).toHaveLength(1);
    expect(fallbackFindings[0]).toMatchObject({ key: "eXIf", group: "PNG", value: "8 bytes" });
  });

  it("parses Exif\\0\\0-prefixed EXIF inside WebP EXIF chunks", () => {
    const exif = buildWebpChunk("EXIF", buildSyntheticTiffExif({ includeExifHeader: true }));
    const payloadLen = 4 + exif.length;
    const webp = new Uint8Array(8 + payloadLen);
    const dv = new DataView(webp.buffer);
    webp.set(new TextEncoder().encode("RIFF"), 0);
    dv.setUint32(4, payloadLen, true);
    webp.set(new TextEncoder().encode("WEBP"), 8);
    webp.set(exif, 12);

    const findings = inspectImageMetadataBytes(webp, "webp");
    const byKey = new Map(findings.map((f) => [f.key, f]));
    expect(byKey.get("ExposureTime")?.value).toBe("1/250s");
    expect(byKey.get("ISO")?.value).toBe("ISO 400");
    expect(byKey.get("FocalLength")?.value).toBe("35 mm");
    expect(byKey.get("GPSPosition")?.value).toContain("-33.86667, 151.21000");
  });
});
