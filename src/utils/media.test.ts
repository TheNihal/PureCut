import { describe, expect, it } from "vitest";
import {
  addKeepSegment,
  analyzeJoin,
  applyBatchPattern,
  buildSegmentsFromRange,
  copyProblems,
  createInitialSegments,
  describeMedia,
  filterAvailableMedia,
  findNearestKeyframeBefore,
  findNextPlaybackStep,
  fmtTime,
  getCutRegions,
  getEncoderCapabilities,
  getImageEncoderUnsupportedReason,
  getKeptSegments,
  getReencodeUnsupportedReason,
  getTotalKeptDuration,
  isImageFilePath,
  isImageMedia,
  parseTime,
  resolveOutputPath,
  splitSegmentsAt,
  updateActiveSegmentBounds,
  validateWindowsFilename,
} from "./media";
import {
  FULL_ENCODERS,
  LIMITED_ENCODERS,
  MOCK_JOIN_MATCHING,
  MOCK_JOIN_MISMATCHED,
  MOCK_TRIM_VIDEO,
} from "../data/mockData";

describe("Encoder capability gating", () => {
  it("supports all formats when full encoders are present", () => {
    const caps = getEncoderCapabilities(FULL_ENCODERS);
    expect(caps.hasH264).toBe(true);
    expect(caps.hasWebm).toBe(true);
    expect(caps.hasMp3).toBe(true);
    expect(getReencodeUnsupportedReason("mkv", FULL_ENCODERS)).toBeNull();
    expect(getReencodeUnsupportedReason("mp4", FULL_ENCODERS)).toBeNull();
    expect(getReencodeUnsupportedReason("webm", FULL_ENCODERS)).toBeNull();
    expect(getReencodeUnsupportedReason("mp3", FULL_ENCODERS)).toBeNull();
  });

  it("disables unsupported WebM and MP3 re-encode options when encoders are missing", () => {
    const caps = getEncoderCapabilities(LIMITED_ENCODERS);
    expect(caps.hasH264).toBe(true);
    expect(caps.hasWebm).toBe(false);
    expect(caps.hasMp3).toBe(false);
    expect(getReencodeUnsupportedReason("mp4", LIMITED_ENCODERS)).toBeNull();
    expect(getReencodeUnsupportedReason("webm", LIMITED_ENCODERS)).toContain("WebM");
    expect(getReencodeUnsupportedReason("mp3", LIMITED_ENCODERS)).toContain("MP3");
  });
});

describe("Windows filename validation & collision numbering", () => {
  it("blocks forbidden characters and reserved names", () => {
    expect(validateWindowsFilename("CON")).toContain("reserved");
    expect(validateWindowsFilename("lpt1.txt")).toContain("reserved");
    expect(validateWindowsFilename("my:clip")).toContain("not allowed");
    expect(validateWindowsFilename("trailing.")).toContain("period");
    expect(validateWindowsFilename("Bangla Lecture — পাঠ ১_trimmed")).toBeNull();
    expect(validateWindowsFilename("Gameplay Capture's Final")).toBeNull();
  });

  it("never overwrites and appends _2, _3 on collision", () => {
    const existing = new Set<string>([
      "f:\\videos\\clip_trimmed.mkv",
      "f:\\videos\\clip_trimmed_2.mkv",
    ]);
    const res = resolveOutputPath("F:\\Videos", "clip_trimmed", "mkv", existing);
    expect(res.collisionAdjusted).toBe(true);
    expect(res.finalStem).toBe("clip_trimmed_3");
    expect(res.fullPath).toBe("F:\\Videos\\clip_trimmed_3.mkv");
  });

  it("applies batch rename pattern", () => {
    expect(applyBatchPattern("{name}_{n}", "Lesson", 0)).toBe("Lesson_1");
    expect(applyBatchPattern("{name}_{n}", "Lesson", 2)).toBe("Lesson_3");
  });
});

describe("Media helpers & Join compatibility", () => {
  it("formats and parses HH:MM:SS.mmm accurately", () => {
    expect(fmtTime(42.16)).toBe("00:00:42.160");
    expect(parseTime("00:01:30.500")).toBeCloseTo(90.5, 3);
    expect(parseTime("bad")).toBeNull();
  });

  it("finds nearest keyframe at or before start time", () => {
    const kf = findNearestKeyframeBefore(MOCK_TRIM_VIDEO.keyframes ?? [], 45.0);
    expect(kf).toBe(42.16);
  });

  it("detects copy incompatibilities and join mismatches", () => {
    const webmProblems = copyProblems(MOCK_JOIN_MISMATCHED[2], "mp4");
    expect(webmProblems.length).toBe(0); // vp9 + opus are MP4-copyable in COPY_OK
    const movProblems = copyProblems(MOCK_JOIN_MISMATCHED[2], "mov");
    expect(movProblems.length).toBeGreaterThan(0);

    const matchRes = analyzeJoin(MOCK_JOIN_MATCHING);
    expect(matchRes.mismatches).toHaveLength(0);

    const mismatchRes = analyzeJoin(MOCK_JOIN_MISMATCHED);
    expect(mismatchRes.mismatches.length).toBeGreaterThan(0);
  });
});

describe("Multi-segment trim helpers", () => {
  it("splits at playhead, toggles cut regions, and jumps over gaps during playback", () => {
    const initial = createInitialSegments(0, 100);
    expect(initial).toHaveLength(1);

    const s1 = splitSegmentsAt(initial, 30, 100)!;
    expect(s1.segments).toHaveLength(2);
    expect(s1.segments[0].end).toBe(30);
    expect(s1.segments[1].start).toBe(30);

    const s2 = splitSegmentsAt(s1.segments, 60, 100)!;
    expect(s2.segments).toHaveLength(3);

    // Cut out the middle [30, 60] section
    const withCut = s2.segments.map((seg, idx) =>
      idx === 1 ? { ...seg, keep: false } : seg,
    );
    expect(getKeptSegments(withCut)).toHaveLength(2);
    expect(getTotalKeptDuration(withCut)).toBe(70);
    expect(getCutRegions(withCut, 100)).toEqual([
      { start: 30, end: 60, segmentId: withCut[1].id },
    ]);

    expect(findNextPlaybackStep(withCut, 15)).toEqual({ action: "play" });
    expect(findNextPlaybackStep(withCut, 32)).toEqual({ action: "jump", target: 60 });
    expect(findNextPlaybackStep(withCut, 100)).toEqual({ action: "stop", target: 100 });
  });

  it("allows expanding active kept segment into an adjacent cut gap without overlapping kept neighbors", () => {
    const segs = [
      { id: "a", start: 0, end: 30, keep: true },
      { id: "b", start: 30, end: 50, keep: false },
      { id: "c", start: 50, end: 100, keep: true },
    ];
    // Expand first kept segment rightward to 40 -> shrinks cut gap to [40, 50]
    const expanded = updateActiveSegmentBounds(segs, "a", null, 40, 100);
    expect(expanded.endTime).toBe(40);
    expect(expanded.segments.find((s) => s.id === "b")?.start).toBe(40);

    // Try expanding past 50 -> stops cleanly at kept segment "c" start (50)
    const clamped = updateActiveSegmentBounds(segs, "a", null, 75, 100);
    expect(clamped.endTime).toBe(50);

    // + Add segment in uncovered trailing gap
    const trimmed = [{ id: "only", start: 10, end: 40, keep: true }];
    const added = addKeepSegment(trimmed, 70, 100)!;
    expect(added.segments).toHaveLength(2);
    expect(added.segments[1]).toMatchObject({ start: 40, end: 100, keep: true });

    // Converting an existing simple Start/End trim into Multi-Cut keeps outer Cut chunks
    const built = buildSegmentsFromRange(15, 75, 100);
    expect(built.segments).toHaveLength(3);
    expect(built.segments[0]).toMatchObject({ start: 0, end: 15, keep: false });
    expect(built.segments[1]).toMatchObject({ start: 15, end: 75, keep: true });
    expect(built.segments[2]).toMatchObject({ start: 75, end: 100, keep: false });
  });
});

describe("Image convert helpers", () => {
  it("recognizes image extensions and describes images cleanly", () => {
    expect(isImageFilePath("C:\\Photos\\hero.JPG")).toBe(true);
    expect(isImageFilePath("C:\\Photos\\clip.mp4")).toBe(false);
    const imgMedia = {
      id: "img-1",
      path: "C:\\Photos\\hero.png",
      fileName: "hero.png",
      stem: "hero",
      ext: "png",
      folder: "C:\\Photos",
      duration: null,
      startTime: 0,
      sizeBytes: 512_000,
      needsRemux: true,
      previewColor: "from-slate-800 to-slate-900",
      streams: [
        {
          codecType: "video" as const,
          codecName: "png",
          width: 1920,
          height: 1080,
          pixFmt: "rgba",
        },
      ],
    };
    expect(isImageMedia(imgMedia)).toBe(true);
    expect(describeMedia(imgMedia)).toBe("PNG 1920×1080 · rgba");
  });

  it("gates WebP and AVIF image formats by encoder availability", () => {
    expect(getImageEncoderUnsupportedReason("png", ["libx264"])).toBeNull();
    expect(getImageEncoderUnsupportedReason("jpg", ["libx264"])).toBeNull();
    expect(getImageEncoderUnsupportedReason("webp", ["libx264"])).toContain("libwebp");
    expect(getImageEncoderUnsupportedReason("avif", ["libx264"])).toContain("AVIF");
    expect(getImageEncoderUnsupportedReason("avif", ["libaom-av1"])).toBeNull();
    expect(getImageEncoderUnsupportedReason("avif", ["libsvtav1"])).toBeNull();
  });

  it("handles missing media placeholders safely in describeMedia and analyzeJoin", () => {
    const missingClip = {
      id: "missing-1",
      path: "C:\\Clips\\missing.mp4",
      fileName: "missing.mp4",
      stem: "missing",
      ext: "mp4",
      folder: "C:\\Clips",
      duration: null,
      startTime: 0,
      sizeBytes: 0,
      streams: [],
      needsRemux: false,
      previewColor: "from-slate-800 to-slate-900",
      previewSubtitle: "Source file not found",
      missing: true,
    };

    expect(describeMedia(missingClip)).toBe("Source file not found");
    expect(filterAvailableMedia([MOCK_JOIN_MATCHING[0], missingClip])).toHaveLength(1);
    expect(analyzeJoin([MOCK_JOIN_MATCHING[0], missingClip])).toEqual({
      mismatches: [],
      rows: [],
    });
    const joinRes = analyzeJoin([
      MOCK_JOIN_MATCHING[0],
      missingClip,
      MOCK_JOIN_MATCHING[1],
    ]);
    expect(joinRes.mismatches).toHaveLength(0);
  });
});
