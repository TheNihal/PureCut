import { describe, expect, it } from "vitest";
import {
  dedupePaths,
  extFromPath,
  isSensitiveKey,
  kindFromPath,
  limitNoteFor,
  makeBatchItem,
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
