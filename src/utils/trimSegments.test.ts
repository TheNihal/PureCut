import { describe, expect, it } from "vitest";
import {
  addKeepSegment,
  buildSegmentsFromRange,
  createInitialSegments,
  findNextPlaybackStep,
  findSegmentAtTime,
  getCutRegions,
  getKeptSegments,
  getTotalKeptDuration,
  isTimeInKeptSegment,
  splitSegmentsAt,
  updateActiveSegmentBounds,
} from "./media";
import { TrimSegment } from "../types/video";

describe("Multi-segment Trim helpers", () => {
  it("creates initial segment and rejects invalid ranges", () => {
    expect(createInitialSegments(0, 0)).toHaveLength(0);
    expect(createInitialSegments(5, 5.02)).toHaveLength(0);
    const segs = createInitialSegments(1.5, 10);
    expect(segs).toHaveLength(1);
    expect(segs[0]).toMatchObject({ start: 1.5, end: 10, keep: true });
  });

  it("builds leading/trailing cut regions from a range", () => {
    const { segments, activeId } = buildSegmentsFromRange(10, 20, 30);
    expect(activeId).toBeTruthy();
    expect(segments).toHaveLength(3);
    expect(segments[0]).toMatchObject({ start: 0, end: 10, keep: false });
    expect(segments[1]).toMatchObject({ start: 10, end: 20, keep: true });
    expect(segments[2]).toMatchObject({ start: 20, end: 30, keep: false });
    expect(getTotalKeptDuration(segments)).toBeCloseTo(10, 5);
  });

  it("computes cut regions across gaps and disabled segments", () => {
    const segs: TrimSegment[] = [
      { id: "a", start: 2, end: 8, keep: true },
      { id: "b", start: 8, end: 12, keep: false },
      { id: "c", start: 15, end: 20, keep: true },
    ];
    const cuts = getCutRegions(segs, 25);
    expect(cuts).toEqual([
      { start: 0, end: 2 },
      { start: 8, end: 12, segmentId: "b" },
      { start: 12, end: 15 },
      { start: 20, end: 25 },
    ]);
    expect(isTimeInKeptSegment(segs, 5)).toBe(true);
    expect(isTimeInKeptSegment(segs, 10)).toBe(false);
    expect(findSegmentAtTime(segs, 10)?.id).toBe("b");
  });

  it("splits segments at playhead and rejects splits too close to edges", () => {
    const segs: TrimSegment[] = [{ id: "s1", start: 0, end: 20, keep: true }];
    expect(splitSegmentsAt(segs, 0.05, 20)).toBeNull();
    const res = splitSegmentsAt(segs, 8, 20);
    expect(res).not.toBeNull();
    expect(res!.segments).toHaveLength(2);
    expect(res!.segments[0]).toMatchObject({ start: 0, end: 8, keep: true });
    expect(res!.segments[1]).toMatchObject({ id: res!.activeId, start: 8, end: 20, keep: true });
  });

  it("adds a kept segment in an uncovered gap or re-enables a cut segment", () => {
    const withGap: TrimSegment[] = [{ id: "s1", start: 0, end: 10, keep: true }];
    const added = addKeepSegment(withGap, 15, 25);
    expect(added).not.toBeNull();
    expect(getKeptSegments(added!.segments)).toHaveLength(2);
    expect(added!.segments[1]).toMatchObject({ start: 10, end: 25, keep: true });

    const withDisabled: TrimSegment[] = [
      { id: "s1", start: 0, end: 10, keep: true },
      { id: "s2", start: 10, end: 20, keep: false },
    ];
    const reenabled = addKeepSegment(withDisabled, 12, 20);
    expect(reenabled).not.toBeNull();
    expect(getKeptSegments(reenabled!.segments)).toHaveLength(2);
  });

  it("clamps active segment bounds against neighboring kept segments while absorbing cut chunks", () => {
    const segs: TrimSegment[] = [
      { id: "k1", start: 0, end: 5, keep: true },
      { id: "cut", start: 5, end: 10, keep: false },
      { id: "k2", start: 10, end: 20, keep: true },
    ];
    // Expanding k2 start down to 2 should clamp at k1.end (5) and absorb the cut chunk
    const updated = updateActiveSegmentBounds(segs, "k2", 2, null, 25);
    expect(updated.startTime).toBe(5);
    expect(updated.segments.map((s) => s.id)).toEqual(["k1", "k2"]);
    expect(updated.segments[1].start).toBe(5);
  });

  it("skips cut gaps and stops at the end of the last kept segment during playback", () => {
    const segs: TrimSegment[] = [
      { id: "k1", start: 2, end: 6, keep: true },
      { id: "k2", start: 12, end: 18, keep: true },
    ];
    expect(findNextPlaybackStep(segs, 4)).toEqual({ action: "play" });
    expect(findNextPlaybackStep(segs, 7)).toEqual({ action: "jump", target: 12 });
    expect(findNextPlaybackStep(segs, 18.1)).toEqual({ action: "stop", target: 18 });
  });
});
