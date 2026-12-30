import type { HwAccelMode } from "../utils/hwAccel";
import type { TransformConfig } from "../utils/transformPlanner";

export type NavTab =
  | "trim"
  | "convert"
  | "join"
  | "tools"
  | "image-utility"
  | "metadata";

export type ThemeMode = "dark" | "light" | "system";

export type OutputFormat = "mkv" | "mp4" | "mov" | "webm" | "mp3";
export type VideoFormat = "mkv" | "mp4" | "mov" | "webm";
export type ImageFormat = "png" | "jpg" | "webp" | "bmp" | "tiff" | "avif";
export type ImageQualityPreset = "high" | "balanced" | "small";
export type ConvertMode = "media" | "image";

export type CoverMode = "attach" | "prepend";

export interface CoverConfig {
  imagePath: string;
  imagePreviewUrl: string | null;
  mode: CoverMode;
  durationSec: number; // for prepend opening clip (0.5 - 5.0)
}

export interface RecentFileEntry {
  path: string;
  fileName: string;
  tool: NavTab;
  timestampMs: number;
}

export type FfmpegSource =
  | "Saved in Settings"
  | "App data (%LOCALAPPDATA%)"
  | "Next to app .exe"
  | "System PATH"
  | "winget"
  | "Scoop"
  | "Chocolatey"
  | "C:\\ffmpeg\\bin"
  | "Downloaded by PureCut (gyan.dev)"
  | "Chosen manually";

export type FfmpegInstallPhase =
  | "idle"
  | "fetching_checksum"
  | "downloading"
  | "verifying"
  | "extracting"
  | "validating"
  | "error"
  | "cancelled";

export interface FfmpegInstallState {
  phase: FfmpegInstallPhase;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  errorTitle?: string;
  errorDetail?: string;
}

export interface EncoderCapabilities {
  hasH264: boolean;
  hasHevc: boolean;
  hasWebmVideo: boolean;
  hasWebmAudio: boolean;
  hasWebm: boolean;
  hasAac: boolean;
  hasMp3: boolean;
}

export interface StreamInfo {
  codecType: "video" | "audio" | "subtitle";
  codecName: string;
  profile?: string;
  width?: number;
  height?: number;
  pixFmt?: string;
  sampleRate?: number;
  channels?: number;
  fps?: string;
}

export interface MediaInfo {
  id: string;
  path: string;
  fileName: string;
  stem: string;
  ext: string;
  folder: string;
  duration: number | null;
  startTime: number;
  sizeBytes: number;
  streams: StreamInfo[];
  needsRemux: boolean;
  keyframes?: number[];
  thumbnail?: string;
  previewColor: string;
  previewSubtitle?: string;
  missing?: boolean;
}

export interface ConvertItem {
  id: string;
  media: MediaInfo;
  outputStem: string;
  selected: boolean;
}

export interface JoinMismatch {
  fileName: string;
  detail: string;
}

export interface JoinCheckRow {
  label: string;
  key: string;
  expected: string;
  matching: boolean;
  details: string[];
}

export interface TrimSegment {
  id: string;
  start: number;
  end: number;
  keep: boolean;
}

export type TrimExportMode = "merge" | "separate";

export interface JobStatus {
  state: "idle" | "running" | "success" | "cancelled" | "error";
  label: string;
  progress: number; // -1 for indeterminate
  outputPath?: string;
  outputCount?: number;
  elapsedSec?: number;
  etaText?: string;
  errorMessage?: string;
}

export interface LogEntry {
  id: string;
  time: string;
  level: "info" | "cmd" | "warn" | "error" | "success";
  text: string;
}

export interface AppSettings {
  ffmpegPath: string;
  ffmpegVersion: string;
  ffmpegSource: FfmpegSource | null;
  ffprobeFound: boolean;
  losslessCutPath: string | null;
  encoders: string[];
  defaultOutputDir: string; // empty string = same as source
  theme: ThemeMode;
  reduceMotion: boolean;
  autoCheckUpdates?: boolean;
  autoDownloadUpdates?: boolean;
  lastUpdateCheckMs?: number;
  hwAccelMode?: HwAccelMode;
  notifyOnQueueComplete?: boolean;
}

export interface TrimScreenState {
  video: MediaInfo | null;
  workingVideo: MediaInfo | null;
  workingRaw: unknown | null;
  previewUrl: string | null;
  previewMode: "direct" | "remux" | "proxy" | null;
  prepStatus: string | null;
  keyframesLoading: boolean;
  thumbnails: string[];
  waveform: number[];
  showWaveform: boolean;
  playbackSpeed: number;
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
  cover: CoverConfig | null;
}

export interface ConvertScreenState {
  mode: ConvertMode;
  items: ConvertItem[];
  focusedId: string | null;
  format: OutputFormat;
  imageFormat: ImageFormat;
  imageQuality: ImageQualityPreset;
  imageMaxDimension?: number;
  keepMetadata: boolean;
  reencode: boolean;
  pattern: string;
  cover: CoverConfig | null;
}

export type ToolSubMode = "compress" | "gif" | "audio" | "cover" | "transform";

export type MetadataCleanMode = "light" | "deep";

export type MetadataFileKind = "image" | "video" | "audio" | "pdf" | "office" | "other";

export type MetadataItemStatus =
  | "pending"
  | "inspecting"
  | "ready"
  | "cleaning"
  | "done"
  | "failed"
  | "skipped";

export interface MetadataFinding {
  key: string;
  group?: string;
  label: string;
  value: string;
  sensitive: boolean;
}

export interface MetadataBatchItem {
  id: string;
  path: string;
  fileName: string;
  ext: string;
  sizeBytes: number;
  kind: MetadataFileKind;
  status: MetadataItemStatus;
  suggestedMode: MetadataCleanMode;
  findings: MetadataFinding[];
  outputPath?: string;
  removedCount?: number;
  remainingFindings?: MetadataFinding[];
  limitNote?: string;
  error?: string;
  missing?: boolean;
}

export interface MetadataScreenState {
  items: MetadataBatchItem[];
  mode: MetadataCleanMode;
  outputDir: string;
  preserveOrientation: boolean;
  preserveIcc: boolean;
}

export const EMPTY_METADATA_STATE: MetadataScreenState = {
  items: [],
  mode: "light",
  outputDir: "",
  preserveOrientation: true,
  preserveIcc: true,
};
export type CompressPreset = "high" | "balanced" | "small" | "target";
export type AudioToolAction = "extract" | "remove";
export type AudioExtractFormat = "mp3" | "m4a" | "flac" | "wav";

export interface ToolsScreenState {
  video: MediaInfo | null;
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
  cover: CoverConfig | null;
  transform?: TransformConfig;
  outputStem: string;
}

export interface JoinScreenState {
  clips: MediaInfo[];
  presetMode: "matching" | "mismatched";
  format: VideoFormat;
  outputStem: string;
}
