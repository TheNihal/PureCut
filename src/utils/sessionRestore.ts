import {
  AudioExtractFormat,
  AudioToolAction,
  CompressPreset,
  ConvertItem,
  ConvertScreenState,
  CoverConfig,
  ImageFormat,
  ImageQualityPreset,
  JoinScreenState,
  MediaInfo,
  MetadataScreenState,
  NavTab,
  OutputFormat,
  ToolsScreenState,
  TrimExportMode,
  TrimScreenState,
  TrimSegment,
  VideoFormat,
} from "../types/video";
import {
  NewQueueJobInput,
  PersistedConvertItem,
  PersistedCoverConfig,
  PersistedJoinClip,
  PersistedSession,
  PersistedTrimSession,
  QueueConvertJobInput,
  QueueCoverInput,
  QueuedJobPayload,
  QueuedJobRecord,
  QueueTrimSegmentInput,
} from "../types/sessionQueue";
import { BackendPersistedSettings } from "./tauriBridge";

export const PERSISTED_SESSION_SCHEMA_VERSION = 1;

interface PathParts {
  folder: string;
  fileName: string;
  stem: string;
  ext: string;
}

function parsePathParts(inputPath: string): PathParts {
  const lastSlash = Math.max(inputPath.lastIndexOf("\\"), inputPath.lastIndexOf("/"));
  const folder =
    lastSlash > 0
      ? inputPath.slice(0, lastSlash)
      : lastSlash === 0
        ? inputPath.slice(0, 1)
        : "";
  const fileName = lastSlash >= 0 ? inputPath.slice(lastSlash + 1) : inputPath;
  const dot = fileName.lastIndexOf(".");
  const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
  const ext = dot > 0 ? fileName.slice(dot + 1).toLowerCase() : "";
  return { folder, fileName, stem, ext };
}

function dedupeNonEmptyPaths(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of paths) {
    if (!p) continue;
    if (!seen.has(p)) {
      seen.add(p);
      out.push(p);
    }
  }
  return out;
}

function toPersistedCoverConfig(
  cover: CoverConfig | QueueCoverInput | null | undefined,
): PersistedCoverConfig | null {
  if (!cover || !cover.imagePath.trim()) {
    return null;
  }
  return {
    imagePath: cover.imagePath,
    mode: cover.mode,
    durationSec: cover.durationSec,
  };
}

function parseVideoFormat(
  val: string | undefined,
  fallback: VideoFormat,
): VideoFormat {
  return val === "mkv" || val === "mp4" || val === "mov" || val === "webm"
    ? val
    : fallback;
}

function parseOutputFormat(
  val: string | undefined,
  fallback: OutputFormat,
): OutputFormat {
  return val === "mkv" ||
    val === "mp4" ||
    val === "mov" ||
    val === "webm" ||
    val === "mp3"
    ? val
    : fallback;
}

function parseCompressFormat(
  val: string | undefined,
  fallback: "mp4" | "mkv",
): "mp4" | "mkv" {
  return val === "mp4" || val === "mkv" ? val : fallback;
}

export interface BuildSessionSnapshotParams {
  activeTab: NavTab;
  outputDir: string;
  trimState: TrimScreenState;
  convertState: ConvertScreenState;
  joinState: JoinScreenState;
  toolsState: ToolsScreenState;
  metadataState: MetadataScreenState;
  missingTrimPath?: string | null;
  missingToolsPath?: string | null;
  savedAtMs?: number;
}

/**
 * Serializes active workspace state into a disk-safe `PersistedSession`,
 * omitting transient `%TEMP%` preview/remux paths, waveforms, and thumbnails.
 */
export function buildSessionSnapshot(
  params: BuildSessionSnapshotParams,
): PersistedSession {
  const {
    activeTab,
    outputDir,
    trimState,
    convertState,
    joinState,
    toolsState,
    metadataState,
    missingTrimPath = null,
    missingToolsPath = null,
    savedAtMs = Date.now(),
  } = params;

  return {
    schemaVersion: PERSISTED_SESSION_SCHEMA_VERSION,
    savedAtMs,
    activeTab,
    outputDir,
    trim: {
      originalPath: trimState.video?.path ?? missingTrimPath ?? null,
      currentTime: trimState.currentTime,
      startTime: trimState.startTime,
      endTime: trimState.endTime,
      multiCut: trimState.multiCut,
      segments: trimState.segments.map((seg) => ({
        id: seg.id,
        start: seg.start,
        end: seg.end,
        keep: seg.keep,
      })),
      activeSegmentId: trimState.activeSegmentId,
      exportMode: trimState.exportMode,
      skipCutParts: trimState.skipCutParts,
      format: trimState.format,
      exact: trimState.exact,
      outputStem: trimState.outputStem,
      cover: toPersistedCoverConfig(trimState.cover),
      showWaveform: trimState.showWaveform,
      playbackSpeed: trimState.playbackSpeed,
    },
    convert: {
      mode: convertState.mode,
      items: convertState.items.map((item) => ({
        id: item.id,
        inputPath: item.media.path,
        outputStem: item.outputStem,
        selected: item.selected,
      })),
      focusedId: convertState.focusedId,
      format: convertState.format,
      imageFormat: convertState.imageFormat,
      imageQuality: convertState.imageQuality,
      imageMaxDimension: convertState.imageMaxDimension ?? 0,
      keepMetadata: convertState.keepMetadata,
      reencode: convertState.reencode,
      pattern: convertState.pattern,
      cover: toPersistedCoverConfig(convertState.cover),
    },
    join: {
      clips: joinState.clips.map((clip) => ({
        id: clip.id,
        inputPath: clip.path,
      })),
      presetMode: joinState.presetMode,
      format: joinState.format,
      outputStem: joinState.outputStem,
    },
    tools: {
      inputPath: toolsState.video?.path ?? missingToolsPath ?? null,
      subMode: toolsState.subMode,
      compressPreset: toolsState.compressPreset,
      targetSizeMb: toolsState.targetSizeMb,
      maxHeight: toolsState.maxHeight,
      allowUpscale: toolsState.allowUpscale,
      compressFormat: toolsState.compressFormat,
      gifStart: toolsState.gifStart,
      gifEnd: toolsState.gifEnd,
      gifFps: toolsState.gifFps,
      gifWidth: toolsState.gifWidth,
      audioAction: toolsState.audioAction,
      audioExtractFormat: toolsState.audioExtractFormat,
      cover: toPersistedCoverConfig(toolsState.cover),
      transform: toolsState.transform,
      outputStem: toolsState.outputStem,
    },
    metadata: {
      itemPaths: metadataState.items.map((item) => item.path),
      mode: metadataState.mode,
      outputDir: metadataState.outputDir,
      preserveOrientation: metadataState.preserveOrientation,
      preserveIcc: metadataState.preserveIcc,
    },
  };
}

/**
 * Builds a safe placeholder `MediaInfo` for a restored file missing on disk.
 */
export function makeMissingMediaPlaceholder(
  inputPath: string,
  id?: string,
): MediaInfo {
  const { folder, fileName, stem, ext } = parsePathParts(inputPath);
  return {
    id: id ?? `missing-${inputPath}-${Math.random().toString(36).slice(2, 7)}`,
    path: inputPath,
    fileName,
    stem,
    ext,
    folder,
    duration: null,
    startTime: 0,
    sizeBytes: 0,
    streams: [],
    needsRemux: false,
    previewColor: "from-slate-800 via-amber-950/60 to-slate-900",
    previewSubtitle: "Source file not found",
    missing: true,
  };
}

export interface EffectiveOutputDirAndFormats {
  outputDir: string;
  trimFormat: VideoFormat;
  convertFormat: OutputFormat;
  joinFormat: VideoFormat;
  toolsFormat: "mp4" | "mkv";
}

/**
 * Resolves output folder and per-tab formats, giving a loaded session
 * (including `session.outputDir === ""`) precedence over persisted settings.
 */
export function resolveEffectiveOutputDirAndFormats(
  session: PersistedSession | null,
  settings: BackendPersistedSettings,
): EffectiveOutputDirAndFormats {
  const fallbackDir = settings.defaultOutputDir ?? "";
  const settingsTrimFormat = parseVideoFormat(settings.lastTrimFormat, "mkv");
  const settingsConvertFormat = parseOutputFormat(settings.lastConvertFormat, "mkv");
  const settingsJoinFormat = parseVideoFormat(settings.lastJoinFormat, "mkv");
  const settingsToolsFormat = parseCompressFormat(settings.lastToolsFormat, "mp4");

  if (session === null) {
    return {
      outputDir: fallbackDir,
      trimFormat: settingsTrimFormat,
      convertFormat: settingsConvertFormat,
      joinFormat: settingsJoinFormat,
      toolsFormat: settingsToolsFormat,
    };
  }

  return {
    outputDir: session.outputDir,
    trimFormat: parseVideoFormat(session.trim.format, settingsTrimFormat),
    convertFormat: parseOutputFormat(session.convert.format, settingsConvertFormat),
    joinFormat: parseVideoFormat(session.join.format, settingsJoinFormat),
    toolsFormat: parseCompressFormat(session.tools.compressFormat, settingsToolsFormat),
  };
}

export type QueueJobBuildSpec =
  | {
      kind: "trimSegments";
      originalPath: string;
      segments: QueueTrimSegmentInput[];
      merge: boolean;
      ext: VideoFormat;
      exact: boolean;
      outputStem: string;
      outputDir: string;
      cover?: CoverConfig | QueueCoverInput | null;
    }
  | {
      kind: "convertMedia";
      items: QueueConvertJobInput[];
      ext: OutputFormat;
      reencode: boolean;
      cover?: CoverConfig | QueueCoverInput | null;
    }
  | {
      kind: "convertImages";
      items: QueueConvertJobInput[];
      ext: ImageFormat;
      quality: ImageQualityPreset;
      keepMetadata: boolean;
    }
  | {
      kind: "join";
      inputPaths: string[];
      ext: VideoFormat;
      allowReencode: boolean;
      outputStem: string;
      outputDir: string;
    }
  | {
      kind: "compress";
      inputPath: string;
      preset: CompressPreset;
      targetSizeMb: number;
      maxHeight: number;
      allowUpscale: boolean;
      ext: "mp4" | "mkv";
      outputStem: string;
      outputDir: string;
    }
  | {
      kind: "gif";
      inputPath: string;
      start: number;
      end: number;
      fps: number;
      width: number;
      outputStem: string;
      outputDir: string;
    }
  | {
      kind: "coverTool";
      inputPath: string;
      cover: CoverConfig | QueueCoverInput;
      outputStem: string;
      outputDir: string;
    }
  | {
      kind: "audioTool";
      inputPath: string;
      action: AudioToolAction;
      extractFormat: AudioExtractFormat;
      outputStem: string;
      outputDir: string;
    }
  | {
      kind: "transformVideo";
      inputPath: string;
      rotation: number;
      flipH: boolean;
      flipV: boolean;
      cropX: number;
      cropY: number;
      cropW: number;
      cropH: number;
      ext: "mp4" | "mkv";
      hwAccelMode?: string;
      outputStem: string;
      outputDir: string;
    };

/**
 * Constructs a `NewQueueJobInput` payload for any supported queue job kind.
 */
export function buildNewQueueJobInput(spec: QueueJobBuildSpec): NewQueueJobInput {
  switch (spec.kind) {
    case "trimSegments": {
      const { fileName } = parsePathParts(spec.originalPath);
      const cover = toPersistedCoverConfig(spec.cover);
      const count = spec.segments.length;
      const modeLabel =
        count > 1 ? (spec.merge ? "Merge Trim" : "Split Trim") : "Trim";
      return {
        title: `${modeLabel} ${fileName}`,
        subtitle: `${spec.ext.toUpperCase()} · ${count} seg${count === 1 ? "" : "s"} · ${spec.exact ? "Frame-accurate" : "Lossless"}`,
        sourcePaths: dedupeNonEmptyPaths([
          spec.originalPath,
          ...(cover ? [cover.imagePath] : []),
        ]),
        payload: {
          kind: "trimSegments",
          originalPath: spec.originalPath,
          segments: spec.segments.map((s) => ({ start: s.start, end: s.end })),
          merge: spec.merge,
          ext: spec.ext,
          exact: spec.exact,
          outputStem: spec.outputStem,
          outputDir: spec.outputDir,
          cover,
        },
      };
    }

    case "convertMedia": {
      const cover = toPersistedCoverConfig(spec.cover);
      const title =
        spec.items.length === 1
          ? `Convert ${parsePathParts(spec.items[0].inputPath).fileName}`
          : `Convert ${spec.items.length} files`;
      return {
        title,
        subtitle: `${spec.ext.toUpperCase()} · ${spec.reencode ? "Re-encode" : "Lossless"}`,
        sourcePaths: dedupeNonEmptyPaths([
          ...spec.items.map((item) => item.inputPath),
          ...(cover ? [cover.imagePath] : []),
        ]),
        payload: {
          kind: "convertMedia",
          items: spec.items.map((item) => ({
            inputPath: item.inputPath,
            outputStem: item.outputStem,
            outputDir: item.outputDir,
          })),
          ext: spec.ext,
          reencode: spec.reencode,
          cover,
        },
      };
    }

    case "convertImages": {
      const title =
        spec.items.length === 1
          ? `Convert ${parsePathParts(spec.items[0].inputPath).fileName}`
          : `Convert ${spec.items.length} images`;
      return {
        title,
        subtitle: `${spec.ext.toUpperCase()} · ${spec.quality}${spec.keepMetadata ? " · Keep metadata" : ""}`,
        sourcePaths: dedupeNonEmptyPaths(spec.items.map((item) => item.inputPath)),
        payload: {
          kind: "convertImages",
          items: spec.items.map((item) => ({
            inputPath: item.inputPath,
            outputStem: item.outputStem,
            outputDir: item.outputDir,
          })),
          ext: spec.ext,
          quality: spec.quality,
          keepMetadata: spec.keepMetadata,
        },
      };
    }

    case "join":
      return {
        title: `Join ${spec.inputPaths.length} clips`,
        subtitle: `${spec.ext.toUpperCase()} · ${spec.allowReencode ? "Re-encode" : "Stream copy"}`,
        sourcePaths: dedupeNonEmptyPaths(spec.inputPaths),
        payload: {
          kind: "join",
          inputPaths: [...spec.inputPaths],
          ext: spec.ext,
          allowReencode: spec.allowReencode,
          outputStem: spec.outputStem,
          outputDir: spec.outputDir,
        },
      };

    case "compress": {
      const { fileName } = parsePathParts(spec.inputPath);
      const presetText =
        spec.preset === "target" ? `${spec.targetSizeMb} MB target` : spec.preset;
      const heightText = spec.maxHeight > 0 ? ` · ${spec.maxHeight}p` : "";
      return {
        title: `Compress ${fileName}`,
        subtitle: `${spec.ext.toUpperCase()} · ${presetText}${heightText}`,
        sourcePaths: dedupeNonEmptyPaths([spec.inputPath]),
        payload: {
          kind: "compress",
          inputPath: spec.inputPath,
          preset: spec.preset,
          targetSizeMb: spec.targetSizeMb,
          maxHeight: spec.maxHeight,
          allowUpscale: spec.allowUpscale,
          ext: spec.ext,
          outputStem: spec.outputStem,
          outputDir: spec.outputDir,
        },
      };
    }

    case "gif": {
      const { fileName } = parsePathParts(spec.inputPath);
      return {
        title: `GIF ${fileName}`,
        subtitle: `${spec.fps} fps · ${spec.width}px`,
        sourcePaths: dedupeNonEmptyPaths([spec.inputPath]),
        payload: {
          kind: "gif",
          inputPath: spec.inputPath,
          start: spec.start,
          end: spec.end,
          fps: spec.fps,
          width: spec.width,
          outputStem: spec.outputStem,
          outputDir: spec.outputDir,
        },
      };
    }

    case "coverTool": {
      const { fileName } = parsePathParts(spec.inputPath);
      const cover = toPersistedCoverConfig(spec.cover) ?? {
        imagePath: spec.cover.imagePath,
        mode: spec.cover.mode,
        durationSec: spec.cover.durationSec,
      };
      return {
        title: `Cover ${fileName}`,
        subtitle:
          cover.mode === "prepend"
            ? `Prepend ${cover.durationSec.toFixed(1)}s`
            : "Attach thumbnail",
        sourcePaths: dedupeNonEmptyPaths([spec.inputPath, cover.imagePath]),
        payload: {
          kind: "coverTool",
          inputPath: spec.inputPath,
          cover,
          outputStem: spec.outputStem,
          outputDir: spec.outputDir,
        },
      };
    }

    case "audioTool": {
      const { fileName } = parsePathParts(spec.inputPath);
      return {
        title: `${spec.action === "extract" ? "Extract Audio" : "Remove Audio"} ${fileName}`,
        subtitle:
          spec.action === "extract"
            ? spec.extractFormat.toUpperCase()
            : "Mute / strip audio",
        sourcePaths: dedupeNonEmptyPaths([spec.inputPath]),
        payload: {
          kind: "audioTool",
          inputPath: spec.inputPath,
          action: spec.action,
          extractFormat: spec.extractFormat,
          outputStem: spec.outputStem,
          outputDir: spec.outputDir,
        },
      };
    }

    case "transformVideo": {
      const { fileName } = parsePathParts(spec.inputPath);
      const parts: string[] = [];
      if (spec.rotation) parts.push(`${spec.rotation}°`);
      if (spec.flipH) parts.push("Flip H");
      if (spec.flipV) parts.push("Flip V");
      if (
        spec.cropX > 0.004 ||
        spec.cropY > 0.004 ||
        spec.cropW < 0.996 ||
        spec.cropH < 0.996
      ) {
        parts.push("Crop");
      }
      return {
        title: `Transform ${fileName}`,
        subtitle: `${parts.length > 0 ? parts.join(" · ") : "Normalize"} → ${spec.ext.toUpperCase()}`,
        sourcePaths: dedupeNonEmptyPaths([spec.inputPath]),
        payload: {
          kind: "transformVideo",
          inputPath: spec.inputPath,
          rotation: spec.rotation,
          flipH: spec.flipH,
          flipV: spec.flipV,
          cropX: spec.cropX,
          cropY: spec.cropY,
          cropW: spec.cropW,
          cropH: spec.cropH,
          ext: spec.ext,
          hwAccelMode: spec.hwAccelMode,
          outputStem: spec.outputStem,
          outputDir: spec.outputDir,
        },
      };
    }
  }
}

/**
 * Mirrors backend partial-batch retry narrowing: when a `convertMedia` or
 * `convertImages` job has both completed and failed item results, keeps only
 * the failed items in the payload.
 */
export function filterRetryConvertPayload(job: QueuedJobRecord): QueuedJobPayload {
  if (
    (job.payload.kind !== "convertMedia" && job.payload.kind !== "convertImages") ||
    !job.itemResults ||
    job.itemResults.length === 0
  ) {
    return job.payload;
  }

  const hasCompleted = job.itemResults.some((r) => r.status === "completed");
  const failedPaths = new Set(
    job.itemResults
      .filter((r) => r.status === "failed")
      .map((r) => r.inputPath),
  );

  if (!hasCompleted || failedPaths.size === 0) {
    return job.payload;
  }

  const remainingItems = job.payload.items.filter((item) =>
    failedPaths.has(item.inputPath),
  );
  if (remainingItems.length === 0) {
    return job.payload;
  }

  return {
    ...job.payload,
    items: remainingItems,
  };
}

export function formatQueueJobLabel(
  job: Pick<QueuedJobRecord, "title" | "subtitle">,
): string {
  return job.subtitle ? `${job.title} · ${job.subtitle}` : job.title;
}

export function countPendingJobs(jobs: readonly QueuedJobRecord[]): number {
  return jobs.filter((job) => job.status === "pending").length;
}

export function countFinishedJobs(jobs: readonly QueuedJobRecord[]): number {
  return jobs.filter(
    (job) =>
      job.status === "completed" ||
      job.status === "failed" ||
      job.status === "cancelled",
  ).length;
}

export interface AppliedTrimRestore {
  currentTime: number;
  startTime: number;
  endTime: number;
  multiCut: boolean;
  segments: TrimSegment[];
  activeSegmentId: string | null;
  exportMode: TrimExportMode;
  skipCutParts: boolean;
  exact: boolean;
  outputStem: string;
  showWaveform: boolean;
  playbackSpeed: number;
}

/**
 * Merges a persisted Trim session onto a newly prepared `trim-ready` clip,
 * clamping timestamps and segments to the probed duration.
 */
export function applyTrimRestoreToReadyState(
  saved: PersistedTrimSession,
  duration: number,
  origStem: string,
): AppliedTrimRestore {
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const clamp = (val: number): number => {
    const num = Number.isFinite(val) ? val : 0;
    return safeDuration > 0
      ? Math.max(0, Math.min(safeDuration, num))
      : Math.max(0, num);
  };

  let startTime = clamp(saved.startTime);
  let endTime = saved.endTime > 0 ? clamp(saved.endTime) : safeDuration;
  if (safeDuration > 0 && endTime <= startTime) {
    startTime = 0;
    endTime = safeDuration;
  }

  const rawSegments = saved.segments
    .map((seg) => ({
      id: seg.id,
      start: clamp(seg.start),
      end: clamp(seg.end),
      keep: seg.keep,
    }))
    .filter((seg) => (safeDuration > 0.02 ? seg.end > seg.start + 0.01 : seg.end >= seg.start));

  const segments: TrimSegment[] =
    rawSegments.length > 0
      ? rawSegments
      : safeDuration > 0
        ? [{ id: saved.activeSegmentId || "seg-1", start: startTime, end: endTime, keep: true }]
        : [];

  const activeSegmentId =
    saved.activeSegmentId && segments.some((s) => s.id === saved.activeSegmentId)
      ? saved.activeSegmentId
      : (segments[0]?.id ?? null);

  return {
    currentTime: clamp(saved.currentTime),
    startTime,
    endTime,
    multiCut: saved.multiCut,
    segments,
    activeSegmentId,
    exportMode: saved.exportMode,
    skipCutParts: saved.skipCutParts,
    exact: saved.exact,
    outputStem: saved.outputStem.trim() ? saved.outputStem : `${origStem}_trimmed`,
    showWaveform: saved.showWaveform,
    playbackSpeed: saved.playbackSpeed,
  };
}

/**
 * Rebuilds Convert items in their saved order, inserting missing placeholders
 * when a saved source path is absent on disk or failed probing.
 */
export function restoreConvertItemsFromProbe(
  savedItems: readonly PersistedConvertItem[],
  probedByLowerPath: ReadonlyMap<string, MediaInfo>,
): ConvertItem[] {
  return savedItems.map((item) => {
    const probed = probedByLowerPath.get(item.inputPath.toLowerCase());
    const media = probed
      ? { ...probed, id: item.id }
      : makeMissingMediaPlaceholder(item.inputPath, item.id);
    return {
      id: item.id,
      media,
      outputStem: item.outputStem,
      selected: item.selected,
    };
  });
}

/**
 * Rebuilds Join clips in their saved order, inserting missing placeholders
 * when a saved clip path is absent on disk or failed probing.
 */
export function restoreJoinClipsFromProbe(
  savedClips: readonly PersistedJoinClip[],
  probedByLowerPath: ReadonlyMap<string, MediaInfo>,
): MediaInfo[] {
  return savedClips.map((clip) => {
    const probed = probedByLowerPath.get(clip.inputPath.toLowerCase());
    return probed
      ? { ...probed, id: clip.id }
      : makeMissingMediaPlaceholder(clip.inputPath, clip.id);
  });
}
