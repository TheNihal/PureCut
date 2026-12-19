import { describe, expect, it } from "vitest";
import {
  applyTrimRestoreToReadyState,
  buildNewQueueJobInput,
  buildSessionSnapshot,
  countFinishedJobs,
  countPendingJobs,
  filterRetryConvertPayload,
  formatQueueJobLabel,
  makeMissingMediaPlaceholder,
  resolveEffectiveOutputDirAndFormats,
  restoreConvertItemsFromProbe,
  restoreJoinClipsFromProbe,
} from "./sessionRestore";
import {
  ConvertScreenState,
  EMPTY_METADATA_STATE,
  JoinScreenState,
  MediaInfo,
  ToolsScreenState,
  TrimScreenState,
} from "../types/video";
import {
  PersistedSession,
  QueuedJobRecord,
} from "../types/sessionQueue";
import { BackendPersistedSettings } from "./tauriBridge";

function makeSampleMedia(path: string, fileName = "clip.mp4"): MediaInfo {
  const dot = fileName.lastIndexOf(".");
  const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
  const ext = dot > 0 ? fileName.slice(dot + 1) : "mp4";
  return {
    id: `media-${fileName}`,
    path,
    fileName,
    stem,
    ext,
    folder: "D:\\Videos",
    duration: 120,
    startTime: 0,
    sizeBytes: 1024 * 1024,
    streams: [{ codecType: "video", codecName: "h264", width: 1920, height: 1080 }],
    needsRemux: false,
    keyframes: [0, 5, 10],
    thumbnail: "data:image/png;base64,AAA",
    previewColor: "from-slate-800 via-indigo-950 to-slate-900",
  };
}

describe("sessionRestore helpers", () => {
  it("buildSessionSnapshot_omits_temp_preview_paths_and_blobs", () => {
    const originalPath = "D:\\Videos\\Raw\\capture.ts";
    const originalMedia = makeSampleMedia(originalPath, "capture.ts");
    const workingMedia = makeSampleMedia(
      "C:\\Users\\test\\AppData\\Local\\Temp\\videotool_99\\remux.mkv",
      "remux.mkv",
    );

    const trimState: TrimScreenState = {
      video: originalMedia,
      workingVideo: workingMedia,
      workingRaw: { path: workingMedia.path },
      previewUrl: "asset://trim_proxy_1.mp4",
      previewMode: "proxy",
      prepStatus: "Ready",
      keyframesLoading: false,
      thumbnails: ["data:image/jpeg;base64,THUMB1"],
      waveform: [0.5],
      showWaveform: true,
      playbackSpeed: 1.5,
      currentTime: 12.5,
      startTime: 4,
      endTime: 38,
      multiCut: true,
      segments: [{ id: "seg-1", start: 4, end: 38, keep: true }],
      activeSegmentId: "seg-1",
      exportMode: "merge",
      skipCutParts: true,
      format: "mp4",
      exact: true,
      outputStem: "capture_trimmed",
      cover: {
        imagePath: "D:\\Videos\\cover.png",
        imagePreviewUrl: "asset://cover_preview.png",
        mode: "prepend",
        durationSec: 2,
      },
    };

    const convertState: ConvertScreenState = {
      mode: "media",
      items: [
        {
          id: "conv-1",
          media: makeSampleMedia("D:\\Videos\\one.mkv", "one.mkv"),
          outputStem: "one_converted",
          selected: true,
        },
      ],
      focusedId: "conv-1",
      format: "mp4",
      imageFormat: "webp",
      imageQuality: "high",
      keepMetadata: true,
      reencode: false,
      pattern: "{name}_converted",
      cover: null,
    };

    const joinState: JoinScreenState = {
      clips: [makeSampleMedia("D:\\Videos\\part1.mp4", "part1.mp4")],
      presetMode: "matching",
      format: "mkv",
      outputStem: "joined_clip",
    };

    const toolsState: ToolsScreenState = {
      video: makeSampleMedia("D:\\Videos\\tool.mp4", "tool.mp4"),
      subMode: "compress",
      compressPreset: "balanced",
      targetSizeMb: 25,
      maxHeight: 1080,
      allowUpscale: false,
      compressFormat: "mp4",
      gifStart: 0,
      gifEnd: 5,
      gifFps: 15,
      gifWidth: 480,
      audioAction: "extract",
      audioExtractFormat: "mp3",
      cover: null,
      outputStem: "tool_compressed",
    };

    const snapshot = buildSessionSnapshot({
      activeTab: "trim",
      outputDir: "D:\\Exports",
      trimState,
      convertState,
      joinState,
      toolsState,
      metadataState: EMPTY_METADATA_STATE,
      savedAtMs: 1700000000000,
    });

    expect(snapshot.trim.originalPath).toBe(originalPath);
    expect(snapshot.trim.cover).toEqual({
      imagePath: "D:\\Videos\\cover.png",
      mode: "prepend",
      durationSec: 2,
    });

    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain("trim_proxy_1.mp4");
    expect(serialized).not.toContain("videotool_99");
    expect(serialized).not.toContain("remux.mkv");
    expect(serialized).not.toContain("waveform");
    expect(serialized).not.toContain("thumbnails");
    expect(serialized).not.toContain("thumbnail");
    expect(serialized).not.toContain("previewUrl");
    expect(serialized).not.toContain("imagePreviewUrl");
    expect(serialized).not.toContain("workingVideo");
    expect(serialized).not.toContain("workingRaw");
  });

  it("resolveEffectiveOutputDirAndFormats_gives_session_precedence_over_settings", () => {
    const settings: BackendPersistedSettings = {
      ffmpegPath: "C:\\ffmpeg\\bin\\ffmpeg.exe",
      ffmpegSource: "Saved in Settings",
      defaultOutputDir: "D:\\Exports",
      theme: "dark",
      reduceMotion: false,
      inspectorOpen: true,
      lastTrimFormat: "webm",
      lastConvertFormat: "mp3",
      lastJoinFormat: "mov",
      lastToolsFormat: "mkv",
    };

    const sessionWithEmptyOutputDir: PersistedSession = {
      schemaVersion: 1,
      savedAtMs: 1700000000000,
      activeTab: "trim",
      outputDir: "",
      trim: {
        originalPath: null,
        currentTime: 0,
        startTime: 0,
        endTime: 0,
        multiCut: false,
        segments: [],
        activeSegmentId: null,
        exportMode: "merge",
        skipCutParts: true,
        format: "mp4",
        exact: false,
        outputStem: "",
        cover: null,
        showWaveform: true,
        playbackSpeed: 1,
      },
      convert: {
        mode: "media",
        items: [],
        focusedId: null,
        format: "mkv",
        imageFormat: "png",
        imageQuality: "high",
        keepMetadata: true,
        reencode: false,
        pattern: "{name}_converted",
        cover: null,
      },
      join: {
        clips: [],
        presetMode: "matching",
        format: "mp4",
        outputStem: "joined",
      },
      tools: {
        inputPath: null,
        subMode: "compress",
        compressPreset: "balanced",
        targetSizeMb: 25,
        maxHeight: 1080,
        allowUpscale: false,
        compressFormat: "mp4",
        gifStart: 0,
        gifEnd: 5,
        gifFps: 15,
        gifWidth: 480,
        audioAction: "extract",
        audioExtractFormat: "mp3",
        cover: null,
        outputStem: "",
      },
      metadata: {
        itemPaths: [],
        mode: "light",
        outputDir: "",
        preserveOrientation: true,
        preserveIcc: true,
      },
    };

    expect(resolveEffectiveOutputDirAndFormats(sessionWithEmptyOutputDir, settings)).toEqual({
      outputDir: "",
      trimFormat: "mp4",
      convertFormat: "mkv",
      joinFormat: "mp4",
      toolsFormat: "mp4",
    });

    expect(resolveEffectiveOutputDirAndFormats(null, settings)).toEqual({
      outputDir: "D:\\Exports",
      trimFormat: "webm",
      convertFormat: "mp3",
      joinFormat: "mov",
      toolsFormat: "mkv",
    });
  });

  it("makeMissingMediaPlaceholder_preserves_path_and_sets_missing_flag", () => {
    const winMissing = makeMissingMediaPlaceholder("E:\\Clips\\Raw\\Missing.Video.MKV", "custom-id");
    expect(winMissing).toMatchObject({
      id: "custom-id",
      path: "E:\\Clips\\Raw\\Missing.Video.MKV",
      fileName: "Missing.Video.MKV",
      stem: "Missing.Video",
      ext: "mkv",
      folder: "E:\\Clips\\Raw",
      duration: null,
      streams: [],
      missing: true,
    });

    const posixMissing = makeMissingMediaPlaceholder("/mnt/media/sample.mp4");
    expect(posixMissing.fileName).toBe("sample.mp4");
    expect(posixMissing.stem).toBe("sample");
    expect(posixMissing.ext).toBe("mp4");
    expect(posixMissing.folder).toBe("/mnt/media");
    expect(posixMissing.streams).toEqual([]);
    expect(posixMissing.missing).toBe(true);
  });

  it("filterRetryConvertPayload narrows partial convertMedia and convertImages failures only", () => {
    const partialMediaJob: QueuedJobRecord = {
      id: "job-1",
      createdAtMs: 1,
      updatedAtMs: 2,
      status: "failed",
      kind: "convertMedia",
      title: "Convert 3 files",
      subtitle: "MP4",
      sourcePaths: ["C:\\a.mkv", "C:\\b.mkv", "C:\\c.mkv"],
      missingSources: [],
      payload: {
        kind: "convertMedia",
        items: [
          { inputPath: "C:\\a.mkv", outputStem: "a", outputDir: "" },
          { inputPath: "C:\\b.mkv", outputStem: "b", outputDir: "" },
          { inputPath: "C:\\c.mkv", outputStem: "c", outputDir: "" },
        ],
        ext: "mp4",
        reencode: false,
        cover: null,
      },
      itemResults: [
        { inputPath: "C:\\a.mkv", outputPath: "C:\\a.mp4", status: "completed" },
        { inputPath: "C:\\b.mkv", status: "failed", error: "codec error" },
        { inputPath: "C:\\c.mkv", outputPath: "C:\\c.mp4", status: "completed" },
      ],
    };

    const narrowedMedia = filterRetryConvertPayload(partialMediaJob);
    expect(narrowedMedia.kind).toBe("convertMedia");
    if (narrowedMedia.kind === "convertMedia") {
      expect(narrowedMedia.items).toEqual([
        { inputPath: "C:\\b.mkv", outputStem: "b", outputDir: "" },
      ]);
    }

    const allFailedImagesJob: QueuedJobRecord = {
      ...partialMediaJob,
      kind: "convertImages",
      payload: {
        kind: "convertImages",
        items: [
          { inputPath: "C:\\1.png", outputStem: "1", outputDir: "" },
          { inputPath: "C:\\2.png", outputStem: "2", outputDir: "" },
        ],
        ext: "webp",
        quality: "high",
        keepMetadata: true,
      },
      itemResults: [
        { inputPath: "C:\\1.png", status: "failed", error: "missing" },
        { inputPath: "C:\\2.png", status: "failed", error: "missing" },
      ],
    };

    const notNarrowed = filterRetryConvertPayload(allFailedImagesJob);
    if (notNarrowed.kind === "convertImages") {
      expect(notNarrowed.items).toHaveLength(2);
    }
  });

  it("builds queue job inputs and counts pending/finished jobs accurately", () => {
    const trimJob = buildNewQueueJobInput({
      kind: "trimSegments",
      originalPath: "D:\\Videos\\clip.mp4",
      segments: [{ start: 1, end: 9 }],
      merge: true,
      ext: "mp4",
      exact: false,
      outputStem: "clip_trimmed",
      outputDir: "D:\\Exports",
      cover: {
        imagePath: "D:\\Videos\\thumb.jpg",
        imagePreviewUrl: "asset://thumb.jpg",
        mode: "attach",
        durationSec: 1.5,
      },
    });
    expect(trimJob.payload.kind).toBe("trimSegments");
    expect(trimJob.sourcePaths).toEqual(["D:\\Videos\\clip.mp4", "D:\\Videos\\thumb.jpg"]);
    if (trimJob.payload.kind === "trimSegments") {
      expect(trimJob.payload.cover).toEqual({
        imagePath: "D:\\Videos\\thumb.jpg",
        mode: "attach",
        durationSec: 1.5,
      });
    }

    const compressJob = buildNewQueueJobInput({
      kind: "compress",
      inputPath: "D:\\Videos\\big.mov",
      preset: "target",
      targetSizeMb: 20,
      maxHeight: 720,
      allowUpscale: false,
      ext: "mp4",
      outputStem: "big_small",
      outputDir: "",
    });
    expect(compressJob.payload.kind).toBe("compress");
    expect(compressJob.sourcePaths).toEqual(["D:\\Videos\\big.mov"]);

    const convertMediaJob = buildNewQueueJobInput({
      kind: "convertMedia",
      items: [
        { inputPath: "D:\\Videos\\a.mkv", outputStem: "a", outputDir: "" },
        { inputPath: "D:\\Videos\\b.mkv", outputStem: "b", outputDir: "" },
      ],
      ext: "mp4",
      reencode: true,
      cover: {
        imagePath: "D:\\Videos\\cover.png",
        mode: "prepend",
        durationSec: 2,
      },
    });
    expect(convertMediaJob.payload.kind).toBe("convertMedia");
    expect(convertMediaJob.sourcePaths).toEqual([
      "D:\\Videos\\a.mkv",
      "D:\\Videos\\b.mkv",
      "D:\\Videos\\cover.png",
    ]);

    const convertImagesJob = buildNewQueueJobInput({
      kind: "convertImages",
      items: [{ inputPath: "D:\\Images\\pic.png", outputStem: "pic", outputDir: "D:\\Out" }],
      ext: "webp",
      quality: "balanced",
      keepMetadata: false,
    });
    expect(convertImagesJob.payload.kind).toBe("convertImages");
    expect(convertImagesJob.sourcePaths).toEqual(["D:\\Images\\pic.png"]);

    const joinJob = buildNewQueueJobInput({
      kind: "join",
      inputPaths: ["D:\\Videos\\p1.mp4", "D:\\Videos\\p2.mp4"],
      ext: "mkv",
      allowReencode: false,
      outputStem: "joined",
      outputDir: "",
    });
    expect(joinJob.payload.kind).toBe("join");
    expect(joinJob.sourcePaths).toEqual(["D:\\Videos\\p1.mp4", "D:\\Videos\\p2.mp4"]);

    const gifJob = buildNewQueueJobInput({
      kind: "gif",
      inputPath: "D:\\Videos\\clip.mp4",
      start: 2,
      end: 6,
      fps: 15,
      width: 480,
      outputStem: "clip_gif",
      outputDir: "",
    });
    expect(gifJob.payload.kind).toBe("gif");

    const coverToolJob = buildNewQueueJobInput({
      kind: "coverTool",
      inputPath: "D:\\Videos\\clip.mp4",
      cover: {
        imagePath: "D:\\Videos\\poster.jpg",
        imagePreviewUrl: "asset://poster.jpg",
        mode: "attach",
        durationSec: 1.5,
      },
      outputStem: "clip_cover",
      outputDir: "",
    });
    expect(coverToolJob.payload.kind).toBe("coverTool");
    expect(coverToolJob.sourcePaths).toEqual(["D:\\Videos\\clip.mp4", "D:\\Videos\\poster.jpg"]);

    const audioToolJob = buildNewQueueJobInput({
      kind: "audioTool",
      inputPath: "D:\\Videos\\clip.mp4",
      action: "extract",
      extractFormat: "mp3",
      outputStem: "clip_audio",
      outputDir: "",
    });
    expect(audioToolJob.payload.kind).toBe("audioTool");
    expect(audioToolJob.sourcePaths).toEqual(["D:\\Videos\\clip.mp4"]);

    const records: QueuedJobRecord[] = [
      {
        id: "1",
        createdAtMs: 1,
        updatedAtMs: 1,
        status: "pending",
        kind: "trimSegments",
        title: trimJob.title,
        subtitle: trimJob.subtitle,
        sourcePaths: trimJob.sourcePaths,
        missingSources: [],
        payload: trimJob.payload,
      },
      {
        id: "2",
        createdAtMs: 2,
        updatedAtMs: 2,
        status: "running",
        kind: "compress",
        title: compressJob.title,
        subtitle: compressJob.subtitle,
        sourcePaths: compressJob.sourcePaths,
        missingSources: [],
        payload: compressJob.payload,
      },
      {
        id: "3",
        createdAtMs: 3,
        updatedAtMs: 3,
        status: "completed",
        kind: "compress",
        title: "Done job",
        subtitle: "MP4",
        sourcePaths: [],
        missingSources: [],
        payload: compressJob.payload,
      },
      {
        id: "4",
        createdAtMs: 4,
        updatedAtMs: 4,
        status: "failed",
        kind: "compress",
        title: "Failed job",
        subtitle: "MP4",
        sourcePaths: [],
        missingSources: [],
        payload: compressJob.payload,
      },
    ];

    expect(countPendingJobs(records)).toBe(1);
    expect(countFinishedJobs(records)).toBe(2);
    expect(formatQueueJobLabel(records[0])).toContain(trimJob.title);
  });

  it("applyTrimRestoreToReadyState_preserves_segments_clamps_bounds_and_keeps_stem", () => {
    const restored = applyTrimRestoreToReadyState(
      {
        originalPath: "D:\\Videos\\clip.mp4",
        currentTime: 250,
        startTime: 10,
        endTime: 95,
        multiCut: true,
        segments: [
          { id: "s1", start: 5, end: 30, keep: true },
          { id: "s2", start: 40, end: 180, keep: false },
          { id: "s3", start: 150, end: 160, keep: true },
        ],
        activeSegmentId: "s2",
        exportMode: "separate",
        skipCutParts: false,
        format: "mp4",
        exact: true,
        outputStem: "custom_cut",
        cover: null,
        showWaveform: false,
        playbackSpeed: 1.5,
      },
      100,
      "clip",
    );

    expect(restored.currentTime).toBe(100);
    expect(restored.startTime).toBe(10);
    expect(restored.endTime).toBe(95);
    expect(restored.multiCut).toBe(true);
    expect(restored.exportMode).toBe("separate");
    expect(restored.skipCutParts).toBe(false);
    expect(restored.exact).toBe(true);
    expect(restored.outputStem).toBe("custom_cut");
    expect(restored.showWaveform).toBe(false);
    expect(restored.playbackSpeed).toBe(1.5);
    expect(restored.segments).toEqual([
      { id: "s1", start: 5, end: 30, keep: true },
      { id: "s2", start: 40, end: 100, keep: false },
    ]);
    expect(restored.activeSegmentId).toBe("s2");
  });

  it("restoreConvertItemsFromProbe_and_restoreJoinClipsFromProbe_preserve_order_ids_and_missing_placeholders", () => {
    const existingConvert = makeSampleMedia("D:\\Videos\\ok.mp4", "ok.mp4");
    const convertMap = new Map([[existingConvert.path.toLowerCase(), existingConvert]]);
    const convertItems = restoreConvertItemsFromProbe(
      [
        {
          id: "c-missing",
          inputPath: "D:\\Videos\\gone.mkv",
          outputStem: "gone_converted",
          selected: true,
        },
        {
          id: "c-ok",
          inputPath: "d:\\videos\\ok.mp4",
          outputStem: "ok_custom",
          selected: false,
        },
      ],
      convertMap,
    );

    expect(convertItems).toHaveLength(2);
    expect(convertItems[0].id).toBe("c-missing");
    expect(convertItems[0].selected).toBe(true);
    expect(convertItems[0].outputStem).toBe("gone_converted");
    expect(convertItems[0].media.missing).toBe(true);
    expect(convertItems[1].id).toBe("c-ok");
    expect(convertItems[1].media.missing).toBeUndefined();
    expect(convertItems[1].outputStem).toBe("ok_custom");

    const joinClips = restoreJoinClipsFromProbe(
      [
        { id: "j1", inputPath: "D:\\Videos\\ok.mp4" },
        { id: "j2", inputPath: "D:\\Videos\\missing_part.mp4" },
      ],
      convertMap,
    );

    expect(joinClips).toHaveLength(2);
    expect(joinClips[0].id).toBe("j1");
    expect(joinClips[0].missing).toBeUndefined();
    expect(joinClips[1].id).toBe("j2");
    expect(joinClips[1].missing).toBe(true);
    expect(joinClips[1].fileName).toBe("missing_part.mp4");
  });

  it("buildSessionSnapshot_retains_missing_trim_and_tools_paths_when_video_is_null", () => {
    const emptyTrim: TrimScreenState = {
      video: null,
      workingVideo: null,
      workingRaw: null,
      previewUrl: null,
      previewMode: null,
      prepStatus: null,
      keyframesLoading: false,
      thumbnails: [],
      waveform: [],
      showWaveform: true,
      playbackSpeed: 1,
      currentTime: 14,
      startTime: 5,
      endTime: 40,
      multiCut: true,
      segments: [{ id: "seg-1", start: 5, end: 40, keep: true }],
      activeSegmentId: "seg-1",
      exportMode: "merge",
      skipCutParts: true,
      format: "mp4",
      exact: true,
      outputStem: "missing_trimmed",
      cover: null,
    };

    const emptyTools: ToolsScreenState = {
      video: null,
      subMode: "gif",
      compressPreset: "balanced",
      targetSizeMb: 25,
      maxHeight: 0,
      allowUpscale: false,
      compressFormat: "mp4",
      gifStart: 2,
      gifEnd: 7,
      gifFps: 15,
      gifWidth: 480,
      audioAction: "extract",
      audioExtractFormat: "mp3",
      cover: null,
      outputStem: "missing_clip",
    };

    const baseParams = {
      activeTab: "trim" as const,
      outputDir: "",
      trimState: emptyTrim,
      convertState: {
        mode: "media" as const,
        items: [],
        focusedId: null,
        format: "mkv" as const,
        imageFormat: "png" as const,
        imageQuality: "balanced" as const,
        keepMetadata: false,
        reencode: false,
        pattern: "{name}_{n}",
        cover: null,
      },
      joinState: {
        clips: [],
        presetMode: "matching" as const,
        format: "mkv" as const,
        outputStem: "joined",
      },
      toolsState: emptyTools,
      metadataState: EMPTY_METADATA_STATE,
      savedAtMs: 1700000000000,
    };

    const retained = buildSessionSnapshot({
      ...baseParams,
      missingTrimPath: "D:\\Videos\\missing_trim.mp4",
      missingToolsPath: "D:\\Videos\\missing_tools.mp4",
    });

    expect(retained.trim.originalPath).toBe("D:\\Videos\\missing_trim.mp4");
    expect(retained.trim.segments).toEqual([{ id: "seg-1", start: 5, end: 40, keep: true }]);
    expect(retained.tools.inputPath).toBe("D:\\Videos\\missing_tools.mp4");
    expect(retained.tools.subMode).toBe("gif");

    const loadedTakesPrecedence = buildSessionSnapshot({
      ...baseParams,
      trimState: {
        ...emptyTrim,
        video: makeSampleMedia("D:\\Videos\\live_trim.mp4", "live_trim.mp4"),
      },
      toolsState: {
        ...emptyTools,
        video: makeSampleMedia("D:\\Videos\\live_tools.mp4", "live_tools.mp4"),
      },
      missingTrimPath: "D:\\Videos\\stale_missing.mp4",
      missingToolsPath: "D:\\Videos\\stale_missing_tools.mp4",
    });

    expect(loadedTakesPrecedence.trim.originalPath).toBe("D:\\Videos\\live_trim.mp4");
    expect(loadedTakesPrecedence.tools.inputPath).toBe("D:\\Videos\\live_tools.mp4");

    const cleared = buildSessionSnapshot({
      ...baseParams,
      missingTrimPath: null,
      missingToolsPath: null,
    });

    expect(cleared.trim.originalPath).toBeNull();
    expect(cleared.tools.inputPath).toBeNull();
  });
});
