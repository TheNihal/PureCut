import { describe, expect, it } from "vitest";
import {
  PersistedMetadataSession,
  QueuedJobRecord,
  QueueStatePayload,
} from "../types/sessionQueue";
import { ConvertItem, MediaInfo } from "../types/video";
import { makeMissingMediaPlaceholder } from "./sessionRestore";
import {
  buildRestoredMetadataPlaceholderItems,
  canExportConvertItems,
  canExportJoinClips,
  canMovePendingJob,
  computeQueueHeaderSummary,
  filterAvailableConvertItems,
  filterAvailableJoinClips,
  getMetadataQueueBusyHint,
  isQueueActionsDisabled,
  mergeExpandedMetadataItems,
  shouldEmitMetadataPersist,
} from "./queueUi";

function makeJob(
  id: string,
  status: QueuedJobRecord["status"],
  missingSources: string[] = [],
): QueuedJobRecord {
  return {
    id,
    createdAtMs: 1000,
    updatedAtMs: 1000,
    status,
    kind: "compress",
    title: `Compress ${id}.mp4`,
    subtitle: "MP4 · balanced",
    sourcePaths: [`C:\\Videos\\${id}.mp4`],
    missingSources,
    payload: {
      kind: "compress",
      inputPath: `C:\\Videos\\${id}.mp4`,
      preset: "balanced",
      targetSizeMb: 25,
      maxHeight: 0,
      allowUpscale: false,
      ext: "mp4",
      outputStem: `${id}_compressed`,
      outputDir: "C:\\Videos",
    },
  };
}

function makeReadyMedia(id: string): MediaInfo {
  return {
    id,
    path: `C:\\Videos\\${id}.mp4`,
    fileName: `${id}.mp4`,
    stem: id,
    ext: "mp4",
    folder: "C:\\Videos",
    duration: 12,
    startTime: 0,
    sizeBytes: 1024 * 1024,
    streams: [
      {
        codecType: "video",
        codecName: "h264",
        width: 1920,
        height: 1080,
        pixFmt: "yuv420p",
        fps: "30/1",
      },
      {
        codecType: "audio",
        codecName: "aac",
        sampleRate: 48000,
        channels: 2,
      },
    ],
    needsRemux: false,
    previewColor: "from-slate-800 to-slate-900",
  };
}

describe("Queue drawer header & control helpers", () => {
  it("summarizes idle pending queue and enables Start Queue", () => {
    const queue: QueueStatePayload = {
      jobs: [
        makeJob("done-1", "completed"),
        makeJob("p1", "pending"),
        makeJob("p2", "pending"),
      ],
      running: false,
      activeJobId: null,
      pauseAfterCurrent: false,
      missingSessionPaths: [],
    };

    const summary = computeQueueHeaderSummary(queue);
    expect(summary.totalCount).toBe(3);
    expect(summary.pendingCount).toBe(2);
    expect(summary.finishedCount).toBe(1);
    expect(summary.isRunning).toBe(false);
    expect(summary.canStartQueue).toBe(true);
    expect(summary.canPauseQueue).toBe(false);
    expect(summary.canStopActive).toBe(false);
    expect(summary.statusText).toBe("2 pending");
    expect(summary.badgeTone).toBe("pending");
  });

  it("summarizes running queue index, progress, Pause and Stop controls", () => {
    const queue: QueueStatePayload = {
      jobs: [
        makeJob("done-1", "completed"),
        makeJob("j1", "running"),
        makeJob("j2", "pending"),
        makeJob("j3", "pending"),
      ],
      running: true,
      activeJobId: "j1",
      pauseAfterCurrent: false,
      missingSessionPaths: [],
    };

    const summary = computeQueueHeaderSummary(queue, {
      activeProgress: 62,
      activeEta: "00:12",
    });
    expect(summary.isRunning).toBe(true);
    expect(summary.runningIndex).toBe(1);
    expect(summary.remainingCount).toBe(3);
    expect(summary.activeJob?.id).toBe("j1");
    expect(summary.canStartQueue).toBe(false);
    expect(summary.canPauseQueue).toBe(true);
    expect(summary.canStopActive).toBe(true);
    expect(summary.statusText).toBe("Running 1/3 · 62% · 00:12");
    expect(summary.badgeTone).toBe("running");

    const pausing = computeQueueHeaderSummary({
      ...queue,
      pauseAfterCurrent: true,
    });
    expect(pausing.canPauseQueue).toBe(false);
    expect(pausing.canStopActive).toBe(true);
    expect(pausing.statusText).toContain("Pausing");
  });

  it("flags failed jobs and enforces msstore expired license guard", () => {
    const queue: QueueStatePayload = {
      jobs: [makeJob("f1", "failed", ["C:\\Videos\\f1.mp4"]), makeJob("p1", "pending")],
      running: false,
      activeJobId: null,
      pauseAfterCurrent: false,
      missingSessionPaths: [],
    };

    expect(isQueueActionsDisabled("msstore", "expired")).toBe(true);
    expect(isQueueActionsDisabled("msstore", "trial")).toBe(false);
    expect(isQueueActionsDisabled("github", "expired")).toBe(false);

    const locked = computeQueueHeaderSummary(queue, {
      actionsDisabled: isQueueActionsDisabled("msstore", "expired"),
    });
    expect(locked.failedCount).toBe(1);
    expect(locked.badgeTone).toBe("warning");
    expect(locked.canStartQueue).toBe(false);
    expect(locked.canPauseQueue).toBe(false);
    expect(locked.canStopActive).toBe(false);
  });

  it("computes pending reorder bounds correctly across mixed statuses", () => {
    const jobs = [
      makeJob("c1", "completed"),
      makeJob("p1", "pending"),
      makeJob("f1", "failed"),
      makeJob("p2", "pending"),
    ];
    expect(canMovePendingJob(jobs, "p1", -1)).toBe(false);
    expect(canMovePendingJob(jobs, "p1", 1)).toBe(true);
    expect(canMovePendingJob(jobs, "p2", -1)).toBe(true);
    expect(canMovePendingJob(jobs, "p2", 1)).toBe(false);
    expect(canMovePendingJob(jobs, "f1", -1)).toBe(false);
  });

  it("returns queue busy hint for MetadataRemoverView only when queueBusy is true", () => {
    expect(getMetadataQueueBusyHint(false)).toBeNull();
    expect(getMetadataQueueBusyHint(undefined)).toBeNull();
    expect(getMetadataQueueBusyHint(true)).toContain("Export queue running");
  });

  it("blocks onPersistChange from wiping itemPaths while restore hydration is in flight", () => {
    const restored: PersistedMetadataSession = {
      itemPaths: ["C:\\Photos\\a.jpg", "C:\\Photos\\missing.png"],
      mode: "deep",
      outputDir: "C:\\Out",
      preserveOrientation: true,
      preserveIcc: false,
    };
    const emptyCommit: PersistedMetadataSession = {
      ...restored,
      itemPaths: [],
    };
    const restoredJson = JSON.stringify(restored);

    // Commit 1 while hydratingRestore is true: must NOT emit empty itemPaths
    expect(
      shouldEmitMetadataPersist({
        hydratingRestore: true,
        skipStaleCommit: false,
        restoredConfig: restored,
        nextPersist: emptyCommit,
        lastEmittedJson: null,
        lastAppliedRestoreJson: restoredJson,
      }).emit,
    ).toBe(false);

    // Stale commit right after synchronous setState: must NOT emit stale state
    expect(
      shouldEmitMetadataPersist({
        hydratingRestore: false,
        skipStaleCommit: true,
        restoredConfig: restored,
        nextPersist: emptyCommit,
        lastEmittedJson: null,
        lastAppliedRestoreJson: restoredJson,
      }).emit,
    ).toBe(false);

    // After hydration finishes with identical restored paths: must NOT emit redundantly
    expect(
      shouldEmitMetadataPersist({
        hydratingRestore: false,
        skipStaleCommit: false,
        restoredConfig: restored,
        nextPersist: restored,
        lastEmittedJson: null,
        lastAppliedRestoreJson: restoredJson,
      }).emit,
    ).toBe(false);

    // After hydration finishes and user clears/removes an item: SHOULD emit
    expect(
      shouldEmitMetadataPersist({
        hydratingRestore: false,
        skipStaleCommit: false,
        restoredConfig: restored,
        nextPersist: emptyCommit,
        lastEmittedJson: null,
        lastAppliedRestoreJson: restoredJson,
      }).emit,
    ).toBe(true);
  });

  it("builds initial restore placeholders and flags missing files after expand without dropping paths", () => {
    const placeholders = buildRestoredMetadataPlaceholderItems(
      ["C:\\Photos\\a.jpg", "C:\\Photos\\a.jpg", "C:\\Photos\\gone.png"],
      true,
    );
    expect(placeholders).toHaveLength(2);
    expect(placeholders.every((p) => p.status === "inspecting")).toBe(true);

    const merged = mergeExpandedMetadataItems(
      ["C:\\Photos\\a.jpg", "C:\\Photos\\gone.png"],
      [{ path: "C:\\Photos\\a.jpg", sizeBytes: 4096 }],
    );
    expect(merged.inspectPaths).toEqual(["C:\\Photos\\a.jpg"]);
    expect(merged.items).toHaveLength(2);
    expect(merged.items[0]).toMatchObject({
      path: "C:\\Photos\\a.jpg",
      sizeBytes: 4096,
      status: "inspecting",
    });
    expect(merged.items[1]).toMatchObject({
      path: "C:\\Photos\\gone.png",
      status: "failed",
      error: "Source file not found on disk",
      missing: true,
    });
  });
});

describe("ConvertView & JoinView missing-media validation filters", () => {
  it("excludes missing convert items cleanly without crashing on empty streams", () => {
    const missingMedia = makeMissingMediaPlaceholder("C:\\Videos\\gone.mp4", "m1");
    const readyMedia = makeReadyMedia("ok1");
    const items: ConvertItem[] = [
      { id: "m1", media: missingMedia, outputStem: "gone", selected: false },
      { id: "ok1", media: readyMedia, outputStem: "ok1", selected: false },
    ];

    expect(filterAvailableConvertItems(items).map((i) => i.id)).toEqual(["ok1"]);
    expect(canExportConvertItems(items)).toBe(false);
    expect(canExportConvertItems([items[1]])).toBe(true);
    expect(canExportConvertItems([])).toBe(false);
  });

  it("excludes missing join clips cleanly and blocks export until removed", () => {
    const c1 = makeReadyMedia("clip1");
    const c2 = makeReadyMedia("clip2");
    const missing = makeMissingMediaPlaceholder("C:\\Videos\\clip3.mp4", "clip3");

    expect(filterAvailableJoinClips([c1, missing, c2]).map((c) => c.id)).toEqual([
      "clip1",
      "clip2",
    ]);
    expect(canExportJoinClips([c1, missing, c2])).toBe(false);
    expect(canExportJoinClips([c1, c2])).toBe(true);
    expect(canExportJoinClips([c1])).toBe(false);
  });
});
