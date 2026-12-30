import {
  AudioExtractFormat,
  AudioToolAction,
  CompressPreset,
  ConvertMode,
  CoverMode,
  ImageFormat,
  ImageQualityPreset,
  MetadataCleanMode,
  NavTab,
  OutputFormat,
  ToolSubMode,
  TrimExportMode,
  TrimSegment,
  VideoFormat,
} from "./video";
import type { TransformConfig } from "../utils/transformPlanner";

export interface PersistedCoverConfig {
  imagePath: string;
  mode: CoverMode;
  durationSec: number;
}

export interface PersistedConvertItem {
  id: string;
  inputPath: string;
  outputStem: string;
  selected: boolean;
}

export interface PersistedJoinClip {
  id: string;
  inputPath: string;
}

export interface PersistedTrimSession {
  originalPath: string | null;
  currentTime: number;
  startTime: number;
  endTime: number;
  multiCut: boolean;
  segments: TrimSegment[];
  activeSegmentId: string | null;
  exportMode: TrimExportMode;
  skipCutParts: boolean;
  format: VideoFormat;
  exact: boolean;
  outputStem: string;
  cover: PersistedCoverConfig | null;
  showWaveform: boolean;
  playbackSpeed: number;
}

export interface PersistedConvertSession {
  mode: ConvertMode;
  items: PersistedConvertItem[];
  focusedId: string | null;
  format: OutputFormat;
  imageFormat: ImageFormat;
  imageQuality: ImageQualityPreset;
  imageMaxDimension?: number;
  keepMetadata: boolean;
  reencode: boolean;
  pattern: string;
  cover: PersistedCoverConfig | null;
}

export interface PersistedJoinSession {
  clips: PersistedJoinClip[];
  presetMode: "matching" | "mismatched";
  format: VideoFormat;
  outputStem: string;
}

export interface PersistedToolsSession {
  inputPath: string | null;
  subMode: ToolSubMode;
  compressPreset: CompressPreset;
  targetSizeMb: number;
  maxHeight: 0 | 480 | 720 | 1080 | 2160;
  allowUpscale: boolean;
  compressFormat: "mp4" | "mkv";
  gifStart: number;
  gifEnd: number;
  gifFps: 10 | 15 | 24;
  gifWidth: 480 | 640 | 720;
  audioAction: AudioToolAction;
  audioExtractFormat: AudioExtractFormat;
  cover: PersistedCoverConfig | null;
  transform?: TransformConfig;
  outputStem: string;
}

export interface PersistedMetadataSession {
  itemPaths: string[];
  mode: MetadataCleanMode;
  outputDir: string;
  preserveOrientation: boolean;
  preserveIcc: boolean;
}

export interface PersistedSession {
  schemaVersion: number;
  savedAtMs: number;
  activeTab: NavTab;
  outputDir: string;
  trim: PersistedTrimSession;
  convert: PersistedConvertSession;
  join: PersistedJoinSession;
  tools: PersistedToolsSession;
  metadata: PersistedMetadataSession;
}

export interface SessionPathReport {
  session: PersistedSession | null;
  missingPaths: string[];
}

export type QueueJobStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

export type QueueJobKind =
  | "trimSegments"
  | "convertMedia"
  | "convertImages"
  | "join"
  | "compress"
  | "gif"
  | "coverTool"
  | "audioTool"
  | "transformVideo";

export type QueueItemStatus = "completed" | "failed";

export interface QueueItemResult {
  inputPath: string;
  outputPath?: string;
  status: QueueItemStatus;
  error?: string;
}

export interface QueueTrimSegmentInput {
  start: number;
  end: number;
}

export interface QueueCoverInput {
  imagePath: string;
  mode: CoverMode;
  durationSec: number;
}

export interface QueueConvertJobInput {
  inputPath: string;
  outputStem: string;
  outputDir: string;
}

export type QueuedJobPayload =
  | {
      kind: "trimSegments";
      originalPath: string;
      segments: QueueTrimSegmentInput[];
      merge: boolean;
      ext: string;
      exact: boolean;
      outputStem: string;
      outputDir: string;
      cover?: QueueCoverInput | null;
    }
  | {
      kind: "convertMedia";
      items: QueueConvertJobInput[];
      ext: string;
      reencode: boolean;
      cover?: QueueCoverInput | null;
    }
  | {
      kind: "convertImages";
      items: QueueConvertJobInput[];
      ext: string;
      quality: string;
      keepMetadata: boolean;
    }
  | {
      kind: "join";
      inputPaths: string[];
      ext: string;
      allowReencode: boolean;
      outputStem: string;
      outputDir: string;
    }
  | {
      kind: "compress";
      inputPath: string;
      preset: string;
      targetSizeMb: number;
      maxHeight: number;
      allowUpscale: boolean;
      ext: string;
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
      cover: QueueCoverInput;
      outputStem: string;
      outputDir: string;
    }
  | {
      kind: "audioTool";
      inputPath: string;
      action: string;
      extractFormat: string;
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
      ext: string;
      hwAccelMode?: string;
      outputStem: string;
      outputDir: string;
    };

export interface QueuedJobRecord {
  id: string;
  createdAtMs: number;
  updatedAtMs: number;
  startedAtMs?: number;
  finishedAtMs?: number;
  status: QueueJobStatus;
  kind: QueueJobKind;
  title: string;
  subtitle: string;
  sourcePaths: string[];
  missingSources: string[];
  payload: QueuedJobPayload;
  outputPath?: string;
  outputCount?: number;
  errorMessage?: string;
  itemResults?: QueueItemResult[];
}

export interface NewQueueJobInput {
  title: string;
  subtitle: string;
  sourcePaths: string[];
  payload: QueuedJobPayload;
}

export interface QueueStatePayload {
  jobs: QueuedJobRecord[];
  running: boolean;
  activeJobId: string | null;
  pauseAfterCurrent: boolean;
  missingSessionPaths: string[];
}
